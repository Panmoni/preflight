// Transaction check, Deep tier only. It decodes an unsigned transaction, reads the payer's
// recent transactions from the mirror node, scores the transaction with the rules, and has
// an LLM say in plain language what it does. Failure handling matches the Standard checks:
// an unparseable answer serves the rules' reasons, marked llm: unavailable; every provider
// down returns llm_down (503, no settle), with cause "spend_cap" when the cap refused.
//
// The result names the SHA-256 of the exact unsigned bytes submitted. A buyer that hashes the
// bytes it is about to sign can tell whether this verdict covers them; signing adds
// signatures, so the hash of the signed transaction differs.

import { createHash, randomUUID } from "node:crypto";
import type { HederaNetwork } from "../config.js";
import { writeStandardReasons, type LlmUsage, type ReasonWriter, type WriteOutcome } from "../llm.js";
import type { MirrorNode } from "../mirrorNode.js";
import type { RecentTransaction } from "./addressRules.js";
import { cleanLabel } from "./token.js";
import type { Confidence, Severity, Verdict } from "./tokenRules.js";
import { decodeTransaction, type DecodedTx } from "./txDecode.js";
import { evaluateTx, HISTORY_UNREAD_REASON, TOKEN_HISTORY_REASON } from "./txRules.js";

export interface TxCheckInput {
  /** The frozen transaction's bytes, already parsed from hex or base64. */
  bytes: Uint8Array;
}

export interface TxCheckResult {
  checkId: string;
  check: "tx";
  tier: "deep";
  network: HederaNetwork;
  /**
   * The decoded transaction, with its memo cleaned and each list cut to MAX_LISTED entries
   * (truncated says so; the rules read every entry), and the hash of the exact bytes checked.
   */
  transaction: DecodedTx & { truncated: boolean; bytesSha256: string };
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

/** Entries per list shown in the result and sent to the model. The rules read them all. */
export const MAX_LISTED = 25;

export const TRUNCATED_REASON = `The transaction lists more than ${MAX_LISTED} entries of one kind; the response shows the first ${MAX_LISTED}, and the rules checked them all.`;

/** Gaps in what the rules could read; kept whatever the model writes. */
const GAP_REASONS = new Set([HISTORY_UNREAD_REASON, TOKEN_HISTORY_REASON]);

/** Every scored finding keeps the rules' own wording, so a model cannot drop or soften it. */
const isPinned = (f: { severity: string }) => f.severity !== "info";

/** A shard.realm.num ID: the only payer form that goes into a mirror-node URL. */
const PAYER_ID = /^\d{1,19}\.\d{1,19}\.\d{1,19}$/;

/** Format characters (bidi overrides, zero-width) can hide text from a reader; cleanLabel keeps them. */
const cleanMemo = (memo: string): string => cleanLabel(memo.replace(/\p{Cf}/gu, "")) ?? "";

function capLists(tx: DecodedTx): DecodedTx & { truncated: boolean } {
  const lists = [tx.hbarTransfers, tx.tokenTransfers, tx.nftTransfers, tx.allowances, tx.keyChanges];
  return {
    ...tx,
    hbarTransfers: tx.hbarTransfers.slice(0, MAX_LISTED),
    tokenTransfers: tx.tokenTransfers.slice(0, MAX_LISTED),
    nftTransfers: tx.nftTransfers.slice(0, MAX_LISTED),
    // One NFT approval can name thousands of serials within the 6 KB limit.
    allowances: tx.allowances.slice(0, MAX_LISTED).map((a) => (a.kind === "nft" && a.serials ? { ...a, serials: a.serials.slice(0, MAX_LISTED) } : a)),
    keyChanges: tx.keyChanges.slice(0, MAX_LISTED),
    truncated: lists.some((l) => l.length > MAX_LISTED) || tx.allowances.some((a) => a.kind === "nft" && (a.serials?.length ?? 0) > MAX_LISTED),
  };
}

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
    const tx: DecodedTx = { ...decoded, memo: cleanMemo(decoded.memo) };

    let history: RecentTransaction[] | null = null;
    let payerFound: boolean | null = null;
    let sources: string[] = [];
    // A mirror-node failure throws, as in the address check: the route answers 500 before
    // settlement, so the buyer is never charged for a check that could not read the payer.
    if (PAYER_ID.test(tx.payer)) {
      const reading = await deps.mirror.readAccount(tx.payer);
      payerFound = reading !== null && reading.account.deleted !== true;
      if (reading) {
        history = reading.activity ? reading.recent : null;
        sources = reading.sources;
      }
    } else {
      warn({ event: "tx_payer_not_read", payer: tx.payer, reason: "not a shard.realm.num account ID" });
    }

    // The rules read every entry; the result and the model see at most MAX_LISTED of each list.
    const shown = capLists(tx);
    const rules = evaluateTx({ tx, history, payerFound });
    if (shown.truncated) rules.reasons.push(TRUNCATED_REASON);
    const written = await writeStandardReasons(
      deps.writers,
      // The prompt, and so the spend-cap reserve, stays bounded: the model sees at most MAX_LISTED
      // findings. Every finding still reaches the result in the rules' own wording.
      {
        check: "tx",
        network: deps.network,
        transaction: shown,
        payerHistory: history,
        verdict: rules.verdict,
        score: rules.score,
        findings: rules.findings.slice(0, MAX_LISTED),
      },
      deps.onUsage,
      deps.onLlmFailure,
    );
    if (written.status === "down") return { kind: "llm_down", ...(written.cause && { cause: written.cause }) };

    let reasons = rules.reasons;
    let llm = "unavailable";
    if (written.status === "ok") {
      const pinned = rules.findings.filter(isPinned).map((f) => f.reason);
      reasons = [...pinned, ...written.reasons, ...rules.reasons.filter((r) => GAP_REASONS.has(r) || r === TRUNCATED_REASON)];
      llm = written.model;
    }

    return {
      kind: "result",
      result: {
        checkId: randomUUID(),
        check: "tx",
        tier: "deep",
        network: deps.network,
        transaction: { ...shown, bytesSha256: createHash("sha256").update(bytes).digest("hex") },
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
