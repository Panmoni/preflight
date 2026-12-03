// Posting the outbox to the public HCS topic (R10).
//
// Each cycle drains the outbox first, then seals any receipt batch that is due,
// then drains again so a new root goes out at once. Rows post strictly in id order:
// a failed post stops the drain, and the row waits out a backoff before it is tried
// again. After 5 failed attempts the agent raises an alert (log and ntfy), and again every
// 5 more. When that row finally posts, a gap notice goes to the topic naming the outage
// window. Each post debits the hourly spend cap first, since it spends HBAR.
//
// A post that reached the network but timed out locally is tried again, so a
// message can appear twice on the topic. Readers dedupe by ledger key or batch root.
//
// Each row is claimed before it is sent, and marked posted only if still unposted, so
// two workers on one database (old and new container during a deploy) never both send it.

import type { Notify } from "./balanceAlert.js";
import type { Db } from "./db.js";
import { sealReceiptBatches } from "./receipts.js";
import { SpendCapExceeded, type SpendCap } from "./spendCap.js";

export interface HcsPublisher {
  topicId: string;
  /** Submits one message and waits for consensus. */
  submit(message: string): Promise<{ sequenceNumber: number; transactionId: string }>;
}

// Plan § "HCS posts can fail": alert after 5 failed attempts. It repeats every 5 more, so
// a row that can never post (and blocks the queue behind it) keeps paging someone.
export const ALERT_AFTER_FAILURES = 5;
export const CYCLE_INTERVAL_MS = 15_000;
/** Debited from the hourly spend cap per 1024-byte chunk before each post (plan: about $0.0008 a message). */
export const HCS_FEE_USD_MICRO = 800;

/** Wait before retrying a row that has failed `attempts` times: 15 s, doubling, at most 10 minutes. */
export function retryDelayMs(attempts: number): number {
  return Math.min(CYCLE_INTERVAL_MS * 2 ** Math.max(attempts - 1, 0), 10 * 60_000);
}

function log(level: "info" | "warn" | "error", fields: Record<string, unknown>): void {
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

export interface DrainOptions {
  now?: () => Date;
  /** Carries the alert after every fifth failed post (ntfy in production). */
  notify?: Notify;
  /** Each post debits the hourly spend cap first; a refused debit holds the queue until the next window. */
  spendCap?: SpendCap;
}

/** Posts unposted rows in order until one fails, the spend cap refuses, or none are left. Returns how many posted. */
export async function drainOutbox(db: Db, publisher: HcsPublisher, opts: DrainOptions = {}): Promise<number> {
  const now = opts.now ?? (() => new Date());
  const notify = opts.notify ?? (async () => {});
  const head = db.prepare(
    "SELECT id, kind, message_json, attempts, first_failed_at, last_attempt_at FROM hcs_outbox WHERE hcs_posted = 0 ORDER BY id LIMIT 1",
  );
  let posted = 0;
  for (;;) {
    const row = head.get() as OutboxRow | undefined;
    if (!row) return posted;
    if (row.last_attempt_at !== null && now().getTime() - Date.parse(row.last_attempt_at) < retryDelayMs(row.attempts)) return posted;

    if (opts.spendCap) {
      const chunks = Math.max(1, Math.ceil(Buffer.byteLength(row.message_json) / 1024));
      try {
        opts.spendCap.debit(chunks * HCS_FEE_USD_MICRO, `hcs post outbox:${row.id}`);
      } catch (err) {
        if (!(err instanceof SpendCapExceeded)) throw err;
        // Not a failed post: nothing was sent. The queue waits for the next hour's window.
        log("warn", { event: "hcs_post_deferred", reason: "spend_cap", outboxId: row.id });
        return posted;
      }
    }

    // Claim the row: only the worker whose update lands sends it.
    const claimedAt = now().toISOString();
    const claim = db
      .prepare("UPDATE hcs_outbox SET last_attempt_at = ? WHERE id = ? AND hcs_posted = 0 AND last_attempt_at IS ?")
      .run(claimedAt, row.id, row.last_attempt_at);
    if (claim.changes !== 1) return posted;

    let result: { sequenceNumber: number; transactionId: string };
    try {
      result = await publisher.submit(row.message_json);
    } catch (err) {
      recordFailure(db, row, now().toISOString(), String(err), notify);
      return posted;
    }
    try {
      recordPosted(db, row, publisher.topicId, result, now().toISOString());
    } catch (err) {
      // The message is on the topic but not marked posted. Count it as a failed attempt,
      // so the repost waits out the backoff and alerts, rather than paying every cycle.
      recordFailure(db, row, now().toISOString(), `posted as sequence ${result.sequenceNumber} but not recorded: ${String(err)}`, notify);
      return posted;
    }
    posted++;
  }
}

function recordFailure(db: Db, row: OutboxRow, at: string, error: string, notify: Notify): void {
  const attempts = row.attempts + 1;
  // Logged before the write, so the post error survives even if the database write fails.
  log("error", { event: "hcs_post_failed", outboxId: row.id, kind: row.kind, attempts, error });
  db.prepare(
    `UPDATE hcs_outbox SET attempts = ?, first_failed_at = COALESCE(first_failed_at, ?), last_attempt_at = ?, last_error = ?
     WHERE id = ?`,
  ).run(attempts, at, at, error, row.id);
  if (attempts % ALERT_AFTER_FAILURES === 0) {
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
    const { changes } = db
      .prepare(
        `UPDATE hcs_outbox SET hcs_posted = 1, topic_id = ?, sequence_number = ?, transaction_id = ?, posted_at = ?, last_attempt_at = ?
         WHERE id = ? AND hcs_posted = 0`,
      )
      .run(topicId, r.sequenceNumber, r.transactionId, at, at, row.id);
    if (changes !== 1) {
      // Another worker recorded this row first; its sequence number stands.
      log("error", { event: "hcs_post_duplicate", outboxId: row.id, sequenceNumber: r.sequenceNumber, transactionId: r.transactionId });
    } else if (row.attempts >= ALERT_AFTER_FAILURES) {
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

/** Public on /v1/ledger: counts only. The raw post error stays in the logs and the database. */
export interface OutboxStatus {
  unposted: number;
  oldestUnpostedAt: string | null;
  /** Failed attempts on the row at the head of the queue. */
  headAttempts: number;
}

export function outboxStatus(db: Db): OutboxStatus {
  const head = db
    .prepare("SELECT created_at, attempts FROM hcs_outbox WHERE hcs_posted = 0 ORDER BY id LIMIT 1")
    .get() as { created_at: string; attempts: number } | undefined;
  return {
    unposted: unpostedCount(db),
    oldestUnpostedAt: head?.created_at ?? null,
    headAttempts: head?.attempts ?? 0,
  };
}

export interface HcsWorker {
  /** One cycle: drain, seal due batches, drain again. Overlapping calls share the cycle in flight. */
  runCycle(): Promise<void>;
  start(): void;
  /** Stops the timer; resolves once any cycle in flight has finished, so the database can close. */
  stop(): Promise<void>;
}

/** With no publisher (no topic configured yet), batches still seal and rows queue until one exists. */
export function createHcsWorker(db: Db, publisher: HcsPublisher | null, opts: DrainOptions = {}): HcsWorker {
  const now = opts.now ?? (() => new Date());
  let inFlight: Promise<void> | null = null;
  let timer: NodeJS.Timeout | undefined;

  const notify = opts.notify ?? (async () => {});
  let failedCycles = 0;

  // A step that throws is logged, and every fifth failing cycle in a row alerts, so a
  // broken database or seal never fails quietly. Drain and seal fail independently.
  const step = async (name: string, fn: () => unknown): Promise<boolean> => {
    try {
      await fn();
      return true;
    } catch (err) {
      log("error", { event: "hcs_cycle_failed", step: name, error: String(err) });
      return false;
    }
  };

  const cycle = async () => {
    let sealed = 0;
    const ok = [
      publisher ? await step("drain", () => drainOutbox(db, publisher, opts)) : true,
      await step("seal", () => {
        sealed = sealReceiptBatches(db, now());
        if (sealed > 0) log("info", { event: "receipt_batches_sealed", batches: sealed });
      }),
      publisher && sealed > 0 ? await step("drain", () => drainOutbox(db, publisher, opts)) : true,
    ].every(Boolean);
    failedCycles = ok ? 0 : failedCycles + 1;
    if (failedCycles > 0 && failedCycles % ALERT_AFTER_FAILURES === 0) {
      log("error", { event: "alert", alert: "hcs_cycle_failing", failedCycles });
      notify("Preflight: HCS worker failing", `${failedCycles} HCS worker cycles in a row failed; see hcs_cycle_failed in the logs.`).catch(
        (err: unknown) => log("error", { event: "alert_send_failed", alert: "hcs_cycle_failing", error: String(err) }),
      );
    }
  };

  const runCycle = () => {
    inFlight ??= cycle().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  return {
    runCycle,
    start() {
      void runCycle();
      timer = setInterval(() => void runCycle(), CYCLE_INTERVAL_MS);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      await inFlight;
    },
  };
}
