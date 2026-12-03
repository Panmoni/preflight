// The treasury guard's public status for /v1/ledger (R27): the on-chain daily cap, what the
// agent has spent today, the withdrawal timelock and the treasury balance, read live from
// the chain. Reads are cached for a minute and shared while in flight, so the free ledger
// route costs at most one round of RPC calls a minute. A failed read shows as "unavailable", never as a stale or
// made-up number, and the books still load.

import { createPublicClient, formatEther, http, type PublicClient } from "viem";
import type { TreasuryGuardConfig } from "../config.js";
import { GUARD_ABI, readGuardStatus, type GuardStatus } from "./bloxchain.js";

export const GUARD_CLAIM =
  "The agent can't drain its own treasury: its key can pay only listed vendors, up to a daily cap enforced on-chain. Only the owner's offline key, or the recovery key after a timelock, can withdraw or change the limits, and the owner's withdrawals wait on that timelock too.";

const EXPLORERS: Record<number, string> = { 11155111: "https://sepolia.etherscan.io/address/" };
/** Native coin of each chain, so amounts are never read as USD. */
const UNITS: Record<number, string> = { 11155111: "SepoliaETH", 296: "HBAR", 295: "HBAR" };

export type TreasuryGuardView =
  | {
      status: "live";
      claim: string;
      chainId: number;
      account: string;
      guard: string;
      accountUrl: string | null;
      guardUrl: string | null;
      unit: string;
      dailyCap: string;
      spentToday: string;
      remainingToday: string;
      treasuryBalance: string;
      timeLockSeconds: number;
      checkedAt: string;
    }
  | { status: "unavailable"; claim: string; chainId: number; account: string; guard: string; checkedAt: string }
  | { status: "misconfigured"; reason: string; claim: string; chainId: number; account: string; guard: string; checkedAt: string };

/** Check, before trusting any number, that the RPC and the guard match the config. */
async function configMismatch(publicClient: PublicClient, cfg: TreasuryGuardConfig): Promise<string | null> {
  const chainId = await publicClient.getChainId();
  if (chainId !== cfg.chainId) return `GUARD_RPC_URL serves chain ${chainId}, not GUARD_CHAIN_ID ${cfg.chainId}`;
  const owner = (await publicClient.readContract({ address: cfg.guard, abi: GUARD_ABI, functionName: "account" })) as string;
  if (owner.toLowerCase() !== cfg.account.toLowerCase()) return `the guard belongs to ${owner}, not GUARD_ACCOUNT_ADDRESS`;
  return null;
}

type Read = (args: { publicClient: PublicClient; account: `0x${string}`; guard: `0x${string}` }) => Promise<GuardStatus>;
type Check = (publicClient: PublicClient, cfg: TreasuryGuardConfig) => Promise<string | null>;

export function createGuardStatusReader(
  cfg: TreasuryGuardConfig,
  opts: { read?: Read; check?: Check; ttlMs?: number; now?: () => number } = {},
): () => Promise<TreasuryGuardView> {
  const read = opts.read ?? readGuardStatus;
  const check = opts.check ?? configMismatch;
  const ttlMs = opts.ttlMs ?? 60_000;
  const now = opts.now ?? Date.now;
  const publicClient = createPublicClient({ transport: http(cfg.rpcUrl, { timeout: 5_000, retryCount: 0 }) }) as PublicClient;
  const base = { claim: GUARD_CLAIM, chainId: cfg.chainId, account: cfg.account, guard: cfg.guard };
  const explorer = EXPLORERS[cfg.chainId];
  let cached: { at: number; view: Promise<TreasuryGuardView> } | null = null;

  const fetchView = async (): Promise<TreasuryGuardView> => {
    const checkedAt = new Date(now()).toISOString();
    let view: TreasuryGuardView;
    try {
      const reason = await check(publicClient, cfg);
      if (reason !== null) {
        console.error(JSON.stringify({ at: checkedAt, level: "error", event: "guard_misconfigured", reason }));
        return { status: "misconfigured", reason, ...base, checkedAt };
      }
      const s = await read({ publicClient, account: cfg.account, guard: cfg.guard });
      view = {
        status: "live",
        ...base,
        accountUrl: explorer ? explorer + cfg.account : null,
        guardUrl: explorer ? explorer + cfg.guard : null,
        unit: UNITS[cfg.chainId] ?? "native coin",
        dailyCap: formatEther(s.dailyCapWei),
        spentToday: formatEther(s.spentTodayWei),
        remainingToday: formatEther(s.remainingWei),
        treasuryBalance: formatEther(s.treasuryBalanceWei),
        timeLockSeconds: Number(s.timeLockPeriodSec),
        checkedAt,
      };
    } catch (err) {
      // viem's full message can carry the RPC URL, and with it a provider key.
      const error = (err as { shortMessage?: string }).shortMessage ?? (err instanceof Error ? err.name : "unknown");
      console.error(JSON.stringify({ at: checkedAt, level: "error", event: "guard_status_failed", error }));
      view = { status: "unavailable", ...base, checkedAt };
    }
    return view;
  };

  // Concurrent requests share one read; fetchView never rejects.
  return () => {
    if (!cached || now() - cached.at >= ttlMs) cached = { at: now(), view: fetchView() };
    return cached.view;
  };
}
