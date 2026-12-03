// Associate the agent account (PREFLIGHT_ACCOUNT_ID) with its network's USDC, so it can
// receive x402 payments: 0.0.456858 on mainnet, 0.0.429274 on testnet.
//
//   pnpm usdc:associate          # dry run: reads the mirror node, sends nothing
//   pnpm usdc:associate --send   # submits the association, paid by the agent account
//
// The network is HEDERA_NETWORK. --send signs with PREFLIGHT_PRIVATE_KEY. A rerun is safe:
// it checks the mirror node first and stops when the account already holds the token.

import { AccountId, createHederaClient, HEDERA_MAINNET_USDC, HEDERA_TESTNET_USDC, TokenAssociateTransaction, TokenId } from "@x402/hedera";
import type { HederaNetwork } from "../src/config.js";
import { parsePrivateKey } from "../src/hederaKey.js";
import { DEFAULT_MIRROR_URLS } from "../src/mirrorNode.js";

const USDC: Record<HederaNetwork, string> = { "hedera:testnet": HEDERA_TESTNET_USDC, "hedera:mainnet": HEDERA_MAINNET_USDC };
const TIMEOUT_MS = 15_000;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const send = process.argv.includes("--send");
const network = (process.env.HEDERA_NETWORK?.trim() || "hedera:testnet") as HederaNetwork;
if (!Object.hasOwn(USDC, network)) fail(`HEDERA_NETWORK must be hedera:testnet or hedera:mainnet, got "${network}"`);
const account = process.env.PREFLIGHT_ACCOUNT_ID?.trim() ?? "";
if (!/^0\.0\.\d+$/.test(account)) fail("Set PREFLIGHT_ACCOUNT_ID to the agent account, like 0.0.1234567 (see env.example).");
const token = USDC[network];
const mirror = DEFAULT_MIRROR_URLS[network];

async function associated(): Promise<boolean> {
  const url = `${mirror}/api/v1/accounts/${account}/tokens?token.id=${token}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 404) fail(`${account} does not exist on ${network} (mirror node ${url}).`);
  if (!res.ok) fail(`Mirror node ${url} returned ${res.status}; try again.`);
  const body = (await res.json()) as { tokens?: { token_id?: string }[] };
  return (body.tokens ?? []).some((t) => t.token_id === token);
}

if (await associated()) {
  console.log(`${account} already holds USDC ${token} on ${network}. Nothing to do.`);
  process.exit(0);
}
if (!send) {
  console.log(`Dry run: ${account} is not associated with USDC ${token} on ${network}.`);
  console.log("Rerun with --send to submit the association; the agent account pays the network fee (about $0.05).");
  process.exit(0);
}

const keyText = process.env.PREFLIGHT_PRIVATE_KEY?.trim();
if (!keyText) fail("--send needs PREFLIGHT_PRIVATE_KEY, the agent account's key (see env.example).");
const key = parsePrivateKey("PREFLIGHT_PRIVATE_KEY", keyText);
const client = createHederaClient(network);
client.setOperator(AccountId.fromString(account), key);
try {
  const response = await new TokenAssociateTransaction().setAccountId(account).setTokenIds([TokenId.fromString(token)]).execute(client);
  const txId = response.transactionId.toString();
  const receipt = await response.getReceipt(client);
  const net = network === "hedera:mainnet" ? "mainnet" : "testnet";
  console.log(`Associated ${account} with USDC ${token}: ${receipt.status.toString()}, transaction ${txId}`);
  console.log(`https://hashscan.io/${net}/transaction/${encodeURIComponent(txId)}`);
} catch (err) {
  fail(`Association failed: ${String(err)}. Rerun the dry run to see whether it went through before sending again.`);
} finally {
  client.close();
}
