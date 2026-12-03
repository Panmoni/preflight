// Posting the outbox to the public HCS topic (R10).
//
// Each cycle drains the outbox first, then seals any receipt batch that is due,
// then drains again so a new root goes out at once. Rows post strictly in id order:
// a failed post stops the drain, and the row waits out a backoff before it is tried
// again. After 5 failed attempts the agent raises an alert (log and ntfy). When that row finally
// posts, a gap notice goes to the topic naming the outage window.
//
// A post that reached the network but timed out locally is tried again, so a
// message can appear twice on the topic. Readers dedupe by ledger id or batch root.

import type { Notify } from "./balanceAlert.js";
import type { Db } from "./db.js";
import { sealReceiptBatches } from "./receipts.js";

export interface HcsPublisher {
  topicId: string;
  /** Submits one message and waits for consensus. */
  submit(message: string): Promise<{ sequenceNumber: number; transactionId: string }>;
}

export const ALERT_AFTER_FAILURES = 5;
export const CYCLE_INTERVAL_MS = 15_000;

/** Wait before retrying a row that has failed `attempts` times: 15 s, doubling, at most 10 minutes. */
export function retryDelayMs(attempts: number): number {
  return Math.min(CYCLE_INTERVAL_MS * 2 ** Math.max(attempts - 1, 0), 10 * 60_000);
}

function log(level: "info" | "error", fields: Record<string, unknown>): void {
  const line = JSON.stringify({ at: new Date().toISOString(), level, ...fields });
  if (level === "error") console.error(line);
  else console.log(line);
}

interface OutboxRow {
  id: number;
  kind: string;
  message_json: string;
  attempts: number;
  first_failed_at: string | null;
  last_attempt_at: string | null;
}

/**
 * Posts unposted rows in order until one fails or none are left. Returns how many posted.
 * `notify` carries the alert after the fifth failed post (ntfy in production).
 */
export async function drainOutbox(
  db: Db,
  publisher: HcsPublisher,
  now: () => Date = () => new Date(),
  notify: Notify = async () => {},
): Promise<number> {
  const head = db.prepare(
    "SELECT id, kind, message_json, attempts, first_failed_at, last_attempt_at FROM hcs_outbox WHERE hcs_posted = 0 ORDER BY id LIMIT 1",
  );
  let posted = 0;
  for (;;) {
    const row = head.get() as OutboxRow | undefined;
    if (!row) return posted;
    if (row.last_attempt_at !== null && now().getTime() - Date.parse(row.last_attempt_at) < retryDelayMs(row.attempts)) return posted;

    let result: { sequenceNumber: number; transactionId: string };
    try {
      result = await publisher.submit(row.message_json);
    } catch (err) {
      recordFailure(db, row, now().toISOString(), String(err), notify);
      return posted;
    }
    recordPosted(db, row, publisher.topicId, result, now().toISOString());
    posted++;
  }
}

function recordFailure(db: Db, row: OutboxRow, at: string, error: string, notify: Notify): void {
  const attempts = row.attempts + 1;
  db.prepare(
    `UPDATE hcs_outbox SET attempts = ?, first_failed_at = COALESCE(first_failed_at, ?), last_attempt_at = ?, last_error = ?
     WHERE id = ?`,
  ).run(attempts, at, at, error, row.id);
  log("error", { event: "hcs_post_failed", outboxId: row.id, kind: row.kind, attempts, error });
  if (attempts === ALERT_AFTER_FAILURES) {
    const failingSince = row.first_failed_at ?? at;
    const unposted = unpostedCount(db);
    log("error", { event: "alert", alert: "hcs_post_failing", outboxId: row.id, attempts, failingSince, unposted, error });
    notify(
      "Preflight: HCS posts failing",
      `${attempts} failed posts to the HCS topic since ${failingSince}; ${unposted} messages waiting. Last error: ${error}`,
    ).catch((err: unknown) => log("error", { event: "alert_send_failed", alert: "hcs_post_failing", error: String(err) }));
  }
}

function recordPosted(db: Db, row: OutboxRow, topicId: string, r: { sequenceNumber: number; transactionId: string }, at: string): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `UPDATE hcs_outbox SET hcs_posted = 1, topic_id = ?, sequence_number = ?, transaction_id = ?, posted_at = ?, last_attempt_at = ?
       WHERE id = ?`,
    ).run(topicId, r.sequenceNumber, r.transactionId, at, at, row.id);
    if (row.attempts >= ALERT_AFTER_FAILURES) {
      // The topic went quiet while posts failed; say so on the topic itself.
      const notice = {
        type: "preflight.gap",
        v: 1,
        from: row.first_failed_at,
        to: at,
        failedAttempts: row.attempts,
        heldMessages: unpostedCount(db),
      };
      db.prepare("INSERT INTO hcs_outbox (kind, message_json) VALUES ('gap_notice', ?)").run(JSON.stringify(notice));
      log("info", { event: "hcs_recovered", outboxId: row.id, ...notice });
    }
    db.exec("COMMIT");
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    // The message is on the topic but not marked posted, so it will post again.
    log("error", { event: "hcs_post_record_failed", outboxId: row.id, sequenceNumber: r.sequenceNumber, error: String(err) });
    throw err;
  }
}

function unpostedCount(db: Db): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM hcs_outbox WHERE hcs_posted = 0").get() as { n: number }).n;
}

export interface OutboxStatus {
  unposted: number;
  oldestUnpostedAt: string | null;
  /** Failed attempts on the row at the head of the queue. */
  headAttempts: number;
  headLastError: string | null;
}

export function outboxStatus(db: Db): OutboxStatus {
  const head = db
    .prepare("SELECT created_at, attempts, last_error FROM hcs_outbox WHERE hcs_posted = 0 ORDER BY id LIMIT 1")
    .get() as { created_at: string; attempts: number; last_error: string | null } | undefined;
  return {
    unposted: unpostedCount(db),
    oldestUnpostedAt: head?.created_at ?? null,
    headAttempts: head?.attempts ?? 0,
    headLastError: head?.last_error ?? null,
  };
}

export interface HcsWorker {
  /** One cycle: drain, seal due batches, drain again. Overlapping calls share the cycle in flight. */
  runCycle(): Promise<void>;
  start(): void;
  stop(): void;
}

/** With no publisher (no topic configured yet), batches still seal and rows queue until one exists. */
export function createHcsWorker(
  db: Db,
  publisher: HcsPublisher | null,
  opts: { notify?: Notify; now?: () => Date } = {},
): HcsWorker {
  const now = opts.now ?? (() => new Date());
  let inFlight: Promise<void> | null = null;
  let timer: NodeJS.Timeout | undefined;

  const cycle = async () => {
    try {
      if (publisher) await drainOutbox(db, publisher, now, opts.notify);
      const sealed = sealReceiptBatches(db, now());
      if (sealed > 0) log("info", { event: "receipt_batches_sealed", batches: sealed });
      if (publisher && sealed > 0) await drainOutbox(db, publisher, now, opts.notify);
    } catch (err) {
      log("error", { event: "hcs_cycle_failed", error: String(err) });
    }
  };

  return {
    runCycle() {
      inFlight ??= cycle().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    start() {
      void this.runCycle();
      timer = setInterval(() => void this.runCycle(), CYCLE_INTERVAL_MS);
      timer.unref();
    },
    stop() {
      clearInterval(timer);
    },
  };
}
