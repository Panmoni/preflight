// Token rules engine: pure functions, no I/O. Mirror-node data in, a scored
// verdict out. The LLM (Standard tier) may rewrite the reasons but never the
// score or the verdict; those come from here alone.
//
// `score` is a RISK score: 0 means no evidence of risk, 100 the most risk.
// The engine never calls a token "safe"; with no findings it says there is
// no evidence of risk, and its confidence says how much it looked at.

/** The fields of a mirror-node `/api/v1/tokens/{id}` response the rules read. */
export interface MirrorToken {
  token_id: string;
  name?: string;
  symbol?: string;
  memo?: string;
  type?: "FUNGIBLE_COMMON" | "NON_FUNGIBLE_UNIQUE" | string;
  deleted?: boolean;
  created_timestamp?: string | null;
  treasury_account_id?: string | null;
  total_supply?: string | null;
  admin_key?: unknown;
  freeze_key?: unknown;
  wipe_key?: unknown;
  supply_key?: unknown;
  pause_key?: unknown;
  kyc_key?: unknown;
  fee_schedule_key?: unknown;
  freeze_default?: boolean;
  pause_status?: string;
  custom_fees?: {
    fixed_fees?: Array<{ amount?: number | string; denominating_token_id?: string | null; collector_account_id?: string }>;
    fractional_fees?: Array<{
      amount?: { numerator?: number | string; denominator?: number | string };
      collector_account_id?: string;
    }>;
    royalty_fees?: unknown[];
  } | null;
}

/** Holders at or above the holder threshold, as read from the mirror node. */
export interface HolderSnapshot {
  balances: Array<{ account: string; balance: number }>;
  /** True if the mirror node had more holders above the threshold than were read. */
  truncated: boolean;
}

export type Severity = "info" | "low" | "medium" | "high" | "critical";

export interface Finding {
  code: string;
  severity: Severity;
  points: number;
  reason: string;
}

export type Verdict = "allow" | "warn" | "block";
export type Confidence = "low" | "medium" | "high";

export interface RulesResult {
  verdict: Verdict;
  score: number;
  confidence: Confidence;
  findings: Finding[];
  reasons: string[];
}

export const HOLDERS_UNREAD_REASON = "Holder balances could not be read, so holder concentration was not checked.";

export const NO_EVIDENCE_REASON =
  "No evidence of risk found in this token's keys, custom fees, holder concentration or age.";

/** Holders below this share of supply are not read; it bounds the mirror-node query. */
export const HOLDER_THRESHOLD = 0.01;

/** Control keys together add at most this much. A regulated stablecoin carries most of them. */
const KEY_POINTS_CAP = 50;
const BLOCK_AT = 70;
const WARN_AT = 25;
const DAY_MS = 86_400_000;

const present = (key: unknown) => key !== null && key !== undefined;

const pct = (share: number) => `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`;

/** Mirror-node timestamps are "seconds.nanoseconds". */
export function mirrorTimestampMs(ts: string | null | undefined): number | null {
  if (!ts || !/^\d+(\.\d+)?$/.test(ts)) return null;
  return Math.floor(Number(ts) * 1000);
}

export function keyFindings(t: MirrorToken): Finding[] {
  const out: Finding[] = [];
  const fungible = t.type !== "NON_FUNGIBLE_UNIQUE";
  if (present(t.wipe_key)) {
    out.push({ code: "wipe_key", severity: "high", points: 25, reason: "The issuer holds a wipe key: it can take this token back out of any holder's account." });
  }
  if (present(t.freeze_key)) {
    out.push({ code: "freeze_key", severity: "medium", points: 15, reason: "The issuer holds a freeze key: it can stop any account sending or receiving this token." });
  }
  if (present(t.pause_key)) {
    out.push({ code: "pause_key", severity: "medium", points: 10, reason: "The issuer holds a pause key: it can halt every transfer of this token at once." });
  }
  if (present(t.kyc_key)) {
    out.push({ code: "kyc_key", severity: "low", points: 10, reason: "The issuer holds a KYC key: an account must be granted KYC by the issuer before it can move this token." });
  }
  if (present(t.supply_key) && fungible) {
    out.push({ code: "supply_key", severity: "low", points: 10, reason: "The issuer holds a supply key: it can mint more of this token and dilute holders." });
  }
  if (present(t.admin_key)) {
    out.push({ code: "admin_key", severity: "low", points: 10, reason: "The token has an admin key: its properties and other keys can be changed after you buy." });
  }
  if (present(t.fee_schedule_key)) {
    out.push({ code: "fee_schedule_key", severity: "low", points: 10, reason: "The token has a fee schedule key: custom fees can be added or raised later." });
  }
  return out;
}

export function feeFindings(t: MirrorToken): Finding[] {
  const out: Finding[] = [];
  const fees = t.custom_fees ?? {};
  let maxRate = 0;
  for (const f of fees.fractional_fees ?? []) {
    const num = Number(f.amount?.numerator ?? 0);
    const den = Number(f.amount?.denominator ?? 0);
    if (den > 0 && num > 0) maxRate = Math.max(maxRate, num / den);
  }
  if (maxRate >= 0.1) {
    out.push({ code: "fractional_fee_high", severity: "critical", points: 50, reason: `A fractional fee takes ${pct(maxRate)} of every transfer of this token.` });
  } else if (maxRate > 0) {
    out.push({ code: "fractional_fee", severity: "medium", points: 20, reason: `A fractional fee takes ${pct(maxRate)} of every transfer of this token.` });
  }
  const fixed = fees.fixed_fees ?? [];
  if (fixed.length > 0) {
    out.push({ code: "fixed_fee", severity: "medium", points: 15, reason: `Every transfer of this token pays ${fixed.length === 1 ? "a fixed fee" : `${fixed.length} fixed fees`} to the fee collector.` });
  }
  const royalty = fees.royalty_fees ?? [];
  if (royalty.length > 0) {
    out.push({ code: "royalty_fee", severity: "low", points: 10, reason: "Transfers of this token pay a royalty fee to the creator." });
  }
  return out;
}

export function holderFindings(t: MirrorToken, holders: HolderSnapshot | null): Finding[] {
  // An NFT's supply is a serial count, mostly held by its treasury until sold: not a concentration signal.
  if (t.type === "NON_FUNGIBLE_UNIQUE") return [];
  const supply = Number(t.total_supply ?? 0);
  if (!holders || !(supply > 0)) return [];
  const top = [...holders.balances].sort((a, b) => b.balance - a.balance).slice(0, 10);
  const share = top.reduce((sum, h) => sum + h.balance, 0) / supply;
  const treasury = top.find((h) => h.account === t.treasury_account_id);
  const note = treasury ? ` The treasury account alone holds ${pct(treasury.balance / supply)}.` : "";
  if (share >= 0.9) {
    return [{ code: "holder_concentration_high", severity: "high", points: 20, reason: `The top ${top.length} holders own ${pct(share)} of the supply.${note}` }];
  }
  if (share >= 0.5) {
    return [{ code: "holder_concentration", severity: "medium", points: 10, reason: `The top ${top.length} holders own ${pct(share)} of the supply.${note}` }];
  }
  return [];
}

export function ageFindings(t: MirrorToken, nowMs: number): Finding[] {
  const created = mirrorTimestampMs(t.created_timestamp);
  if (created === null) return [];
  const ageMs = nowMs - created;
  if (ageMs < DAY_MS) {
    return [{ code: "token_age_new", severity: "high", points: 20, reason: "The token was created less than a day ago." }];
  }
  if (ageMs < 7 * DAY_MS) {
    const days = Math.floor(ageMs / DAY_MS);
    return [{ code: "token_age_young", severity: "medium", points: 10, reason: `The token was created ${days} day${days === 1 ? "" : "s"} ago.` }];
  }
  return [];
}

export function stateFindings(t: MirrorToken): Finding[] {
  const out: Finding[] = [];
  if (t.deleted) {
    out.push({ code: "deleted", severity: "critical", points: 100, reason: "The token has been deleted; it can no longer be transferred." });
  }
  if (t.pause_status === "PAUSED") {
    out.push({ code: "paused", severity: "critical", points: 50, reason: "The token is paused right now: no transfer of it can go through." });
  }
  if (t.freeze_default && present(t.freeze_key)) {
    out.push({ code: "freeze_default", severity: "medium", points: 15, reason: "New holders start frozen: you could not move this token until the issuer unfreezes your account." });
  }
  return out;
}

/** The result for a token ID the mirror node does not know. */
export function notFoundResult(tokenId: string, network: string): RulesResult {
  const reason = `No token with ID ${tokenId} exists on ${network}. Do not accept or buy it under this ID.`;
  return {
    verdict: "block",
    score: 100,
    confidence: "high",
    findings: [{ code: "not_found", severity: "critical", points: 100, reason }],
    reasons: [reason],
  };
}

export function evaluateToken(t: MirrorToken, holders: HolderSnapshot | null, nowMs: number): RulesResult {
  const keys = keyFindings(t);
  const keyPoints = Math.min(KEY_POINTS_CAP, keys.reduce((s, f) => s + f.points, 0));
  const rest = [...stateFindings(t), ...feeFindings(t), ...holderFindings(t, holders), ...ageFindings(t, nowMs)];
  const findings = [...rest.filter((f) => f.severity === "critical"), ...keys, ...rest.filter((f) => f.severity !== "critical")];

  const score = Math.min(100, keyPoints + rest.reduce((s, f) => s + f.points, 0));
  const critical = findings.some((f) => f.severity === "critical");
  const verdict: Verdict = critical || score >= BLOCK_AT ? "block" : score >= WARN_AT ? "warn" : "allow";

  // Holder data missing or cut short means the concentration rule saw only part of the picture.
  const confidence: Confidence = holders === null || holders.truncated || t.created_timestamp == null ? "medium" : "high";

  const reasons = findings.length > 0 ? findings.map((f) => f.reason) : [NO_EVIDENCE_REASON];
  if (holders === null) reasons.push(HOLDERS_UNREAD_REASON);
  return { verdict, score, confidence, findings, reasons };
}
