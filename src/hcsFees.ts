// HCS message fees as ledger costs. Every post spends HBAR from the HCS operator account,
// and the spend cap is debited for it before the post. The books get one cost row per
// closed UTC day, not one per post: each ledger row queues its own HCS message through
// the ledger_to_hcs trigger, so a row per post would never stop posting. A day's row
// posts the next day and is counted there.
//
// The amount is the same estimate the spend cap debits: HCS_FEE_USD_MICRO per 1024-byte
// chunk. Only posted messages count. The evidence names the first and last transaction,
// so anyone can check the count against the topic.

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
  bytes: number;
}

interface DayFees {
  messages: number;
  chunks: number;
  topicIds: Set<string>;
  first: string;
  last: string;
}

/** Writes a cost row for each closed UTC day with posts and no row yet. Returns how many were written. */
export function accrueHcsFees(db: Db, network: HederaNetwork, now: Date = new Date()): number {
  const cutoff = `${new Date(now.getTime() - HCS_FEE_SETTLE_MS).toISOString().slice(0, 10)}T00:00:00.000Z`;
  const rows = db
    .prepare(
      `SELECT substr(posted_at, 1, 10) AS day, topic_id, transaction_id, length(CAST(message_json AS BLOB)) AS bytes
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
      d.last = r.transaction_id;
    } else {
      days.set(r.day, { messages: 1, chunks, topicIds: new Set([r.topic_id]), first: r.transaction_id, last: r.transaction_id });
    }
  }

  let written = 0;
  for (const [day, d] of days) {
    const usdMicro = d.chunks * HCS_FEE_USD_MICRO;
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
        firstTransactionId: d.first,
        lastTransactionId: d.last,
        topicIds: [...d.topicIds],
        usdMicroPerChunk: HCS_FEE_USD_MICRO,
        basis: "spend-cap estimate per 1024-byte chunk",
      },
      dedupeKey: `hcs-fees:${day}`,
      at: `${day}T00:00:00.000Z`,
    });
    if (wrote) written++;
  }
  return written;
}
