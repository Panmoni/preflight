import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSigner, parseEd25519PrivateKey, verifySignedResult } from "../src/signing.js";

const der = generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" }).toString("hex");
const seed = der.slice(-64);

describe("signing", () => {
  it("signs a result that verifies against its public key, whatever the key order", () => {
    const signer = createSigner(der, "hedera:mainnet");
    const signed = signer.sign({ verdict: "allow", score: 0, nested: { b: 1, a: [2, 3] } });
    expect(signer.ephemeral).toBe(false);
    expect(signed.signature.publicKey).toMatch(/^[0-9a-f]{64}$/);
    const reordered = { nested: { a: [2, 3], b: 1 }, score: 0, signature: signed.signature, verdict: "allow" };
    expect(verifySignedResult(reordered, signer.publicKey)).toBe(true);
  });

  it("rejects a tampered result or a different key", () => {
    const signer = createSigner(der, "hedera:testnet");
    const signed = signer.sign({ verdict: "block", score: 90 });
    expect(verifySignedResult({ ...signed, verdict: "allow" }, signer.publicKey)).toBe(false);
    const other = createSigner(undefined, "hedera:testnet");
    expect(verifySignedResult(signed, other.publicKey)).toBe(false);
  });

  it("accepts DER hex with or without 0x, and refuses a raw 32-byte key it could misread", () => {
    const a = createSigner(der, "hedera:testnet").publicKey;
    expect(createSigner(`0x${der.toUpperCase()}`, "hedera:testnet").publicKey).toBe(a);
    expect(() => parseEd25519PrivateKey(seed)).toThrow("must be an Ed25519 key in DER hex");
  });

  it("refuses a non-Ed25519 or malformed key", () => {
    const ecdsa = generateKeyPairSync("ec", { namedCurve: "secp256k1" }).privateKey.export({ format: "der", type: "pkcs8" }).toString("hex");
    expect(() => parseEd25519PrivateKey(ecdsa)).toThrow("must be an Ed25519 key");
    expect(() => parseEd25519PrivateKey("zz")).toThrow("must be hex");
  });

  it("generates an ephemeral key on testnet only", () => {
    expect(createSigner(undefined, "hedera:testnet").ephemeral).toBe(true);
    expect(() => createSigner(undefined, "hedera:mainnet")).toThrow("SIGNING_PRIVATE_KEY must be set on mainnet");
  });
});
