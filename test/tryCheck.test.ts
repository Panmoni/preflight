import { decodePaymentSignatureHeader, encodePaymentRequiredHeader } from "@x402/core/http";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { type ExactHederaPayloadV2, extractTransactionFromPayload, HEDERA_TESTNET_USDC, inspectHederaTransaction, PrivateKey } from "@x402/hedera";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentPaymentClient } from "../src/buyer.js";
import { openDb } from "../src/db.js";
import { createSpendCap } from "../src/spendCap.js";
import { createTryBuyer, loadTryConfig, MAX_TRY_PRICE_USD_MICRO, TryCapReached, TryFailed, tryDayWindow } from "../src/tryCheck.js";

const AT = new Date("2026-12-05T14:00:00.000Z");
const DEMO = "0.0.8100";
const PAY_TO = "0.0.7001";
const FEE_PAYER = "0.0.7002";
const TARGET = "http://127.0.0.1:8402";
const KEY_HEX = PrivateKey.generateECDSA().toStringRaw();

const baseConfig = {
  network: "hedera:testnet" as const,
  payTo: PAY_TO,
  builderAccountIds: [DEMO],
  policy: { instance: "main" as const, mainAgentAccountId: null, fixedCostUsdMicroPerDay: 0, demandRpmThreshold: 30, demandPriceUpPct: 50 },
};

describe("loadTryConfig", () => {
  const env = { DEMO_ACCOUNT_ID: DEMO, DEMO_PRIVATE_KEY: KEY_HEX };

  it("is off when neither demo variable is set", () => {
    expect(loadTryConfig({}, baseConfig)).toBeNull();
  });

  it("reads the demo buyer with a $1 daily cap and 10 checks per IP per hour by default", () => {
    const c = loadTryConfig(env, baseConfig)!;
    expect(c).toMatchObject({ accountId: DEMO, dailyCapUsdMicro: 1_000_000, perIpPerHour: 10 });
    expect(loadTryConfig({ ...env, TRY_DAILY_CAP_USD: "0.25", TRY_PER_IP_PER_HOUR: "3" }, baseConfig)).toMatchObject({ dailyCapUsdMicro: 250_000, perIpPerHour: 3 });
  });

  it.each([
    ["half a setup", { DEMO_ACCOUNT_ID: DEMO }, baseConfig, /both DEMO_ACCOUNT_ID and DEMO_PRIVATE_KEY/],
    ["mainnet", env, { ...baseConfig, network: "hedera:mainnet" as const }, /testnet only/],
    ["a non-canonical ID", { ...env, DEMO_ACCOUNT_ID: "0.0.08100" }, baseConfig, /like 0\.0\.1234/],
    ["an account outside BUILDER_ACCOUNT_IDS", env, { ...baseConfig, builderAccountIds: [] }, /outside revenue/],
    ["this instance's own account", { ...env, DEMO_ACCOUNT_ID: PAY_TO }, { ...baseConfig, builderAccountIds: [PAY_TO] }, /own PREFLIGHT_ACCOUNT_ID/],
    ["the main agent's account", env, { ...baseConfig, policy: { ...baseConfig.policy, instance: "demo" as const, mainAgentAccountId: DEMO } }, /MAIN_AGENT_ACCOUNT_ID/],
    ["a bad per-IP limit", { ...env, TRY_PER_IP_PER_HOUR: "0" }, baseConfig, /TRY_PER_IP_PER_HOUR/],
    ["a bad key", { ...env, DEMO_PRIVATE_KEY: "nope" }, baseConfig, /DEMO_PRIVATE_KEY is neither/],
  ])("refuses %s", (_name, e, config, error) => {
    expect(() => loadTryConfig(e, config)).toThrow(error);
  });
});

const term = (over: Partial<PaymentRequirements> = {}): PaymentRequirements => ({
  scheme: "exact",
  network: "hedera:testnet",
  amount: "5000",
  asset: HEDERA_TESTNET_USDC,
  payTo: PAY_TO,
  maxTimeoutSeconds: 120,
  extra: { feePayer: FEE_PAYER },
  ...over,
});

const terms = (accepts: PaymentRequirements[]): PaymentRequired => ({
  x402Version: 2,
  error: "Payment required",
  resource: { url: `${TARGET}/v1/check/token`, description: "Preflight token risk check", mimeType: "application/json" },
  accepts,
});

type Reply = (headers: Headers) => Response;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const paymentRequired =
  (accepts: PaymentRequirements[]): Reply =>
  () =>
    json(402, {}, { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(terms(accepts)) });

const VERDICT = { checkId: "c1", check: "token", verdict: "warn", score: 40, reasons: ["Issuer can freeze"], evidence: ["https://hashscan.io/testnet/token/0.0.429274"] };

function setup(replies: Reply[], opts: { capUsdMicro?: number } = {}) {
  const db = openDb(":memory:");
  const http = createAgentPaymentClient("hedera:testnet", DEMO, PrivateKey.generateECDSA(), MAX_TRY_PRICE_USD_MICRO);
  const calls: { url: string; headers: Headers; body: unknown }[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(url), headers, body: JSON.parse(String(init?.body)) });
    const next = replies.shift();
    if (!next) throw new Error("unexpected fetch");
    return next(headers);
  });
  const buyer = createTryBuyer({
    db,
    config: { network: "hedera:testnet", payTo: PAY_TO },
    tryConfig: { accountId: DEMO, dailyCapUsdMicro: opts.capUsdMicro ?? 1_000_000, perIpPerHour: 10 },
    http,
    targetUrl: TARGET,
    fetch: fetchFn as unknown as typeof fetch,
    now: () => AT,
  });
  return { db, buyer, calls };
}

afterEach(() => vi.restoreAllMocks());

describe("createTryBuyer", () => {
  it("pays this instance's term from the demo account and returns the verdict with its HashScan link", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { buyer, calls } = setup([paymentRequired([term()]), () => json(200, VERDICT)]);

    const r = await buyer.check("token", "0.0.429274", "standard");

    expect(r.result).toEqual(VERDICT);
    expect(calls.map((c) => c.url)).toEqual([`${TARGET}/v1/check/token`, `${TARGET}/v1/check/token`]);
    expect(calls[0]!.body).toEqual({ tokenId: "0.0.429274", tier: "standard" });
    expect(calls[0]!.headers.get("PAYMENT-SIGNATURE")).toBeNull();
    const payload = decodePaymentSignatureHeader(calls[1]!.headers.get("PAYMENT-SIGNATURE")!);
    const tx = inspectHederaTransaction(extractTransactionFromPayload(payload.payload as unknown as ExactHederaPayloadV2));
    expect(tx.tokenTransfers[HEDERA_TESTNET_USDC]).toEqual(
      expect.arrayContaining([expect.objectContaining({ accountId: DEMO }), expect.objectContaining({ accountId: PAY_TO })]),
    );
    expect(r.payment.transaction).toBe(tx.transactionId);
    expect(r.payment.priceUsdMicro).toBe(5000);
    expect(r.payment.hashscanUrl).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\/0\.0\.7002-\d+-\d{9}$/);
    expect(buyer.remainingTodayUsdMicro()).toBe(995_000);
  });

  it("sends an address check with the address field", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { buyer, calls } = setup([paymentRequired([term()]), () => json(200, VERDICT)]);
    await buyer.check("address", "0.0.1234", "quick");
    expect(calls[0]!.url).toBe(`${TARGET}/v1/check/address`);
    expect(calls[0]!.body).toEqual({ address: "0.0.1234", tier: "quick" });
  });

  it("says the cap is reached, and signs nothing, once today's budget cannot cover the price", async () => {
    const { buyer, calls } = setup([paymentRequired([term()]), paymentRequired([term()])], { capUsdMicro: 4000 });
    await expect(buyer.check("token", "0.0.429274", "quick")).rejects.toBeInstanceOf(TryCapReached);
    expect(calls).toHaveLength(1);
    expect(buyer.remainingTodayUsdMicro()).toBe(4000);
  });

  it("keeps its daily cap apart from the agent's hourly cap", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { db, buyer } = setup([paymentRequired([term()]), () => json(200, VERDICT)]);
    const hourly = createSpendCap(db, 500_000, () => AT);
    await buyer.check("token", "0.0.429274", "quick");
    expect(hourly.status().spentUsdMicro).toBe(0);
    expect(tryDayWindow(AT)).toBe("try:2026-12-05");
  });

  it.each([
    ["another payee", term({ payTo: "0.0.9999" }), /no USDC term paying 0\.0\.7001/],
    ["a price over the demo limit", term({ amount: String(MAX_TRY_PRICE_USD_MICRO + 1) }), /over the demo's/],
    ["the demo account as fee payer", term({ extra: { feePayer: DEMO } }), /fee payer/],
  ])("refuses a term with %s before paying", async (_name, t, error) => {
    const { buyer, calls } = setup([paymentRequired([t])]);
    await expect(buyer.check("token", "0.0.429274", "quick")).rejects.toThrow(error);
    expect(calls).toHaveLength(1);
    expect(buyer.remainingTodayUsdMicro()).toBe(1_000_000);
  });

  it("passes Preflight's own refusal through without paying", async () => {
    const { buyer } = setup([() => json(503, { error: "unavailable_in_mode", message: "Preflight is in Survival mode and is not taking standard checks" })]);
    const err = await buyer.check("token", "0.0.429274", "standard").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TryFailed);
    expect(err).toMatchObject({ status: 503, message: /Survival mode/, payment: undefined });
  });

  it("says Preflight is busy, without paying, when a global limit answers 429", async () => {
    const { buyer } = setup([() => json(429, { error: "rate_limited", scope: "ip" })]);
    const err = await buyer.check("token", "0.0.429274", "quick").catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 429, message: /busy/, payment: undefined });
    expect(buyer.remainingTodayUsdMicro()).toBe(1_000_000);
  });

  it("names the payment when a paid 200 cannot be read", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { buyer } = setup([paymentRequired([term()]), () => new Response("<html>", { status: 200 })]);
    const err = (await buyer.check("token", "0.0.429274", "quick").catch((e: unknown) => e)) as TryFailed;
    expect(err).toBeInstanceOf(TryFailed);
    expect(err.message).toMatch(/could not be read/);
    expect(err.payment?.hashscanUrl).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\//);
  });

  it("names the payment when the paid call fails", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { buyer } = setup([paymentRequired([term()]), () => json(503, { error: "llm_unavailable", message: "Every LLM provider is down" })]);
    const err = (await buyer.check("token", "0.0.429274", "standard").catch((e: unknown) => e)) as TryFailed;
    expect(err).toBeInstanceOf(TryFailed);
    expect(err.status).toBe(502);
    expect(err.message).toMatch(/LLM provider is down/);
    expect(err.payment?.settled).toBe(false);
    expect(err.payment?.hashscanUrl).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\//);
  });
});
