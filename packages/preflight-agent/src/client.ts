// The Preflight client: one paid x402 call per check, signed by the caller's own account.
//
// A check is a POST. Preflight answers 402 with its terms; the x402 client signs a USDC
// transfer from the caller's account and sends the request again; Preflight settles and
// answers with the signed verdict. The caller pays; the facilitator pays the network fee.
//
// Once the signed transfer has left, every outcome names its transaction ID, so the caller
// can look it up on HashScan instead of paying again blind.

import { createHash } from "node:crypto";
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
  Transaction,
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
/**
 * Most a Deep transaction check may cost, in USD, unless the caller sets its own cap. At
 * Preflight's default settings the $0.10 base price, with Lean (+25%) and demand pricing
 * (+50%), comes to $0.1875; an operator who raises the uplifts gets price_above_cap instead.
 */
export const DEFAULT_MAX_DEEP_PAYMENT_USD = 0.2;
/** The largest transaction Preflight's tx check reads (its own MAX_TX_BYTES, Hedera's 6 KiB limit). */
export const MAX_TX_BYTES = 6144;
/** Covers the paid call: Preflight settles on chain before it answers. */
const TIMEOUT_MS = 60_000;

export interface PreflightClientOptions {
  /** Preflight's origin. Defaults to the PREFLIGHT_URL environment variable. */
  baseUrl?: string;
  network: HederaNetwork;
  /** Signs the USDC transfer from the paying account. It must sign for `network`. */
  signer: ClientHederaSigner;
  /** Refuse a token, address or agent check priced above this, in USD. Default $0.05. check_tx has its own cap. */
  maxPaymentUsd?: number;
  /** Refuse a Deep transaction check priced above this, in USD. Default $0.20. */
  maxDeepPaymentUsd?: number;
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
  check: "token" | "address" | "agent" | "tx";
  tier: Tier | "deep";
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
  /** The agent checked (agent check): an ERC-8004 entry or an HCS-14 UAID. */
  subject?: Record<string, unknown>;
  /** The transaction checked (tx check), with the SHA-256 of the exact unsigned bytes Preflight read. */
  transaction?: { bytesSha256: string; [field: string]: unknown };
  checkedAt: string;
  /** Ed25519 signature over the result without its `signature` and `payment` fields. */
  signature: Signature;
  payment?: Payment;
  [field: string]: unknown;
}

/** What is known about a payment that left before the check failed. */
export interface SentPayment {
  transaction: string;
  /** Preflight's receipt, as for Payment.settled. */
  settled: boolean | null;
  /** After this the transaction can no longer settle. */
  expiresAt: string;
}

/**
 * The check did not return a verdict. `payment` is set when a signed payment had already
 * been sent. Preflight's x402 middleware settles only a successful answer, so an error answer
 * should leave it unsettled, but a timeout or a lost answer may not: it can settle until
 * `payment.expiresAt`. Check it on HashScan after that, before paying again.
 */
export class PreflightError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: unknown,
    readonly payment?: SentPayment,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "PreflightError";
  }

  /** The transaction ID of the payment sent, if one was. */
  get paymentTx(): string | undefined {
    return this.payment?.transaction;
  }
}

export interface PreflightClient {
  /** Risk check on a Hedera token, such as 0.0.456858. */
  checkToken(input: { tokenId: string; tier?: Tier }): Promise<CheckResult>;
  /** Risk check on a Hedera account ID (0.0.1234) or a 0x EVM address. */
  checkAddress(input: { address: string; tier?: Tier }): Promise<CheckResult>;
  /** Identity and track-record check on another agent: an ERC-8004 agent ID (Hedera testnet) or an HCS-14 UAID. */
  checkAgent(input: ({ agentId: number; uaid?: never } | { uaid: string; agentId?: never }) & { tier?: Tier }): Promise<CheckResult>;
  /**
   * Deep check on a frozen, unsigned Hedera transaction: its bytes, or them as hex or base64
   * (the Agent Kit's RETURN_BYTES output). The result's transaction.bytesSha256 is checked
   * against these bytes; a verdict on any other bytes throws hash_mismatch, so do not sign then.
   */
  checkTx(input: { transaction: Uint8Array | string }): Promise<CheckResult>;
}

export function resolveBaseUrl(baseUrl: string | undefined): string {
  const url = baseUrl ?? process.env.PREFLIGHT_URL;
  if (!url) throw new Error("Preflight needs its URL: pass baseUrl or set PREFLIGHT_URL");
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
    throw new Error(`Preflight URL must be https (http only for localhost): ${parsed.origin}`);
  }
  return parsed.origin;
}

/**
 * Transaction bytes from raw bytes, hex (0x optional) or base64, read the way Preflight reads
 * them: a string that is valid hex is hex. Null when they are neither, empty or too large.
 */
export function parseTxBytes(input: Uint8Array | string): Uint8Array | null {
  let bytes: Uint8Array;
  if (typeof input !== "string") {
    bytes = input;
  } else {
    const s = input.trim();
    const hex = /^0x/i.test(s) ? s.slice(2) : s;
    if (/^[0-9a-fA-F]+$/.test(hex) && hex.length % 2 === 0) bytes = Buffer.from(hex, "hex");
    else if (/^[A-Za-z0-9+/]+={0,2}$/.test(s) && s.length % 4 === 0) bytes = Buffer.from(s, "base64");
    else return null;
  }
  return bytes.length > 0 && bytes.length <= MAX_TX_BYTES ? bytes : null;
}

/** Plain shard.realm.num. Longer parts would be read by the SDK as an EVM address or key alias. */
const ACCOUNT_ID = /^\d{1,10}\.\d{1,19}\.\d{1,19}$/;
const canonical = (id: string) => AccountId.fromString(id).toString();

/**
 * Wraps a signer so it refuses terms that make the payer pay the network fee. A transfer
 * whose transaction ID names the payer needs no other signature, so anyone holding it could
 * submit it and charge the fee to the payer. The SDK reads "5005", "0.0.05005" and
 * "0.0.5005-abcde" all as 0.0.5005, and an EVM address or alias as the account behind it, so
 * both sides must be plain shard.realm.num and are compared in canonical form. The signed
 * bytes are then read back, so a custom signer cannot slip anything else past the check.
 * Only the plain transfer path is passed through.
 */
export function guardFeePayer(signer: ClientHederaSigner): ClientHederaSigner {
  if (!ACCOUNT_ID.test(signer.accountId)) throw new Error("The paying account must be a plain account ID like 0.0.1234, not an EVM address or alias");
  const payer = canonical(signer.accountId);
  return {
    accountId: signer.accountId,
    createPartiallySignedTransferTransaction: async (requirements) => {
      const feePayer = requirements.extra?.feePayer;
      if (typeof feePayer !== "string" || !ACCOUNT_ID.test(feePayer)) throw new Error("Preflight's terms name no valid fee payer");
      const fee = canonical(feePayer);
      if (fee === payer) throw new Error(`Preflight's terms make the payer ${payer} pay the network fee`);
      const signed = await signer.createPartiallySignedTransferTransaction(requirements);
      const tx = inspectHederaTransaction(extractTransactionFromPayload({ transaction: signed } as ExactHederaPayloadV2));
      const assets = Object.keys(tx.tokenTransfers);
      const debit = tx.tokenTransfers[requirements.asset]?.find((e) => canonical(e.accountId) === payer);
      const plain =
        canonical(tx.transactionIdAccountId) === fee &&
        !tx.hasNonTransferOperations &&
        tx.hbarTransfers.length === 0 &&
        assets.length === 1 &&
        assets[0] === requirements.asset &&
        debit !== undefined &&
        BigInt(debit.amount) === -BigInt(requirements.amount);
      if (!plain) throw new Error("The signed payment is not the plain USDC transfer in Preflight's terms, so it was not sent");
      return signed;
    },
  };
}

/** The transaction inside a PAYMENT-SIGNATURE header, and when it stops being valid. */
function signedTx(header: string): { id: string; expiresAt: string } {
  const payload = decodePaymentSignatureHeader(header) as unknown as { payload: ExactHederaPayloadV2 };
  const bytes = extractTransactionFromPayload(payload.payload);
  const id = inspectHederaTransaction(bytes).transactionId;
  const tx = Transaction.fromBytes(Buffer.from(payload.payload.transaction, "base64"));
  const start = tx.transactionId?.validStart?.seconds?.toNumber() ?? Math.floor(Date.now() / 1000);
  return { id, expiresAt: new Date((start + tx.transactionValidDuration) * 1000).toISOString() };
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
    if (receipt.success === false) return false;
    return receipt.success === true && typeof receipt.transaction === "string" && txKey(receipt.transaction) === txKey(tx) ? true : null;
  } catch {
    return null;
  }
}

const isResult = (v: unknown): v is CheckResult => {
  const r = v as Partial<CheckResult> | null;
  return (
    typeof r === "object" &&
    r !== null &&
    typeof r.verdict === "string" &&
    typeof r.score === "number" &&
    Array.isArray(r.reasons) &&
    typeof r.signature?.value === "string" &&
    typeof r.signature?.publicKey === "string"
  );
};

const VERDICTS: readonly unknown[] = ["allow", "warn", "block"];

interface Payer {
  x402: x402Client;
  option: "maxPaymentUsd" | "maxDeepPaymentUsd";
  maxUsd: number;
}

export function createPreflightClient(options: PreflightClientOptions): PreflightClient {
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const { network } = options;
  const signer = guardFeePayer(options.signer);

  /** An x402 client that pays only USDC on this network, and never more than `maxUsd` per check. */
  const payer = (option: "maxPaymentUsd" | "maxDeepPaymentUsd", maxUsd: number): Payer => {
    // USDC has 6 decimals: one atomic unit is one micro-USD. Rounded down, so the cap is never exceeded.
    const maxAtomic = Math.floor(maxUsd * 1_000_000 + 1e-6);
    if (!Number.isFinite(maxUsd) || !Number.isSafeInteger(maxAtomic) || maxAtomic < 1) {
      throw new Error(`${option} must be a finite amount of at least $0.000001`);
    }
    const x402 = new x402Client().register(network, new ExactHederaScheme(signer));
    x402.setSpendControls({ maxAmountPerPayment: false, allowedAssets: [{ network, asset: USDC[network], maxAmountPerPayment: String(maxAtomic) }] });
    return { x402, option, maxUsd };
  };
  const standard = payer("maxPaymentUsd", options.maxPaymentUsd ?? DEFAULT_MAX_PAYMENT_USD);
  const deep = payer("maxDeepPaymentUsd", options.maxDeepPaymentUsd ?? DEFAULT_MAX_DEEP_PAYMENT_USD);
  const baseFetch = options.fetch ?? fetch;

  /**
   * One paid check. `mismatch` reads a result Preflight returned and names why it must not be
   * trusted, or returns null; a named reason fails the check with that code, payment included.
   */
  async function post(
    path: string,
    body: Record<string, unknown>,
    { x402, option, maxUsd }: Payer = standard,
    mismatch?: (result: CheckResult) => { code: string; detail: string } | null,
  ): Promise<CheckResult> {
    // The signed transfer, once it has been sent.
    let sent: { id: string; expiresAt: string } | undefined;
    const recordingFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const header = req.headers.get("payment-signature");
      if (header) sent = signedTx(header);
      return baseFetch(req);
    }) as typeof fetch;

    const sentPayment = (receipt: string | null): SentPayment | undefined =>
      sent ? { transaction: sent.id, settled: settledBy(receipt, sent.id), expiresAt: sent.expiresAt } : undefined;
    const fail = (status: number, code: string, detail: string, json: unknown, payment: SentPayment | undefined, cause?: unknown): PreflightError => {
      const text = detail.replace(/[.\s]*$/, ".");
      const tail = !payment
        ? " No payment was sent."
        : payment.settled === false
          ? ` Preflight's receipt says payment ${payment.transaction} did not settle, but the signed transfer can still settle until ${payment.expiresAt}; check it on HashScan after that, before paying again.`
          : payment.settled === true
            ? ` Preflight's receipt says payment ${payment.transaction} settled.`
            : ` Payment ${payment.transaction} was sent and can still settle until ${payment.expiresAt}; check it on HashScan after that, before paying again.`;
      return new PreflightError(status, code, text + tail, json, payment, { cause });
    };

    let res: Response;
    let text: string;
    try {
      res = await wrapFetchWithPayment(recordingFetch, x402)(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        // A redirect would carry the signed payment to another host.
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await res.text();
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      const detail = e.cause instanceof Error ? `${e.message}: ${e.cause.message}` : e.message;
      const code =
        e.name === "TimeoutError" || e.name === "AbortError"
          ? "timeout"
          : !sent && /spendControls/.test(e.message)
            ? "price_above_cap"
            : "request_failed";
      const why = code === "price_above_cap" ? `Preflight's price is above ${option} ($${maxUsd})` : detail;
      throw fail(0, code, why, null, sentPayment(null), err);
    }
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      // Not JSON: keep the text for the error below.
    }
    const payment = sentPayment(res.headers.get("payment-response"));
    if (!res.ok) {
      const fields = json as { error?: unknown; message?: unknown } | null;
      const code = typeof fields?.error === "string" && /^[a-z0-9_]{1,64}$/.test(fields.error) ? fields.error : `http_${res.status}`;
      const message =
        typeof fields?.message === "string" ? fields.message : typeof fields?.error === "string" ? fields.error : `Preflight answered HTTP ${res.status}`;
      throw fail(res.status, code, message, json ?? text.slice(0, 2000), payment);
    }
    if (!isResult(json)) throw fail(res.status, "malformed_result", "Preflight's answer is not a signed check result", json ?? text.slice(0, 2000), payment);
    const wrong = mismatch?.(json);
    if (wrong) {
      // Keep the refused verdict out of the error: its reasons are for other bytes or another check.
      const refused = { checkId: json.checkId, check: json.check, tier: json.tier, bytesSha256: json.transaction?.bytesSha256 ?? null };
      throw fail(res.status, wrong.code, wrong.detail, refused, payment);
    }
    return { ...json, payment: payment && { transaction: payment.transaction, settled: payment.settled } };
  }

  return {
    checkToken: ({ tokenId, tier = "quick" }) => post("/v1/check/token", { tokenId, tier }),
    checkAddress: ({ address, tier = "quick" }) => post("/v1/check/address", { address, tier }),
    checkAgent: ({ tier = "quick", ...id }) => post("/v1/check/agent", id.agentId !== undefined ? { agentId: id.agentId, tier } : { uaid: id.uaid, tier }),
    checkTx: async ({ transaction }) => {
      const bytes = parseTxBytes(transaction);
      if (!bytes) {
        const message = `transaction must be the bytes of a frozen Hedera transaction, raw or as hex or base64, at most ${MAX_TX_BYTES} bytes. No payment was sent.`;
        throw new PreflightError(0, "invalid_transaction", message, null);
      }
      const sha = createHash("sha256").update(bytes).digest("hex");
      // Sent as hex, so Preflight reads exactly the bytes hashed here.
      return post("/v1/check/tx", { transaction: Buffer.from(bytes).toString("hex"), tier: "deep" }, deep, (r) => {
        const theirs = typeof r.transaction?.bytesSha256 === "string" ? r.transaction.bytesSha256.toLowerCase() : null;
        if (r.check !== "tx" || r.tier !== "deep" || !VERDICTS.includes(r.verdict)) {
          return { code: "malformed_result", detail: `Preflight's answer is not a Deep tx verdict (check ${String(r.check)}, tier ${String(r.tier)}, verdict ${String(r.verdict)}). Do not sign on it` };
        }
        if (theirs === sha) return null;
        const covers = theirs ? `covers bytes with SHA-256 ${theirs}` : "names no transaction hash";
        return { code: "hash_mismatch", detail: `Preflight's verdict ${covers}, not this transaction's bytes (SHA-256 ${sha}). Do not sign on this verdict` };
      });
    },
  };
}

/** One line a person or a model can read. */
export function summarize(subject: string, r: CheckResult): string {
  const note = { true: "", false: " (Preflight's receipt says it did not settle)", null: " (settlement not confirmed)" }[String(r.payment?.settled) as "true" | "false" | "null"];
  const paid = r.payment ? ` Paid in ${r.payment.transaction}${note}.` : "";
  return `Preflight ${r.check} check on ${subject}: ${r.verdict} (risk ${r.score}/100, ${r.confidence} confidence). ${r.reasons.join(" ")}${paid}`.trim();
}
