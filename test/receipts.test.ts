import { beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/db.js";
import { merkleRoot, rootFromProof } from "../src/merkle.js";
import { canonicalHash } from "../src/canonical.js";
import {
  BATCH_MAX_AGE_MS,
  checkHash,
  pendingReceiptCount,
  readReceipt,
  recordReceipt,
  sealReceiptBatches,
} from "../src/receipts.js";

let db: Db;
const T0 = Date.parse("2026-12-03T18:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

/** A served check whose payment is in `status`, created at `at`. */
function served(n: number, at: number, status = "settled"): string {
  const checkId = `c${n}`;
  db.prepare(
    `INSERT INTO consumed_payments (payment_id, payload_sha256, request_sha256, payer, route, network, asset, amount_atomic, status)
     VALUES (?, 'p', 'r', '0.0.8001', '/v1/check/token', 'hedera:testnet', '0.0.429274', '1000', ?)`,
  ).run(`pay${n}`, status);
  recordReceipt(db, { checkId, paymentId: `pay${n}`, checkHash: checkHash({ checkId, verdict: "warn" }) });
  db.prepare("UPDATE receipts SET created_at = ? WHERE check_id = ?").run(iso(at), checkId);
  return checkId;
}

const outbox = () =>
  db.prepare("SELECT kind, message_json FROM hcs_outbox ORDER BY id").all() as { kind: string; message_json: string }[];

describe("receipts", () => {
  beforeEach(() => {
    db = openDb(":memory:");
  });

  it("hashes the canonical result without its receipt field", () => {
    const result = { verdict: "warn", checkId: "c1", reasons: ["a"] };
    expect(checkHash({ ...result, receipt: { status: "pending" } })).toBe(checkHash({ reasons: ["a"], checkId: "c1", verdict: "warn" }));
    expect(checkHash(result)).toBe(canonicalHash(result));
  });

  it("posts nothing when nothing is pending", () => {
    expect(sealReceiptBatches(db, new Date(T0 + 3_600_000))).toBe(0);
    expect(outbox()).toEqual([]);
  });

  it("holds fewer than 50 receipts until the oldest has waited 10 minutes", () => {
    served(1, T0);
    served(2, T0 + 60_000);
    expect(sealReceiptBatches(db, new Date(T0 + BATCH_MAX_AGE_MS - 1))).toBe(0);
    expect(pendingReceiptCount(db)).toBe(2);
    expect(sealReceiptBatches(db, new Date(T0 + BATCH_MAX_AGE_MS))).toBe(1);
    expect(pendingReceiptCount(db)).toBe(0);
    const [msg] = outbox();
    expect(msg!.kind).toBe("receipt_root");
    expect(JSON.parse(msg!.message_json)).toMatchObject({ type: "preflight.receipts", v: 1, count: 2, from: iso(T0), to: iso(T0 + 60_000) });
  });

  it("seals at 50 receipts without waiting, and keeps the rest pending", () => {
    for (let i = 0; i < 53; i++) served(i, T0 + i);
    expect(sealReceiptBatches(db, new Date(T0 + 1_000))).toBe(1);
    expect(pendingReceiptCount(db)).toBe(3);
    expect(JSON.parse(outbox()[0]!.message_json).count).toBe(50);
  });

  it("never batches a receipt whose payment did not settle", () => {
    served(1, T0, "settle_failed");
    served(2, T0, "released");
    expect(sealReceiptBatches(db, new Date(T0 + BATCH_MAX_AGE_MS))).toBe(0);
    expect(readReceipt(db, "c1")).toBeNull();
  });

  it("serves a proof that leads to the posted root", () => {
    const ids = [1, 2, 3].map((n) => served(n, T0 + n));
    sealReceiptBatches(db, new Date(T0 + BATCH_MAX_AGE_MS + 10));
    const sealed = readReceipt(db, ids[1]!)!;
    expect(sealed.status).toBe("sealed");
    expect(sealed.batch).toMatchObject({ leafIndex: 1, leafCount: 3, topicId: null, sequenceNumber: null });
    expect(rootFromProof(sealed.checkHash, sealed.batch!.proof)).toBe(sealed.batch!.root);
    expect(JSON.parse(outbox()[0]!.message_json).root).toBe(sealed.batch!.root);

    db.prepare(
      "UPDATE hcs_outbox SET hcs_posted = 1, topic_id = '0.0.9001', sequence_number = 7, transaction_id = 't', posted_at = 'now'",
    ).run();
    expect(readReceipt(db, ids[1]!)).toMatchObject({ status: "posted", batch: { topicId: "0.0.9001", sequenceNumber: 7 } });
  });

  it("reports a settled receipt as pending before its batch seals", () => {
    served(1, T0);
    expect(readReceipt(db, "c1")).toMatchObject({ status: "pending", batch: null });
    expect(readReceipt(db, "nope")).toBeNull();
  });

  it("keeps one receipt per payment: a retry replaces an unbatched one, never a batched one", () => {
    served(1, T0);
    recordReceipt(db, { checkId: "retry", paymentId: "pay1", checkHash: checkHash({ checkId: "retry" }) });
    expect(readReceipt(db, "c1")).toBeNull();
    expect(readReceipt(db, "retry")!.status).toBe("pending");
    sealReceiptBatches(db, new Date(Date.now() + BATCH_MAX_AGE_MS));
    expect(() => recordReceipt(db, { checkId: "late", paymentId: "pay1", checkHash: checkHash({ checkId: "late" }) })).toThrow(
      /already has a published receipt/,
    );
  });

  it("builds the batch root from the receipts in order", () => {
    const hashes = [1, 2].map((n) => {
      served(n, T0 + n);
      return readReceipt(db, `c${n}`)!.checkHash;
    });
    sealReceiptBatches(db, new Date(T0 + BATCH_MAX_AGE_MS + 10));
    expect(readReceipt(db, "c1")!.batch!.root).toBe(merkleRoot(hashes));
  });
});
