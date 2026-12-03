// Smoke test: one paid x402 call to a running Preflight service, end to end on Hedera testnet.
//
//   pnpm smoke
//
// Needs SMOKE_PAYER_ACCOUNT_ID and SMOKE_PAYER_PRIVATE_KEY for a funded testnet
// BUYER account (USDC associated and funded), separate from the agent's account.
// Exits 0 and prints the HashScan link once the payment settles; exits 1 otherwise.

import { x402Client, x402HTTPClient } from "@x402/core/client";
import {
  createClientHederaSigner,
  type ExactHederaPayloadV2,
  extractTransactionFromPayload,
  inspectHederaTransaction,
  type PrivateKey,
} from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { parsePrivateKey } from "../src/hederaKey.js";
import { txKey } from "../src/mirrorNode.js";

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

let key: PrivateKey;
try {
  key = parsePrivateKey("SMOKE_PAYER_PRIVATE_KEY", keyText);
} catch (err) {
  console.error(String(err instanceof Error ? err.message : err));
  process.exit(1);
}
const signer = createClientHederaSigner(payer, key, { network: "hedera:testnet" });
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
// The payment's own transaction, read from the signed payload: the one the facilitator must settle.
const ownTx = inspectHederaTransaction(extractTransactionFromPayload(paymentPayload.payload as unknown as ExactHederaPayloadV2)).transactionId;
console.log(`Own transaction: ${ownTx}`);
const paid = await post(http.encodePaymentSignatureHeader(paymentPayload));
const text = await paid.text();
if (paid.status !== 200) {
  console.error(`Paid call failed with ${paid.status}: ${text}`);
  // A settle that named another transaction fails closed with a 402; the facilitator's
  // raw answer is what PAN-582 pins as a txKey fixture.
  const header = paid.headers.get("PAYMENT-RESPONSE");
  if (header) console.error(`Settle response: ${Buffer.from(header, "base64").toString("utf8")}`);
  process.exit(1);
}
let result: { checkId?: unknown; verdict?: unknown };
try {
  result = JSON.parse(text);
} catch {
  console.error(`Paid call returned 200 with a non-JSON body: ${text}`);
  process.exit(1);
}
if (typeof result.checkId !== "string" || typeof result.verdict !== "string") {
  console.error(`Paid call returned 200 without a check result: ${text}`);
  process.exit(1);
}

const settle = http.getPaymentSettleResponse((h) => paid.headers.get(h));
if (!settle.success || !settle.transaction) {
  console.error(`Paid call returned 200 but the settle response is not a success: ${JSON.stringify(settle)}`);
  process.exit(1);
}
console.log("Result:", JSON.stringify(result));
// Printed verbatim: the facilitator's own form of the ID, pinned as a txKey fixture (PAN-582).
console.log(`Settled: ${settle.transaction}`);
const ownSettled = txKey(settle.transaction) === txKey(ownTx);
console.log(`Settle names own transaction: ${ownSettled ? "yes" : "NO"}`);
if (!ownSettled) {
  // A service without the PAN-580 check served a result on another transaction's word.
  console.error("The settle names another transaction than the payment's own.");
  process.exit(1);
}
// HashScan takes the mirror-node form of a transaction ID: 0.0.x-seconds-nanos.
console.log(`HashScan: https://hashscan.io/testnet/transaction/${txKey(settle.transaction)}`);
