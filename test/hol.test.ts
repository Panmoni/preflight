// HOL Registry Broker client: the registration body, the ledger login, quotes and registration.

import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildAgentCard } from "../src/identity.js";
import { holFindListing, holListingUrl, holLogin, holQuote, holRegister, holRegistration, HOL_REGISTRY } from "../src/hol.js";

const BASE = "https://preflight.example";
const CARD_URL = BASE + "/.well-known/agent-card.json";
const card = buildAgentCard(loadConfig({ PREFLIGHT_ACCOUNT_ID: "0.0.7001", PUBLIC_BASE_URL: BASE }));

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A fake broker: each path answers with the next queued [status, body]. */
function broker(routes: Record<string, [number, unknown][]>) {
  const calls: Call[] = [];
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const path = url.replace("https://hol.test", "").split("?")[0] ?? "";
    calls.push({
      url,
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const queue = routes[path];
    const next = queue?.shift();
    if (!next) throw new Error(`unexpected call ${path}`);
    return new Response(JSON.stringify(next[1]), { status: next[0] });
  }) as typeof fetch;
  return { calls, opts: { fetch: fetchFn, api: "https://hol.test" } };
}

const challenge = (account = "0.0.5005", network = "testnet") => ({
  challengeId: "c-1",
  message: `Registry Broker Ledger Authorization\nAccount: ${account}\nNetwork: hedera:${network}\nSecret: abc\nExpires: 2026-12-03T19:17:48.032Z`,
  expiresAt: "2026-12-03T19:17:48.032Z",
});
const account = {
  accountId: "0.0.5005",
  network: "testnet" as const,
  publicKey: "302d300706052b8104000a032200",
  sign: (m: Uint8Array) => Uint8Array.from(m.slice(0, 3)),
};
const session = { apiKey: "k-1", accountId: "0.0.5005" };

describe("holRegistration", () => {
  it("builds the broker body from the agent card", () => {
    const body = holRegistration(card, CARD_URL);
    expect(body).toEqual({
      profile: {
        version: "1.0",
        type: 1,
        display_name: "Preflight",
        bio: expect.stringContaining("x402-paid risk checks"),
        aiAgent: { type: 1, capabilities: [10, 13, 15, 17] },
        properties: { agentCard: CARD_URL },
      },
      endpoint: BASE + "/v1/check/token",
      protocol: "x402",
      communicationProtocol: "x402",
      registry: HOL_REGISTRY,
      metadata: { publicUrl: BASE + "/", category: "risk-checks" },
    });
  });

  it("refuses a card that is not https or lacks the check endpoint", () => {
    const local = buildAgentCard(loadConfig({ PREFLIGHT_ACCOUNT_ID: "0.0.7001" }));
    expect(() => holRegistration(local, CARD_URL)).toThrow(/https/);
    expect(() => holRegistration({ ...card, endpoints: [] }, CARD_URL)).toThrow(/check\/token/);
    expect(() => holRegistration(card, "http://preflight.example/x")).toThrow(/https/);
    expect(() => holRegistration(null, CARD_URL)).toThrow(/JSON object/);
  });
});

describe("holLogin", () => {
  it("signs the challenge locally and returns the broker's API key", async () => {
    const { calls, opts } = broker({
      "/auth/ledger/challenge": [[200, challenge()]],
      "/auth/ledger/verify": [[200, { key: "k-1", accountId: "0.0.5005" }]],
    });
    expect(await holLogin(account, opts)).toEqual({ apiKey: "k-1", accountId: "0.0.5005" });
    expect(calls[0]!.body).toEqual({ accountId: "0.0.5005", network: "testnet" });
    expect(calls[1]!.body).toEqual({
      challengeId: "c-1",
      accountId: "0.0.5005",
      network: "testnet",
      signature: Buffer.from("Reg").toString("base64"),
      signatureKind: "raw",
      publicKey: account.publicKey,
    });
    // The private key never travels: only the signature and the public key do.
    expect(JSON.stringify(calls)).not.toMatch(/privateKey|payerKey/);
  });

  it("refuses to sign a challenge for another account or network", async () => {
    let signed = false;
    const signer = { ...account, sign: (m: Uint8Array) => ((signed = true), m) };
    for (const c of [challenge("0.0.9"), challenge("0.0.5005", "mainnet"), { challengeId: "c", message: "transfer 100 HBAR" }]) {
      const { opts } = broker({ "/auth/ledger/challenge": [[200, c]] });
      await expect(holLogin(signer, opts)).rejects.toThrow(/refusing to sign/);
    }
    expect(signed).toBe(false);
  });

  it("reports a broker error with its status", async () => {
    const { opts } = broker({ "/auth/ledger/challenge": [[400, { error: "bad account" }]] });
    await expect(holLogin(account, opts)).rejects.toThrow(/returned 400: .*bad account/);
  });
});

describe("holQuote", () => {
  it("sends the API key and works out the HBAR for a shortfall", async () => {
    const { calls, opts } = broker({
      "/register/quote": [[200, { requiredCredits: 10, availableCredits: 4, shortfallCredits: 6, creditsPerHbar: 3 }]],
    });
    expect(await holQuote(session, holRegistration(card, CARD_URL), opts)).toEqual({
      requiredCredits: 10,
      availableCredits: 4,
      shortfallCredits: 6,
      shortfallHbar: 2,
    });
    expect(calls[0]!.headers).toMatchObject({ "x-api-key": "k-1", "x-account-id": "0.0.5005" });
  });

  it("derives the shortfall when the broker omits it", async () => {
    const { opts } = broker({ "/register/quote": [[200, { requiredCredits: 10, availableCredits: 12 }]] });
    expect(await holQuote(session, holRegistration(card, CARD_URL), opts)).toMatchObject({ shortfallCredits: 0, shortfallHbar: null });
  });
});

describe("holFindListing", () => {
  it("returns only listings at this endpoint", async () => {
    const endpoint = BASE + "/v1/check/token";
    const { calls, opts } = broker({
      "/search": [[200, { hits: [{ uaid: "u-1", endpoints: { primary: endpoint } }, { uaid: "u-2", endpoints: { primary: "https://other" } }] }]],
    });
    expect(await holFindListing(endpoint, "Preflight", opts)).toEqual(["u-1"]);
    expect(calls[0]!.url).toContain("registry=hashgraph-online");
  });
});

describe("holRegister", () => {
  const body = holRegistration(card, CARD_URL);

  it("returns the UAID of an immediate registration", async () => {
    const { opts } = broker({ "/register": [[200, { success: true, status: "created", uaid: "uaid:aid:x" }]] });
    expect(await holRegister(session, body, opts)).toEqual({ uaid: "uaid:aid:x", status: "created" });
  });

  it("polls a pending registration through a 404 until it completes", async () => {
    const { opts } = broker({
      "/register": [[200, { success: true, status: "pending", attemptId: "a-1", uaid: null }]],
      "/register/progress/a-1": [
        [404, { error: "not found" }],
        [200, { progress: { status: "pending" } }],
        [200, { progress: { status: "completed", uaid: "uaid:aid:y" } }],
      ],
    });
    expect(await holRegister(session, body, { ...opts, pollMs: 0 })).toEqual({ uaid: "uaid:aid:y", status: "created" });
  });

  it("throws on a partial or failed registration", async () => {
    const partial = broker({ "/register": [[200, { success: false, status: "partial", errors: [{ registry: "x", error: "boom" }] }]] });
    await expect(holRegister(session, body, partial.opts)).rejects.toThrow(/partial.*boom/);
    const failed = broker({
      "/register": [[200, { success: true, status: "pending", attemptId: "a-2" }]],
      "/register/progress/a-2": [[200, { progress: { status: "failed", errors: ["no credits"] } }]],
    });
    await expect(holRegister(session, body, { ...failed.opts, pollMs: 0 })).rejects.toThrow(/failed.*no credits/);
  });

  it("gives up after the timeout", async () => {
    const { opts } = broker({
      "/register": [[200, { success: true, status: "pending", attemptId: "a-3" }]],
      "/register/progress/a-3": Array.from({ length: 50 }, () => [200, { progress: { status: "pending" } }] as [number, unknown]),
    });
    await expect(holRegister(session, body, { ...opts, pollMs: 1, timeoutMs: 5 })).rejects.toThrow(/still pending/);
  });
});

describe("holListingUrl", () => {
  it("links the public resolve endpoint", () => {
    expect(holListingUrl("uaid:aid:x")).toBe("https://hol.org/registry/api/v1/resolve/uaid%3Aaid%3Ax");
  });
});
