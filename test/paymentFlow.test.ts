// End-to-end payment flow through the real x402 middleware, against a fake facilitator.

import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import type { FacilitatorClient } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements, SettleResponse, VerifyResponse } from "@x402/core/types";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { AccountId, Hbar, TransactionId, TransferTransaction } from "@x402/hedera";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import { openDb, type Db } from "../src/db.js";
import type { CheckResult } from "../src/checks/token.js";

const PAY_TO = "0.0.7001";
const FEE_PAYER = "0.0.7002";

const baseConfig: Config = {
  port: 0,
  trustProxyHops: 0,
  network: "hedera:testnet",
  payTo: PAY_TO,
  facilitatorUrls: ["http://fake"],
  priceCheckUsd: "0.001",
  databasePath: ":memory:",
  rateLimitIpPerMin: 1000,
  rateLimitPayerPerMin: 1000,
};

class FakeFacilitator implements FacilitatorClient {
  verifyCalls = 0;
  settleCalls = 0;
  settleFails = false;

  async verify(payload: PaymentPayload): Promise<VerifyResponse> {
    this.verifyCalls++;
    return { isValid: true, payer: String(payload.payload.payer ?? "0.0.8001") };
  }

  async settle(_payload: PaymentPayload, req: PaymentRequirements): Promise<SettleResponse> {
    this.settleCalls++;
    if (this.settleFails) {
      return { success: false, errorReason: "insufficient_funds", transaction: "", network: req.network };
    }
    return { success: true, transaction: `0.0.8001@170000000${this.settleCalls}.0`, network: req.network, payer: "0.0.8001" };
  }

  async getSupported() {
    return {
      kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet" as const, extra: { feePayer: FEE_PAYER } }],
      extensions: [],
      signers: {},
    };
  }
}

const TOKEN = { tokenId: "0.0.456858" };

/** Ask for the 402, then build a signed-shape payment for it from a fresh Hedera transaction. */
async function payFor(app: Parameters<typeof request>[0], payer = "0.0.8001"): Promise<string> {
  const res = await request(app).post("/v1/check/token").send(TOKEN);
  expect(res.status).toBe(402);
  const required = decodePaymentRequiredHeader(res.headers["payment-required"] ?? "");
  const accepted = required.accepts[0]!;
  const tx = new TransferTransaction()
    .setTransactionId(TransactionId.generate(AccountId.fromString(payer)))
    .setNodeAccountIds([new AccountId(3)])
    .addHbarTransfer(payer, Hbar.fromTinybars(-1))
    .addHbarTransfer(PAY_TO, Hbar.fromTinybars(1))
    .freeze();
  const payload: PaymentPayload = {
    x402Version: required.x402Version,
    resource: required.resource,
    accepted,
    payload: { transaction: Buffer.from(tx.toBytes()).toString("base64"), payer },
  };
  return encodePaymentSignatureHeader(payload);
}

describe("paid token check", () => {
  let db: Db;
  let facilitator: FakeFacilitator;
  let checkRuns: number;
  let tokenCheck: () => Promise<CheckResult>;

  const make = (overrides: Partial<Config> = {}) =>
    createApp({ config: { ...baseConfig, ...overrides }, db, facilitators: facilitator, tokenCheck });

  beforeEach(() => {
    db = openDb(":memory:");
    facilitator = new FakeFacilitator();
    checkRuns = 0;
    tokenCheck = async () => {
      checkRuns++;
      return { checkId: `c${checkRuns}`, verdict: "warn", score: 50, confidence: "none", reasons: [], evidence: [] };
    };
  });

  it("answers an unpaid request with 402 and payment terms", async () => {
    const res = await request(make()).post("/v1/check/token").send(TOKEN);
    expect(res.status).toBe(402);
    const required = decodePaymentRequiredHeader(res.headers["payment-required"] ?? "");
    expect(required.accepts[0]).toMatchObject({ scheme: "exact", network: "hedera:testnet", payTo: PAY_TO });
    expect(checkRuns).toBe(0);
  });

  it("rejects a malformed request with 400 before asking for payment", async () => {
    const res = await request(make()).post("/v1/check/token").send({ tokenId: "nope" });
    expect(res.status).toBe(400);
    expect(res.headers["payment-required"]).toBeUndefined();
  });

  it("verifies, claims, runs, settles and responds for a paid request", async () => {
    const app = make();
    const header = await payFor(app);
    const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(res.status).toBe(200);
    expect(res.body.checkId).toBe("c1");
    expect(res.headers["payment-response"]).toBeDefined();
    expect(facilitator.settleCalls).toBe(1);
    const row = db.prepare("SELECT status, settle_tx, payer FROM consumed_payments").get() as Record<string, unknown>;
    expect(row).toMatchObject({ status: "settled", settle_tx: "0.0.8001@1700000001.0", payer: "0.0.8001" });
  });

  it("returns the cached result for a replayed payment and does no new work", async () => {
    const app = make();
    const header = await payFor(app);
    const first = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    const replay = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);
    expect(checkRuns).toBe(1);
    expect(facilitator.settleCalls).toBe(1);
  });

  it("discards the result when settlement fails, and refuses a replay of that payment", async () => {
    const app = make();
    facilitator.settleFails = true;
    const header = await payFor(app);
    const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(res.status).toBe(402);
    expect(res.body.checkId).toBeUndefined();
    const row = db.prepare("SELECT status, result_json FROM consumed_payments").get() as Record<string, unknown>;
    expect(row).toMatchObject({ status: "settle_failed", result_json: null });

    facilitator.settleFails = false;
    const replay = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(replay.status).not.toBe(200);
    expect(checkRuns).toBe(1);
  });

  it("releases the claim and does not settle when the check throws", async () => {
    tokenCheck = async () => {
      throw new Error("boom");
    };
    const app = make();
    const header = await payFor(app);
    const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(res.status).toBe(500);
    expect(facilitator.settleCalls).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM consumed_payments").get()).toEqual({ n: 0 });
  });

  it("rate-limits a payer after verification", async () => {
    const app = make({ rateLimitPayerPerMin: 1 });
    const first = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app)).send(TOKEN);
    const second = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app)).send(TOKEN);
    expect(first.status).toBe(200);
    expect(second.status).not.toBe(200);
    expect(checkRuns).toBe(1);
    expect(facilitator.settleCalls).toBe(1);
  });

  it("rate-limits an IP before the 402", async () => {
    const app = make({ rateLimitIpPerMin: 1 });
    expect((await request(app).post("/v1/check/token").send(TOKEN)).status).toBe(402);
    const limited = await request(app).post("/v1/check/token").send(TOKEN);
    expect(limited.status).toBe(429);
    expect(facilitator.verifyCalls).toBe(0);
  });
});
