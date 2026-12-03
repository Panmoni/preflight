// Transaction check, Deep tier only. It decodes an unsigned transaction, reads the payer's
// recent transactions from the mirror node, scores the transaction with the rules, and has
// an LLM say in plain language what it does. Failure handling matches the Standard checks:
// an unparseable answer serves the rules' reasons, marked llm: unavailable; every provider
// down returns llm_down (503, no settle), with cause "spend_cap" when the cap refused.
//
// The result names the SHA-256 of the bytes it checked, so a signed verdict cannot be
// passed off as covering a different transaction.

import { createHash, randomUUID } from "node:crypto";
import type { HederaNetwork } from "../config.js";
import { writeStandardReasons, type LlmUsage, type ReasonWriter, type WriteOutcome } from "../llm.js";
import type { MirrorNode } from "../mirrorNode.js";
import type { RecentTransaction } from "./addressRules.js";
import { cleanLabel } from "./token.js";
import type { Confidence, Severity, Verdict } from "./tokenRules.js";
import { decodeTransaction, type DecodedTx } from "./txDecode.js";
import { evaluateTx, HISTORY_UNREAD_REASON, TOKEN_HISTORY_REASON, TRUNCATED_REASON } from "./txRules.js";

export interface TxCheckInput {
  /** The frozen transaction's bytes, already parsed from hex or base64. */
  bytes: Uint8Array;
}

export interface TxCheckResult {
  checkId: string;
  check: "tx";
  tier: "deep";
  network: HederaNetwork;
  /** The decoded transaction, with its memo cleaned, and the hash of the exact bytes checked. */
  transaction: DecodedTx & { bytesSha256: string };
  verdict: Verdict;
  /** Risk score: 0 is no evidence of risk, 100 the most risk. */
  score: number;
  confidence: Confidence;
  reasons: string[];
  findings: Array<{ code: string; severity: Severity }>;
  /** HashScan and mirror-node links to the data the rules read. */
  evidence: string[];
  /** The model that wrote the explanation, or "unavailable" when it failed. */
  llm: string;
  checkedAt: string;
}

export type TxCheckOutcome = { kind: "result"; result: TxCheckResult } | { kind: "llm_down"; cause?: "spend_cap" };

export type TxCheck = (input: TxCheckInput) => Promise<TxCheckOutcome>;

export interface TxCheckDeps {
  network: HederaNetwork;
  mirror: Pick<MirrorNode, "readAccount">;
  /** Explanation writers, in fallback order. */
  writers: ReasonWriter[];
  now?: () => number;
  onUsage?: (usage: LlmUsage, outcome: WriteOutcome["status"]) => void;
  onLlmFailure?: (writer: ReasonWriter, outcome: Exclude<WriteOutcome, { status: "ok" }>) => void;
}

/** Gaps in what the rules could read; kept whatever the model writes. */
const GAP_REASONS = new Set([HISTORY_UNREAD_REASON, TOKEN_HISTORY_REASON, TRUNCATED_REASON]);

/** Serious findings keep the rules' own wording, so a model cannot drop or soften them. */
const isPinned = (f: { severity: string }) => f.severity === "critical" || f.severity === "high";

const hashscanAccount = (network: HederaNetwork, id: string) =>
  `https://hashscan.io/${network === "hedera:mainnet" ? "mainnet" : "testnet"}/account/${id}`;

function warn(fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ at: new Date().toISOString(), level: "warn", ...fields }));
}

export function createTxCheck(deps: TxCheckDeps): TxCheck {
  const now = deps.now ?? Date.now;
  return async ({ bytes }) => {
    const decoded = decodeTransaction(bytes);
    // The route validates the bytes before the paywall, so this is a programming error.
    if (!decoded) throw new Error("tx check reached with bytes that do not decode");
    const tx: DecodedTx = { ...decoded, memo: cleanLabel(decoded.memo) ?? "" };

    let history: RecentTransaction[] | null = null;
    let payerFound: boolean | null = null;
    let sources: string[] = [];
    if (tx.payer) {
      try {
        const reading = await deps.mirror.readAccount(tx.payer);
        payerFound = reading !== null;
        if (reading) {
          history = reading.activity ? reading.recent : null;
          sources = reading.sources;
        }
      } catch (err) {
        // History is context, not the subject: the transaction itself is still checked.
        warn({ event: "tx_payer_read_failed", payer: tx.payer, error: String(err) });
      }
    }

    const rules = evaluateTx({ tx, history, payerFound });
    const written = await writeStandardReasons(
      deps.writers,
      { check: "tx", network: deps.network, transaction: tx, payerHistory: history, verdict: rules.verdict, score: rules.score, findings: rules.findings },
      deps.onUsage,
      deps.onLlmFailure,
    );
    if (written.status === "down") return { kind: "llm_down", ...(written.cause && { cause: written.cause }) };

    let reasons = rules.reasons;
    let llm = "unavailable";
    if (written.status === "ok") {
      const pinned = rules.findings.filter(isPinned).map((f) => f.reason);
      reasons = [...pinned, ...written.reasons, ...rules.reasons.filter((r) => GAP_REASONS.has(r))];
      llm = written.model;
    }

    return {
      kind: "result",
      result: {
        checkId: randomUUID(),
        check: "tx",
        tier: "deep",
        network: deps.network,
        transaction: { ...tx, bytesSha256: createHash("sha256").update(bytes).digest("hex") },
        verdict: rules.verdict,
        score: rules.score,
        confidence: rules.confidence,
        reasons,
        findings: rules.findings.map((f) => ({ code: f.code, severity: f.severity })),
        evidence: [...(tx.payer && payerFound ? [hashscanAccount(deps.network, tx.payer)] : []), ...sources],
        llm,
        checkedAt: new Date(now()).toISOString(),
      },
    };
  };
}
