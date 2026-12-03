import { describe, expect, it } from "vitest";
import {
  ACTIVITY_UNREAD_REASON,
  CONTRACT_UNREAD_REASON,
  evaluateAddress,
  NO_EVIDENCE_REASON,
  NO_LABEL_SET_REASON,
  notFoundResult,
  type AddressFacts,
  type LabelHit,
  type MirrorAccount,
} from "../src/checks/addressRules.js";

const NOW = Date.UTC(2026, 11, 3, 12);
const DAY = 86_400;
const ts = (daysAgo: number) => `${NOW / 1000 - daysAgo * DAY}.000000000`;

/** A plain account: a year old, one ED25519 key, active yesterday, not a contract, no labels. */
function facts(over: Partial<AddressFacts> = {}, account: Partial<MirrorAccount> = {}): AddressFacts {
  return {
    account: {
      account: "0.0.7001",
      evm_address: "0x" + "ab".repeat(20),
      created_timestamp: ts(365),
      deleted: false,
      key: { _type: "ED25519", key: "cd".repeat(32) },
      memo: "",
      receiver_sig_required: false,
      ...account,
    },
    isContract: false,
    activity: { timestamps: [ts(1), ts(3)], truncated: false },
    labels: [],
    pastVerdicts: [],
    ...over,
  };
}

const hit = (tier: LabelHit["tier"], label = "illicit"): LabelHit => ({ label, category: "scam", tier, source: "test list", sourceUrl: null });
const codes = (f: AddressFacts) => evaluateAddress(f, NOW).findings.map((x) => x.code);

describe("address rules", () => {
  it("finds no evidence of risk in a plain account and never says safe", () => {
    const r = evaluateAddress(facts(), NOW);
    expect(r).toMatchObject({ verdict: "allow", score: 0, confidence: "high", findings: [], reasons: [NO_EVIDENCE_REASON] });
    expect(r.reasons.join(" ")).not.toMatch(/\bsafe\b/i);
  });

  describe("account age", () => {
    it("flags an account under a day old as high", () => {
      expect(evaluateAddress(facts({}, { created_timestamp: ts(0.5) }), NOW).findings[0]).toMatchObject({ code: "account_age_new", points: 20 });
    });
    it("flags an account under a week old as medium, with its age in days", () => {
      const f = evaluateAddress(facts({}, { created_timestamp: ts(3) }), NOW).findings[0];
      expect(f).toMatchObject({ code: "account_age_young", severity: "medium" });
      expect(f?.reason).toContain("3 days ago");
    });
    it("lowers confidence when the creation time is missing or unreadable", () => {
      expect(evaluateAddress(facts({}, { created_timestamp: null }), NOW).confidence).toBe("medium");
      expect(evaluateAddress(facts({}, { created_timestamp: "yesterday" }), NOW).confidence).toBe("medium");
    });
  });

  describe("key structure", () => {
    it("flags a keyless account that is not a contract", () => {
      expect(codes(facts({}, { key: null }))).toEqual(["no_key"]);
    });
    it("does not flag a keyless contract", () => {
      expect(codes(facts({ isContract: true }, { key: null }))).toEqual(["contract"]);
    });
    it("notes a key list or threshold key without scoring it", () => {
      const r = evaluateAddress(facts({}, { key: { _type: "ProtobufEncoded", key: "00" } }), NOW);
      expect(r.findings).toEqual([expect.objectContaining({ code: "complex_key", severity: "info", points: 0 })]);
      expect(r.reasons[0]).toBe(NO_EVIDENCE_REASON);
      expect(r.verdict).toBe("allow");
    });
  });

  describe("recent activity", () => {
    it("flags an account with no transactions", () => {
      expect(codes(facts({ activity: { timestamps: [], truncated: false } }))).toEqual(["no_activity"]);
    });
    it("dates activity from the newest parseable entry, whatever the order", () => {
      expect(codes(facts({ activity: { timestamps: ["bad", ts(200), ts(2)], truncated: false } }))).toEqual([]);
      expect(codes(facts({ activity: { timestamps: ["bad"], truncated: false } }))).toEqual(["no_activity"]);
    });
    it("flags a dormant account with its idle time", () => {
      const r = evaluateAddress(facts({ activity: { timestamps: [ts(200)], truncated: false } }), NOW);
      expect(r.findings[0]).toMatchObject({ code: "dormant", severity: "low" });
      expect(r.findings[0]?.reason).toContain("200 days ago");
    });
    it("says when activity could not be read and lowers confidence", () => {
      const r = evaluateAddress(facts({ activity: null }), NOW);
      expect(r.confidence).toBe("medium");
      expect(r.reasons).toContain(ACTIVITY_UNREAD_REASON);
    });
  });

  describe("contract or not", () => {
    it("flags a contract as low", () => {
      expect(evaluateAddress(facts({ isContract: true }), NOW).findings).toEqual([expect.objectContaining({ code: "contract", severity: "low" })]);
    });
    it("says when the contract check could not run", () => {
      const r = evaluateAddress(facts({ isContract: null }), NOW);
      expect(r.confidence).toBe("medium");
      expect(r.reasons).toContain(CONTRACT_UNREAD_REASON);
    });
  });

  describe("account state", () => {
    it("blocks a deleted account", () => {
      expect(evaluateAddress(facts({}, { deleted: true }), NOW)).toMatchObject({ verdict: "block", score: 100 });
    });
    it("notes receiver signature required without scoring it", () => {
      expect(evaluateAddress(facts({}, { receiver_sig_required: true }), NOW)).toMatchObject({ verdict: "allow", score: 0 });
    });
  });

  describe("past Preflight verdicts", () => {
    it("reports past verdicts without changing the score", () => {
      const r = evaluateAddress(
        facts({ pastVerdicts: [{ verdict: "block", checkedAt: "2026-12-02T10:00:00.000Z" }, { verdict: "allow", checkedAt: "2026-12-01T10:00:00.000Z" }] }),
        NOW,
      );
      expect(r).toMatchObject({ verdict: "allow", score: 0 });
      expect(r.findings[0]?.reason).toBe(
        "Preflight has checked this account 2 times before; the latest verdict was block on 2026-12-02. 1 of 2 past checks returned block.",
      );
    });
    it("adds nothing when the account was never checked", () => {
      expect(codes(facts({ pastVerdicts: [] }))).toEqual([]);
      expect(codes(facts({ pastVerdicts: null }))).toEqual([]);
    });
  });

  describe("behaviour signals combine", () => {
    it("warns on a new account with no history", () => {
      const r = evaluateAddress(facts({ activity: { timestamps: [], truncated: false } }, { created_timestamp: ts(0.1) }), NOW);
      expect(r).toMatchObject({ verdict: "warn", score: 30 });
      expect(r.findings.map((f) => f.code)).toEqual(["account_age_new", "no_activity"]);
    });
  });

  describe("label-set hooks", () => {
    it("blocks on a tier 1, 2 or 3 hit and cites the source", () => {
      for (const tier of [1, 2, 3] as const) {
        const r = evaluateAddress(facts({ labels: [hit(tier)] }), NOW);
        expect(r).toMatchObject({ verdict: "block", score: 100 });
        expect(r.findings[0]).toMatchObject({ code: `label_tier${tier}`, severity: "critical" });
        expect(r.reasons[0]).toContain("source: test list");
      }
    });
    it("warns on a tier 5 exposure hit alone", () => {
      expect(evaluateAddress(facts({ labels: [hit(5, "exposure-1hop")] }), NOW)).toMatchObject({ verdict: "warn", score: 25 });
    });
    it("allows a tier 4 must-pass account over behaviour signals", () => {
      const r = evaluateAddress(facts({ labels: [hit(4, "must-pass")], activity: { timestamps: [], truncated: false } }, { created_timestamp: ts(0.1) }), NOW);
      expect(r).toMatchObject({ verdict: "allow", score: 24 });
    });
    it("never lets tier 4 override tier 5 exposure", () => {
      expect(evaluateAddress(facts({ labels: [hit(4, "must-pass"), hit(5, "exposure-1hop")] }), NOW)).toMatchObject({ verdict: "warn", score: 25 });
    });
    it("never lets tier 4 override a tier 1-3 hit or a deleted account", () => {
      expect(evaluateAddress(facts({ labels: [hit(4, "must-pass"), hit(1, "sanctioned")] }), NOW).verdict).toBe("block");
      expect(evaluateAddress(facts({ labels: [hit(4, "must-pass")] }, { deleted: true }), NOW).verdict).toBe("block");
    });
    it("says when no label set is loaded and lowers confidence", () => {
      const r = evaluateAddress(facts({ labels: null }), NOW);
      expect(r.confidence).toBe("medium");
      expect(r.reasons).toEqual([NO_EVIDENCE_REASON, NO_LABEL_SET_REASON]);
    });
  });

  describe("not found", () => {
    it("blocks an unknown account ID", () => {
      expect(notFoundResult("0.0.99", "hedera:testnet", [])).toMatchObject({ verdict: "block", score: 100, confidence: "high" });
    });
    it("warns on an unknown EVM address, which a payment would turn into a new account", () => {
      const r = notFoundResult("0x" + "ef".repeat(20), "hedera:testnet", []);
      expect(r).toMatchObject({ verdict: "warn", score: 50, confidence: "medium" });
      expect(r.reasons[0]).toContain("create a new account");
    });
    it("blocks an unknown EVM address with a tier 1 label, the usual case for a sanctioned ETH address", () => {
      const r = notFoundResult("0x" + "ef".repeat(20), "hedera:testnet", [hit(1, "sanctioned")]);
      expect(r).toMatchObject({ verdict: "block", score: 100 });
      expect(r.findings.map((f) => f.code)).toEqual(["label_tier1", "not_found"]);
    });
    it("blocks an unknown long-zero address, which names an account number, not a new alias", () => {
      const r = notFoundResult("0x0000000000000000000000000000000000001b59", "hedera:testnet", []);
      expect(r).toMatchObject({ verdict: "block", score: 100 });
      expect(r.reasons[0]).toContain("would fail");
    });
    it("blocks an unknown EVM address with tier 5 exposure, and ignores tier 4", () => {
      expect(notFoundResult("0x" + "ef".repeat(20), "hedera:testnet", [hit(5)])).toMatchObject({ verdict: "block", score: 75 });
      expect(notFoundResult("0x" + "ef".repeat(20), "hedera:testnet", [hit(4, "must-pass")])).toMatchObject({ verdict: "warn", score: 50 });
    });
    it("says when no label set was checked", () => {
      const r = notFoundResult("0.0.99", "hedera:testnet", null);
      expect(r.confidence).toBe("medium");
      expect(r.reasons).toContain(NO_LABEL_SET_REASON);
    });
  });
});
