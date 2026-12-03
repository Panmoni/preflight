import { describe, expect, it } from "vitest";
import { merkleProof, merkleRoot } from "../src/merkle.js";
import { checkHash, type ReceiptView } from "../src/receipts.js";
import { verifyReceipt, type MirrorTopicMessage } from "../src/verifyReceipt.js";

const results = [1, 2, 3].map((n) => ({ checkId: `c${n}`, verdict: "warn", score: 50 }));
const hashes = results.map(checkHash);
const root = merkleRoot(hashes);

const receipt: ReceiptView = {
  checkId: "c2",
  checkHash: hashes[1]!,
  status: "posted",
  batch: {
    root,
    leafCount: 3,
    leafIndex: 1,
    proof: merkleProof(hashes, 1),
    topicId: "0.0.9001",
    sequenceNumber: 4,
    transactionId: "0.0.7002@1700000000.1",
    postedAt: "2026-12-03T18:10:00.000Z",
  },
};

const onTopic = (body: object): MirrorTopicMessage => ({
  topic_id: "0.0.9001",
  sequence_number: 4,
  consensus_timestamp: "1764785400.000000001",
  message: Buffer.from(JSON.stringify(body)).toString("base64"),
});
const rootMessage = onTopic({ type: "preflight.receipts", v: 1, root, count: 3 });
const TOPIC = "0.0.9001";
const failed = (steps: { name: string; ok: boolean }[]) => steps.filter((s) => !s.ok).map((s) => s.name);

describe("verifyReceipt", () => {
  it("passes a posted receipt whose root is on the topic, with the buyer's response", () => {
    const response = { ...results[1]!, receipt: { checkHash: hashes[1], status: "pending" } };
    const steps = verifyReceipt(receipt, rootMessage, { expectedTopicId: TOPIC, result: response });
    expect(steps.map((s) => s.name)).toEqual(["result hash", "expected topic", "proof", "topic message", "root on topic"]);
    expect(failed(steps)).toEqual([]);
  });

  it("fails a response that is not the one the receipt covers", () => {
    expect(failed(verifyReceipt(receipt, rootMessage, { expectedTopicId: TOPIC, result: { ...results[1]!, verdict: "allow" } }))).toEqual([
      "result hash",
    ]);
  });

  it("fails when the topic holds a different root", () => {
    expect(failed(verifyReceipt(receipt, onTopic({ type: "preflight.receipts", root: "0".repeat(64) }), { expectedTopicId: TOPIC }))).toEqual(["root on topic"]);
    expect(failed(verifyReceipt(receipt, { ...rootMessage, message: "not json" }, { expectedTopicId: TOPIC }))).toEqual(["root on topic"]);
  });

  it("fails a tampered proof, a missing message and a message from the wrong place", () => {
    const tampered = { ...receipt, batch: { ...receipt.batch!, proof: merkleProof(hashes, 0) } };
    expect(failed(verifyReceipt(tampered, rootMessage, { expectedTopicId: TOPIC }))).toContain("proof");
    expect(failed(verifyReceipt(receipt, null, { expectedTopicId: TOPIC }))).toEqual(["topic message"]);
    expect(failed(verifyReceipt(receipt, { ...rootMessage, sequence_number: 5 }, { expectedTopicId: TOPIC }))).toEqual(["topic message"]);
  });

  it("fails a receipt that names another topic, or a root over a different count", () => {
    const elsewhere = { ...receipt, batch: { ...receipt.batch!, topicId: "0.0.6666" } };
    expect(failed(verifyReceipt(elsewhere, rootMessage, { expectedTopicId: TOPIC }))).toEqual(["expected topic"]);
    expect(failed(verifyReceipt(receipt, onTopic({ type: "preflight.receipts", root, count: 2 }), { expectedTopicId: TOPIC }))).toEqual([
      "root on topic",
    ]);
  });

  it("fails a receipt whose batch is not on HCS yet", () => {
    expect(failed(verifyReceipt({ ...receipt, status: "pending", batch: null }, null, { expectedTopicId: TOPIC }))).toEqual(["posted"]);
  });
});
