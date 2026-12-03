// The revenue and cost ledger (R5).
//
// Four kinds of row are kept apart: revenue from outside payers, revenue from
// builder-controlled accounts (shown, never counted), costs, and internal
// transfers such as top-ups. Net is outside revenue minus costs, nothing else.
//
// On-chain rows carry their Hedera transaction ID and link to HashScan. Off-chain
// rows carry the provider's usage record instead: token counts and a request ID
// (inference), or the invoice line (hosting).
//
// Every row names its Hedera network. Each network runs as its own process with its
// own database, and a read only ever returns the caller's network.

import type { HederaNetwork } from "./config.js";
import type { Db } from "./db.js";
import { toMirrorTxId } from "./mirrorNode.js";

export type LedgerKind = "revenue_external" | "revenue_builder" | "cost" | "internal_transfer";
export type Direction = "in" | "out";

/** Off-chain usage record from a metered provider. */
export interface UsageEvidence {
  provider: string;
  requestId: string;
  inputTokens: number;
  outputTokens: number;
}

/** Off-chain cost billed by invoice. */
export interface InvoiceEvidence {
  invoiceLine: string;
}

export interface LedgerEntry {
  /** The network of the process writing the row. */
  network: HederaNetwork;
  kind: LedgerKind;
  direction: Direction;
  counterparty: string;
  /** Amount in the asset's smallest unit, as a decimal string. */
  amountAtomic: string;
  /** Hedera token ID, "HBAR", or "USD" for off-chain fiat costs. */
  asset: string;
  /** USD value at the time, in micro-USD (1 USD = 1_000_000). */
  usdMicro: number;
  purpose: string;
  /** Hedera transaction ID for an on-chain row. */
  txId?: string;
  /** Required on a row with no txId: usage or invoice evidence, or a transaction range on a cost row. Free-form extras otherwise. */
  evidence?: UsageEvidence | InvoiceEvidence | Record<string, unknown>;
  /**
   * Required, so a retried write can never book twice: rows sharing a key are written
   * once and later writes are ignored. Use the payment ID or transaction ID; where no write
   * is ever retried, a fresh UUID.
   */
  dedupeKey: string;
  /** ISO timestamp the row covers; defaults to now. */
  at?: string;
}

const isNonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

function isUsage(e: Record<string, unknown>): boolean {
  return isNonEmpty(e.provider) && isNonEmpty(e.requestId) && isCount(e.inputTokens) && isCount(e.outputTokens);
}

/** Hedera SDK transaction ID form: payer account, then valid-start seconds and nanos. */
const TX_ID = /^\d+\.\d+\.\d+@\d+\.\d+$/;
const isTxId = (v: unknown): boolean => typeof v === "string" && TX_ID.test(v);

/** A cost row that sums many on-chain transactions (a day of HCS fees) names the first and last of them. */
function isTxRange(e: Record<string, unknown>): boolean {
  return isCount(e.messages) && (e.messages as number) > 0 && isTxId(e.firstTransactionId) && isTxId(e.lastTransactionId);
}

/** The direction each kind must have; an internal transfer may go either way. */
const KIND_DIRECTION: Record<LedgerKind, Direction | null> = {
  revenue_external: "in",
  revenue_builder: "in",
  cost: "out",
  internal_transfer: null,
};

/** Throws if the entry breaks a ledger invariant. */
export function validateEntry(e: LedgerEntry): void {
  if (e.network !== "hedera:testnet" && e.network !== "hedera:mainnet") throw new Error(`ledger: unknown network ${String(e.network)}`);
  if (!Object.hasOwn(KIND_DIRECTION, e.kind)) throw new Error(`ledger: unknown kind ${String(e.kind)}`);
  if (e.direction !== "in" && e.direction !== "out") throw new Error(`ledger: unknown direction ${String(e.direction)}`);
  const want = KIND_DIRECTION[e.kind];
  if (want !== null && e.direction !== want) throw new Error(`ledger: a ${e.kind} row must be direction ${want}`);
  if (!isNonEmpty(e.counterparty)) throw new Error("ledger: counterparty is required");
  if (!/^\d+$/.test(e.amountAtomic)) throw new Error("ledger: amountAtomic must be a non-negative integer string");
  if (!isNonEmpty(e.asset)) throw new Error("ledger: asset is required");
  if (!isCount(e.usdMicro)) throw new Error("ledger: usdMicro must be a non-negative safe integer");
  if (!isNonEmpty(e.purpose)) throw new Error("ledger: purpose is required");
  if (!isNonEmpty(e.dedupeKey)) throw new Error("ledger: dedupeKey is required");
  if (e.txId !== undefined && !isNonEmpty(e.txId)) throw new Error("ledger: txId, when given, must be non-empty");
  if (e.txId === undefined) {
    const ev = (e.evidence ?? {}) as Record<string, unknown>;
    if (!isUsage(ev) && !isNonEmpty(ev.invoiceLine) && !(e.kind === "cost" && isTxRange(ev))) {
      throw new Error(
        "ledger: a row with no txId needs usage evidence (provider, requestId, token counts), an invoiceLine, or, on a cost row, a transaction range (messages, firstTransactionId, lastTransactionId)",
      );
    }
  }
  if (e.at !== undefined && Number.isNaN(Date.parse(e.at))) throw new Error("ledger: at must be an ISO timestamp");
}

/** Writes one row. Returns false when a row with the same dedupeKey already exists. */
export function recordLedgerRow(db: Db, e: LedgerEntry): boolean {
  validateEntry(e);
  const at = e.at === undefined ? new Date().toISOString() : new Date(e.at).toISOString();
  const { changes } = db
    .prepare(
      `INSERT INTO ledger
         (created_at, network, kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose, tx_id, evidence_json, dedupe_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (dedupe_key) DO NOTHING`,
    )
    .run(
      at,
      e.network,
      e.kind,
      e.direction,
      e.counterparty,
      e.amountAtomic,
      e.asset,
      e.usdMicro,
      e.purpose,
      e.txId ?? null,
      JSON.stringify(e.evidence ?? {}),
      e.dedupeKey,
    );
  return changes === 1;
}

/**
 * HashScan link for a Hedera transaction ID. The SDK form `0.0.123@1700000000.5`
 * becomes the mirror-node form `0.0.123-1700000000-000000005`; anything else is
 * passed through as-is.
 */
export function hashscanUrl(network: HederaNetwork, txId: string): string {
  const net = network === "hedera:mainnet" ? "mainnet" : "testnet";
  const id = toMirrorTxId(txId) ?? txId;
  return `https://hashscan.io/${net}/transaction/${encodeURIComponent(id)}`;
}

/** Micro-USD as a fixed six-decimal string, e.g. 1500 -> "0.001500". */
export function formatUsd(micro: number): string {
  const sign = micro < 0 ? "-" : "";
  const abs = Math.abs(micro);
  return `${sign}${Math.trunc(abs / 1_000_000)}.${String(abs % 1_000_000).padStart(6, "0")}`;
}

export interface LedgerRowView {
  id: number;
  timestamp: string;
  network: HederaNetwork;
  kind: LedgerKind;
  direction: Direction;
  counterparty: string;
  amount: string;
  asset: string;
  usdValue: string;
  purpose: string;
  txId: string | null;
  hashscanUrl: string | null;
  evidence: Record<string, unknown>;
}

export interface LedgerTotals {
  /** Counted revenue: outside payers only. */
  outsideRevenueUsd: string;
  /** Builder-controlled test accounts: shown, never counted. */
  builderRevenueUsd: string;
  costUsd: string;
  internalTransfersInUsd: string;
  internalTransfersOutUsd: string;
  /** outsideRevenue - cost. */
  netUsd: string;
}

export interface LedgerView {
  totals: LedgerTotals;
  rowCount: number;
  rows: LedgerRowView[];
}

/** Most rows returned in one response; totals always cover every row. */
export const LEDGER_ROW_LIMIT = 5000;

/** Totals over every row of the network, and the row count. */
export function readTotals(db: Db, network: HederaNetwork): { totals: LedgerTotals; rowCount: number } {
  const sums = db
    .prepare("SELECT kind, direction, COUNT(*) AS n, COALESCE(SUM(usd_micro), 0) AS usd FROM ledger WHERE network = ? GROUP BY kind, direction")
    .all(network) as { kind: LedgerKind; direction: Direction; n: number; usd: number }[];
  const sum = (kind: LedgerKind, direction?: Direction) =>
    sums.filter((s) => s.kind === kind && (direction === undefined || s.direction === direction)).reduce((a, s) => a + s.usd, 0);
  const outside = sum("revenue_external");
  const cost = sum("cost");
  return {
    totals: {
      outsideRevenueUsd: formatUsd(outside),
      builderRevenueUsd: formatUsd(sum("revenue_builder")),
      costUsd: formatUsd(cost),
      internalTransfersInUsd: formatUsd(sum("internal_transfer", "in")),
      internalTransfersOutUsd: formatUsd(sum("internal_transfer", "out")),
      netUsd: formatUsd(outside - cost),
    },
    rowCount: sums.reduce((a, s) => a + s.n, 0),
  };
}

export function readLedger(db: Db, network: HederaNetwork): LedgerView {
  const rows = db
    .prepare(
      `SELECT id, created_at, kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose, tx_id, evidence_json
       FROM ledger WHERE network = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(network, LEDGER_ROW_LIMIT) as {
    id: number;
    created_at: string;
    kind: LedgerKind;
    direction: Direction;
    counterparty: string;
    amount_atomic: string;
    asset: string;
    usd_micro: number;
    purpose: string;
    tx_id: string | null;
    evidence_json: string;
  }[];

  return {
    ...readTotals(db, network),
    rows: rows.map((r) => ({
      id: r.id,
      timestamp: r.created_at,
      network,
      kind: r.kind,
      direction: r.direction,
      counterparty: r.counterparty,
      amount: r.amount_atomic,
      asset: r.asset,
      usdValue: formatUsd(r.usd_micro),
      purpose: r.purpose,
      txId: r.tx_id,
      hashscanUrl: r.tx_id === null ? null : hashscanUrl(network, r.tx_id),
      evidence: JSON.parse(r.evidence_json) as Record<string, unknown>,
    })),
  };
}
