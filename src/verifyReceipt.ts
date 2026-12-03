// Checks one receipt against the HCS topic (R10). Pure: the caller fetches the
// receipt from /v1/receipts/:checkId and the topic message from a mirror node.

import type { HederaNetwork } from "./config.js";
import { rootFromProof } from "./merkle.js";
import type { ReceiptView } from "./receipts.js";
import { checkHash } from "./receipts.js";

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

export function mirrorNodeUrl(network: HederaNetwork): string {
  return network === "hedera:mainnet" ? "https://mainnet-public.mirrornode.hedera.com" : "https://testnet.mirrornode.hedera.com";
}

/**
 * Every step must pass. `result`, when given, is the check response the buyer got;
 * its hash must match the receipt, so the receipt is proved to cover that verdict.
 */
export function verifyReceipt(receipt: ReceiptView, message: MirrorTopicMessage | null, result?: object): VerifyStep[] {
  const steps: VerifyStep[] = [];
  const step = (name: string, ok: boolean, detail: string) => steps.push({ name, ok, detail });

  if (result !== undefined) {
    const hash = checkHash(result);
    step("result hash", hash === receipt.checkHash, `sha256 of the canonical result is ${hash}`);
  }
  const batch = receipt.batch;
  if (receipt.status !== "posted" || !batch || batch.topicId === null || batch.sequenceNumber === null) {
    step("posted", false, `receipt status is ${receipt.status}; its batch is not on HCS yet`);
    return steps;
  }
  let root = "";
  try {
    root = rootFromProof(receipt.checkHash, batch.proof);
  } catch (err) {
    step("proof", false, String(err));
    return steps;
  }
  step("proof", root === batch.root, `proof leads to root ${root}`);

  if (!message) {
    step("topic message", false, `no message ${batch.sequenceNumber} on topic ${batch.topicId}`);
    return steps;
  }
  step(
    "topic message",
    message.topic_id === batch.topicId && message.sequence_number === batch.sequenceNumber,
    `topic ${message.topic_id} message ${message.sequence_number}, consensus ${message.consensus_timestamp}`,
  );
  let posted: { type?: unknown; root?: unknown } = {};
  try {
    posted = JSON.parse(Buffer.from(message.message, "base64").toString("utf8")) as typeof posted;
  } catch {
    // Left empty: the root check below fails.
  }
  step(
    "root on topic",
    posted.type === "preflight.receipts" && posted.root === root,
    `topic message holds ${String(posted.type)} with root ${String(posted.root)}`,
  );
  return steps;
}
