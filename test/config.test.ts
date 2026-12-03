import { describe, expect, it } from "vitest";
import { loadConfig, usdToMicro } from "../src/config.js";

const base = { PREFLIGHT_ACCOUNT_ID: "0.0.7001" };

describe("ledger and spend-cap config", () => {
  it("defaults to a $0.50 hourly cap, no builder accounts and no hosting", () => {
    const c = loadConfig(base);
    expect(c.spendCapUsdMicroPerHour).toBe(500_000);
    expect(c.builderAccountIds).toEqual([]);
    expect(c.hosting).toBeNull();
  });

  it("caps one data purchase at $0.01 by default and refuses a zero cap", () => {
    expect(loadConfig(base).maxPurchaseUsdMicro).toBe(10_000);
    expect(loadConfig({ ...base, MAX_PURCHASE_USD: "0.005" }).maxPurchaseUsdMicro).toBe(5_000);
    expect(() => loadConfig({ ...base, MAX_PURCHASE_USD: "0" })).toThrow(/MAX_PURCHASE_USD/);
    expect(() => loadConfig({ ...base, MAX_PURCHASE_USD: "1e-3" })).toThrow(/MAX_PURCHASE_USD/);
  });

  it("parses builder accounts and refuses a malformed one", () => {
    expect(loadConfig({ ...base, BUILDER_ACCOUNT_IDS: "0.0.1, 0.0.2" }).builderAccountIds).toEqual(["0.0.1", "0.0.2"]);
    expect(() => loadConfig({ ...base, BUILDER_ACCOUNT_IDS: "0.0.1,alice" })).toThrow(/BUILDER_ACCOUNT_IDS/);
  });

  it("needs a provider and invoice line once hosting has a monthly cost", () => {
    expect(() => loadConfig({ ...base, HOSTING_USD_PER_MONTH: "6" })).toThrow(/HOSTING_PROVIDER/);
    const c = loadConfig({
      ...base,
      HOSTING_USD_PER_MONTH: "6.08",
      HOSTING_PROVIDER: "Hetzner",
      HOSTING_INVOICE_LINE: "CX22, Dec 2026",
    });
    expect(c.hosting).toEqual({
      provider: "Hetzner",
      usdMicroPerMonth: 6_080_000,
      invoiceLine: "CX22, Dec 2026",
      startDate: "2026-12-03",
    });
  });

  it("refuses a half-set hosting block rather than drop hosting silently", () => {
    expect(() => loadConfig({ ...base, HOSTING_PROVIDER: "Hetzner" })).toThrow(/HOSTING_USD_PER_MONTH must be set/);
  });

  it("refuses an impossible start date", () => {
    const env = { ...base, HOSTING_USD_PER_MONTH: "6", HOSTING_PROVIDER: "p", HOSTING_INVOICE_LINE: "l", HOSTING_START_DATE: "2026-02-31" };
    expect(() => loadConfig(env)).toThrow(/HOSTING_START_DATE/);
  });

  it("treats an empty hosting start date as the default", () => {
    const env = { ...base, HOSTING_USD_PER_MONTH: "6", HOSTING_PROVIDER: "p", HOSTING_INVOICE_LINE: "l", HOSTING_START_DATE: "" };
    expect(loadConfig(env).hosting?.startDate).toBe("2026-12-03");
  });

  it("refuses a malformed hosting start date", () => {
    expect(() =>
      loadConfig({
        ...base,
        HOSTING_USD_PER_MONTH: "6",
        HOSTING_PROVIDER: "p",
        HOSTING_INVOICE_LINE: "l",
        HOSTING_START_DATE: "Dec 3",
      }),
    ).toThrow(/HOSTING_START_DATE/);
  });
});

describe("usdToMicro", () => {
  it("converts exactly", () => {
    expect(usdToMicro("K", "0.5")).toBe(500_000);
    expect(usdToMicro("K", "1.000001")).toBe(1_000_001);
    expect(usdToMicro("K", "12")).toBe(12_000_000);
  });

  it("refuses more than six decimals, signs and junk", () => {
    for (const bad of ["0.0000001", "-1", "1e3", "", "abc"]) expect(() => usdToMicro("K", bad)).toThrow(/K must/);
  });
});

describe("loadConfig", () => {
  it("defaults to the plan's prices, the network's mirror node and a 4 s LLM timeout", () => {
    expect(loadConfig(base)).toMatchObject({
      priceQuickUsd: "0.005",
      priceStandardUsd: "0.02",
      mirrorNodeUrl: "https://testnet.mirrornode.hedera.com",
      llmTimeoutMs: 4000,
      deepinfraApiKey: undefined,
      anthropicApiKey: undefined,
      labelSetVersion: "none",
    });
  });

  it("refuses a Standard price below Quick", () => {
    expect(() => loadConfig({ ...base, PRICE_QUICK_USD: "0.02", PRICE_STANDARD_USD: "0.01" })).toThrow("must not be below");
  });

  it("refuses a mirror URL that is not https or carries credentials", () => {
    expect(() => loadConfig({ ...base, MIRROR_NODE_URL: "http://mirror.example" })).toThrow("https URL without credentials");
    expect(() => loadConfig({ ...base, MIRROR_NODE_URL: "https://u:p@mirror.example" })).toThrow("https URL without credentials");
    expect(() => loadConfig({ ...base, MIRROR_NODE_URL: "not a url" })).toThrow("must be a URL");
  });

  it("refuses an LLM timeout under 500 ms", () => {
    expect(() => loadConfig({ ...base, LLM_TIMEOUT_MS: "0" })).toThrow("at least 500");
  });
});
