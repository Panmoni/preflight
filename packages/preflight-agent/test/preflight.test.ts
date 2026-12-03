import { AccountId, Client, PrivateKey, Transaction, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentRequirements } from "@x402/core/types";
import { HEDERA_TESTNET_USDC } from "@x402/hedera";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createPreflight } from "../src/fetch.js";
import { operatorSigner, PreflightError, preflightPlugin } from "../src/index.js";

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
  it("is an Agent Kit plugin with check_token, check_address, check_agent and check_tx", () => {
    const plugin = preflightPlugin({ baseUrl: BASE });
    expect(plugin).toMatchObject({ name: "preflight-agent", version: expect.any(String), description: expect.any(String) });
    expect(plugin.tools({}).map((t) => t.method)).toEqual(["check_token", "check_address", "check_agent", "check_tx"]);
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

  it("check_agent posts an agent ID or a UAID with its tier", async () => {
    const { fetchFn, requests } = fakePreflight([terms()]);
    const tool = tools({ fetch: fetchFn }).check_agent!;
    const out = await tool.execute(kitClient, {}, { agentId: 7, tier: "standard" });
    expect(requests[1]!.url).toBe(`${BASE}/v1/check/agent`);
    expect(await requests[1]!.json()).toEqual({ agentId: 7, tier: "standard" });
    expect(out.raw.status).toBe("SUCCESS");
    expect(out.humanMessage).toContain("on ERC-8004 agent 7:");
    await tool.execute(kitClient, {}, { uaid: "uaid:aid:abc" });
    expect(await requests[3]!.json()).toEqual({ uaid: "uaid:aid:abc", tier: "quick" });
  });

  it("check_agent takes exactly one of agentId and uaid", () => {
    const params = tools({}).check_agent!.parameters;
    expect(params.safeParse({ agentId: 7 }).success).toBe(true);
    expect(params.safeParse({ uaid: "uaid:aid:abc" }).success).toBe(true);
    expect(params.safeParse({ agentId: 7, uaid: "uaid:aid:abc" }).success).toBe(false);
    expect(params.safeParse({}).success).toBe(false);
    expect(params.safeParse({ agentId: -1 }).success).toBe(false);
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
    expect(preflightPlugin().tools({})).toHaveLength(4);
  });

  it("refuses a plain-http URL that is not localhost", () => {
    expect(() => preflightPlugin({ baseUrl: "http://preflight.test" }).tools({})).toThrow(/https/);
  });
});

describe("check_tx", () => {
  // A frozen, unsigned transfer, as the kit's RETURN_BYTES mode hands it back.
  const frozen = new TransferTransaction()
    .addHbarTransfer(PAYER, -100)
    .addHbarTransfer(PAY_TO, 100)
    .setNodeAccountIds([new AccountId(3)])
    .setTransactionId(TransactionId.generate(PAYER))
    .freeze()
    .toBytes();
  const sha = createHash("sha256").update(frozen).digest("hex");
  const hex = Buffer.from(frozen).toString("hex");
  const deepTerms = terms({ amount: "100000" });

  /** The Deep answer, naming the hash Preflight computed over the bytes it received. */
  const deepResponse =
    (hash: (body: { transaction: string }) => string = (b) => createHash("sha256").update(Buffer.from(b.transaction, "hex")).digest("hex")) =>
    async (req: Request) => {
      const ok = okResponse(req);
      const body = (await req.json()) as { transaction: string };
      const result = { ...RESULT, check: "tx", tier: "deep", transaction: { type: "cryptoTransfer", payer: PAYER, bytesSha256: hash(body) } };
      return new Response(JSON.stringify(result), { status: 200, headers: ok.headers });
    };
  const fake = (reply: (req: Request) => Response | Promise<Response> = deepResponse()) => fakePreflight([deepTerms], reply as (req: Request) => Response);

  it("pays the Deep price and posts the bytes, and says they match", async () => {
    const { fetchFn, requests } = fake();
    const out = await tools({ fetch: fetchFn }).check_tx!.execute(kitClient, {}, { transaction: Buffer.from(frozen).toString("base64") });
    expect(requests[1]!.url).toBe(`${BASE}/v1/check/tx`);
    expect(await requests[1]!.json()).toEqual({ transaction: hex, tier: "deep" });
    expect(signedTransfer(requests[1]!).tokenTransfers.get(HEDERA_TESTNET_USDC)!.get(PAYER)!.toString()).toBe("-100000");
    expect(out.raw).toMatchObject({ status: "SUCCESS", check: "tx", bytesMatch: true, transaction: { bytesSha256: sha } });
    expect(out.humanMessage).toContain(sha);
    expect(out.humanMessage).toContain("covers exactly these bytes");
    expect(out.humanMessage).toContain("If you sign, sign only these bytes");
  });

  it("tells the agent not to sign a blocked transaction", async () => {
    const { fetchFn } = fake(async (req: Request) => {
      const ok = okResponse(req);
      const result = { ...RESULT, verdict: "block", check: "tx", tier: "deep", transaction: { bytesSha256: sha } };
      return new Response(JSON.stringify(result), { status: 200, headers: ok.headers });
    });
    const out = await tools({ fetch: fetchFn }).check_tx!.execute(kitClient, {}, { transaction: hex });
    expect(out.raw).toMatchObject({ status: "SUCCESS", verdict: "block" });
    expect(out.humanMessage).toContain("do not sign it");
    expect(out.humanMessage).not.toContain("If you sign");
  });

  it.each([
    ["another kind of check", { check: "token", tier: "quick" }],
    ["a cheaper tier", { check: "tx", tier: "quick" }],
    ["an unknown verdict", { check: "tx", tier: "deep", verdict: "ALLOW" }],
  ])("refuses %s, even with the right hash", async (_name, fields) => {
    const { fetchFn } = fake(async (req: Request) => {
      const ok = okResponse(req);
      return new Response(JSON.stringify({ ...RESULT, ...fields, transaction: { bytesSha256: sha } }), { status: 200, headers: ok.headers });
    });
    const out = await tools({ fetch: fetchFn }).check_tx!.execute(kitClient, {}, { transaction: hex });
    expect(out.raw).toMatchObject({ status: "ERROR", error: "malformed_result", bytesMatch: false });
    expect(out.humanMessage).toContain("do not sign it on this check");
  });

  it("tells the agent not to sign after any failure", async () => {
    const { fetchFn } = fake(() => new Response(JSON.stringify({ error: "internal_error" }), { status: 500 }));
    const out = await tools({ fetch: fetchFn }).check_tx!.execute(kitClient, {}, { transaction: hex });
    expect(out.raw).toMatchObject({ status: "ERROR", error: "internal_error", bytesMatch: false });
    expect(out.humanMessage).toContain("No verdict covers this transaction");
  });

  it("takes hex with or without 0x", async () => {
    const { fetchFn, requests } = fake();
    await tools({ fetch: fetchFn }).check_tx!.execute(kitClient, {}, { transaction: `0x${hex}` });
    expect(await requests[1]!.json()).toEqual({ transaction: hex, tier: "deep" });
  });

  it("tells the agent not to sign when the verdict covers other bytes", async () => {
    const { fetchFn } = fake(deepResponse(() => "00".repeat(32)));
    const out = await tools({ fetch: fetchFn }).check_tx!.execute(kitClient, {}, { transaction: hex });
    expect(out.raw).toMatchObject({ status: "ERROR", error: "hash_mismatch", paymentTx: expect.stringMatching(/^0\.0\.9185802@/) });
    expect(out.raw.body).toEqual({ checkId: "c1", check: "tx", tier: "deep", bytesSha256: "00".repeat(32) });
    expect(out.humanMessage).toContain("Do not sign");
  });

  it("treats a verdict with no hash as a mismatch", async () => {
    const noHash = async (req: Request) => {
      const ok = okResponse(req);
      return new Response(JSON.stringify({ ...RESULT, check: "tx", tier: "deep" }), { status: 200, headers: ok.headers });
    };
    const { fetchFn } = fake(noHash);
    const out = await tools({ fetch: fetchFn }).check_tx!.execute(kitClient, {}, { transaction: hex });
    expect(out.raw).toMatchObject({ status: "ERROR", error: "hash_mismatch" });
  });

  it("says the payment settled when the receipt names it, on a mismatch", async () => {
    const { fetchFn } = fake(deepResponse(() => "00".repeat(32)));
    const out = await tools({ fetch: fetchFn }).check_tx!.execute(kitClient, {}, { transaction: hex });
    expect(out.raw).toMatchObject({ payment: { settled: true } });
    expect(out.humanMessage).toMatch(/receipt says payment \S+ settled\./);
    expect(out.humanMessage).not.toContain("can still settle");
  });

  it("accepts the hash in upper case", async () => {
    const { fetchFn } = fake(deepResponse(() => sha.toUpperCase()));
    const out = await tools({ fetch: fetchFn }).check_tx!.execute(kitClient, {}, { transaction: hex });
    expect(out.raw).toMatchObject({ status: "SUCCESS", bytesMatch: true });
  });

  it("reads a string that is both hex and base64 as hex, as Preflight does", async () => {
    const { fetchFn, requests } = fake();
    await createPreflight({ accountId: PAYER, privateKey: key, baseUrl: BASE, fetch: fetchFn }).checkTx({ transaction: ` 0X${hex.toUpperCase()} ` });
    expect(await requests[1]!.json()).toEqual({ transaction: hex, tier: "deep" });
  });

  it("refuses bytes that are neither hex nor base64, before any request", () => {
    const params = tools({}).check_tx!.parameters;
    expect(params.safeParse({ transaction: hex }).success).toBe(true);
    expect(params.safeParse({ transaction: "not bytes!" }).success).toBe(false);
    expect(params.safeParse({ transaction: "" }).success).toBe(false);
  });

  it.each([
    ["odd-length text", "abc"],
    ["empty bytes", new Uint8Array()],
    ["oversize bytes", new Uint8Array(6145)],
    ["oversize hex", "00".repeat(6145)],
  ])("sends nothing for %s", async (_name, transaction) => {
    const { fetchFn, requests } = fake();
    const preflight = createPreflight({ accountId: PAYER, privateKey: key, baseUrl: BASE, fetch: fetchFn });
    await expect(preflight.checkTx({ transaction })).rejects.toMatchObject({ code: "invalid_transaction", paymentTx: undefined });
    expect(requests).toHaveLength(0);
  });

  it("refuses a Deep price above maxDeepPaymentUsd and sends no payment", async () => {
    const { fetchFn, requests } = fakePreflight([terms({ amount: "250000" })]);
    const out = await tools({ fetch: fetchFn }).check_tx!.execute(kitClient, {}, { transaction: hex });
    expect(out.raw).toMatchObject({ error: "price_above_cap", paymentTx: null });
    expect(out.humanMessage).toContain("maxDeepPaymentUsd ($0.2)");
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["check_tx", "200000", true],
    ["check_tx", "200001", false],
    ["check_token", "50000", true],
    ["check_token", "50001", false],
  ])("%s at %s atomic USDC pays: %s", async (tool, amount, pays) => {
    const { fetchFn, requests } = fakePreflight([terms({ amount })], deepResponse() as unknown as (req: Request) => Response);
    const params = tool === "check_tx" ? { transaction: hex } : { tokenId: "0.0.456858" };
    await tools({ fetch: fetchFn })[tool]!.execute(kitClient, {}, params);
    expect(requests).toHaveLength(pays ? 2 : 1);
  });

  it("keeps the lower cap for the other checks", async () => {
    const { fetchFn, requests } = fakePreflight([deepTerms]);
    const out = await tools({ fetch: fetchFn }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858" });
    expect(out.raw).toMatchObject({ error: "price_above_cap" });
    expect(requests).toHaveLength(1);
  });

  it("works without the kit", async () => {
    const { fetchFn } = fake();
    const result = await createPreflight({ accountId: PAYER, privateKey: key, baseUrl: BASE, fetch: fetchFn }).checkTx({ transaction: frozen });
    expect(result.transaction).toMatchObject({ bytesSha256: sha });
  });

  it.each([Number.POSITIVE_INFINITY, 0, Number.NaN])("refuses a Deep cap of %s", (maxDeepPaymentUsd) => {
    expect(() => createPreflight({ accountId: PAYER, privateKey: key, baseUrl: BASE, maxDeepPaymentUsd })).toThrow(/maxDeepPaymentUsd/);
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

describe("money safety", () => {
  it.each(["5005", "0.0.05005", "0.0.5005-abcde"])("refuses fee payer %s, another spelling of the payer", async (feePayer) => {
    const { fetchFn, requests } = fakePreflight([terms({ extra: { feePayer } })]);
    const out = await tools({ fetch: fetchFn }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858" });
    expect(out.raw).toMatchObject({ status: "ERROR", paymentTx: null });
    expect(requests).toHaveLength(1);
  });

  it("names the sent payment when Preflight answers an error after it", async () => {
    let tx = "";
    const down = (req: Request) => {
      tx = signedTransfer(req).transactionId!.toString();
      return new Response(JSON.stringify({ error: "internal_error" }), { status: 500 });
    };
    const { fetchFn } = fakePreflight([terms()], down);
    const out = await tools({ fetch: fetchFn }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858" });
    expect(out.raw).toMatchObject({ status: "ERROR", error: "internal_error", paymentTx: tx });
    expect(out.humanMessage).toContain(`Payment ${tx} was sent`);
  });

  it("names the sent payment when the answer is not a check result", async () => {
    const { fetchFn } = fakePreflight([terms()], () => new Response(JSON.stringify(["nope"]), { status: 200 }));
    const preflight = createPreflight({ accountId: PAYER, privateKey: key, baseUrl: BASE, fetch: fetchFn });
    const err = await preflight.checkToken({ tokenId: "0.0.456858" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PreflightError);
    expect(err).toMatchObject({ code: "malformed_result", paymentTx: expect.stringMatching(/^0\.0\.9185802@/) });
  });

  it("marks a payment settled only when the receipt names the signed transaction", async () => {
    const withReceipt = (settle: object | null) => (req: Request) => {
      void signedTransfer(req);
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (settle) headers["PAYMENT-RESPONSE"] = encodePaymentResponseHeader(settle as Parameters<typeof encodePaymentResponseHeader>[0]);
      return new Response(JSON.stringify(RESULT), { status: 200, headers });
    };
    const run = async (reply: (req: Request) => Response) => {
      const { fetchFn } = fakePreflight([terms()], reply);
      return createPreflight({ accountId: PAYER, privateKey: key, baseUrl: BASE, fetch: fetchFn }).checkToken({ tokenId: "0.0.456858" });
    };
    expect((await run(okResponse)).payment?.settled).toBe(true);
    expect((await run(withReceipt({ success: false, errorReason: "x", transaction: "", network: "hedera:testnet" }))).payment?.settled).toBe(false);
    expect((await run(withReceipt({ success: true, transaction: "0.0.1@1.1", network: "hedera:testnet" }))).payment?.settled).toBe(null);
    expect((await run(withReceipt(null))).payment?.settled).toBe(null);
  });

  it("asks fetch never to follow a redirect with the payment", async () => {
    const { fetchFn, requests } = fakePreflight([terms()]);
    await tools({ fetch: fetchFn }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858" });
    expect(requests.map((r) => r.redirect)).toEqual(["error", "error"]);
  });

  it.each([Number.POSITIVE_INFINITY, 0, -1, 1e-9, Number.NaN])("refuses a cap of %s", (maxPaymentUsd) => {
    expect(() => createPreflight({ accountId: PAYER, privateKey: key, baseUrl: BASE, maxPaymentUsd })).toThrow(/maxPaymentUsd/);
  });

  it("reports the package's own version", async () => {
    const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(preflightPlugin({ baseUrl: BASE }).version).toBe(pkg.version);
  });
});

describe("money safety, second round", () => {
  it("refuses a payer named by EVM address before any request", () => {
    expect(() => createPreflight({ accountId: "0x0000000000000000000000000000000000001389", privateKey: key, baseUrl: BASE })).toThrow(/plain account ID/);
  });

  it("refuses a fee payer with an over-long part, which the SDK would read as an alias", async () => {
    const { fetchFn, requests } = fakePreflight([terms({ extra: { feePayer: `0.0.${"1".repeat(40)}` } })]);
    const out = await tools({ fetch: fetchFn }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858" });
    expect(out.raw.status).toBe("ERROR");
    expect(requests).toHaveLength(1);
  });

  it("refuses to send a signed transfer that differs from the terms", async () => {
    const operator = operatorSigner(kitClient);
    const skewed = { accountId: PAYER, createPartiallySignedTransferTransaction: (r: PaymentRequirements) => operator.createPartiallySignedTransferTransaction({ ...r, amount: "4000" }) };
    const { fetchFn, requests } = fakePreflight([terms()]);
    const out = await tools({ fetch: fetchFn, signer: skewed }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858" });
    expect(out.humanMessage).toContain("not the plain USDC transfer");
    expect(requests).toHaveLength(1);
  });

  it("does not pay with the operator in return-bytes mode", async () => {
    const { fetchFn, requests } = fakePreflight([terms()]);
    const out = await tools({ fetch: fetchFn }).check_token!.execute(kitClient, { mode: "returnBytes" as never }, { tokenId: "0.0.456858" });
    expect(out.humanMessage).toMatch(/returnBytes mode/);
    expect(requests).toHaveLength(0);
  });

  it("names a price above the cap and says nothing was paid", async () => {
    const { fetchFn, requests } = fakePreflight([terms({ amount: "60000" })]);
    const out = await tools({ fetch: fetchFn }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858" });
    expect(out.raw).toMatchObject({ error: "price_above_cap", paymentTx: null });
    expect(out.humanMessage).toContain("No payment was sent.");
    expect(requests).toHaveLength(1);
  });

  it("says when Preflight's receipt shows the payment did not settle", async () => {
    const refused = () =>
      new Response(JSON.stringify({ error: "insufficient_funds" }), {
        status: 402,
        headers: { "PAYMENT-RESPONSE": encodePaymentResponseHeader({ success: false, errorReason: "insufficient_funds", transaction: "", network: "hedera:testnet" }) },
      });
    const { fetchFn } = fakePreflight([terms()], refused);
    const out = await tools({ fetch: fetchFn }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858" });
    expect(out.raw).toMatchObject({ error: "insufficient_funds", payment: { settled: false } });
    expect(out.humanMessage).toContain("did not settle");
  });

  it("gives the time until which a sent payment can still settle", async () => {
    const { fetchFn } = fakePreflight([terms()], () => new Response("<html>bad gateway</html>", { status: 502 }));
    const out = await tools({ fetch: fetchFn }).check_token!.execute(kitClient, {}, { tokenId: "0.0.456858" });
    const payment = out.raw.payment as { expiresAt: string };
    expect(Date.parse(payment.expiresAt)).toBeGreaterThan(Date.now() + 60_000);
    expect(out.raw).toMatchObject({ error: "http_502", body: "<html>bad gateway</html>" });
  });
});
