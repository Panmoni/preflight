// Agent rules engine: pure functions, no I/O. What the registries say about an
// agent identity in, a scored verdict out.
//
// Quick answers "is this agent who it says it is": does the ERC-8004 entry or
// HCS-14 UAID resolve, and does its registration file point back at it.
// Standard adds "does it deliver": ERC-8004 reputation feedback and the USDC
// payments its wallet has received. No LLM runs on this check.

import { ERC8004_AGENT_REGISTRY, ERC8004_REGISTRATION_TYPE } from "../identity.js";
import type { Confidence, Finding, RulesResult, Verdict } from "./tokenRules.js";

/** The registration file as fetched; its fields are untrusted and read defensively. */
export type RegistrationRead = { status: "ok"; file: Record<string, unknown> } | { status: "unreadable"; detail: string };

export interface ReputationFacts {
  /** Clients that left feedback, per getClients. */
  clients: number;
  /** Clients the summary covered; fewer than `clients` when the list was capped. */
  clientsRead: number;
  /** Feedback entries the summary counted. */
  count: number;
  /** Their average value; most clients score 0-100. */
  value: number;
}

export interface PaymentFacts {
  /** Incoming USDC transfers among the transactions read. */
  receipts: number;
  /** Transactions read, newest first. */
  transactionsRead: number;
  /** True when the account has older transactions than those read. */
  truncated: boolean;
}

export interface Erc8004Facts {
  kind: "erc8004";
  agentId: number;
  /** Null when ownerOf reverts: no agent has this ID. */
  owner: string | null;
  registrationUri: string | null;
  /** Null when the agent is not registered or has no URI. */
  registration: RegistrationRead | null;
  /** Null when no agent wallet is set. */
  wallet: string | null;
  /** Standard only. Undefined on Quick; null when the read failed. */
  reputation?: ReputationFacts | null;
  /** Standard only. Undefined on Quick or with no wallet; null when the read failed. */
  payments?: PaymentFacts | null;
}

export interface HolListing {
  /** The broker's canonical UAID for the listing. */
  uaid: string;
  registry: string;
  name: string | null;
  status: string | null;
  rating: number | null;
  totalInteractions: number | null;
}

export interface Hcs14Facts {
  kind: "hcs14";
  uaid: string;
  /** Null when the broker does not know the UAID. */
  listing: HolListing | null;
  standard: boolean;
}

export type AgentFacts = Erc8004Facts | Hcs14Facts;

export const NO_EVIDENCE_REASON = "No evidence of risk found in what was checked.";
export const REPUTATION_UNREAD_REASON = "On-chain reputation feedback could not be read.";
export const PAYMENTS_UNREAD_REASON = "Payments to the agent's wallet could not be read, so its record of paid jobs was not checked.";
export const QUICK_SCOPE_REASON = "Quick checks identity only; Standard adds reputation feedback and settled payments.";
export const HCS14_STANDARD_REASON =
  "On-chain reputation and settled payments are read for ERC-8004 identities only; this agent was checked by its HCS-14 UAID.";

const BLOCK_AT = 70;
const WARN_AT = 25;
const POOR_FEEDBACK_BELOW = 50;
const GOOD_FEEDBACK_FROM = 80;

const rank = (s: Finding["severity"]) => ["critical", "high", "medium", "low", "info"].indexOf(s);

/** The registration file's own claims: type, active flag and its back-reference to this entry. */
export function registrationFindings(agentId: number, uri: string | null, reg: RegistrationRead | null): Finding[] {
  if (uri === null || uri === "") {
    return [{ code: "no_registration_uri", severity: "medium", points: 30, reason: "The agent has no registration file URI, so its name, endpoints and claims cannot be read." }];
  }
  if (reg === null || reg.status === "unreadable") {
    return [{ code: "registration_unreadable", severity: "medium", points: 30, reason: "The agent's registration file could not be read, so its name, endpoints and claims are unverified." }];
  }
  const f = reg.file;
  const out: Finding[] = [];
  if (f.type !== ERC8004_REGISTRATION_TYPE) {
    out.push({ code: "registration_not_erc8004", severity: "medium", points: 30, reason: "The agent's registration file is not an ERC-8004 registration (its type field does not match)." });
  }
  if (f.active === false) {
    out.push({ code: "agent_inactive", severity: "high", points: 40, reason: "The agent's own registration file marks it inactive." });
  }
  const regs = Array.isArray(f.registrations) ? (f.registrations as unknown[]) : [];
  const names = (r: unknown) => {
    const x = r as { agentId?: unknown; agentRegistry?: unknown } | null;
    return Number(x?.agentId) === agentId && typeof x?.agentRegistry === "string" && x.agentRegistry.toLowerCase() === ERC8004_AGENT_REGISTRY.toLowerCase();
  };
  if (regs.some(names)) {
    out.push({ code: "registration_backref", severity: "info", points: 0, reason: "The registration file names this agent ID, so the file and the on-chain entry point at each other." });
  } else if (regs.length > 0) {
    out.push({ code: "registration_mismatch", severity: "high", points: 45, reason: "The registration file names other agent registrations but not this one, so it may belong to a different agent." });
  } else {
    out.push({ code: "registration_no_backref", severity: "low", points: 10, reason: "The registration file does not name this agent ID, so nothing ties the file back to this on-chain entry." });
  }
  return out;
}

export function reputationFindings(rep: ReputationFacts): Finding[] {
  if (rep.count === 0) {
    return [{ code: "no_feedback", severity: "low", points: 10, reason: "No client has left ERC-8004 reputation feedback for this agent, so it has no track record to read." }];
  }
  const avg = Number(rep.value.toFixed(2));
  const of = rep.clientsRead < rep.clients ? `${rep.clientsRead} of its ${rep.clients} clients` : `${rep.clients} client${rep.clients === 1 ? "" : "s"}`;
  const said = `${rep.count} feedback entr${rep.count === 1 ? "y" : "ies"} from ${of} average ${avg} (most clients score 0-100).`;
  if (avg < POOR_FEEDBACK_BELOW) return [{ code: "poor_feedback", severity: "high", points: 45, reason: `Poor reputation: ${said}` }];
  if (avg < GOOD_FEEDBACK_FROM) return [{ code: "mixed_feedback", severity: "low", points: 10, reason: `Mixed reputation: ${said}` }];
  return [{ code: "good_feedback", severity: "info", points: 0, reason: `Good reputation: ${said}` }];
}

export function paymentFindings(p: PaymentFacts): Finding[] {
  const window = `${p.truncated ? "last " : ""}${p.transactionsRead} transaction${p.transactionsRead === 1 ? "" : "s"}`;
  if (p.receipts === 0) {
    return [{ code: "no_settled_payments", severity: "low", points: 10, reason: `The agent's wallet received no USDC payments in its ${window}, so there is no on-chain record of paid jobs.` }];
  }
  return [{ code: "settled_payments", severity: "info", points: 0, reason: `The agent's wallet received ${p.receipts} USDC payment${p.receipts === 1 ? "" : "s"} in its ${window}.` }];
}

function score(findings: Finding[]): { verdict: Verdict; score: number; findings: Finding[] } {
  const total = Math.min(100, findings.reduce((s, x) => s + x.points, 0));
  const critical = findings.some((x) => x.severity === "critical");
  const verdict: Verdict = critical || total >= BLOCK_AT ? "block" : total >= WARN_AT ? "warn" : "allow";
  return { verdict, score: total, findings: [...findings].sort((a, b) => rank(a.severity) - rank(b.severity)) };
}

function reasonsOf(findings: Finding[], gaps: string[]): string[] {
  const scored = findings.some((x) => x.severity !== "info");
  return [...(scored ? [] : [NO_EVIDENCE_REASON]), ...findings.map((x) => x.reason), ...gaps];
}

export function evaluateErc8004(f: Erc8004Facts): RulesResult {
  if (f.owner === null) {
    const reason = `No agent with ID ${f.agentId} is registered in the ERC-8004 IdentityRegistry on Hedera testnet.`;
    return { verdict: "block", score: 100, confidence: "high", findings: [{ code: "not_registered", severity: "critical", points: 100, reason }], reasons: [reason] };
  }
  const findings = registrationFindings(f.agentId, f.registrationUri, f.registration);
  if (f.wallet === null) {
    findings.push({ code: "no_agent_wallet", severity: "info", points: 0, reason: "No agent wallet is set, so there is no on-chain address that takes this agent's payments." });
  }
  const standard = f.reputation !== undefined;
  const gaps: string[] = [];
  if (!standard) gaps.push(QUICK_SCOPE_REASON);
  if (f.reputation === null) gaps.push(REPUTATION_UNREAD_REASON);
  else if (f.reputation) findings.push(...reputationFindings(f.reputation));
  if (f.payments === null) gaps.push(PAYMENTS_UNREAD_REASON);
  else if (f.payments) findings.push(...paymentFindings(f.payments));

  const scored = score(findings);
  const fullyRead = standard && f.registration?.status === "ok" && f.reputation != null && (f.wallet === null || f.payments != null);
  const confidence: Confidence = fullyRead ? "high" : "medium";
  return { ...scored, confidence, reasons: reasonsOf(scored.findings, gaps) };
}

export function evaluateHcs14(f: Hcs14Facts): RulesResult {
  if (f.listing === null) {
    const reason = `UAID ${f.uaid} is not in the HOL Registry Broker, so this identity does not resolve.`;
    return { verdict: "block", score: 100, confidence: "high", findings: [{ code: "not_registered", severity: "critical", points: 100, reason }], reasons: [reason] };
  }
  const l = f.listing;
  const findings: Finding[] = [
    // The listing's name stays out of the signed reasons: it is the lister's free text.
    { code: "registry_listed", severity: "info", points: 0, reason: `Listed in the HOL Registry Broker through the ${l.registry} registry.` },
  ];
  if (l.status !== null && l.status !== "active") {
    findings.push({ code: "listing_inactive", severity: "medium", points: 30, reason: `The broker lists this agent's status as "${l.status}", not active.` });
  }
  if (f.standard && (l.totalInteractions !== null || l.rating !== null)) {
    findings.push({
      code: "broker_activity",
      severity: "info",
      points: 0,
      reason: `The broker reports ${l.totalInteractions ?? "no"} interactions and a rating of ${l.rating ?? "none"}; these are the broker's own numbers, not on-chain evidence.`,
    });
  }
  const scored = score(findings);
  return { ...scored, confidence: "medium", reasons: reasonsOf(scored.findings, [f.standard ? HCS14_STANDARD_REASON : QUICK_SCOPE_REASON]) };
}

export const evaluateAgent = (f: AgentFacts): RulesResult => (f.kind === "erc8004" ? evaluateErc8004(f) : evaluateHcs14(f));
