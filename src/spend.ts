// Every outbound spend goes through spendWithCap: debit the hourly cap with the
// worst-case cost, make the call, then write the cost ledger row for what was
// actually billed.
//
// A refused debit throws SpendCapExceeded before the call, so no money moves.
// A debit is never refunded: a call that fails after its debit still counts
// toward the hour. The debit commits on its own before the call (spendCap
// refuses to run inside a transaction), so a later failure cannot undo it.

import { randomUUID } from "node:crypto";
import type { Db } from "./db.js";
import { recordLedgerRow, type LedgerEntry } from "./ledger.js";
import type { SpendCap } from "./spendCap.js";

export interface Spend<T> {
  /** Worst-case cost in micro-USD, reserved on the cap before the call. */
  reserveUsdMicro: number;
  purpose: string;
  /** The outbound call. Never runs when the debit is refused. */
  call: () => Promise<T>;
  /** The cost row for what the call billed, or null when it billed nothing. */
  costRow: (result: T) => LedgerEntry | null;
}

export async function spendWithCap<T>(db: Db, cap: SpendCap, spend: Spend<T>): Promise<T> {
  cap.debit(spend.reserveUsdMicro, spend.purpose);
  const result = await spend.call();
  let entry: LedgerEntry | null = null;
  try {
    entry = spend.costRow(result);
    if (entry) {
      if (entry.usdMicro > spend.reserveUsdMicro) {
        console.error(
          JSON.stringify({ at: new Date().toISOString(), level: "error", event: "spend_over_reserve", purpose: spend.purpose, reserveUsdMicro: spend.reserveUsdMicro, usdMicro: entry.usdMicro }),
        );
      }
      recordLedgerRow(db, entry);
    }
  } catch (err) {
    // The money has moved and the caller holds what it bought, so the call still
    // succeeds. The full row goes to the error log so the books can be repaired.
    console.error(
      JSON.stringify({ at: new Date().toISOString(), level: "error", event: "cost_row_failed", purpose: spend.purpose, entry, error: String(err) }),
    );
  }
  return result;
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

/** The off-chain cost row for one inference call, with its usage as evidence. */
export function inferenceCostRow(usage: InferenceUsage, price: TokenPrice, purpose: string): LedgerEntry {
  // Without a provider request ID the row still needs a unique key, and must not
  // pass off a made-up ID as the provider's.
  const requestId = usage.requestId ?? `unreported-${randomUUID()}`;
  const usdMicro = inferenceCostUsdMicro(price, usage.inputTokens, usage.outputTokens);
  return {
    kind: "cost",
    direction: "out",
    counterparty: usage.provider,
    amountAtomic: String(usdMicro),
    asset: "USD",
    usdMicro,
    purpose: `${purpose} (${usage.model})`,
    evidence: { provider: usage.provider, requestId, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
    dedupeKey: `inference:${usage.provider}:${requestId}`,
  };
}
