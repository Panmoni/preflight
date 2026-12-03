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
  builderAccountIds: [],
  spendCapUsdMicroPerHour: 500_000,
  hosting: null,
  publicBaseUrl: "http://localhost:8402",
  erc8004AgentId: null,
  hcs14Uaid: null,
  signingPublicKey: null,
};

class FakeFacilitator implements FacilitatorClient {
  verifyCalls = 0;
  settleCalls = 0;
  settleFails = false;

  async verify(payload: PaymentPayload): Promise<VerifyResponse> {
    this.verifyCalls++;
    const payer = String(payload.payload.payer ?? "0.0.8001");
    return payer === "none" ? { isValid: true } : { isValid: true, payer };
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

interface PayOptions {
  payer?: string;
  txId?: TransactionId;
  tinybars?: number;
}

/** Ask for the 402, then build a signed-shape payment for it from a Hedera transaction. */
async function payFor(app: Parameters<typeof request>[0], opts: PayOptions = {}): Promise<string> {
  const payer = opts.payer ?? "0.0.8001";
  const res = await request(app).post("/v1/check/token").send(TOKEN);
  expect(res.status).toBe(402);
  const required = decodePaymentRequiredHeader(res.headers["payment-required"] ?? "");
  const accepted = required.accepts[0]!;
  const amount = opts.tinybars ?? 1;
  const tx = new TransferTransaction()
    .setTransactionId(opts.txId ?? TransactionId.generate(AccountId.fromString(payer === "none" ? "0.0.8001" : payer)))
    .setNodeAccountIds([new AccountId(3)])
    .addHbarTransfer(payer === "none" ? "0.0.8001" : payer, Hbar.fromTinybars(-amount))
    .addHbarTransfer(PAY_TO, Hbar.fromTinybars(amount))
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
    createApp({ config: { ...baseConfig, ...overrides }, db, facilitators: facilitator, tokenCheck: () => tokenCheck() });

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

  it("writes one outside-revenue ledger row per settled payment, even on replay", async () => {
    const app = make();
    const header = await payFor(app);
    await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    const rows = db.prepare("SELECT kind, direction, counterparty, amount_atomic, usd_micro, tx_id FROM ledger").all();
    expect(rows).toEqual([
      {
        kind: "revenue_external",
        direction: "in",
        counterparty: "0.0.8001",
        amount_atomic: "1000",
        usd_micro: 1000,
        tx_id: "0.0.8001@1700000001.0",
      },
    ]);
  });

  it("files a builder-controlled payer's payment as builder revenue", async () => {
    const app = make({ builderAccountIds: ["0.0.8001"] });
    await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app)).send(TOKEN);
    expect(db.prepare("SELECT kind FROM ledger").all()).toEqual([{ kind: "revenue_builder" }]);
  });

  it("serves the ledger, totals and spend cap at GET /v1/ledger without payment", async () => {
    const app = make({ builderAccountIds: ["0.0.8002"] });
    await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app)).send(TOKEN);
    await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app, { payer: "0.0.8002" })).send(TOKEN);
    const res = await request(app).get("/v1/ledger");
    expect(res.status).toBe(200);
    expect(res.headers["payment-required"]).toBeUndefined();
    expect(res.body.network).toBe("hedera:testnet");
    expect(res.body.rowCount).toBe(2);
    expect(res.body.totals).toMatchObject({ outsideRevenueUsd: "0.001000", builderRevenueUsd: "0.001000", netUsd: "0.001000" });
    expect(res.body.rows[0].hashscanUrl).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\/0\.0\.8001-/);
    expect(res.body.spendCap).toMatchObject({ capUsd: "0.500000", spentUsd: "0.000000", remainingUsd: "0.500000" });
  });

  it("still records a settled payment when its revenue row cannot be written, and says so", async () => {
    const app = make();
    db.exec("CREATE TRIGGER fail_ledger BEFORE INSERT ON ledger BEGIN SELECT RAISE(ABORT, 'ledger down'); END");
    const errors: string[] = [];
    const orig = console.error;
    console.error = (l: string) => errors.push(l);
    try {
      const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app)).send(TOKEN);
      expect(res.status).toBe(200);
    } finally {
      console.error = orig;
    }
    expect(db.prepare("SELECT status FROM consumed_payments").get()).toEqual({ status: "settled" });
    const last = db.prepare("SELECT from_status, to_status, reason FROM payment_events ORDER BY id DESC LIMIT 1").get();
    expect(last).toEqual({ from_status: "settled", to_status: "settled", reason: "ledger_write_failed" });
    expect(errors.some((l) => JSON.parse(l).event === "ledger_write_failed")).toBe(true);
    expect((await request(app).get("/v1/ledger")).body.unbookedPayments).toBe(1);

    // The next start books it.
    db.exec("DROP TRIGGER fail_ledger");
    const restarted = make();
    const ledger = (await request(restarted).get("/v1/ledger")).body;
    expect(ledger.unbookedPayments).toBe(0);
    expect(ledger.totals.outsideRevenueUsd).toBe("0.001000");
    const last2 = db.prepare("SELECT reason FROM payment_events ORDER BY id DESC LIMIT 1").get();
    expect(last2).toEqual({ reason: "ledger_backfilled" });
  });

  it("writes no revenue row when settlement fails", async () => {
    const app = make();
    facilitator.settleFails = true;
    await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app)).send(TOKEN);
    expect(db.prepare("SELECT COUNT(*) AS n FROM ledger").get()).toEqual({ n: 0 });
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

  it("withholds the result when settlement fails, and refuses a replay of that payment", async () => {
    const app = make();
    facilitator.settleFails = true;
    const header = await payFor(app);
    const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(res.status).toBe(402);
    expect(res.body.checkId).toBeUndefined();
    const row = db.prepare("SELECT status, settle_error FROM consumed_payments").get() as Record<string, unknown>;
    expect(row.status).toBe("settle_failed");
    expect(row.settle_error).toBeTruthy();

    facilitator.settleFails = false;
    const replay = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(replay.status).not.toBe(200);
    expect(checkRuns).toBe(1);
  });

  it("releases the claim without settling when the check throws, and lets the same payment retry", async () => {
    const working = tokenCheck;
    tokenCheck = async () => {
      throw new Error("boom");
    };
    const app = make();
    const header = await payFor(app);
    const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "internal_error" });
    expect(facilitator.settleCalls).toBe(0);
    expect(db.prepare("SELECT status FROM consumed_payments").get()).toEqual({ status: "released" });

    tokenCheck = working;
    const retry = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(retry.status).toBe(200);
    expect(facilitator.settleCalls).toBe(1);
    const events = db.prepare("SELECT from_status, to_status FROM payment_events ORDER BY id").all();
    expect(events.map((e) => `${e.from_status}->${e.to_status}`)).toEqual([
      "null->claimed",
      "claimed->released",
      "released->claimed",
      "claimed->worked",
      "worked->settled",
    ]);
  });

  it("refuses a concurrent duplicate without disturbing the original payment", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    tokenCheck = async () => {
      checkRuns++;
      await gate;
      return { checkId: "slow", verdict: "warn", score: 50, confidence: "none", reasons: [], evidence: [] };
    };
    const app = make();
    const header = await payFor(app);
    const original = request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN).then((r) => r);
    while (checkRuns === 0) await new Promise((r) => setTimeout(r, 5));
    const duplicate = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(duplicate.status).toBe(402);
    open();
    expect((await original).status).toBe(200);
    expect(checkRuns).toBe(1);
    expect(db.prepare("SELECT status FROM consumed_payments").get()).toEqual({ status: "settled" });
  });

  it("refuses a replay of a settled payment for a different token, and does no work", async () => {
    const app = make();
    const header = await payFor(app);
    await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    const other = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send({ tokenId: "0.0.1" });
    expect(other.status).toBe(402);
    expect(checkRuns).toBe(1);
  });

  it("refuses a different transaction that reuses a settled transaction ID", async () => {
    const app = make();
    const txId = TransactionId.generate(AccountId.fromString("0.0.8001"));
    await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app, { txId })).send(TOKEN);
    const forged = await payFor(app, { txId, tinybars: 2 });
    const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", forged).send(TOKEN);
    expect(res.status).toBe(402);
    expect(res.body.checkId).toBeUndefined();
    expect(checkRuns).toBe(1);
    expect(facilitator.settleCalls).toBe(1);
  });

  it("refuses a payment whose verify response names no payer", async () => {
    const app = make();
    const res = await request(app)
      .post("/v1/check/token")
      .set("PAYMENT-SIGNATURE", await payFor(app, { payer: "none" }))
      .send(TOKEN);
    expect(res.status).toBe(402);
    expect(checkRuns).toBe(0);
  });

  it("answers malformed JSON with a JSON 400 and no stack trace", async () => {
    const res = await request(make()).post("/v1/check/token").set("content-type", "application/json").send("{bad");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "invalid_request" });
    expect(res.text).not.toMatch(/at .*\.(js|ts):/);
  });

  it("rate-limits a payer after verification", async () => {
    const app = make({ rateLimitPayerPerMin: 1 });
    const first = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app)).send(TOKEN);
    const second = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app)).send(TOKEN);
    expect(second.status).toBe(402);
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

describe("agent identity in responses", () => {
  const facilitator = new FakeFacilitator();
  const config: Config = { ...baseConfig, publicBaseUrl: "https://preflight.example", erc8004AgentId: 42 };
  const make = () =>
    createApp({
      config,
      db: openDb(":memory:"),
      facilitators: facilitator,
      tokenCheck: async () => ({ checkId: "c1", verdict: "warn", score: 50, confidence: "none", reasons: [], evidence: [] }),
    });
  const ERC8004 = "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e#42";

  it("serves the agent card for free", async () => {
    const res = await request(make()).get("/.well-known/agent-card.json");
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
    expect(res.body.registrations).toEqual([{ agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: 42 }]);
    expect(res.body.endpoints[0].url).toBe("https://preflight.example/v1/check/token");
    expect(res.headers["cache-control"]).toBe("public, max-age=300");
  });

  it("advertises the same price, payTo and network that the paywall charges", async () => {
    const app = make();
    const card = (await request(app).get("/.well-known/agent-card.json")).body;
    const unpaid = await request(app).post("/v1/check/token").send(TOKEN);
    const accepts = decodePaymentRequiredHeader(unpaid.headers["payment-required"] ?? "").accepts[0]!;
    const payment = card.endpoints[0].payment;
    expect(payment).toMatchObject({ network: accepts.network, payTo: accepts.payTo, scheme: accepts.scheme });
    // USDC has 6 decimals: the paywall's atomic amount is the card's USD price times 10^6.
    expect(BigInt(accepts.amount)).toBe(BigInt(Math.round(Number(payment.price.amount) * 1e6)));
  });

  it("names the agent on 402, 400 and health responses", async () => {
    const app = make();
    for (const res of [
      await request(app).post("/v1/check/token").send(TOKEN),
      await request(app).post("/v1/check/token").send({ tokenId: "nope" }),
      await request(app).get("/health"),
    ]) {
      expect(res.headers["x-agent-erc8004"]).toBe(ERC8004);
      expect(res.headers["x-agent-card"]).toBe("https://preflight.example/.well-known/agent-card.json");
    }
  });

  it("puts the identity in a paid result and in its replay", async () => {
    const app = make();
    const header = await payFor(app);
    const first = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(first.status).toBe(200);
    expect(first.body.agent).toEqual({
      card: "https://preflight.example/.well-known/agent-card.json",
      erc8004: { agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: 42 },
      uaid: null,
    });
    const replay = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(replay.body.agent).toEqual(first.body.agent);
    expect(replay.headers["x-agent-erc8004"]).toBe(ERC8004);
  });
});
