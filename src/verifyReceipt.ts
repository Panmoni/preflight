// Checks one receipt against the HCS topic (R10). Pure: the caller fetches the
// receipt from /v1/receipts/:checkId and the topic message from a mirror node.
//
// The receipt comes from the service being checked, so nothing in it is trusted:
// the topic must be the one the caller expects, and the topic message must hold
// the root the proof leads to, with the batch's leaf count.

import { rootFromProof } from "./merkle.js";
import { checkHash, type ReceiptView } from "./receipts.js";

export interface MirrorTopicMessage {
  topic_id: string;
  sequence_number: number;
  consensus_timestamp: string;
  /** Base64. */
  message: string;
}

export interface VerifyStep {
  name: string;
  ok: boolean;
  detail: string;
}

export interface VerifyInput {
  /** Preflight's published topic, from its docs or agent card; never from the receipt. */
  expectedTopicId: string;
  /** The check response the buyer got. Its hash must match the receipt's. */
  result?: object;
}

/** Every step must pass. */
export function verifyReceipt(receipt: ReceiptView, message: MirrorTopicMessage | null, input: VerifyInput): VerifyStep[] {
  const steps: VerifyStep[] = [];
  const step = (name: string, ok: boolean, detail: string) => steps.push({ name, ok, detail });

  if (input.result !== undefined) {
    const hash = checkHash(input.result);
    step("result hash", hash === receipt.checkHash, `sha256 of the canonical result is ${hash}`);
  }
  const batch = receipt.batch;
  if (receipt.status !== "posted" || !batch || batch.topicId === null || batch.sequenceNumber === null) {
    step("posted", false, `receipt status is ${receipt.status}; its batch is not on HCS yet`);
    return steps;
  }
  step("expected topic", batch.topicId === input.expectedTopicId, `receipt names topic ${batch.topicId}, expected ${input.expectedTopicId}`);
  let root = "";
  try {
    root = rootFromProof(receipt.checkHash, batch.proof);
  } catch (err) {
    step("proof", false, String(err));
    return steps;
  }
  step("proof", root === batch.root, `proof leads to root ${root}`);

  if (!message) {
    step(
      "topic message",
      false,
      `no message ${batch.sequenceNumber} on topic ${input.expectedTopicId} yet; the mirror node can lag a few seconds behind consensus, so retry once`,
    );
    return steps;
  }
  step(
    "topic message",
    message.topic_id === input.expectedTopicId && message.sequence_number === batch.sequenceNumber,
    `topic ${message.topic_id} message ${message.sequence_number}, consensus ${message.consensus_timestamp}`,
  );
  let posted: { type?: unknown; root?: unknown; count?: unknown };
  try {
    posted = JSON.parse(Buffer.from(message.message, "base64").toString("utf8")) as typeof posted;
  } catch (err) {
    step("root on topic", false, `topic message is not JSON: ${String(err)}`);
    return steps;
  }
  step(
    "root on topic",
    posted.type === "preflight.receipts" && posted.root === root && posted.count === batch.leafCount,
    `topic message holds ${String(posted.type)} with root ${String(posted.root)} over ${String(posted.count)} checks`,
  );
  return steps;
}
