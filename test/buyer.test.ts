import type { x402HTTPClient } from "@x402/core/client";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { type ExactHederaPayloadV2, extractTransactionFromPayload, HEDERA_TESTNET_USDC, inspectHederaTransaction, PrivateKey } from "@x402/hedera";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentPaymentClient, createBuyer, PurchaseError } from "../src/buyer.js";
import { openDb } from "../src/db.js";
import { readLedger } from "../src/ledger.js";
import { HBAR402_TOKEN_SNAPSHOT } from "../src/sellers.js";
import { createSpendCap, SpendCapExceeded } from "../src/spendCap.js";

const AT = new Date("2026-12-03T18:25:00.000Z");
const PAYER = "0.0.7001";
const URL_ = "https://hbar402.vercel.app/api/v1/token-snapshot?tokenId=0.0.429274";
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

/** The Hedera transaction ID inside a request's PAYMENT-SIGNATURE header. */
function signedTxId(headers: Headers): string {
  const payload = decodePaymentSignatureHeader(headers.get("PAYMENT-SIGNATURE")!);
  return inspectHederaTransaction(extractTransactionFromPayload(payload.payload as unknown as ExactHederaPayloadV2)).transactionId;
}

type Reply = (headers: Headers) => Response;

const paymentRequired =
  (accepts: PaymentRequirements[]): Reply =>
  () =>
    new Response(JSON.stringify({ error: "payment_required" }), {
      status: 402,
      headers: { "content-type": "application/json", "PAYMENT-REQUIRED": encodePaymentRequiredHeader(terms(accepts)) },
    });

/** A 200 whose receipt names the signed transaction, unless told otherwise. */
const delivered =
  (receipt: "ok" | "failed" | "missing" | "other-tx" = "ok", body: string = JSON.stringify(DATA)): Reply =>
  (headers) => {
    const tx = receipt === "other-tx" ? "0.0.9185802@1764786300.123456789" : signedTxId(headers);
    const settle =
      receipt === "failed"
        ? { success: false, errorReason: "insufficient_funds", transaction: "", network: "hedera:testnet" as const }
        : { success: true, transaction: tx, network: "hedera:testnet" as const, payer: PAYER };
    return new Response(body, {
      status: 200,
      headers: { "content-type": "application/json", ...(receipt === "missing" ? {} : { "PAYMENT-RESPONSE": encodePaymentResponseHeader(settle) }) },
    });
  };

function setup(replies: Reply[], opts: { capUsdMicro?: number; maxPurchaseUsdMicro?: number; http?: x402HTTPClient } = {}) {
  const db = openDb(":memory:");
  const spendCap = createSpendCap(db, opts.capUsdMicro ?? 1_000_000, () => AT);
  const max = opts.maxPurchaseUsdMicro ?? 10_000;
  const http = opts.http ?? createAgentPaymentClient("hedera:testnet", PAYER, PrivateKey.generateECDSA(), max);
  const calls: { url: string; headers: Headers }[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(url), headers });
    const next = replies.shift();
    if (!next) throw new Error("unexpected fetch");
    return next(headers);
  });
  const buyer = createBuyer({ db, spendCap, network: "hedera:testnet", payer: PAYER, http, maxPurchaseUsdMicro: max, fetch: fetchFn as unknown as typeof fetch });
  return { db, spendCap, buyer, calls };
}

const buy = (b: ReturnType<typeof setup>["buyer"]) => b.buy(HBAR402_TOKEN_SNAPSHOT, "0.0.429274");

afterEach(() => vi.restoreAllMocks());

describe("buyer", () => {
  it("pays the USDC term, returns the data and books the signed transaction as one cost row", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const hbarFirst = term({ asset: "0.0.0", amount: "3000000" });
    const { db, spendCap, buyer, calls } = setup([paymentRequired([hbarFirst, term()]), delivered()]);

    const p = await buy(buyer);

    const tx = signedTxId(calls[1]!.headers);
    expect(p).toMatchObject({ data: DATA, costUsdMicro: 3000, txId: tx, booked: true });
    expect(p.hashscanUrl).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\/0\.0\.9185802-\d+-\d{9}$/);
    expect(calls.map((c) => c.url)).toEqual([URL_, URL_]);
    expect(calls[0]!.headers.get("PAYMENT-SIGNATURE")).toBeNull();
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
      txId: tx,
      purpose: "x402 data for the token check: hbar402:token-snapshot",
      evidence: { product: "hbar402:token-snapshot", seller: "hbar402", feeds: "token", payer: PAYER },
    });
  });

  it("keeps the looked-up token off the public ledger row", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { db, buyer } = setup([paymentRequired([term()]), delivered()]);
    await buyer.buy(HBAR402_TOKEN_SNAPSHOT, "0.0.5555555");
    expect(JSON.stringify(readLedger(db, "hedera:testnet").rows)).not.toContain("0.0.5555555");
  });

  it("logs the signed transaction ID before the paid call goes out", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((l: string) => void lines.push(l));
    const { buyer } = setup([
      paymentRequired([term()]),
      () => {
        expect(lines.some((l) => l.includes("x402_payment_signed") && l.includes('"txId":"0.0.9185802@'))).toBe(true);
        throw new Error("timeout");
      },
    ]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const err = await buy(buyer).catch((e: unknown) => e);
    expect(err).toMatchObject({ stage: "deliver", booked: false });
    expect((err as PurchaseError).txId).toMatch(/^0\.0\.9185802@/);
  });

  it("refuses when no term is USDC on the agent's network, before any debit", async () => {
    const { spendCap, buyer, calls } = setup([
      paymentRequired([term({ asset: "0.0.0", amount: "3000000" }), term({ network: "hedera:mainnet", asset: "0.0.456858" })]),
    ]);
    await expect(buy(buyer)).rejects.toMatchObject({ name: "PurchaseError", stage: "terms" });
    expect(calls).toHaveLength(1);
    expect(spendCap.status().spentUsdMicro).toBe(0);
  });

  it("refuses terms that pay anyone but the seller's pinned account, before any debit", async () => {
    for (const payTo of ["0.0.666", PAYER]) {
      const { spendCap, buyer } = setup([paymentRequired([term({ payTo })])]);
      await expect(buy(buyer)).rejects.toMatchObject({ stage: "terms" });
      expect(spendCap.status().spentUsdMicro).toBe(0);
    }
  });

  it("refuses terms that make the agent pay the network fee, or name no fee payer, before any debit", async () => {
    for (const extra of [{ feePayer: PAYER }, {}, { feePayer: 42 }]) {
      const { spendCap, buyer } = setup([paymentRequired([term({ extra })])]);
      await expect(buy(buyer)).rejects.toMatchObject({ stage: "terms" });
      expect(spendCap.status().spentUsdMicro).toBe(0);
    }
  });

  it("logs every failure after sending as unbooked, with the signed transaction", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const failures: Reply[] = [
      () => {
        throw new Error("timeout");
      },
      () => new Response("boom", { status: 500 }),
      delivered("failed"),
    ];
    for (const failure of failures) {
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const { buyer } = setup([paymentRequired([term()]), failure]);
      await expect(buy(buyer)).rejects.toMatchObject({ stage: "deliver" });
      const logged = err.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).toMatch(/"event":"x402_purchase_unbooked".*"txId":"0\.0\.9185802@/);
      err.mockRestore();
    }
  });

  it("treats a receipt with a non-text transaction ID as unbooked instead of crashing", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const odd: Reply = () =>
      new Response(JSON.stringify(DATA), {
        status: 200,
        headers: { "PAYMENT-RESPONSE": Buffer.from(JSON.stringify({ success: true, transaction: 123 })).toString("base64") },
      });
    const { db, buyer } = setup([paymentRequired([term()]), odd]);
    await expect(buy(buyer)).resolves.toMatchObject({ booked: false, unbookedReason: "receipt has no transaction ID" });
    expect(readLedger(db, "hedera:testnet").rowCount).toBe(0);
  });

  it("refuses a price above the per-purchase maximum, before any debit", async () => {
    const { spendCap, buyer } = setup([paymentRequired([term({ amount: "10001" })])]);
    await expect(buy(buyer)).rejects.toMatchObject({ stage: "price" });
    expect(spendCap.status().spentUsdMicro).toBe(0);
  });

  it("refuses a zero or malformed price", async () => {
    for (const amount of ["0", "-5", "1.5", "abc"]) {
      const { spendCap, buyer } = setup([paymentRequired([term({ amount })])]);
      await expect(buy(buyer)).rejects.toMatchObject({ stage: "price" });
      expect(spendCap.status().spentUsdMicro).toBe(0);
    }
  });

  it("has the payment library refuse a USDC payment over the cap on its own", async () => {
    const http = createAgentPaymentClient("hedera:testnet", PAYER, PrivateKey.generateECDSA(), 10_000);
    await expect(http.createPaymentPayload({ ...terms([term({ amount: "10001" })]) })).rejects.toThrow(/maxAmountPerPayment/);
  });

  it("signs nothing when the hourly spend cap is reached", async () => {
    const { buyer, calls } = setup([paymentRequired([term()])], { capUsdMicro: 2999 });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(buy(buyer)).rejects.toBeInstanceOf(SpendCapExceeded);
    expect(calls).toHaveLength(1);
  });

  it("logs and reports a signing failure after the debit, sending nothing", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    // The library's own cap is lower than the buyer's, so the library refuses to sign.
    const broken = createAgentPaymentClient("hedera:testnet", PAYER, PrivateKey.generateECDSA(), 1000);
    const { spendCap, buyer, calls } = setup([paymentRequired([term()])], { http: broken });
    await expect(buy(buyer)).rejects.toMatchObject({ stage: "pay" });
    expect(calls).toHaveLength(1);
    expect(spendCap.status().spentUsdMicro).toBe(3000);
    expect(err.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/x402_purchase_failed/);
  });

  it("refuses a seller that answers the unpaid call with anything but 402", async () => {
    const { spendCap, buyer } = setup([() => new Response("loop", { status: 308, headers: { location: URL_ } })]);
    await expect(buy(buyer)).rejects.toMatchObject({ stage: "terms" });
    expect(spendCap.status().spentUsdMicro).toBe(0);
  });

  it("refuses a product on another network than the agent's", async () => {
    const { buyer, calls } = setup([]);
    await expect(buyer.buy({ ...HBAR402_TOKEN_SNAPSHOT, network: "hedera:mainnet" }, "0.0.429274")).rejects.toMatchObject({ stage: "terms" });
    expect(calls).toHaveLength(0);
  });

  it("keeps the debit and books nothing when the paid call fails", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { db, spendCap, buyer } = setup([paymentRequired([term()]), () => new Response("boom", { status: 500 })]);
    await expect(buy(buyer)).rejects.toMatchObject({ stage: "deliver" });
    expect(spendCap.status().spentUsdMicro).toBe(3000);
    expect(readLedger(db, "hedera:testnet").rowCount).toBe(0);
  });

  it("reports the seller's reason when it refuses the payment with another 402", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const refusal: Reply = () =>
      new Response("{}", {
        status: 402,
        headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader({ ...terms([term()]), error: "invalid_exact_hedera_payload_signature_invalid" }) },
      });
    const { db, buyer } = setup([paymentRequired([term()]), refusal]);
    await expect(buy(buyer)).rejects.toThrow(/402: invalid_exact_hedera_payload_signature_invalid/);
    expect(readLedger(db, "hedera:testnet").rowCount).toBe(0);
  });

  it("books nothing when the settle receipt reports failure", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { db, buyer } = setup([paymentRequired([term()]), delivered("failed")]);
    await expect(buy(buyer)).rejects.toMatchObject({ stage: "deliver" });
    expect(readLedger(db, "hedera:testnet").rowCount).toBe(0);
  });

  it("returns data with no receipt or a receipt for another transaction unbooked, and logs it", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    for (const receipt of ["missing", "other-tx"] as const) {
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const { db, buyer } = setup([paymentRequired([term()]), delivered(receipt)]);
      const p = await buy(buyer);
      expect(p).toMatchObject({ data: DATA, booked: false, costUsdMicro: 3000 });
      expect(p.txId).toMatch(/^0\.0\.9185802@/);
      expect(readLedger(db, "hedera:testnet").rowCount).toBe(0);
      expect(err.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/x402_purchase_unbooked/);
    }
  });

  it("reports booked: false when the ledger write fails", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { db, buyer } = setup([paymentRequired([term()]), delivered()]);
    db.exec("DROP TABLE ledger");
    await expect(buy(buyer)).resolves.toMatchObject({ booked: false });
  });

  it("books the cost even when the paid-for body is not JSON, and says so in the error", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { db, buyer } = setup([paymentRequired([term()]), delivered("ok", "<html>")]);
    const err = await buy(buyer).catch((e: unknown) => e);
    expect(err).toMatchObject({ stage: "deliver", booked: true });
    expect(String(err)).toMatch(/paid and booked as 0\.0\.9185802@/);
    expect(readLedger(db, "hedera:testnet").rows[0]).toMatchObject({ kind: "cost", txId: (err as PurchaseError).txId });
  });
});
