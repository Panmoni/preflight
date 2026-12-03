// Identity: UAID derivation against the reference SDK, config parsing, and the agent card.

import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { base58, buildAgentCard, deriveUaid, ensTextRecords, identityHeaders, agentIdentity, preflightUaidInput } from "../src/identity.js";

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
    expect(c).toMatchObject({ publicBaseUrl: "http://localhost:8402", erc8004AgentId: null, hcs14Uaid: null, signingPublicKey: null, ensName: null });
  });

  it("reads the identity variables", () => {
    const uaid = deriveUaid(preflightUaidInput("0.0.1234567"));
    const c = loadConfig({
      ...ENV,
      PUBLIC_BASE_URL: "https://preflight.example/",
      ERC8004_AGENT_ID: "42",
      HCS14_UAID: uaid,
      PREFLIGHT_SIGNING_PUBLIC_KEY: "0x02" + "AB".repeat(32),
      ENS_NAME: "preflight-agent.eth",
    });
    expect(c).toMatchObject({
      publicBaseUrl: "https://preflight.example",
      erc8004AgentId: 42,
      hcs14Uaid: uaid,
      signingPublicKey: "02" + "ab".repeat(32),
      ensName: "preflight-agent.eth",
    });
  });

  it.each([
    ["DER Ed25519", "302a300506032b6570032100" + "11".repeat(32)],
    ["DER secp256k1", "302d300706052b8104000a032200" + "03" + "22".repeat(32)],
    ["raw compressed secp256k1", "03" + "33".repeat(32)],
  ])("accepts a %s public key", (_name, key) => {
    expect(loadConfig({ ...ENV, PREFLIGHT_SIGNING_PUBLIC_KEY: key }).signingPublicKey).toBe(key);
  });

  it("accepts http only for localhost, and a uaid:did form", () => {
    expect(loadConfig({ ...ENV, PUBLIC_BASE_URL: "http://127.0.0.1:8402" }).publicBaseUrl).toBe("http://127.0.0.1:8402");
    const did = "uaid:did:0.0.123456;uid=0;proto=hcs-10;nativeId=hedera:testnet:0.0.123456";
    expect(loadConfig({ ...ENV, HCS14_UAID: did }).hcs14Uaid).toBe(did);
  });

  it.each([
    ["PUBLIC_BASE_URL", "preflight.example"],
    ["PUBLIC_BASE_URL", "https://preflight.example/api"],
    ["PUBLIC_BASE_URL", "ftp://preflight.example"],
    ["PUBLIC_BASE_URL", "http://preflight.example"],
    ["ERC8004_AGENT_ID", "-1"],
    ["ERC8004_AGENT_ID", "1e3"],
    ["HCS14_UAID", "did:hedera:mainnet:0.0.1"],
    ["HCS14_UAID", "uaid:aid:abc\r\nX-Evil: 1"],
    ["PRICE_QUICK_USD", "0.0000019"],
    ["ENS_NAME", "Preflight.eth"],
    ["ENS_NAME", "preflight"],
    ["ENS_NAME", "-preflight.eth"],
    ["ENS_NAME", "ab--cd.eth"],
    ["ENS_NAME", "preflight.eth\r\nX-Evil: 1"],
    ["PREFLIGHT_SIGNING_PUBLIC_KEY", "not-hex"],
    ["PREFLIGHT_SIGNING_PUBLIC_KEY", "abc"],
    ["PREFLIGHT_SIGNING_PUBLIC_KEY", "ab".repeat(32)], // raw 32 bytes: could be a private key
    ["PREFLIGHT_SIGNING_PUBLIC_KEY", "3030020100300706052b8104000a04220420" + "ab".repeat(32)], // DER private key
    ["PREFLIGHT_SIGNING_PUBLIC_KEY", "302e020100300506032b657004220420" + "ab".repeat(32)], // DER Ed25519 private key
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
    PREFLIGHT_SIGNING_PUBLIC_KEY: "02" + "ab".repeat(32),
    PRICE_QUICK_USD: "0.002",
    PRICE_STANDARD_USD: "0.008",
    PRICE_DEEP_USD: "0.04",
    ENS_NAME: "preflight.eth",
  });

  it("is an ERC-8004 registration file listing endpoints, prices, networks and the signing key", () => {
    const card = buildAgentCard(config);
    expect(card.type).toBe("https://eips.ethereum.org/EIPS/eip-8004#registration-v1");
    expect(card.registrations).toEqual([{ agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: 42 }]);
    expect(card.networks).toEqual(["hedera:testnet"]);
    expect(card.endpoints[0]).toMatchObject({
      method: "POST",
      url: "https://preflight.example/v1/check/token",
      payment: {
        protocol: "x402",
        network: "hedera:testnet",
        price: { amount: "0.002", currency: "USD" },
        tiers: { quick: { amount: "0.002" }, standard: { amount: "0.008" } },
        payTo: "0.0.7001",
      },
    });
    expect(card.endpoints[1]).toMatchObject({
      url: "https://preflight.example/v1/check/address",
      payment: { tiers: { quick: { amount: "0.002" }, standard: { amount: "0.008" } } },
    });
    expect(card.endpoints[2]).toMatchObject({
      url: "https://preflight.example/v1/check/tx",
      payment: { price: { amount: "0.04" }, tiers: { deep: { amount: "0.04" } } },
    });
    expect(card.endpoints[2]?.payment.tiers).not.toHaveProperty("quick");
    expect(card.signingKey?.publicKey).toBe("02" + "ab".repeat(32));
    expect(card.services).toContainEqual({ name: "DID", endpoint: config.hcs14Uaid, version: "hcs-14" });
    expect(card.services).toContainEqual({ name: "ENS", endpoint: "preflight.eth", version: "v1" });
  });

  it("shows no registration and no key until they are configured", () => {
    const card = buildAgentCard(loadConfig(ENV));
    expect(card.registrations).toEqual([]);
    expect(card.signingKey).toBeNull();
    expect(card.identity).toEqual({ card: "http://localhost:8402/.well-known/agent-card.json", erc8004: null, uaid: null, ens: null });
    expect(card.services.map((s) => s.name)).not.toContain("ENS");
  });

  it("puts the identity in headers", () => {
    expect(identityHeaders(agentIdentity(config))).toEqual({
      "X-Agent-Card": "https://preflight.example/.well-known/agent-card.json",
      "X-Agent-ERC8004": "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e#42",
      "X-Agent-UAID": config.hcs14Uaid,
      "X-Agent-ENS": "preflight.eth",
    });
  });
});

describe("ENS text records", () => {
  it("point the name at the site, the agent card, the x402 endpoint and the ERC-8004 entry", () => {
    const config = loadConfig({ ...ENV, PUBLIC_BASE_URL: "https://preflight.example", ERC8004_AGENT_ID: "7", ENS_NAME: "preflight.eth" });
    expect(ensTextRecords(config)).toEqual([
      { key: "url", value: "https://preflight.example" },
      { key: "agent-card", value: "https://preflight.example/.well-known/agent-card.json" },
      { key: "x402", value: "https://preflight.example/v1/check/token" },
      { key: "agent-registration[0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e][7]", value: "1" },
    ]);
  });

  it("leaves out the ENSIP-25 record until the agent is registered", () => {
    const keys = ensTextRecords(loadConfig({ ...ENV, PUBLIC_BASE_URL: "https://preflight.example" })).map((r) => r.key);
    expect(keys).toEqual(["url", "agent-card", "x402"]);
  });
});
