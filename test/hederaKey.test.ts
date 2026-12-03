import { PrivateKey } from "@x402/hedera";
import { describe, expect, it } from "vitest";
import { assertHcsKeysNotPayingKey, assertSigningKeyNotPayingKey, parsePrivateKey } from "../src/hederaKey.js";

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

describe("assertSigningKeyNotPayingKey", () => {
  it("refuses a SIGNING_PRIVATE_KEY built from the paying key's seed, under either curve, without echoing it", () => {
    for (const paying of [PrivateKey.generateED25519(), PrivateKey.generateECDSA()]) {
      const signingDer = PrivateKey.fromBytesED25519(paying.toBytesRaw()).toStringDer();
      for (const text of [signingDer, `0x${signingDer.toUpperCase()}`, ` ${signingDer} `]) {
        let message = "";
        try {
          assertSigningKeyNotPayingKey(paying, { SIGNING_PRIVATE_KEY: text });
        } catch (err) {
          message = String(err);
        }
        expect(message).toContain("SIGNING_PRIVATE_KEY is the paying key (PREFLIGHT_PRIVATE_KEY)");
        expect(message.toLowerCase()).not.toContain(signingDer);
        expect(message.toLowerCase()).not.toContain(paying.toStringRaw());
      }
    }
  });

  it("passes a distinct signing key, and no signing key at all", () => {
    const paying = PrivateKey.generateED25519();
    expect(() => assertSigningKeyNotPayingKey(paying, { SIGNING_PRIVATE_KEY: PrivateKey.generateED25519().toStringDer() })).not.toThrow();
    expect(() => assertSigningKeyNotPayingKey(paying, { SIGNING_PRIVATE_KEY: " " })).not.toThrow();
    expect(() => assertSigningKeyNotPayingKey(paying, {})).not.toThrow();
  });

  it("refuses a malformed signing key rather than skip the check", () => {
    expect(() => assertSigningKeyNotPayingKey(PrivateKey.generateED25519(), { SIGNING_PRIVATE_KEY: "nope" })).toThrow(/SIGNING_PRIVATE_KEY must be/);
  });
});
