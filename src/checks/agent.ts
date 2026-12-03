// Agent check, Quick and Standard tiers: is this agent who it says it is, and does
// it deliver? An agent is named by its ERC-8004 agent ID (the IdentityRegistry on
// Hedera testnet; ERC-8004 has no Hedera mainnet deployment) or by its HCS-14
// UAID (resolved through the HOL Registry Broker).
//
// Quick: the identity resolves, and its registration file points back at it.
// Standard: adds ERC-8004 reputation feedback and the USDC payments the agent
// wallet has received. No LLM runs on this check, so it never answers llm_down.
// A registry that cannot be read throws, so the payment is not settled. That
// includes Standard's reputation read: without it Standard has nothing to sell
// over Quick. A failed payment read is reported in the result instead.

import { randomUUID } from "node:crypto";
import type { AgentRegistry } from "../agentRegistry.js";
import { displayName, ERC8004_REPUTATION_REGISTRY, shownUri } from "../agentRegistry.js";
import type { HederaNetwork } from "../config.js";
import { HOL_API } from "../hol.js";
import { ERC8004_AGENT_REGISTRY, ERC8004_IDENTITY_REGISTRY } from "../identity.js";
import { evaluateAgent, type AgentFacts, type PaymentFacts, type ReputationFacts } from "./agentRules.js";
import type { Tier } from "./token.js";
import type { Confidence, Severity, Verdict } from "./tokenRules.js";

/** Same shape the service accepts for its own HCS14_UAID (config.ts). */
export const UAID = /^uaid:(aid:[1-9A-HJ-NP-Za-km-z]+|did:[A-Za-z0-9._:%-]+)(;[A-Za-z0-9._:@=%/+-]+)*$/;
const MAX_UAID_LENGTH = 512;

export const isAgentId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
export const isUaid = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_UAID_LENGTH && UAID.test(v);

export type AgentCheckInput = ({ agentId: number } | { uaid: string }) & { tier: Tier };

export type AgentIdentityChecked =
  | { kind: "erc8004"; agentRegistry: string; agentId: number; owner: string | null; wallet: string | null; registrationUri: string | null; name: string | null }
  | { kind: "hcs14"; uaid: string; registry: string | null; name: string | null };

export interface AgentCheckResult {
  checkId: string;
  check: "agent";
  tier: Tier;
  /** The network Preflight serves; ERC-8004 identities are read from Hedera testnet whatever it is. */
  network: HederaNetwork;
  /** The agent checked. Not "agent": that key carries Preflight's own identity in every signed response. */
  subject: AgentIdentityChecked;
  verdict: Verdict;
  /** Risk score: 0 is no evidence of risk, 100 the most risk. */
  score: number;
  confidence: Confidence;
  reasons: string[];
  findings: Array<{ code: string; severity: Severity }>;
  /** Standard only, ERC-8004 only: what the reputation and payment reads found. payments is null when its read failed. */
  reputation?: ReputationFacts | null;
  payments?: PaymentFacts | null;
  /** Registry, registration-file and broker links to the data the rules read. */
  evidence: string[];
  /** Always "not_used": this check runs no LLM. Kept so every check's result has the field. */
  llm: "not_used";
  checkedAt: string;
}

export type AgentCheckOutcome = { kind: "result"; result: AgentCheckResult };

export type AgentCheck = (input: AgentCheckInput) => Promise<AgentCheckOutcome>;

export interface AgentCheckDeps {
  network: HederaNetwork;
  registry: AgentRegistry;
  now?: () => number;
}

const HASHSCAN = "https://hashscan.io/testnet/contract/";

function warn(fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ at: new Date().toISOString(), level: "warn", ...fields }));
}

/** A Standard-tier secondary read: a failure is reported in the result, never thrown. */
async function secondary<T>(what: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    warn({ event: `agent_${what}_failed`, error: String(err) });
    return null;
  }
}

/** Only an https registration URI is shown as evidence; data: URIs can be long and ipfs:// is not a link. */
const linkable = (uri: string | null) => (uri !== null && /^https:\/\//.test(uri) && uri.length <= 512 ? [uri] : []);

export function createAgentCheck(deps: AgentCheckDeps): AgentCheck {
  const now = deps.now ?? Date.now;
  const { registry } = deps;

  return async (input) => {
    const standard = input.tier === "standard";
    let facts: AgentFacts;
    let subject: AgentIdentityChecked;
    let evidence: string[];

    if ("agentId" in input) {
      const { agentId } = input;
      const entry = await registry.readEntry(agentId);
      const registration = entry.owner && entry.registrationUri ? await registry.readRegistration(entry.registrationUri) : null;
      let reputation: ReputationFacts | null | undefined;
      let payments: PaymentFacts | null | undefined;
      if (standard && entry.owner) {
        const wallet = entry.wallet;
        [reputation, payments] = await Promise.all([
          registry.readReputation(agentId),
          wallet ? secondary("payments", () => registry.readPayments(wallet)) : Promise.resolve(undefined),
        ]);
      }
      facts = { kind: "erc8004", agentId, owner: entry.owner, registrationUri: entry.registrationUri, registration, wallet: entry.wallet, reputation, payments };
      subject = {
        kind: "erc8004",
        agentRegistry: ERC8004_AGENT_REGISTRY,
        agentId,
        owner: entry.owner,
        wallet: entry.wallet,
        // Registrant-chosen text: shown only in a safe form.
        registrationUri: shownUri(entry.registrationUri),
        name: registration?.status === "ok" ? displayName(registration.file.name) : null,
      };
      evidence = [
        HASHSCAN + ERC8004_IDENTITY_REGISTRY,
        ...(standard && entry.owner ? [HASHSCAN + ERC8004_REPUTATION_REGISTRY] : []),
        ...linkable(entry.registrationUri),
      ];
    } else {
      const { uaid } = input;
      const listing = await registry.resolveUaid(uaid);
      facts = { kind: "hcs14", uaid, listing, standard };
      subject = { kind: "hcs14", uaid: listing?.uaid ?? uaid, registry: listing?.registry ?? null, name: listing?.name ?? null };
      evidence = [`${HOL_API}/resolve/${encodeURIComponent(uaid)}`];
    }

    const rules = evaluateAgent(facts);
    const result: AgentCheckResult = {
      checkId: randomUUID(),
      check: "agent",
      tier: input.tier,
      network: deps.network,
      subject,
      verdict: rules.verdict,
      score: rules.score,
      confidence: rules.confidence,
      reasons: rules.reasons,
      findings: rules.findings.map((f) => ({ code: f.code, severity: f.severity })),
      evidence,
      llm: "not_used",
      checkedAt: new Date(now()).toISOString(),
    };
    if (facts.kind === "erc8004" && facts.reputation !== undefined) {
      result.reputation = facts.reputation;
      if (facts.payments !== undefined) result.payments = facts.payments;
    }
    return { kind: "result", result };
  };
}
