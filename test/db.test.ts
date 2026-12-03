import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";

describe("openDb", () => {
  it("creates the tables", () => {
    const db = openDb(":memory:");
    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => r.name);
    expect(names).toEqual(["consumed_payments", "hcs_outbox", "ledger", "payment_events", "policy_events", "spend_cap", "verdict_cache"]);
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
          "INSERT INTO ledger (kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose) VALUES ('gift', 'in', 'x', '1', 'a', 1, 'p')",
        )
        .run(),
    ).toThrow(/CHECK/);
  });
});
