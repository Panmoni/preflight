import { describe, expect, it } from "vitest";
import type { AgentRegistry, Erc8004Entry } from "../src/agentRegistry.js";
import { createAgentCheck, isAgentId, isUaid } from "../src/checks/agent.js";
import { PAYMENTS_UNREAD_REASON, type HolListing } from "../src/checks/agentRules.js";
import { ERC8004_AGENT_REGISTRY, ERC8004_REGISTRATION_TYPE } from "../src/identity.js";

const NOW = Date.UTC(2026, 11, 3, 12);
const OWNER = "0x" + "cd".repeat(20);
const WALLET = "0x" + "ab".repeat(20);
const URI = "https://agent.example/card.json";
const UAID = "uaid:aid:4ZaiV9Me2MBhuAUuPfunREMMs1J7KwoetzmSpdCyj4zY";

type Calls = { [K in keyof AgentRegistry]: number };

function fake(over: Partial<AgentRegistry> = {}, entry: Erc8004Entry = { owner: OWNER, registrationUri: URI, wallet: WALLET }): AgentRegistry & { calls: Calls } {
  const calls: Calls = { readEntry: 0, readRegistration: 0, readReputation: 0, readPayments: 0, resolveUaid: 0 };
  const base: AgentRegistry = {
    readEntry: async () => entry,
    readRegistration: async () => ({
      status: "ok",
      file: { type: ERC8004_REGISTRATION_TYPE, name: "Weather\u0000 Agent", registrations: [{ agentId: 7, agentRegistry: ERC8004_AGENT_REGISTRY }] },
    }),
    readReputation: async () => ({ clients: 2, clientsRead: 2, count: 4, value: 90 }),
    readPayments: async () => ({ receipts: 3, transactionsRead: 40, truncated: false }),
    resolveUaid: async (): Promise<HolListing | null> => ({ uaid: UAID, registry: "agentverse", name: "Weather", status: "active", rating: null, totalInteractions: 3 }),
    ...over,
  };
  const counted = Object.fromEntries(
    Object.entries(base).map(([k, fn]) => [k, (...args: unknown[]) => (calls[k as keyof Calls]++, (fn as (...a: unknown[]) => unknown)(...args))]),
  ) as unknown as AgentRegistry;
  return Object.assign(counted, { calls });
}

const check = (registry: AgentRegistry) => createAgentCheck({ network: "hedera:mainnet", registry, now: () => NOW });

describe("agent check, ERC-8004", () => {
  it("Quick reads the entry and the file, and nothing on reputation or payments", async () => {
    const reg = fake();
    const { result } = await check(reg)({ agentId: 7, tier: "quick" });
    expect(result).toMatchObject({
      check: "agent",
      tier: "quick",
      network: "hedera:mainnet",
      subject: { kind: "erc8004", agentRegistry: ERC8004_AGENT_REGISTRY, agentId: 7, owner: OWNER, wallet: WALLET, registrationUri: URI, name: "Weather Agent" },
      verdict: "allow",
      confidence: "medium",
      llm: "not_used",
      checkedAt: new Date(NOW).toISOString(),
    });
    expect(result).not.toHaveProperty("reputation");
    expect(result.evidence).toEqual(["https://hashscan.io/testnet/contract/0x8004A818BFB912233c491871b3d84c89A494BD9e", URI]);
    expect(reg.calls).toMatchObject({ readReputation: 0, readPayments: 0 });
  });

  it("Standard adds reputation and payments to the result", async () => {
    const { result } = await check(fake())({ agentId: 7, tier: "standard" });
    expect(result).toMatchObject({
      confidence: "high",
      reputation: { clients: 2, count: 4, value: 90 },
      payments: { receipts: 3, transactionsRead: 40 },
    });
    expect(result.evidence).toContain("https://hashscan.io/testnet/contract/0x8004B663056A597Dffe9eCcC1965A193B7388713");
  });

  it("Standard throws when reputation cannot be read, so a Standard price is never settled for a Quick answer", async () => {
    const reg = fake({ readReputation: () => Promise.reject(new Error("mirror down")) });
    await expect(check(reg)({ agentId: 7, tier: "standard" })).rejects.toThrow(/mirror down/);
  });

  it("Standard reports a failed payment read instead of failing the check", async () => {
    const reg = fake({ readPayments: () => Promise.reject(new Error("mirror down")) });
    const { result } = await check(reg)({ agentId: 7, tier: "standard" });
    expect(result).toMatchObject({ confidence: "medium", reputation: { count: 4 }, payments: null });
    expect(result.reasons).toContain(PAYMENTS_UNREAD_REASON);
  });

  it("signs the registration URI only in a safe form, and strips format characters from the name", async () => {
    const reg = fake(
      {
        readRegistration: async () => ({
          status: "ok",
          file: { type: ERC8004_REGISTRATION_TYPE, name: "Good\u202e Agent\u200b", registrations: [{ agentId: 7, agentRegistry: ERC8004_AGENT_REGISTRY }] },
        }),
      },
      { owner: OWNER, registrationUri: "data:application/json,{}", wallet: WALLET },
    );
    const { result } = await check(reg)({ agentId: 7, tier: "quick" });
    expect(result.subject).toMatchObject({ registrationUri: null, name: "Good Agent" });
  });

  it("Standard skips the payment read for an agent with no wallet", async () => {
    const reg = fake({}, { owner: OWNER, registrationUri: URI, wallet: null });
    const { result } = await check(reg)({ agentId: 7, tier: "standard" });
    expect(reg.calls.readPayments).toBe(0);
    expect(result).not.toHaveProperty("payments");
  });

  it("blocks an unregistered ID without reading anything further", async () => {
    const reg = fake({}, { owner: null, registrationUri: null, wallet: null });
    const { result } = await check(reg)({ agentId: 99, tier: "standard" });
    expect(result).toMatchObject({ verdict: "block", score: 100, confidence: "high" });
    expect(reg.calls).toMatchObject({ readRegistration: 0, readReputation: 0, readPayments: 0 });
    expect(result.evidence).toEqual(["https://hashscan.io/testnet/contract/0x8004A818BFB912233c491871b3d84c89A494BD9e"]);
  });

  it("throws when the identity registry cannot be read, so the payment is not settled", async () => {
    await expect(check(fake({ readEntry: () => Promise.reject(new Error("mirror down")) }))({ agentId: 7, tier: "quick" })).rejects.toThrow(/mirror down/);
  });

  it("shows only an https registration URI of at most 512 characters as evidence", async () => {
    for (const uri of ["data:application/json,{}", "ipfs://bafkreialkdnf4k5wnpsihnhporx46uuymdysg5rt3b36g3qdgwfxj7eokm", "https://agent.example/" + "a".repeat(600)]) {
      const reg = fake({}, { owner: OWNER, registrationUri: uri, wallet: WALLET });
      const { result } = await check(reg)({ agentId: 7, tier: "quick" });
      expect(result.evidence, uri.slice(0, 30)).toEqual(["https://hashscan.io/testnet/contract/0x8004A818BFB912233c491871b3d84c89A494BD9e"]);
    }
  });
});

describe("agent check, HCS-14", () => {
  it("signs the broker's canonical UAID, not parameters the caller added", async () => {
    const { result } = await check(fake())({ uaid: UAID + ";nativeId=0.0.666", tier: "quick" });
    expect(result.subject).toMatchObject({ kind: "hcs14", uaid: UAID });
  });

  it("resolves the UAID through the broker", async () => {
    const { result } = await check(fake())({ uaid: UAID, tier: "quick" });
    expect(result).toMatchObject({ subject: { kind: "hcs14", uaid: UAID, registry: "agentverse", name: "Weather" }, verdict: "allow" });
    expect(result.evidence).toEqual([`https://hol.org/registry/api/v1/resolve/${encodeURIComponent(UAID)}`]);
    expect(result).not.toHaveProperty("reputation");
  });

  it("blocks a UAID the broker does not know", async () => {
    const { result } = await check(fake({ resolveUaid: async () => null }))({ uaid: UAID, tier: "standard" });
    expect(result).toMatchObject({ verdict: "block", subject: { registry: null, name: null } });
  });
});

describe("input guards", () => {
  it("accepts non-negative safe integers as agent IDs", () => {
    expect([0, 7, Number.MAX_SAFE_INTEGER].every(isAgentId)).toBe(true);
    expect([-1, 1.5, "7", Number.MAX_SAFE_INTEGER + 1, null].some(isAgentId)).toBe(false);
  });

  it("accepts UAIDs of the HCS-14 shape only", () => {
    expect(isUaid(UAID)).toBe(true);
    expect(isUaid(UAID + ";uid=0;registry=hol")).toBe(true);
    expect(isUaid("uaid:did:hedera:testnet:0.0.1")).toBe(true);
    expect(isUaid("uaid:aid:0OIl")).toBe(false);
    expect(isUaid("uaid:aid:abc def")).toBe(false);
    expect(isUaid("uaid:aid:" + "a".repeat(600))).toBe(false);
  });
});
