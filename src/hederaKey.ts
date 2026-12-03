// Parses a Hedera private key from env text. Keys are read from env only and never logged.

import { PrivateKey } from "@x402/hedera";
import { ed25519Seed } from "./signing.js";

/**
 * Either form may carry a 0x prefix. A DER key carries its own type; a raw 32-byte hex key is read
 * as ECDSA, the portal's default. Throws without echoing the key.
 */
export function parsePrivateKey(name: string, text: string): PrivateKey {
  const rawHex = text.trim().replace(/^0x/, "");
  try {
    return /^[0-9a-fA-F]{64}$/.test(rawHex) ? PrivateKey.fromStringECDSA(rawHex) : PrivateKey.fromStringDer(rawHex);
  } catch {
    throw new Error(`${name} is neither raw ECDSA hex (64 chars) nor a DER key`);
  }
}

/**
 * Refuses an HCS key (HCS_OPERATOR_KEY, HCS_SUBMIT_KEY) that is the paying key, for the scripts
 * that hold PREFLIGHT_PRIVATE_KEY. The paying key holds the float, and an HCS key sits on the VPS
 * (Plan & Requirements, "Keys: three separate keys"; PAN-581). Keys are compared by their 32
 * secret bytes, so a seed reused under the other curve (raw hex parses as ECDSA) is still caught.
 */
export function assertHcsKeysNotPayingKey(payingKey: PrivateKey, env: NodeJS.ProcessEnv = process.env): void {
  const secret = Buffer.from(payingKey.toBytesRaw());
  for (const name of ["HCS_OPERATOR_KEY", "HCS_SUBMIT_KEY"]) {
    const text = env[name]?.trim() ?? "";
    if (text === "") continue;
    if (secret.equals(Buffer.from(parsePrivateKey(name, text).toBytesRaw()))) {
      throw new Error(`${name} is the paying key (PREFLIGHT_PRIVATE_KEY); give HCS its own key`);
    }
  }
}

/**
 * Refuses a SIGNING_PRIVATE_KEY that is the paying key, for the env that holds PREFLIGHT_PRIVATE_KEY.
 * The signing key sits on the VPS for every response; if it is also the paying key, one server
 * compromise drains the float (PAN-585). The Ed25519 seed is compared with the paying key's 32
 * secret bytes, so an ECDSA paying key whose seed was reused as an Ed25519 key is still caught.
 */
export function assertSigningKeyNotPayingKey(payingKey: PrivateKey, env: NodeJS.ProcessEnv = process.env): void {
  const text = env.SIGNING_PRIVATE_KEY?.trim() ?? "";
  if (text === "") return;
  if (ed25519Seed(text).equals(Buffer.from(payingKey.toBytesRaw()))) {
    throw new Error("SIGNING_PRIVATE_KEY is the paying key (PREFLIGHT_PRIVATE_KEY); give response signing its own key");
  }
}
