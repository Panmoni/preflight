// Register Preflight in the ERC-8004 IdentityRegistry on Hedera testnet, or point
// an existing registration at the current agent card.
//
//   pnpm identity:register          # dry run: checks the card and simulates the call
//   pnpm identity:register --send   # submits the transaction on testnet
//
// The agentURI is PUBLIC_BASE_URL + /.well-known/agent-card.json, which must be
// live before --send. With ERC8004_AGENT_ID set it calls setAgentURI instead of
// register. Testnet only: ERC-8004 has no Hedera mainnet deployment.

import {
  createHederaClient,
  createHederaGetTransactionRecord,
  createHederaSimulateContractCall,
  createHederaSubmitContractExecute,
  PrivateKey,
} from "@x402/hedera";
import { encodeBalanceOf, encodeRegister, encodeSetAgentURI, registeredAgentId } from "../src/erc8004.js";
import { AGENT_CARD_PATH, ERC8004_IDENTITY_REGISTRY, ERC8004_REGISTRATION_TYPE } from "../src/identity.js";

const NETWORK = "hedera:testnet";
const MIRROR = "https://testnet.mirrornode.hedera.com";
const FALLBACK_GAS = 600_000;
const MAX_GAS = 1_000_000;
const TIMEOUT_MS = 15_000;
const DO_NOT_RERUN =
  "Do NOT rerun --send yet: the transaction may have reached consensus. Wait a minute, check HashScan, then set ERC8004_AGENT_ID if it registered.";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Error text with its cause, so a failed fetch says why (DNS, TLS, a refused redirect). */
function describe(err: unknown): string {
  const cause = err instanceof Error && err.cause ? ` (cause: ${String(err.cause)})` : "";
  return String(err) + cause;
}

const send = process.argv.includes("--send");

const base = process.env.PUBLIC_BASE_URL?.trim().replace(/\/$/, "");
if (!base) fail("Set PUBLIC_BASE_URL to the service's public origin (see env.example).");
const agentURI = base + AGENT_CARD_PATH;
if (send && !/^https:\/\//.test(agentURI)) fail(`--send needs an https agentURI, got ${agentURI}`);

const agentIdText = process.env.ERC8004_AGENT_ID?.trim();
if (agentIdText && (!/^\d+$/.test(agentIdText) || !Number.isSafeInteger(Number(agentIdText)))) {
  fail(`ERC8004_AGENT_ID must be a non-negative safe integer, got "${agentIdText}"`);
}
const agentId = agentIdText ? Number(agentIdText) : null;
const data = agentId === null ? encodeRegister(agentURI) : encodeSetAgentURI(agentId, agentURI);

const owner = process.env.ERC8004_OWNER_ACCOUNT_ID?.trim();
if (owner && !/^0\.0\.\d+$/.test(owner)) fail(`ERC8004_OWNER_ACCOUNT_ID must look like 0.0.1234567, got "${owner}"`);
if (send && !process.env.ERC8004_OWNER_PRIVATE_KEY?.trim()) fail("--send needs ERC8004_OWNER_PRIVATE_KEY (see env.example).");
if ((send || agentId !== null) && !owner) {
  fail("Set ERC8004_OWNER_ACCOUNT_ID (and ERC8004_OWNER_PRIVATE_KEY for --send); only the owner can send or update.");
}
// Keep the identity owner apart from the account that receives payments.
if (owner && owner === process.env.PREFLIGHT_ACCOUNT_ID?.trim()) {
  fail("ERC8004_OWNER_ACCOUNT_ID must be a dedicated account, not PREFLIGHT_ACCOUNT_ID (the payment account).");
}

async function mirrorGet(path: string): Promise<Record<string, unknown>> {
  const res = await fetch(MIRROR + path, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Mirror node ${path} returned ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

/** Read-only eth_call through the mirror node; returns the 0x result. */
async function mirrorCall(to: string, callData: string): Promise<string> {
  const res = await fetch(MIRROR + "/api/v1/contracts/call", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ block: "latest", estimate: false, to, data: callData }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Mirror node contracts/call returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { result?: unknown };
  if (typeof body.result !== "string" || !/^0x[0-9a-fA-F]+$/.test(body.result)) {
    throw new Error(`Mirror node contracts/call returned no hex result: ${JSON.stringify(body).slice(0, 200)}`);
  }
  return body.result;
}

function field(obj: Record<string, unknown>, key: string, pattern: RegExp): string {
  const value = obj[key];
  if (typeof value !== "string" || !pattern.test(value)) fail(`Mirror node returned an unexpected ${key}: ${String(value)}`);
  return value;
}

let submitted = false;
let cardOk = false;
try {
  console.log(`${agentId === null ? "register" : `setAgentURI(${agentId})`} on ${NETWORK}`);
  console.log(`  registry ${ERC8004_IDENTITY_REGISTRY}`);
  console.log(`  agentURI ${agentURI}`);

  // 1. The card must be live and name this agentURI as its own, or the registration points at the wrong place.
  try {
    const res = await fetch(agentURI, { redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const card = (await res.json()) as { type?: unknown; identity?: { card?: unknown } };
    if (card.type !== ERC8004_REGISTRATION_TYPE) throw new Error(`type is ${String(card.type)}`);
    if (card.identity?.card !== agentURI) throw new Error(`card names itself ${String(card.identity?.card)}, not ${agentURI}`);
    console.log("  card     live");
    cardOk = true;
  } catch (err) {
    const message = `  card     not a live registration file for this URI (${describe(err)})`;
    if (send) fail(message);
    console.warn(message);
  }

  // 2. Resolve the registry's Hedera contract ID, and check it is the registry, then the owner's EVM address.
  const contract = await mirrorGet(`/api/v1/contracts/${ERC8004_IDENTITY_REGISTRY}`);
  const contractId = field(contract, "contract_id", /^0\.0\.\d+$/);
  if (field(contract, "evm_address", /^0x[0-9a-fA-F]{40}$/).toLowerCase() !== ERC8004_IDENTITY_REGISTRY.toLowerCase()) {
    fail("Mirror node resolved the registry to a different contract.");
  }
  const from = owner ? field(await mirrorGet(`/api/v1/accounts/${owner}`), "evm_address", /^0x[0-9a-fA-F]{40}$/) : "0x" + "0".repeat(39) + "1";
  console.log(`  contract ${contractId}`);
  console.log(`  from     ${owner ?? "(no owner set; simulating from a placeholder)"} ${from}`);

  // 3. A second register would mint a second agentId: refuse if the owner already holds one.
  if (agentId === null && owner) {
    const held = BigInt(await mirrorCall(ERC8004_IDENTITY_REGISTRY, encodeBalanceOf(from)));
    if (held > 0n) {
      fail(`${owner} already owns ${held} ERC-8004 agent(s). Set ERC8004_AGENT_ID to update the existing one (find it on HashScan).`);
    }
  }

  // 4. Simulate, so a bad call costs nothing.
  const sim = await createHederaSimulateContractCall()({ network: NETWORK, from, to: ERC8004_IDENTITY_REGISTRY, data, gas: MAX_GAS, estimate: true });
  if (sim.reverted) fail(`Simulation reverted: ${sim.reason}`);
  const gas = Math.min(MAX_GAS, sim.gasEstimate ? Math.ceil(sim.gasEstimate * 1.25) : FALLBACK_GAS);
  console.log(`  simulate ok, gas limit ${gas}`);

  if (!send) {
    console.log(cardOk ? "Dry run only. Re-run with --send to submit." : "Dry run only. The card check FAILED, so --send will refuse.");
    process.exit(0);
  }

  // 5. Submit. The owner's key signs; it never leaves this process.
  const keyText = process.env.ERC8004_OWNER_PRIVATE_KEY?.trim() ?? "";
  const rawHex = keyText.replace(/^0x/, "");
  let key: PrivateKey;
  try {
    key = /^[0-9a-fA-F]{64}$/.test(rawHex) ? PrivateKey.fromStringECDSA(rawHex) : PrivateKey.fromStringDer(keyText);
  } catch {
    fail("ERC8004_OWNER_PRIVATE_KEY is neither raw ECDSA hex (64 chars) nor a DER key.");
  }
  const submit = createHederaSubmitContractExecute((network) => createHederaClient(network), key);
  submitted = true;
  const { transactionId, receiptStatus } = await submit({ network: NETWORK, feePayer: owner as string, contractId, functionParameters: data, gas });
  console.log(`  tx       ${transactionId} ${receiptStatus ?? "(no receipt)"}`);
  console.log(`  hashscan https://hashscan.io/testnet/transaction/${transactionId}`);
  if (receiptStatus === undefined) fail(`No receipt. ${DO_NOT_RERUN}`);
  if (receiptStatus !== "SUCCESS") fail(`Receipt status ${receiptStatus}, not SUCCESS. ${DO_NOT_RERUN}`);

  if (agentId !== null) {
    console.log(`agentURI updated for agentId ${agentId}.`);
    process.exit(0);
  }
  let newId: number | null = null;
  try {
    const record = await createHederaGetTransactionRecord()({ transactionId, network: NETWORK });
    const longZero = "0x" + BigInt(contractId.split(".")[2]!).toString(16).padStart(40, "0");
    newId = record ? (registeredAgentId(record.logs, ERC8004_IDENTITY_REGISTRY) ?? registeredAgentId(record.logs, longZero)) : null;
  } catch (err) {
    fail(`Registered (receipt SUCCESS, tx ${transactionId}), but reading the agentId failed: ${describe(err)}. ${DO_NOT_RERUN}`);
  }
  if (newId === null) fail(`Registered (receipt SUCCESS), but no Registered event was found in the record; read the agentId from HashScan. ${DO_NOT_RERUN}`);
  console.log(`Registered. Set ERC8004_AGENT_ID=${newId} in the service's environment.`);
} catch (err) {
  const precheck = err instanceof Error && (err.name === "PrecheckStatusError" || err.constructor.name === "PrecheckStatusError");
  const note = precheck ? "\nRejected at precheck: nothing was submitted." : submitted ? `\n${DO_NOT_RERUN}` : "";
  fail(describe(err) + note);
}
