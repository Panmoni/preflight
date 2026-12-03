// HOL Registry Broker client: the registration body, the ledger login, quotes and registration.

import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildAgentCard } from "../src/identity.js";
import { PrivateKey } from "@x402/hedera";
import {
  HolOutcomeUnknown,
  holFindListing,
  holListingUrl,
  holLogin,
  holQuote,
  holRegister,
  holRegistration,
  HOL_REGISTRY,
  isLoginChallenge,
  sameUrl,
} from "../src/hol.js";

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

const inFive = () => new Date(Date.now() + 5 * 60_000).toISOString();
const challenge = (account = "0.0.5005", network = "testnet", expires = inFive()) => ({
  challengeId: "c-1",
  message: `Registry Broker Ledger Authorization\nAccount: ${account}\nNetwork: hedera:${network}\nSecret: 533e40195e7ec6dfb4f09220b6d9ab7471a4854ce07533f4\nExpires: ${expires}`,
  expiresAt: expires,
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

  it("refuses endpoints off the card's origin", () => {
    expect(() => holRegistration(card, "https://other.example/.well-known/agent-card.json")).toThrow(/is not on https:\/\/other\.example/);
  });
});

describe("holLogin", () => {
  it("signs with a real key that never leaves the process", async () => {
    const key = PrivateKey.generateECDSA();
    const issued = challenge();
    const { calls, opts } = broker({
      "/auth/ledger/challenge": [[200, issued]],
      "/auth/ledger/verify": [[200, { key: "k-1" }]],
    });
    await holLogin({ ...account, publicKey: key.publicKey.toString(), sign: (m) => key.sign(m) }, opts);
    const sent = JSON.stringify(calls).toLowerCase();
    expect(sent).not.toContain(key.toStringRaw().toLowerCase());
    expect(sent).not.toContain(key.toStringDer().toLowerCase());
    const body = calls[1]!.body as { signature: string; publicKey: string };
    expect(key.publicKey.verify(new TextEncoder().encode(issued.message), Buffer.from(body.signature, "base64"))).toBe(true);
  });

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
    const good = challenge().message;
    const bad = [
      challenge("0.0.9"),
      challenge("0.0.5005", "testnet", new Date(Date.now() - 1000).toISOString()),
      challenge("0.0.5005", "testnet", new Date(Date.now() + 365 * 86_400_000).toISOString()),
      challenge("0.0.5005", "mainnet"),
      { challengeId: "c", message: "transfer 100 HBAR" },
      { challengeId: "c", message: good + "\nAccount: 0.0.9" },
      { challengeId: "c", message: "prefix\n" + good },
      { challengeId: "c", message: good.replace("Secret: 533e", "Secret: zz3e") },
    ];
    for (const c of bad) {
      const { opts } = broker({ "/auth/ledger/challenge": [[200, c]] });
      await expect(holLogin(signer, opts)).rejects.toThrow(/refusing to sign/);
    }
    expect(signed).toBe(false);
  });

  it("reports a broker error without printing a login body", async () => {
    const { opts } = broker({
      "/auth/ledger/challenge": [[200, challenge()]],
      "/auth/ledger/verify": [[500, { key: "leaked-api-key" }]],
    });
    const err = await holLogin(account, opts).catch((e: Error) => e);
    expect(String(err)).toMatch(/returned 500: \(body withheld\)/);
    expect(String(err)).not.toContain("leaked-api-key");
  });

  it("accepts exactly the broker's login message, live for under an hour", () => {
    expect(isLoginChallenge(challenge().message, "0.0.5005", "testnet")).toBe(true);
    const fixed = challenge("0.0.5005", "testnet", "2026-12-03T19:17:48.032Z").message;
    expect(isLoginChallenge(fixed, "0.0.5005", "testnet", Date.parse("2026-12-03T19:12:48Z"))).toBe(true);
    expect(isLoginChallenge(fixed, "0.0.5005", "testnet", Date.parse("2026-12-03T19:20:00Z"))).toBe(false);
    expect(isLoginChallenge(challenge().message + "x".repeat(600), "0.0.5005", "testnet")).toBe(false);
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

  it("derives the shortfall when the broker omits it, and says unknown when it cannot", async () => {
    const body = holRegistration(card, CARD_URL);
    const a = broker({ "/register/quote": [[200, { requiredCredits: 10, availableCredits: 12 }]] });
    expect(await holQuote(session, body, a.opts)).toMatchObject({ shortfallCredits: 0, shortfallHbar: null });
    const b = broker({ "/register/quote": [[200, { requiredCredits: 10 }]] });
    expect(await holQuote(session, body, b.opts)).toMatchObject({ availableCredits: null, shortfallCredits: null });
    const c = broker({ "/register/quote": [[200, { requiredCredits: 10, shortfallCredits: -3 }]] });
    expect(await holQuote(session, body, c.opts)).toMatchObject({ shortfallCredits: 0 });
  });
});

describe("holFindListing", () => {
  const body = holRegistration(card, CARD_URL);

  it("matches this endpoint or card in any spelling, and nothing else", async () => {
    const { calls, opts } = broker({
      "/search": [
        [
          200,
          {
            total: 3,
            hits: [
              { uaid: "u-1", endpoints: { primary: "https://PREFLIGHT.example/v1/check/token/" } },
              { uaid: "u-2", endpoints: { primary: "https://other" } },
              { uaid: "u-3", endpoints: { primary: "https://moved" }, profile: { properties: { agentCard: CARD_URL } } },
            ],
          },
        ],
      ],
    });
    expect(await holFindListing(body, opts)).toEqual({ uaids: ["u-1", "u-3"], complete: true });
    expect(calls[0]!.url).toContain("registry=hashgraph-online");
  });

  it("flags a partial result and refuses an answer with no hit list", async () => {
    const partial = broker({ "/search": [[200, { total: 500, hits: [] }]] });
    expect(await holFindListing(body, partial.opts)).toEqual({ uaids: [], complete: false });
    const fullPage = Array.from({ length: 100 }, (_, i) => ({ uaid: `x-${i}`, endpoints: { primary: "https://other" } }));
    const noTotal = broker({ "/search": [[200, { hits: fullPage }]] });
    expect(await holFindListing(body, noTotal.opts)).toEqual({ uaids: [], complete: false });
    const odd = broker({ "/search": [[200, { results: [] }]] });
    await expect(holFindListing(body, odd.opts)).rejects.toThrow(/no hit list/);
  });

  it("compares URLs by their normal form", () => {
    expect(sameUrl("https://A.example/x/", "https://a.example/x")).toBe(true);
    expect(sameUrl("https://a.example/x", "https://a.example/y")).toBe(false);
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

  it("treats a 4xx as a refusal and a 5xx or a success:true partial as an unknown outcome", async () => {
    const refused = broker({ "/register": [[402, { error: "insufficient credits" }]] });
    const e1 = await holRegister(session, body, refused.opts).catch((e: Error) => e);
    expect(e1).not.toBeInstanceOf(HolOutcomeUnknown);
    expect(String(e1)).toMatch(/402/);
    for (const status of [502, 408, 409, 429]) {
      const down = broker({ "/register": [[status, { error: "x" }]] });
      await expect(holRegister(session, body, down.opts)).rejects.toBeInstanceOf(HolOutcomeUnknown);
    }
    const odd = broker({ "/register": [[200, { success: true, status: "partial", uaid: "uaid:aid:z", attemptId: "a-9" }]] });
    const e2 = await holRegister(session, body, odd.opts).catch((e: HolOutcomeUnknown) => e);
    expect(String(e2)).toMatch(/partial \(attemptId a-9, uaid uaid:aid:z\)/);
    expect(e2).toMatchObject({ attemptId: "a-9", uaid: "uaid:aid:z" });
  });

  it("rides out two failed polls but not three", async () => {
    const flaky = broker({
      "/register": [[200, { success: true, status: "pending", attemptId: "a-4" }]],
      "/register/progress/a-4": [
        [503, {}],
        [503, {}],
        [200, { progress: { status: "completed", uaid: "uaid:aid:w" } }],
      ],
    });
    expect(await holRegister(session, body, { ...flaky.opts, pollMs: 0 })).toEqual({ uaid: "uaid:aid:w", status: "created" });
    const down = broker({
      "/register": [[200, { success: true, status: "pending", attemptId: "a-5" }]],
      "/register/progress/a-5": [
        [503, {}],
        [503, {}],
        [503, {}],
      ],
    });
    await expect(holRegister(session, body, { ...down.opts, pollMs: 0 })).rejects.toThrow(/failed 3 times/);
    const shapeless = broker({
      "/register": [[200, { success: true, status: "pending", attemptId: "a-6" }]],
      "/register/progress/a-6": [
        [200, { status: "completed" }],
        [200, { status: "completed" }],
        [200, { status: "completed" }],
      ],
    });
    const e = await holRegister(session, body, { ...shapeless.opts, pollMs: 0 }).catch((x: HolOutcomeUnknown) => x);
    expect(e).toBeInstanceOf(HolOutcomeUnknown);
    expect(e).toMatchObject({ attemptId: "a-6" });
    expect(String(e)).toMatch(/no progress object/);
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
    await expect(holRegister(session, body, { ...opts, pollMs: 1, timeoutMs: 5 })).rejects.toThrow(/still pending .*may yet complete/);
  });
});

describe("holListingUrl", () => {
  it("links the public resolve endpoint", () => {
    expect(holListingUrl("uaid:aid:x")).toBe("https://hol.org/registry/api/v1/resolve/uaid%3Aaid%3Ax");
  });
});
