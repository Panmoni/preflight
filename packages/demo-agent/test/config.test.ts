import { describe, expect, it } from "vitest";
import { loadConfig, parseTrades } from "../src/config.js";

const env = (over: Record<string, string | undefined> = {}) => ({
  DEMO_ACCOUNT_ID: "0.0.7001",
  DEMO_PRIVATE_KEY: "abc",
  BUILDER_ACCOUNT_IDS: "0.0.5005, 0.0.7001",
  ...over,
});

describe("loadConfig", () => {
  it("accepts a paying account the ledger books as builder revenue", () => {
    expect(loadConfig(env({ PREFLIGHT_URL: "https://preflight.test" }))).toEqual({
      accountId: "0.0.7001",
      privateKey: "abc",
      tier: "quick",
      baseUrl: "https://preflight.test",
    });
  });

  it("refuses an account missing from BUILDER_ACCOUNT_IDS", () => {
    expect(() => loadConfig(env({ BUILDER_ACCOUNT_IDS: "0.0.5005" }))).toThrow(/not in BUILDER_ACCOUNT_IDS.*outside revenue/);
    expect(() => loadConfig(env({ BUILDER_ACCOUNT_IDS: undefined }))).toThrow(/not in BUILDER_ACCOUNT_IDS/);
  });

  it("refuses an account ID the ledger would not match exactly", () => {
    // The server compares strings: 0.0.07001 would pass a loose check and still count as outside revenue.
    expect(() => loadConfig(env({ DEMO_ACCOUNT_ID: "0.0.07001", BUILDER_ACCOUNT_IDS: "0.0.07001" }))).toThrow(/written like 0\.0\.1234/);
    expect(() => loadConfig(env({ DEMO_ACCOUNT_ID: "0x00000000000000000000000000000000000001b59" }))).toThrow(/written like/);
  });

  it("needs a key and a known tier", () => {
    expect(() => loadConfig(env({ DEMO_PRIVATE_KEY: " " }))).toThrow(/DEMO_PRIVATE_KEY/);
    expect(() => loadConfig(env({ DEMO_TIER: "deep" }))).toThrow(/quick or standard/);
    expect(loadConfig(env({ DEMO_TIER: "standard" })).tier).toBe("standard");
  });
});

describe("parseTrades", () => {
  it("reads a plan", () => {
    expect(parseTrades([{ tokenId: "0.0.429274", amountUsd: 0.5, counterparty: " 0.0.1234 ", note: "USDC" }, { tokenId: "0.0.1", amountUsd: 1 }])).toEqual([
      { tokenId: "0.0.429274", amountUsd: 0.5, counterparty: "0.0.1234", note: "USDC" },
      { tokenId: "0.0.1", amountUsd: 1 },
    ]);
  });

  it("rejects a bad plan before anything is paid", () => {
    expect(() => parseTrades([])).toThrow(/non-empty/);
    expect(() => parseTrades({})).toThrow(/non-empty/);
    expect(() => parseTrades([{ tokenId: "USDC", amountUsd: 1 }])).toThrow(/trade 1: tokenId/);
    expect(() => parseTrades([null])).toThrow(/trade 1 is not an object/);
    expect(() => parseTrades([{ tokenId: "0.0.1", amountUsd: 0 }])).toThrow(/amountUsd/);
    expect(() => parseTrades([{ tokenId: "0.0.1", amountUsd: Number.NaN }])).toThrow(/amountUsd/);
    expect(() => parseTrades([{ tokenId: "0.0.1", amountUsd: Number.POSITIVE_INFINITY }])).toThrow(/amountUsd/);
    expect(() => parseTrades([{ tokenId: "0.0.1", amountUsd: 1, note: 5 }])).toThrow(/note must be text/);
    expect(() => parseTrades([{ tokenId: "0.0.1", amountUsd: 1 }, { tokenId: "0.0.2", amountUsd: 1, counterparty: "" }])).toThrow(/trade 2: counterparty/);
  });
});
