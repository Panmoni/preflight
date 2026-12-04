// Hourly spend cap (R25). Every outbound spend must debit the current hour's window
// before any money moves (the x402 buyer in buyer.ts calls debit() before it signs;
// LLM calls debit through spendWithCap in src/spend.ts),
// with one conditional UPDATE:
//
//   UPDATE spend_cap SET spent = spent + cost WHERE window = ? AND cap - spent >= cost
//
// remaining = cap - spent, so this is "remaining >= cost". SQLite runs the check
// and the write as one statement under its write lock, so two connections can
// never both pass the check on the same remaining amount. Zero rows updated means
// the cap is reached: the debit throws and the spend must not happen. The table's
// CHECK (spent <= cap) is a second guard behind the WHERE.
//
// The cap is fixed when the hour's row is first written, so a changed
// SPEND_CAP_USD_PER_HOUR applies from the next hour.
//
// A caller may pass its own window instead of the hour. The Try a check demo buyer (PAN-588)
// keys a daily cap as "try:<UTC day>", a key the hourly windows can never take, so its
// spending and the agent's own outbound cap never share a row.
//
// A debit is never refunded. A purchase that fails after its debit still counts
// toward the hour, which errs toward spending less.

import type { Db } from "./db.js";

export class SpendCapExceeded extends Error {
  constructor(
    readonly windowStart: string,
    readonly costUsdMicro: number,
    readonly remainingUsdMicro: number,
  ) {
    super(`spend cap reached for the window from ${windowStart}: cost ${costUsdMicro} micro-USD, remaining ${remainingUsdMicro}`);
    this.name = "SpendCapExceeded";
  }
}

/** Start of the UTC hour containing `at`, as an ISO string. */
export function hourWindow(at: Date): string {
  const d = new Date(at);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

export interface SpendCapStatus {
  windowStart: string;
  capUsdMicro: number;
  spentUsdMicro: number;
  remainingUsdMicro: number;
}

export interface SpendCap {
  /** Reserve `costUsdMicro` from this hour's cap. Throws SpendCapExceeded, and spends nothing, when it does not fit. */
  debit(costUsdMicro: number, purpose: string): void;
  status(): SpendCapStatus;
}

export function createSpendCap(
  db: Db,
  capUsdMicro: number,
  now: () => Date = () => new Date(),
  windowOf: (at: Date) => string = hourWindow,
): SpendCap {
  if (!Number.isSafeInteger(capUsdMicro) || capUsdMicro < 0) throw new Error("spend cap must be a non-negative integer micro-USD");
  const ensureWindow = db.prepare("INSERT OR IGNORE INTO spend_cap (window_start, cap_usd_micro) VALUES (?, ?)");
  const debit = db.prepare(
    `UPDATE spend_cap SET spent_usd_micro = spent_usd_micro + ?
     WHERE window_start = ? AND cap_usd_micro - spent_usd_micro >= ?`,
  );
  const read = db.prepare("SELECT cap_usd_micro, spent_usd_micro FROM spend_cap WHERE window_start = ?");

  function statusFor(windowStart: string): SpendCapStatus {
    const row = read.get(windowStart) as { cap_usd_micro: number; spent_usd_micro: number } | undefined;
    const cap = row?.cap_usd_micro ?? capUsdMicro;
    const spent = row?.spent_usd_micro ?? 0;
    return { windowStart, capUsdMicro: cap, spentUsdMicro: spent, remainingUsdMicro: cap - spent };
  }

  return {
    debit(costUsdMicro, purpose) {
      // A zero or negative debit would raise the remaining amount; refuse it outright.
      if (!Number.isSafeInteger(costUsdMicro) || costUsdMicro <= 0) {
        throw new Error(`spend cap debit must be a positive integer micro-USD, got ${costUsdMicro}`);
      }
      // Inside a caller's transaction, a later rollback would refund a debit whose money
      // already moved. The debit must commit on its own, before the spend.
      if (db.isTransaction) throw new Error("spend cap debit must not run inside an open transaction");
      const windowStart = windowOf(now());
      ensureWindow.run(windowStart, capUsdMicro);
      if (debit.run(costUsdMicro, windowStart, costUsdMicro).changes === 1) {
        console.log(JSON.stringify({ at: new Date().toISOString(), level: "info", event: "spend_cap_debited", windowStart, costUsdMicro, purpose }));
        return;
      }
      const remaining = statusFor(windowStart).remainingUsdMicro;
      console.error(
        JSON.stringify({
          at: new Date().toISOString(),
          level: "error",
          event: "spend_cap_refused",
          windowStart,
          costUsdMicro,
          remainingUsdMicro: remaining,
          purpose,
        }),
      );
      throw new SpendCapExceeded(windowStart, costUsdMicro, remaining);
    },
    status: () => statusFor(windowOf(now())),
  };
}
