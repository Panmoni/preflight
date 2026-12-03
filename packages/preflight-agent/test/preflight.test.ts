import { Client, PrivateKey, Transaction, TransferTransaction } from "@hiero-ledger/sdk";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentRequirements } from "@x402/core/types";
import { HEDERA_TESTNET_USDC } from "@x402/hedera";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createPreflight } from "../src/fetch.js";
import { operatorSigner, preflightPlugin } from "../src/index.js";

const PAYER = "0.0.5005";
const PAY_TO = "0.0.9841120";
const FEE_PAYER = "0.0.9185802";
const BASE = "https://preflight.test";
const key = PrivateKey.generateECDSA();
const kitClient = Client.forTestnet().setOperator(PAYER, key);
afterAll(() => kitClient.close());
afterEach(() => {
  delete process.env.PREFLIGHT_URL;
});

const terms = (over: Partial<PaymentRequirements> = {}): PaymentRequirements => ({
  scheme: "exact",
  network: "hedera:testnet",
  amount: "5000",
  asset: HEDERA_TESTNET_USDC,
  payTo: PAY_TO,
  maxTimeoutSeconds: 120,
  extra: { feePayer: FEE_PAYER },
  ...over,
});

const RESULT = {
  checkId: "c1",
  check: "token",
  tier: "quick",
  network: "hedera:testnet",
  verdict: "warn",
  score: 40,
  confidence: "medium",
  reasons: ["The token has an active wipe key."],
  findings: [{ code: "wipe_key", severity: "medium" }],
  evidence: ["https://hashscan.io/testnet/token/0.0.456858"],
  checkedAt: "2026-12-03T00:00:00.000Z",
  signature: { alg: "ed25519", publicKey: "ab", value: "cd" },
};

/** The transfer inside a request's PAYMENT-SIGNATURE header. */
function signedTransfer(req: Request): TransferTransaction {
  const payload = decodePaymentSignatureHeader(req.headers.get("PAYMENT-SIGNATURE")!);
  const b64 = (payload.payload as { transaction: string }).transaction;
  return Transaction.fromBytes(Buffer.from(b64, "base64")) as TransferTransaction;
}

/** A fake Preflight: 402 with the given terms, then the result once paid (or the given error). */
function fakePreflight(accepts: PaymentRequirements[], paid: (req: Request) => Response = okResponse) {
  const requests: Request[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    requests.push(req.clone());
    if (!req.headers.get("PAYMENT-SIGNATURE")) {
      const required = { x402Version: 2, error: "Payment required", resource: { url: req.url, description: "check", mimeType: "application/json" }, accepts };
      return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(required) } });
    }
    return paid(req);
  }) as typeof fetch;
  return { fetchFn, requests };
}

function okResponse(req: Request): Response {
  const tx = signedTransfer(req).transactionId!.toString();
  const settle = { success: true, transaction: tx, network: "hedera:testnet" as const, payer: PAYER };
  return new Response(JSON.stringify(RESULT), {
    status: 200,
    headers: { "content-type": "application/json", "PAYMENT-RESPONSE": encodePaymentResponseHeader(settle) },
  });
}

const tools = (opts: Parameters<typeof preflightPlugin>[0]) => {
  const list = preflightPlugin({ baseUrl: BASE, ...opts }).tools({});
  return Object.fromEntries(list.map((t) => [t.method, t]));
};

describe("operatorSigner", () => {
  it("signs a USDC transfer from the kit client's operator, with the fee payer in the transaction ID", async () => {
    const b64 = await operatorSigner(kitClient).createPartiallySignedTransferTransaction(terms());
    const tx = Transaction.fromBytes(Buffer.from(b64, "base64")) as TransferTransaction;
    expect(tx.transactionId!.accountId!.toString()).toBe(FEE_PAYER);
    const moves = tx.tokenTransfers.get(HEDERA_TESTNET_USDC)!;
    expect(moves.get(PAYER)!.toString()).toBe("-5000");
    expect(moves.get(PAY_TO)!.toString()).toBe("5000");
    expect(key.publicKey.verifyTransaction(tx)).toBe(true);
  });

  it("refuses terms on another network than the client's", async () => {
    await expect(operatorSigner(kitClient).createPartiallySignedTransferTransaction(terms({ network: "hedera:mainnet" }))).rejects.toThrow(/mainnet/);
  });

  it("refuses a client with no operator", () => {
    const bare = Client.forTestnet();
    try {
      expect(() => operatorSigner(bare)).toThrow(/no operator/);
    } finally {
      bare.close();
    }
  });
});

describe("preflightPlugin", () => {
  it("is an Agent Kit plugin with check_token and check_address", () => {
    const plugin = preflightPlugin({ baseUrl: BASE });
    expect(plugin).toMatchObject({ name: "preflight-agent", version: expect.any(String), description: expect.any(String) });
    expect(plugin.tools({}).map((t) => t.method)).toEqual(["check_token", "check_address"]);
  });

  it("check_token pays from the operator's account and returns the verdict", async () => {
    const { fetchFn, requests } = fakePreflight([terms()]);
    const out = await tools({ fetch: fetchFn }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858" });
    expect(requests).toHaveLength(2);
    expect(requests[1]!.url).toBe(`${BASE}/v1/check/token`);
    expect(await requests[1]!.json()).toEqual({ tokenId: "0.0.456858", tier: "quick" });
    const tx = signedTransfer(requests[1]!);
    expect(tx.tokenTransfers.get(HEDERA_TESTNET_USDC)!.get(PAYER)!.toString()).toBe("-5000");
    expect(out.raw).toMatchObject({ status: "SUCCESS", verdict: "warn", payment: { transaction: tx.transactionId!.toString() } });
    expect(out.humanMessage).toContain("warn (risk 40/100, medium confidence)");
    expect(out.humanMessage).toContain(tx.transactionId!.toString());
  });

  it("check_address posts the address and tier", async () => {
    const { fetchFn, requests } = fakePreflight([terms()]);
    const out = await tools({ fetch: fetchFn }).check_address!.execute(kitClient, {}, { address: "0.0.1234", tier: "standard" });
    expect(requests[1]!.url).toBe(`${BASE}/v1/check/address`);
    expect(await requests[1]!.json()).toEqual({ address: "0.0.1234", tier: "standard" });
    expect(out.raw.status).toBe("SUCCESS");
  });

  it("refuses a price above the cap and sends no payment", async () => {
    const { fetchFn, requests } = fakePreflight([terms({ amount: "60000" })]);
    const out = await tools({ fetch: fetchFn }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858" });
    expect(out.raw.status).toBe("ERROR");
    expect(requests).toHaveLength(1);
  });

  it("refuses terms that make the payer pay the network fee", async () => {
    const { fetchFn, requests } = fakePreflight([terms({ extra: { feePayer: PAYER } })]);
    const out = await tools({ fetch: fetchFn }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858" });
    expect(out.raw.status).toBe("ERROR");
    expect(out.humanMessage).toContain("pay the network fee");
    expect(requests).toHaveLength(1);
  });

  it("refuses a payment in any asset but USDC", async () => {
    const { fetchFn, requests } = fakePreflight([terms({ asset: "0.0.999999" })]);
    const out = await tools({ fetch: fetchFn }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858" });
    expect(out.raw.status).toBe("ERROR");
    expect(requests).toHaveLength(1);
  });

  it("reports Preflight's own error answer, which was not settled", async () => {
    const down = () => new Response(JSON.stringify({ error: "llm_unavailable", message: "Every LLM provider is down" }), { status: 503 });
    const { fetchFn } = fakePreflight([terms()], down);
    const out = await tools({ fetch: fetchFn }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858", tier: "standard" });
    expect(out.raw).toMatchObject({ status: "ERROR", error: "llm_unavailable", httpStatus: 503 });
    expect(out.humanMessage).toContain("Every LLM provider is down");
  });

  it("fails at registration without a URL, and reads PREFLIGHT_URL when set", () => {
    expect(() => preflightPlugin().tools({})).toThrow(/PREFLIGHT_URL/);
    process.env.PREFLIGHT_URL = BASE;
    expect(preflightPlugin().tools({})).toHaveLength(2);
  });

  it("refuses a plain-http URL that is not localhost", () => {
    expect(() => preflightPlugin({ baseUrl: "http://preflight.test" }).tools({})).toThrow(/https/);
  });
});

describe("createPreflight (no Agent Kit)", () => {
  it("pays from the given account with a raw ECDSA key", async () => {
    const { fetchFn, requests } = fakePreflight([terms()]);
    const preflight = createPreflight({ accountId: PAYER, privateKey: key.toStringRaw(), baseUrl: BASE, fetch: fetchFn });
    const result = await preflight.checkToken({ tokenId: "0.0.456858" });
    expect(result.verdict).toBe("warn");
    const tx = signedTransfer(requests[1]!);
    expect(tx.tokenTransfers.get(HEDERA_TESTNET_USDC)!.get(PAYER)!.toString()).toBe("-5000");
    expect(key.publicKey.verifyTransaction(tx)).toBe(true);
  });

  it("refuses a key it cannot read without echoing it", () => {
    expect(() => createPreflight({ accountId: PAYER, privateKey: "not-a-key-secret", baseUrl: BASE })).toThrow(/neither raw ECDSA/);
    try {
      createPreflight({ accountId: PAYER, privateKey: "not-a-key-secret", baseUrl: BASE });
    } catch (err) {
      expect(String(err)).not.toContain("not-a-key-secret");
    }
  });
});
