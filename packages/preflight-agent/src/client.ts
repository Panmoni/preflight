// The Preflight client: one paid x402 call per check, signed by the caller's own account.
//
// A check is a POST. Preflight answers 402 with its terms; the x402 client signs a USDC
// transfer from the caller's account and sends the request again; Preflight settles and
// answers with the signed verdict. The caller pays; the facilitator pays the network fee.

import { x402Client } from "@x402/core/client";
import { decodePaymentResponseHeader } from "@x402/core/http";
import { wrapFetchWithPayment } from "@x402/fetch";
import { type ClientHederaSigner, HEDERA_MAINNET_USDC, HEDERA_TESTNET_USDC } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";

export type HederaNetwork = "hedera:testnet" | "hedera:mainnet";
export type Tier = "quick" | "standard";

export const USDC: Record<HederaNetwork, string> = {
  "hedera:testnet": HEDERA_TESTNET_USDC,
  "hedera:mainnet": HEDERA_MAINNET_USDC,
};

/** Most a single check may cost, in USD, unless the caller sets its own cap. Standard is $0.02 today. */
export const DEFAULT_MAX_PAYMENT_USD = 0.05;
/** Covers the paid call: Preflight settles on chain before it answers. */
const TIMEOUT_MS = 60_000;

export interface PreflightClientOptions {
  /** Preflight's origin. Defaults to the PREFLIGHT_URL environment variable. */
  baseUrl?: string;
  network: HederaNetwork;
  /** Signs the USDC transfer from the paying account. */
  signer: ClientHederaSigner;
  /** Refuse any check priced above this, in USD. Default $0.05. */
  maxPaymentUsd?: number;
  fetch?: typeof fetch;
}

export interface Signature {
  alg: "ed25519";
  publicKey: string;
  value: string;
}

/** A verdict as Preflight signed it, plus the payment that bought it. */
export interface CheckResult {
  checkId: string;
  check: string;
  tier: Tier;
  network: HederaNetwork;
  verdict: "allow" | "warn" | "block";
  /** 0 is no evidence of risk, 100 the most risk. */
  score: number;
  confidence: "low" | "medium" | "high";
  reasons: string[];
  findings: Array<{ code: string; severity: "info" | "low" | "medium" | "high" | "critical" }>;
  /** Links to the data the verdict rests on. */
  evidence: string[];
  checkedAt: string;
  signature: Signature;
  /** The settled payment, from Preflight's PAYMENT-RESPONSE header. */
  payment?: { transaction: string; network: string; payer?: string };
  [field: string]: unknown;
}

/** Preflight answered with an error. A 503 or 4xx was not settled, so it cost nothing. */
export class PreflightError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
    this.name = "PreflightError";
  }
}

export interface PreflightClient {
  /** Risk check on a Hedera token, such as 0.0.456858. */
  checkToken(input: { tokenId: string; tier?: Tier }): Promise<CheckResult>;
  /** Risk check on a Hedera account ID (0.0.1234) or a 0x EVM address. */
  checkAddress(input: { address: string; tier?: Tier }): Promise<CheckResult>;
}

export function resolveBaseUrl(baseUrl: string | undefined): string {
  const url = baseUrl ?? process.env.PREFLIGHT_URL;
  if (!url) throw new Error("Preflight needs its URL: pass baseUrl or set PREFLIGHT_URL");
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
    throw new Error(`Preflight URL must be https (http only for localhost): ${url}`);
  }
  return parsed.origin;
}

/**
 * Wraps a signer so it refuses terms that make the payer pay the network fee. A transfer
 * whose transaction ID names the payer needs no other signature, so anyone holding it could
 * submit it and charge the fee to the payer.
 */
export function guardFeePayer(signer: ClientHederaSigner): ClientHederaSigner {
  return {
    ...signer,
    accountId: signer.accountId,
    createPartiallySignedTransferTransaction: async (requirements) => {
      const feePayer = requirements.extra?.feePayer;
      if (typeof feePayer !== "string") throw new Error("Preflight's terms name no fee payer");
      if (feePayer === signer.accountId) throw new Error(`Preflight's terms make the payer ${feePayer} pay the network fee`);
      return signer.createPartiallySignedTransferTransaction(requirements);
    },
  };
}

export function createPreflightClient(options: PreflightClientOptions): PreflightClient {
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const { network } = options;
  const maxUsd = options.maxPaymentUsd ?? DEFAULT_MAX_PAYMENT_USD;
  if (!(maxUsd > 0)) throw new Error("maxPaymentUsd must be above 0");
  // USDC has 6 decimals: one atomic unit is one micro-USD.
  const maxAtomic = String(Math.round(maxUsd * 1_000_000));

  const x402 = new x402Client().register(network, new ExactHederaScheme(guardFeePayer(options.signer)));
  // Only USDC on this network, and never more than the cap per check.
  x402.setSpendControls({ maxAmountPerPayment: false, allowedAssets: [{ network, asset: USDC[network], maxAmountPerPayment: maxAtomic }] });
  const paidFetch = wrapFetchWithPayment(options.fetch ?? fetch, x402);

  async function post(path: string, body: Record<string, unknown>): Promise<CheckResult> {
    const res = await paidFetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || json === null) {
      const code = typeof json?.error === "string" ? json.error : `http_${res.status}`;
      const message = typeof json?.message === "string" ? json.message : `Preflight answered HTTP ${res.status}`;
      throw new PreflightError(res.status, code, message, json);
    }
    const header = res.headers.get("payment-response");
    const settle = header ? decodePaymentResponseHeader(header) : undefined;
    const payment = settle?.success ? { transaction: settle.transaction, network: settle.network, payer: settle.payer } : undefined;
    return { ...(json as CheckResult), payment };
  }

  return {
    checkToken: ({ tokenId, tier = "quick" }) => post("/v1/check/token", { tokenId, tier }),
    checkAddress: ({ address, tier = "quick" }) => post("/v1/check/address", { address, tier }),
  };
}

/** One line a person or a model can read. */
export function summarize(subject: string, r: CheckResult): string {
  const paid = r.payment ? ` Paid in ${r.payment.transaction}.` : "";
  return `Preflight ${r.check} check on ${subject}: ${r.verdict} (risk ${r.score}/100, ${r.confidence} confidence). ${r.reasons.join(" ")}${paid}`.trim();
}
