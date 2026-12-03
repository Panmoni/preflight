// Buys x402 data from Hedera-settled sellers with the agent's own account (R4).
//
// One purchase, in order:
//   1. Call the seller unpaid and read its 402 terms.
//   2. Pick the exact-scheme USDC term on the agent's network. USDC has six decimals,
//      so its atomic amount is the cost in micro-USD with no price lookup. Refuse a
//      price above the per-purchase maximum.
//   3. Debit the hourly spend cap (R25). It throws, and nothing is signed, when the
//      cost does not fit. The debit is never refunded, even if the buy then fails.
//   4. Sign the transfer and call again with it.
//   5. Book the settled transaction as a cost row in the ledger, before parsing the
//      body: the money moved whether or not the data is usable.
//
// Data delivered without a settle receipt is returned but cannot be booked, since
// an on-chain row needs its transaction ID. It is logged as x402_purchase_unbooked
// with everything needed to book it by hand from HashScan.

import { x402Client, x402HTTPClient } from "@x402/core/client";
import type { PaymentRequirements, SettleResponse } from "@x402/core/types";
import { createClientHederaSigner, HEDERA_MAINNET_USDC, HEDERA_TESTNET_USDC, type PrivateKey } from "@x402/hedera";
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

export type PurchaseStage = "terms" | "price" | "deliver";

/** A buy that was refused or failed. Stage "deliver" means the debit was spent. */
export class PurchaseError extends Error {
  constructor(
    readonly productId: string,
    readonly stage: PurchaseStage,
    message: string,
  ) {
    super(`${productId}: ${message}`);
    this.name = "PurchaseError";
  }
}

export interface Purchase {
  data: unknown;
  costUsdMicro: number;
  /** Null only when the seller delivered without a settle receipt. */
  txId: string | null;
  hashscanUrl: string | null;
  /** True when this call wrote the cost row. */
  booked: boolean;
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

/** The x402 HTTP client that signs with the agent's key. The library's own cap backs up the buyer's. */
export function createAgentPaymentClient(network: HederaNetwork, payer: string, key: PrivateKey, maxPurchaseUsdMicro: number): x402HTTPClient {
  const signer = createClientHederaSigner(payer, key, { network });
  const client = new x402Client().register(network, new ExactHederaScheme(signer));
  client.setSpendControls({ maxAmountPerPayment: false, allowedAssets: [{ network, asset: USDC[network], maxAmountPerPayment: String(maxPurchaseUsdMicro) }] });
  return new x402HTTPClient(client);
}

export function createBuyer(deps: BuyerDeps): Buyer {
  const fetchFn = deps.fetch ?? fetch;
  if (!Number.isSafeInteger(deps.maxPurchaseUsdMicro) || deps.maxPurchaseUsdMicro <= 0) {
    throw new Error("maxPurchaseUsdMicro must be a positive integer");
  }

  async function readBody(res: Response, id: string): Promise<string> {
    const text = await res.text();
    if (text.length > MAX_BODY_CHARS) throw new PurchaseError(id, "deliver", `body over ${MAX_BODY_CHARS} characters`);
    return text;
  }

  function pickTerm(id: string, accepts: PaymentRequirements[]): { term: PaymentRequirements; costUsdMicro: number } {
    const term = accepts.find((a) => a.scheme === "exact" && a.network === deps.network && a.asset === USDC[deps.network]);
    if (!term) throw new PurchaseError(id, "terms", `no exact USDC term on ${deps.network}`);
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
      const unpaidText = await readBody(unpaid, id).catch(() => "");
      let unpaidBody: unknown;
      try {
        unpaidBody = JSON.parse(unpaidText);
      } catch {
        unpaidBody = undefined;
      }
      let required;
      try {
        required = deps.http.getPaymentRequiredResponse((h) => unpaid.headers.get(h), unpaidBody);
      } catch (err) {
        throw new PurchaseError(id, "terms", `unreadable 402 terms: ${String(err)}`);
      }
      const { term, costUsdMicro } = pickTerm(id, required.accepts);

      const purpose = `x402 data for the ${product.feeds} check: ${id} of ${subject}`;
      deps.spendCap.debit(costUsdMicro, purpose);

      const payload = await deps.http.createPaymentPayload({ ...required, accepts: [term] });
      let paid: Response;
      try {
        paid = await fetchFn(url, {
          redirect: "error",
          headers: deps.http.encodePaymentSignatureHeader(payload),
          signal: AbortSignal.timeout(PAID_TIMEOUT_MS),
        });
      } catch (err) {
        log("error", "x402_purchase_failed", { product: id, subject, url, costUsdMicro, error: String(err) });
        throw new PurchaseError(id, "deliver", `paid call failed: ${String(err)}`);
      }
      if (paid.status !== 200) {
        // A seller that refuses the payment answers 402 again, with the reason in its terms.
        let reason: string | undefined;
        try {
          reason = deps.http.getPaymentRequiredResponse((h) => paid.headers.get(h)).error;
        } catch {
          reason = undefined;
        }
        log("error", "x402_purchase_failed", { product: id, subject, url, costUsdMicro, status: paid.status, reason });
        throw new PurchaseError(id, "deliver", `paid call returned ${paid.status}${reason ? `: ${reason}` : ""}`);
      }

      let settle: SettleResponse | null;
      try {
        settle = deps.http.getPaymentSettleResponse((h) => paid.headers.get(h));
      } catch {
        settle = null;
      }
      if (settle && !settle.success) {
        log("error", "x402_purchase_failed", { product: id, subject, url, costUsdMicro, settle });
        throw new PurchaseError(id, "deliver", `settle failed: ${settle.errorReason ?? "unknown reason"}`);
      }

      const txId = settle?.transaction || null;
      let booked = false;
      if (txId) {
        const entry: LedgerEntry = {
          kind: "cost",
          direction: "out",
          counterparty: term.payTo,
          amountAtomic: term.amount,
          asset: term.asset,
          usdMicro: costUsdMicro,
          purpose,
          txId,
          evidence: { product: id, seller: product.seller, feeds: product.feeds, subject, url, payer: deps.payer },
          dedupeKey: `x402-buy:${txId}`,
        };
        try {
          booked = recordLedgerRow(deps.db, entry);
        } catch (err) {
          log("error", "x402_purchase_unbooked", { ...entry, error: String(err) });
        }
      } else {
        log("error", "x402_purchase_unbooked", { product: id, subject, url, costUsdMicro, payTo: term.payTo, payer: deps.payer, reason: "no settle receipt" });
      }
      log("info", "x402_purchase", { product: id, subject, costUsdMicro, txId, booked });

      const text = await readBody(paid, id);
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        throw new PurchaseError(id, "deliver", "paid-for body is not JSON");
      }
      return { data, costUsdMicro, txId, hashscanUrl: txId ? hashscanUrl(deps.network, txId) : null, booked };
    },
  };
}
