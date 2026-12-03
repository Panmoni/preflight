// Address rules engine: pure functions, no I/O. Mirror-node data, label-set hits
// and past Preflight verdicts in, a scored verdict out. As with tokens, the LLM
// (Standard tier) may rewrite the reasons but never the score or the verdict.
//
// Evidence beats behaviour. A label-set hit decides the verdict: tier 1-3 blocks,
// tier 4 (owner-attested clean) allows, tier 5 (exposure) warns at least. With no
// label evidence the behaviour rules decide, and the answer says "no evidence of
// risk", never "safe".

import { mirrorTimestampMs, type Confidence, type Finding, type RulesResult, type Verdict } from "./tokenRules.js";

/** The fields of a mirror-node `/api/v1/accounts/{id}` response the rules read. */
export interface MirrorAccount {
  account: string;
  evm_address?: string | null;
  created_timestamp?: string | null;
  deleted?: boolean;
  key?: { _type?: string; key?: string } | null;
  memo?: string;
  receiver_sig_required?: boolean | null;
}

/** Recent transactions involving the account, newest first. */
export interface ActivitySnapshot {
  /** Consensus timestamps ("seconds.nanos"), newest first. */
  timestamps: string[];
  /** True if the account has more history than was read. */
  truncated: boolean;
}

/** One recent transaction, as the Standard-tier model sees it. */
export interface RecentTransaction {
  at: string;
  type: string | null;
  result: string | null;
  /** The account's net HBAR change in this transaction. */
  hbarDelta: number;
}

export type EvidenceTier = 1 | 2 | 3 | 4 | 5;

/** One label-set entry that matched the account or its EVM alias. PAN-551 supplies the set. */
export interface LabelHit {
  label: string;
  category: string | null;
  tier: EvidenceTier;
  source: string;
  sourceUrl: string | null;
}

/** A settled Preflight verdict on the same account. */
export interface PastVerdict {
  verdict: Verdict;
  checkedAt: string;
}

export interface AddressFacts {
  account: MirrorAccount;
  /** True for a smart contract; null when that could not be read. */
  isContract: boolean | null;
  /** Null when the activity read failed. */
  activity: ActivitySnapshot | null;
  /** Null when no label set is loaded, so no label evidence was checked. */
  labels: LabelHit[] | null;
  /** Null when the history could not be read. */
  pastVerdicts: PastVerdict[] | null;
}

export const NO_EVIDENCE_REASON = "No evidence of risk found in what was checked.";
export const NO_LABEL_SET_REASON = "No label set is loaded, so sanctions and exploit lists were not checked.";
export const ACTIVITY_UNREAD_REASON = "Recent transactions could not be read, so activity was not checked.";
export const CONTRACT_UNREAD_REASON = "Whether this account is a smart contract could not be read.";

const BLOCK_AT = 70;
const WARN_AT = 25;
const DAY_MS = 86_400_000;
const DORMANT_DAYS = 180;

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

export function ageFindings(a: MirrorAccount, nowMs: number): Finding[] {
  const created = mirrorTimestampMs(a.created_timestamp);
  if (created === null) return [];
  const ageMs = nowMs - created;
  if (ageMs < DAY_MS) {
    return [{ code: "account_age_new", severity: "high", points: 20, reason: "The account was created less than a day ago." }];
  }
  if (ageMs < 7 * DAY_MS) {
    return [{ code: "account_age_young", severity: "medium", points: 10, reason: `The account was created ${days(Math.floor(ageMs / DAY_MS))} ago.` }];
  }
  return [];
}

export function keyFindings(a: MirrorAccount, isContract: boolean | null): Finding[] {
  const type = a.key?._type;
  if (!type) {
    // A contract may have no admin key by design. An account with none is most likely a hollow
    // account (HIP-583): auto-created by a payment to an EVM address, keyless until it first signs.
    if (isContract) return [];
    return [{
      code: "no_key",
      severity: "medium",
      points: 10,
      reason: "The account has no key yet, as an account created by a payment to an EVM address has until it first signs a transaction.",
    }];
  }
  if (type === "ProtobufEncoded") {
    return [{ code: "complex_key", severity: "info", points: 0, reason: "The account is controlled by a key list or threshold key, as multi-signature accounts are." }];
  }
  return [];
}

export function stateFindings(a: MirrorAccount): Finding[] {
  const out: Finding[] = [];
  if (a.deleted) {
    out.push({ code: "deleted", severity: "critical", points: 100, reason: "The account has been deleted; a payment to it cannot go through." });
  }
  if (a.receiver_sig_required) {
    out.push({ code: "receiver_sig_required", severity: "info", points: 0, reason: "The account must sign to receive, so a payment to it needs its owner's cooperation." });
  }
  return out;
}

export function contractFindings(isContract: boolean | null): Finding[] {
  if (!isContract) return [];
  return [{ code: "contract", severity: "low", points: 5, reason: "The account is a smart contract: a payment goes to code, not to a person's wallet." }];
}

export function activityFindings(activity: ActivitySnapshot | null, nowMs: number): Finding[] {
  if (!activity) return [];
  // The newest parseable entry: neither the page order nor one malformed entry decides it.
  const parsed = activity.timestamps.map(mirrorTimestampMs).filter((ms): ms is number => ms !== null);
  const latest = parsed.length > 0 ? Math.max(...parsed) : null;
  if (latest === null) {
    return [{ code: "no_activity", severity: "medium", points: 10, reason: "The account has no transactions on record." }];
  }
  const idleDays = Math.floor((nowMs - latest) / DAY_MS);
  if (idleDays >= DORMANT_DAYS) {
    return [{ code: "dormant", severity: "low", points: 5, reason: `The account's last transaction was ${days(idleDays)} ago.` }];
  }
  return [];
}

/** Past verdicts are reported, never scored: scoring them would let one verdict feed the next. */
export function pastVerdictFindings(past: PastVerdict[] | null): Finding[] {
  if (!past || past.length === 0) return [];
  const latest = past[0]!;
  const blocks = past.filter((p) => p.verdict === "block").length;
  const tally = blocks > 0 ? ` ${blocks} of ${past.length} past checks returned block.` : "";
  return [{
    code: "past_verdicts",
    severity: "info",
    points: 0,
    reason: `Preflight has checked this account ${past.length === 1 ? "once" : `${past.length} times`} before; the latest verdict was ${latest.verdict} on ${latest.checkedAt.slice(0, 10)}.${tally}`,
  }];
}

const TIER_TEXT: Record<EvidenceTier, string> = {
  1: "a government sanctions designation",
  2: "an issuer or law-enforcement action",
  3: "an exploit or scam confirmed on chain",
  4: "the owner's own attestation",
  5: "transfers traced from a flagged account",
};

export function labelFindings(hits: LabelHit[] | null): Finding[] {
  return (hits ?? []).map((h): Finding => {
    const what = `label "${h.label}"${h.category ? ` (${h.category})` : ""}, from ${TIER_TEXT[h.tier]}, source: ${h.source}`;
    if (h.tier <= 3) return { code: `label_tier${h.tier}`, severity: "critical", points: 100, reason: `The account carries the ${what}.` };
    if (h.tier === 4) return { code: "label_tier4", severity: "info", points: 0, reason: `The account carries the ${what}.` };
    // Worth exactly the warn line: exposure alone warns, never blocks.
    return { code: "label_tier5", severity: "high", points: WARN_AT, reason: `The account carries the ${what}.` };
  });
}

/**
 * The result for an account the mirror node does not know. Label hits still count:
 * a sanctioned EVM address usually has no Hedera account until someone pays it.
 */
export function notFoundResult(address: string, network: string, labels: LabelHit[] | null): RulesResult {
  // A payment to an unknown EVM alias creates a new account for whoever holds its key. A payment to
  // an unknown 0.0.N, or to its long-zero form (0x + 24 zeros + the number), fails.
  const evm = address.startsWith("0x") && !/^0x0{24}/i.test(address);
  const reason = evm
    ? `No account on ${network} uses EVM address ${address}. A payment would create a new account with no history for whoever holds its key.`
    : `No account with ID ${address} exists on ${network}. A payment to it would fail.`;
  const missing: Finding = { code: "not_found", severity: evm ? "high" : "critical", points: evm ? 50 : 100, reason };
  // Tier 4 does not clear an address with no account behind it, so only tier 1-3 and 5 hits are added.
  const findings = [...labelFindings(labels).filter((x) => x.code !== "label_tier4"), missing];
  const score = Math.min(100, findings.reduce((sum, x) => sum + x.points, 0));
  const critical = findings.some((x) => x.severity === "critical");
  const reasons = findings.map((x) => x.reason);
  if (labels === null) reasons.push(NO_LABEL_SET_REASON);
  return {
    verdict: critical || score >= BLOCK_AT ? "block" : "warn",
    score,
    confidence: evm || labels === null ? "medium" : "high",
    findings,
    reasons,
  };
}

export function evaluateAddress(f: AddressFacts, nowMs: number): RulesResult {
  const labels = labelFindings(f.labels);
  const behaviour = [
    ...stateFindings(f.account),
    ...ageFindings(f.account, nowMs),
    ...keyFindings(f.account, f.isContract),
    ...contractFindings(f.isContract),
    ...activityFindings(f.activity, nowMs),
  ];
  const all = [...labels, ...behaviour, ...pastVerdictFindings(f.pastVerdicts)];
  const rank = (s: Finding["severity"]) => ["critical", "high", "medium", "low", "info"].indexOf(s);
  const findings = [...all].sort((a, b) => rank(a.severity) - rank(b.severity));

  const tiers = new Set((f.labels ?? []).map((h) => h.tier));
  let score = Math.min(100, all.reduce((s, x) => s + x.points, 0));
  const critical = all.some((x) => x.severity === "critical");
  let verdict: Verdict = critical || score >= BLOCK_AT ? "block" : score >= WARN_AT ? "warn" : "allow";
  // Evidence precedence: tier 1-3 > tier 5 > tier 4 > behaviour. Owner-attested clean outranks
  // behaviour signals, but never a tier 1-3 hit, tier 5 exposure or a deleted account.
  if (!critical && tiers.has(4) && !tiers.has(5)) {
    verdict = "allow";
    score = Math.min(score, WARN_AT - 1);
  }

  const confidence: Confidence =
    f.labels === null || f.activity === null || f.isContract === null || mirrorTimestampMs(f.account.created_timestamp) === null ? "medium" : "high";

  const scored = findings.filter((x) => x.severity !== "info");
  const reasons = scored.length > 0 ? findings.map((x) => x.reason) : [NO_EVIDENCE_REASON, ...findings.map((x) => x.reason)];
  if (f.labels === null) reasons.push(NO_LABEL_SET_REASON);
  if (f.activity === null) reasons.push(ACTIVITY_UNREAD_REASON);
  if (f.isContract === null) reasons.push(CONTRACT_UNREAD_REASON);
  return { verdict, score, confidence, findings, reasons };
}
