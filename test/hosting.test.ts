import { describe, expect, it } from "vitest";
import type { HostingConfig } from "../src/config.js";
import { openDb } from "../src/db.js";
import { accrueHosting, dailyHostingUsdMicro, MAX_ACCRUAL_DAYS } from "../src/hosting.js";
import { readLedger } from "../src/ledger.js";

const hosting: HostingConfig = {
  provider: "Hetzner",
  usdMicroPerMonth: 6_083_333,
  invoiceLine: "CX22, Dec 2026",
  startDate: "2026-12-03",
};

describe("hosting accrual", () => {
  it("pro-rates the monthly cost to a daily amount", () => {
    expect(dailyHostingUsdMicro(hosting)).toBe(200_000);
  });

  it("writes one cost row per day through today, with the invoice line as evidence", () => {
    const db = openDb(":memory:");
    expect(accrueHosting(db, hosting, "hedera:testnet", new Date("2026-12-05T13:00:00Z"))).toBe(3);
    const { rows, totals } = readLedger(db, "hedera:testnet");
    expect(rows.map((r) => r.timestamp)).toEqual([
      "2026-12-05T00:00:00.000Z",
      "2026-12-04T00:00:00.000Z",
      "2026-12-03T00:00:00.000Z",
    ]);
    expect(rows[0]).toMatchObject({
      kind: "cost",
      direction: "out",
      counterparty: "Hetzner",
      usdValue: "0.200000",
      hashscanUrl: null,
      evidence: { invoiceLine: "CX22, Dec 2026", day: "2026-12-05" },
    });
    expect(totals.costUsd).toBe("0.600000");
  });

  it("rounds a daily amount that does not divide evenly to the nearest micro-USD", () => {
    // $5.00 a month: 5_000_000 x 12 / 365 = 164383.56...
    expect(dailyHostingUsdMicro({ ...hosting, usdMicroPerMonth: 5_000_000 })).toBe(164_384);
  });

  it("never writes a day twice", () => {
    const db = openDb(":memory:");
    accrueHosting(db, hosting, "hedera:testnet", new Date("2026-12-04T01:00:00Z"));
    expect(accrueHosting(db, hosting, "hedera:testnet", new Date("2026-12-04T23:00:00Z"))).toBe(0);
    expect(accrueHosting(db, hosting, "hedera:testnet", new Date("2026-12-05T00:00:01Z"))).toBe(1);
    expect(readLedger(db, "hedera:testnet").rowCount).toBe(3);
  });

  it("writes nothing before the start date", () => {
    expect(accrueHosting(openDb(":memory:"), hosting, "hedera:testnet", new Date("2026-12-02T23:59:59Z"))).toBe(0);
  });

  it("caps how far back it accrues", () => {
    const old = { ...hosting, startDate: "2020-01-01" };
    expect(accrueHosting(openDb(":memory:"), old, "hedera:testnet", new Date("2026-12-03T00:00:00Z"))).toBe(MAX_ACCRUAL_DAYS);
  });
});
