import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { assertDbNetwork, openDb, SCHEMA_VERSION } from "../src/db.js";

describe("openDb", () => {
  it("creates the tables", () => {
    const db = openDb(":memory:");
    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => r.name);
    expect(names).toEqual([
      "consumed_payments",
      "hcs_outbox",
      "ledger",
      "payment_events",
      "policy_events",
      "receipt_batches",
      "receipts",
      "spend_cap",
      "verdict_cache",
    ]);
  });

  it("queues every ledger row for HCS in the same transaction as the insert", () => {
    const db = openDb(":memory:");
    db.prepare(
      `INSERT INTO ledger (created_at, network, kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose, tx_id, evidence_json, dedupe_key)
       VALUES ('2026-12-03T18:00:00.000Z', 'hedera:testnet', 'revenue_external', 'in', '0.0.8001', '1000', '0.0.429274', 1000, 'x402 payment', '0.0.8001@1.5', '{"paymentId":"p1"}', 'k1')`,
    ).run();
    const row = db.prepare("SELECT kind, message_json, hcs_posted, attempts FROM hcs_outbox").get() as Record<string, unknown>;
    expect(row).toMatchObject({ kind: "ledger_row", hcs_posted: 0, attempts: 0 });
    expect(JSON.parse(row.message_json as string)).toEqual({
      type: "preflight.ledger",
      v: 1,
      key: "k1",
      id: 1,
      at: "2026-12-03T18:00:00.000Z",
      kind: "revenue_external",
      direction: "in",
      counterparty: "0.0.8001",
      amount: "1000",
      asset: "0.0.429274",
      usdMicro: 1000,
      purpose: "x402 payment",
      txId: "0.0.8001@1.5",
      evidence: { paymentId: "p1" },
    });
    // A row the dedupe key turns away queues nothing.
    db.prepare(
      `INSERT INTO ledger (network, kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose, dedupe_key)
       VALUES ('hedera:testnet', 'cost', 'out', 'x', '1', 'USD', 1, 'p', 'k1') ON CONFLICT (dedupe_key) DO NOTHING`,
    ).run();
    expect(db.prepare("SELECT COUNT(*) AS n FROM hcs_outbox").get()).toEqual({ n: 1 });
  });

  it("upgrades a version-3 database in place, keeping its policy messages and queueing its ledger rows", () => {
    const path = join(mkdtempSync(join(tmpdir(), "preflight-db-")), "p.sqlite");
    const v2 = new DatabaseSync(path);
    v2.exec(`CREATE TABLE ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, kind TEXT NOT NULL,
      direction TEXT NOT NULL, counterparty TEXT NOT NULL, amount_atomic TEXT NOT NULL, asset TEXT NOT NULL,
      usd_micro INTEGER NOT NULL, purpose TEXT NOT NULL, tx_id TEXT, evidence_json TEXT NOT NULL DEFAULT '{}', dedupe_key TEXT UNIQUE);
      CREATE TABLE hcs_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, topic_id TEXT NOT NULL, message_json TEXT NOT NULL, sent_at TEXT);
      INSERT INTO hcs_outbox (topic_id, message_json) VALUES ('', '{"type":"preflight.policy","mode":"lean"}');
      INSERT INTO ledger (created_at, kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose, dedupe_key)
        VALUES ('2026-12-03T18:00:00.000Z', 'cost', 'out', 'hetzner', '200000', 'USD', 200000, 'hosting', 'hosting:2026-12-03');
      PRAGMA user_version = 3;`);
    v2.close();
    const db = openDb(path);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(db.prepare("SELECT network FROM ledger").all()).toEqual([{ network: "hedera:testnet" }]);
    const rows = db.prepare("SELECT kind, message_json, hcs_posted FROM hcs_outbox ORDER BY id").all() as Record<string, unknown>[];
    expect(rows.map((r) => r.kind)).toEqual(["policy_event", "ledger_row"]);
    expect(JSON.parse(rows[0]!.message_json as string)).toEqual({ type: "preflight.policy", mode: "lean" });
    expect(JSON.parse(rows[1]!.message_json as string)).toMatchObject({ type: "preflight.ledger", key: "hosting:2026-12-03", id: 1 });
    db.close();
    expect(() => openDb(path).close()).not.toThrow();
  });

  it("refuses an outbox row marked posted without its topic and sequence number", () => {
    const db = openDb(":memory:");
    expect(() => db.prepare("INSERT INTO hcs_outbox (kind, message_json, hcs_posted) VALUES ('gap_notice', '{}', 1)").run()).toThrow(
      /CHECK constraint/,
    );
  });

  it("reopens an existing database without error", () => {
    const path = join(mkdtempSync(join(tmpdir(), "preflight-db-")), "nested", "p.sqlite");
    openDb(path).close();
    expect(() => openDb(path).close()).not.toThrow();
  });

  it("refuses to open a database from another schema version", () => {
    const path = join(mkdtempSync(join(tmpdir(), "preflight-db-")), "p.sqlite");
    const db = openDb(path);
    db.exec("PRAGMA user_version = 99");
    db.close();
    expect(() => openDb(path)).toThrow(/schema version 99/);
  });

  it("refuses an empty path", () => {
    expect(() => openDb("")).toThrow(/empty/);
  });

  it("rejects a second claim of the same payment ID", () => {
    const db = openDb(":memory:");
    const insert = db.prepare(
      "INSERT INTO consumed_payments (payment_id, payload_sha256, request_sha256, payer, route, network, asset, amount_atomic, status) VALUES (?, 'p', 'q', '0.0.8', 'r', 'hedera:testnet', '0.0.1', '1', 'claimed')",
    );
    insert.run("0.0.5@1.2");
    expect(() => insert.run("0.0.5@1.2")).toThrow(/UNIQUE/);
  });

  it("refuses a spend that would pass the cap", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO spend_cap (window_start, cap_usd_micro) VALUES ('2026-12-03T17:00Z', 100)").run();
    const debit = db.prepare("UPDATE spend_cap SET spent_usd_micro = spent_usd_micro + ? WHERE window_start = '2026-12-03T17:00Z'");
    debit.run(60);
    expect(() => debit.run(60)).toThrow(/CHECK/);
  });

  it("refuses an unknown ledger kind", () => {
    const db = openDb(":memory:");
    expect(() =>
      db
        .prepare(
          "INSERT INTO ledger (network, kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose) VALUES ('hedera:testnet', 'gift', 'in', 'x', '1', 'a', 1, 'p')",
        )
        .run(),
    ).toThrow(/CHECK/);
  });
  it("refuses a ledger row with no network or an unknown one", () => {
    const db = openDb(":memory:");
    const insert = (network: string | null) =>
      db
        .prepare(
          "INSERT INTO ledger (network, kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose) VALUES (?, 'cost', 'out', 'x', '1', 'USD', 1, 'p')",
        )
        .run(network);
    expect(() => insert(null)).toThrow(/NOT NULL/);
    expect(() => insert("ethereum:1")).toThrow(/CHECK/);
    expect(() => insert("hedera:mainnet")).not.toThrow();
  });

  it("upgrades a version 4 database, tagging its rows as testnet", () => {
    const path = join(mkdtempSync(join(tmpdir(), "preflight-db-")), "p.sqlite");
    // Rebuild the version 4 shape: the ledger had no network column.
    const old = openDb(path);
    old.exec("ALTER TABLE ledger DROP COLUMN network; PRAGMA user_version = 4;");
    old
      .prepare("INSERT INTO ledger (kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose) VALUES ('cost', 'out', 'x', '1', 'USD', 1, 'p')")
      .run();
    old.close();

    const db = openDb(path);
    expect((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION);
    expect(db.prepare("SELECT network FROM ledger").all()).toEqual([{ network: "hedera:testnet" }]);
  });
});

describe("assertDbNetwork", () => {
  const ledgerRow = (network: string) =>
    `INSERT INTO ledger (network, kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose) VALUES ('${network}', 'cost', 'out', 'x', '1', 'USD', 1, 'p')`;

  it("accepts an empty database and one holding only its own network", () => {
    const db = openDb(":memory:");
    expect(() => assertDbNetwork(db, "hedera:mainnet")).not.toThrow();
    db.exec(ledgerRow("hedera:mainnet"));
    expect(() => assertDbNetwork(db, "hedera:mainnet")).not.toThrow();
  });

  it("refuses a database holding another network's ledger rows", () => {
    const db = openDb(":memory:");
    db.exec(ledgerRow("hedera:testnet"));
    expect(() => assertDbNetwork(db, "hedera:mainnet")).toThrow(/hedera:testnet.*DATABASE_PATH/);
  });

  it("refuses a database holding another network's payments", () => {
    const db = openDb(":memory:");
    db.exec(
      "INSERT INTO consumed_payments (payment_id, payload_sha256, request_sha256, payer, route, network, asset, amount_atomic, status) VALUES ('0.0.5@1.2', 'p', 'q', '0.0.8', 'r', 'hedera:testnet', '0.0.1', '1', 'claimed')",
    );
    expect(() => assertDbNetwork(db, "hedera:mainnet")).toThrow(/hedera:testnet/);
  });
});
