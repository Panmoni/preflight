// The Preflight client: one paid x402 call per check, signed by the caller's own account.
//
// A check is a POST. Preflight answers 402 with its terms; the x402 client signs a USDC
// transfer from the caller's account and sends the request again; Preflight settles and
// answers with the signed verdict. The caller pays; the facilitator pays the network fee.
//
// Once the signed transfer has left, every outcome names its transaction ID, so the caller
// can look it up on HashScan instead of paying again blind.

import { x402Client } from "@x402/core/client";
import { decodePaymentResponseHeader, decodePaymentSignatureHeader } from "@x402/core/http";
import { wrapFetchWithPayment } from "@x402/fetch";
import {
  AccountId,
  type ClientHederaSigner,
  type ExactHederaPayloadV2,
  extractTransactionFromPayload,
  HEDERA_MAINNET_USDC,
  HEDERA_TESTNET_USDC,
  inspectHederaTransaction,
} from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";

export type HederaNetwork = "hedera:testnet" | "hedera:mainnet";
export type Tier = "quick" | "standard";

export const USDC: Record<HederaNetwork, string> = {
  "hedera:testnet": HEDERA_TESTNET_USDC,
  "hedera:mainnet": HEDERA_MAINNET_USDC,
};

/**
 * Most a single check may cost, in USD, unless the caller sets its own cap. Base prices are
 * $0.005 (Quick) and $0.02 (Standard); Preflight's Lean mode and demand pricing raise them.
 */
export const DEFAULT_MAX_PAYMENT_USD = 0.05;
/** Covers the paid call: Preflight settles on chain before it answers. */
const TIMEOUT_MS = 60_000;

export interface PreflightClientOptions {
  /** Preflight's origin. Defaults to the PREFLIGHT_URL environment variable. */
  baseUrl?: string;
  network: HederaNetwork;
  /** Signs the USDC transfer from the paying account. It must sign for `network`. */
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

/** The payment for one check. */
export interface Payment {
  /** The Hedera transaction the caller signed. */
  transaction: string;
  /**
   * true: Preflight's receipt says this transaction settled. false: its receipt says it did not.
   * null: no readable receipt, so look the transaction up on HashScan.
   */
  settled: boolean | null;
}

/** A verdict as Preflight signed it, plus the payment that bought it. */
export interface CheckResult {
  checkId: string;
  check: "token" | "address";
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
  /** The token checked (token check). */
  token?: { id: string; name: string | null; symbol: string | null };
  /** The account checked (address check). */
  account?: { id: string | null; evmAddress: string | null };
  checkedAt: string;
  /** Ed25519 signature over the result without its `signature` and `payment` fields. */
  signature: Signature;
  payment?: Payment;
  [field: string]: unknown;
}

/**
 * The check did not return a verdict. `paymentTx` is set when a signed payment had already
 * been sent: Preflight's x402 middleware settles only a successful answer, so an error answer
 * should leave it unsettled, but a timeout or a lost answer may not. Look it up before paying again.
 */
export class PreflightError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: unknown,
    readonly paymentTx?: string,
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

const ACCOUNT_ID = /^\d+\.\d+\.\d+$/;
const canonical = (id: string) => AccountId.fromString(id).toString();

/**
 * Wraps a signer so it refuses terms that make the payer pay the network fee. A transfer
 * whose transaction ID names the payer needs no other signature, so anyone holding it could
 * submit it and charge the fee to the payer. The SDK reads "5005", "0.0.05005" and
 * "0.0.5005-abcde" all as 0.0.5005, so only plain shard.realm.num is accepted and both sides
 * are compared in canonical form. Only the plain transfer path is passed through.
 */
export function guardFeePayer(signer: ClientHederaSigner): ClientHederaSigner {
  const payer = canonical(signer.accountId);
  return {
    accountId: signer.accountId,
    createPartiallySignedTransferTransaction: async (requirements) => {
      const feePayer = requirements.extra?.feePayer;
      if (typeof feePayer !== "string" || !ACCOUNT_ID.test(feePayer)) throw new Error("Preflight's terms name no valid fee payer");
      if (canonical(feePayer) === payer) throw new Error(`Preflight's terms make the payer ${payer} pay the network fee`);
      return signer.createPartiallySignedTransferTransaction(requirements);
    },
  };
}

/** The Hedera transaction ID inside a PAYMENT-SIGNATURE header. */
function signedTxId(header: string): string {
  const payload = decodePaymentSignatureHeader(header);
  return inspectHederaTransaction(extractTransactionFromPayload(payload.payload as unknown as ExactHederaPayloadV2)).transactionId;
}

/** `0.0.1@1700000000.5` and `0.0.1-1700000000-000000005` name the same transaction. */
function txKey(txId: string): string {
  const m = /^(\d+\.\d+\.\d+)[@-](\d+)[.-](\d+)$/.exec(txId.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]!.padStart(9, "0")}` : txId.trim();
}

function settledBy(header: string | null, tx: string): boolean | null {
  if (!header) return null;
  try {
    const receipt = decodePaymentResponseHeader(header);
    if (!receipt.success) return false;
    return txKey(receipt.transaction) === txKey(tx) ? true : null;
  } catch {
    return null;
  }
}

const isResult = (v: unknown): v is CheckResult => {
  const r = v as Partial<CheckResult> | null;
  return typeof r === "object" && r !== null && typeof r.verdict === "string" && typeof r.score === "number" && Array.isArray(r.reasons);
};

export function createPreflightClient(options: PreflightClientOptions): PreflightClient {
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const { network } = options;
  const maxUsd = options.maxPaymentUsd ?? DEFAULT_MAX_PAYMENT_USD;
  // USDC has 6 decimals: one atomic unit is one micro-USD.
  const maxAtomic = Math.round(maxUsd * 1_000_000);
  if (!Number.isFinite(maxUsd) || !Number.isSafeInteger(maxAtomic) || maxAtomic < 1) {
    throw new Error("maxPaymentUsd must be a finite amount of at least $0.000001");
  }

  const x402 = new x402Client().register(network, new ExactHederaScheme(guardFeePayer(options.signer)));
  // Only USDC on this network, and never more than the cap per check.
  x402.setSpendControls({ maxAmountPerPayment: false, allowedAssets: [{ network, asset: USDC[network], maxAmountPerPayment: String(maxAtomic) }] });
  const baseFetch = options.fetch ?? fetch;

  async function post(path: string, body: Record<string, unknown>): Promise<CheckResult> {
    // The ID of the signed transfer, once it has been sent.
    let paymentTx: string | undefined;
    const recordingFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const header = req.headers.get("payment-signature");
      if (header) paymentTx = signedTxId(header);
      return baseFetch(req);
    }) as typeof fetch;

    const paidAt = (detail: string) => (paymentTx ? `${detail} Payment ${paymentTx} was sent; look it up on HashScan before paying again.` : detail);
    let res: Response;
    let json: unknown;
    try {
      res = await wrapFetchWithPayment(recordingFetch, x402)(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        // A redirect would carry the signed payment to another host.
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      json = await res.json().catch(() => null);
    } catch (err) {
      throw new PreflightError(0, "request_failed", paidAt(err instanceof Error ? err.message : String(err)), null, paymentTx);
    }
    const fields = json as { error?: unknown; message?: unknown } | null;
    if (!res.ok) {
      const code = typeof fields?.error === "string" ? fields.error : `http_${res.status}`;
      const message = typeof fields?.message === "string" ? fields.message : `Preflight answered HTTP ${res.status}`;
      throw new PreflightError(res.status, code, paidAt(message), json, paymentTx);
    }
    if (!isResult(json)) throw new PreflightError(res.status, "malformed_result", paidAt("Preflight's answer is not a check result."), json, paymentTx);
    const payment = paymentTx ? { transaction: paymentTx, settled: settledBy(res.headers.get("payment-response"), paymentTx) } : undefined;
    return { ...json, payment };
  }

  return {
    checkToken: ({ tokenId, tier = "quick" }) => post("/v1/check/token", { tokenId, tier }),
    checkAddress: ({ address, tier = "quick" }) => post("/v1/check/address", { address, tier }),
  };
}

/** One line a person or a model can read. */
export function summarize(subject: string, r: CheckResult): string {
  const paid = r.payment ? ` Paid in ${r.payment.transaction}${r.payment.settled === true ? "" : " (settlement not confirmed)"}.` : "";
  return `Preflight ${r.check} check on ${subject}: ${r.verdict} (risk ${r.score}/100, ${r.confidence} confidence). ${r.reasons.join(" ")}${paid}`.trim();
}
