// Address check, Quick and Standard tiers. Same response shape and failure
// handling as the token check (see token.ts):
//
// Quick: mirror-node data, label-set hits and past verdicts through the rules. No LLM.
// Standard: the same rules and score, with reasons written by an LLM that also
// sums up recent transactions. An unparseable answer serves the rules' reasons,
// marked llm: unavailable; every provider down returns llm_down (503, no settle),
// with cause "spend_cap" when the hourly spend cap refused the call.

import { randomUUID } from "node:crypto";
import type { HederaNetwork } from "../config.js";
import type { Db } from "../db.js";
import { writeStandardReasons, type LlmUsage, type ReasonWriter, type WriteOutcome } from "../llm.js";
import { longZeroAddress, type MirrorNode } from "../mirrorNode.js";
import {
  ACTIVITY_UNREAD_REASON,
  CONTRACT_UNREAD_REASON,
  evaluateAddress,
  NO_LABEL_SET_REASON,
  notFoundResult,
  type LabelHit,
  type PastVerdict,
} from "./addressRules.js";
import { cleanLabel, type Tier } from "./token.js";
import type { Confidence, Severity, Verdict } from "./tokenRules.js";

/** No leading zeros: the mirror node normalises them, and the answer would then not match the ask. */
export const ACCOUNT_ID = /^0\.0\.(0|[1-9]\d{0,18})$/;
export const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export const isAddress = (v: unknown): v is string => typeof v === "string" && (ACCOUNT_ID.test(v) || EVM_ADDRESS.test(v));

/** A frozen, versioned label set (src/labels/set.ts). With none loaded, the check says no lists were checked. */
export interface LabelSet {
  version: string;
  /** Every entry for any of the keys: the account ID and each lower-case 0x form (alias, long-zero, as asked). */
  lookup(keys: string[]): LabelHit[];
}

/** A label-set hit as the answer states it. */
export type LabelFlag = LabelHit & { version: string };

/** Settled past Preflight verdicts on an account, newest first. */
export type PastVerdicts = (accountId: string) => PastVerdict[];

export interface AddressCheckInput {
  address: string;
  tier: Tier;
}

export interface AddressCheckResult {
  checkId: string;
  check: "address";
  tier: Tier;
  network: HederaNetwork;
  /** The account the mirror node resolved; id is null for an EVM address with no account. */
  account: { id: string | null; evmAddress: string | null };
  verdict: Verdict;
  /** Risk score: 0 is no evidence of risk, 100 the most risk. */
  score: number;
  confidence: Confidence;
  reasons: string[];
  findings: Array<{ code: string; severity: Severity }>;
  /** HashScan, mirror-node and label-source links to the data the rules read. */
  evidence: string[];
  /** Every label-set entry that matched, each with its tier, label, source and the set version. */
  labels: LabelFlag[];
  /** "not_used" on Quick; the model that wrote the reasons; or "unavailable" when it failed. */
  llm: string;
  /** "none" when no label set is loaded. */
  labelSetVersion: string;
  checkedAt: string;
}

export type AddressCheckOutcome = { kind: "result"; result: AddressCheckResult } | { kind: "llm_down"; cause?: "spend_cap" };

export type AddressCheck = (input: AddressCheckInput) => Promise<AddressCheckOutcome>;

export interface AddressCheckDeps {
  network: HederaNetwork;
  mirror: Pick<MirrorNode, "readAccount">;
  /** Standard-tier reason writers, in fallback order. */
  writers: ReasonWriter[];
  labels: LabelSet | null;
  pastVerdicts: PastVerdicts;
  now?: () => number;
  onUsage?: (usage: LlmUsage, outcome: WriteOutcome["status"]) => void;
  onLlmFailure?: (writer: ReasonWriter, outcome: Exclude<WriteOutcome, { status: "ok" }>) => void;
}

/** Reasons that say what the rules could not read; kept whatever the model writes. */
const GAP_REASONS = new Set([NO_LABEL_SET_REASON, ACTIVITY_UNREAD_REASON, CONTRACT_UNREAD_REASON]);

/** Label evidence and critical findings keep the rules' own wording, so a model cannot drop or soften them. */
const isPinned = (f: { code: string; severity: string }) => f.code.startsWith("label_") || f.severity === "critical";

const hashscanAccount = (network: HederaNetwork, id: string) =>
  `https://hashscan.io/${network === "hedera:mainnet" ? "mainnet" : "testnet"}/account/${id}`;

const MAX_PAST_VERDICTS = 20;

/** Past verdicts from this agent's own settled address checks. */
export function pastVerdictsFromDb(db: Db, network: HederaNetwork): PastVerdicts {
  // The same 0.0.N is a different account on each network.
  const stmt = db.prepare(
    `SELECT json_extract(result_json, '$.verdict') AS verdict, json_extract(result_json, '$.checkedAt') AS checkedAt
     FROM consumed_payments
     WHERE status = 'settled' AND json_extract(result_json, '$.check') = 'address'
       AND json_extract(result_json, '$.network') = ? AND json_extract(result_json, '$.account.id') = ?
     ORDER BY checkedAt DESC LIMIT ${MAX_PAST_VERDICTS}`,
  );
  return (accountId) =>
    (stmt.all(network, accountId) as Array<{ verdict: unknown; checkedAt: unknown }>).flatMap((r) =>
      (r.verdict === "allow" || r.verdict === "warn" || r.verdict === "block") && typeof r.checkedAt === "string"
        ? [{ verdict: r.verdict, checkedAt: r.checkedAt }]
        : [],
    );
}

function warn(fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ at: new Date().toISOString(), level: "warn", ...fields }));
}

export function createAddressCheck(deps: AddressCheckDeps): AddressCheck {
  const now = deps.now ?? Date.now;
  return async ({ address, tier }) => {
    const reading = await deps.mirror.readAccount(address);
    const evmInput = address.startsWith("0x") ? address.toLowerCase() : null;
    const account = reading
      ? { id: reading.account.account, evmAddress: reading.account.evm_address?.toLowerCase() ?? evmInput }
      : { id: evmInput ? null : address, evmAddress: evmInput };

    const keys = [account.id, account.evmAddress, evmInput, account.id ? longZeroAddress(account.id) : null];
    const labels = deps.labels ? deps.labels.lookup([...new Set(keys.filter((k): k is string => k !== null))]) : null;
    let past: PastVerdict[] | null = null;
    if (reading) {
      try {
        past = deps.pastVerdicts(reading.account.account);
      } catch (err) {
        // Past verdicts are reported, never scored: a failed read only drops that note.
        warn({ event: "past_verdicts_failed", accountId: reading.account.account, error: String(err) });
      }
    }

    const rules = reading
      ? evaluateAddress({ account: reading.account, isContract: reading.isContract, activity: reading.activity, labels, pastVerdicts: past }, now())
      : notFoundResult(address, deps.network, labels);

    let reasons = rules.reasons;
    let llm = "not_used";
    // An address with no account has no transactions to read; its rules reasons say all there is.
    if (tier === "standard" && reading) {
      const memo = cleanLabel(reading.account.memo);
      const written = await writeStandardReasons(
        deps.writers,
        {
          check: "address",
          accountId: reading.account.account,
          evmAddress: account.evmAddress,
          network: deps.network,
          memo,
          isContract: reading.isContract,
          recentTransactions: reading.activity ? reading.recent : null,
          activityTruncated: reading.activity ? reading.activity.truncated : null,
          labelSetLoaded: labels !== null,
          verdict: rules.verdict,
          score: rules.score,
          findings: rules.findings,
        },
        deps.onUsage,
        deps.onLlmFailure,
      );
      if (written.status === "down") return { kind: "llm_down", ...(written.cause && { cause: written.cause }) };
      if (written.status === "ok") {
        // The model writes the reasons; pinned findings and gaps in what the rules could read are stated regardless.
        const pinned = rules.findings.filter(isPinned).map((f) => f.reason);
        reasons = [...pinned, ...written.reasons, ...rules.reasons.filter((r) => GAP_REASONS.has(r))];
        llm = written.model;
      } else {
        llm = "unavailable";
      }
    }

    const labelSources = (labels ?? []).flatMap((h) => (h.sourceUrl ? [h.sourceUrl] : []));
    const labelSetVersion = deps.labels?.version ?? "none";
    return {
      kind: "result",
      result: {
        checkId: randomUUID(),
        check: "address",
        tier,
        network: deps.network,
        account,
        verdict: rules.verdict,
        score: rules.score,
        confidence: rules.confidence,
        reasons,
        findings: rules.findings.map((f) => ({ code: f.code, severity: f.severity })),
        evidence: [...(account.id ? [hashscanAccount(deps.network, account.id)] : []), ...(reading?.sources ?? []), ...new Set(labelSources)],
        labels: (labels ?? []).map((h) => ({ ...h, version: labelSetVersion })),
        llm,
        labelSetVersion,
        checkedAt: new Date(now()).toISOString(),
      },
    };
  };
}
