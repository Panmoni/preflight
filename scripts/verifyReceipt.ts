// Verify one Preflight receipt against the public HCS topic.
//
//   HCS_TOPIC_ID=<Preflight's topic> pnpm verify-receipt <service-url> <checkId> [response.json]
//
// Fetches the receipt from <service-url>/v1/receipts/<checkId>, walks its Merkle
// proof to the batch root, and reads the message at the receipt's sequence number
// on HCS_TOPIC_ID, Preflight's published topic, from a mirror node (MIRROR_NODE_URL
// overrides the network default). The receipt's own topic must match it. With
// response.json, the saved check response, it also proves the receipt covers it.
// Exits 0 only when every step passes.

import { readFileSync } from "node:fs";
import type { HederaNetwork } from "../src/config.js";
import type { ReceiptView } from "../src/receipts.js";
import { DEFAULT_MIRROR_URLS } from "../src/mirrorNode.js";
import { verifyReceipt, type MirrorTopicMessage } from "../src/verifyReceipt.js";

const [baseUrl, checkId, resultPath] = process.argv.slice(2);
// The topic to trust comes from the caller, never from the receipt the service returns.
const expectedTopicId = process.env.HCS_TOPIC_ID?.trim() ?? "";
const ENTITY_ID = /^\d+\.\d+\.\d+$/;
if (!baseUrl || !checkId || !ENTITY_ID.test(expectedTopicId)) {
  console.error("usage: HCS_TOPIC_ID=<Preflight's topic, e.g. 0.0.1234567> pnpm verify-receipt <service-url> <checkId> [response.json]");
  process.exit(2);
}

function fail(detail: string): never {
  console.error(`FAIL  ${detail}`);
  process.exit(1);
}

async function getJson(url: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "error" });
  if (res.status === 404) return { status: 404, body: null };
  if (!res.ok) fail(`${new URL(url).host} answered ${res.status}`);
  try {
    return { status: res.status, body: await res.json() };
  } catch {
    return fail(`${new URL(url).host} answered ${res.status} with a body that is not JSON`);
  }
}

const receiptRes = await getJson(`${baseUrl.replace(/\/$/, "")}/v1/receipts/${encodeURIComponent(checkId)}`);
if (receiptRes.status !== 200) fail(`receipt: the service answered ${receiptRes.status} for check ${checkId}`);
const receipt = receiptRes.body as ReceiptView & { network: HederaNetwork };
if (!Object.hasOwn(DEFAULT_MIRROR_URLS, receipt.network)) fail(`receipt: unknown network ${String(receipt.network)}`);

let message: MirrorTopicMessage | null = null;
const batch = receipt.batch;
if (receipt.status === "posted" && batch && batch.topicId !== null && batch.sequenceNumber !== null) {
  if (!ENTITY_ID.test(batch.topicId) || !Number.isSafeInteger(batch.sequenceNumber) || batch.sequenceNumber < 1) {
    fail(`receipt: malformed topic ${String(batch.topicId)} or sequence number ${String(batch.sequenceNumber)}`);
  }
  // Read the expected topic, whatever the receipt names; a mismatch fails below.
  const mirror = (process.env.MIRROR_NODE_URL || DEFAULT_MIRROR_URLS[receipt.network]).replace(/\/$/, "");
  const msgRes = await getJson(`${mirror}/api/v1/topics/${expectedTopicId}/messages/${batch.sequenceNumber}`);
  if (msgRes.status === 200) message = msgRes.body as MirrorTopicMessage;
}

const result = resultPath ? (JSON.parse(readFileSync(resultPath, "utf8")) as object) : undefined;
const steps = verifyReceipt(receipt, message, { expectedTopicId, result });
for (const s of steps) console.log(`${s.ok ? "PASS" : "FAIL"}  ${s.name}: ${s.detail}`);
const ok = steps.every((s) => s.ok);
console.log(ok ? `Receipt for check ${checkId} is on HCS.` : `Receipt for check ${checkId} did not verify.`);
process.exit(ok ? 0 : 1);
