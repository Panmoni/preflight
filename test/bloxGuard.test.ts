// End-to-end check of the Bloxchain-governed treasury on a local anvil chain: the agent
// can pay a listed vendor inside the daily cap and nothing else, and the owner's
// withdrawal waits out the timelock. Skipped when anvil is not installed.

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  http,
  keccak256,
  parseEther,
  toHex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
  EngineBlox,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC_SEL,
  GuardController,
  MetaTransactionSigner,
  TxAction,
  metaTxDeadlineFor,
} from "@bloxchain/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  GUARD_ABI,
  PAY_SELECTOR,
  SET_DAILY_CAP_SELECTOR,
  agentPay,
  approveWithdrawal,
  cancelWithdrawal,
  configureAgentRole,
  createTreasury,
  deployBloxchainStack,
  deployGuard,
  readGuardStatus,
  requestWithdrawal,
} from "../src/guard/bloxchain.js";

const ANVIL = [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".foundry", "bin")]
  .map((dir) => join(dir, "anvil"))
  .find((p) => existsSync(p));

const MNEMONIC = "test test test test test test test test test test test junk";
const DAY = 86_400n;
const CAP = parseEther("1");
const FUNDING = parseEther("10");
// Addresses that never send a transaction, so their balances move only by what they receive.
const VENDOR: Address = "0x00000000000000000000000000000000000ab001";
const STRANGER: Address = "0x00000000000000000000000000000000000ab002";
const COLD_WALLET: Address = "0x00000000000000000000000000000000000ab003";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

describe.skipIf(!ANVIL)("Bloxchain-governed treasury", { timeout: 30_000 }, () => {
  let anvil: ChildProcess;
  let pub: PublicClient;
  let test: ReturnType<typeof createTestClient>;
  let owner: WalletClient;
  let broadcaster: WalletClient;
  let agent: WalletClient;
  let account: Address;
  let guard: Address;

  const balance = (address: Address) => pub.getBalance({ address });

  /** The agent signs a request-and-approve for any call, bypassing agentPay's fixed shape. */
  async function agentRequest(target: Address, value: bigint, executionSelector: Hex, executionParams: Hex, operation: string) {
    const metaTxParams = await new GuardController(pub, undefined, account, foundry).createMetaTxParams(
      account,
      GC_SEL.REQUEST_AND_APPROVE_EXECUTION_SELECTOR,
      TxAction.SIGN_META_REQUEST_AND_APPROVE,
      await metaTxDeadlineFor(pub, 600),
      0n,
      agent.account!.address,
    );
    const signer = new MetaTransactionSigner(pub, agent, account, foundry);
    const unsigned = await signer.createUnsignedMetaTransactionForNew(
      { requester: agent.account!.address, target, value, gasLimit: 100_000n, operationType: keccak256(toHex(operation)), executionSelector, executionParams },
      metaTxParams,
    );
    const signed = await signer.signMetaTransactionWithWallet(unsigned);
    const sent = await new GuardController(pub, broadcaster, account, foundry).requestAndApproveExecution(signed, {
      from: broadcaster.account!.address,
      gas: 600_000n,
    });
    return sent.wait();
  }

  beforeAll(async () => {
    const port = await freePort();
    anvil = spawn(ANVIL!, ["--port", String(port), "--silent"], { stdio: "ignore" });
    const transport = http(`http://127.0.0.1:${port}`);
    pub = createPublicClient({ chain: foundry, transport });
    test = createTestClient({ chain: foundry, mode: "anvil", transport });
    const wallet = (i: number) => createWalletClient({ account: mnemonicToAccount(MNEMONIC, { addressIndex: i }), chain: foundry, transport });
    owner = wallet(0);
    // The agent's hot key also broadcasts: Bloxchain allows one wallet in BROADCASTER_ROLE
    // and AGENT, since the sign and execute grants still sit on two different roles.
    agent = wallet(1);
    broadcaster = agent;
    const recovery = mnemonicToAccount(MNEMONIC, { addressIndex: 2 }).address;

    for (let i = 0; ; i++) {
      try {
        await pub.getChainId();
        break;
      } catch (err) {
        if (i > 100) throw err;
        await new Promise((r) => setTimeout(r, 100));
      }
    }

    const { factory } = await deployBloxchainStack(pub, owner);
    account = await createTreasury({
      publicClient: pub,
      factory,
      owner,
      broadcaster: broadcaster.account!.address,
      recovery,
      timeLockPeriodSec: DAY,
    });
    await pub.waitForTransactionReceipt({
      hash: await owner.sendTransaction({ account: owner.account!, chain: foundry, to: account, value: FUNDING }),
    });
    guard = await deployGuard({ publicClient: pub, deployer: owner, account, dailyCapWei: CAP, vendors: [VENDOR] });
    await configureAgentRole({ publicClient: pub, account, guard, owner, broadcaster, agent: agent.account!.address });
  }, 60_000);

  afterAll(() => {
    anvil?.kill();
  });

  it("pays a listed vendor under the cap", async () => {
    const res = await agentPay({ publicClient: pub, account, guard, vendor: VENDOR, amountWei: parseEther("0.4"), agent, broadcaster });
    expect(res).toMatchObject({ ok: true });
    expect(res.reason).toBeUndefined();
    expect(res.gasUsed).toBeLessThan(600_000n);
    expect(await balance(VENDOR)).toBe(parseEther("0.4"));
    expect(await balance(account)).toBe(FUNDING - parseEther("0.4"));
    const status = await readGuardStatus({ publicClient: pub, account, guard });
    expect(status).toEqual({
      dailyCapWei: CAP,
      spentTodayWei: parseEther("0.4"),
      remainingWei: parseEther("0.6"),
      timeLockPeriodSec: DAY,
      treasuryBalanceWei: FUNDING - parseEther("0.4"),
    });
  });

  it("refuses an address that is not a listed vendor", async () => {
    const before = await balance(account);
    const res = await agentPay({ publicClient: pub, account, guard, vendor: STRANGER, amountWei: parseEther("0.1"), agent, broadcaster });
    expect(res).toMatchObject({ ok: false, reason: "VendorNotListed" });
    expect(await balance(STRANGER)).toBe(0n);
    expect(await balance(account)).toBe(before);
  });

  it("refuses a zero-value payment", async () => {
    const res = await agentPay({ publicClient: pub, account, guard, vendor: VENDOR, amountWei: 0n, agent, broadcaster });
    expect(res).toMatchObject({ ok: false, reason: "ZeroAmount" });
  });

  it("refuses a payment that takes the day over the cap", async () => {
    const before = await balance(account);
    const res = await agentPay({ publicClient: pub, account, guard, vendor: VENDOR, amountWei: parseEther("0.7"), agent, broadcaster });
    expect(res).toMatchObject({ ok: false, reason: "DailyCapExceeded" });
    expect(await balance(VENDOR)).toBe(parseEther("0.4"));
    expect(await balance(account)).toBe(before);
  });

  it("refuses the agent paying through the account without the guard", async () => {
    const before = await balance(account);
    // A plain native transfer: the agent holds no grant on it.
    await expect(agentRequest(VENDOR, parseEther("0.1"), EngineBlox.NATIVE_TRANSFER_SELECTOR, "0x", "NATIVE_TRANSFER")).rejects.toThrow(
      /NoPermission/,
    );
    // pay(address) aimed at the vendor itself: only the guard is whitelisted for pay.
    await expect(
      agentRequest(VENDOR, parseEther("0.1"), PAY_SELECTOR, encodeAbiParameters([{ type: "address" }], [VENDOR]), "AGENT_PAY"),
    ).rejects.toThrow(/TargetNotWhitelisted/);
    expect(await balance(VENDOR)).toBe(parseEther("0.4"));
    expect(await balance(account)).toBe(before);
  });

  it("refuses the agent raising its own cap", async () => {
    await expect(
      agentRequest(guard, 0n, SET_DAILY_CAP_SELECTOR, encodeAbiParameters([{ type: "uint256" }], [parseEther("100")]), "AGENT_GUARD_ADMIN"),
    ).rejects.toThrow(/NoPermission/);
    expect((await readGuardStatus({ publicClient: pub, account, guard })).dailyCapWei).toBe(CAP);
  });

  it("refuses a direct call to the guard from anyone but the account", async () => {
    await expect(
      pub.simulateContract({ account: agent.account!, address: guard, abi: GUARD_ABI, functionName: "pay", args: [VENDOR], value: 1n }),
    ).rejects.toThrow(/NotAccount/);
  });

  it("holds the owner's withdrawal until the timelock passes", async () => {
    const amount = parseEther("2");
    const before = await balance(account);
    const { txId } = await requestWithdrawal({ publicClient: pub, account, owner, to: COLD_WALLET, amountWei: amount });
    await expect(approveWithdrawal({ publicClient: pub, account, owner, txId })).rejects.toThrow(/BeforeReleaseTime/);
    expect(await balance(COLD_WALLET)).toBe(0n);

    await test.increaseTime({ seconds: Number(DAY) + 1 });
    await test.mine({ blocks: 1 });
    await approveWithdrawal({ publicClient: pub, account, owner, txId });
    expect(await balance(COLD_WALLET)).toBe(amount);
    expect(await balance(account)).toBe(before - amount);
  });

  it("lets the owner cancel a withdrawal it requested", async () => {
    const before = await balance(account);
    const coldBefore = await balance(COLD_WALLET);
    const { txId } = await requestWithdrawal({ publicClient: pub, account, owner, to: COLD_WALLET, amountWei: parseEther("1") });
    await cancelWithdrawal({ publicClient: pub, account, owner, txId });

    await test.increaseTime({ seconds: Number(DAY) + 1 });
    await test.mine({ blocks: 1 });
    await expect(approveWithdrawal({ publicClient: pub, account, owner, txId })).rejects.toThrow();
    expect(await balance(COLD_WALLET)).toBe(coldBefore);
    expect(await balance(account)).toBe(before);
  });
});
