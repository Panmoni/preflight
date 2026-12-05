// End-to-end payment flow through the real x402 middleware, against a fake facilitator.

import { createHash } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FacilitatorClient } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements, SettleResponse, VerifyResponse } from "@x402/core/types";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { AccountId, Hbar, PrivateKey, TransactionId, TransferTransaction } from "@x402/hedera";
import { basePrices, createApp } from "../src/app.js";
import { findMisbookedRevenue, paymentIdOf } from "../src/payments.js";
import { createPolicy, MODE_HOLD_MS, type Policy } from "../src/policy.js";
import type { Config } from "../src/config.js";
import { openDb, type Db } from "../src/db.js";
import { recordLedgerRow } from "../src/ledger.js";
import type { TxOutcome, TxReader } from "../src/mirrorNode.js";
import type { TokenCheckInput, TokenCheckOutcome } from "../src/checks/token.js";
import type { AddressCheckInput, AddressCheckOutcome } from "../src/checks/address.js";
import type { AgentCheckInput, AgentCheckOutcome } from "../src/checks/agent.js";
import type { TxCheckInput, TxCheckOutcome } from "../src/checks/tx.js";
import { createSigner, verifySignedResult } from "../src/signing.js";
import { createHcsWorker } from "../src/hcs.js";
import { rootFromProof } from "../src/merkle.js";
import { BATCH_MAX_AGE_MS, checkHash } from "../src/receipts.js";
import { createSpendCap } from "../src/spendCap.js";
import { createAgentPaymentClient } from "../src/buyer.js";
import { createTryBuyer, MAX_TRY_PRICE_USD_MICRO } from "../src/tryCheck.js";

const PAY_TO = "0.0.7001";
const FEE_PAYER = "0.0.7002";

const baseConfig: Config = {
  port: 0,
  trustProxyHops: 0,
  network: "hedera:testnet",
  payTo: PAY_TO,
  facilitatorUrls: ["http://fake"],
  priceQuickUsd: "0.005",
  priceStandardUsd: "0.02",
  priceDeepUsd: "0.10",
  databasePath: ":memory:",
  rateLimitIpPerMin: 1000,
  rateLimitPayerPerMin: 1000,
  builderAccountIds: [],
  spendCapUsdMicroPerHour: 500_000,
  maxPurchaseUsdMicro: 10_000,
  hosting: null,
  publicBaseUrl: "http://localhost:8402",
  erc8004AgentId: null,
  hcs14Uaid: null,
  signingPublicKey: null,
  mirrorNodeUrl: "http://mirror.fake",
  signingPrivateKey: undefined,
  deepinfraApiKey: undefined,
  deepinfraModel: "deepseek-ai/DeepSeek-V4.1-Flash",
  anthropicApiKey: undefined,
  anthropicModel: "claude-haiku-5-5",
  deepinfraPrice: { inputPerMillionUsd: 0.2, outputPerMillionUsd: 0.6 },
  anthropicPrice: { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.5 },
  llmTimeoutMs: 1000,
  labelSetVersion: "none",
  ensName: null,
  ensLookup: null,
  booksPublicPayers: new Map(),
  booksPeerUrls: [],
  policy: { instance: "main", mainAgentAccountId: null, fixedCostUsdMicroPerDay: 500_000, demandRpmThreshold: 30, demandPriceUpPct: 50 },
  hcs: null,
  treasuryGuard: null,
};

const signer = createSigner(undefined, "hedera:testnet");

function fakeOutcome(checkId: string, input: TokenCheckInput): TokenCheckOutcome {
  return {
    kind: "result",
    result: {
      checkId,
      check: "token",
      tier: input.tier,
      network: "hedera:testnet",
      token: { id: input.tokenId, name: null, symbol: null },
      verdict: "allow",
      score: 0,
      confidence: "high",
      reasons: ["No evidence of risk found."],
      findings: [],
      evidence: [],
      llm: "not_used",
      labelSetVersion: "none",
      checkedAt: "2026-12-03T00:00:00.000Z",
    },
  };
}

class FakeFacilitator implements FacilitatorClient {
  verifyCalls = 0;
  settleCalls = 0;
  settleFails = false;
  /** A faulty facilitator's answer: success, naming this transaction instead of the payment's own. */
  settleTx: string | null = null;

  async verify(payload: PaymentPayload): Promise<VerifyResponse> {
    this.verifyCalls++;
    const payer = String(payload.payload.payer ?? "0.0.8001");
    return payer === "none" ? { isValid: true } : { isValid: true, payer };
  }

  async settle(payload: PaymentPayload, req: PaymentRequirements): Promise<SettleResponse> {
    this.settleCalls++;
    if (this.settleFails) {
      return { success: false, errorReason: "insufficient_funds", transaction: "", network: req.network };
    }
    return { success: true, transaction: this.settleTx ?? paymentIdOf(payload), network: req.network, payer: "0.0.8001" };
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

const noTx = async (): Promise<TxCheckOutcome> => {
  throw new Error("tx check not expected in this test");
};

const noAddress = async (): Promise<AddressCheckOutcome> => {
  throw new Error("address check not expected in this test");
};

function fakeAddressOutcome(checkId: string, input: AddressCheckInput): AddressCheckOutcome {
  return {
    kind: "result",
    result: {
      checkId,
      check: "address",
      tier: input.tier,
      network: "hedera:testnet",
      account: { id: input.address, evmAddress: null },
      verdict: "allow",
      score: 0,
      confidence: "medium",
      reasons: ["No evidence of risk found."],
      findings: [],
      evidence: [],
      llm: "not_used",
      labels: [],
      labelSetVersion: "none",
      checkedAt: "2026-12-03T00:00:00.000Z",
    },
  };
}

interface PayOptions {
  path?: string;
  payer?: string;
  txId?: TransactionId;
  tinybars?: number;
  body?: object;
}

/** Ask for the 402, then build a signed-shape payment for it from a Hedera transaction. */
async function payFor(app: Parameters<typeof request>[0], opts: PayOptions = {}): Promise<string> {
  const payer = opts.payer ?? "0.0.8001";
  const res = await request(app).post(opts.path ?? "/v1/check/token").send(opts.body ?? TOKEN);
  expect(res.status).toBe(402);
  const required = decodePaymentRequiredHeader(res.headers["payment-required"] ?? "");
  const accepted = required.accepts[0]!;
  const amount = opts.tinybars ?? 1;
  const tx = new TransferTransaction()
    // The facilitator pays the fee, so its fee payer names the transaction, as on-chain.
    .setTransactionId(opts.txId ?? TransactionId.generate(AccountId.fromString(FEE_PAYER)))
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

/** The agent route's check in every app below; the agent block swaps it per test. */
let agentCheckFor: (input: AgentCheckInput) => Promise<AgentCheckOutcome> = async () => {
  throw new Error("agent check not expected in this test");
};

function fakeAgentOutcome(checkId: string, input: AgentCheckInput): AgentCheckOutcome {
  return {
    kind: "result",
    result: {
      checkId,
      check: "agent",
      tier: input.tier,
      network: "hedera:testnet",
      subject:
        "agentId" in input
          ? { kind: "erc8004", agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: input.agentId, owner: null, wallet: null, registrationUri: null, name: null }
          : { kind: "hcs14", uaid: input.uaid, registry: "x", name: null },
      verdict: "allow",
      score: 0,
      confidence: "medium",
      reasons: ["No evidence of risk found in what was checked."],
      findings: [],
      evidence: [],
      llm: "not_used",
      checkedAt: "2026-12-03T00:00:00.000Z",
    },
  };
}

describe("paid token check", () => {
  let db: Db;
  let facilitator: FakeFacilitator;
  let checkRuns: number;
  let tokenCheck: (input: TokenCheckInput) => Promise<TokenCheckOutcome>;

  const make = (overrides: Partial<Config> = {}) =>
    createApp({
      config: { ...baseConfig, ...overrides },
      db,
      facilitators: facilitator,
      signer,
      tokenCheck: (i) => tokenCheck(i),
      addressCheck: noAddress,
      agentCheck: (i) => agentCheckFor(i),
      txCheck: noTx,
      spendCap: createSpendCap(db, baseConfig.spendCapUsdMicroPerHour),
    });

  beforeEach(() => {
    db = openDb(":memory:");
    facilitator = new FakeFacilitator();
    checkRuns = 0;
    tokenCheck = async (input) => {
      checkRuns++;
      return fakeOutcome(`c${checkRuns}`, input);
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
    const row = db.prepare("SELECT payment_id, status, settle_tx, payer FROM consumed_payments").get() as Record<string, unknown>;
    expect(row).toMatchObject({ status: "settled", settle_tx: row.payment_id, payer: "0.0.8001" });
  });

  it("writes one outside-revenue ledger row per settled payment, even on replay", async () => {
    const app = make();
    const header = await payFor(app);
    await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    const { payment_id: id } = db.prepare("SELECT payment_id FROM consumed_payments").get() as { payment_id: string };
    const rows = db.prepare("SELECT kind, direction, counterparty, amount_atomic, usd_micro, tx_id FROM ledger").all();
    expect(rows).toEqual([
      {
        kind: "revenue_external",
        direction: "in",
        counterparty: "0.0.8001",
        amount_atomic: "5000",
        usd_micro: 5000,
        tx_id: id,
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
    expect(res.body.totals).toMatchObject({ outsideRevenueUsd: "0.005000", builderRevenueUsd: "0.005000", netUsd: "0.005000" });
    expect(res.body.rows[0].hashscanUrl).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\/0\.0\.7002-/);
    expect(res.body.spendCap).toMatchObject({ capUsd: "0.500000", spentUsd: "0.000000", remainingUsd: "0.500000" });
    expect(res.body.treasuryGuard).toBeNull();
  });

  it("shows the on-chain treasury guard in the ledger once it is configured", async () => {
    const view = {
      status: "unavailable" as const,
      claim: "The agent can't drain its own treasury",
      chainId: 11155111,
      account: "0x00000000000000000000000000000000000000aa",
      guard: "0x00000000000000000000000000000000000000bb",
      checkedAt: "2026-12-03T00:00:00.000Z",
    };
    const app = createApp({
      config: baseConfig,
      db,
      facilitators: facilitator,
      signer,
      tokenCheck: (i) => tokenCheck(i),
      addressCheck: noAddress,
      agentCheck: (i) => agentCheckFor(i),
      txCheck: noTx,
      spendCap: createSpendCap(db, baseConfig.spendCapUsdMicroPerHour),
      guardStatus: async () => view,
    });
    expect((await request(app).get("/v1/ledger")).body.treasuryGuard).toEqual(view);
  });

  it("serves the public books at GET /v1/books to any origin, naming only permitted payers", async () => {
    const app = make({
      builderAccountIds: ["0.0.8003"],
      booksPublicPayers: new Map([["0.0.8001", "Team Alpha"]]),
      booksPeerUrls: ["https://mainnet.preflight.example"],
    });
    for (const payer of ["0.0.8001", "0.0.8002", "0.0.8003"]) {
      const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app, { payer })).send(TOKEN);
      expect(res.status).toBe(200);
    }
    const res = await request(app).get("/v1/books");
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
    expect(res.headers["payment-required"]).toBeUndefined();
    expect(res.body).toMatchObject({
      instance: "main",
      network: "hedera:testnet",
      totals: { outsideRevenueUsd: "0.010000", builderRevenueUsd: "0.005000", netUsd: "0.010000" },
      payers: { outsideCount: 2, named: [{ name: "Team Alpha", accountId: "0.0.8001", checks: 1 }], unnamed: { count: 1, checks: 1 } },
      policy: { mode: "healthy" },
      unbookedPayments: 0,
      unsurePayments: 0,
      // Each ledger row queues one HCS message, and nothing has been posted.
      hcs: { topicId: null, unposted: 3, pendingReceipts: 3 },
      peers: ["https://mainnet.preflight.example"],
    });
    expect(res.body.recentChecks.map((c: { payer: string }) => c.payer).sort()).toEqual(["Team Alpha", "builder", "outside agent"]);
    const byPayer = (p: string) => res.body.recentChecks.find((c: { payer: string }) => c.payer === p);
    expect(byPayer("Team Alpha")).toMatchObject({ check: "token", tier: "quick", subject: "0.0.456858", verdict: "allow", priceUsd: "0.005000" });
    expect(byPayer("outside agent")).toMatchObject({ check: "token", tier: "quick", subject: null, verdict: null, priceUsd: "0.005000" });
    expect(JSON.stringify(res.body.payers) + JSON.stringify(res.body.recentChecks)).not.toMatch(/0\.0\.800[23]/);
  });

  it("lets another origin read a refused /v1/books response", async () => {
    const app = make({ rateLimitIpPerMin: 1 });
    expect((await request(app).get("/v1/books")).status).toBe(200);
    const refused = await request(app).get("/v1/books");
    expect(refused.status).toBe(429);
    expect(refused.headers["access-control-allow-origin"]).toBe("*");
  });

  it("serves the dashboard page at GET /books, running only its own pinned script", async () => {
    const res = await request(make({ booksPeerUrls: ["https://mainnet.preflight.example"] })).get("/books");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/html/);
    const csp = res.headers["content-security-policy"] as string;
    expect(csp).toMatch(/default-src 'none'/);
    expect(csp).toMatch(/connect-src 'self' https:\/\/mainnet\.preflight\.example(;|$)/);
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval/);
    // The CSP's hashes match the page's own inline script and style.
    const hash = (tag: string) => {
      const body = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(res.text)![1]!;
      return `'sha256-${createHash("sha256").update(body).digest("base64")}'`;
    };
    expect(csp).toContain(`script-src ${hash("script")}`);
    expect(csp).toContain(`style-src ${hash("style")}`);
    expect(res.text).toContain('fetch(origin + "/v1/books"');
    expect(res.text).not.toMatch(/innerHTML/);
  });

  it("redirects the bare domain to the books page", async () => {
    const res = await request(make()).get("/");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/books");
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
    expect(ledger.totals.outsideRevenueUsd).toBe("0.005000");
    const last2 = db.prepare("SELECT reason FROM payment_events ORDER BY id DESC LIMIT 1").get();
    expect(last2).toEqual({ reason: "ledger_backfilled" });
  });

  it("books a settle that names the payment's own transaction in mirror-node form", async () => {
    const app = make();
    const id = "0.0.7002@1700000000.000000005";
    facilitator.settleTx = "0.0.7002-1700000000-000000005";
    const header = await payFor(app, { txId: TransactionId.fromString(id) });
    expect((await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN)).status).toBe(200);
    expect(db.prepare("SELECT status, settle_tx FROM consumed_payments").get()).toEqual({ status: "settled", settle_tx: id });
    expect(db.prepare("SELECT tx_id FROM ledger").all()).toEqual([{ tx_id: id }]);
    // Its replay is served from the cache.
    expect((await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN)).status).toBe(200);
    expect(checkRuns).toBe(1);
  });

  it("never backfills revenue for a settled row naming another transaction, and hands it to reconcile", async () => {
    const app = make();
    db.exec("CREATE TRIGGER fail_ledger BEFORE INSERT ON ledger BEGIN SELECT RAISE(ABORT, 'ledger down'); END");
    const errors: string[] = [];
    const orig = console.error;
    console.error = (l: string) => errors.push(l);
    try {
      await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app)).send(TOKEN);
      db.exec("DROP TRIGGER fail_ledger");
      // A row settled before settle transactions were checked.
      db.prepare("UPDATE consumed_payments SET settle_tx = '0.0.8001@1600000000.1'").run();
      const ledger = (await request(make()).get("/v1/ledger")).body;
      expect(ledger.rowCount).toBe(0);
    } finally {
      console.error = orig;
    }
    expect(errors.some((l) => JSON.parse(l).event === "ledger_backfill_refused")).toBe(true);
    // Unsure again: the reconcile sweep checks the payment's own transaction on-chain.
    expect(db.prepare("SELECT status FROM consumed_payments").get()).toEqual({ status: "settle_failed" });
    const last = db.prepare("SELECT from_status, to_status, reason FROM payment_events ORDER BY id DESC LIMIT 1").get();
    expect(last).toEqual({ from_status: "settled", to_status: "settle_failed", reason: "settle_tx_unverified" });
  });

  it("counts unsure payments on the ledger and the books: settle_failed, and claims past the x402 timeout", async () => {
    const insert = db.prepare(
      `INSERT INTO consumed_payments (payment_id, payload_sha256, request_sha256, payer, route, network, asset, amount_atomic, status, updated_at)
       VALUES (?, 'p', 'r', '0.0.8001', '/v1/check/token', 'hedera:testnet', '0.0.429274', '5000', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?))`,
    );
    insert.run("0.0.8001@1700000000.1", "settle_failed", "-10 seconds");
    insert.run("0.0.8001@1700000000.2", "claimed", "-301 seconds");
    insert.run("0.0.8001@1700000000.3", "worked", "-301 seconds");
    // Not unsure: a claim still inside the timeout, and finished rows.
    insert.run("0.0.8001@1700000000.4", "worked", "-10 seconds");
    insert.run("0.0.8001@1700000000.5", "released", "-301 seconds");
    const app = make();
    expect((await request(app).get("/v1/ledger")).body).toMatchObject({ unbookedPayments: 0, unsurePayments: 3 });
    expect((await request(app).get("/v1/books")).body).toMatchObject({ unbookedPayments: 0, unsurePayments: 3 });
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

  it("returns a receipt with each result, and its proof and HCS sequence number once the batch posts", async () => {
    const app = make({ hcs: { topicId: "0.0.9001", operatorId: "0.0.7002" } });
    const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app)).send(TOKEN);
    const receipt = res.body.receipt;
    // The receipt hashes the verdict without receipt and signature, and sits inside the signature.
    expect(receipt).toEqual({ checkHash: checkHash(res.body), url: "/v1/receipts/c1" });
    expect(verifySignedResult(res.body, signer.publicKey)).toBe(true);

    expect((await request(app).get("/v1/receipts/c1")).body).toMatchObject({ network: "hedera:testnet", status: "pending", batch: null });
    const ledger = (await request(app).get("/v1/ledger")).body;
    // The revenue row is queued for the topic; the receipt waits for its batch.
    expect(ledger.hcs).toMatchObject({ topicId: "0.0.9001", unposted: 1, pendingReceipts: 1 });

    const sent: string[] = [];
    const publisher = {
      topicId: "0.0.9001",
      submit: async (m: string) => ({ sequenceNumber: sent.push(m), transactionId: "0.0.7002@1700000000.1" }),
    };
    const log = console.log;
    console.log = () => {};
    try {
      await createHcsWorker(db, publisher, { now: () => new Date(Date.now() + BATCH_MAX_AGE_MS) }).runCycle();
    } finally {
      console.log = log;
    }
    const posted = (await request(app).get("/v1/receipts/c1")).body;
    expect(posted).toMatchObject({ status: "posted", checkHash: receipt.checkHash, batch: { topicId: "0.0.9001", sequenceNumber: 2 } });
    expect(rootFromProof(posted.checkHash, posted.batch.proof)).toBe(JSON.parse(sent[1]!).root);
    expect(JSON.parse(sent[0]!)).toMatchObject({ type: "preflight.ledger", kind: "revenue_external", txId: (db.prepare("SELECT payment_id FROM consumed_payments").get() as { payment_id: string }).payment_id });
  });

  it("publishes no receipt for a result withheld by a failed settlement", async () => {
    const app = make();
    facilitator.settleFails = true;
    await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app)).send(TOKEN);
    expect((await request(app).get("/v1/receipts/c1")).status).toBe(404);
    expect((await request(app).get("/v1/receipts/not%20an%20id")).status).toBe(404);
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
    tokenCheck = async (input) => {
      checkRuns++;
      await gate;
      return fakeOutcome("slow", input);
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
    const txId = TransactionId.generate(AccountId.fromString(FEE_PAYER));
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

  it("prices Quick by default and Standard when asked, and refuses an unknown tier", async () => {
    const app = make();
    const quick = decodePaymentRequiredHeader((await request(app).post("/v1/check/token").send(TOKEN)).headers["payment-required"] ?? "");
    const standard = decodePaymentRequiredHeader(
      (await request(app).post("/v1/check/token").send({ ...TOKEN, tier: "standard" })).headers["payment-required"] ?? "",
    );
    expect(Number(standard.accepts[0]!.amount)).toBe(4 * Number(quick.accepts[0]!.amount));
    const bad = await request(app).post("/v1/check/token").send({ ...TOKEN, tier: "deep" });
    expect(bad.status).toBe(400);
    expect(bad.headers["payment-required"]).toBeUndefined();
  });

  it("passes the tier to the check and signs the result with the response key", async () => {
    const app = make();
    const body = { ...TOKEN, tier: "standard" };
    const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app, { body })).send(body);
    expect(res.status).toBe(200);
    expect(res.body.tier).toBe("standard");
    expect(res.body.signature.publicKey).toBe(signer.publicKey);
    expect(verifySignedResult(res.body, signer.publicKey)).toBe(true);
  });

  it("answers 503 without settling when every LLM is down, offering Quick at the Quick price", async () => {
    tokenCheck = async (input) => {
      checkRuns++;
      return input.tier === "standard" ? { kind: "llm_down" } : fakeOutcome(`c${checkRuns}`, input);
    };
    const app = make();
    const body = { ...TOKEN, tier: "standard" };
    const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app, { body })).send(body);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ error: "llm_unavailable", offer: { tier: "quick", price: "$0.005" } });
    expect(res.body.verdict).toBeUndefined();
    expect(facilitator.settleCalls).toBe(0);
    expect(db.prepare("SELECT status FROM consumed_payments").get()).toEqual({ status: "released" });

    const quick = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app)).send(TOKEN);
    expect(quick.status).toBe(200);
    expect(quick.body.tier).toBe("quick");
    expect(facilitator.settleCalls).toBe(1);
  });

  it("answers 503 without settling when the hour's spend cap refuses the LLM call, offering Quick", async () => {
    tokenCheck = async (input) => (input.tier === "standard" ? { kind: "llm_down", cause: "spend_cap" } : fakeOutcome("c1", input));
    const app = make();
    const body = { ...TOKEN, tier: "standard" };
    const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", await payFor(app, { body })).send(body);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ error: "llm_unavailable", cause: "spend_cap", offer: { tier: "quick", price: "$0.005" } });
    expect(res.body.message).toMatch(/spend cap/);
    expect(facilitator.settleCalls).toBe(0);
    expect(db.prepare("SELECT status FROM consumed_payments").get()).toEqual({ status: "released" });
  });

  it("refuses a Quick-priced payment sent with a Standard request", async () => {
    const app = make();
    const quickPayment = await payFor(app);
    const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", quickPayment).send({ ...TOKEN, tier: "standard" });
    expect(res.status).toBe(402);
    expect(checkRuns).toBe(0);
    expect(facilitator.settleCalls).toBe(0);
  });
});

class FakeTxReader implements TxReader {
  outcomes = new Map<string, TxOutcome>();
  latest = 0;
  reads: string[] = [];
  latestReads = 0;

  async readTransaction(txId: string): Promise<TxOutcome> {
    this.reads.push(txId);
    return this.outcomes.get(txId) ?? { kind: "absent", source: `mirror/${txId}` };
  }

  async latestConsensusSeconds(): Promise<number> {
    this.latestReads++;
    return this.latest;
  }
}

describe("reconciling unsure settle outcomes", () => {
  let db: Db;
  let facilitator: FakeFacilitator;
  let reader: FakeTxReader;
  let checkRuns: number;
  let errors: string[];
  const origError = console.error;

  const make = (txReader?: TxReader) =>
    createApp({
      config: baseConfig,
      db,
      facilitators: facilitator,
      signer,
      tokenCheck: async (input) => fakeOutcome(`c${++checkRuns}`, input),
      addressCheck: noAddress,
      agentCheck: (i) => agentCheckFor(i),
      txCheck: noTx,
      spendCap: createSpendCap(db, baseConfig.spendCapUsdMicroPerHour),
      txReader,
    });

  const row = () =>
    db.prepare("SELECT payment_id, status, asset, amount_atomic, settle_tx FROM consumed_payments").get() as Record<string, string>;
  const lastEvent = () =>
    db.prepare("SELECT from_status, to_status, reason, detail_json FROM payment_events ORDER BY id DESC LIMIT 1").get() as Record<string, string>;
  const paid = (p: Record<string, string>, amount = BigInt(p.amount_atomic!)): TxOutcome => ({
    kind: "landed",
    consensusTimestamp: "1700000003.000000001",
    source: "mirror/tx",
    transfers: [
      { asset: p.asset!, account: "0.0.8001", amount: -amount },
      { asset: p.asset!, account: PAY_TO, amount },
      { asset: "0.0.0", account: FEE_PAYER, amount: -100n },
    ],
  });

  /** A paid request whose settle reports failure: the row ends settle_failed with no transaction named. */
  async function settleFailedPayment(): Promise<{ header: string; id: string }> {
    const app = make();
    facilitator.settleFails = true;
    const header = await payFor(app);
    expect((await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN)).status).toBe(402);
    facilitator.settleFails = false;
    const r = row();
    expect(r).toMatchObject({ status: "settle_failed", settle_tx: null });
    return { header, id: r.payment_id! };
  }

  beforeEach(() => {
    db = openDb(":memory:");
    facilitator = new FakeFacilitator();
    reader = new FakeTxReader();
    checkRuns = 0;
    errors = [];
    console.error = (l: string) => errors.push(l);
  });
  afterEach(() => {
    console.error = origError;
  });

  it("settles a failed-settle payment whose transaction landed, books it, and serves its replay", async () => {
    const { header, id } = await settleFailedPayment();
    reader.outcomes.set(id, paid(row()));
    const app = make(reader);
    await vi.waitFor(() => expect(row().status).toBe("settled"));

    expect(row().settle_tx).toBe(id);
    expect(lastEvent()).toMatchObject({ from_status: "settle_failed", to_status: "settled", reason: "reconciled_settled" });
    expect(JSON.parse(lastEvent().detail_json!)).toMatchObject({ transaction: id, consensusTimestamp: "1700000003.000000001" });
    expect(db.prepare("SELECT kind, tx_id, amount_atomic, evidence_json FROM ledger").all()).toEqual([
      { kind: "revenue_external", tx_id: id, amount_atomic: "5000", evidence_json: JSON.stringify({ paymentId: id, network: "hedera:testnet", reconciled: true }) },
    ]);

    const replay = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(replay.status).toBe(200);
    expect(replay.body.checkId).toBe("c1");
    expect(checkRuns).toBe(1);
    expect(facilitator.settleCalls).toBe(1);
  });

  it("leaves a landed transaction alone when it did not pay the agreed amount to payTo", async () => {
    const { id } = await settleFailedPayment();
    reader.outcomes.set(id, paid(row(), 1n));
    make(reader);
    await vi.waitFor(() => expect(errors.some((l) => JSON.parse(l).event === "payment_reconcile_mismatch")).toBe(true));
    expect(row().status).toBe("settle_failed");
    expect(db.prepare("SELECT COUNT(*) AS n FROM ledger").get()).toEqual({ n: 0 });
  });

  it("books a payment funded from several accounts when the full price reached payTo", async () => {
    const { id } = await settleFailedPayment();
    const p = row();
    reader.outcomes.set(id, {
      kind: "landed",
      consensusTimestamp: "1700000003.000000001",
      source: "m",
      transfers: [
        { asset: p.asset!, account: "0.0.8001", amount: -3000n },
        { asset: p.asset!, account: "0.0.8009", amount: -2000n },
        { asset: p.asset!, account: PAY_TO, amount: 5000n },
      ],
    });
    make(reader);
    await vi.waitFor(() => expect(row().status).toBe("settled"));
    expect(JSON.parse(lastEvent().detail_json!)).toMatchObject({ toPayTo: "5000", fromPayer: "-3000" });
  });

  it("releases a payment whose transaction failed at consensus, with the evidence", async () => {
    const { id } = await settleFailedPayment();
    reader.outcomes.set(id, { kind: "failed", result: "INSUFFICIENT_TOKEN_BALANCE", consensusTimestamp: "1700000003.0", source: "m" });
    // Not before the valid window and its margin have passed: some failures leave the ID usable.
    const validStart = Number(/@(\d+)\./.exec(id)![1]);
    reader.latest = validStart + 240;
    make(reader);
    await vi.waitFor(() => expect(reader.reads).toEqual([id]));
    await new Promise((r) => setImmediate(r));
    expect(row().status).toBe("settle_failed");
    reader.latest = validStart + 241;
    make(reader);
    await vi.waitFor(() => expect(row().status).toBe("released"));
    expect(lastEvent()).toMatchObject({ from_status: "settle_failed", to_status: "released", reason: "reconciled_failed" });
    expect(JSON.parse(lastEvent().detail_json!)).toMatchObject({ transaction: id, result: "INSUFFICIENT_TOKEN_BALANCE" });
    expect(db.prepare("SELECT COUNT(*) AS n FROM ledger").get()).toEqual({ n: 0 });
  });

  it("waits on a missing transaction until the mirror node is past its expiry and margin, then releases it", async () => {
    const { id } = await settleFailedPayment();
    const validStart = Number(/@(\d+)\./.exec(id)![1]);
    reader.latest = validStart + 240;
    make(reader);
    await vi.waitFor(() => expect(reader.latestReads).toBe(1));
    await new Promise((r) => setImmediate(r));
    expect(row().status).toBe("settle_failed");

    reader.latest = validStart + 241;
    make(reader);
    await vi.waitFor(() => expect(row().status).toBe("released"));
    expect(JSON.parse(lastEvent().detail_json!)).toMatchObject({ result: "not_found_after_expiry", validUntil: validStart + 180 });
  });

  it("checks claimed and worked rows only once untouched past the x402 timeout", async () => {
    const insert = db.prepare(
      `INSERT INTO consumed_payments (payment_id, payload_sha256, request_sha256, payer, route, network, asset, amount_atomic, status, result_json, updated_at)
       VALUES (?, 'p', 'r', '0.0.8001', '/v1/check/token', 'hedera:testnet', '0.0.429274', '5000', ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?))`,
    );
    insert.run("0.0.8001@1700000000.1", "worked", '{"checkId":"old"}', "-301 seconds");
    insert.run("0.0.8001@1700000000.2", "claimed", null, "-301 seconds");
    insert.run("0.0.8001@1700000000.3", "worked", '{"checkId":"young"}', "-10 seconds");
    const p = { asset: "0.0.429274", amount_atomic: "5000" };
    reader.outcomes.set("0.0.8001@1700000000.1", paid(p));
    reader.latest = 1700000000 + 241;
    make(reader);
    const status = (id: string) => (db.prepare("SELECT status FROM consumed_payments WHERE payment_id = ?").get(id) as { status: string }).status;
    await vi.waitFor(() => expect(status("0.0.8001@1700000000.2")).toBe("released"));
    expect(status("0.0.8001@1700000000.1")).toBe("settled");
    expect(status("0.0.8001@1700000000.3")).toBe("worked");
    expect(reader.reads).toEqual(["0.0.8001@1700000000.1", "0.0.8001@1700000000.2"]);
  });

  it("reads the newest consensus time before looking a transaction up", async () => {
    const { id } = await settleFailedPayment();
    const validStart = Number(/@(\d+)\./.exec(id)![1]);
    // The mirror node ingests the transaction (and moves past its expiry) between the two reads.
    const order: string[] = [];
    const racing: TxReader = {
      async latestConsensusSeconds() {
        order.push("latest");
        return order.includes("tx") ? validStart + 500 : validStart + 10;
      },
      async readTransaction() {
        order.push("tx");
        return { kind: "absent", source: "m" };
      },
    };
    make(racing);
    await vi.waitFor(() => expect(order).toEqual(["latest", "tx"]));
    await new Promise((r) => setImmediate(r));
    expect(row().status).toBe("settle_failed");
  });

  it("books no revenue when a successful settle names another transaction, and reconciles the payment's own", async () => {
    const app = make();
    // A faulty facilitator reports success with another real transaction from the same payer.
    facilitator.settleTx = "0.0.8001@1600000000.1";
    const header = await payFor(app);
    const res = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    // The settle fails closed: no result is served on an unproven payment.
    expect(res.status).toBe(402);
    expect(res.body.checkId).toBeUndefined();
    const r = row();
    expect(r).toMatchObject({ status: "settle_failed", settle_tx: "0.0.8001@1600000000.1" });
    expect(lastEvent()).toMatchObject({ from_status: "worked", to_status: "settle_failed", reason: "settle_tx_mismatch" });
    expect(db.prepare("SELECT COUNT(*) AS n FROM ledger").get()).toEqual({ n: 0 });
    expect(errors.some((l) => JSON.parse(l).event === "settle_tx_mismatch")).toBe(true);
    // The abort is handled once, by the settle hook: no second transition is attempted.
    expect(errors.some((l) => JSON.parse(l).event === "payment_transition_refused")).toBe(false);

    // The sweep reads the payment's own transaction, and books it only once it shows the transfer.
    reader.outcomes.set(r.payment_id!, paid(r));
    make(reader);
    await vi.waitFor(() => expect(row().status).toBe("settled"));
    expect(reader.reads).toEqual([r.payment_id]);
    expect(JSON.parse(lastEvent().detail_json!)).toMatchObject({ transaction: r.payment_id, facilitatorReported: "0.0.8001@1600000000.1" });
    expect(db.prepare("SELECT tx_id FROM ledger").all()).toEqual([{ tx_id: r.payment_id }]);

    // Once settled, the payment's replay is served the result it paid for, with no new settle.
    const replay = await request(make()).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(replay.status).toBe(200);
    expect(replay.body.checkId).toBe("c1");
    expect(facilitator.settleCalls).toBe(1);
  });

  it("looks up the payment's own transaction, never one the facilitator named", async () => {
    const { id } = await settleFailedPayment();
    // Another real transaction from the same payer to payTo, reported by a faulty facilitator.
    db.prepare("UPDATE consumed_payments SET settle_tx = '0.0.8001@1600000000.1'").run();
    reader.outcomes.set("0.0.8001@1600000000.1", paid(row()));
    reader.outcomes.set(id, { kind: "failed", result: "INSUFFICIENT_TOKEN_BALANCE", consensusTimestamp: "1.0", source: "m" });
    reader.latest = 1e12;
    make(reader);
    await vi.waitFor(() => expect(row().status).toBe("released"));
    expect(reader.reads).toEqual([id]);
    expect(JSON.parse(lastEvent().detail_json!)).toMatchObject({ transaction: id, facilitatorReported: "0.0.8001@1600000000.1" });
    expect(db.prepare("SELECT COUNT(*) AS n FROM ledger").get()).toEqual({ n: 0 });
  });

  it("does not move a row that changed while its transaction was being read", async () => {
    const { id } = await settleFailedPayment();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: TxReader = {
      latestConsensusSeconds: async () => 0,
      async readTransaction() {
        await gate;
        return paid(row());
      },
    };
    make(slow);
    await new Promise((r) => setImmediate(r));
    // Same status, but the row was touched meanwhile.
    db.prepare("UPDATE consumed_payments SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 seconds')").run();
    release();
    await vi.waitFor(() => expect(errors.some((l) => JSON.parse(l).event === "payment_transition_refused")).toBe(true));
    expect(row().status).toBe("settle_failed");
    expect(db.prepare("SELECT COUNT(*) AS n FROM ledger").get()).toEqual({ n: 0 });
  });

  it("leaves a payment from another network alone", async () => {
    const { id } = await settleFailedPayment();
    db.prepare("UPDATE consumed_payments SET network = 'hedera:mainnet'").run();
    reader.latest = 1e12;
    make(reader);
    await vi.waitFor(() => expect(errors.some((l) => JSON.parse(l).event === "payment_reconcile_skipped")).toBe(true));
    expect(row().status).toBe("settle_failed");
    expect(reader.reads).not.toContain(id);
  });

  it("stops the sweep, once, when the mirror node cannot give its latest consensus time", async () => {
    await settleFailedPayment();
    const down: TxReader = {
      latestConsensusSeconds: async () => {
        throw new Error("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND mirror.fake") });
      },
      readTransaction: async () => {
        throw new Error("not reached");
      },
    };
    make(down);
    await vi.waitFor(() => expect(errors.some((l) => JSON.parse(l).event === "payment_reconcile_sweep_aborted")).toBe(true));
    const aborted = errors.map((l) => JSON.parse(l)).filter((e) => e.event === "payment_reconcile_sweep_aborted");
    expect(aborted).toEqual([expect.objectContaining({ stage: "latest_consensus", cause: "Error: getaddrinfo ENOTFOUND mirror.fake" })]);
    expect(row().status).toBe("settle_failed");
  });

  it("logs one JSON line per row it changes", async () => {
    const { id } = await settleFailedPayment();
    reader.outcomes.set(id, paid(row()));
    const lines: string[] = [];
    const origLog = console.log;
    console.log = (l: string) => lines.push(l);
    try {
      make(reader);
      await vi.waitFor(() => expect(row().status).toBe("settled"));
    } finally {
      console.log = origLog;
    }
    const changes = lines.map((l) => JSON.parse(l)).filter((e) => e.event === "payment_transition" && e.paymentId === id);
    expect(changes).toEqual([expect.objectContaining({ from: "settle_failed", to: "settled", reason: "reconciled_settled" })]);
  });
});

describe("finding revenue booked on another transaction", () => {
  it("lists only payment revenue rows whose tx_id names another transaction", () => {
    const db = openDb(":memory:");
    const insert = db.prepare(
      `INSERT INTO ledger (network, kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose, tx_id, dedupe_key)
       VALUES ('hedera:testnet', ?, 'in', '0.0.8001', '5000', '0.0.429274', 5000, 'check', ?, ?)`,
    );
    // Its own transaction, in SDK form and in mirror-node form.
    insert.run("revenue_external", "0.0.8001@1700000000.5", "payment:0.0.8001@1700000000.5");
    insert.run("revenue_external", "0.0.8001-1700000000-000000006", "payment:0.0.8001@1700000000.6");
    // Another transaction, and none at all.
    insert.run("revenue_builder", "0.0.9999@1600000000.1", "payment:0.0.8001@1700000000.7");
    insert.run("revenue_external", null, "payment:0.0.8001@1700000000.8");
    // Not a payment row.
    insert.run("revenue_external", "0.0.9999@1600000000.2", "hosting:2026-12-03");
    expect(findMisbookedRevenue(db)).toEqual({
      examined: 4,
      networks: ["hedera:testnet"],
      misbooked: [
        { ledgerId: 3, network: "hedera:testnet", paymentId: "0.0.8001@1700000000.7", txId: "0.0.9999@1600000000.1" },
        { ledgerId: 4, network: "hedera:testnet", paymentId: "0.0.8001@1700000000.8", txId: null },
      ],
    });
  });
});

describe("agent identity in responses", () => {
  const facilitator = new FakeFacilitator();
  const config: Config = { ...baseConfig, publicBaseUrl: "https://preflight.example", erc8004AgentId: 42 };
  const make = () => {
    const db = openDb(":memory:");
    return createApp({
      config,
      db,
      facilitators: facilitator,
      signer,
      tokenCheck: async (input) => fakeOutcome("c1", input),
      spendCap: createSpendCap(db, config.spendCapUsdMicroPerHour),
      addressCheck: noAddress,
      agentCheck: (i) => agentCheckFor(i),
      txCheck: noTx,
    });
  };
  const ERC8004 = "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e#42";

  it("serves the agent card for free", async () => {
    const res = await request(make()).get("/.well-known/agent-card.json");
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
    expect(res.body.registrations).toEqual([{ agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: 42 }]);
    expect(res.body.endpoints[0].url).toBe("https://preflight.example/v1/check/token");
    expect(res.headers["cache-control"]).toBe("public, max-age=60");
  });

  it("marks every other response no-store, so Cloudflare never serves stale books or a cached 402", async () => {
    const app = make();
    for (const path of ["/v1/ledger", "/v1/books", "/v1/policy", "/health", "/v1/receipts/nope"]) {
      expect((await request(app).get(path)).headers["cache-control"], path).toBe("no-store");
    }
    expect((await request(app).post("/v1/check/token").send(TOKEN)).headers["cache-control"]).toBe("no-store");
    expect((await request(app).get("/books")).headers["cache-control"]).toBe("public, max-age=60");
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
      ens: null,
    });
    const replay = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(replay.body.agent).toEqual(first.body.agent);
    expect(replay.headers["x-agent-erc8004"]).toBe(ERC8004);
  });
});

describe("adaptive policy at the paid route", () => {
  let db: Db;
  let facilitator: FakeFacilitator;
  let checkRuns: number;
  let balance: number;
  let now: number;
  let policy: Policy;

  const make = () =>
    createApp({
      config: baseConfig,
      db,
      facilitators: facilitator,
      signer,
      policy,
      tokenCheck: async (input) => {
        checkRuns++;
        return fakeOutcome(`c${checkRuns}`, input);
      },
      spendCap: createSpendCap(db, baseConfig.spendCapUsdMicroPerHour),
      addressCheck: noAddress,
      agentCheck: (i) => agentCheckFor(i),
      txCheck: noTx,
    });
  const amountAsked = async (app: Parameters<typeof request>[0], body: object) => {
    const res = await request(app).post("/v1/check/token").send(body);
    expect(res.status).toBe(402);
    return decodePaymentRequiredHeader(res.headers["payment-required"] ?? "").accepts[0]!.amount;
  };

  beforeEach(() => {
    db = openDb(":memory:");
    facilitator = new FakeFacilitator();
    checkRuns = 0;
    balance = 100_000_000;
    now = Date.parse("2026-12-05T12:00:00.000Z");
    policy = createPolicy({ db, config: baseConfig, basePrices: basePrices(baseConfig), fetchBalanceUsdMicro: async () => balance, now: () => now });
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  it("asks for the demand price once paid checks pass the threshold, and ignores unpaid requests", async () => {
    const app = make();
    await policy.evaluate();
    for (let i = 0; i < 40; i++) await request(app).post("/v1/check/token").send(TOKEN); // 402s only
    expect((await policy.evaluate()).demandPricing).toBe(false);
    for (let i = 0; i < 31; i++) {
      const header = await payFor(app);
      expect((await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN)).status).toBe(200);
    }
    await policy.evaluate();
    expect(await amountAsked(app, TOKEN)).toBe("7500"); // $0.005 + 50%
    expect(await amountAsked(app, { ...TOKEN, tier: "standard" })).toBe("30000");
  });

  it("raises Standard by 25% in Lean and leaves Quick alone", async () => {
    balance = 10_000_000; // $10 at $1 a day: 10 days, Lean
    recordLedgerRow(db, {
      network: "hedera:testnet",
      kind: "cost",
      direction: "out",
      counterparty: "DeepInfra",
      amountAtomic: "1000000",
      asset: "USD",
      usdMicro: 1_000_000,
      purpose: "inference",
      evidence: { invoiceLine: "test" },
      dedupeKey: "burn",
      at: new Date(now - 60_000).toISOString(),
    });
    expect((await policy.evaluate()).mode).toBe("lean");
    const app = make();
    expect(await amountAsked(app, TOKEN)).toBe("5000");
    expect(await amountAsked(app, { ...TOKEN, tier: "standard" })).toBe("25000");
  });

  it("takes only Quick in Survival", async () => {
    balance = 2_000_000; // $2 at $1 a day: 2 days, Survival
    recordLedgerRow(db, {
      network: "hedera:testnet",
      kind: "cost",
      direction: "out",
      counterparty: "DeepInfra",
      amountAtomic: "1000000",
      asset: "USD",
      usdMicro: 1_000_000,
      purpose: "inference",
      evidence: { invoiceLine: "test" },
      dedupeKey: "burn",
      at: new Date(now - 60_000).toISOString(),
    });
    expect((await policy.evaluate()).mode).toBe("survival");
    const app = make();
    const standard = await request(app).post("/v1/check/token").send({ ...TOKEN, tier: "standard" });
    expect(standard.status).toBe(503);
    expect(standard.body).toMatchObject({ error: "unavailable_in_mode", mode: "survival" });
    expect(await amountAsked(app, TOKEN)).toBe("5000");
  });

  it("refuses new work in Hibernate before the paywall, but still answers a paid replay", async () => {
    const app = make();
    await policy.evaluate();
    const header = await payFor(app);
    expect((await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN)).status).toBe(200);

    balance = 0;
    now += MODE_HOLD_MS;
    expect((await policy.evaluate()).mode).toBe("hibernate");

    const fresh = await request(app).post("/v1/check/token").send(TOKEN);
    expect(fresh.status).toBe(503);
    expect(fresh.body).toMatchObject({ error: "unavailable_in_mode", mode: "hibernate" });
    expect(fresh.headers["payment-required"]).toBeUndefined();

    const replay = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(TOKEN);
    expect(replay.status).toBe(200);
    expect(replay.body.checkId).toBe("c1");
    expect(checkRuns).toBe(1);
    expect(facilitator.settleCalls).toBe(1);
  });

  it("answers a retried payment at the price it was taken at, after a reprice", async () => {
    const app = make();
    await policy.evaluate(); // healthy: Standard at $0.02
    const STD = { ...TOKEN, tier: "standard" };
    const res402 = await request(app).post("/v1/check/token").send(STD);
    const required = decodePaymentRequiredHeader(res402.headers["payment-required"] ?? "");
    expect(required.accepts[0]!.amount).toBe("20000");
    const header = await payFor(app);
    // payFor asked for Quick terms; re-sign for the Standard terms just quoted.
    const decoded = JSON.parse(Buffer.from(header, "base64").toString()) as { accepted: unknown };
    decoded.accepted = required.accepts[0];
    const stdHeader = Buffer.from(JSON.stringify(decoded)).toString("base64");
    expect((await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", stdHeader).send(STD)).status).toBe(200);

    balance = 10_000_000; // $10 at $1 a day: Lean, Standard now $0.025
    recordLedgerRow(db, {
      network: "hedera:testnet",
      kind: "cost",
      direction: "out",
      counterparty: "DeepInfra",
      amountAtomic: "1000000",
      asset: "USD",
      usdMicro: 1_000_000,
      purpose: "inference",
      evidence: { invoiceLine: "test" },
      dedupeKey: "burn",
      at: new Date(now).toISOString(),
    });
    now += MODE_HOLD_MS;
    expect((await policy.evaluate()).mode).toBe("lean");

    const replay = await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", stdHeader).send(STD);
    expect(replay.status).toBe(200);
    expect(replay.body.checkId).toBe("c1");
    expect(facilitator.settleCalls).toBe(1);
  });

  it("serves the mode, runway and prices at GET /v1/policy", async () => {
    await policy.evaluate();
    const res = await request(make()).get("/v1/policy");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      instance: "main",
      mode: "healthy",
      runwayDays: "unlimited",
      balanceUsd: "100.000000",
      prices: { quick: "0.005000", standard: "0.020000" },
    });
  });
});

describe("paid address check", () => {
  const ADDRESS = { address: "0.0.9001" };
  const PATH = "/v1/check/address";
  let db: Db;
  let facilitator: FakeFacilitator;
  let runs: AddressCheckInput[];
  let addressCheck: (input: AddressCheckInput) => Promise<AddressCheckOutcome>;

  const make = () =>
    createApp({
      config: baseConfig,
      db,
      facilitators: facilitator,
      signer,
      tokenCheck: async (input) => fakeOutcome("t1", input),
      addressCheck: (i) => addressCheck(i),
      agentCheck: (i) => agentCheckFor(i),
      txCheck: noTx,
      spendCap: createSpendCap(db, baseConfig.spendCapUsdMicroPerHour),
    });

  beforeEach(() => {
    db = openDb(":memory:");
    facilitator = new FakeFacilitator();
    runs = [];
    addressCheck = async (input) => (runs.push(input), fakeAddressOutcome(`a${runs.length}`, input));
  });

  it("asks for payment for an account ID or an EVM address, and rejects anything else with 400", async () => {
    const app = make();
    expect((await request(app).post(PATH).send(ADDRESS)).status).toBe(402);
    expect((await request(app).post(PATH).send({ address: "0x" + "ab".repeat(20), tier: "standard" })).status).toBe(402);
    for (const body of [{ address: "alice.eth" }, { address: "0.0.9001", tier: "deep" }, { tokenId: "0.0.9001" }, {}]) {
      const res = await request(app).post(PATH).send(body);
      expect(res.status).toBe(400);
      expect(res.headers["payment-required"]).toBeUndefined();
    }
    expect(runs).toHaveLength(0);
  });

  it("verifies, claims, runs, settles and responds with a signed address result", async () => {
    const app = make();
    const header = await payFor(app, { path: PATH, body: ADDRESS });
    const res = await request(app).post(PATH).set("PAYMENT-SIGNATURE", header).send(ADDRESS);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ checkId: "a1", check: "address", account: { id: "0.0.9001" } });
    expect(verifySignedResult(res.body, signer.publicKey)).toBe(true);
    expect(runs).toEqual([{ address: "0.0.9001", tier: "quick" }]);
    expect(facilitator.settleCalls).toBe(1);
  });

  it("refuses a payment settled on the token route when replayed on the address route", async () => {
    const app = make();
    const both = { tokenId: "0.0.5", address: "0.0.5" };
    const header = await payFor(app, { body: both });
    expect((await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(both)).status).toBe(200);
    const res = await request(app).post(PATH).set("PAYMENT-SIGNATURE", header).send(both);
    expect(res.status).toBe(402);
    expect(runs).toHaveLength(0);
    expect(facilitator.settleCalls).toBe(1);
  });

  it("serves a replayed address payment its cached result without running again", async () => {
    const app = make();
    const header = await payFor(app, { path: PATH, body: ADDRESS });
    const first = await request(app).post(PATH).set("PAYMENT-SIGNATURE", header).send(ADDRESS);
    const again = await request(app).post(PATH).set("PAYMENT-SIGNATURE", header).send(ADDRESS);
    expect(again.status).toBe(200);
    expect(again.body.checkId).toBe(first.body.checkId);
    expect(runs).toHaveLength(1);
    expect(facilitator.settleCalls).toBe(1);
  });

  it("names the spend cap when it stopped a Standard address check, and does not settle", async () => {
    addressCheck = async () => ({ kind: "llm_down", cause: "spend_cap" });
    const app = make();
    const body = { ...ADDRESS, tier: "standard" };
    const header = await payFor(app, { path: PATH, body });
    const res = await request(app).post(PATH).set("PAYMENT-SIGNATURE", header).send(body);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ error: "llm_unavailable", cause: "spend_cap" });
    expect(facilitator.settleCalls).toBe(0);
  });

  it("answers 503 without settling when every LLM is down, offering Quick on the address route", async () => {
    addressCheck = async () => ({ kind: "llm_down" });
    const app = make();
    const body = { ...ADDRESS, tier: "standard" };
    const header = await payFor(app, { path: PATH, body });
    const res = await request(app).post(PATH).set("PAYMENT-SIGNATURE", header).send(body);
    expect(res.status).toBe(503);
    expect(res.body.offer).toEqual({ tier: "quick", price: "$0.005", retry: 'POST /v1/check/address with tier "quick"' });
    expect(facilitator.settleCalls).toBe(0);
  });
});

describe("paid agent check", () => {
  const PATH = "/v1/check/agent";
  const UAID = "uaid:aid:4ZaiV9Me2MBhuAUuPfunREMMs1J7KwoetzmSpdCyj4zY";
  let db: Db;
  let facilitator: FakeFacilitator;
  let runs: AgentCheckInput[];

  const make = () =>
    createApp({
      config: baseConfig,
      db,
      facilitators: facilitator,
      signer,
      tokenCheck: async (input) => fakeOutcome("t1", input),
      addressCheck: noAddress,
      agentCheck: (i) => agentCheckFor(i),
      txCheck: noTx,
      spendCap: createSpendCap(db, baseConfig.spendCapUsdMicroPerHour),
    });

  beforeEach(() => {
    db = openDb(":memory:");
    facilitator = new FakeFacilitator();
    runs = [];
    agentCheckFor = async (input) => (runs.push(input), fakeAgentOutcome(`g${runs.length}`, input));
  });

  it("asks for payment for an agent ID or a UAID, and rejects anything else with 400", async () => {
    const app = make();
    expect((await request(app).post(PATH).send({ agentId: 0 })).status).toBe(402);
    expect((await request(app).post(PATH).send({ uaid: UAID, tier: "standard" })).status).toBe(402);
    for (const body of [{ agentId: "7" }, { agentId: -1 }, { agentId: 1.5 }, { agentId: 7, uaid: UAID }, { uaid: "did:hedera:1" }, { agentId: 7, tier: "deep" }, {}]) {
      const res = await request(app).post(PATH).send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.headers["payment-required"]).toBeUndefined();
    }
    expect(runs).toHaveLength(0);
  });

  it("verifies, claims, runs, settles and responds with a signed agent result", async () => {
    const app = make();
    const body = { agentId: 7, tier: "standard" };
    const header = await payFor(app, { path: PATH, body });
    const res = await request(app).post(PATH).set("PAYMENT-SIGNATURE", header).send(body);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ checkId: "g1", check: "agent", subject: { kind: "erc8004", agentId: 7 } });
    // The signed body still names Preflight itself under "agent".
    expect(res.body.agent).toHaveProperty("card");
    expect(verifySignedResult(res.body, signer.publicKey)).toBe(true);
    expect(runs).toEqual([{ agentId: 7, tier: "standard" }]);
    expect(facilitator.settleCalls).toBe(1);
  });

  it("passes a UAID through and does not settle when the registry read fails", async () => {
    agentCheckFor = async (input) => {
      runs.push(input);
      throw new Error("mirror down");
    };
    const app = make();
    const body = { uaid: UAID };
    const header = await payFor(app, { path: PATH, body });
    const res = await request(app).post(PATH).set("PAYMENT-SIGNATURE", header).send(body);
    expect(res.status).toBe(500);
    expect(runs).toEqual([{ uaid: UAID, tier: "quick" }]);
    expect(facilitator.settleCalls).toBe(0);
  });
});

describe("paid transaction check", () => {
  const PATH = "/v1/check/tx";
  const txHex = Buffer.from(
    new TransferTransaction()
      .setTransactionId(TransactionId.generate(AccountId.fromString("0.0.1001")))
      .setNodeAccountIds([new AccountId(3)])
      .addHbarTransfer("0.0.1001", Hbar.fromTinybars(-5))
      .addHbarTransfer("0.0.2002", Hbar.fromTinybars(5))
      .freeze()
      .toBytes(),
  ).toString("hex");
  const BODY = { transaction: txHex };
  let db: Db;
  let facilitator: FakeFacilitator;
  let runs: TxCheckInput[];
  let txCheck: (input: TxCheckInput) => Promise<TxCheckOutcome>;

  const fakeTxOutcome = (checkId: string): TxCheckOutcome => ({
    kind: "result",
    result: {
      checkId,
      check: "tx",
      tier: "deep",
      network: "hedera:testnet",
      transaction: {
        type: "cryptoTransfer",
        transactionId: "0.0.1001@1.0",
        payer: "0.0.1001",
        validStart: null,
        validDurationSeconds: 120,
        maxFeeTinybars: null,
        memo: "",
        signatureCount: 0,
        hbarTransfers: [],
        tokenTransfers: [],
        nftTransfers: [],
        allowances: [],
        keyChanges: [],
        treasuryChange: null,
        accountDelete: null,
        contractCall: null,
        truncated: false,
        bytesSha256: "00",
      },
      verdict: "allow",
      score: 0,
      confidence: "high",
      reasons: ["Sends 5 tinybars."],
      findings: [],
      evidence: [],
      llm: "m",
      checkedAt: "2026-12-03T00:00:00.000Z",
    },
  });

  const make = () =>
    createApp({
      config: baseConfig,
      db,
      facilitators: facilitator,
      signer,
      tokenCheck: async (input) => fakeOutcome("t1", input),
      addressCheck: noAddress,
      agentCheck: (i) => agentCheckFor(i),
      txCheck: (i) => txCheck(i),
      spendCap: createSpendCap(db, baseConfig.spendCapUsdMicroPerHour),
    });

  beforeEach(() => {
    db = openDb(":memory:");
    facilitator = new FakeFacilitator();
    runs = [];
    txCheck = async (input) => (runs.push(input), fakeTxOutcome(`x${runs.length}`));
  });

  it("asks the Deep price for hex or base64 transaction bytes, and rejects anything else with 400", async () => {
    const app = make();
    const res = await request(app).post(PATH).send(BODY);
    expect(res.status).toBe(402);
    // $0.10 in USDC's 6-decimal atomic units.
    expect(decodePaymentRequiredHeader(res.headers["payment-required"] ?? "").accepts[0]?.amount).toBe("100000");
    const base64 = Buffer.from(txHex, "hex").toString("base64");
    expect((await request(app).post(PATH).send({ transaction: base64, tier: "deep" })).status).toBe(402);
    for (const body of [{ transaction: "zz" }, { transaction: "abcdef" }, { ...BODY, tier: "quick" }, { ...BODY, tier: "standard" }, { tokenId: "0.0.5" }, {}]) {
      const r = await request(app).post(PATH).send(body);
      expect(r.status).toBe(400);
      expect(r.headers["payment-required"]).toBeUndefined();
    }
    // The token and address routes do not sell Deep.
    expect((await request(app).post("/v1/check/token").send({ ...TOKEN, tier: "deep" })).status).toBe(400);
    expect(runs).toHaveLength(0);
  });

  it("verifies, runs on the exact bytes, settles and responds with a signed result", async () => {
    const app = make();
    const header = await payFor(app, { path: PATH, body: BODY });
    const res = await request(app).post(PATH).set("PAYMENT-SIGNATURE", header).send(BODY);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ checkId: "x1", check: "tx", tier: "deep" });
    expect(verifySignedResult(res.body, signer.publicKey)).toBe(true);
    expect(Buffer.from(runs[0]!.bytes).toString("hex")).toBe(txHex);
    expect(facilitator.settleCalls).toBe(1);
  });

  it("refuses a Quick payment settled on the token route when replayed on the Deep route", async () => {
    const app = make();
    const both = { ...TOKEN, ...BODY };
    const header = await payFor(app, { body: both });
    expect((await request(app).post("/v1/check/token").set("PAYMENT-SIGNATURE", header).send(both)).status).toBe(200);
    const res = await request(app).post(PATH).set("PAYMENT-SIGNATURE", header).send(both);
    expect(res.status).toBe(402);
    expect(runs).toHaveLength(0);
    expect(facilitator.settleCalls).toBe(1);
  });

  it("answers 503 without settling when every LLM is down, and offers no Quick tier it does not sell", async () => {
    txCheck = async () => ({ kind: "llm_down" });
    const app = make();
    const header = await payFor(app, { path: PATH, body: BODY });
    const res = await request(app).post(PATH).set("PAYMENT-SIGNATURE", header).send(BODY);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ error: "llm_unavailable", message: expect.stringContaining("Deep check could not run") });
    expect(res.body.offer).toBeUndefined();
    expect(facilitator.settleCalls).toBe(0);
  });
});

describe("try a check (PAN-588)", () => {
  const DEMO = "0.0.8100";
  let db: Db;
  let facilitator: FakeFacilitator;
  let server: Server | null = null;

  beforeEach(() => {
    db = openDb(":memory:");
    facilitator = new FakeFacilitator();
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (server) await new Promise((r) => server!.close(r));
    server = null;
  });

  /** A live app whose demo buyer pays it over loopback, through the real x402 middleware. */
  async function live(opts: { capUsdMicro?: number; perIpPerHour?: number; withBuyer?: boolean } = {}) {
    const config = { ...baseConfig, builderAccountIds: [DEMO] };
    let target = "";
    const tryBuyer =
      opts.withBuyer === false
        ? null
        : createTryBuyer({
            db,
            config,
            tryConfig: { accountId: DEMO, dailyCapUsdMicro: opts.capUsdMicro ?? 1_000_000, perIpPerHour: opts.perIpPerHour ?? 10 },
            http: createAgentPaymentClient("hedera:testnet", DEMO, PrivateKey.generateECDSA(), MAX_TRY_PRICE_USD_MICRO),
            targetUrl: "http://set-below",
            fetch: (url, init) => fetch(String(url).replace("http://set-below", target), init),
          });
    const app = createApp({
      config,
      db,
      facilitators: facilitator,
      signer,
      tokenCheck: async (i) => fakeOutcome("try1", i),
      addressCheck: async (i) => fakeAddressOutcome("try2", i),
      agentCheck: (i) => agentCheckFor(i),
      txCheck: noTx,
      spendCap: createSpendCap(db, baseConfig.spendCapUsdMicroPerHour),
      tryBuyer,
    });
    server = app.listen(0);
    await new Promise((r) => server!.once("listening", r));
    target = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return app;
  }

  it("says Try a check is off when no demo buyer is set", async () => {
    const app = await live({ withBuyer: false });
    expect((await request(app).get("/v1/try")).body).toEqual({ enabled: false });
    const res = await request(app).post("/v1/try").send({ kind: "token", subject: "0.0.429274" });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("try_disabled");
  });

  it("pays for a token check from the demo account and returns the signed verdict, its payment and its receipt", async () => {
    const app = await live();
    const res = await request(app).post("/v1/try").send({ kind: "token", subject: "0.0.429274", tier: "quick" });

    expect(res.status).toBe(200);
    expect(res.body.result).toMatchObject({ checkId: "try1", check: "token", verdict: "allow" });
    expect(verifySignedResult(res.body.result, signer.publicKey)).toBe(true);
    expect(res.body.payment.priceUsd).toBe("0.005000");
    expect(res.body.payment.hashscanUrl).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\/0\.0\.7002-\d+-\d{9}$/);
    expect(res.body.receiptUrl).toBe("/v1/receipts/try1");
    expect(facilitator.settleCalls).toBe(1);

    const receipt = await request(app).get("/v1/receipts/try1");
    expect(receipt.status).toBe(200);
    expect(receipt.body.status).toBe("pending");
    expect(receipt.body.hcsHashscanUrl).toBeUndefined();

    const state = (await request(app).get("/v1/try")).body;
    expect(state).toMatchObject({ enabled: true, network: "hedera:testnet", remainingTodayUsd: "0.995000", capReached: false, perIpPerHour: 10 });
  });

  it("runs an address check", async () => {
    const app = await live();
    const res = await request(app).post("/v1/try").send({ kind: "address", subject: "0.0.1234", tier: "standard" });
    expect(res.status).toBe(200);
    expect(res.body.result).toMatchObject({ checkId: "try2", check: "address", tier: "standard" });
  });

  it("rejects a bad subject before spending anything", async () => {
    const app = await live();
    const res = await request(app).post("/v1/try").send({ kind: "token", subject: "nope" });
    expect(res.status).toBe(400);
    expect(facilitator.verifyCalls).toBe(0);
  });

  it("limits each IP per hour", async () => {
    const app = await live({ perIpPerHour: 1 });
    expect((await request(app).post("/v1/try").send({ kind: "token", subject: "0.0.429274" })).status).toBe(200);
    const res = await request(app).post("/v1/try").send({ kind: "token", subject: "0.0.429274" });
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ error: "rate_limited", scope: "try" });
    expect(facilitator.settleCalls).toBe(1);
  });

  it("says the daily cap is reached instead of failing", async () => {
    const app = await live({ capUsdMicro: 4000 });
    expect((await request(app).get("/v1/try")).body).toMatchObject({ capReached: true, remainingTodayUsd: "0.004000" });
    const res = await request(app).post("/v1/try").send({ kind: "token", subject: "0.0.429274" });
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ error: "try_cap_reached", message: expect.stringMatching(/used up/) });
    expect(facilitator.verifyCalls).toBe(0);
  });
});
