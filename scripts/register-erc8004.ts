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
import { encodeRegister, encodeSetAgentURI, registeredAgentId } from "../src/erc8004.js";
import { AGENT_CARD_PATH, ERC8004_IDENTITY_REGISTRY, ERC8004_REGISTRATION_TYPE } from "../src/identity.js";

const NETWORK = "hedera:testnet";
const MIRROR = "https://testnet.mirrornode.hedera.com";
const FALLBACK_GAS = 600_000;
const MAX_GAS = 1_000_000;

const send = process.argv.includes("--send");
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const base = process.env.PUBLIC_BASE_URL?.trim().replace(/\/$/, "");
if (!base) fail("Set PUBLIC_BASE_URL to the service's public origin (see env.example).");
const agentURI = base + AGENT_CARD_PATH;
if (send && !/^https:\/\//.test(agentURI)) fail(`--send needs an https agentURI, got ${agentURI}`);

const agentIdText = process.env.ERC8004_AGENT_ID?.trim();
if (agentIdText && !/^\d+$/.test(agentIdText)) fail(`ERC8004_AGENT_ID must be an integer, got "${agentIdText}"`);
const agentId = agentIdText ? Number(agentIdText) : null;
const data = agentId === null ? encodeRegister(agentURI) : encodeSetAgentURI(agentId, agentURI);

const owner = process.env.ERC8004_OWNER_ACCOUNT_ID?.trim();
if (owner && !/^0\.0\.\d+$/.test(owner)) fail(`ERC8004_OWNER_ACCOUNT_ID must look like 0.0.1234567, got "${owner}"`);
if (send && !owner) fail("--send needs ERC8004_OWNER_ACCOUNT_ID and ERC8004_OWNER_PRIVATE_KEY (see env.example).");

async function mirror(path: string): Promise<Record<string, unknown>> {
  const res = await fetch(MIRROR + path);
  if (!res.ok) throw new Error(`Mirror node ${path} returned ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

console.log(`${agentId === null ? "register" : `setAgentURI(${agentId})`} on ${NETWORK}`);
console.log(`  registry ${ERC8004_IDENTITY_REGISTRY}`);
console.log(`  agentURI ${agentURI}`);

// 1. The card must be live and be a registration file, or the registration points at nothing.
try {
  const res = await fetch(agentURI);
  const card = (await res.json()) as { type?: unknown };
  if (!res.ok || card.type !== ERC8004_REGISTRATION_TYPE) throw new Error(`HTTP ${res.status}, type ${String(card.type)}`);
  console.log("  card     live");
} catch (err) {
  const message = `  card     not a live registration file (${String(err)})`;
  if (send) fail(message);
  console.warn(message);
}

// 2. Resolve the registry's Hedera contract ID and the owner's EVM address.
const contractId = String((await mirror(`/api/v1/contracts/${ERC8004_IDENTITY_REGISTRY}`)).contract_id);
const from = owner ? String((await mirror(`/api/v1/accounts/${owner}`)).evm_address) : "0x" + "0".repeat(39) + "1";
console.log(`  contract ${contractId}`);
console.log(`  from     ${owner ?? "(no owner set; simulating from a placeholder)"} ${from}`);

// 3. Simulate, so a bad call costs nothing.
const sim = await createHederaSimulateContractCall()({ network: NETWORK, from, to: ERC8004_IDENTITY_REGISTRY, data, gas: MAX_GAS, estimate: true });
if (sim.reverted) fail(`Simulation reverted: ${sim.reason}`);
const gas = Math.min(MAX_GAS, sim.gasEstimate ? Math.ceil(sim.gasEstimate * 1.25) : FALLBACK_GAS);
console.log(`  simulate ok, gas limit ${gas}`);

if (!send) {
  console.log("Dry run only. Re-run with --send to submit.");
  process.exit(0);
}

// 4. Submit. The owner's key signs; it never leaves this process.
const keyText = process.env.ERC8004_OWNER_PRIVATE_KEY?.trim() ?? "";
const rawHex = keyText.replace(/^0x/, "");
let key: PrivateKey;
try {
  key = /^[0-9a-fA-F]{64}$/.test(rawHex) ? PrivateKey.fromStringECDSA(rawHex) : PrivateKey.fromStringDer(keyText);
} catch {
  fail("ERC8004_OWNER_PRIVATE_KEY is neither raw ECDSA hex (64 chars) nor a DER key.");
}
const submit = createHederaSubmitContractExecute((network) => createHederaClient(network), key);
const { transactionId, receiptStatus } = await submit({ network: NETWORK, feePayer: owner as string, contractId, functionParameters: data, gas });
console.log(`  tx       ${transactionId} ${receiptStatus ?? "(no receipt)"}`);
console.log(`  hashscan https://hashscan.io/testnet/transaction/${transactionId}`);
if (receiptStatus !== "SUCCESS") fail("Transaction did not succeed; check HashScan before retrying.");

if (agentId !== null) {
  console.log(`agentURI updated for agentId ${agentId}.`);
  process.exit(0);
}
const record = await createHederaGetTransactionRecord()({ transactionId, network: NETWORK });
const newId = record ? registeredAgentId(record.logs, ERC8004_IDENTITY_REGISTRY) : null;
if (newId === null) fail("Registered, but the agentId was not found in the record yet; read it from HashScan.");
console.log(`Registered. Set ERC8004_AGENT_ID=${newId} in the service's environment.`);
