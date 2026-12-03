// Token check: a stub until the real Quick and Standard tiers land. It does no
// lookups and says so, so a paid caller never mistakes it for a real verdict.

import { randomUUID } from "node:crypto";

export interface TokenCheckInput {
  tokenId: string;
}

export interface CheckResult {
  checkId: string;
  verdict: "allow" | "warn" | "block";
  score: number;
  confidence: "none" | "low" | "medium" | "high";
  reasons: string[];
  evidence: string[];
}

export const TOKEN_ID = /^0\.0\.\d{1,19}$/;

export async function runTokenCheck(input: TokenCheckInput): Promise<CheckResult> {
  return {
    checkId: randomUUID(),
    verdict: "warn",
    score: 50,
    confidence: "none",
    reasons: [`Stub check: no rules ran against token ${input.tokenId}, so there is no evidence either way.`],
    evidence: [],
  };
}
