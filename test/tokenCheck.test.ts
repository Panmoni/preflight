import { describe, expect, it } from "vitest";
import { cleanLabel, createTokenCheck, type TokenCheckOutcome } from "../src/checks/token.js";
import type { ReasonWriter, WriteOutcome } from "../src/llm.js";
import type { MirrorNode, TokenReading } from "../src/mirrorNode.js";

const NOW = Date.UTC(2026, 11, 3, 12);
const KEY = { _type: "ED25519", key: "cd".repeat(32) };

const reading: TokenReading = {
  token: {
    token_id: "0.0.5001",
    name: "Wiped",
    symbol: "WPD",
    memo: "",
    type: "FUNGIBLE_COMMON",
    created_timestamp: `${NOW / 1000 - 400 * 86_400}.0`,
    total_supply: "1000",
    wipe_key: KEY,
  },
  holders: { balances: [{ account: "0.0.9", balance: 10 }], truncated: false },
  sources: ["https://mirror.fake/api/v1/tokens/0.0.5001"],
};

const mirror = (r: TokenReading | null): Pick<MirrorNode, "readToken"> => ({ readToken: async () => r });

function writer(outcome: WriteOutcome): ReasonWriter & { calls: number } {
  const w = { provider: "deepinfra", model: "deepseek-ai/DeepSeek-V4.1-Flash", maxOutputTokens: 1000, calls: 0, write: async () => (w.calls++, outcome) };
  return w;
}

const usage = { provider: "deepinfra", model: "m", inputTokens: 1, outputTokens: 1, requestId: null };

const result = (o: TokenCheckOutcome) => {
  if (o.kind !== "result") throw new Error(`expected a result, got ${o.kind}`);
  return o.result;
};

const check = (r: TokenReading | null, writers: ReasonWriter[] = []) =>
  createTokenCheck({ network: "hedera:testnet", mirror: mirror(r), writers, labelSetVersion: "v0", now: () => NOW });

describe("token check", () => {
  it("returns a Quick result from the rules with evidence links and no LLM call", async () => {
    const w = writer({ status: "ok", reasons: ["x"], usage });
    const r = result(await check(reading, [w])({ tokenId: "0.0.5001", tier: "quick" }));
    expect(r).toMatchObject({
      check: "token",
      tier: "quick",
      network: "hedera:testnet",
      token: { id: "0.0.5001", name: "Wiped", symbol: "WPD" },
      verdict: "warn",
      score: 25,
      confidence: "high",
      findings: [{ code: "wipe_key", severity: "high" }],
      llm: "not_used",
      labelSetVersion: "v0",
      checkedAt: "2026-12-03T12:00:00.000Z",
    });
    expect(r.evidence).toEqual(["https://hashscan.io/testnet/token/0.0.5001", "https://mirror.fake/api/v1/tokens/0.0.5001"]);
    expect(r.checkId).toMatch(/^[0-9a-f-]{36}$/);
    expect(w.calls).toBe(0);
  });

  it("uses LLM-written reasons on Standard but keeps the rules' verdict and score", async () => {
    const r = result(await check(reading, [writer({ status: "ok", reasons: ["The issuer can claw back your tokens."], usage })])({ tokenId: "0.0.5001", tier: "standard" }));
    expect(r).toMatchObject({ reasons: ["The issuer can claw back your tokens."], llm: "deepseek-ai/DeepSeek-V4.1-Flash", verdict: "warn", score: 25 });
  });

  it("keeps the holders-unread note after LLM reasons", async () => {
    const partial: TokenReading = { ...reading, holders: null };
    const r = result(await check(partial, [writer({ status: "ok", reasons: ["Wipe key."], usage })])({ tokenId: "0.0.5001", tier: "standard" }));
    expect(r.reasons).toEqual(["Wipe key.", "Holder balances could not be read, so holder concentration was not checked."]);
    expect(r.confidence).toBe("medium");
  });

  it("cleans issuer-written labels before signing them", async () => {
    expect(cleanLabel("Fake\u0000USD\n")).toBe("FakeUSD");
    expect(cleanLabel("x".repeat(300))).toHaveLength(100);
    expect(cleanLabel({ evil: true })).toBeNull();
    expect(cleanLabel("   ")).toBeNull();
  });

  it("serves the rules' reasons marked llm: unavailable after two parse failures", async () => {
    const r = result(await check(reading, [writer({ status: "parse_error", detail: "x", usage })])({ tokenId: "0.0.5001", tier: "standard" }));
    expect(r.llm).toBe("unavailable");
    expect(r.reasons[0]).toContain("wipe key");
  });

  it("reports llm_down on Standard when every provider is down, and needs no LLM on Quick", async () => {
    const down = writer({ status: "down", detail: "x" });
    expect(await check(reading, [down])({ tokenId: "0.0.5001", tier: "standard" })).toEqual({ kind: "llm_down" });
    expect((await check(reading, [down])({ tokenId: "0.0.5001", tier: "quick" })).kind).toBe("result");
  });

  it("says when the spend cap, not an outage, stopped the Standard check", async () => {
    const capped = writer({ status: "down", detail: "spend cap reached", cause: "spend_cap" });
    expect(await check(reading, [capped])({ tokenId: "0.0.5001", tier: "standard" })).toEqual({ kind: "llm_down", cause: "spend_cap" });
  });

  it("blocks an unknown token without asking an LLM", async () => {
    const w = writer({ status: "down", detail: "x" });
    const r = result(await check(null, [w])({ tokenId: "0.0.42", tier: "standard" }));
    expect(r).toMatchObject({ verdict: "block", score: 100, token: { id: "0.0.42", name: null }, llm: "not_used" });
    expect(r.evidence).toEqual(["https://hashscan.io/testnet/token/0.0.42"]);
    expect(w.calls).toBe(0);
  });
});

describe("token check with bought holders (PAN-592)", () => {
  const PAY = "https://hashscan.io/testnet/transaction/0.0.700@1.000000001";
  const concentrated = { holders: { balances: [{ account: "0.0.7", balance: 950 }], truncated: false }, evidence: PAY };
  const buying = (paid: typeof concentrated | null) => {
    const calls: string[] = [];
    const buyHolders = async (t: { token_id: string }) => (calls.push(t.token_id), paid);
    return { calls, buyHolders };
  };
  const ok = () => [writer({ status: "ok", reasons: ["Concentrated."], usage })];

  it("scores Standard on the bought holders and cites the payment", async () => {
    const b = buying(concentrated);
    const tc = createTokenCheck({ network: "hedera:testnet", mirror: mirror(reading), writers: ok(), labelSetVersion: "v0", buyHolders: b.buyHolders, now: () => NOW });
    const r = result(await tc({ tokenId: "0.0.5001", tier: "standard" }));
    expect(b.calls).toEqual(["0.0.5001"]);
    expect(r.findings).toContainEqual({ code: "holder_concentration_high", severity: "high" });
    expect(r.evidence).toEqual(["https://hashscan.io/testnet/token/0.0.5001", "https://mirror.fake/api/v1/tokens/0.0.5001", PAY]);
  });

  it("falls back to the mirror's holders when the buy fails", async () => {
    const b = buying(null);
    const tc = createTokenCheck({ network: "hedera:testnet", mirror: mirror(reading), writers: ok(), labelSetVersion: "v0", buyHolders: b.buyHolders, now: () => NOW });
    const r = result(await tc({ tokenId: "0.0.5001", tier: "standard" }));
    expect(b.calls).toHaveLength(1);
    expect(r.findings).toEqual([{ code: "wipe_key", severity: "high" }]);
    expect(r.evidence).toEqual(["https://hashscan.io/testnet/token/0.0.5001", "https://mirror.fake/api/v1/tokens/0.0.5001"]);
  });

  it("never buys on Quick, for an NFT, or for a token with no supply", async () => {
    const b = buying(concentrated);
    const make = (r: TokenReading) => createTokenCheck({ network: "hedera:testnet", mirror: mirror(r), writers: ok(), labelSetVersion: "v0", buyHolders: b.buyHolders, now: () => NOW });
    await make(reading)({ tokenId: "0.0.5001", tier: "quick" });
    await make({ ...reading, token: { ...reading.token, type: "NON_FUNGIBLE_UNIQUE" } })({ tokenId: "0.0.5001", tier: "standard" });
    await make({ ...reading, token: { ...reading.token, total_supply: "0" } })({ tokenId: "0.0.5001", tier: "standard" });
    await createTokenCheck({ network: "hedera:testnet", mirror: mirror(null), writers: ok(), labelSetVersion: "v0", buyHolders: b.buyHolders })({ tokenId: "0.0.42", tier: "standard" });
    expect(b.calls).toEqual([]);
  });
});
