// Associate the agent account (PREFLIGHT_ACCOUNT_ID) with its network's USDC, so it can
// receive x402 payments: 0.0.456858 on mainnet, 0.0.429274 on testnet.
//
//   pnpm usdc:associate          # dry run: reads the mirror node, sends nothing
//   pnpm usdc:associate --send   # submits the association, paid by the agent account
//
// The network is HEDERA_NETWORK, which --send requires explicitly. --send signs with
// PREFLIGHT_PRIVATE_KEY; supply it through the secrets manager, never on a command line.
// A rerun is safe: it checks the mirror node first and stops when the account already
// holds the token, and Hedera answers an association that already exists with
// TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT, which counts as done.

import { AccountId, createHederaClient, TokenAssociateTransaction, TokenId } from "@x402/hedera";
import { USDC } from "../src/buyer.js";
import type { HederaNetwork } from "../src/config.js";
import { assertHcsKeysNotPayingKey, assertSigningKeyNotPayingKey, parsePrivateKey } from "../src/hederaKey.js";
import { DEFAULT_MIRROR_URLS } from "../src/mirrorNode.js";

const TIMEOUT_MS = 15_000;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

const send = process.argv.includes("--send");
const networkText = process.env.HEDERA_NETWORK?.trim() ?? "";
if (send && networkText === "") fail("--send needs HEDERA_NETWORK set explicitly (hedera:testnet or hedera:mainnet).");
const network = networkText || "hedera:testnet";
if (network !== "hedera:testnet" && network !== "hedera:mainnet") fail(`HEDERA_NETWORK must be hedera:testnet or hedera:mainnet, got "${network}"`);
const net: HederaNetwork = network;
const account = process.env.PREFLIGHT_ACCOUNT_ID?.trim() ?? "";
if (!/^0\.0\.\d+$/.test(account)) fail("Set PREFLIGHT_ACCOUNT_ID to the agent account, like 0.0.1234567 (see env.example).");
const token = USDC[net];

async function associated(): Promise<boolean> {
  const url = `${DEFAULT_MIRROR_URLS[net]}/api/v1/accounts/${account}/tokens?token.id=${token}`;
  let body: { tokens?: unknown };
  try {
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 404) fail(`${account} does not exist on ${net} (mirror node ${url}). Nothing was sent.`);
    if (!res.ok) fail(`Mirror node ${url} returned ${res.status}. Nothing was sent; try again.`);
    body = (await res.json()) as { tokens?: unknown };
  } catch (err) {
    fail(`Mirror node ${url} could not be read (${message(err)}). Nothing was sent; try again.`);
  }
  if (!Array.isArray(body.tokens)) fail(`Mirror node ${url} returned an unexpected body. Nothing was sent.`);
  return body.tokens.some((t) => (t as { token_id?: unknown })?.token_id === token);
}

console.log(`Network ${net}, account ${account}, USDC ${token}.`);
if (await associated()) {
  console.log(`${account} already holds USDC ${token} on ${net}. Nothing to do.`);
  process.exit(0);
}
if (!send) {
  console.log(`Dry run: ${account} is not associated with USDC ${token} on ${net}.`);
  console.log("Rerun with --send to submit the association; the agent account pays the network fee.");
  process.exit(0);
}

const keyText = process.env.PREFLIGHT_PRIVATE_KEY?.trim();
if (!keyText) fail("--send needs PREFLIGHT_PRIVATE_KEY, the agent account's key (see env.example).");
const key = parsePrivateKey("PREFLIGHT_PRIVATE_KEY", keyText);
try {
  assertHcsKeysNotPayingKey(key);
  assertSigningKeyNotPayingKey(key);
} catch (err) {
  fail(`${message(err)}. Nothing was sent.`);
}
const client = createHederaClient(net);
client.setOperator(AccountId.fromString(account), key);
let txId: string | null = null;
let outcome: string;
try {
  const response = await new TokenAssociateTransaction().setAccountId(account).setTokenIds([TokenId.fromString(token)]).execute(client);
  txId = response.transactionId.toString();
  console.log(`Submitted transaction ${txId}; waiting for its receipt.`);
  const receipt = await response.getReceipt(client);
  outcome = `Associated ${account} with USDC ${token}: ${receipt.status.toString()}.`;
} catch (err) {
  const text = message(err);
  if (text.includes("TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT")) {
    outcome = `${account} was already associated with USDC ${token}; nothing more to do.`;
  } else {
    outcome = "";
    console.error(
      `Association failed: ${text}.` +
        (txId ? ` Transaction ${txId} may still reach consensus: check it on HashScan, and wait a minute before rerunning the dry run.` : " Nothing reached the network."),
    );
  }
} finally {
  client.close();
}
if (outcome === "") process.exit(1);
console.log(outcome);
if (txId) console.log(`https://hashscan.io/${net === "hedera:mainnet" ? "mainnet" : "testnet"}/transaction/${encodeURIComponent(txId)}`);
