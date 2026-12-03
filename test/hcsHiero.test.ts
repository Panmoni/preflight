import { PrivateKey } from "@hiero-ledger/sdk";
import { describe, expect, it } from "vitest";
import { createHieroPublisher, parsePrivateKey } from "../src/hcsHiero.js";
import { createSigner } from "../src/signing.js";

const ecdsa = PrivateKey.generateECDSA();
const hcs = { topicId: "0.0.9001", operatorId: "0.0.7002" };
const signingKey = PrivateKey.generateED25519();
// SIGNING_PRIVATE_KEY in its Hedera DER form; the signer reports the raw public key.
const signer = createSigner(signingKey.toStringDer(), "hedera:testnet");

describe("Hiero HCS publisher", () => {
  it("reads raw ECDSA hex and DER keys", () => {
    expect(parsePrivateKey("K", ecdsa.toStringRaw()).toStringRaw()).toBe(ecdsa.toStringRaw());
    expect(parsePrivateKey("K", ecdsa.toStringDer()).toStringRaw()).toBe(ecdsa.toStringRaw());
  });

  it("refuses a malformed key without echoing it", () => {
    let message = "";
    try {
      parsePrivateKey("HCS_OPERATOR_KEY", "not-a-key-secret123");
    } catch (err) {
      message = String(err);
    }
    expect(message).toMatch(/HCS_OPERATOR_KEY is not a DER-encoded or raw ECDSA hex private key/);
    expect(message).not.toContain("secret123");
  });

  it("builds a publisher for the configured topic without touching the network", () => {
    const env = { HCS_OPERATOR_KEY: ecdsa.toStringDer(), HCS_SUBMIT_KEY: PrivateKey.generateECDSA().toStringRaw() };
    const pub = createHieroPublisher("hedera:testnet", hcs, signer.publicKey, env);
    expect(pub.topicId).toBe("0.0.9001");
  });

  it("refuses an operator or submit key that is the response-signing key, without echoing it", () => {
    const reused = signingKey.toStringDer();
    // The same seed as raw hex parses as ECDSA, with a different public key; it is still refused.
    const rawSeed = signingKey.toStringRaw();
    for (const env of [
      { HCS_OPERATOR_KEY: reused },
      { HCS_OPERATOR_KEY: ecdsa.toStringDer(), HCS_SUBMIT_KEY: reused },
      { HCS_OPERATOR_KEY: rawSeed },
      { HCS_OPERATOR_KEY: ecdsa.toStringDer(), HCS_SUBMIT_KEY: `0x${rawSeed.toUpperCase()}` },
    ]) {
      const name = env.HCS_SUBMIT_KEY ? "HCS_SUBMIT_KEY" : "HCS_OPERATOR_KEY";
      let message = "";
      try {
        createHieroPublisher("hedera:testnet", hcs, signer.publicKey, env);
      } catch (err) {
        message = String(err);
      }
      expect(message).toContain(`${name} is the response-signing key`);
      expect(message).not.toContain(reused);
      expect(message.toLowerCase()).not.toContain(rawSeed);
    }
    // An unrelated Ed25519 operator key is fine.
    expect(() => createHieroPublisher("hedera:testnet", hcs, signer.publicKey, { HCS_OPERATOR_KEY: PrivateKey.generateED25519().toStringDer() })).not.toThrow();
  });
});
