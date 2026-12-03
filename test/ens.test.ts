// ENS: hand-rolled ABI encoding against viem, the primary-name lookup's four
// outcomes, and the evidence each one adds to a verdict.

import { describe, expect, it } from "vitest";
import {
  agentRegistrationKey,
  decodeResolvedText,
  dnsEncode,
  encodeResolveText,
  encodeReverse,
  ensEvidence,
  erc7930Address,
  lookupPrimaryName,
  namehash,
  resolveText,
} from "../src/ens.js";

// Expected values computed with viem 2.58.8 (encodeFunctionData, encodeAbiParameters,
// encodeErrorResult, namehash, packetToBytes).
const ADDRESS = "0x1234567890abcdef1234567890abcdef12345678";
const REVERSE_CALLDATA =
  "0x5d78a2170000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000003c00000000000000000000000000000000000000000000000000000000000000141234567890abcdef1234567890abcdef12345678000000000000000000000000";
const REVERSE_RESULT =
  "0x000000000000000000000000000000000000000000000000000000000000006000000000000000000000000011111111111111111111111111111111111111110000000000000000000000002222222222222222222222222222222222222222000000000000000000000000000000000000000000000000000000000000000d707265666c696768742e65746800000000000000000000000000000000000000";
const REVERSE_RESULT_EMPTY =
  "0x0000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000000000000000000000000000000022222222222222222222222222222222222222220000000000000000000000000000000000000000000000000000000000000000";
const MISMATCH_ERROR =
  "0xef9c03ce00000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000080000000000000000000000000000000000000000000000000000000000000000b766974616c696b2e65746800000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000149999999999999999999999999999999999999999000000000000000000000000";
const RESOLVE_TEXT_CALLDATA =
  "0x9061b92300000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000080000000000000000000000000000000000000000000000000000000000000000f09707265666c6967687403657468000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000008459d1d43cd30fd53be6a3189a80ece054a67bcd220a92d2ea1702a7ed16b8b8afa0b5a28e0000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000000375726c000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";
const RESOLVE_TEXT_RESULT =
  "0x0000000000000000000000000000000000000000000000000000000000000040000000000000000000000000111111111111111111111111111111111111111100000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000001968747470733a2f2f707265666c696768742e6578616d706c6500000000000000";

/** A fetch that answers one JSON-RPC call with `body`, and records the request. */
function rpc(body: unknown, status = 200) {
  const calls: { url: string; body: any }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(init.body as string) });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { impl, calls };
}

describe("ENS encoding", () => {
  it("matches viem for namehash, DNS encoding and the Universal Resolver calls", () => {
    expect(namehash("preflight.eth")).toBe("0xd30fd53be6a3189a80ece054a67bcd220a92d2ea1702a7ed16b8b8afa0b5a28e");
    expect(namehash("")).toBe("0x" + "00".repeat(32));
    expect(dnsEncode("preflight.eth")).toBe("0x09707265666c696768740365746800");
    expect(encodeReverse(ADDRESS.toUpperCase().replace("0X", "0x"))).toBe(REVERSE_CALLDATA);
    expect(encodeResolveText("preflight.eth", "url")).toBe(RESOLVE_TEXT_CALLDATA);
    expect(decodeResolvedText(RESOLVE_TEXT_RESULT)).toBe("https://preflight.example");
  });

  it("refuses a malformed address", () => {
    expect(() => encodeReverse("0x1234")).toThrow(/EVM address/);
  });

  it("builds the ENSIP-25 key from an ERC-7930 address", () => {
    // The worked example in ENSIP-25 (Ethereum mainnet, agentId 167).
    expect(agentRegistrationKey(1, "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432", 167)).toBe(
      "agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]",
    );
    // Hedera testnet is chain 296 = 0x0128, two bytes.
    expect(erc7930Address(296, "0x8004A818BFB912233c491871b3d84c89A494BD9e")).toBe(
      "0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e",
    );
  });
});

describe("lookupPrimaryName", () => {
  const RPC = "https://rpc.example/v2/secret-key";

  it("returns a verified name and calls the Universal Resolver", async () => {
    const { impl, calls } = rpc({ jsonrpc: "2.0", id: 1, result: REVERSE_RESULT });
    const signal = await lookupPrimaryName(RPC, ADDRESS, impl);
    expect(signal).toEqual({ status: "verified", address: ADDRESS, name: "preflight.eth" });
    expect(calls[0]!.url).toBe(RPC);
    expect(calls[0]!.body).toMatchObject({
      method: "eth_call",
      params: [{ to: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe", data: REVERSE_CALLDATA }, "latest"],
    });
  });

  it("returns none when the address has no primary name", async () => {
    const { impl } = rpc({ jsonrpc: "2.0", id: 1, result: REVERSE_RESULT_EMPTY });
    expect(await lookupPrimaryName(RPC, ADDRESS, impl)).toEqual({ status: "none", address: ADDRESS });
  });

  it.each([
    ["error.data", { code: 3, message: "execution reverted", data: MISMATCH_ERROR }],
    ["error.data.data", { code: -32000, message: "execution reverted", data: { data: MISMATCH_ERROR } }],
  ])("reports a reverse record that does not resolve back (%s)", async (_shape, error) => {
    const { impl } = rpc({ jsonrpc: "2.0", id: 1, error });
    // The claimed name is attacker-chosen free text, so it is never carried into a verdict.
    expect(await lookupPrimaryName(RPC, ADDRESS, impl)).toEqual({ status: "unverified", address: ADDRESS });
  });

  it("treats a missing resolver as no name", async () => {
    // ResolverNotFound(bytes)
    const { impl } = rpc({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted", data: "0x77209fe8" + "00".repeat(64) } });
    expect(await lookupPrimaryName(RPC, ADDRESS, impl)).toEqual({ status: "none", address: ADDRESS });
  });

  it("is unavailable, without leaking the RPC URL, when the lookup cannot finish", async () => {
    const offchain = rpc({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted", data: "0x556f1830" + "00".repeat(64) } });
    const down = rpc({ error: "bad gateway" }, 502);
    const hang = (async (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
    for (const [impl, reason] of [
      [offchain.impl, /offchain/i],
      [down.impl, /502/],
      [hang, /timed out/i],
    ] as const) {
      const signal = await lookupPrimaryName(RPC, ADDRESS, impl, 20);
      expect(signal).toMatchObject({ status: "unavailable", address: ADDRESS, reason: expect.stringMatching(reason) });
      expect(JSON.stringify(signal)).not.toContain("secret-key");
    }
  });

  const reverseResult = (name: string) => {
    const hex = Buffer.from(name, "utf8").toString("hex");
    const word = (n: number) => n.toString(16).padStart(64, "0");
    return "0x" + word(0x60) + word(0) + word(0) + word(hex.length / 2) + hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
  };

  it("cites a verified emoji name byte for byte, zero-width joiners included", async () => {
    const family = "\u{1F468}‍\u{1F469}‍\u{1F467}.eth";
    const { impl } = rpc({ jsonrpc: "2.0", id: 1, result: reverseResult(family) });
    const signal = await lookupPrimaryName(RPC, ADDRESS, impl);
    expect(signal).toEqual({ status: "verified", address: ADDRESS, name: family });
    expect(ensEvidence(signal, "mainnet").evidence[0]).toBe("https://app.ens.domains/" + encodeURIComponent(family));
  });

  it.each([
    ["a bidi override", "evil\u202e.eth"],
    ["a newline", "evil\n.eth"],
    ["a space", "evil name.eth"],
    ["an overlong name", "a".repeat(300) + ".eth"],
  ])("never alters or cites a name with %s", async (_what, name) => {
    const { impl } = rpc({ jsonrpc: "2.0", id: 1, result: reverseResult(name) });
    const signal = await lookupPrimaryName(RPC, ADDRESS, impl);
    expect(signal).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/cannot be shown safely/) });
  });

  it("returns unavailable instead of throwing on a bad address or a non-object body", async () => {
    const { impl } = rpc(null);
    expect(await lookupPrimaryName(RPC, ADDRESS, impl)).toMatchObject({ status: "unavailable" });
    expect(await lookupPrimaryName(RPC, "0.0.1234", impl)).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/EVM address/) });
  });
});

describe("resolveText", () => {
  it("reads a text record through the Universal Resolver", async () => {
    const { impl, calls } = rpc({ jsonrpc: "2.0", id: 1, result: RESOLVE_TEXT_RESULT });
    expect(await resolveText("https://rpc.example", "preflight.eth", "url", impl)).toBe("https://preflight.example");
    expect(calls[0]!.body.params[0]).toEqual({ to: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe", data: RESOLVE_TEXT_CALLDATA });
  });

  it("returns null only for a name with no resolver, and throws on any other failure", async () => {
    const missing = rpc({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted", data: "0x77209fe8" + "00".repeat(64) } });
    expect(await resolveText("https://rpc.example", "preflight.eth", "url", missing.impl)).toBeNull();
    // UnsupportedResolverProfile: the resolver exists but has no text().
    const noText = rpc({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted", data: "0x7b1c461b" + "00".repeat(32) } });
    await expect(resolveText("https://rpc.example", "preflight.eth", "url", noText.impl)).rejects.toThrow(/0x7b1c461b/);
    const down = rpc({}, 503);
    await expect(resolveText("https://rpc.example", "preflight.eth", "url", down.impl)).rejects.toThrow(/503/);
  });
});

describe("ensEvidence", () => {
  it("cites a verified name with a link", () => {
    const e = ensEvidence({ status: "verified", address: ADDRESS, name: "preflight.eth" }, "sepolia");
    expect(e.reasons[0]).toMatch(/preflight\.eth.*both ways/);
    expect(e.evidence).toEqual(["https://sepolia.app.ens.domains/preflight.eth"]);
  });

  it("is neutral, never a flag, when there is no name or the lookup failed", () => {
    const none = ensEvidence({ status: "none", address: ADDRESS }, "mainnet");
    expect(none.reasons[0]).toMatch(/no ENS primary name.*neutral/i);
    const down = ensEvidence({ status: "unavailable", address: ADDRESS, reason: "RPC returned HTTP 502" }, "mainnet");
    expect(down.reasons[0]).toMatch(/could not be checked.*neutral/i);
    expect(none.evidence).toEqual([]);
  });

  it("reports an unverified claim as ignored, without repeating or linking it", () => {
    const e = ensEvidence({ status: "unverified", address: ADDRESS }, "mainnet");
    expect(e.reasons[0]).toMatch(/does not resolve back.*ignored/);
    expect(e.evidence).toEqual([]);
  });
});

describe("ENS lookup config", () => {
  const ENV = { PREFLIGHT_ACCOUNT_ID: "0.0.7001" };

  it("ignores ENS_NETWORK while the lookup is off", async () => {
    const { loadConfig } = await import("../src/config.js");
    expect(loadConfig({ ...ENV, ENS_NETWORK: "Sepolia" }).ensLookup).toBeNull();
  });

  it("is off until ENS_RPC_URL is set, and defaults to mainnet", async () => {
    const { loadConfig } = await import("../src/config.js");
    expect(loadConfig(ENV).ensLookup).toBeNull();
    expect(loadConfig({ ...ENV, ENS_RPC_URL: "https://rpc.example/v2/key" }).ensLookup).toEqual({
      rpcUrl: "https://rpc.example/v2/key",
      network: "mainnet",
    });
    expect(loadConfig({ ...ENV, ENS_RPC_URL: "http://localhost:8545", ENS_NETWORK: "sepolia" }).ensLookup).toEqual({
      rpcUrl: "http://localhost:8545",
      network: "sepolia",
    });
  });

  it.each([
    ["ENS_RPC_URL", "http://rpc.example/v2/secret-key"],
    ["ENS_RPC_URL", "not a url secret-key"],
    ["ENS_NETWORK", "goerli"],
  ])("rejects %s=%j without echoing the URL", async (key, value) => {
    const { loadConfig } = await import("../src/config.js");
    const env = { ...ENV, ENS_RPC_URL: "https://rpc.example/v2/secret-key", [key]: value };
    expect(() => loadConfig(env)).toThrow(new RegExp(key));
    try {
      loadConfig(env);
    } catch (err) {
      expect(String(err)).not.toContain("secret-key");
    }
  });
});
