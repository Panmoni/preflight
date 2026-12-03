import { describe, expect, it } from "vitest";
import { readBooks } from "../src/books.js";
import { openDb, type Db } from "../src/db.js";
import { recordLedgerRow, type LedgerEntry } from "../src/ledger.js";

let key = 0;
const row = (over: Partial<LedgerEntry>): LedgerEntry => ({
  dedupeKey: `k${++key}`,
  network: "hedera:testnet",
  kind: "revenue_external",
  direction: "in",
  counterparty: "0.0.8001",
  amountAtomic: "5000",
  asset: "0.0.429274",
  usdMicro: 5000,
  purpose: "x402 payment",
  txId: `0.0.8001@170000000${key}.0`,
  ...over,
});
const cost = (usdMicro: number, at: string): LedgerEntry =>
  row({
    kind: "cost",
    direction: "out",
    counterparty: "anthropic",
    asset: "USD",
    amountAtomic: String(usdMicro),
    usdMicro,
    txId: undefined,
    evidence: { provider: "anthropic", requestId: `req_${key}`, inputTokens: 100, outputTokens: 10 },
    at,
  });

const opts = {
  network: "hedera:testnet" as const,
  publicPayers: new Map([["0.0.8001", "Team Alpha"]]),
  builderAccountIds: ["0.0.9001"],
};

/** A settled payment row, as the payment hooks leave it, with its signed result. The facilitator's fee payer (0.0.7002) pays the network fee, so its account opens the transaction ID. */
function settle(db: Db, id: string, payer: string, updatedAt: string, result: unknown = tokenResult()) {
  db.prepare(
    `INSERT INTO consumed_payments
       (payment_id, payload_sha256, request_sha256, payer, route, network, asset, amount_atomic, status, result_json, settle_tx, updated_at)
     VALUES (?, 'p', 'r', ?, 'POST /v1/check/token', 'hedera:testnet', '0.0.429274', '5000', 'settled', ?, ?, ?)`,
  ).run(id, payer, JSON.stringify(result), `0.0.7002@${Date.parse(updatedAt) / 1000}.5`, updatedAt);
}
const tokenResult = () => ({ check: "token", tier: "quick", token: { id: "0.0.456858" }, verdict: "allow", score: 3, signature: {} });

describe("readBooks", () => {
  it("is empty on a fresh database", () => {
    const books = readBooks(openDb(":memory:"), opts);
    expect(books).toMatchObject({
      network: "hedera:testnet",
      period: { from: null, to: null },
      rowCount: 0,
      daily: [],
      payers: { outsideCount: 0, named: [], unnamed: { count: 0, checks: 0, revenueUsd: "0.000000" } },
      recentChecks: [],
      policyHistory: [],
    });
    expect(books.totals.netUsd).toBe("0.000000");
  });

  it("splits each UTC day into outside revenue, builder revenue, cost and net", () => {
    const db = openDb(":memory:");
    recordLedgerRow(db, row({ at: "2026-12-03T10:00:00Z" }));
    recordLedgerRow(db, row({ kind: "revenue_builder", counterparty: "0.0.9001", usdMicro: 20_000, at: "2026-12-03T11:00:00Z" }));
    recordLedgerRow(db, cost(1_500, "2026-12-03T12:00:00Z"));
    recordLedgerRow(db, cost(8_000, "2026-12-04T01:00:00Z"));
    recordLedgerRow(db, row({ kind: "internal_transfer", counterparty: "0.0.9001", usdMicro: 1_000_000, at: "2026-12-04T02:00:00Z" }));

    const books = readBooks(db, opts);
    expect(books.daily).toEqual([
      { day: "2026-12-03", outsideRevenueUsd: "0.005000", builderRevenueUsd: "0.020000", costUsd: "0.001500", netUsd: "0.003500" },
      { day: "2026-12-04", outsideRevenueUsd: "0.000000", builderRevenueUsd: "0.000000", costUsd: "0.008000", netUsd: "-0.008000" },
    ]);
    // Builder revenue is shown apart and never counted in net.
    expect(books.totals).toMatchObject({ outsideRevenueUsd: "0.005000", builderRevenueUsd: "0.020000", costUsd: "0.009500", netUsd: "-0.004500" });
    expect(books.period).toEqual({ from: "2026-12-03T10:00:00.000Z", to: "2026-12-04T02:00:00.000Z" });
  });

  it("names only payers who gave permission and counts the rest", () => {
    const db = openDb(":memory:");
    recordLedgerRow(db, row({ counterparty: "0.0.8001" }));
    recordLedgerRow(db, row({ counterparty: "0.0.8001" }));
    recordLedgerRow(db, row({ counterparty: "0.0.8002", usdMicro: 20_000 }));
    recordLedgerRow(db, row({ counterparty: "0.0.8003" }));
    recordLedgerRow(db, row({ kind: "revenue_builder", counterparty: "0.0.9001" }));

    const { payers } = readBooks(db, opts);
    expect(payers.outsideCount).toBe(3);
    expect(payers.named).toEqual([{ name: "Team Alpha", accountId: "0.0.8001", checks: 2, revenueUsd: "0.010000" }]);
    expect(payers.unnamed).toEqual({ count: 2, checks: 2, revenueUsd: "0.025000" });
    expect(JSON.stringify(payers)).not.toMatch(/0\.0\.800[23]|0\.0\.9001/);
  });

  it("lists recent settled checks newest first, naming a payer only with permission", () => {
    const db = openDb(":memory:");
    settle(db, "pay-1", "0.0.8001", "2026-12-03T10:00:00.000Z");
    settle(db, "pay-2", "0.0.8002", "2026-12-03T11:00:00.000Z");
    settle(db, "pay-3", "0.0.9001", "2026-12-03T12:00:00.000Z");
    recordLedgerRow(db, row({ dedupeKey: "payment:pay-1", usdMicro: 5_000 }));

    const checks = readBooks(db, opts).recentChecks;
    expect(checks.map((c) => c.payer)).toEqual(["builder", "outside agent", "Team Alpha"]);
    expect(checks[2]).toEqual({
      at: "2026-12-03T10:00:00.000Z",
      route: "POST /v1/check/token",
      check: "token",
      tier: "quick",
      subject: "0.0.456858",
      verdict: "allow",
      score: 3,
      priceUsd: "0.005000",
      payer: "Team Alpha",
      txId: "0.0.7002@1796292000.5",
      hashscanUrl: "https://hashscan.io/testnet/transaction/0.0.7002-1796292000-000000005",
    });
    // An unnamed payer's check shows what it cost, never what was checked or the verdict bought.
    expect(checks[1]).toMatchObject({ check: "token", tier: "quick", subject: null, verdict: null, score: null });
    expect(checks[0]).toMatchObject({ subject: "0.0.456858", verdict: "allow" });
    // No revenue row yet: the price is unknown, not zero.
    expect(checks[1]?.priceUsd).toBeNull();
    expect(JSON.stringify(checks)).not.toMatch(/0\.0\.800[2]|0\.0\.9001/);
  });

  it("caps recent checks and skips payments that never settled", () => {
    const db = openDb(":memory:");
    for (let i = 0; i < 5; i++) settle(db, `pay-${i}`, "0.0.8001", `2026-12-03T1${i}:00:00.000Z`);
    db.prepare("UPDATE consumed_payments SET status = 'released' WHERE payment_id = 'pay-4'").run();
    const checks = readBooks(db, { ...opts, recentLimit: 2 }).recentChecks;
    expect(checks.map((c) => c.at)).toEqual(["2026-12-03T13:00:00.000Z", "2026-12-03T12:00:00.000Z"]);
  });

  it("tolerates a stored result it cannot read", () => {
    const db = openDb(":memory:");
    settle(db, "pay-1", "0.0.8001", "2026-12-03T10:00:00.000Z", "not an object");
    expect(readBooks(db, opts).recentChecks[0]).toMatchObject({ check: null, tier: null, subject: null, verdict: null, score: null });
  });

  it("names an address check's subject by account ID, else EVM address", () => {
    const db = openDb(":memory:");
    const address = (account: object) => ({ check: "address", tier: "quick", account, verdict: "warn", score: 40 });
    settle(db, "pay-1", "0.0.8001", "2026-12-03T10:00:00.000Z", address({ id: "0.0.1234", evmAddress: "0xabc" }));
    settle(db, "pay-2", "0.0.8001", "2026-12-03T11:00:00.000Z", address({ id: null, evmAddress: "0xdef" }));
    expect(readBooks(db, opts).recentChecks.map((c) => [c.check, c.subject])).toEqual([
      ["address", "0xdef"],
      ["address", "0.0.1234"],
    ]);
  });

  it("labels a check by how its payment was booked, as the totals do", () => {
    const db = openDb(":memory:");
    // 0.0.9001 paid as an outside agent, and was listed as a builder only later.
    settle(db, "pay-1", "0.0.9001", "2026-12-03T10:00:00.000Z");
    recordLedgerRow(db, row({ dedupeKey: "payment:pay-1", counterparty: "0.0.9001" }));
    // 0.0.8001 is named but its payment was booked as builder revenue.
    settle(db, "pay-2", "0.0.8001", "2026-12-03T11:00:00.000Z");
    recordLedgerRow(db, row({ dedupeKey: "payment:pay-2", kind: "revenue_builder" }));
    const books = readBooks(db, opts);
    expect(books.recentChecks.map((c) => [c.payer, c.subject])).toEqual([
      ["builder", "0.0.456858"],
      ["outside agent", null],
    ]);
    expect(books.payers.unnamed.count).toBe(1);
  });


  it("lists the latest mode changes with the runway each was decided on, newest first", () => {
    const db = openDb(":memory:");
    const add = db.prepare(
      "INSERT INTO policy_events (at, mode, previous_mode, mode_since, demand_pricing, prices_json, reason, detail_json) VALUES (?, ?, ?, ?, 0, '{}', ?, ?)",
    );
    add.run("2026-12-03T10:00:00.000Z", "healthy", null, "2026-12-03T10:00:00.000Z", "first reading", JSON.stringify({ balanceUsd: "50.000000", runwayDays: "unlimited" }));
    add.run("2026-12-04T10:00:00.000Z", "lean", "healthy", "2026-12-04T10:00:00.000Z", "runway 9.5 days", JSON.stringify({ balanceUsd: "4.000000", runwayDays: 9.5 }));
    add.run("2026-12-04T11:00:00.000Z", "lean", "lean", "2026-12-04T10:00:00.000Z", "prices changed", "not json");
    expect(readBooks(db, opts).policyHistory).toEqual([
      { at: "2026-12-04T11:00:00.000Z", mode: "lean", reason: "prices changed", balanceUsd: null, runwayDays: null },
      { at: "2026-12-04T10:00:00.000Z", mode: "lean", reason: "runway 9.5 days", balanceUsd: "4.000000", runwayDays: 9.5 },
      { at: "2026-12-03T10:00:00.000Z", mode: "healthy", reason: "first reading", balanceUsd: "50.000000", runwayDays: "unlimited" },
    ]);
  });

  it("reads only this process's network", () => {
    const db = openDb(":memory:");
    recordLedgerRow(db, row({ at: "2026-12-03T10:00:00Z" }));
    // A mainnet row, as a mis-pointed DATABASE_PATH could leave it, never reaches the testnet books.
    recordLedgerRow(db, row({ network: "hedera:mainnet", counterparty: "0.0.8002", usdMicro: 70_000, at: "2026-12-04T10:00:00Z" }));
    settle(db, "pay-1", "0.0.8001", "2026-12-03T10:00:00.000Z");
    db.prepare("UPDATE consumed_payments SET network = 'hedera:mainnet'").run();
    const books = readBooks(db, opts);
    expect(books.totals.outsideRevenueUsd).toBe("0.005000");
    expect(books.period.to).toBe("2026-12-03T10:00:00.000Z");
    expect(books.daily.map((d) => d.day)).toEqual(["2026-12-03"]);
    expect(books.payers.outsideCount).toBe(1);
    expect(books.recentChecks).toEqual([]);
  });
});
