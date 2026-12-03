// HCS message fees as ledger costs. Every post spends HBAR from the HCS operator account,
// and the spend cap is debited for it before the post. The books get one cost row per
// closed UTC day, not one per post: each ledger row queues its own HCS message through
// the ledger_to_hcs trigger, so a row per post would never stop posting. A day's row
// posts the next day and is counted there, so every day after the first has at least
// one post and one fee row, even a quiet one.
//
// The amount is the same estimate the spend cap debits: HCS_FEE_USD_MICRO per 1024-byte
// chunk. Only messages recorded as posted count. An attempt that failed, a duplicate
// post by a second worker, and a repost of a message whose sequence number was lost are
// debited from the cap but not booked here. The evidence names the first and last
// message by transaction ID (the first chunk's, for a long message) and by sequence
// number, so anyone can check the count against the topic.
//
// The row is dated at the day's last millisecond. It is written at least ten minutes into
// the next day, so a row dated at the start of its day would never fall inside the
// policy's 24-hour burn window.

import type { HederaNetwork } from "./config.js";
import type { Db } from "./db.js";
import { HCS_FEE_USD_MICRO } from "./hcs.js";
import { recordLedgerRow } from "./ledger.js";

/** A day is booked only once it has been closed this long, so a post recorded just after midnight still lands in it. */
export const HCS_FEE_SETTLE_MS = 10 * 60_000;

interface PostedRow {
  day: string;
  topic_id: string;
  transaction_id: string;
  sequence_number: number;
  bytes: number;
}

interface DayFees {
  messages: number;
  chunks: number;
  topicIds: Set<string>;
  first: PostedRow;
  last: PostedRow;
}

/**
 * Writes a cost row for each closed UTC day with posts and no row yet. Returns how many were
 * written. A day that fails is skipped so later days still book; the error names every failed day.
 */
export function accrueHcsFees(db: Db, network: HederaNetwork, now: Date = new Date()): number {
  const cutoff = `${new Date(now.getTime() - HCS_FEE_SETTLE_MS).toISOString().slice(0, 10)}T00:00:00.000Z`;
  const rows = db
    .prepare(
      `SELECT substr(posted_at, 1, 10) AS day, topic_id, transaction_id, sequence_number, length(CAST(message_json AS BLOB)) AS bytes
       FROM hcs_outbox
       WHERE hcs_posted = 1 AND posted_at < ?
         AND 'hcs-fees:' || substr(posted_at, 1, 10) NOT IN (SELECT dedupe_key FROM ledger WHERE dedupe_key LIKE 'hcs-fees:%')
       ORDER BY posted_at, id`,
    )
    .all(cutoff) as unknown as PostedRow[];

  const days = new Map<string, DayFees>();
  for (const r of rows) {
    const chunks = Math.max(1, Math.ceil(r.bytes / 1024));
    const d = days.get(r.day);
    if (d) {
      d.messages++;
      d.chunks += chunks;
      d.topicIds.add(r.topic_id);
      d.last = r;
    } else {
      days.set(r.day, { messages: 1, chunks, topicIds: new Set([r.topic_id]), first: r, last: r });
    }
  }

  let written = 0;
  const failed: string[] = [];
  for (const [day, d] of days) {
    const usdMicro = d.chunks * HCS_FEE_USD_MICRO;
    try {
      const wrote = recordLedgerRow(db, {
        network,
        kind: "cost",
        direction: "out",
        counterparty: "Hedera network",
        amountAtomic: String(usdMicro),
        asset: "USD",
        usdMicro,
        purpose: "HCS message fees, one UTC day",
        evidence: {
          day,
          messages: d.messages,
          chunks: d.chunks,
          firstTransactionId: d.first.transaction_id,
          lastTransactionId: d.last.transaction_id,
          firstSequenceNumber: d.first.sequence_number,
          lastSequenceNumber: d.last.sequence_number,
          topicIds: [...d.topicIds],
          usdMicroPerChunk: HCS_FEE_USD_MICRO,
          basis:
            "spend-cap estimate per 1024-byte chunk, over messages recorded as posted; failed, duplicate and unrecorded attempts are not counted; transaction IDs are each message's first chunk",
        },
        dedupeKey: `hcs-fees:${day}`,
        at: `${day}T23:59:59.999Z`,
      });
      if (wrote) written++;
    } catch (err) {
      console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "hcs_fee_day_failed", day, messages: d.messages, error: String(err) }));
      failed.push(day);
    }
  }
  if (failed.length > 0) throw new Error(`HCS fee rows failed for ${failed.join(", ")}; ${written} other day(s) written`);
  return written;
}
