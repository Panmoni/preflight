// Parses a Hedera private key from env text. Keys are read from env only and never logged.

import { PrivateKey } from "@x402/hedera";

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
