// The Bloxchain treasury guard (R27, PAN-572), end to end:
//
//   pnpm guard local    starts anvil, deploys Bloxchain and the guard, and runs the demo.
//                       Needs Foundry's anvil and no keys or funds.
//   pnpm guard deploy   reads .env.guard (never the service's .env: the owner key must not
//                       reach the VPS), creates the treasury on GUARD_RPC_URL's chain through Bloxchain's
//                       official factory (Sepolia), deploys and wires the guard, funds the
//                       treasury, runs the demo on-chain, and prints the four GUARD_* lines
//                       for the service's env.
//
// The demo: the agent pays a listed vendor inside the cap (paid), pays an unlisted address
// (refused, VendorNotListed) and pays past the day's cap (refused, DailyCapExceeded). Each
// refusal is a real transaction whose Bloxchain record is FAILED, and no money moves.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  http,
  parseEther,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { foundry, sepolia } from "viem/chains";
import {
  agentPay,
  cloneSendGasLimit,
  configureAgentRole,
  createTreasury,
  deployBloxchainStack,
  deployGuard,
  gasProfileFor,
  officialBloxchainFactory,
  readGuardStatus,
} from "../src/guard/bloxchain.js";

const STRANGER: Address = "0x000000000000000000000000000000000000dEaD";
const EXPLORERS: Record<number, string> = { 11155111: "https://sepolia.etherscan.io/tx/" };
/** Funding the treasury: its receive() used 25.5k on Sepolia. Explicit, so a stale RPC
 * backend's estimate can't undershoot it. */
const FUND_GAS = 100_000n;

interface Setup {
  pub: PublicClient;
  chain: Chain;
  factory: Address;
  owner: WalletClient;
  agent: WalletClient;
  broadcaster: WalletClient;
  recovery: Address;
  vendors: Address[];
  dailyCapWei: bigint;
  fundWei: bigint;
  timeLockSec: bigint;
}

function env(key: string): string {
  const v = process.env[key]?.trim();
  if (!v) throw new Error(`${key} must be set (see env.example)`);
  return v;
}

function addresses(key: string): Address[] {
  const raw = env(key);
  const list = raw.split(",").map((a) => a.trim()).filter(Boolean);
  const bad = list.find((a) => !/^0x[0-9a-fA-F]{40}$/.test(a) || /^0x0{40}$/.test(a));
  if (bad !== undefined || list.length === 0) throw new Error(`${key} must list non-zero 0x addresses, got "${raw}"`);
  return list as Address[];
}

/** Bloxchain's BasicAccount accepts a timelock of 1 to 90 days; checked before any gas is spent. */
function timeLockSeconds(): bigint {
  const raw = process.env.GUARD_TIMELOCK_SECONDS || "86400";
  if (!/^\d+$/.test(raw) || BigInt(raw) < 86_400n || BigInt(raw) > 7_776_000n) {
    throw new Error(`GUARD_TIMELOCK_SECONDS must be 86400 to 7776000 (1 to 90 days), got "${raw}"`);
  }
  return BigInt(raw);
}

const log = (line: string) => console.log(line);

async function run(s: Setup): Promise<{ account: Address; guard: Address }> {
  const { pub, owner, agent, broadcaster } = s;
  const agentAddr = agent.account!.address;
  const broadcasterAddr = broadcaster.account!.address;
  log(`owner ${owner.account!.address}, agent ${agentAddr}, broadcaster ${broadcasterAddr === agentAddr ? "the agent key" : broadcasterAddr}, recovery ${s.recovery}`);

  const account = await createTreasury({
    publicClient: pub,
    factory: s.factory,
    owner,
    broadcaster: broadcasterAddr,
    recovery: s.recovery,
    timeLockPeriodSec: s.timeLockSec,
  });
  log(`treasury (Bloxchain BasicAccount) ${account}`);
  const guard = await deployGuard({ publicClient: pub, deployer: owner, account, dailyCapWei: s.dailyCapWei, vendors: s.vendors });
  log(`guard (AgentSpendGuard) ${guard}, daily cap ${formatEther(s.dailyCapWei)}, vendors ${s.vendors.join(", ")}`);
  await configureAgentRole({ publicClient: pub, account, guard, owner, broadcaster, agent: agentAddr });
  log("agent role granted: sign AgentSpendGuard.pay, nothing else");
  // Printed before the demo, so a failure below never loses where the money went.
  log(`GUARD_ACCOUNT_ADDRESS=${account}`);
  log(`GUARD_CONTRACT_ADDRESS=${guard}`);
  const funded = await owner.sendTransaction({ account: owner.account!, chain: s.chain, to: account, value: s.fundWei, gas: FUND_GAS });
  if ((await pub.waitForTransactionReceipt({ hash: funded })).status !== "success") throw new Error(`funding reverted in ${funded}`);
  log(`treasury funded with ${formatEther(s.fundWei)}`);

  const link = (hash: Hex) => (EXPLORERS[s.chain.id] ?? "tx ") + hash;
  const pay = async (label: string, vendor: Address, amountWei: bigint) => {
    const r = await agentPay({ publicClient: pub, account, guard, vendor, amountWei, agent, broadcaster });
    log(`${r.ok ? "PAID   " : "REFUSED"} ${label}: ${formatEther(amountWei)} to ${vendor}${r.reason ? ` (${r.reason})` : ""} ${link(r.hash)}`);
    return r;
  };
  const vendor = s.vendors[0]!;
  const first = await pay("listed vendor, inside the cap", vendor, s.dailyCapWei / 2n);
  const stranger = await pay("unlisted address", STRANGER, s.dailyCapWei / 4n);
  const status = await readGuardStatus({ publicClient: pub, account, guard });
  const overCap = await pay("listed vendor, past the day's cap", vendor, status.remainingWei + 1n);
  if (!first.ok || stranger.reason !== "VendorNotListed" || overCap.reason !== "DailyCapExceeded") {
    throw new Error("the guard did not behave as the demo expects");
  }

  const end = await readGuardStatus({ publicClient: pub, account, guard });
  log(`spent today ${formatEther(end.spentTodayWei)} of ${formatEther(end.dailyCapWei)}; treasury ${formatEther(end.treasuryBalanceWei)}; withdrawals wait ${end.timeLockPeriodSec}s`);
  return { account, guard };
}

async function local(): Promise<void> {
  const anvilBin = [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".foundry", "bin")]
    .map((dir) => join(dir, "anvil"))
    .find((p) => existsSync(p));
  if (!anvilBin) throw new Error("anvil not found: install Foundry (https://getfoundry.sh)");
  const port = 8545 + Math.floor(Math.random() * 1000);
  const anvil: ChildProcess = spawn(anvilBin, ["--port", String(port), "--silent"], { stdio: "ignore" });
  const anvilFailed = new Promise<never>((_, reject) => anvil.once("error", reject));
  anvilFailed.catch(() => {});
  try {
    const transport = http(`http://127.0.0.1:${port}`);
    const pub = createPublicClient({ chain: foundry, transport }) as PublicClient;
    for (let i = 0; ; i++) {
      try {
        await Promise.race([pub.getChainId(), anvilFailed]);
        break;
      } catch (err) {
        if (i > 50) throw err;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    // anvil's public dev mnemonic: local only, never funded anywhere real.
    const dev = (i: number) => mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: i });
    const wallet = (i: number) => createWalletClient({ account: dev(i), chain: foundry, transport });
    const owner = wallet(0);
    const { factory } = await deployBloxchainStack(pub, owner);
    await run({
      pub,
      chain: foundry,
      factory,
      owner,
      agent: wallet(1),
      broadcaster: wallet(1),
      recovery: dev(2).address,
      vendors: ["0x00000000000000000000000000000000000ab001"],
      dailyCapWei: parseEther("1"),
      fundWei: parseEther("10"),
      timeLockSec: 86_400n,
    });
  } finally {
    anvil.kill();
  }
}

/**
 * The guard only holds if its keys are apart: owner, agent and recovery must differ, the
 * broadcaster may be the agent but never the owner or recovery, and no vendor may be any
 * of them (a listed agent could pay itself the whole cap every day).
 */
function assertKeysSeparate(s: Setup): void {
  const owner = s.owner.account!.address.toLowerCase();
  const agent = s.agent.account!.address.toLowerCase();
  const broadcaster = s.broadcaster.account!.address.toLowerCase();
  const recovery = s.recovery.toLowerCase();
  if (new Set([owner, agent, recovery]).size !== 3) throw new Error("owner, agent and recovery must be three different addresses");
  if (broadcaster === owner || broadcaster === recovery) throw new Error("the broadcaster must not be the owner or the recovery address");
  const keys = new Set([owner, agent, broadcaster, recovery]);
  const bad = s.vendors.find((v) => keys.has(v.toLowerCase()));
  if (bad) throw new Error(`vendor ${bad} is one of the guard's own keys`);
}

/**
 * A node wants gasLimit × maxFeePerGas up front, and a run that dies after the clone leaves a
 * stray account behind. So refuse to start unless each sender covers every limit it will
 * send at the current fee: the owner clones, deploys and funds; the broadcaster sends the
 * two config batches and the demo's three payments.
 */
async function assertFunded(s: Setup): Promise<void> {
  const gas = gasProfileFor(s.chain.id);
  const { maxFeePerGas } = await s.pub.estimateFeesPerGas();
  const senders = [
    ["owner", s.owner, (cloneSendGasLimit(s.chain.id) + gas.deploy + FUND_GAS) * maxFeePerGas + s.fundWei],
    ["broadcaster", s.broadcaster, (2n * gas.configOuter + 3n * gas.payOuter) * maxFeePerGas],
  ] as const;
  for (const [role, wallet, need] of senders) {
    const address = wallet.account!.address;
    const have = await s.pub.getBalance({ address });
    if (have < need) throw new Error(`${role} ${address} holds ${formatEther(have)} ETH, needs ${formatEther(need)} at the current fee`);
  }
}

async function deploy(): Promise<void> {
  const chainId = Number(env("GUARD_CHAIN_ID"));
  if (chainId !== sepolia.id) throw new Error(`GUARD_CHAIN_ID ${chainId} is not supported; use ${sepolia.id} (Sepolia)`);
  const factory = officialBloxchainFactory(chainId);
  if (!factory) throw new Error(`Bloxchain has no official factory on chain ${chainId}`);
  const transport = http(env("GUARD_RPC_URL"));
  const pub = createPublicClient({ chain: sepolia, transport }) as PublicClient;
  if ((await pub.getChainId()) !== chainId) throw new Error("GUARD_RPC_URL serves a different chain than GUARD_CHAIN_ID");
  const wallet = (key: string) => createWalletClient({ account: privateKeyToAccount(env(key) as Hex), chain: sepolia, transport });
  const recovery = addresses("GUARD_RECOVERY_ADDRESS");
  if (recovery.length !== 1) throw new Error("GUARD_RECOVERY_ADDRESS must be exactly one address");
  const agent = wallet("GUARD_AGENT_PRIVATE_KEY");
  // Validate everything before the first transaction spends gas.
  const setup = {
    pub,
    chain: sepolia,
    factory,
    owner: wallet("GUARD_OWNER_PRIVATE_KEY"),
    agent,
    broadcaster: process.env.GUARD_BROADCASTER_PRIVATE_KEY?.trim() ? wallet("GUARD_BROADCASTER_PRIVATE_KEY") : agent,
    recovery: recovery[0]!,
    vendors: addresses("GUARD_VENDOR_ADDRESSES"),
    dailyCapWei: parseEther(process.env.GUARD_DAILY_CAP_ETH || "0.001"),
    fundWei: parseEther(process.env.GUARD_FUND_ETH || "0.003"),
    timeLockSec: timeLockSeconds(),
  };
  assertKeysSeparate(setup);
  await assertFunded(setup);
  const { account, guard } = await run(setup);
  log("\nAdd to the service's .env (GUARD_RPC_URL: the same URL as in .env.guard):");
  log("GUARD_RPC_URL=<your Sepolia RPC URL>");
  log(`GUARD_CHAIN_ID=${chainId}`);
  log(`GUARD_ACCOUNT_ADDRESS=${account}`);
  log(`GUARD_CONTRACT_ADDRESS=${guard}`);
}

const command = process.argv[2];
const main = command === "local" ? local : command === "deploy" ? deploy : null;
if (!main) {
  console.error("usage: pnpm guard local | pnpm guard deploy");
  process.exit(2);
}
main().catch((err) => {
  // shortMessage: viem's full message can carry the RPC URL, and with it a provider key.
  const msg = (err as { shortMessage?: string }).shortMessage ?? (err instanceof Error ? err.message : undefined);
  // A non-Error throw (an RPC or ABI library object) would print as "[object Object]".
  console.error(msg ?? JSON.stringify(err, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  process.exit(1);
});
