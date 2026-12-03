import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "../src/db.js";
import {
  ALERT_AFTER_FAILURES,
  createHcsWorker,
  drainOutbox,
  HCS_FEE_USD_MICRO,
  outboxStatus,
  retryDelayMs,
  type HcsPublisher,
} from "../src/hcs.js";
import { createSpendCap } from "../src/spendCap.js";
import { BATCH_MAX_AGE_MS, checkHash, readReceipt, recordReceipt } from "../src/receipts.js";

class FakePublisher implements HcsPublisher {
  topicId = "0.0.9001";
  failing = false;
  sent: string[] = [];
  async submit(message: string) {
    if (this.failing) throw new Error("UNAVAILABLE");
    this.sent.push(message);
    return { sequenceNumber: this.sent.length, transactionId: `0.0.7001@1700000000.${this.sent.length}` };
  }
}

let db: Db;
let pub: FakePublisher;
let clock: number;
const now = () => new Date(clock);
const T0 = Date.parse("2026-12-03T18:00:00.000Z");

const enqueue = (n: number) => {
  for (let i = 0; i < n; i++) db.prepare("INSERT INTO hcs_outbox (kind, message_json) VALUES ('ledger_row', ?)").run(`{"n":${i}}`);
};
const rows = () =>
  db.prepare("SELECT id, kind, hcs_posted, attempts, sequence_number, topic_id FROM hcs_outbox ORDER BY id").all() as {
    id: number;
    kind: string;
    hcs_posted: number;
    attempts: number;
    sequence_number: number | null;
    topic_id: string | null;
  }[];

/** Fail `n` posts, stepping the clock past each backoff. */
let notified: string[];
async function failTimes(n: number) {
  pub.failing = true;
  for (let i = 0; i < n; i++) {
    await drainOutbox(db, pub, { now, notify: async (title) => void notified.push(title) });
    clock += retryDelayMs(i + 1);
  }
  pub.failing = false;
}

describe("HCS outbox", () => {
  let errors: string[];

  beforeEach(() => {
    db = openDb(":memory:");
    pub = new FakePublisher();
    clock = T0;
    errors = [];
    notified = [];
    vi.spyOn(console, "error").mockImplementation((line: string) => void errors.push(line));
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("posts every row in order and records the topic and sequence number", async () => {
    enqueue(3);
    expect(await drainOutbox(db, pub, { now })).toBe(3);
    expect(pub.sent).toEqual(['{"n":0}', '{"n":1}', '{"n":2}']);
    expect(rows().map((r) => [r.hcs_posted, r.sequence_number, r.topic_id])).toEqual([
      [1, 1, "0.0.9001"],
      [1, 2, "0.0.9001"],
      [1, 3, "0.0.9001"],
    ]);
    expect(await drainOutbox(db, pub, { now })).toBe(0);
  });

  it("stops at a failed post, counts the retry, and waits out the backoff", async () => {
    enqueue(2);
    pub.failing = true;
    expect(await drainOutbox(db, pub, { now })).toBe(0);
    pub.failing = false;
    expect(rows().map((r) => r.attempts)).toEqual([1, 0]);
    // Too soon: nothing is tried.
    clock += retryDelayMs(1) - 1;
    expect(await drainOutbox(db, pub, { now })).toBe(0);
    clock += 1;
    expect(await drainOutbox(db, pub, { now })).toBe(2);
    expect(pub.sent).toEqual(['{"n":0}', '{"n":1}']);
  });

  it("alerts once after 5 failed posts and posts a gap notice when HCS recovers", async () => {
    enqueue(2);
    await failTimes(ALERT_AFTER_FAILURES + 1);
    const alerts = errors.filter((l) => JSON.parse(l).event === "alert");
    expect(alerts).toHaveLength(1);
    expect(JSON.parse(alerts[0]!)).toMatchObject({ alert: "hcs_post_failing", attempts: ALERT_AFTER_FAILURES, unposted: 2 });
    expect(notified).toEqual(["Preflight: HCS posts failing"]);
    expect(outboxStatus(db)).toEqual({ unposted: 2, oldestUnpostedAt: expect.any(String), headAttempts: ALERT_AFTER_FAILURES + 1 });

    expect(await drainOutbox(db, pub, { now })).toBe(3);
    const gap = JSON.parse(pub.sent[2]!);
    expect(gap).toMatchObject({ type: "preflight.gap", v: 1, from: new Date(T0).toISOString(), failedAttempts: 6, heldMessages: 1 });
    expect(Date.parse(gap.to)).toBeGreaterThan(T0);
    expect(rows().at(-1)).toMatchObject({ kind: "gap_notice", hcs_posted: 1 });
  });

  it("alerts again after every 5 more failures", async () => {
    enqueue(1);
    await failTimes(ALERT_AFTER_FAILURES * 2);
    expect(errors.filter((l) => JSON.parse(l).event === "alert")).toHaveLength(2);
    expect(notified).toHaveLength(2);
  });

  it("debits the spend cap for each post and holds the queue once the cap is reached", async () => {
    enqueue(3);
    const cap = createSpendCap(db, HCS_FEE_USD_MICRO * 2, now);
    expect(await drainOutbox(db, pub, { now, spendCap: cap })).toBe(2);
    expect(cap.status().spentUsdMicro).toBe(HCS_FEE_USD_MICRO * 2);
    // Held, not failed: no attempt is counted against the third row.
    expect(rows().map((r) => [r.hcs_posted, r.attempts])).toEqual([
      [1, 0],
      [1, 0],
      [0, 0],
    ]);
  });

  it("backs off rather than repost every cycle when a posted message cannot be recorded", async () => {
    enqueue(1);
    db.exec("CREATE TRIGGER no_record BEFORE UPDATE OF hcs_posted ON hcs_outbox WHEN NEW.hcs_posted = 1 BEGIN SELECT RAISE(ABORT, 'disk'); END");
    expect(await drainOutbox(db, pub, { now })).toBe(0);
    expect(rows()[0]).toMatchObject({ hcs_posted: 0, attempts: 1 });
    expect(await drainOutbox(db, pub, { now })).toBe(0);
    expect(pub.sent).toHaveLength(1);
  });

  it("lets only one of two workers on the same database send a row", async () => {
    enqueue(1);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = { ...pub, topicId: pub.topicId, submit: async (m: string) => (await gate, pub.submit(m)) };
    const first = drainOutbox(db, slow, { now });
    const second = drainOutbox(db, slow, { now });
    release();
    expect(await Promise.all([first, second])).toEqual([1, 0]);
    expect(pub.sent).toHaveLength(1);
  });

  it("posts no gap notice after a short failure", async () => {
    enqueue(1);
    await failTimes(ALERT_AFTER_FAILURES - 1);
    await drainOutbox(db, pub, { now });
    expect(rows().map((r) => r.kind)).toEqual(["ledger_row"]);
  });

  it("backs off up to 10 minutes", () => {
    expect([1, 2, 3, 6, 10, 50].map(retryDelayMs)).toEqual([15_000, 30_000, 60_000, 480_000, 600_000, 600_000]);
  });
});

describe("HCS worker cycle", () => {
  beforeEach(() => {
    db = openDb(":memory:");
    pub = new FakePublisher();
    clock = T0;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const settledReceipt = (n: number) => {
    db.prepare(
      `INSERT INTO consumed_payments (payment_id, payload_sha256, request_sha256, payer, route, network, asset, amount_atomic, status)
       VALUES (?, 'p', 'r', '0.0.8001', '/v1/check/token', 'hedera:testnet', '0.0.429274', '1000', 'settled')`,
    ).run(`pay${n}`);
    recordReceipt(db, { checkId: `c${n}`, paymentId: `pay${n}`, checkHash: checkHash({ checkId: `c${n}` }) });
    db.prepare("UPDATE receipts SET created_at = ? WHERE check_id = ?").run(new Date(T0).toISOString(), `c${n}`);
  };

  it("drains the backlog before the new batch root, then posts the root at once", async () => {
    enqueue(1);
    settledReceipt(1);
    clock = T0 + BATCH_MAX_AGE_MS;
    await createHcsWorker(db, pub, { now }).runCycle();
    expect(pub.sent).toHaveLength(2);
    expect(pub.sent[0]).toBe('{"n":0}');
    expect(JSON.parse(pub.sent[1]!)).toMatchObject({ type: "preflight.receipts", count: 1 });
    expect(readReceipt(db, "c1")).toMatchObject({ status: "posted", batch: { sequenceNumber: 2, topicId: "0.0.9001" } });
  });

  it("posts nothing when nothing is pending", async () => {
    await createHcsWorker(db, pub, { now }).runCycle();
    expect(pub.sent).toEqual([]);
  });

  it("seals batches and keeps them queued while no topic is configured", async () => {
    settledReceipt(1);
    clock = T0 + BATCH_MAX_AGE_MS;
    await createHcsWorker(db, null, { now }).runCycle();
    expect(readReceipt(db, "c1")!.status).toBe("sealed");
    expect(outboxStatus(db).unposted).toBe(1);
  });

  it("alerts when 5 cycles in a row fail", async () => {
    const titles: string[] = [];
    db.exec("DROP TABLE receipts");
    const worker = createHcsWorker(db, null, { now, notify: async (t) => void titles.push(t) });
    for (let i = 0; i < ALERT_AFTER_FAILURES; i++) await worker.runCycle();
    expect(titles).toEqual(["Preflight: HCS worker failing"]);
  });

  it("shares one cycle between overlapping calls", async () => {
    enqueue(1);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: HcsPublisher = {
      topicId: "0.0.9001",
      submit: async () => {
        await gate;
        return { sequenceNumber: 1, transactionId: "t" };
      },
    };
    const worker = createHcsWorker(db, slow, { now });
    const a = worker.runCycle();
    const b = worker.runCycle();
    expect(b).toBe(a);
    // stop() waits for the cycle in flight, so the database can close after it.
    let stopped = false;
    const stopping = worker.stop().then(() => (stopped = true));
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
    await a;
    expect(rows()[0]!.hcs_posted).toBe(1);
  });
});
