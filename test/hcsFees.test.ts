import { describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/db.js";
import { HCS_FEE_USD_MICRO } from "../src/hcs.js";
import { accrueHcsFees } from "../src/hcsFees.js";
import { readLedger } from "../src/ledger.js";
import { netBurnUsdMicro } from "../src/policy.js";

let seq = 0;
/** A message already on the topic, posted at `postedAt`. */
function posted(db: Db, postedAt: string, message = '{"type":"test"}'): string {
  const txId = `0.0.7002@${1_700_000_000 + ++seq}.0`;
  db.prepare(
    `INSERT INTO hcs_outbox (kind, message_json, hcs_posted, posted_at, topic_id, sequence_number, transaction_id)
     VALUES ('policy_event', ?, 1, ?, '0.0.9001', ?, ?)`,
  ).run(message, postedAt, seq, txId);
  return txId;
}

const feeRows = (db: Db) => readLedger(db, "hedera:testnet").rows.filter((r) => r.purpose.startsWith("HCS message fees"));

describe("HCS fee accrual", () => {
  it("books one cost row per closed UTC day, naming the count and the first and last transaction", () => {
    const db = openDb(":memory:");
    const first = posted(db, "2026-12-03T08:00:00.000Z");
    posted(db, "2026-12-03T12:00:00.000Z", "x".repeat(1500));
    const last = posted(db, "2026-12-03T23:59:59.999Z");
    posted(db, "2026-12-04T09:00:00.000Z");

    expect(accrueHcsFees(db, "hedera:testnet", new Date("2026-12-04T12:00:00Z"))).toBe(1);
    const rows = feeRows(db);
    expect(rows).toHaveLength(1);
    // Three messages, one of them two chunks long.
    expect(rows[0]).toMatchObject({
      kind: "cost",
      direction: "out",
      asset: "USD",
      timestamp: "2026-12-03T23:59:59.999Z",
      evidence: { day: "2026-12-03", messages: 3, chunks: 4, firstTransactionId: first, lastTransactionId: last, topicIds: ["0.0.9001"] },
    });
    expect(rows[0]?.amount).toBe(String(4 * HCS_FEE_USD_MICRO));
  });

  it("writes each day once, and its own ledger message counts toward the day it posts", () => {
    const db = openDb(":memory:");
    posted(db, "2026-12-03T08:00:00.000Z");
    expect(accrueHcsFees(db, "hedera:testnet", new Date("2026-12-04T01:00:00Z"))).toBe(1);
    expect(accrueHcsFees(db, "hedera:testnet", new Date("2026-12-04T23:00:00Z"))).toBe(0);

    // The fee row queued one message; it posts on Dec 4 and is booked with that day.
    const queued = db.prepare("SELECT COUNT(*) AS n FROM hcs_outbox WHERE hcs_posted = 0").get() as { n: number };
    expect(queued.n).toBe(1);
    posted(db, "2026-12-04T01:00:05.000Z");
    expect(accrueHcsFees(db, "hedera:testnet", new Date("2026-12-05T01:00:00Z"))).toBe(1);
    expect(accrueHcsFees(db, "hedera:testnet", new Date("2026-12-05T02:00:00Z"))).toBe(0);
    expect(feeRows(db).map((r) => r.evidence)).toMatchObject([{ day: "2026-12-04", messages: 1 }, { day: "2026-12-03", messages: 1 }]);
  });

  it("waits out the settle window after midnight before booking a day", () => {
    const db = openDb(":memory:");
    posted(db, "2026-12-03T23:59:00.000Z");
    expect(accrueHcsFees(db, "hedera:testnet", new Date("2026-12-04T00:05:00Z"))).toBe(0);
    posted(db, "2026-12-03T23:59:59.000Z");
    expect(accrueHcsFees(db, "hedera:testnet", new Date("2026-12-04T00:11:00Z"))).toBe(1);
    expect(feeRows(db)[0]?.evidence).toMatchObject({ messages: 2 });
  });

  it("names the first and last sequence numbers and falls inside the next 24-hour burn window", () => {
    const db = openDb(":memory:");
    posted(db, "2026-12-03T08:00:00.000Z");
    posted(db, "2026-12-03T09:00:00.000Z");
    const now = new Date("2026-12-04T00:30:00Z");
    accrueHcsFees(db, "hedera:testnet", now);
    const row = feeRows(db)[0];
    expect(row?.evidence.lastSequenceNumber).toBe((row?.evidence.firstSequenceNumber as number) + 1);
    // The policy's burn reads the last 24 hours; the fee row must be in it.
    expect(netBurnUsdMicro(db, new Date(now.getTime() - 86_400_000).toISOString())).toBeGreaterThanOrEqual(2 * HCS_FEE_USD_MICRO);
  });

  it("books later days when one day fails, then throws naming the failed day", () => {
    const db = openDb(":memory:");
    // A posted row whose transaction ID is malformed fails the ledger's evidence check.
    db.prepare(
      `INSERT INTO hcs_outbox (kind, message_json, hcs_posted, posted_at, topic_id, sequence_number, transaction_id)
       VALUES ('policy_event', '{}', 1, '2026-12-02T08:00:00.000Z', '0.0.9001', 1, 'bad')`,
    ).run();
    posted(db, "2026-12-03T08:00:00.000Z");
    expect(() => accrueHcsFees(db, "hedera:testnet", new Date("2026-12-04T12:00:00Z"))).toThrow(/failed for 2026-12-02; 1 other day/);
    expect(feeRows(db).map((r) => r.evidence.day)).toEqual(["2026-12-03"]);
  });

  it("ignores messages not yet posted and writes nothing on a quiet day", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO hcs_outbox (kind, message_json, created_at) VALUES ('policy_event', '{}', '2026-12-03T08:00:00.000Z')").run();
    expect(accrueHcsFees(db, "hedera:testnet", new Date("2026-12-05T00:00:00Z"))).toBe(0);
    expect(feeRows(db)).toHaveLength(0);
  });
});
