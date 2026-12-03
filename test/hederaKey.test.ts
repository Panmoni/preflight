import { PrivateKey } from "@x402/hedera";
import { describe, expect, it } from "vitest";
import { assertHcsKeysNotPayingKey, parsePrivateKey } from "../src/hederaKey.js";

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

describe("assertHcsKeysNotPayingKey", () => {
  const paying = PrivateKey.generateED25519();

  it("refuses an HCS key that is the paying key, in any form, without echoing it", () => {
    const der = paying.toStringDer();
    // The same seed as raw hex parses as ECDSA, with a different public key; it is still the paying secret.
    const rawSeed = paying.toStringRaw();
    for (const env of [
      { HCS_OPERATOR_KEY: der },
      { HCS_OPERATOR_KEY: rawSeed },
      { HCS_OPERATOR_KEY: PrivateKey.generateECDSA().toStringDer(), HCS_SUBMIT_KEY: `0x${rawSeed.toUpperCase()}` },
    ]) {
      const name = env.HCS_SUBMIT_KEY ? "HCS_SUBMIT_KEY" : "HCS_OPERATOR_KEY";
      let message = "";
      try {
        assertHcsKeysNotPayingKey(paying, env);
      } catch (err) {
        message = String(err);
      }
      expect(message).toContain(`${name} is the paying key (PREFLIGHT_PRIVATE_KEY)`);
      expect(message).not.toContain(der);
      expect(message.toLowerCase()).not.toContain(rawSeed);
    }
  });

  it("refuses an Ed25519 DER HCS key built from an ECDSA paying key's seed", () => {
    const ecdsaPaying = PrivateKey.generateECDSA();
    const env = { HCS_OPERATOR_KEY: PrivateKey.fromBytesED25519(ecdsaPaying.toBytesRaw()).toStringDer() };
    expect(() => assertHcsKeysNotPayingKey(ecdsaPaying, env)).toThrow(/HCS_OPERATOR_KEY is the paying key/);
  });

  it("passes distinct HCS keys, and no HCS keys at all", () => {
    const env = { HCS_OPERATOR_KEY: PrivateKey.generateECDSA().toStringDer(), HCS_SUBMIT_KEY: PrivateKey.generateED25519().toStringDer() };
    expect(() => assertHcsKeysNotPayingKey(paying, env)).not.toThrow();
    expect(() => assertHcsKeysNotPayingKey(paying, { HCS_OPERATOR_KEY: " ", HCS_SUBMIT_KEY: "" })).not.toThrow();
  });
});
