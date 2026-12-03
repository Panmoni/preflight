// The x402 payment flow: verify -> claim -> work -> settle -> respond.
//
// The @x402/express middleware verifies with the facilitator, runs the route
// handler with its response buffered, settles, then flushes the response. These
// hooks add what Preflight needs around that:
//
//   after verify   claim the payment ID in consumed_payments before any work.
//                  A replay of a settled payment skips the handler and gets the
//                  cached result; a replay of an unsettled one is refused.
//                  The per-payer rate limit runs here, after the 402.
//   handler        records its result against the claimed payment (status worked).
//   before settle  a replay reuses the stored settle response instead of
//                  settling again; a claim with no recorded result never settles.
//   after settle   marks the payment settled and stores the settle response.
//   settle failed  discards the result and marks the payment settle_failed.
//   canceled       (handler threw or failed) releases the claim; nothing was charged.

import { createHash } from "node:crypto";
import type { x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload, SettleResponse } from "@x402/core/types";
import { inspectHederaTransaction, isCryptoTransferPayload } from "@x402/hedera";
import type { Db } from "./db.js";
import type { RateLimiter } from "./rateLimit.js";

type ReadonlyPayload = Pick<PaymentPayload, "payload"> | { readonly payload: Readonly<Record<string, unknown>> };

/**
 * The payment's unique ID: its Hedera transaction ID for a crypto-transfer payment,
 * else a hash of the signed payload. Either way, the same signed payment maps to the
 * same ID, so a replay hits the unique key.
 */
export function paymentIdOf(paymentPayload: ReadonlyPayload): string {
  const inner = paymentPayload.payload;
  if (isCryptoTransferPayload(inner)) {
    try {
      return inspectHederaTransaction(inner.transaction).transactionId;
    } catch {
      // Malformed transaction: the facilitator rejects it, but never crash the hook.
    }
  }
  return `sha256:${createHash("sha256").update(JSON.stringify(inner)).digest("hex")}`;
}

interface PaymentRow {
  status: "claimed" | "worked" | "settled" | "settle_failed";
  result_json: string | null;
  settle_response_json: string | null;
}

export interface PaymentStore {
  /** Store the handler's result against a claimed payment. Throws if the payment is not claimed. */
  recordResult(paymentId: string, result: unknown): void;
  get(paymentId: string): PaymentRow | undefined;
}

export function registerPaymentHooks(
  server: x402ResourceServer,
  db: Db,
  payerLimiter: RateLimiter,
): PaymentStore {
  const getRow = db.prepare(
    "SELECT status, result_json, settle_response_json FROM consumed_payments WHERE payment_id = ?",
  );
  const claim = db.prepare(
    `INSERT INTO consumed_payments (payment_id, payer, route, network, asset, amount_atomic, status)
     VALUES (?, ?, ?, ?, ?, ?, 'claimed')`,
  );
  const markWorked = db.prepare(
    `UPDATE consumed_payments SET status = 'worked', result_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE payment_id = ? AND status = 'claimed'`,
  );
  const markSettled = db.prepare(
    `UPDATE consumed_payments SET status = 'settled', settle_response_json = ?, settle_tx = ?,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE payment_id = ? AND status = 'worked'`,
  );
  const markSettleFailed = db.prepare(
    `UPDATE consumed_payments SET status = 'settle_failed', result_json = NULL,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE payment_id = ? AND status IN ('claimed', 'worked')`,
  );
  const release = db.prepare("DELETE FROM consumed_payments WHERE payment_id = ? AND status IN ('claimed', 'worked')");

  const get = (id: string) => getRow.get(id) as PaymentRow | undefined;

  server.onAfterVerify(async (ctx) => {
    if (!ctx.result.isValid) return;
    const id = paymentIdOf(ctx.paymentPayload);
    const row = get(id);
    if (row?.status === "settled" && row.result_json !== null) {
      return {
        skipHandler: true,
        response: { contentType: "application/json", body: JSON.parse(row.result_json) },
      };
    }
    if (row) return { abort: true, reason: "payment_already_used" };

    const payer = ctx.result.payer ?? null;
    if (payer !== null && !payerLimiter.hit(payer)) return { abort: true, reason: "payer_rate_limited" };

    try {
      claim.run(
        id,
        payer,
        ctx.paymentPayload.resource?.url ?? "",
        ctx.requirements.network,
        ctx.requirements.asset,
        ctx.requirements.amount,
      );
    } catch (err) {
      if (err instanceof Error && /UNIQUE/.test(err.message)) return { abort: true, reason: "payment_already_used" };
      throw err;
    }
  });

  server.onBeforeSettle(async (ctx) => {
    const row = get(paymentIdOf(ctx.paymentPayload));
    if (row?.status === "settled" && row.settle_response_json !== null) {
      return { skip: true, result: JSON.parse(row.settle_response_json) as SettleResponse };
    }
    if (row?.status !== "worked") return { abort: true, reason: "no_result_recorded" };
  });

  server.onAfterSettle(async (ctx) => {
    if (ctx.phase === "cancel" || !ctx.result.success) return;
    markSettled.run(JSON.stringify(ctx.result), ctx.result.transaction, paymentIdOf(ctx.paymentPayload));
  });

  server.onSettleFailure(async (ctx) => {
    markSettleFailed.run(paymentIdOf(ctx.paymentPayload));
  });

  server.onVerifiedPaymentCanceled(async (ctx) => {
    release.run(paymentIdOf(ctx.paymentPayload));
  });

  return {
    get,
    recordResult(paymentId, result) {
      const { changes } = markWorked.run(JSON.stringify(result), paymentId);
      if (changes !== 1) throw new Error(`payment ${paymentId} is not in the claimed state`);
    },
  };
}
