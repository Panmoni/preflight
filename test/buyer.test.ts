import { x402Client, x402HTTPClient } from "@x402/core/client";
import { encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { findDefaultAsset, HEDERA_TESTNET_USDC } from "@x402/hedera";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBuyer, PurchaseError } from "../src/buyer.js";
import { openDb } from "../src/db.js";
import { readLedger } from "../src/ledger.js";
import { HBAR402_TOKEN_SNAPSHOT } from "../src/sellers.js";
import { createSpendCap, SpendCapExceeded } from "../src/spendCap.js";

const AT = new Date("2026-12-03T18:25:00.000Z");
const URL_ = "https://hbar402.vercel.app/api/v1/token-snapshot?tokenId=0.0.429274";
const TX = "0.0.9185802@1764786300.123456789";
const DATA = { tokenId: "0.0.429274", symbol: "USDC", topHolders: [] };

const term = (over: Partial<PaymentRequirements> = {}): PaymentRequirements => ({
  scheme: "exact",
  network: "hedera:testnet",
  amount: "3000",
  asset: HEDERA_TESTNET_USDC,
  payTo: "0.0.9841120",
  maxTimeoutSeconds: 120,
  extra: { feePayer: "0.0.9185802" },
  ...over,
});

const terms = (accepts: PaymentRequirements[]): PaymentRequired => ({
  x402Version: 2,
  error: "Payment required",
  resource: { url: URL_, description: "hbar402", mimeType: "application/json" },
  accepts,
});

const paymentRequired = (accepts: PaymentRequirements[]) =>
  new Response(JSON.stringify({ error: "payment_required" }), {
    status: 402,
    headers: { "content-type": "application/json", "PAYMENT-REQUIRED": encodePaymentRequiredHeader(terms(accepts)) },
  });

const delivered = (settled: boolean | "missing" = true, body: string = JSON.stringify(DATA)) =>
  new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/json",
      ...(settled === "missing"
        ? {}
        : {
            "PAYMENT-RESPONSE": encodePaymentResponseHeader(
              settled
                ? { success: true, transaction: TX, network: "hedera:testnet", payer: "0.0.7001" }
                : { success: false, errorReason: "insufficient_funds", transaction: "", network: "hedera:testnet" },
            ),
          }),
    },
  });

function setup(responses: Response[], opts: { capUsdMicro?: number; maxPurchaseUsdMicro?: number } = {}) {
  const db = openDb(":memory:");
  const spendCap = createSpendCap(db, opts.capUsdMicro ?? 1_000_000, () => AT);
  const signed: PaymentRequirements[] = [];
  const scheme = {
    scheme: "exact",
    findDefaultAsset,
    async createPaymentPayload(x402Version: number, req: PaymentRequirements) {
      signed.push(req);
      return { x402Version, payload: { transaction: "signed-transfer" } };
    },
  };
  const http = new x402HTTPClient(new x402Client().register("hedera:testnet", scheme));
  const calls: { url: string; headers: Headers }[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers) });
    const next = responses.shift();
    if (!next) throw new Error("unexpected fetch");
    return next;
  });
  const buyer = createBuyer({
    db,
    spendCap,
    network: "hedera:testnet",
    payer: "0.0.7001",
    http,
    maxPurchaseUsdMicro: opts.maxPurchaseUsdMicro ?? 10_000,
    fetch: fetchFn as unknown as typeof fetch,
  });
  return { db, spendCap, buyer, calls, signed };
}

afterEach(() => vi.restoreAllMocks());

describe("buyer", () => {
  it("pays the USDC term, returns the data and books one cost row linked to HashScan", async () => {
    const hbarFirst = term({ asset: "0.0.0", amount: "3000000" });
    const { db, spendCap, buyer, calls, signed } = setup([paymentRequired([hbarFirst, term()]), delivered()]);

    const p = await buyer.buy(HBAR402_TOKEN_SNAPSHOT, "0.0.429274");

    expect(p).toEqual({
      data: DATA,
      costUsdMicro: 3000,
      txId: TX,
      hashscanUrl: "https://hashscan.io/testnet/transaction/0.0.9185802-1764786300-123456789",
      booked: true,
    });
    expect(calls.map((c) => c.url)).toEqual([URL_, URL_]);
    expect(calls[0]!.headers.get("PAYMENT-SIGNATURE")).toBeNull();
    expect(calls[1]!.headers.get("PAYMENT-SIGNATURE")).toBeTruthy();
    expect(signed).toHaveLength(1);
    expect(signed[0]!.asset).toBe(HEDERA_TESTNET_USDC);
    expect(spendCap.status().spentUsdMicro).toBe(3000);

    const ledger = readLedger(db, "hedera:testnet");
    expect(ledger.totals.costUsd).toBe("0.003000");
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0]).toMatchObject({
      kind: "cost",
      direction: "out",
      counterparty: "0.0.9841120",
      amount: "3000",
      asset: HEDERA_TESTNET_USDC,
      txId: TX,
      evidence: { product: "hbar402:token-snapshot", feeds: "token", subject: "0.0.429274", payer: "0.0.7001", url: URL_ },
    });
    expect(ledger.rows[0]!.purpose).toMatch(/token check/);
  });

  it("refuses when no term is USDC on the agent's network, before any debit or signature", async () => {
    const { spendCap, buyer, calls, signed } = setup([
      paymentRequired([term({ asset: "0.0.0", amount: "3000000" }), term({ network: "hedera:mainnet", asset: "0.0.456858" })]),
    ]);
    await expect(buyer.buy(HBAR402_TOKEN_SNAPSHOT, "0.0.429274")).rejects.toMatchObject({ name: "PurchaseError", stage: "terms" });
    expect(calls).toHaveLength(1);
    expect(signed).toHaveLength(0);
    expect(spendCap.status().spentUsdMicro).toBe(0);
  });

  it("refuses a price above the per-purchase maximum, before any debit", async () => {
    const { spendCap, buyer, signed } = setup([paymentRequired([term({ amount: "10001" })])]);
    await expect(buyer.buy(HBAR402_TOKEN_SNAPSHOT, "0.0.429274")).rejects.toMatchObject({ stage: "price" });
    expect(signed).toHaveLength(0);
    expect(spendCap.status().spentUsdMicro).toBe(0);
  });

  it("refuses a zero or malformed price", async () => {
    for (const amount of ["0", "-5", "1.5", "abc"]) {
      const { buyer, signed } = setup([paymentRequired([term({ amount })])]);
      await expect(buyer.buy(HBAR402_TOKEN_SNAPSHOT, "0.0.429274")).rejects.toMatchObject({ stage: "price" });
      expect(signed).toHaveLength(0);
    }
  });

  it("signs nothing when the hourly spend cap is reached", async () => {
    const { buyer, calls, signed } = setup([paymentRequired([term()])], { capUsdMicro: 2999 });
    await expect(buyer.buy(HBAR402_TOKEN_SNAPSHOT, "0.0.429274")).rejects.toBeInstanceOf(SpendCapExceeded);
    expect(calls).toHaveLength(1);
    expect(signed).toHaveLength(0);
  });

  it("refuses a seller that answers the unpaid call with anything but 402", async () => {
    const { spendCap, buyer } = setup([new Response("loop", { status: 308, headers: { location: URL_ } })]);
    await expect(buyer.buy(HBAR402_TOKEN_SNAPSHOT, "0.0.429274")).rejects.toMatchObject({ stage: "terms" });
    expect(spendCap.status().spentUsdMicro).toBe(0);
  });

  it("refuses a product on another network than the agent's", async () => {
    const { buyer, calls } = setup([]);
    await expect(buyer.buy({ ...HBAR402_TOKEN_SNAPSHOT, network: "hedera:mainnet" }, "0.0.429274")).rejects.toMatchObject({
      stage: "terms",
    });
    expect(calls).toHaveLength(0);
  });

  it("keeps the debit and books nothing when the paid call fails", async () => {
    const { db, spendCap, buyer } = setup([paymentRequired([term()]), new Response("boom", { status: 500 })]);
    await expect(buyer.buy(HBAR402_TOKEN_SNAPSHOT, "0.0.429274")).rejects.toMatchObject({ stage: "deliver" });
    expect(spendCap.status().spentUsdMicro).toBe(3000);
    expect(readLedger(db, "hedera:testnet").rowCount).toBe(0);
  });

  it("reports the seller's reason when it refuses the payment with another 402", async () => {
    const refusal = new Response("{}", {
      status: 402,
      headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader({ ...terms([term()]), error: "invalid_exact_hedera_payload_signature_invalid" }) },
    });
    const { db, buyer } = setup([paymentRequired([term()]), refusal]);
    await expect(buyer.buy(HBAR402_TOKEN_SNAPSHOT, "0.0.429274")).rejects.toThrow(/402: invalid_exact_hedera_payload_signature_invalid/);
    expect(readLedger(db, "hedera:testnet").rowCount).toBe(0);
  });

  it("books nothing when the settle receipt reports failure", async () => {
    const { db, buyer } = setup([paymentRequired([term()]), delivered(false)]);
    await expect(buyer.buy(HBAR402_TOKEN_SNAPSHOT, "0.0.429274")).rejects.toMatchObject({ stage: "deliver" });
    expect(readLedger(db, "hedera:testnet").rowCount).toBe(0);
  });

  it("returns data delivered without a receipt, unbooked, and logs it so it can be booked by hand", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { db, buyer } = setup([paymentRequired([term()]), delivered("missing")]);
    const p = await buyer.buy(HBAR402_TOKEN_SNAPSHOT, "0.0.429274");
    expect(p).toMatchObject({ data: DATA, txId: null, booked: false, costUsdMicro: 3000 });
    expect(readLedger(db, "hedera:testnet").rowCount).toBe(0);
    expect(err.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/x402_purchase_unbooked/);
  });

  it("books the cost even when the paid-for body is not JSON, then fails", async () => {
    const { db, buyer } = setup([paymentRequired([term()]), delivered(true, "<html>")]);
    await expect(buyer.buy(HBAR402_TOKEN_SNAPSHOT, "0.0.429274")).rejects.toMatchObject({ stage: "deliver" });
    expect(readLedger(db, "hedera:testnet").rows[0]).toMatchObject({ kind: "cost", txId: TX });
  });

  it("exports PurchaseError for callers to tell a refused buy from a crash", () => {
    expect(new PurchaseError("x", "terms", "m")).toBeInstanceOf(Error);
  });
});
