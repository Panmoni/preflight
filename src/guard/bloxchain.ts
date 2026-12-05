// Bloxchain-governed treasury (R27, PAN-572). The agent's money sits in a Bloxchain
// BasicAccount, not in a key the agent holds. Four keys touch it:
//
//   owner        cold key. Signs every configuration change; withdraws through the
//                account's timelock (executeWithTimeLock, then approveTimeLockExecution
//                once the period has passed; BasicAccount's minimum is one day).
//   broadcaster  submits signed meta-transactions and pays their gas. Signs nothing. It can
//                delay or drop what it is given, never forge it; scripts/guard.ts uses
//                the agent key unless GUARD_BROADCASTER_PRIVATE_KEY names another.
//   agent        the hot key. Holds one runtime role, AGENT, whose only grant is "sign a
//                request-and-approve for AgentSpendGuard.pay(address)".
//   recovery     cold key, apart from the owner. Can take ownership through
//                transferOwnershipRequest, approved only after the timelock.
//
// Bloxchain whitelists (target, selector) pairs but never reads amounts or payees, so
// contracts/AgentSpendGuard.sol does that: the account calls guard.pay{value}(vendor) and
// the guard refuses an unlisted vendor or a payment past the UTC day's cap. A refusal
// does not revert the outer transaction: Bloxchain catches it, records the request
// FAILED and emits the revert bytes, which agentPay decodes into { ok: false, reason }.
// Every other path the agent might try (a native transfer, setDailyCap, setVendor) has
// no AGENT grant, so the account refuses it with NoPermission before anything runs.
//
// The owner also gets time-delay grants on the guard's setVendor/setDailyCap and on
// native transfers, so its routine withdrawals and limit changes wait out the timelock.
// The timelock binds the agent, not the owner: the owner's key can still sign a config
// batch that takes effect at once, so it belongs offline.
//
// Functions take viem clients, read no env and hold no keys. A WalletClient argument
// must carry its account and chain.

import { createRequire } from "node:module";
import {
  type Abi,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
  encodeAbiParameters,
  keccak256,
  toFunctionSelector,
  toHex,
  zeroAddress,
} from "viem";
import {
  BasicFactory,
  EngineBlox,
  GAS_ENVELOPE,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC_SEL,
  GUARD_CONTROLLER_OPERATION_TYPES as GC_OP,
  GuardConfigActionType,
  GuardController,
  MetaTransactionSigner,
  type MetaTransaction,
  OfficialNetworkNotFoundError,
  RUNTIME_RBAC_FUNCTION_SELECTORS as RBAC_SEL,
  RUNTIME_RBAC_OPERATION_TYPES as RBAC_OP,
  RoleConfigActionType,
  RuntimeRBAC,
  TxAction,
  TxStatus,
  assertInnerSuccess,
  basicFactorySendGasLimit,
  encodeAddFunctionToRole,
  encodeAddTargetToWhitelist,
  encodeAddWallet,
  encodeCreateRole,
  encodeRegisterFunction,
  getOfficialBasicMint,
  guardConfigBatchExecutionParams,
  metaTxDeadlineFor,
  readInnerOutcomes,
  resolveOfficialNetwork,
  roleConfigBatchExecutionParams,
  txIdFromReceipt,
  type OfficialAddressesFile,
} from "@bloxchain/sdk";
// Imported, not required, so tsc copies it into dist/ next to the compiled module.
import guardArtifact from "../../contracts/AgentSpendGuard.json" with { type: "json" };

const require = createRequire(import.meta.url);
const artifact = (name: string) =>
  require(`@bloxchain/contracts/artifacts/${name}.json`) as { abi: Abi; bytecode: Hex | { object: Hex }; linkReferences?: LinkReferences };
type LinkReferences = Record<string, Record<string, { start: number; length: number }[]>>;
const GUARD = guardArtifact as unknown as { abi: Abi; bytecode: Hex };
export const GUARD_ABI = GUARD.abi;

const AGENT_ROLE_NAME = "AGENT";
const AGENT_ROLE = keccak256(toHex(AGENT_ROLE_NAME));
const PAY_SIGNATURE = "pay(address)";
const SET_VENDOR_SIGNATURE = "setVendor(address,bool)";
const SET_DAILY_CAP_SIGNATURE = "setDailyCap(uint256)";
const PAY_OPERATION = "AGENT_PAY";
const GUARD_ADMIN_OPERATION = "AGENT_GUARD_ADMIN";
export const PAY_SELECTOR = toFunctionSelector(PAY_SIGNATURE);
const SET_VENDOR_SELECTOR = toFunctionSelector(SET_VENDOR_SIGNATURE);
export const SET_DAILY_CAP_SELECTOR = toFunctionSelector(SET_DAILY_CAP_SIGNATURE);
const NATIVE_TRANSFER_OPERATION = keccak256(toHex("NATIVE_TRANSFER"));

/**
 * Explicit gas limits, as estimation undershoots Bloxchain's nested calls (a call that runs
 * short of inner gas records FAILED instead of reverting). Two profiles:
 *
 *   capped   measured on anvil, for chains under the EIP-7825 per-transaction cap.
 *            agentPay used about 512k; the setup batches register three functions and add
 *            eight grants, several times the SDK's GAS_ENVELOPE (one or two actions).
 *   raised   Sepolia since its gas repricing (Glamsterdam): storage writes cost several
 *            times more, so every limit is sized from simulations of this flow there.
 *
 * Raised applies to Sepolia only, the chain it was measured on. Other raised-gas networks
 * Bloxchain declares cap a transaction at 20M or 25M, under the raised config limits.
 */
export interface GasProfile {
  /** Deploying a contract (the guard; locally also the Bloxchain stack). */
  deploy: bigint;
  /** Forwarded into guard.pay: one SSTORE, one value call, one event. */
  payInner: bigint;
  payOuter: bigint;
  /** Forwarded on a native withdrawal; enough for a contract recipient's receive(). */
  withdrawInner: bigint;
  configInner: bigint;
  configOuter: bigint;
}
const CAPPED_GAS: GasProfile = {
  deploy: 16_000_000n,
  payInner: 120_000n,
  payOuter: 800_000n,
  withdrawInner: 100_000n,
  configInner: 3_000_000n,
  configOuter: 8_000_000n,
};
// Simulated on Sepolia (Dec 5): guard deploy 3.24M, guard batch 12.46M, role batch 15.0M,
// agentPay 1.82M paid and 1.52M refused. About twice that, as headroom for state the
// simulation didn't see. Unused gas is refunded, but a node wants gasLimit × maxFeePerGas
// in the sender's balance up front, so raising these raises what each key must hold.
const RAISED_GAS: GasProfile = {
  deploy: 8_000_000n,
  payInner: 1_000_000n,
  payOuter: 4_000_000n,
  withdrawInner: 1_000_000n,
  configInner: 20_000_000n,
  configOuter: 30_000_000n,
};
const META_TX_TTL_SEC = 600;
// The SDK's batch encoders ignore the definitions address (they encode locally).
const UNUSED_DEFINITIONS = zeroAddress;

const bit = (actions: TxAction[]) => actions.reduce((m: number, a) => m | (1 << a), 0);
const chainOf = (w: WalletClient): Chain => {
  if (!w.chain || !w.account) throw new Error("wallet client needs an account and a chain");
  return w.chain;
};
const addressOf = (w: WalletClient): Address => {
  if (!w.account) throw new Error("wallet client needs an account");
  return w.account.address;
};

async function deploy(publicClient: PublicClient, deployer: WalletClient, abi: Abi, bytecode: Hex, args: unknown[] = []): Promise<Address> {
  const hash = await deployer.deployContract({ abi, bytecode, args, account: deployer.account!, chain: chainOf(deployer), gas: gasFor(deployer).deploy });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`deploy failed in ${hash}`);
  return receipt.contractAddress;
}

const bytecodeOf = (a: { bytecode: Hex | { object: Hex } }): Hex => (typeof a.bytecode === "string" ? a.bytecode : a.bytecode.object);

/**
 * Deploy the four libraries, a BasicAccount template and a BasicFactory. Local chains only:
 * a real network uses the official factory (officialBloxchainFactory).
 */
export async function deployBloxchainStack(publicClient: PublicClient, deployer: WalletClient): Promise<{ factory: Address }> {
  const libs: Record<string, Address> = {};
  for (const name of ["EngineBlox", "SecureOwnableDefinitions", "RuntimeRBACDefinitions", "GuardControllerDefinitions"]) {
    const a = artifact(name);
    libs[name] = await deploy(publicClient, deployer, a.abi, bytecodeOf(a));
  }
  const account = artifact("BasicAccount");
  let code = bytecodeOf(account);
  for (const file of Object.values(account.linkReferences ?? {})) {
    for (const [lib, refs] of Object.entries(file)) {
      const addr = libs[lib];
      if (!addr) throw new Error(`BasicAccount links unknown library ${lib}`);
      for (const ref of refs) {
        const at = 2 + ref.start * 2;
        code = `${code.slice(0, at)}${addr.slice(2).toLowerCase()}${code.slice(at + 40)}` as Hex;
      }
    }
  }
  const implementation = await deploy(publicClient, deployer, account.abi, code);
  const factory = artifact("BasicFactory");
  return { factory: await deploy(publicClient, deployer, factory.abi, bytecodeOf(factory), [implementation]) };
}

const officialNetwork = (chainId: number) => {
  const file = require("@bloxchain/contracts/official-deployed-addresses.json") as OfficialAddressesFile;
  try {
    return resolveOfficialNetwork(file, chainId);
  } catch (err) {
    if (err instanceof OfficialNetworkNotFoundError) return null;
    throw err;
  }
};

/** The official BasicFactory on a chain Bloxchain has declared, or null. */
export function officialBloxchainFactory(chainId: number): Address | null {
  const network = officialNetwork(chainId);
  return network && getOfficialBasicMint(network).factory;
}

/**
 * Gas to send a clone with. Sepolia's gas repricing (Glamsterdam) made the clone cost about
 * 77M there, so Bloxchain declares a per-network limit (100M); with less, initialize runs out
 * of gas and the factory reverts OperationFailed. Other chains: the EIP-7825 cap.
 */
export function cloneSendGasLimit(chainId: number): bigint {
  const network = officialNetwork(chainId);
  return network ? basicFactorySendGasLimit(network) : GAS_ENVELOPE.cloneSendGasLimit;
}

const SEPOLIA_CHAIN_ID = 11_155_111;

/** The gas profile for a chain: raised on Sepolia, capped everywhere else. */
export function gasProfileFor(chainId: number): GasProfile {
  return chainId === SEPOLIA_CHAIN_ID ? RAISED_GAS : CAPPED_GAS;
}
const gasFor = (w: WalletClient): GasProfile => gasProfileFor(chainOf(w).id);

/**
 * A clone the SDK's pre-send simulation refused. On Sepolia, OperationFailed most likely
 * means the RPC ran the clone short of gas: some public backends cap eth_call gas or still
 * price gas the pre-repricing way (publicnode answered both ways on Dec 5, 2026). The
 * factory's OperationFailed wraps any initialize failure, so the original error is kept in
 * the message. Any other error, or any other chain, passes through unchanged.
 */
export function explainCloneFailure(chainId: number, err: unknown): unknown {
  const original = (err as { shortMessage?: string; message?: string } | undefined)?.shortMessage ?? (err as Error | undefined)?.message;
  if (gasProfileFor(chainId) !== RAISED_GAS || !/OperationFailed|0x0364eed2/.test(String((err as Error)?.message))) return err;
  return new Error(
    `cloneBlox reverted OperationFailed in simulation; nothing was sent. Most likely the RPC ran initialize short of gas: the clone needs about 77M on Sepolia and this sends ${cloneSendGasLimit(chainId)}. Retry, or point GUARD_RPC_URL at another Sepolia RPC (https://sepolia.gateway.tenderly.co worked). Original error: ${original}`,
    { cause: err },
  );
}

/** Clone a BasicAccount; the owner sends the clone transaction. Returns the account address. */
export async function createTreasury(args: {
  publicClient: PublicClient;
  factory: Address;
  owner: WalletClient;
  broadcaster: Address;
  recovery: Address;
  timeLockPeriodSec: bigint;
}): Promise<Address> {
  const { publicClient, owner } = args;
  const chain = chainOf(owner);
  const factory = new BasicFactory(publicClient, owner, args.factory, chain, cloneSendGasLimit(chain.id));
  const result = await factory
    .cloneBlox(
      { initialOwner: addressOf(owner), broadcaster: args.broadcaster, recovery: args.recovery, timeLockPeriodSec: args.timeLockPeriodSec },
      { from: addressOf(owner) },
    )
    .catch((err: unknown) => {
      throw explainCloneFailure(chain.id, err);
    });
  const clone = factory.cloneAddressFromReceipt(await result.wait());
  if (!clone) throw new Error(`no clone in ${result.hash}`);
  return clone;
}

/** Deploy an AgentSpendGuard owned by `account`. */
export async function deployGuard(args: {
  publicClient: PublicClient;
  deployer: WalletClient;
  account: Address;
  dailyCapWei: bigint;
  vendors: Address[];
}): Promise<Address> {
  return deploy(args.publicClient, args.deployer, GUARD.abi, GUARD.bytecode, [args.account, args.dailyCapWei, args.vendors]);
}

/**
 * A mined receipt is not a result: the outer call must succeed and the account must
 * record at least one completed request, with none failed.
 */
function assertApplied(receipt: TransactionReceipt, account: Address): void {
  if (receipt.status !== "success") throw new Error(`transaction ${receipt.transactionHash} reverted`);
  if (readInnerOutcomes(receipt, { address: account }).length === 0) {
    throw new Error(`transaction ${receipt.transactionHash} completed no Bloxchain request`);
  }
  assertInnerSuccess(receipt, { address: account });
}

/** Build and sign a new request-and-approve meta-transaction on the account. */
async function signNew(
  publicClient: PublicClient,
  account: Address,
  signer: WalletClient,
  handlerSelector: Hex,
  tx: { target: Address; value: bigint; gasLimit: bigint; operationType: Hex; executionSelector: Hex; executionParams: Hex },
): Promise<MetaTransaction> {
  const chain = chainOf(signer);
  const metaTxParams = await new GuardController(publicClient, undefined, account, chain).createMetaTxParams(
    account,
    handlerSelector,
    TxAction.SIGN_META_REQUEST_AND_APPROVE,
    await metaTxDeadlineFor(publicClient, META_TX_TTL_SEC),
    0n,
    addressOf(signer),
  );
  const metaTx = new MetaTransactionSigner(publicClient, signer, account, chain);
  const unsigned = await metaTx.createUnsignedMetaTransactionForNew({ requester: addressOf(signer), ...tx }, metaTxParams);
  return metaTx.signMetaTransactionWithWallet(unsigned);
}

/**
 * Owner-signed setup, submitted by the broadcaster, in two batches:
 *   guard batch: register pay / setVendor / setDailyCap and whitelist the guard for each;
 *   role batch:  create AGENT, add the agent wallet, grant AGENT "sign" and the broadcaster
 *                "execute" on pay, and grant the owner the timelock request/approve on
 *                setVendor, setDailyCap and native transfers.
 * Run once per account: re-running reverts ResourceAlreadyExists.
 */
export async function configureAgentRole(args: {
  publicClient: PublicClient;
  account: Address;
  guard: Address;
  owner: WalletClient;
  broadcaster: WalletClient;
  agent: Address;
}): Promise<void> {
  const { publicClient, account, guard, owner, broadcaster } = args;
  const chain = chainOf(broadcaster);
  const gas = gasFor(broadcaster);

  const timelocked = [TxAction.EXECUTE_TIME_DELAY_REQUEST, TxAction.EXECUTE_TIME_DELAY_APPROVE, TxAction.EXECUTE_TIME_DELAY_CANCEL];
  const reg = (signature: string, operation: string, actions: TxAction[]) => ({
    actionType: GuardConfigActionType.REGISTER_FUNCTION,
    data: encodeRegisterFunction(publicClient, UNUSED_DEFINITIONS, signature, operation, actions),
  });
  const allow = (selector: Hex) => ({
    actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
    data: encodeAddTargetToWhitelist(publicClient, UNUSED_DEFINITIONS, selector, guard),
  });
  const guardActions = [
    reg(PAY_SIGNATURE, PAY_OPERATION, [TxAction.SIGN_META_REQUEST_AND_APPROVE, TxAction.EXECUTE_META_REQUEST_AND_APPROVE]),
    reg(SET_VENDOR_SIGNATURE, GUARD_ADMIN_OPERATION, timelocked),
    reg(SET_DAILY_CAP_SIGNATURE, GUARD_ADMIN_OPERATION, timelocked),
    allow(PAY_SELECTOR),
    allow(SET_VENDOR_SELECTOR),
    allow(SET_DAILY_CAP_SELECTOR),
  ];
  const guardBatch = await signNew(publicClient, account, owner, GC_SEL.GUARD_CONFIG_BATCH_META_SELECTOR, {
    target: account,
    value: 0n,
    gasLimit: gas.configInner,
    operationType: GC_OP.CONTROLLER_CONFIG_BATCH,
    executionSelector: GC_SEL.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
    executionParams: guardConfigBatchExecutionParams(publicClient, UNUSED_DEFINITIONS, guardActions),
  });
  const sentGuard = await new GuardController(publicClient, broadcaster, account, chain).guardConfigBatchRequestAndApprove(guardBatch, {
    from: addressOf(broadcaster),
    gas: gas.configOuter,
  });
  assertApplied(await sentGuard.wait(), account);

  // A runtime-registered selector's grant must name itself as handler (the SDK default);
  // the built-in requestAndApproveExecution handler names itself too.
  const grant = (role: Hex, selector: Hex, actions: TxAction[]) => ({
    actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
    data: encodeAddFunctionToRole(publicClient, UNUSED_DEFINITIONS, role, { functionSelector: selector, grantedActionsBitmap: bit(actions) }),
  });
  const ownerTimelock = [TxAction.EXECUTE_TIME_DELAY_REQUEST, TxAction.EXECUTE_TIME_DELAY_APPROVE, TxAction.EXECUTE_TIME_DELAY_CANCEL];
  const roleActions = [
    { actionType: RoleConfigActionType.CREATE_ROLE, data: encodeCreateRole(publicClient, UNUSED_DEFINITIONS, AGENT_ROLE_NAME, 1n) },
    { actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(publicClient, UNUSED_DEFINITIONS, AGENT_ROLE, args.agent) },
    grant(AGENT_ROLE, PAY_SELECTOR, [TxAction.SIGN_META_REQUEST_AND_APPROVE]),
    grant(AGENT_ROLE, GC_SEL.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, [TxAction.SIGN_META_REQUEST_AND_APPROVE]),
    grant(EngineBlox.BROADCASTER_ROLE, PAY_SELECTOR, [TxAction.EXECUTE_META_REQUEST_AND_APPROVE]),
    grant(EngineBlox.OWNER_ROLE, SET_VENDOR_SELECTOR, ownerTimelock),
    grant(EngineBlox.OWNER_ROLE, SET_DAILY_CAP_SELECTOR, ownerTimelock),
    grant(EngineBlox.OWNER_ROLE, EngineBlox.NATIVE_TRANSFER_SELECTOR, ownerTimelock),
  ];
  const roleBatch = await signNew(publicClient, account, owner, RBAC_SEL.ROLE_CONFIG_BATCH_META_SELECTOR, {
    target: account,
    value: 0n,
    gasLimit: gas.configInner,
    operationType: RBAC_OP.ROLE_CONFIG_BATCH,
    executionSelector: RBAC_SEL.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
    executionParams: roleConfigBatchExecutionParams(publicClient, UNUSED_DEFINITIONS, roleActions),
  });
  const sentRole = await new RuntimeRBAC(publicClient, broadcaster, account, chain).roleConfigBatchRequestAndApprove(roleBatch, {
    from: addressOf(broadcaster),
    gas: gas.configOuter,
  });
  assertApplied(await sentRole.wait(), account);
}

export interface AgentPayResult {
  hash: Hex;
  /** False only when the guard refused the payment; no money moved. */
  ok: boolean;
  /** The guard's error name when refused, e.g. VendorNotListed or DailyCapExceeded. */
  reason?: string;
  gasUsed: bigint;
}

/**
 * The agent signs guard.pay(vendor) with value = amountWei; the broadcaster submits it.
 * Throws if the account itself refuses (no permission, bad signature); returns ok=false
 * if the guard refused inside the account. Never retry blindly after a send error: the
 * first transaction may still mine. Read the account's records before signing again.
 */
export async function agentPay(args: {
  publicClient: PublicClient;
  account: Address;
  guard: Address;
  vendor: Address;
  amountWei: bigint;
  agent: WalletClient;
  broadcaster: WalletClient;
}): Promise<AgentPayResult> {
  const { publicClient, account, broadcaster } = args;
  const gas = gasFor(broadcaster);
  const signed = await signNew(publicClient, account, args.agent, GC_SEL.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, {
    target: args.guard,
    value: args.amountWei,
    gasLimit: gas.payInner,
    operationType: keccak256(toHex(PAY_OPERATION)),
    executionSelector: PAY_SELECTOR,
    executionParams: encodeAbiParameters([{ type: "address" }], [args.vendor]),
  });
  const sent = await new GuardController(publicClient, broadcaster, account, chainOf(broadcaster)).requestAndApproveExecution(signed, {
    from: addressOf(broadcaster),
    gas: gas.payOuter,
  });
  const receipt = await sent.wait();
  return { hash: sent.hash, ...innerResult(receipt, account), gasUsed: receipt.gasUsed };
}

const GUARD_ERRORS = new Set(GUARD.abi.flatMap((item) => (item.type === "error" ? [item.name] : [])));

/**
 * A guard error is a refusal. Any other failure (out of gas, an undecodable revert) means
 * the setup is broken, so it throws rather than pass as a refusal.
 */
function innerResult(receipt: TransactionReceipt, account: Address): { ok: boolean; reason?: string } {
  if (receipt.status !== "success") throw new Error(`transaction ${receipt.transactionHash} reverted`);
  const outcomes = readInnerOutcomes(receipt, { address: account, abi: GUARD.abi });
  if (outcomes.length === 0) throw new Error(`no Bloxchain record in ${receipt.transactionHash}`);
  const failed = outcomes.find((o) => o.status !== TxStatus.COMPLETED);
  if (!failed) return { ok: true };
  const reason = failed.failure?.errorName;
  if (reason && GUARD_ERRORS.has(reason)) return { ok: false, reason };
  throw new Error(`payment in ${receipt.transactionHash} failed outside the guard: ${reason ?? failed.statusName}`);
}

/**
 * Owner starts a native withdrawal through the timelock. Returns the record id to pass
 * to approveWithdrawal once the account's time lock period has passed.
 */
export async function requestWithdrawal(args: {
  publicClient: PublicClient;
  account: Address;
  owner: WalletClient;
  to: Address;
  amountWei: bigint;
}): Promise<{ hash: Hex; txId: bigint }> {
  const { publicClient, account, owner } = args;
  const sent = await new GuardController(publicClient, owner, account, chainOf(owner)).executeWithTimeLock(
    args.to,
    args.amountWei,
    EngineBlox.NATIVE_TRANSFER_SELECTOR,
    "0x",
    gasFor(owner).withdrawInner,
    NATIVE_TRANSFER_OPERATION,
    { from: addressOf(owner) },
  );
  const receipt = await sent.wait();
  if (receipt.status !== "success") throw new Error(`withdrawal request reverted in ${sent.hash}`);
  const txId = txIdFromReceipt(receipt, { address: account });
  if (txId === undefined) throw new Error(`no record id in ${sent.hash}`);
  return { hash: sent.hash, txId };
}

/** Owner releases a requested withdrawal. Reverts BeforeReleaseTime inside the timelock. */
export async function approveWithdrawal(args: { publicClient: PublicClient; account: Address; owner: WalletClient; txId: bigint }): Promise<Hex> {
  const { publicClient, account, owner } = args;
  const sent = await new GuardController(publicClient, owner, account, chainOf(owner)).approveTimeLockExecution(args.txId, {
    from: addressOf(owner),
  });
  assertApplied(await sent.wait(), account);
  return sent.hash;
}

/** Owner cancels a requested withdrawal (or limit change) before it is approved. */
export async function cancelWithdrawal(args: { publicClient: PublicClient; account: Address; owner: WalletClient; txId: bigint }): Promise<Hex> {
  const { publicClient, account, owner } = args;
  const sent = await new GuardController(publicClient, owner, account, chainOf(owner)).cancelTimeLockExecution(args.txId, {
    from: addressOf(owner),
  });
  assertApplied(await sent.wait(), account);
  return sent.hash;
}

export interface GuardStatus {
  dailyCapWei: bigint;
  spentTodayWei: bigint;
  remainingWei: bigint;
  timeLockPeriodSec: bigint;
  treasuryBalanceWei: bigint;
}

export async function readGuardStatus(args: { publicClient: PublicClient; account: Address; guard: Address }): Promise<GuardStatus> {
  const { publicClient, account, guard } = args;
  const read = <T>(functionName: string, a: unknown[] = []) =>
    publicClient.readContract({ address: guard, abi: GUARD.abi, functionName, args: a }) as Promise<T>;
  const block = await publicClient.getBlock();
  const [dailyCapWei, spentTodayWei, remainingWei, timeLockPeriodSec, treasuryBalanceWei] = await Promise.all([
    read<bigint>("dailyCap"),
    read<bigint>("spentOnDay", [block.timestamp / 86_400n]),
    read<bigint>("remainingToday"),
    publicClient.readContract({ address: account, abi: artifact("BasicAccount").abi, functionName: "getTimeLockPeriodSec" }) as Promise<bigint>,
    publicClient.getBalance({ address: account }),
  ]);
  return { dailyCapWei, spentTodayWei, remainingWei, timeLockPeriodSec, treasuryBalanceWei };
}
