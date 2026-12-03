// The x402 payment flow: verify -> claim -> work -> settle -> respond.
//
// The @x402/express middleware verifies with the facilitator, runs the route
// handler with its response buffered, settles, then flushes the response. These
// hooks on x402ResourceServer add what Preflight needs around that:
//
//   after verify   claim the payment ID before any work (per-payer rate limit here,
//                  after the 402). A byte-identical replay of a settled payment for
//                  the same request skips the handler and gets the cached result;
//                  any other reuse of the ID is refused.
//   handler        records its result against the claim (claimed -> worked).
//   before settle  a replay reuses the stored settle response, so it never settles
//                  twice; a claim with no recorded result never settles.
//   after settle   worked -> settled, storing the settle response, only when the
//                  settle names the payment's own transaction; any other answer
//                  -> settle_failed and the settle fails closed (no result),
//                  for reconcile to check on-chain. The revenue
//                  ledger row is written in the same transaction, under a savepoint:
//                  if it fails, the settled record still commits, with a
//                  ledger_write_failed event and an error log.
//   settle failed  -> settle_failed. The result is kept but never served; the
//                  failure response (and its transaction, if one was broadcast) is
//                  stored for reconciliation.
//   canceled       the core library dispatches this when the handler threw or
//                  failed, when settle preflight failed, and when an after-verify
//                  hook aborted. Only the request that owns the claim releases it
//                  (-> released), so a refused duplicate never touches the original.
//   reconcile      a sweep reads unsure payments back from the mirror node: every
//                  settle_failed row, and claimed or worked rows past the x402
//                  timeout. A transaction that paid payTo -> settled, with its
//                  revenue row; one that failed, or can no longer land -> released.
//
// Core logs and swallows errors thrown from most hooks, so those hooks catch their
// own errors: after verify fails closed (abort), the others log at error level.
// Every transition is one transaction: the status UPDATE plus a payment_events row.

import type { SQLInputValue } from "node:sqlite";
import { AfterSettleAbortError, type x402ResourceServer } from "@x402/core/server";
import type { SettleResponse } from "@x402/core/types";
import { inspectHederaTransaction, isCryptoTransferPayload } from "@x402/hedera";
import { canonicalHash } from "./canonical.js";
import type { Db } from "./db.js";
import { type Transfer, type TxOutcome, type TxReader, txKey } from "./mirrorNode.js";
import type { RateLimiter } from "./rateLimit.js";

type Status = "claimed" | "worked" | "settled" | "settle_failed" | "released";

interface PaymentRow {
  status: Status;
  payload_sha256: string;
  request_sha256: string;
  payer: string;
  route: string;
  network: string;
  asset: string;
  amount_atomic: string;
  result_json: string | null;
  settle_response_json: string | null;
  settle_tx: string | null;
  updated_at: string;
}

/** A payment the facilitator has just settled on-chain. */
export interface SettledPayment {
  paymentId: string;
  payer: string;
  route: string;
  network: string;
  asset: string;
  amountAtomic: string;
  settleTx: string;
  /** Booked by the reconcile sweep, after the request that paid is long gone. */
  reconciled?: boolean;
}

/**
 * The x402 payment timeout: @x402/core's default maxTimeoutSeconds (`|| 300`), which the paid
 * route does not override. A claim untouched for longer has no request still waiting on it.
 */
export const X402_TIMEOUT_SECONDS = 300;
/**
 * Hedera's maximum transactionValidDuration: the network refuses a transaction whose consensus
 * would fall more than this long after its valid start (docs.hedera.com, "Transaction
 * properties"). A payer that set a shorter window only makes the sweep wait longer.
 */
const HEDERA_MAX_VALID_SECONDS = 180;
/**
 * Extra wait past that window before a missing or failed transaction is final. The latest
 * time and the lookup are two reads, possibly from two mirror backends behind one load balancer.
 */
const RELEASE_MARGIN_SECONDS = 60;

/** The valid-start second inside an SDK-form transaction ID, or null for any other ID. */
function validStartOf(txId: string): number | null {
  const m = /^\d+\.\d+\.\d+@(\d+)\.\d{1,9}$/.exec(txId);
  return m ? Number(m[1]) : null;
}

/** Net change for one account in one asset. */
function netOf(transfers: Transfer[], asset: string, account: string): bigint {
  return transfers.filter((t) => t.asset === asset && t.account === account).reduce((sum, t) => sum + t.amount, 0n);
}

type WithPayload = { readonly payload: Readonly<Record<string, unknown>> };

/**
 * The payment's unique ID: its Hedera transaction ID for a crypto-transfer payment,
 * else a canonical hash of the payload. A malformed transaction also falls back to
 * the hash; the facilitator rejects it at verify.
 */
export function paymentIdOf(paymentPayload: WithPayload): string {
  const inner = paymentPayload.payload;
  if (isCryptoTransferPayload(inner)) {
    try {
      return inspectHederaTransaction(inner.transaction).transactionId;
    } catch {
      // fall through to the hash
    }
  }
  return `sha256:${canonicalHash(inner)}`;
}

/** Hash of the route and body, so a cached result is only served for the same request. */
function requestHashOf(transportContext: unknown): { route: string; hash: string } {
  const req = (transportContext as { request?: { routePattern?: string; path?: string; adapter?: { getBody?(): unknown } } })
    ?.request;
  const route = req?.routePattern ?? req?.path ?? "";
  return { route, hash: canonicalHash({ route, body: req?.adapter?.getBody?.() ?? null }) };
}

/** A fetch failure's real reason (DNS, TLS, a refused redirect) sits in its cause. */
const causeOf = (err: unknown): string | undefined => (err instanceof Error && err.cause !== undefined ? String(err.cause) : undefined);

function log(level: "info" | "error", fields: Record<string, unknown>): void {
  const line = JSON.stringify({ at: new Date().toISOString(), level, ...fields });
  if (level === "error") console.error(line);
  else console.log(line);
}

export interface PaymentStore {
  /** Store the handler's result against a claimed payment. Throws if the payment is not claimed. */
  recordResult(paymentId: string, result: unknown): void;
  /**
   * Retry the revenue row for every settled payment that has none. A row settled on another
   * transaction goes back to settle_failed for reconcile instead. Returns how many rows it wrote.
   */
  backfillRevenue(): number;
  /** Settled payments with no revenue row yet. */
  unbookedCount(): number;
  /**
   * Payments waiting on the reconcile sweep: settle_failed, plus claimed and worked rows past
   * the x402 timeout. Their revenue is missing from the books until reconcile settles them.
   */
  unsureCount(): number;
  /**
   * Check every unsure payment against the chain and settle or release it. Returns how
   * many rows it changed. A sweep that starts while another runs does nothing.
   */
  reconcile(reader: TxReader, payTo: string, network: string): Promise<number>;
}

/**
 * `onSettled` runs inside the transaction that marks a payment settled, so its
 * writes (the revenue ledger row) commit with that transition. If it throws, only
 * its own writes roll back: the payment is still recorded as settled.
 */
export function registerPaymentHooks(
  server: x402ResourceServer,
  db: Db,
  payerLimiter: RateLimiter,
  onSettled: (p: SettledPayment) => void = () => {},
): PaymentStore {
  const getRow = db.prepare(
    `SELECT status, payload_sha256, request_sha256, payer, route, network, asset, amount_atomic, result_json,
       settle_response_json, settle_tx, updated_at
     FROM consumed_payments WHERE payment_id = ?`,
  );
  const insertClaim = db.prepare(
    `INSERT INTO consumed_payments
       (payment_id, payload_sha256, request_sha256, payer, route, network, asset, amount_atomic, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'claimed')`,
  );
  const reclaim = db.prepare(
    `UPDATE consumed_payments SET status = 'claimed', payload_sha256 = ?, request_sha256 = ?, payer = ?, route = ?,
       network = ?, asset = ?, amount_atomic = ?, result_json = NULL, settle_response_json = NULL, settle_tx = NULL,
       settle_error = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE payment_id = ? AND status = 'released'`,
  );
  const insertEvent = db.prepare(
    "INSERT INTO payment_events (payment_id, from_status, to_status, reason, detail_json) VALUES (?, ?, ?, ?, ?)",
  );

  const get = (id: string) => getRow.get(id) as PaymentRow | undefined;

  function inTransaction<T>(fn: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      db.exec("COMMIT");
      return out;
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }

  /**
   * Move a payment between states, with its history row, in one transaction. False if the row is not in `from`.
   * `alsoInTx` runs inside the same transaction, after the update. With `unchangedSince`, the row
   * must also still carry that updated_at, so a row read before an await is not moved after it changed.
   */
  function transition(
    id: string,
    from: Status[],
    to: Status,
    reason: string,
    fields: Record<string, SQLInputValue> = {},
    detail: Record<string, unknown> = {},
    alsoInTx: (row: PaymentRow) => void = () => {},
    unchangedSince?: string,
  ): boolean {
    const prior = inTransaction(() => {
      const row = get(id);
      if (!row || !from.includes(row.status) || (unchangedSince !== undefined && row.updated_at !== unchangedSince)) {
        return { ok: false as const, status: row?.status ?? null };
      }
      const cols = Object.keys(fields);
      db.prepare(
        `UPDATE consumed_payments SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')${cols
          .map((c) => `, ${c} = ?`)
          .join("")} WHERE payment_id = ?`,
      ).run(to, ...cols.map((c) => fields[c]!), id);
      insertEvent.run(id, row.status, to, reason, JSON.stringify(detail));
      alsoInTx(row);
      return { ok: true as const, status: row.status };
    });
    log(prior.ok ? "info" : "error", {
      event: prior.ok ? "payment_transition" : "payment_transition_refused",
      paymentId: id,
      from: prior.status,
      to,
      reason,
    });
    return prior.ok;
  }

  /**
   * Write the revenue row inside a settling transaction. The money has moved, so a failed
   * revenue write must never undo the settled record: it rolls back to its own savepoint
   * and leaves a loud, queryable trail.
   */
  function bookRevenue(id: string, r: PaymentRow, settleTx: string, reconciled: boolean): void {
    db.exec("SAVEPOINT revenue");
    try {
      onSettled({
        paymentId: id,
        payer: r.payer,
        route: r.route,
        network: r.network,
        asset: r.asset,
        amountAtomic: r.amount_atomic,
        settleTx,
        reconciled,
      });
      db.exec("RELEASE revenue");
    } catch (err) {
      // Some SQLite faults (full disk, I/O) roll back the whole transaction; then
      // there is no savepoint to return to, and the real error must surface.
      if (!db.isTransaction) throw err;
      db.exec("ROLLBACK TO revenue");
      db.exec("RELEASE revenue");
      insertEvent.run(id, "settled", "settled", "ledger_write_failed", JSON.stringify({ error: String(err) }));
      log("error", { event: "ledger_write_failed", paymentId: id, transaction: settleTx, error: String(err) });
    }
  }

  // Payloads whose claim this process made. The same object reaches every hook of one request.
  const owned = new WeakSet<object>();

  server.onAfterVerify(async (ctx) => {
    try {
      if (!ctx.result.isValid) return;
      const id = paymentIdOf(ctx.paymentPayload);
      const payer = ctx.result.payer;
      if (!payer) {
        log("error", { event: "payment_refused", paymentId: id, reason: "payer_unknown" });
        return { abort: true, reason: "payer_unknown" };
      }
      const payloadHash = canonicalHash(ctx.paymentPayload.payload);
      const request = requestHashOf(ctx.transportContext);

      const existing = get(id);
      if (existing?.status === "settled") {
        if (
          existing.payload_sha256 === payloadHash &&
          existing.request_sha256 === request.hash &&
          existing.result_json !== null
        ) {
          log("info", { event: "payment_replay_served", paymentId: id, payer });
          return {
            skipHandler: true,
            response: { contentType: "application/json", body: JSON.parse(existing.result_json) },
          };
        }
        log("error", { event: "payment_refused", paymentId: id, payer, reason: "payment_already_used" });
        return { abort: true, reason: "payment_already_used" };
      }
      if (existing && existing.status !== "released") {
        log("info", { event: "payment_refused", paymentId: id, payer, reason: "payment_already_used", status: existing.status });
        return { abort: true, reason: "payment_already_used" };
      }
      if (!payerLimiter.hit(payer)) {
        log("info", { event: "payment_refused", paymentId: id, payer, reason: "payer_rate_limited" });
        return { abort: true, reason: "payer_rate_limited" };
      }

      const req = ctx.requirements;
      const params = [payloadHash, request.hash, payer, request.route, req.network, req.asset, req.amount] as const;
      const claimed = inTransaction(() => {
        const row = get(id);
        if (!row) insertClaim.run(id, ...params);
        else if (row.status !== "released" || reclaim.run(...params, id).changes !== 1) return false;
        insertEvent.run(id, row?.status ?? null, "claimed", "verified", JSON.stringify({ payer }));
        return true;
      });
      if (!claimed) {
        log("info", { event: "payment_refused", paymentId: id, payer, reason: "payment_already_used" });
        return { abort: true, reason: "payment_already_used" };
      }
      owned.add(ctx.paymentPayload);
      log("info", { event: "payment_transition", paymentId: id, payer, to: "claimed", reason: "verified" });
    } catch (err) {
      log("error", { event: "payment_claim_failed", error: String(err) });
      return { abort: true, reason: "claim_failed" };
    }
  });

  // Not wrapped: core turns a throw here into a failed settle (fail closed) on its own.
  server.onBeforeSettle(async (ctx) => {
    const id = paymentIdOf(ctx.paymentPayload);
    const row = get(id);
    if (
      row?.status === "settled" &&
      row.settle_response_json !== null &&
      row.payload_sha256 === canonicalHash(ctx.paymentPayload.payload)
    ) {
      return { skip: true, result: JSON.parse(row.settle_response_json) as SettleResponse };
    }
    if (row?.status !== "worked" || !owned.has(ctx.paymentPayload)) {
      log("error", { event: "settle_refused", paymentId: id, status: row?.status ?? null, reason: "no_result_recorded" });
      return { abort: true, reason: "no_result_recorded" };
    }
  });

  server.onAfterSettle(async (ctx) => {
    try {
      if (!ctx.result.success) return;
      const id = paymentIdOf(ctx.paymentPayload);
      const row = get(id);
      const settleTx = ctx.result.transaction;
      // A replay's skipped settle still reaches this hook; the row is already settled.
      if (row?.status === "settled" && row.settle_tx !== null && txKey(row.settle_tx) === txKey(settleTx)) return;
      // The facilitator co-signs and submits the payer's signed transaction unchanged (@x402/hedera
      // settleCryptoTransfer, the only method these routes accept), so a true settle names the
      // payment ID, in SDK or mirror-node form. A match is a consistency check, not an on-chain read
      // (PAN-580 kept that default). Any other answer is no proof the money moved at all: book
      // no revenue, withhold the result like any failed settle, and leave the payment unsure for
      // reconcile to read its own transaction on-chain (a replay is served once it settles).
      if (txKey(settleTx) !== txKey(id)) {
        log("error", { event: "settle_tx_mismatch", paymentId: id, transaction: settleTx });
        transition(
          id,
          ["worked"],
          "settle_failed",
          "settle_tx_mismatch",
          {
            settle_error: `facilitator reported transaction ${settleTx}, not the payment's own`,
            settle_tx: settleTx || null,
            settle_response_json: JSON.stringify(ctx.result),
          },
          { expected: id, facilitatorReported: settleTx },
        );
        // Core fails the settle closed in place: the buyer gets a 402, not the result.
        throw new AfterSettleAbortError("settle_tx_mismatch", "the facilitator's settle named another transaction");
      }
      transition(
        id,
        ["worked"],
        "settled",
        "settled",
        { settle_response_json: JSON.stringify(ctx.result), settle_tx: id },
        {},
        (r) => bookRevenue(id, r, id, false),
      );
    } catch (err) {
      if (err instanceof AfterSettleAbortError) throw err;
      log("error", {
        event: "payment_settle_record_failed",
        paymentId: (() => {
          try {
            return paymentIdOf(ctx.paymentPayload);
          } catch {
            return null;
          }
        })(),
        transaction: ctx.result.transaction,
        error: String(err),
      });
    }
  });

  server.onSettleFailure(async (ctx) => {
    try {
      const id = paymentIdOf(ctx.paymentPayload);
      const e = ctx.error as Error & Partial<Pick<SettleResponse, "transaction" | "errorReason" | "errorMessage">>;
      const failure = {
        errorReason: e.errorReason ?? null,
        errorMessage: e.errorMessage ?? e.message,
        transaction: e.transaction || null,
      };
      transition(
        id,
        ["claimed", "worked"],
        "settle_failed",
        failure.errorReason ?? "settle_error",
        { settle_error: failure.errorMessage, settle_tx: failure.transaction, settle_response_json: JSON.stringify(failure) },
        failure,
      );
    } catch (err) {
      log("error", { event: "payment_settle_failure_record_failed", error: String(err) });
    }
  });

  server.onVerifiedPaymentCanceled(async (ctx) => {
    try {
      if (!owned.has(ctx.paymentPayload)) return;
      transition(paymentIdOf(ctx.paymentPayload), ["claimed", "worked"], "released", ctx.reason, {}, {
        error: ctx.error === undefined ? null : String(ctx.error),
        responseStatus: ctx.responseStatus ?? null,
      });
      owned.delete(ctx.paymentPayload);
    } catch (err) {
      log("error", { event: "payment_release_failed", error: String(err) });
    }
  });

  const unbookedSql = `FROM consumed_payments c WHERE c.status = 'settled'
     AND NOT EXISTS (SELECT 1 FROM ledger l WHERE l.dedupe_key = 'payment:' || c.payment_id)`;
  const unbooked = db.prepare(`SELECT payment_id, payer, route, network, asset, amount_atomic, settle_tx ${unbookedSql}`);
  const countUnbooked = db.prepare(`SELECT COUNT(*) AS n ${unbookedSql}`);
  // Payments whose outcome is unsure: a settle that reported failure (it may still have
  // landed), and claims that outlived every request that could still settle them. Age
  // counts from the last change, so a released payment reclaimed by a retry is fresh again.
  const unsureSql = `FROM consumed_payments
     WHERE status = 'settle_failed'
        OR (status IN ('claimed', 'worked') AND updated_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${X402_TIMEOUT_SECONDS} seconds'))`;
  const unsure = db.prepare(`SELECT payment_id, updated_at ${unsureSql} ORDER BY updated_at`);
  const countUnsure = db.prepare(`SELECT COUNT(*) AS n ${unsureSql}`);
  let sweeping = false;

  return {
    recordResult(paymentId, result) {
      if (!transition(paymentId, ["claimed"], "worked", "check_completed", { result_json: JSON.stringify(result) })) {
        throw new Error(`payment ${paymentId} is not in the claimed state`);
      }
    },
    backfillRevenue() {
      let written = 0;
      for (const r of unbooked.all() as Record<string, string>[]) {
        const id = r.payment_id!;
        try {
          // Only a payment's own transaction is booked. A row settled on another transaction's word
          // (before settles were checked) goes back to unsure, for reconcile to check on-chain.
          const settleTx = r.settle_tx ?? null;
          if (settleTx === null || txKey(settleTx) !== txKey(id)) {
            log("error", { event: "ledger_backfill_refused", paymentId: id, transaction: settleTx, reason: "settle_tx_unverified" });
            transition(
              id,
              ["settled"],
              "settle_failed",
              "settle_tx_unverified",
              { settle_error: `settled on transaction ${settleTx}, not the payment's own` },
              { expected: id, facilitatorReported: settleTx },
            );
            continue;
          }
          inTransaction(() => {
            onSettled({
              paymentId: id,
              payer: r.payer!,
              route: r.route!,
              network: r.network!,
              asset: r.asset!,
              amountAtomic: r.amount_atomic!,
              settleTx: r.settle_tx!,
            });
            insertEvent.run(id, "settled", "settled", "ledger_backfilled", "{}");
          });
          written++;
          log("info", { event: "ledger_backfilled", paymentId: id });
        } catch (err) {
          log("error", { event: "ledger_backfill_failed", paymentId: id, error: String(err) });
        }
      }
      return written;
    },
    unbookedCount() {
      return (countUnbooked.get() as { n: number }).n;
    },
    unsureCount() {
      return (countUnsure.get() as { n: number }).n;
    },
    async reconcile(reader, payTo, network) {
      if (sweeping) return 0;
      sweeping = true;
      let changed = 0;
      try {
        const picked = unsure.all() as { payment_id: string; updated_at: string }[];
        if (picked.length === 0) return 0;
        // The mirror node's newest consensus second, read once per sweep BEFORE any transaction
        // lookup: a transaction missing from a later lookup was then missing at this time too.
        let latest: number;
        try {
          latest = await reader.latestConsensusSeconds();
        } catch (err) {
          log("error", { event: "payment_reconcile_sweep_aborted", stage: "latest_consensus", unsure: picked.length, error: String(err), cause: causeOf(err) });
          return 0;
        }
        for (const { payment_id: id, updated_at: pickedAt } of picked) {
          let outcome: TxOutcome | undefined;
          try {
            const row = get(id);
            // Changed since it was picked (settled, released or reclaimed): no longer this sweep's.
            if (!row || row.updated_at !== pickedAt) continue;
            // This mirror node answers for one network only: a row from another one would read
            // as missing and be released as failed.
            if (row.network !== network) {
              log("error", { event: "payment_reconcile_skipped", paymentId: id, reason: "other_network", rowNetwork: row.network, network });
              continue;
            }
            // The payment ID is the payer's own signed transaction, and the facilitator submits
            // it unchanged (@x402/hedera createHederaSignAndSubmitTransaction co-signs and
            // executes those bytes). Look that up, never a transaction the facilitator named:
            // one transaction can then settle only its own payment. Claims only follow a verified
            // crypto-transfer payload, so a payment ID in any other form has nothing to look up.
            const txId = id;
            const validStart = validStartOf(txId);
            if (validStart === null) {
              // Nothing to look up, so this row would sit unsure forever: say so on every sweep.
              log("error", { event: "payment_reconcile_skipped", paymentId: id, reason: "no_transaction_id" });
              continue;
            }
            outcome = await reader.readTransaction(txId);
            const reported = row.settle_tx && row.settle_tx !== txId ? { facilitatorReported: row.settle_tx } : {};

            if (outcome.kind === "landed") {
              const amount = BigInt(row.amount_atomic);
              const toPayTo = netOf(outcome.transfers, row.asset, payTo);
              const fromPayer = netOf(outcome.transfers, row.asset, row.payer);
              // At least the price reached payTo, and the payer paid into it. The facilitator
              // accepts several funding accounts and names only the first as payer, so the
              // payer's own debit may be less than the price.
              if (toPayTo < amount || fromPayer >= 0n) {
                // A transaction ID is not proof of payment: only the agreed transfer is.
                log("error", {
                  event: "payment_reconcile_mismatch",
                  paymentId: id,
                  transaction: txId,
                  expected: { asset: row.asset, amountAtomic: row.amount_atomic, from: row.payer, to: payTo },
                  got: { toPayTo: String(toPayTo), fromPayer: String(fromPayer) },
                });
                continue;
              }
              const response: SettleResponse = { success: true, transaction: txId, network: row.network as SettleResponse["network"], payer: row.payer };
              const evidence = {
                transaction: txId,
                consensusTimestamp: outcome.consensusTimestamp,
                toPayTo: String(toPayTo),
                fromPayer: String(fromPayer),
                mirror: outcome.source,
                ...reported,
              };
              if (
                transition(
                  id,
                  [row.status],
                  "settled",
                  "reconciled_settled",
                  { settle_tx: txId, settle_response_json: JSON.stringify(response) },
                  evidence,
                  (r) => bookRevenue(id, r, txId, true),
                  row.updated_at,
                )
              ) {
                changed++;
              }
              continue;
            }

            // Missing or failed is only final once the mirror node held consensus past the last
            // moment the network would still accept the transaction: some failures (a bad
            // signature at a node) do not use up the transaction ID.
            const expiry = validStart + HEDERA_MAX_VALID_SECONDS;
            if (latest <= expiry + RELEASE_MARGIN_SECONDS) continue;
            let evidence: Record<string, unknown>;
            if (outcome.kind === "failed") {
              evidence = { transaction: txId, result: outcome.result, consensusTimestamp: outcome.consensusTimestamp, mirror: outcome.source, ...reported };
            } else {
              evidence = { transaction: txId, result: "not_found_after_expiry", validUntil: expiry, mirrorLatest: latest, mirror: outcome.source, ...reported };
            }
            if (transition(id, [row.status], "released", "reconciled_failed", {}, evidence, () => {}, row.updated_at)) changed++;
          } catch (err) {
            // A landed outcome here means the money moved but the row was not recorded.
            log("error", {
              event: outcome?.kind === "landed" ? "payment_reconcile_landed_unrecorded" : "payment_reconcile_failed",
              paymentId: id,
              outcome: outcome?.kind ?? null,
              error: String(err),
              cause: causeOf(err),
            });
          }
        }
      } finally {
        sweeping = false;
      }
      return changed;
    },
  };
}

/** A revenue row for a payment whose transaction ID does not name the payment's own transaction. */
export interface MisbookedRevenue {
  ledgerId: number;
  network: string;
  paymentId: string;
  txId: string | null;
}

/**
 * Revenue rows (dedupe key `payment:<id>`) booked on another transaction's word: rows written
 * before settles were checked against the payment's own transaction (PAN-580). Read-only.
 */
export function findMisbookedRevenue(db: Db): { examined: number; networks: string[]; misbooked: MisbookedRevenue[] } {
  const rows = db
    .prepare("SELECT id, network, dedupe_key, tx_id FROM ledger WHERE dedupe_key LIKE 'payment:%' ORDER BY id")
    .all() as { id: number; network: string; dedupe_key: string; tx_id: string | null }[];
  const misbooked = rows
    .map((r) => ({ ledgerId: r.id, network: r.network, paymentId: r.dedupe_key.slice("payment:".length), txId: r.tx_id }))
    .filter((r) => r.txId === null || txKey(r.txId) !== txKey(r.paymentId));
  return { examined: rows.length, networks: [...new Set(rows.map((r) => r.network))], misbooked };
}
