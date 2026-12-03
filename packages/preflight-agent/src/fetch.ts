// Preflight without the Agent Kit: a client that pays each check from your Hedera account.
// The key signs locally and never leaves this process.

import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { createPreflightClient, type HederaNetwork, type PreflightClient } from "./client.js";

export { type CheckResult, type HederaNetwork, type PreflightClient, PreflightError, type Tier } from "./client.js";

export interface PreflightOptions {
  /** The paying account, like 0.0.1234. It needs USDC on the same network. */
  accountId: string;
  /** DER hex, or raw 64-char hex read as ECDSA (the portal's default). A PrivateKey also works. */
  privateKey: string | PrivateKey;
  /** Default hedera:testnet. */
  network?: HederaNetwork;
  /** Preflight's origin. Defaults to the PREFLIGHT_URL environment variable. */
  baseUrl?: string;
  /** Refuse a token, address or agent check priced above this, in USD. Default $0.05. check_tx has its own cap. */
  maxPaymentUsd?: number;
  /** Refuse a Deep transaction check priced above this, in USD. Default $0.20. */
  maxDeepPaymentUsd?: number;
  fetch?: typeof fetch;
}

/** Reads a key without echoing it in any error. */
export function parsePrivateKey(text: string): PrivateKey {
  const hex = text.trim().replace(/^0x/, "");
  try {
    return /^[0-9a-fA-F]{64}$/.test(hex) ? PrivateKey.fromStringECDSA(hex) : PrivateKey.fromStringDer(hex);
  } catch {
    throw new Error("privateKey is neither raw ECDSA hex (64 chars) nor a DER key");
  }
}

export function createPreflight(options: PreflightOptions): PreflightClient {
  const network = options.network ?? "hedera:testnet";
  const key = typeof options.privateKey === "string" ? parsePrivateKey(options.privateKey) : options.privateKey;
  return createPreflightClient({
    baseUrl: options.baseUrl,
    network,
    signer: createClientHederaSigner(options.accountId, key, { network }),
    maxPaymentUsd: options.maxPaymentUsd,
    maxDeepPaymentUsd: options.maxDeepPaymentUsd,
    fetch: options.fetch,
  });
}
