// Hosting is an off-chain cost billed monthly by card. It is pro-rated to one
// ledger row per UTC day (monthly x 12 / 365), carrying the invoice line as its
// evidence, so the books show it as it accrues. Each day is written once.

import type { HederaNetwork, HostingConfig } from "./config.js";
import type { Db } from "./db.js";
import { formatUsd, recordLedgerRow } from "./ledger.js";

const DAY_MS = 86_400_000;
/** Accrue at most this many days back, however old the start date. */
export const MAX_ACCRUAL_DAYS = 366;

export const dailyHostingUsdMicro = (h: HostingConfig) => Math.round((h.usdMicroPerMonth * 12) / 365);

/** Writes any missing daily rows from the start date through today (UTC). Returns how many were written. */
export function accrueHosting(db: Db, h: HostingConfig, network: HederaNetwork, now: Date = new Date()): number {
  const daily = dailyHostingUsdMicro(h);
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
  const first = Math.max(Date.parse(`${h.startDate}T00:00:00.000Z`), today - (MAX_ACCRUAL_DAYS - 1) * DAY_MS);
  let written = 0;
  for (let t = first; t <= today; t += DAY_MS) {
    const day = new Date(t).toISOString().slice(0, 10);
    const wrote = recordLedgerRow(db, {
      network,
      kind: "cost",
      direction: "out",
      counterparty: h.provider,
      amountAtomic: String(daily),
      asset: "USD",
      usdMicro: daily,
      purpose: "hosting, pro-rated per day",
      evidence: { invoiceLine: h.invoiceLine, day, usdPerMonth: formatUsd(h.usdMicroPerMonth), proration: "monthly x 12 / 365" },
      dedupeKey: `hosting:${day}`,
      at: `${day}T00:00:00.000Z`,
    });
    if (wrote) written++;
  }
  return written;
}
