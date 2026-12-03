// ERC-8004 calldata: expected bytes computed with viem's encodeFunctionData.

import { describe, expect, it } from "vitest";
import { encodeBalanceOf, encodeGetAgentWallet, encodeRegister, encodeSetAgentURI, encodeUnsetAgentWallet, REGISTERED_TOPIC, registeredAgentId } from "../src/erc8004.js";
import { ERC8004_IDENTITY_REGISTRY } from "../src/identity.js";

const URI = "https://preflight.example/.well-known/agent-card.json";
const URI_HEX =
  "0000000000000000000000000000000000000000000000000000000000000035" +
  "68747470733a2f2f707265666c696768742e6578616d706c652f2e77656c6c2d6b6e6f776e2f6167656e742d636172642e6a736f6e0000000000000000000000";

describe("ERC-8004 calldata", () => {
  it("encodes register(string) like viem", () => {
    expect(encodeRegister(URI)).toBe(
      "0xf2c298be0000000000000000000000000000000000000000000000000000000000000020" + URI_HEX,
    );
  });

  it("encodes setAgentURI(uint256,string) like viem", () => {
    expect(encodeSetAgentURI(42, URI)).toBe(
      "0x0af28bd3000000000000000000000000000000000000000000000000000000000000002a" +
        "0000000000000000000000000000000000000000000000000000000000000040" +
        URI_HEX,
    );
  });

  it("encodes balanceOf(address)", () => {
    expect(encodeBalanceOf("0x" + "AB".repeat(20))).toBe("0x70a08231" + "0".repeat(24) + "ab".repeat(20));
    expect(() => encodeBalanceOf("0x1234")).toThrow(/EVM address/);
  });

  it("encodes getAgentWallet and unsetAgentWallet", () => {
    expect(encodeGetAgentWallet(1)).toBe("0x00339509" + "0".repeat(63) + "1");
    expect(encodeUnsetAgentWallet(42)).toBe("0x3fddcf19" + "0".repeat(62) + "2a");
  });

  it("pads a string that fills a whole word with no extra word", () => {
    const data = encodeRegister("a".repeat(32));
    expect((data.length - 2 - 8) / 64).toBe(3);
  });
});

describe("registeredAgentId", () => {
  const log = (address: string, topic0: string, id: number) => ({
    address,
    topics: [topic0, "0x" + id.toString(16).padStart(64, "0"), "0x" + "0".repeat(64)],
  });

  it("reads the agentId from the registry's Registered event", () => {
    expect(registeredAgentId([log(ERC8004_IDENTITY_REGISTRY.toLowerCase(), REGISTERED_TOPIC, 17)], ERC8004_IDENTITY_REGISTRY)).toBe(17);
  });

  it("ignores the same event from another contract and other events", () => {
    const other = "0x" + "1".repeat(40);
    expect(registeredAgentId([log(other, REGISTERED_TOPIC, 17)], ERC8004_IDENTITY_REGISTRY)).toBeNull();
    expect(registeredAgentId([log(ERC8004_IDENTITY_REGISTRY, "0x" + "2".repeat(64), 17)], ERC8004_IDENTITY_REGISTRY)).toBeNull();
  });
});
