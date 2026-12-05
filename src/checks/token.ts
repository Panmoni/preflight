// Token check, Quick and Standard tiers.
//
// Quick: mirror-node data through the rules engine. No LLM.
// Standard: the same rules and score, with reasons written by an LLM. If the
// LLM answers but its output will not parse, the rules' own reasons are served,
// marked llm: unavailable. If every LLM provider is down, the check returns
// llm_down and the route answers 503 without settling, offering Quick instead.
// The same holds, with cause "spend_cap", when the hourly spend cap refused the call.
//
// Standard on a service that can pay also buys the token's top holders over x402 (R4,
// PAN-592) and scores holder concentration on them; the mirror node's holders are the
// fallback when the buy fails. Quick never buys.

import { randomUUID } from "node:crypto";
import type { HederaNetwork } from "../config.js";
import { writeStandardReasons, type LlmUsage, type ReasonWriter, type WriteOutcome } from "../llm.js";
import type { MirrorNode } from "../mirrorNode.js";
import type { BuyHolders } from "../paidHolders.js";
import {
  evaluateToken,
  HOLDERS_UNREAD_REASON,
  notFoundResult,
  type Confidence,
  type RulesResult,
  type Severity,
  type Verdict,
} from "./tokenRules.js";

export const TOKEN_ID = /^0\.0\.\d{1,19}$/;
/** Every tier. Each route takes only some: token and address take Quick and Standard; tx takes Deep. */
export const TIERS = ["quick", "standard", "deep"] as const;
export type Tier = (typeof TIERS)[number];

export interface TokenCheckInput {
  tokenId: string;
  tier: Tier;
}

export interface TokenCheckResult {
  checkId: string;
  check: "token";
  tier: Tier;
  network: HederaNetwork;
  token: { id: string; name: string | null; symbol: string | null };
  verdict: Verdict;
  /** Risk score: 0 is no evidence of risk, 100 the most risk. */
  score: number;
  confidence: Confidence;
  reasons: string[];
  findings: Array<{ code: string; severity: Severity }>;
  /** HashScan and mirror-node links to the data the rules read. */
  evidence: string[];
  /** "not_used" on Quick; the model that wrote the reasons; or "unavailable" when it failed. */
  llm: string;
  labelSetVersion: string;
  checkedAt: string;
}

export type TokenCheckOutcome = { kind: "result"; result: TokenCheckResult } | { kind: "llm_down"; cause?: "spend_cap" };

export type TokenCheck = (input: TokenCheckInput) => Promise<TokenCheckOutcome>;

export interface TokenCheckDeps {
  network: HederaNetwork;
  mirror: Pick<MirrorNode, "readToken">;
  /** Standard-tier reason writers, in fallback order. */
  writers: ReasonWriter[];
  labelSetVersion: string;
  /** Standard tier: buys holder balances over x402. Absent on a service with no paying key. */
  buyHolders?: BuyHolders;
  now?: () => number;
  onUsage?: (usage: LlmUsage, outcome: WriteOutcome["status"]) => void;
  onLlmFailure?: (writer: ReasonWriter, outcome: Exclude<WriteOutcome, { status: "ok" }>) => void;
}

/** Issuer-written text goes into a signed result: plain text only, bounded. */
export function cleanLabel(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, 100);
  return s === "" ? null : s;
}

const hashscanToken = (network: HederaNetwork, id: string) =>
  `https://hashscan.io/${network === "hedera:mainnet" ? "mainnet" : "testnet"}/token/${id}`;

export function createTokenCheck(deps: TokenCheckDeps): TokenCheck {
  const now = deps.now ?? Date.now;
  return async ({ tokenId, tier }) => {
    const reading = await deps.mirror.readToken(tokenId);
    // Bought only where the concentration rule reads it: a fungible token with a supply.
    const paid =
      tier === "standard" && reading && deps.buyHolders && reading.token.type !== "NON_FUNGIBLE_UNIQUE" && Number(reading.token.total_supply ?? 0) > 0
        ? await deps.buyHolders(reading.token)
        : null;
    const holders = paid ? paid.holders : (reading?.holders ?? null);
    const rules: RulesResult = reading ? evaluateToken(reading.token, holders, now()) : notFoundResult(tokenId, deps.network);
    const name = cleanLabel(reading?.token.name);
    const symbol = cleanLabel(reading?.token.symbol);

    let reasons = rules.reasons;
    let llm = "not_used";
    // A token that does not exist needs no reading; its rules reason says all there is.
    if (tier === "standard" && reading) {
      const written = await writeStandardReasons(
        deps.writers,
        {
          check: "token",
          tokenId,
          network: deps.network,
          name,
          symbol,
          memo: typeof reading.token.memo === "string" && reading.token.memo !== "" ? reading.token.memo.slice(0, 500) : null,
          verdict: rules.verdict,
          score: rules.score,
          findings: rules.findings,
        },
        deps.onUsage,
        deps.onLlmFailure,
      );
      if (written.status === "down") return { kind: "llm_down", ...(written.cause && { cause: written.cause }) };
      if (written.status === "ok") {
        // The model writes the reasons; a gap in what the rules could read is stated regardless.
        reasons = [...written.reasons, ...rules.reasons.filter((r) => r === HOLDERS_UNREAD_REASON)];
        llm = written.model;
      } else {
        llm = "unavailable";
      }
    }

    return {
      kind: "result",
      result: {
        checkId: randomUUID(),
        check: "token",
        tier,
        network: deps.network,
        token: { id: tokenId, name, symbol },
        verdict: rules.verdict,
        score: rules.score,
        confidence: rules.confidence,
        reasons,
        findings: rules.findings.map((f) => ({ code: f.code, severity: f.severity })),
        // With bought holders, the payment for them replaces the mirror's holder read.
        evidence: [hashscanToken(deps.network, tokenId), ...(paid ? [reading!.sources[0]!, paid.evidence] : (reading?.sources ?? []))],
        llm,
        labelSetVersion: deps.labelSetVersion,
        checkedAt: new Date(now()).toISOString(),
      },
    };
  };
}
