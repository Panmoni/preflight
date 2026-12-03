// Verify one Preflight receipt against the public HCS topic.
//
//   pnpm verify-receipt <service-url> <checkId> [response.json]
//
// Fetches the receipt from <service-url>/v1/receipts/<checkId>, walks its Merkle
// proof to the batch root, and reads the topic message at the receipt's sequence
// number from a mirror node (MIRROR_NODE_URL overrides the network default). With
// response.json, the saved check response, it also proves the receipt covers it.
// Exits 0 only when every step passes.

import { readFileSync } from "node:fs";
import type { HederaNetwork } from "../src/config.js";
import type { ReceiptView } from "../src/receipts.js";
import { DEFAULT_MIRROR_URLS } from "../src/mirrorNode.js";
import { verifyReceipt, type MirrorTopicMessage } from "../src/verifyReceipt.js";

const [baseUrl, checkId, resultPath] = process.argv.slice(2);
if (!baseUrl || !checkId) {
  console.error("usage: pnpm verify-receipt <service-url> <checkId> [response.json]");
  process.exit(2);
}

async function getJson(url: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  return { status: res.status, body: res.status === 404 ? null : await res.json() };
}

const receiptRes = await getJson(`${baseUrl.replace(/\/$/, "")}/v1/receipts/${encodeURIComponent(checkId)}`);
if (receiptRes.status !== 200) {
  console.error(`FAIL  receipt: the service answered ${receiptRes.status} for check ${checkId}`);
  process.exit(1);
}
const receipt = receiptRes.body as ReceiptView & { network: HederaNetwork };

let message: MirrorTopicMessage | null = null;
if (receipt.status === "posted" && receipt.batch?.topicId && receipt.batch.sequenceNumber !== null) {
  const mirror = (process.env.MIRROR_NODE_URL || DEFAULT_MIRROR_URLS[receipt.network]).replace(/\/$/, "");
  const msgRes = await getJson(`${mirror}/api/v1/topics/${receipt.batch.topicId}/messages/${receipt.batch.sequenceNumber}`);
  if (msgRes.status === 200) message = msgRes.body as MirrorTopicMessage;
  else if (msgRes.status !== 404) throw new Error(`mirror node answered ${msgRes.status}`);
}

const result = resultPath ? (JSON.parse(readFileSync(resultPath, "utf8")) as object) : undefined;
const steps = verifyReceipt(receipt, message, result);
for (const s of steps) console.log(`${s.ok ? "PASS" : "FAIL"}  ${s.name}: ${s.detail}`);
const ok = steps.every((s) => s.ok);
console.log(ok ? `Receipt for check ${checkId} is on HCS.` : `Receipt for check ${checkId} did not verify.`);
process.exit(ok ? 0 : 1);
