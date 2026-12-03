// Parses a Hedera private key from env text. Keys are read from env only and never logged.

import { PrivateKey } from "@x402/hedera";

/**
 * A DER key carries its own type; a raw 32-byte hex key (with or without 0x) is read
 * as ECDSA, the portal's default. Throws without echoing the key.
 */
export function parsePrivateKey(name: string, text: string): PrivateKey {
  const rawHex = text.trim().replace(/^0x/, "");
  try {
    return /^[0-9a-fA-F]{64}$/.test(rawHex) ? PrivateKey.fromStringECDSA(rawHex) : PrivateKey.fromStringDer(text.trim());
  } catch {
    throw new Error(`${name} is neither raw ECDSA hex (64 chars) nor a DER key`);
  }
}
