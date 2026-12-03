// Check receipts (R10): every paid check result is hashed, and the hashes are
// batched into a Merkle tree whose root goes to the public HCS topic.
//
// checkHash = sha256 of the result as canonical JSON (keys sorted at every level,
// no whitespace), without its `receipt` and `signature` fields. A buyer recomputes
// it from the response it got, walks the proof to the root, and finds that root in
// the topic message at the receipt's sequence number.
//
// A batch is sealed when 50 settled receipts are waiting, or when the oldest has
// waited 10 minutes. Nothing is sealed, and nothing posted, while none are waiting.
// (Plan § "Batch the receipts": the idle cost of a fixed schedule exceeds the revenue.)

import type { Db } from "./db.js";
import { merkleProof, merkleRoot, type ProofStep } from "./merkle.js";
import { canonicalHash } from "./canonical.js";

export const BATCH_MAX_LEAVES = 50;
export const BATCH_MAX_AGE_MS = 10 * 60_000;

/** The hash a receipt commits to: the check result without its `receipt` and `signature` fields. */
export function checkHash(result: object): string {
  const { receipt: _receipt, signature: _signature, ...rest } = result as Record<string, unknown>;
  return canonicalHash(rest);
}

/**
 * Records the receipt for a payment's result. A payment that was released and is
 * now retried replaces its earlier, unbatched receipt; a batched one never changes.
 */
export function recordReceipt(db: Db, r: { checkId: string; paymentId: string; checkHash: string }): void {
  const { changes } = db
    .prepare(
      `INSERT INTO receipts (check_id, payment_id, check_hash) VALUES (?, ?, ?)
       ON CONFLICT (payment_id) DO UPDATE SET check_id = excluded.check_id, check_hash = excluded.check_hash,
         created_at = excluded.created_at
       WHERE receipts.batch_id IS NULL`,
    )
    .run(r.checkId, r.paymentId, r.checkHash);
  if (changes !== 1) throw new Error(`payment ${r.paymentId} already has a published receipt`);
}

function inTransaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw err;
  }
}

// Only receipts whose payment settled are published: a withheld result is never on the topic.
const WAITING = `FROM receipts r JOIN consumed_payments c ON c.payment_id = r.payment_id
  WHERE r.batch_id IS NULL AND c.status = 'settled'`;

/** Seals every batch that is due. Returns the number of batches sealed. */
export function sealReceiptBatches(db: Db, now: Date = new Date()): number {
  const waiting = db.prepare(`SELECT r.check_id, r.check_hash, r.created_at ${WAITING} ORDER BY r.created_at, r.check_id`).all() as {
    check_id: string;
    check_hash: string;
    created_at: string;
  }[];
  let sealed = 0;
  for (let start = 0; start < waiting.length; start += BATCH_MAX_LEAVES) {
    const batch = waiting.slice(start, start + BATCH_MAX_LEAVES);
    const full = batch.length === BATCH_MAX_LEAVES;
    if (!full && now.getTime() - Date.parse(batch[0]!.created_at) < BATCH_MAX_AGE_MS) break;
    sealBatch(db, batch);
    sealed++;
  }
  return sealed;
}

function sealBatch(db: Db, batch: { check_id: string; check_hash: string; created_at: string }[]): void {
  const root = merkleRoot(batch.map((r) => r.check_hash));
  const message = {
    type: "preflight.receipts",
    v: 1,
    root,
    count: batch.length,
    from: batch[0]!.created_at,
    to: batch.at(-1)!.created_at,
  };
  inTransaction(db, () => {
    const outbox = db.prepare("INSERT INTO hcs_outbox (kind, message_json) VALUES ('receipt_root', ?)").run(JSON.stringify(message));
    const { lastInsertRowid: batchId } = db
      .prepare("INSERT INTO receipt_batches (root, leaf_count, outbox_id) VALUES (?, ?, ?)")
      .run(root, batch.length, outbox.lastInsertRowid);
    const assign = db.prepare("UPDATE receipts SET batch_id = ?, leaf_index = ? WHERE check_id = ? AND batch_id IS NULL");
    batch.forEach((r, i) => {
      if (assign.run(batchId, i, r.check_id).changes !== 1) throw new Error(`receipt ${r.check_id} was batched twice`);
    });
  });
}

export interface ReceiptView {
  checkId: string;
  checkHash: string;
  /** pending: waiting for its batch; sealed: in a batch not yet on HCS; posted: on HCS. */
  status: "pending" | "sealed" | "posted";
  batch: {
    root: string;
    leafCount: number;
    leafIndex: number;
    proof: ProofStep[];
    topicId: string | null;
    sequenceNumber: number | null;
    transactionId: string | null;
    postedAt: string | null;
  } | null;
}

/** A settled check's receipt, with its proof once batched. Null for an unknown or unpaid check. */
export function readReceipt(db: Db, checkId: string): ReceiptView | null {
  const row = db
    .prepare(
      `SELECT r.check_hash, r.batch_id, r.leaf_index, b.root, b.leaf_count,
              o.hcs_posted, o.topic_id, o.sequence_number, o.transaction_id, o.posted_at
       FROM receipts r
       JOIN consumed_payments c ON c.payment_id = r.payment_id AND c.status = 'settled'
       LEFT JOIN receipt_batches b ON b.id = r.batch_id
       LEFT JOIN hcs_outbox o ON o.id = b.outbox_id
       WHERE r.check_id = ?`,
    )
    .get(checkId) as
    | {
        check_hash: string;
        batch_id: number | null;
        leaf_index: number | null;
        root: string | null;
        leaf_count: number | null;
        hcs_posted: number | null;
        topic_id: string | null;
        sequence_number: number | null;
        transaction_id: string | null;
        posted_at: string | null;
      }
    | undefined;
  if (!row) return null;
  if (row.batch_id === null) return { checkId, checkHash: row.check_hash, status: "pending", batch: null };

  const leaves = (
    db.prepare("SELECT check_hash FROM receipts WHERE batch_id = ? ORDER BY leaf_index").all(row.batch_id) as { check_hash: string }[]
  ).map((r) => r.check_hash);
  const posted = row.hcs_posted === 1;
  return {
    checkId,
    checkHash: row.check_hash,
    status: posted ? "posted" : "sealed",
    batch: {
      root: row.root!,
      leafCount: row.leaf_count!,
      leafIndex: row.leaf_index!,
      proof: merkleProof(leaves, row.leaf_index!),
      topicId: posted ? row.topic_id : null,
      sequenceNumber: posted ? row.sequence_number : null,
      transactionId: posted ? row.transaction_id : null,
      postedAt: posted ? row.posted_at : null,
    },
  };
}

/** Receipts waiting for a batch. */
export function pendingReceiptCount(db: Db): number {
  return (db.prepare(`SELECT COUNT(*) AS n ${WAITING}`).get() as { n: number }).n;
}
