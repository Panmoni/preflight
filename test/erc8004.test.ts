// ERC-8004 calldata: expected bytes computed with viem's encodeFunctionData.

import { describe, expect, it } from "vitest";
import {
  decodeAddress,
  decodeAddressArray,
  decodeString,
  decodeSummary,
  encodeBalanceOf,
  encodeGetAgentWallet,
  encodeGetClients,
  encodeGetSummary,
  encodeOwnerOf,
  encodeRegister,
  encodeSetAgentURI,
  encodeTokenURI,
  encodeUnsetAgentWallet,
  REGISTERED_TOPIC,
  registeredAgentId,
} from "../src/erc8004.js";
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

describe("ERC-8004 read calls", () => {
  const A = "0x34033041a5944B8F10f8E4D8496Bfb84f1A293A8";
  const B = "0x350427992dc5ce57fabae5b12251e2354f64e976";
  const w = (n: number) => n.toString(16).padStart(64, "0");

  it("encodes ownerOf, tokenURI and getClients like viem", () => {
    expect(encodeOwnerOf(7)).toBe("0x6352211e" + w(7));
    expect(encodeTokenURI(7)).toBe("0xc87b56dd" + w(7));
    expect(encodeGetClients(7)).toBe("0x42dd519c" + w(7));
  });

  it("encodes getSummary with empty tags like viem", () => {
    expect(encodeGetSummary(7, [A, B])).toBe(
      "0x81bbba58" + w(7) + w(0x80) + w(0xe0) + w(0x100) + w(2) +
        "00000000000000000000000034033041a5944b8f10f8e4d8496bfb84f1a293a8" +
        "000000000000000000000000350427992dc5ce57fabae5b12251e2354f64e976" + w(0) + w(0),
    );
    expect(() => encodeGetSummary(7, [])).toThrow(/at least one/);
  });

  it("decodes a tokenURI string return from viem", () => {
    const ret =
      "0x" + w(0x20) + w(0x42) +
      "697066733a2f2f6261666b726569616c6b646e66346b35776e707369686e68706f727834367575796d647973673572743362333667337164677766786a37656f6b6d" +
      "0".repeat(60);
    expect(decodeString(ret)).toBe("ipfs://bafkreialkdnf4k5wnpsihnhporx46uuymdysg5rt3b36g3qdgwfxj7eokm");
    expect(() => decodeString(ret, 10)).toThrow(/over 10/);
    expect(() => decodeString(ret.slice(0, 2 + 64 * 3))).toThrow(/cut short/);
  });

  it("decodes an address[] return from viem", () => {
    const ret = "0x" + w(0x20) + w(2) + A.slice(2).toLowerCase().padStart(64, "0") + B.slice(2).padStart(64, "0");
    expect(decodeAddressArray(ret)).toEqual([A.toLowerCase(), B]);
    expect(() => decodeAddressArray(ret, 1)).toThrow(/over 1/);
    expect(decodeAddressArray("0x" + w(0x20) + w(0))).toEqual([]);
  });

  it("refuses an address word with high bytes set", () => {
    expect(() => decodeAddress("0x" + "f".repeat(64))).toThrow(/Not an ABI address/);
    expect(decodeAddress("0x" + w(0))).toBe("0x" + "0".repeat(40));
  });

  it("decodes a negative getSummary value with its decimals", () => {
    const ret = "0x" + w(3) + "f".repeat(61) + "b1e" + w(2);
    expect(decodeSummary(ret)).toEqual({ count: 3, value: -12.5 });
    expect(decodeSummary("0x" + w(1) + w(95) + w(0))).toEqual({ count: 1, value: 95 });
    expect(() => decodeSummary("0x" + w(1))).toThrow(/cut short/);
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
