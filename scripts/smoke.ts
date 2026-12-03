// Smoke test: one paid x402 call to a running Preflight service, end to end on Hedera testnet.
//
//   pnpm smoke
//
// Needs SMOKE_PAYER_ACCOUNT_ID and SMOKE_PAYER_PRIVATE_KEY for a funded testnet
// BUYER account (USDC associated and funded), separate from the agent's account.
// Exits 0 and prints the HashScan link once the payment settles; exits 1 otherwise.

import { x402Client, x402HTTPClient } from "@x402/core/client";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";

const baseUrl = process.env.SMOKE_BASE_URL ?? "http://localhost:8402";
const payer = process.env.SMOKE_PAYER_ACCOUNT_ID;
const keyText = process.env.SMOKE_PAYER_PRIVATE_KEY;
const network = process.env.HEDERA_NETWORK ?? "hedera:testnet";
if (!payer || !keyText) {
  console.error("Set SMOKE_PAYER_ACCOUNT_ID and SMOKE_PAYER_PRIVATE_KEY (see env.example).");
  process.exit(1);
}
if (network !== "hedera:testnet") {
  console.error(`The smoke test runs on hedera:testnet only, not ${network}.`);
  process.exit(1);
}

// A DER key carries its own type; a raw hex key is read as ECDSA, the portal's default.
const key = keyText.startsWith("30") ? PrivateKey.fromStringDer(keyText) : PrivateKey.fromStringECDSA(keyText);
const signer = createClientHederaSigner(payer, key, { network: "testnet" });
const http = new x402HTTPClient(new x402Client().register("hedera:testnet", new ExactHederaScheme(signer)));

const url = `${baseUrl}/v1/check/token`;
const body = JSON.stringify({ tokenId: "0.0.429274" }); // testnet USDC
const post = (headers: Record<string, string> = {}) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });

const unpaid = await post();
if (unpaid.status !== 402) {
  console.error(`Expected 402 from ${url}, got ${unpaid.status}: ${await unpaid.text()}`);
  process.exit(1);
}
const required = http.getPaymentRequiredResponse((h) => unpaid.headers.get(h), await unpaid.json().catch(() => undefined));
console.log("402 terms:", JSON.stringify(required.accepts[0]));

const paymentPayload = await http.createPaymentPayload(required);
const paid = await post(http.encodePaymentSignatureHeader(paymentPayload));
const result = await paid.json().catch(() => undefined);
if (paid.status !== 200) {
  console.error(`Paid call failed with ${paid.status}:`, JSON.stringify(result));
  process.exit(1);
}

const settle = http.getPaymentSettleResponse((h) => paid.headers.get(h));
// HashScan takes the mirror-node form of a transaction ID: 0.0.x-seconds-nanos.
const txPath = settle.transaction.replace("@", "-").replace(/\.(\d+)$/, "-$1");
console.log("Result:", JSON.stringify(result));
console.log(`Settled: ${settle.transaction}`);
console.log(`HashScan: https://hashscan.io/testnet/transaction/${txPath}`);
