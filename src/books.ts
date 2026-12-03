// The public books (R15): what the dashboard shows, read from one instance's database.
// Pending HCS posts come from hcs.ts's outboxStatus, added by the route.
//
// Each instance serves one network, so the testnet and mainnet books come from two
// instances and the page puts them side by side. Revenue from builder-controlled
// accounts is shown apart and never counted. A paying agent is named only when it gave
// permission (BOOKS_PUBLIC_PAYERS); every other payer is counted, never named. Runway
// over the period is the policy history: each mode or price change and the runway it
// was decided on.

import type { HederaNetwork } from "./config.js";
import type { Db } from "./db.js";
import { formatUsd, hashscanUrl, readTotals, type LedgerTotals } from "./ledger.js";

export interface BooksOptions {
  network: HederaNetwork;
  /** Account ID to public name, for payers who agreed to be listed. */
  publicPayers: ReadonlyMap<string, string>;
  builderAccountIds: readonly string[];
  /** How many recent checks to list. */
  recentLimit?: number;
}

export interface BooksDay {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  outsideRevenueUsd: string;
  builderRevenueUsd: string;
  costUsd: string;
  netUsd: string;
}

export interface BooksPayer {
  name: string;
  accountId: string;
  checks: number;
  revenueUsd: string;
}

export interface BooksCheck {
  at: string;
  route: string;
  /** "token" or "address". */
  check: string | null;
  tier: string | null;
  /**
   * What was checked, and the verdict and score bought. Null unless the payer is named or a
   * builder: the settlement links each row to the payer's account in /v1/ledger, so showing
   * them for anyone else would tell the world what that payer looked into.
   */
  subject: string | null;
  verdict: string | null;
  score: number | null;
  /** The booked USD value, or null when the revenue row is not written yet. */
  priceUsd: string | null;
  /** The payer's public name, "builder", or "outside agent" when it gave no permission. */
  payer: string;
  txId: string | null;
  hashscanUrl: string | null;
}

export interface BooksPolicyEvent {
  at: string;
  mode: string;
  reason: string;
  balanceUsd: string | null;
  runwayDays: number | "unlimited" | null;
}

export interface BooksView {
  network: HederaNetwork;
  /** First and last ledger row: the span these books cover. */
  period: { from: string | null; to: string | null };
  totals: LedgerTotals;
  rowCount: number;
  daily: BooksDay[];
  payers: {
    /** Distinct outside payers, named or not. */
    outsideCount: number;
    named: BooksPayer[];
    unnamed: { count: number; checks: number; revenueUsd: string };
  };
  recentChecks: BooksCheck[];
  /** The latest mode and price changes, newest first: the runway over the period, as each was decided. */
  policyHistory: BooksPolicyEvent[];
}

export const RECENT_CHECKS = 20;
export const POLICY_HISTORY = 50;

// A field of a stored check result, or null when it is missing or the wrong type.
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" ? v : null);
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

function parseObject(json: string | null): Record<string, unknown> {
  if (json === null) return {};
  try {
    const v: unknown = JSON.parse(json);
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function readBooks(db: Db, opts: BooksOptions): BooksView {
  const builders = new Set(opts.builderAccountIds);

  // Like the ledger's own reads, every query keeps to this process's network.
  const net = opts.network;
  const span = db.prepare("SELECT MIN(created_at) AS first, MAX(created_at) AS last FROM ledger WHERE network = ?").get(net) as {
    first: string | null;
    last: string | null;
  };

  const dayRows = db
    .prepare(
      `SELECT substr(created_at, 1, 10) AS day, kind, SUM(usd_micro) AS usd
       FROM ledger WHERE network = ? AND kind <> 'internal_transfer' GROUP BY day, kind ORDER BY day`,
    )
    .all(net) as { day: string; kind: string; usd: number }[];
  const days = new Map<string, { outside: number; builder: number; cost: number }>();
  for (const r of dayRows) {
    const d = days.get(r.day) ?? { outside: 0, builder: 0, cost: 0 };
    if (r.kind === "revenue_external") d.outside += r.usd;
    else if (r.kind === "revenue_builder") d.builder += r.usd;
    else d.cost += r.usd;
    days.set(r.day, d);
  }
  const daily = [...days].map(([day, d]) => ({
    day,
    outsideRevenueUsd: formatUsd(d.outside),
    builderRevenueUsd: formatUsd(d.builder),
    costUsd: formatUsd(d.cost),
    netUsd: formatUsd(d.outside - d.cost),
  }));

  const payerRows = db
    .prepare(
      `SELECT counterparty, COUNT(*) AS n, SUM(usd_micro) AS usd
       FROM ledger WHERE network = ? AND kind = 'revenue_external' GROUP BY counterparty ORDER BY usd DESC, counterparty`,
    )
    .all(net) as { counterparty: string; n: number; usd: number }[];
  const named: BooksPayer[] = [];
  const unnamed = { count: 0, checks: 0, usd: 0 };
  for (const p of payerRows) {
    const name = opts.publicPayers.get(p.counterparty);
    if (name !== undefined) {
      named.push({ name, accountId: p.counterparty, checks: p.n, revenueUsd: formatUsd(p.usd) });
    } else {
      unnamed.count++;
      unnamed.checks += p.n;
      unnamed.usd += p.usd;
    }
  }

  // A settled payment's revenue row carries dedupe key "payment:<id>" (app.ts).
  const checkRows = db
    .prepare(
      `SELECT c.updated_at, c.route, c.payer, c.settle_tx, c.result_json, l.usd_micro, l.kind
       FROM consumed_payments c LEFT JOIN ledger l ON l.dedupe_key = 'payment:' || c.payment_id AND l.network = c.network
       WHERE c.network = ? AND c.status = 'settled' ORDER BY c.updated_at DESC, c.payment_id DESC LIMIT ?`,
    )
    .all(net, opts.recentLimit ?? RECENT_CHECKS) as {
    updated_at: string;
    route: string;
    payer: string;
    settle_tx: string | null;
    result_json: string | null;
    usd_micro: number | null;
    kind: string | null;
  }[];
  const recentChecks = checkRows.map((r): BooksCheck => {
    const result = parseObject(r.result_json);
    // The booked row's kind decides, as it does for the totals; the config only covers a row not booked yet.
    const builder = r.kind === null ? builders.has(r.payer) : r.kind === "revenue_builder";
    const name = builder ? "builder" : opts.publicPayers.get(r.payer);
    const shown = name !== undefined;
    const token = obj(result.token);
    const account = obj(result.account);
    return {
      at: r.updated_at,
      route: r.route,
      check: str(result.check),
      tier: str(result.tier),
      subject: shown ? (str(token.id) ?? str(account.id) ?? str(account.evmAddress)) : null,
      verdict: shown ? str(result.verdict) : null,
      score: shown ? num(result.score) : null,
      priceUsd: r.usd_micro === null ? null : formatUsd(r.usd_micro),
      payer: name ?? "outside agent",
      txId: r.settle_tx,
      hashscanUrl: r.settle_tx === null ? null : hashscanUrl(opts.network, r.settle_tx),
    };
  });

  const policyRows = db
    .prepare("SELECT at, mode, reason, detail_json FROM policy_events ORDER BY id DESC LIMIT ?")
    .all(POLICY_HISTORY) as { at: string; mode: string; reason: string; detail_json: string }[];
  const policyHistory = policyRows.map((r): BooksPolicyEvent => {
    const detail = parseObject(r.detail_json);
    const runway = detail.runwayDays;
    return {
      at: r.at,
      mode: r.mode,
      reason: r.reason,
      balanceUsd: str(detail.balanceUsd),
      runwayDays: typeof runway === "number" || runway === "unlimited" ? runway : null,
    };
  });

  return {
    network: opts.network,
    period: { from: span.first, to: span.last },
    ...readTotals(db, net),
    daily,
    payers: {
      outsideCount: payerRows.length,
      named,
      unnamed: { count: unnamed.count, checks: unnamed.checks, revenueUsd: formatUsd(unnamed.usd) },
    },
    recentChecks,
    policyHistory,
  };
}
