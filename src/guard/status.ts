// The treasury guard's public status for /v1/ledger (R27): the on-chain daily cap, what the
// agent has spent today, the withdrawal timelock and the treasury balance, read live from
// the chain. Reads are cached for a minute, so the free ledger route costs at most one
// round of RPC calls a minute. A failed read shows as "unavailable", never as a stale or
// made-up number, and the books still load.

import { createPublicClient, formatEther, http, type PublicClient } from "viem";
import type { TreasuryGuardConfig } from "../config.js";
import { readGuardStatus, type GuardStatus } from "./bloxchain.js";

export const GUARD_CLAIM =
  "The agent can't drain its own treasury: it can pay only listed vendors, up to a daily cap enforced on-chain, and every withdrawal or limit change waits on the owner's timelock.";

const EXPLORERS: Record<number, string> = { 11155111: "https://sepolia.etherscan.io/address/" };

export type TreasuryGuardView =
  | {
      status: "live";
      claim: string;
      chainId: number;
      account: string;
      guard: string;
      accountUrl: string | null;
      guardUrl: string | null;
      dailyCap: string;
      spentToday: string;
      remainingToday: string;
      treasuryBalance: string;
      timeLockSeconds: number;
      checkedAt: string;
    }
  | { status: "unavailable"; claim: string; chainId: number; account: string; guard: string; checkedAt: string };

type Read = (args: { publicClient: PublicClient; account: `0x${string}`; guard: `0x${string}` }) => Promise<GuardStatus>;

export function createGuardStatusReader(
  cfg: TreasuryGuardConfig,
  opts: { read?: Read; ttlMs?: number; now?: () => number } = {},
): () => Promise<TreasuryGuardView> {
  const read = opts.read ?? readGuardStatus;
  const ttlMs = opts.ttlMs ?? 60_000;
  const now = opts.now ?? Date.now;
  const publicClient = createPublicClient({ transport: http(cfg.rpcUrl, { timeout: 5_000, retryCount: 0 }) }) as PublicClient;
  const base = { claim: GUARD_CLAIM, chainId: cfg.chainId, account: cfg.account, guard: cfg.guard };
  const explorer = EXPLORERS[cfg.chainId];
  let cached: { at: number; view: TreasuryGuardView } | null = null;

  return async () => {
    if (cached && now() - cached.at < ttlMs) return cached.view;
    const checkedAt = new Date(now()).toISOString();
    let view: TreasuryGuardView;
    try {
      const s = await read({ publicClient, account: cfg.account, guard: cfg.guard });
      view = {
        status: "live",
        ...base,
        accountUrl: explorer ? explorer + cfg.account : null,
        guardUrl: explorer ? explorer + cfg.guard : null,
        dailyCap: formatEther(s.dailyCapWei),
        spentToday: formatEther(s.spentTodayWei),
        remainingToday: formatEther(s.remainingWei),
        treasuryBalance: formatEther(s.treasuryBalanceWei),
        timeLockSeconds: Number(s.timeLockPeriodSec),
        checkedAt,
      };
    } catch (err) {
      console.error(JSON.stringify({ at: checkedAt, level: "error", event: "guard_status_failed", error: String(err) }));
      view = { status: "unavailable", ...base, checkedAt };
    }
    cached = { at: now(), view };
    return view;
  };
}
