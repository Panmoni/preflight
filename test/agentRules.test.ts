import { describe, expect, it } from "vitest";
import {
  evaluateAgent,
  HCS14_STANDARD_REASON,
  NO_EVIDENCE_REASON,
  PAYMENTS_UNREAD_REASON,
  QUICK_SCOPE_REASON,
  REPUTATION_UNREAD_REASON,
  type Erc8004Facts,
  type Hcs14Facts,
} from "../src/checks/agentRules.js";
import { ERC8004_AGENT_REGISTRY, ERC8004_REGISTRATION_TYPE } from "../src/identity.js";

const WALLET = "0x" + "ab".repeat(20);

/** A registered agent whose file points back at it, with a wallet; Quick (no reputation read). */
function erc(over: Partial<Erc8004Facts> = {}, file: Record<string, unknown> = {}): Erc8004Facts {
  return {
    kind: "erc8004",
    agentId: 7,
    owner: "0x" + "cd".repeat(20),
    registrationUri: "https://agent.example/card.json",
    registration: {
      status: "ok",
      file: { type: ERC8004_REGISTRATION_TYPE, name: "Agent", active: true, registrations: [{ agentId: 7, agentRegistry: ERC8004_AGENT_REGISTRY }], ...file },
    },
    wallet: WALLET,
    ...over,
  };
}

const standard = (over: Partial<Erc8004Facts> = {}, file: Record<string, unknown> = {}) =>
  erc({ reputation: { clients: 3, clientsRead: 3, count: 5, value: 92 }, payments: { receipts: 4, transactionsRead: 100, truncated: true }, ...over }, file);

const codes = (f: Erc8004Facts | Hcs14Facts) => evaluateAgent(f).findings.map((x) => x.code);

describe("ERC-8004 agent, Quick", () => {
  it("blocks an agent ID no one registered, with high confidence", () => {
    const r = evaluateAgent(erc({ owner: null, registration: null, registrationUri: null, wallet: null }));
    expect(r).toMatchObject({ verdict: "block", score: 100, confidence: "high" });
    expect(r.reasons[0]).toMatch(/No agent with ID 7 is registered/);
  });

  it("allows a registered agent whose file points back at it, at medium confidence, and says Quick is identity only", () => {
    const r = evaluateAgent(erc());
    expect(r).toMatchObject({ verdict: "allow", score: 0, confidence: "medium" });
    expect(r.reasons[0]).toBe(NO_EVIDENCE_REASON);
    expect(r.reasons).toContain(QUICK_SCOPE_REASON);
    expect(codes(erc())).toEqual(["registration_backref"]);
  });

  it("matches the registry case-insensitively and the agent ID as a string", () => {
    const f = erc({}, { registrations: [{ agentId: "7", agentRegistry: ERC8004_AGENT_REGISTRY.toLowerCase() }] });
    expect(codes(f)).toEqual(["registration_backref"]);
  });

  it("warns when the file names other registrations but not this one", () => {
    const r = evaluateAgent(erc({}, { registrations: [{ agentId: 8, agentRegistry: ERC8004_AGENT_REGISTRY }] }));
    expect(r.verdict).toBe("warn");
    expect(r.findings[0]!.code).toBe("registration_mismatch");
  });

  it("notes a file with no back-reference without warning on it alone", () => {
    const r = evaluateAgent(erc({}, { registrations: undefined }));
    expect(r.verdict).toBe("allow");
    expect(r.findings.map((x) => x.code)).toEqual(["registration_no_backref"]);
  });

  it("warns on an unreadable file, a missing URI or a file that is not ERC-8004", () => {
    expect(evaluateAgent(erc({ registration: { status: "unreadable", detail: "timeout" } })).verdict).toBe("warn");
    expect(codes(erc({ registrationUri: null, registration: null }))).toEqual(["no_registration_uri"]);
    expect(codes(erc({}, { type: "something-else" }))).toContain("registration_not_erc8004");
  });

  it("warns on an agent its own file marks inactive", () => {
    const r = evaluateAgent(erc({}, { active: false }));
    expect(r.verdict).toBe("warn");
    expect(r.findings[0]!.code).toBe("agent_inactive");
  });

  it("notes a missing agent wallet", () => {
    expect(codes(erc({ wallet: null }))).toContain("no_agent_wallet");
  });
});

describe("ERC-8004 agent, Standard", () => {
  it("allows good feedback and settled payments, at high confidence, without the Quick note", () => {
    const r = evaluateAgent(standard());
    expect(r).toMatchObject({ verdict: "allow", score: 0, confidence: "high" });
    expect(r.reasons).not.toContain(QUICK_SCOPE_REASON);
    expect(r.reasons.join(" ")).toMatch(/5 feedback entries from 3 clients average 92/);
    expect(r.reasons.join(" ")).toMatch(/received 4 USDC payments in its last 100 transactions/);
  });

  it("warns on poor feedback, including a negative average", () => {
    expect(evaluateAgent(standard({ reputation: { clients: 2, clientsRead: 2, count: 2, value: 31 } })).verdict).toBe("warn");
    const r = evaluateAgent(standard({ reputation: { clients: 1, clientsRead: 1, count: 1, value: -12.5 } }));
    expect(r.findings[0]).toMatchObject({ code: "poor_feedback", severity: "high" });
    expect(r.reasons[0]).toMatch(/1 feedback entry from 1 client average -12.5/);
  });

  it("says when the summary covered only some clients", () => {
    const r = evaluateAgent(standard({ reputation: { clients: 250, clientsRead: 100, count: 300, value: 60 } }));
    expect(r.findings.map((x) => x.code)).toContain("mixed_feedback");
    expect(r.reasons.join(" ")).toMatch(/from 100 of its 250 clients/);
  });

  it("warns on no feedback and no payments when the file also lacks a back-reference", () => {
    const r = evaluateAgent(
      standard({ reputation: { clients: 0, clientsRead: 0, count: 0, value: 0 }, payments: { receipts: 0, transactionsRead: 12, truncated: false } }, { registrations: [] }),
    );
    expect(r).toMatchObject({ verdict: "warn", score: 30 });
    expect(r.reasons.join(" ")).toMatch(/no USDC payments in its 12 transactions/);
  });

  it("drops to medium confidence and says what it could not read", () => {
    const r = evaluateAgent(standard({ reputation: null, payments: null }));
    expect(r).toMatchObject({ verdict: "allow", confidence: "medium" });
    expect(r.reasons).toEqual(expect.arrayContaining([REPUTATION_UNREAD_REASON, PAYMENTS_UNREAD_REASON]));
  });

  it("keeps high confidence with no wallet, since there are no payments to read", () => {
    expect(evaluateAgent(standard({ wallet: null, payments: undefined })).confidence).toBe("high");
  });
});

describe("HCS-14 agent", () => {
  const listed = (over: Partial<Hcs14Facts["listing"] & object> = {}, standardTier = false): Hcs14Facts => ({
    kind: "hcs14",
    uaid: "uaid:aid:abc",
    listing: { uaid: "uaid:aid:abc", registry: "hashgraph-online", name: "Agent", status: "active", rating: 4, totalInteractions: 12, ...over },
    standard: standardTier,
  });

  it("blocks a UAID the broker does not know", () => {
    const r = evaluateAgent({ kind: "hcs14", uaid: "uaid:aid:abc", listing: null, standard: false });
    expect(r).toMatchObject({ verdict: "block", confidence: "high" });
    expect(r.reasons[0]).toMatch(/not in the HOL Registry Broker/);
  });

  it("allows a listed, active agent at medium confidence", () => {
    const r = evaluateAgent(listed());
    expect(r).toMatchObject({ verdict: "allow", confidence: "medium" });
    expect(r.reasons).toContain(QUICK_SCOPE_REASON);
    expect(r.reasons.join(" ")).toMatch(/through the hashgraph-online registry\./);
    // The lister's free-text name never reaches the signed reasons.
    expect(r.reasons.join(" ")).not.toContain('"Agent"');
  });

  it("warns on a listing that is not active", () => {
    expect(evaluateAgent(listed({ status: "inactive" })).verdict).toBe("warn");
  });

  it("reports the broker's numbers on Standard as unscored and says why there is no on-chain read", () => {
    const r = evaluateAgent(listed({}, true));
    expect(r.score).toBe(0);
    expect(r.reasons.join(" ")).toMatch(/broker reports 12 interactions and a rating of 4/);
    expect(r.reasons).toContain(HCS14_STANDARD_REASON);
  });
});
