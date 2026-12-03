import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { formatUsd, hashscanUrl, readLedger, recordLedgerRow, type LedgerEntry } from "../src/ledger.js";

let key = 0;
const revenue = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({
  dedupeKey: `k${++key}`,
  network: "hedera:testnet",
  kind: "revenue_external",
  direction: "in",
  counterparty: "0.0.8001",
  amountAtomic: "1000",
  asset: "0.0.429274",
  usdMicro: 1000,
  purpose: "x402 payment",
  txId: "0.0.8001@1700000001.5",
  ...over,
});

const inference = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({
  dedupeKey: `k${++key}`,
  network: "hedera:testnet",
  kind: "cost",
  direction: "out",
  counterparty: "anthropic",
  amountAtomic: "300",
  asset: "USD",
  usdMicro: 300,
  purpose: "inference for a Standard check",
  evidence: { provider: "anthropic", requestId: "req_1", inputTokens: 1200, outputTokens: 80 },
  ...over,
});

describe("ledger", () => {
  it("stores every row field and serves it with a HashScan link", () => {
    const db = openDb(":memory:");
    recordLedgerRow(db, revenue({ at: "2026-12-03T18:00:00.000Z" }));
    const [row] = readLedger(db, "hedera:testnet").rows;
    expect(row).toMatchObject({
      timestamp: "2026-12-03T18:00:00.000Z",
      network: "hedera:testnet",
      kind: "revenue_external",
      direction: "in",
      counterparty: "0.0.8001",
      amount: "1000",
      asset: "0.0.429274",
      usdValue: "0.001000",
      purpose: "x402 payment",
      txId: "0.0.8001@1700000001.5",
      hashscanUrl: "https://hashscan.io/testnet/transaction/0.0.8001-1700000001-000000005",
    });
  });

  it("keeps off-chain usage evidence on the row and gives it no HashScan link", () => {
    const db = openDb(":memory:");
    recordLedgerRow(db, inference());
    const [row] = readLedger(db, "hedera:testnet").rows;
    expect(row?.hashscanUrl).toBeNull();
    expect(row?.evidence).toEqual({ provider: "anthropic", requestId: "req_1", inputTokens: 1200, outputTokens: 80 });
  });

  it("refuses an off-chain row with no usage evidence or invoice line", () => {
    const db = openDb(":memory:");
    expect(() => recordLedgerRow(db, inference({ evidence: { provider: "anthropic" } }))).toThrow(/no txId needs usage evidence/);
    expect(() => recordLedgerRow(db, inference({ evidence: { invoiceLine: "VPS, Dec 2026" } }))).not.toThrow();
  });

  it("accepts a row summing many transactions only when it names the first and last", () => {
    const db = openDb(":memory:");
    const range = { messages: 3, firstTransactionId: "0.0.7002@1700000001.5", lastTransactionId: "0.0.7002@1700000009.5" };
    expect(() => recordLedgerRow(db, inference({ evidence: range }))).not.toThrow();
    expect(() => recordLedgerRow(db, inference({ evidence: { ...range, messages: 0 } }))).toThrow(/transaction range/);
    expect(() => recordLedgerRow(db, inference({ evidence: { ...range, lastTransactionId: "" } }))).toThrow(/transaction range/);
    expect(() => recordLedgerRow(db, inference({ evidence: { ...range, firstTransactionId: "not a tx" } }))).toThrow(/transaction range/);
    // Only a cost row may stand on a range: revenue names its own transaction.
    expect(() => recordLedgerRow(db, revenue({ txId: undefined, evidence: range }))).toThrow(/on a cost row/);
  });

  it("refuses a row whose direction contradicts its kind", () => {
    const db = openDb(":memory:");
    expect(() => recordLedgerRow(db, revenue({ direction: "out" }))).toThrow(/direction in/);
    expect(() => recordLedgerRow(db, inference({ direction: "in" }))).toThrow(/direction out/);
  });

  it("refuses a negative or fractional USD value", () => {
    const db = openDb(":memory:");
    expect(() => recordLedgerRow(db, revenue({ usdMicro: -1 }))).toThrow(/usdMicro/);
    expect(() => recordLedgerRow(db, revenue({ usdMicro: 1.5 }))).toThrow(/usdMicro/);
  });

  it("refuses a row with no network or an unknown one", () => {
    const db = openDb(":memory:");
    expect(() => recordLedgerRow(db, revenue({ network: undefined as never }))).toThrow(/network/);
    expect(() => recordLedgerRow(db, revenue({ network: "ethereum:1" as never }))).toThrow(/network/);
  });

  it("reads only its own network's rows, each linked to that network's HashScan", () => {
    const db = openDb(":memory:");
    recordLedgerRow(db, revenue({ usdMicro: 5000 }));
    recordLedgerRow(db, revenue({ network: "hedera:mainnet", asset: "0.0.456858", usdMicro: 7000, txId: "0.0.8001@1700000002.0" }));
    const mainnet = readLedger(db, "hedera:mainnet");
    expect(mainnet.rowCount).toBe(1);
    expect(mainnet.totals.outsideRevenueUsd).toBe("0.007000");
    expect(mainnet.rows).toHaveLength(1);
    expect(mainnet.rows[0]).toMatchObject({
      network: "hedera:mainnet",
      hashscanUrl: "https://hashscan.io/mainnet/transaction/0.0.8001-1700000002-000000000",
    });
    expect(readLedger(db, "hedera:testnet").totals.outsideRevenueUsd).toBe("0.005000");
  });

  it("refuses a row with no dedupe key", () => {
    expect(() => recordLedgerRow(openDb(":memory:"), revenue({ dedupeKey: "" }))).toThrow(/dedupeKey/);
  });

  it("enforces kind, direction and a non-negative USD value in the schema too", () => {
    const db = openDb(":memory:");
    const insert = (kind: string, direction: string, usd: number) =>
      db
        .prepare(
          "INSERT INTO ledger (network, kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose) VALUES ('hedera:testnet', ?, ?, 'c', '1', 'USD', ?, 'p')",
        )
        .run(kind, direction, usd);
    expect(() => insert("cost", "in", 1)).toThrow(/CHECK/);
    expect(() => insert("revenue_external", "out", 1)).toThrow(/CHECK/);
    expect(() => insert("cost", "out", -1)).toThrow(/CHECK/);
    expect(() => insert("internal_transfer", "out", 1)).not.toThrow();
  });

  it("writes a deduplicated row once", () => {
    const db = openDb(":memory:");
    expect(recordLedgerRow(db, revenue({ dedupeKey: "payment:x" }))).toBe(true);
    expect(recordLedgerRow(db, revenue({ dedupeKey: "payment:x" }))).toBe(false);
    expect(readLedger(db, "hedera:testnet").rowCount).toBe(1);
  });

  it("keeps the four kinds apart and counts only outside revenue toward net", () => {
    const db = openDb(":memory:");
    recordLedgerRow(db, revenue({ usdMicro: 5000 }));
    recordLedgerRow(db, revenue({ kind: "revenue_builder", usdMicro: 70_000 }));
    recordLedgerRow(db, inference({ usdMicro: 2000 }));
    recordLedgerRow(db, {
      network: "hedera:testnet",
      kind: "internal_transfer",
      direction: "in",
      counterparty: "0.0.9000",
      amountAtomic: "1000000",
      asset: "0.0.429274",
      usdMicro: 1_000_000,
      purpose: "float top-up",
      txId: "0.0.9000@1700000009.0",
      dedupeKey: "tx:0.0.9000@1700000009.0",
    });
    expect(readLedger(db, "hedera:testnet").totals).toEqual({
      outsideRevenueUsd: "0.005000",
      builderRevenueUsd: "0.070000",
      costUsd: "0.002000",
      internalTransfersInUsd: "1.000000",
      internalTransfersOutUsd: "0.000000",
      netUsd: "0.003000",
    });
  });
});

describe("hashscanUrl", () => {
  it("links mainnet rows to mainnet", () => {
    expect(hashscanUrl("hedera:mainnet", "0.0.1@2.3")).toBe("https://hashscan.io/mainnet/transaction/0.0.1-2-000000003");
  });

  it("passes an unrecognised ID through, URL-encoded", () => {
    expect(hashscanUrl("hedera:testnet", "a/b")).toBe("https://hashscan.io/testnet/transaction/a%2Fb");
  });
});

describe("formatUsd", () => {
  it("formats micro-USD to six decimals, including negatives", () => {
    expect(formatUsd(0)).toBe("0.000000");
    expect(formatUsd(1_234_567)).toBe("1.234567");
    expect(formatUsd(-1500)).toBe("-0.001500");
  });
});
