// Response signing. A separate Ed25519 key, never the key that holds funds,
// signs the canonical JSON of every check result. The public key goes in the
// agent card; each signature also carries it so a buyer can match the two.

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { canonicalJson } from "./canonical.js";
import type { HederaNetwork } from "./config.js";

/** PKCS#8 DER prefix for a raw 32-byte Ed25519 seed (Hedera's "302e0201..." private key form). */
const ED25519_PKCS8_PREFIX = "302e020100300506032b657004220420";
/** SPKI DER prefix for a raw 32-byte Ed25519 public key. */
const ED25519_SPKI_PREFIX = "302a300506032b6570032100";

export interface Signature {
  alg: "ed25519";
  /** Raw 32-byte public key, hex. */
  publicKey: string;
  /** Signature over the canonical JSON of the result without its `signature` field, base64. */
  value: string;
}

export interface Signer {
  publicKey: string;
  /** True when no key was configured and one was generated for this process only. */
  ephemeral: boolean;
  sign<T extends object>(payload: T): T & { signature: Signature };
}

/**
 * Accepts DER hex only ("302e0201...", as Hedera tools print an ED25519 key). A raw 32-byte
 * hex key is refused: Hedera prints ECDSA keys in the same form, and one would be misread.
 */
export function parseEd25519PrivateKey(hex: string): KeyObject {
  const der = hex.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]+$/.test(der)) throw new Error("SIGNING_PRIVATE_KEY must be hex");
  if (!der.startsWith(ED25519_PKCS8_PREFIX) || der.length !== ED25519_PKCS8_PREFIX.length + 64) {
    throw new Error("SIGNING_PRIVATE_KEY must be an Ed25519 key in DER hex, starting 302e0201...");
  }
  return createPrivateKey({ key: Buffer.from(der, "hex"), format: "der", type: "pkcs8" });
}

/** The 32-byte Ed25519 seed of SIGNING_PRIVATE_KEY, for comparing it with other keys' secrets. */
export function ed25519Seed(hex: string): Buffer {
  const pkcs8 = parseEd25519PrivateKey(hex).export({ format: "der", type: "pkcs8" });
  return pkcs8.subarray(pkcs8.length - 32);
}

function rawPublicKeyHex(privateKey: KeyObject): string {
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  return spki.subarray(spki.length - 32).toString("hex");
}

export function createSigner(privateKeyHex: string | undefined, network: HederaNetwork): Signer {
  let key: KeyObject;
  let ephemeral = false;
  if (privateKeyHex) {
    key = parseEd25519PrivateKey(privateKeyHex);
  } else {
    if (network === "hedera:mainnet") throw new Error("SIGNING_PRIVATE_KEY must be set on mainnet");
    key = generateKeyPairSync("ed25519").privateKey;
    ephemeral = true;
  }
  const publicKey = rawPublicKeyHex(key);
  return {
    publicKey,
    ephemeral,
    sign(payload) {
      const value = sign(null, Buffer.from(canonicalJson(payload)), key).toString("base64");
      return { ...payload, signature: { alg: "ed25519", publicKey, value } };
    },
  };
}

/** Check a signed result: what a buyer runs, given the public key from the agent card. */
export function verifySignedResult(signed: { signature: Signature } & Record<string, unknown>, publicKeyHex: string): boolean {
  const { signature, ...payload } = signed;
  if (signature?.alg !== "ed25519" || signature.publicKey !== publicKeyHex) return false;
  const key = createPublicKey({ key: Buffer.from(ED25519_SPKI_PREFIX + publicKeyHex, "hex"), format: "der", type: "spki" });
  return verify(null, Buffer.from(canonicalJson(payload)), key, Buffer.from(signature.value, "base64"));
}
