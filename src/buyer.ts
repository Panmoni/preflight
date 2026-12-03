// Buys x402 data from Hedera-settled sellers with the agent's own account (R4).
//
// One purchase, in order:
//   1. Call the seller unpaid and read its 402 terms.
//   2. Pick the exact-scheme USDC term on the agent's network, paid to the product's
//      pinned payee. USDC has six decimals, so its atomic amount is the cost in
//      micro-USD with no price lookup. Refuse a price above the per-purchase maximum.
//   3. Debit the hourly spend cap (R25). It throws, and nothing is signed, when the
//      cost does not fit. The debit is never refunded, even if the buy then fails.
//   4. Sign the transfer and read back what was signed: its Hedera transaction ID and
//      its USDC transfer. The ID is logged before the transfer leaves, so every later
//      outcome, even a timeout, can be looked up on HashScan.
//   5. Call again with the signed transfer.
//   6. Book the cost row from what the agent signed, never from the seller's claims,
//      once the seller's settle receipt names that same transaction. The row is written
//      before the body is parsed: the money moved whether or not the data is usable.
//
// Every outcome after the signed transfer is sent that leaves no cost row (a timeout,
// a refusal, a failed or missing receipt, a receipt for another transaction, a failed
// write) is logged as x402_purchase_unbooked with the signed transaction ID: it may
// have settled. Delivered data comes back with booked: false and the reason.
//
// Booking trusts the seller's receipt that the transaction settled; the mirror node is
// not checked yet, so a lying seller can make the books overstate a cost, never hide one.
//
// The public ledger row names the product and the check it feeds, never the token or
// account looked up: that would publish what a paying customer asked about.

import { x402Client, x402HTTPClient } from "@x402/core/client";
import type { PaymentPayload, PaymentRequired, PaymentRequirements, SettleResponse } from "@x402/core/types";
import {
  createClientHederaSigner,
  type ExactHederaPayloadV2,
  extractTransactionFromPayload,
  HEDERA_MAINNET_USDC,
  HEDERA_TESTNET_USDC,
  inspectHederaTransaction,
  type PrivateKey,
} from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import type { HederaNetwork } from "./config.js";
import type { Db } from "./db.js";
import { hashscanUrl, type LedgerEntry, recordLedgerRow } from "./ledger.js";
import type { DataProduct } from "./sellers.js";
import type { SpendCap } from "./spendCap.js";

export const USDC: Record<HederaNetwork, string> = {
  "hedera:testnet": HEDERA_TESTNET_USDC,
  "hedera:mainnet": HEDERA_MAINNET_USDC,
};

/** Largest response body read from a seller. */
const MAX_BODY_CHARS = 1_000_000;
const UNPAID_TIMEOUT_MS = 15_000;
/** Longer than the unpaid call: the seller settles on chain before it answers. */
const PAID_TIMEOUT_MS = 60_000;

/**
 * Where a buy stopped. "terms" and "price" stop before the debit. "pay" stops after
 * the debit but before anything is sent. "deliver" means a signed transfer was sent
 * and may have settled: look up `txId` on HashScan.
 */
export type PurchaseStage = "terms" | "price" | "pay" | "deliver";

export class PurchaseError extends Error {
  constructor(
    readonly productId: string,
    readonly stage: PurchaseStage,
    message: string,
    /** The signed transaction, once one exists. */
    readonly txId?: string,
    /** True when the cost row was written before the failure. */
    readonly booked = false,
  ) {
    super(`${productId}: ${message}`);
    this.name = "PurchaseError";
  }
}

export interface Purchase {
  data: unknown;
  costUsdMicro: number;
  /** The transaction the agent signed. */
  txId: string;
  hashscanUrl: string;
  /** True when the ledger holds the cost row. False means the cost must be booked by hand. */
  booked: boolean;
  /** Why the cost is not booked, when it is not. */
  unbookedReason?: string;
}

export interface BuyerDeps {
  db: Db;
  spendCap: SpendCap;
  network: HederaNetwork;
  /** The agent's own account, which pays. */
  payer: string;
  http: x402HTTPClient;
  maxPurchaseUsdMicro: number;
  fetch?: typeof fetch;
}

export interface Buyer {
  /** Buys one product for one subject (a token or account ID). */
  buy(product: DataProduct, subject: string): Promise<Purchase>;
}

const log = (level: "info" | "error", event: string, fields: Record<string, unknown>) =>
  (level === "error" ? console.error : console.log)(JSON.stringify({ at: new Date().toISOString(), level, event, ...fields }));

/** The x402 HTTP client that signs with the agent's key. The library refuses a USDC payment over the cap too. */
export function createAgentPaymentClient(network: HederaNetwork, payer: string, key: PrivateKey, maxPurchaseUsdMicro: number): x402HTTPClient {
  const signer = createClientHederaSigner(payer, key, { network });
  const client = new x402Client().register(network, new ExactHederaScheme(signer));
  client.setSpendControls({ maxAmountPerPayment: false, allowedAssets: [{ network, asset: USDC[network], maxAmountPerPayment: String(maxPurchaseUsdMicro) }] });
  return new x402HTTPClient(client);
}

/** `0.0.1@1700000000.5` and `0.0.1-1700000000-000000005` name the same transaction. */
function txKey(txId: string): string {
  const m = /^(\d+\.\d+\.\d+)[@-](\d+)[.-](\d+)$/.exec(txId.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]!.padStart(9, "0")}` : txId.trim();
}

/**
 * The ID of the transaction in a signed payload, after checking it moves exactly the
 * term's amount of the term's asset from the payer to the payee and nothing else.
 */
function signedTransfer(payload: PaymentPayload, term: PaymentRequirements, payer: string): string {
  const tx = inspectHederaTransaction(extractTransactionFromPayload(payload.payload as unknown as ExactHederaPayloadV2));
  const legs = tx.tokenTransfers[term.asset] ?? [];
  const amount = BigInt(term.amount);
  // The fee payer in the transaction ID must be the facilitator the terms named, never
  // the agent: a transaction the agent's key fully signs can be submitted by anyone,
  // with the network fee charged to the agent outside the spend cap.
  const ok =
    tx.transactionIdAccountId === term.extra?.feePayer &&
    tx.transactionIdAccountId !== payer &&
    !tx.hasNonTransferOperations &&
    tx.hbarTransfers.length === 0 &&
    Object.keys(tx.tokenTransfers).length === 1 &&
    legs.length === 2 &&
    legs.some((l) => l.accountId === payer && BigInt(l.amount) === -amount) &&
    legs.some((l) => l.accountId === term.payTo && BigInt(l.amount) === amount);
  if (!ok) throw new Error("the signed transaction is not exactly the quoted transfer");
  return tx.transactionId;
}

export function createBuyer(deps: BuyerDeps): Buyer {
  const fetchFn = deps.fetch ?? fetch;
  if (!Number.isSafeInteger(deps.maxPurchaseUsdMicro) || deps.maxPurchaseUsdMicro <= 0) {
    throw new Error("maxPurchaseUsdMicro must be a positive integer");
  }

  async function readBody(res: Response): Promise<string> {
    const text = await res.text();
    if (text.length > MAX_BODY_CHARS) throw new Error(`body over ${MAX_BODY_CHARS} characters`);
    return text;
  }

  function pickTerm(product: DataProduct, accepts: PaymentRequirements[]): { term: PaymentRequirements; costUsdMicro: number } {
    const id = product.id;
    const term = accepts.find((a) => a.scheme === "exact" && a.network === deps.network && a.asset === USDC[deps.network]);
    if (!term) throw new PurchaseError(id, "terms", `no exact USDC term on ${deps.network}`);
    if (term.payTo !== product.payTo) throw new PurchaseError(id, "terms", `terms pay ${term.payTo}, not the seller's pinned ${product.payTo}`);
    const feePayer = term.extra?.feePayer;
    if (typeof feePayer !== "string" || feePayer === deps.payer) {
      throw new PurchaseError(id, "terms", `terms need a facilitator fee payer other than the agent, got ${String(feePayer)}`);
    }
    if (!/^\d+$/.test(term.amount)) throw new PurchaseError(id, "price", `price "${term.amount}" is not an atomic amount`);
    const cost = Number(term.amount);
    if (cost <= 0 || !Number.isSafeInteger(cost)) throw new PurchaseError(id, "price", `price ${term.amount} is not a positive amount`);
    if (cost > deps.maxPurchaseUsdMicro) {
      throw new PurchaseError(id, "price", `price ${cost} micro-USD is over the ${deps.maxPurchaseUsdMicro} maximum`);
    }
    return { term, costUsdMicro: cost };
  }

  return {
    async buy(product, subject) {
      const id = product.id;
      if (product.network !== deps.network) throw new PurchaseError(id, "terms", `sells on ${product.network}, the agent pays on ${deps.network}`);
      const url = product.url(subject);

      let unpaid: Response;
      try {
        unpaid = await fetchFn(url, { redirect: "error", signal: AbortSignal.timeout(UNPAID_TIMEOUT_MS) });
      } catch (err) {
        throw new PurchaseError(id, "terms", `unpaid call failed: ${String(err)}`);
      }
      if (unpaid.status !== 402) throw new PurchaseError(id, "terms", `expected 402, got ${unpaid.status}`);
      // The terms travel in the PAYMENT-REQUIRED header; the body is only a v1 fallback.
      let unpaidBody: unknown;
      try {
        unpaidBody = JSON.parse(await readBody(unpaid));
      } catch {
        unpaidBody = undefined;
      }
      let required: PaymentRequired;
      try {
        required = deps.http.getPaymentRequiredResponse((h) => unpaid.headers.get(h), unpaidBody);
      } catch (err) {
        throw new PurchaseError(id, "terms", `unreadable 402 terms: ${String(err)}`);
      }
      const { term, costUsdMicro } = pickTerm(product, required.accepts);

      const purpose = `x402 data for the ${product.feeds} check: ${id}`;
      deps.spendCap.debit(costUsdMicro, purpose);

      let headers: Record<string, string>;
      let txId: string;
      try {
        const payload = await deps.http.createPaymentPayload({ ...required, accepts: [term] });
        txId = signedTransfer(payload, term, deps.payer);
        headers = deps.http.encodePaymentSignatureHeader(payload);
      } catch (err) {
        log("error", "x402_purchase_failed", { product: id, subject, costUsdMicro, stage: "pay", error: String(err) });
        throw new PurchaseError(id, "pay", `could not sign the payment: ${String(err)}`);
      }
      const ctx = { product: id, subject, url, costUsdMicro, payTo: term.payTo, payer: deps.payer, txId, hashscan: hashscanUrl(deps.network, txId) };
      log("info", "x402_payment_signed", ctx);

      let paid: Response;
      try {
        paid = await fetchFn(url, { redirect: "error", headers, signal: AbortSignal.timeout(PAID_TIMEOUT_MS) });
      } catch (err) {
        log("error", "x402_purchase_unbooked", { ...ctx, reason: `paid call failed: ${String(err)}` });
        throw new PurchaseError(id, "deliver", `paid call failed, check ${txId} on HashScan: ${String(err)}`, txId);
      }
      if (paid.status !== 200) {
        // A seller that refuses the payment answers 402 again, with the reason in its terms.
        let reason: string | undefined;
        try {
          reason = deps.http.getPaymentRequiredResponse((h) => paid.headers.get(h)).error;
        } catch (err) {
          reason = `unreadable refusal: ${String(err)}`;
        }
        log("error", "x402_purchase_unbooked", { ...ctx, status: paid.status, reason: `paid call returned ${paid.status}: ${reason ?? "no reason"}` });
        throw new PurchaseError(id, "deliver", `paid call returned ${paid.status}${reason ? `: ${reason}` : ""}`, txId);
      }

      let settle: SettleResponse | null = null;
      let unbookedReason: string | null = null;
      try {
        settle = deps.http.getPaymentSettleResponse((h) => paid.headers.get(h));
      } catch (err) {
        unbookedReason = `no settle receipt: ${String(err)}`;
      }
      if (settle && settle.success !== true) {
        const reason = `settle failed: ${typeof settle.errorReason === "string" ? settle.errorReason : "unknown reason"}`;
        log("error", "x402_purchase_unbooked", { ...ctx, reason });
        throw new PurchaseError(id, "deliver", reason, txId);
      }
      // The receipt is seller-supplied JSON with no schema check: test every field used.
      if (settle && unbookedReason === null) {
        if (typeof settle.transaction !== "string") unbookedReason = "receipt has no transaction ID";
        else if (txKey(settle.transaction) !== txKey(txId)) {
          unbookedReason = `receipt names transaction ${settle.transaction}, not the signed ${txId}`;
        }
      }
      if (settle === null && unbookedReason === null) unbookedReason = "no settle receipt";
      // A caller's later rollback would erase a row for money that already moved.
      if (unbookedReason === null && deps.db.isTransaction) unbookedReason = "ledger write refused inside an open transaction";

      let booked = false;
      if (unbookedReason === null) {
        const entry: LedgerEntry = {
          network: deps.network,
          kind: "cost",
          direction: "out",
          counterparty: term.payTo,
          amountAtomic: term.amount,
          asset: term.asset,
          usdMicro: costUsdMicro,
          purpose,
          txId,
          evidence: {
            product: id,
            seller: product.seller,
            feeds: product.feeds,
            payer: deps.payer,
            network: deps.network,
            feePayer: term.extra?.feePayer,
            settledBy: "seller receipt",
          },
          dedupeKey: `x402-buy:${txKey(txId)}`,
        };
        try {
          // Our signed ID never repeats, so an existing row is unexpected: still booked, but say so.
          if (!recordLedgerRow(deps.db, entry)) log("error", "x402_purchase_dedupe_hit", { ...ctx, dedupeKey: entry.dedupeKey });
          booked = true;
        } catch (err) {
          unbookedReason = `ledger write failed: ${String(err)}`;
        }
      }
      if (unbookedReason !== null) log("error", "x402_purchase_unbooked", { ...ctx, reason: unbookedReason });
      log("info", "x402_purchase", { ...ctx, booked });

      let data: unknown;
      try {
        data = JSON.parse(await readBody(paid));
      } catch (err) {
        const status = booked ? `paid and booked as ${txId}` : `paid as ${txId}, NOT booked`;
        throw new PurchaseError(id, "deliver", `${status}, but the data is unusable: ${String(err)}`, txId, booked);
      }
      return { data, costUsdMicro, txId, hashscanUrl: ctx.hashscan, booked, ...(unbookedReason === null ? {} : { unbookedReason }) };
    },
  };
}
