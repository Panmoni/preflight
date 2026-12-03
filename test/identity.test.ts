// Identity: UAID derivation against the reference SDK, config parsing, and the agent card.

import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { base58, buildAgentCard, deriveUaid, identityHeaders, agentIdentity, preflightUaidInput } from "../src/identity.js";

const ENV = { PREFLIGHT_ACCOUNT_ID: "0.0.7001" };

describe("deriveUaid", () => {
  // Expected values computed with createUaid() from @hashgraphonline/standards-sdk 0.1.192.
  it("matches the standards SDK for Preflight's mainnet inputs", () => {
    expect(deriveUaid(preflightUaidInput("0.0.1234567"))).toBe(
      "uaid:aid:2rJexzA7LTWCeo9Q7H9mSvT29pqUyrPLxf3UguVuqP3SW8iUYNCbyjt9bTxp1fyLnW;uid=0;registry=self;nativeId=hedera:mainnet:0.0.1234567",
    );
  });

  it("normalises like the SDK: trims, lowercases registry, sorts skills", () => {
    const input = { ...preflightUaidInput("0.0.1234567"), name: " Preflight ", registry: "SELF", skills: [17, 0] };
    expect(deriveUaid(input)).toBe(
      "uaid:aid:A5CbBy6P1EGD7b2EiLqGFTkYCTJnZS8CaU1nyRHAEHYarvUtfK5WSyrGF4zqJeoqMa;uid=0;registry=self;nativeId=hedera:mainnet:0.0.1234567",
    );
  });

  it("rejects empty fields and a malformed account", () => {
    expect(() => deriveUaid({ ...preflightUaidInput("0.0.1"), name: " " })).toThrow(/name/);
    expect(() => preflightUaidInput("1234")).toThrow(/0\.0\./);
  });

  it("keeps leading zero bytes in base58", () => {
    expect(base58(Uint8Array.from([0, 0, 1]))).toBe("112");
  });
});

describe("identity config", () => {
  it("defaults to no identity and a localhost base URL", () => {
    const c = loadConfig(ENV);
    expect(c).toMatchObject({ publicBaseUrl: "http://localhost:8402", erc8004AgentId: null, hcs14Uaid: null, signingPublicKey: null });
  });

  it("reads the identity variables", () => {
    const uaid = deriveUaid(preflightUaidInput("0.0.1234567"));
    const c = loadConfig({
      ...ENV,
      PUBLIC_BASE_URL: "https://preflight.example/",
      ERC8004_AGENT_ID: "42",
      HCS14_UAID: uaid,
      PREFLIGHT_SIGNING_PUBLIC_KEY: "0x" + "AB".repeat(33),
    });
    expect(c).toMatchObject({ publicBaseUrl: "https://preflight.example", erc8004AgentId: 42, hcs14Uaid: uaid, signingPublicKey: "ab".repeat(33) });
  });

  it.each([
    ["PUBLIC_BASE_URL", "preflight.example"],
    ["PUBLIC_BASE_URL", "https://preflight.example/api"],
    ["PUBLIC_BASE_URL", "ftp://preflight.example"],
    ["ERC8004_AGENT_ID", "-1"],
    ["ERC8004_AGENT_ID", "1e3"],
    ["HCS14_UAID", "did:hedera:mainnet:0.0.1"],
    ["HCS14_UAID", "uaid:aid:abc\r\nX-Evil: 1"],
    ["PREFLIGHT_SIGNING_PUBLIC_KEY", "not-hex"],
    ["PREFLIGHT_SIGNING_PUBLIC_KEY", "abc"],
  ])("rejects %s=%j", (key, value) => {
    expect(() => loadConfig({ ...ENV, [key]: value })).toThrow(new RegExp(key));
  });
});

describe("agent card", () => {
  const config = loadConfig({
    ...ENV,
    PUBLIC_BASE_URL: "https://preflight.example",
    ERC8004_AGENT_ID: "42",
    HCS14_UAID: deriveUaid(preflightUaidInput("0.0.1234567")),
    PREFLIGHT_SIGNING_PUBLIC_KEY: "ab".repeat(33),
    PRICE_CHECK_USD: "0.002",
  });

  it("is an ERC-8004 registration file listing endpoints, prices, networks and the signing key", () => {
    const card = buildAgentCard(config);
    expect(card.type).toBe("https://eips.ethereum.org/EIPS/eip-8004#registration-v1");
    expect(card.registrations).toEqual([{ agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: 42 }]);
    expect(card.networks).toEqual(["hedera:testnet"]);
    expect(card.endpoints[0]).toMatchObject({
      method: "POST",
      url: "https://preflight.example/v1/check/token",
      payment: { protocol: "x402", network: "hedera:testnet", price: { amount: "0.002", currency: "USD" }, payTo: "0.0.7001" },
    });
    expect(card.signingKey?.publicKey).toBe("ab".repeat(33));
    expect(card.services).toContainEqual({ name: "DID", endpoint: config.hcs14Uaid, version: "hcs-14" });
  });

  it("shows no registration and no key until they are configured", () => {
    const card = buildAgentCard(loadConfig(ENV));
    expect(card.registrations).toEqual([]);
    expect(card.signingKey).toBeNull();
    expect(card.identity).toEqual({ card: "http://localhost:8402/.well-known/agent-card.json", erc8004: null, uaid: null });
  });

  it("puts the identity in headers", () => {
    expect(identityHeaders(agentIdentity(config))).toEqual({
      "X-Agent-Card": "https://preflight.example/.well-known/agent-card.json",
      "X-Agent-ERC8004": "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e#42",
      "X-Agent-UAID": config.hcs14Uaid,
    });
  });
});
