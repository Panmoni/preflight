import { PrivateKey } from "@x402/hedera";
import { describe, expect, it } from "vitest";
import { parsePrivateKey } from "../src/hederaKey.js";

describe("parsePrivateKey", () => {
  const key = PrivateKey.generateECDSA();

  it("reads raw ECDSA hex, with or without 0x", () => {
    const hex = key.toStringRaw();
    expect(parsePrivateKey("K", hex).publicKey.toStringRaw()).toBe(key.publicKey.toStringRaw());
    expect(parsePrivateKey("K", `0x${hex}`).publicKey.toStringRaw()).toBe(key.publicKey.toStringRaw());
  });

  it("reads a DER key", () => {
    expect(parsePrivateKey("K", key.toStringDer()).publicKey.toStringRaw()).toBe(key.publicKey.toStringRaw());
    expect(parsePrivateKey("K", `0x${key.toStringDer()}`).publicKey.toStringRaw()).toBe(key.publicKey.toStringRaw());
  });

  it("names the variable and never echoes the text on a bad key", () => {
    expect(() => parsePrivateKey("PREFLIGHT_PRIVATE_KEY", "not-a-key-secret")).toThrow(/^PREFLIGHT_PRIVATE_KEY is neither/);
    try {
      parsePrivateKey("K", "not-a-key-secret");
    } catch (err) {
      expect(String(err)).not.toContain("not-a-key-secret");
    }
  });
});
