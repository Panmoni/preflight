// Every outbound spend goes through spendWithCap: debit the hourly cap with the
// worst-case cost, make the call, then write the cost ledger row for what was
// actually billed. A billed cost over the reserve is debited too; if the cap
// cannot take it, that is logged as spend_over_reserve_uncapped.
//
// A refused debit throws SpendCapExceeded before the call, so no money moves.
// A debit is never refunded: a call that fails after its debit still counts
// toward the hour. The debit commits on its own before the call (spendCap
// refuses to run inside a transaction), so a later failure cannot undo it.
//
// A debited call that books no row is logged for manual repair: spend_unbooked
// when the call threw or reported no usage, cost_row_failed when the row could
// not be built or written, cost_row_duplicate when the ledger already held its key.

import { randomUUID } from "node:crypto";
import type { HederaNetwork } from "./config.js";
import type { Db } from "./db.js";
import { recordLedgerRow, type LedgerEntry } from "./ledger.js";
import { SpendCapExceeded, type SpendCap } from "./spendCap.js";

export interface Spend<T> {
  /** Worst-case cost in micro-USD, reserved on the cap before the call. */
  reserveUsdMicro: number;
  purpose: string;
  /** The outbound call. Never runs when the debit is refused. */
  call: () => Promise<T>;
  /** The cost row for what the call billed, or null when it reported no usage. */
  costRow: (result: T) => LedgerEntry | null;
}

export const errorText = (err: unknown): string => (err instanceof Error ? (err.stack ?? String(err)) : String(err));

const log = (level: "warn" | "error", fields: Record<string, unknown>) =>
  console.error(JSON.stringify({ at: new Date().toISOString(), level, ...fields }));

export async function spendWithCap<T>(db: Db, cap: SpendCap, spend: Spend<T>): Promise<T> {
  const { purpose, reserveUsdMicro } = spend;
  cap.debit(reserveUsdMicro, purpose);
  let result: T;
  try {
    result = await spend.call();
  } catch (err) {
    // The provider may have billed a call that then failed; nothing is booked for it.
    log("error", { event: "spend_unbooked", stage: "call_threw", purpose, reserveUsdMicro, error: errorText(err) });
    throw err;
  }
  // The money has moved and the caller holds what it bought, so the call still
  // succeeds whatever happens to its row. Each failure is logged so the books can be repaired.
  let entry: LedgerEntry | null = null;
  try {
    entry = spend.costRow(result);
    if (!entry) {
      // The call may still have been billed.
      log("warn", { event: "spend_unbooked", stage: "no_usage", purpose, reserveUsdMicro });
      return result;
    }
    // The overage counts toward the hour whether or not its row is written.
    if (entry.usdMicro > reserveUsdMicro) debitOverage(cap, purpose, reserveUsdMicro, entry.usdMicro);
    if (!recordLedgerRow(db, entry)) log("error", { event: "cost_row_duplicate", purpose, reserveUsdMicro, entry });
  } catch (err) {
    log("error", { event: "cost_row_failed", stage: entry ? "record" : "build", purpose, reserveUsdMicro, entry, error: errorText(err) });
  }
  return result;
}

/** Debit a billed cost over the reserve. When the cap cannot take it all, take what remains and log the rest. */
function debitOverage(cap: SpendCap, purpose: string, reserveUsdMicro: number, usdMicro: number): void {
  const excess = usdMicro - reserveUsdMicro;
  try {
    cap.debit(excess, `${purpose} (over reserve)`);
    return;
  } catch (err) {
    let absorbed = 0;
    if (err instanceof SpendCapExceeded && err.remainingUsdMicro > 0) {
      try {
        cap.debit(err.remainingUsdMicro, `${purpose} (over reserve, partial)`);
        absorbed = err.remainingUsdMicro;
      } catch {
        // Logged below with nothing absorbed.
      }
    }
    log("error", { event: "spend_over_reserve_uncapped", purpose, reserveUsdMicro, usdMicro, absorbedUsdMicro: absorbed, uncappedUsdMicro: excess - absorbed, error: errorText(err) });
  }
}

/** A metered model's list price, in USD per million tokens. */
export interface TokenPrice {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

/** Cost of a call in micro-USD, rounded up. USD per million tokens equals micro-USD per token. */
export function inferenceCostUsdMicro(price: TokenPrice, inputTokens: number, outputTokens: number): number {
  return Math.ceil(inputTokens * price.inputPerMillionUsd + outputTokens * price.outputPerMillionUsd);
}

export interface InferenceUsage {
  provider: string;
  model: string;
  /** The provider's request ID; null when the response carried none. */
  requestId: string | null;
  inputTokens: number;
  outputTokens: number;
}

/**
 * The off-chain cost row for one inference call, with its usage as evidence.
 * estimatedUsdMicro books that amount instead of the priced tokens, for a call
 * whose reported token counts cannot be trusted; the evidence marks it estimated.
 */
export function inferenceCostRow(
  usage: InferenceUsage,
  price: TokenPrice,
  purpose: string,
  network: HederaNetwork,
  opts: { estimatedUsdMicro?: number } = {},
): LedgerEntry {
  // Without a provider request ID the row must not pass off a made-up ID as the provider's.
  const requestId = typeof usage.requestId === "string" && usage.requestId !== "" ? usage.requestId : `unreported-${randomUUID()}`;
  const estimated = opts.estimatedUsdMicro !== undefined;
  const usdMicro = opts.estimatedUsdMicro ?? inferenceCostUsdMicro(price, usage.inputTokens, usage.outputTokens);
  return {
    network,
    kind: "cost",
    direction: "out",
    counterparty: usage.provider,
    amountAtomic: String(usdMicro),
    asset: "USD",
    usdMicro,
    purpose: `${purpose} (${usage.model})`,
    evidence: { provider: usage.provider, requestId, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, ...(estimated && { estimated: true }) },
    // No write is ever retried, so the key only has to be unique. Keying on the
    // provider's request ID could only ever drop a real spend on a collision.
    dedupeKey: `inference:${randomUUID()}`,
  };
}
