import { describe, expect, it } from "vitest";
import {
  evaluateToken,
  mirrorTimestampMs,
  NO_EVIDENCE_REASON,
  notFoundResult,
  type HolderSnapshot,
  type MirrorToken,
} from "../src/checks/tokenRules.js";

const NOW = Date.UTC(2026, 11, 3, 12);
const DAY = 86_400;
const KEY = { _type: "ED25519", key: "ab".repeat(32) };

/** A plain token: no keys, no fees, a year old, widely held. */
function token(over: Partial<MirrorToken> = {}): MirrorToken {
  return {
    token_id: "0.0.5001",
    name: "Plain",
    symbol: "PLN",
    type: "FUNGIBLE_COMMON",
    deleted: false,
    created_timestamp: `${NOW / 1000 - 365 * DAY}.000000000`,
    treasury_account_id: "0.0.5000",
    total_supply: "1000000",
    admin_key: null,
    freeze_key: null,
    wipe_key: null,
    supply_key: null,
    pause_key: null,
    kyc_key: null,
    fee_schedule_key: null,
    freeze_default: false,
    pause_status: "NOT_APPLICABLE",
    custom_fees: { fixed_fees: [], fractional_fees: [], royalty_fees: [] },
    ...over,
  };
}

const spread: HolderSnapshot = { balances: [{ account: "0.0.6001", balance: 20_000 }], truncated: false };

const codes = (t: MirrorToken, h: HolderSnapshot | null = spread) => evaluateToken(t, h, NOW).findings.map((f) => f.code);

describe("evaluateToken", () => {
  it("allows a token with no findings and says no evidence of risk, never safe", () => {
    const r = evaluateToken(token(), spread, NOW);
    expect(r).toMatchObject({ verdict: "allow", score: 0, confidence: "high", findings: [] });
    expect(r.reasons).toEqual([NO_EVIDENCE_REASON]);
    expect(r.reasons.join(" ")).not.toMatch(/\bsafe\b/i);
  });

  it("flags each control key", () => {
    const keyed = token({ admin_key: KEY, freeze_key: KEY, wipe_key: KEY, supply_key: KEY, pause_key: KEY, kyc_key: KEY, fee_schedule_key: KEY });
    expect(codes(keyed)).toEqual(["wipe_key", "freeze_key", "pause_key", "kyc_key", "supply_key", "admin_key", "fee_schedule_key"]);
  });

  it("caps control keys at a warn, so a fully keyed stablecoin is not blocked on keys alone", () => {
    const r = evaluateToken(
      token({ admin_key: KEY, freeze_key: KEY, wipe_key: KEY, supply_key: KEY, pause_key: KEY, kyc_key: KEY, fee_schedule_key: KEY }),
      spread,
      NOW,
    );
    expect(r.score).toBe(50);
    expect(r.verdict).toBe("warn");
  });

  it("warns on a wipe key alone", () => {
    const r = evaluateToken(token({ wipe_key: KEY }), spread, NOW);
    expect(r).toMatchObject({ verdict: "warn", score: 25 });
  });

  it("ignores the supply key on an NFT collection, where minting is normal", () => {
    expect(codes(token({ type: "NON_FUNGIBLE_UNIQUE", supply_key: KEY }))).toEqual([]);
  });

  it("blocks a fractional fee of 10% or more and warns on a smaller one", () => {
    const high = evaluateToken(token({ custom_fees: { fractional_fees: [{ amount: { numerator: 1, denominator: 10 } }] } }), spread, NOW);
    expect(high.verdict).toBe("block");
    expect(high.reasons[0]).toContain("10%");
    const low = evaluateToken(token({ custom_fees: { fractional_fees: [{ amount: { numerator: 1, denominator: 100 } }] } }), spread, NOW);
    expect(low.findings.map((f) => f.code)).toEqual(["fractional_fee"]);
    expect(low.reasons[0]).toContain("1.0%");
  });

  it("flags fixed and royalty fees", () => {
    expect(codes(token({ custom_fees: { fixed_fees: [{ amount: 5 }, { amount: 1 }], royalty_fees: [{}] } }))).toEqual([
      "fixed_fee",
      "royalty_fee",
    ]);
  });

  it("measures top-holder concentration and names the treasury's share", () => {
    const whale: HolderSnapshot = {
      balances: [
        { account: "0.0.6001", balance: 50_000 },
        { account: "0.0.5000", balance: 900_000 },
      ],
      truncated: false,
    };
    const r = evaluateToken(token(), whale, NOW);
    expect(r.findings.map((f) => f.code)).toEqual(["holder_concentration_high"]);
    expect(r.reasons[0]).toBe("The top 2 holders own 95% of the supply. The treasury account alone holds 90%.");

    const half: HolderSnapshot = { balances: [{ account: "0.0.6001", balance: 600_000 }], truncated: false };
    expect(codes(token(), half)).toEqual(["holder_concentration"]);
  });

  it("skips holder concentration for an NFT collection, whose treasury normally holds the serials", () => {
    const treasury: HolderSnapshot = { balances: [{ account: "0.0.5000", balance: 1_000_000 }], truncated: false };
    expect(codes(token({ type: "NON_FUNGIBLE_UNIQUE" }), treasury)).toEqual([]);
  });

  it("says one day, not one days", () => {
    expect(evaluateToken(token({ created_timestamp: `${NOW / 1000 - 1.5 * DAY}.0` }), spread, NOW).reasons[0]).toBe(
      "The token was created 1 day ago.",
    );
  });

  it("uses only the top 10 holders for concentration", () => {
    const many: HolderSnapshot = {
      balances: Array.from({ length: 12 }, (_, i) => ({ account: `0.0.${7000 + i}`, balance: 60_000 })),
      truncated: false,
    };
    // 10 × 60k = 60% of supply, not 12 × 60k = 72%.
    expect(evaluateToken(token(), many, NOW).reasons[0]).toContain("top 10 holders own 60%");
  });

  it("drops confidence to medium when holders are missing or cut short", () => {
    expect(evaluateToken(token(), null, NOW).confidence).toBe("medium");
    expect(evaluateToken(token(), null, NOW).reasons).toContain(
      "Holder balances could not be read, so holder concentration was not checked.",
    );
    expect(evaluateToken(token(), { ...spread, truncated: true }, NOW).confidence).toBe("medium");
  });

  it("flags a token under a day old and under a week old", () => {
    expect(codes(token({ created_timestamp: `${NOW / 1000 - 3600}.000000000` }))).toEqual(["token_age_new"]);
    expect(codes(token({ created_timestamp: `${NOW / 1000 - 3 * DAY}.5` }))).toEqual(["token_age_young"]);
  });

  it("blocks a deleted or paused token", () => {
    expect(evaluateToken(token({ deleted: true }), spread, NOW)).toMatchObject({ verdict: "block", score: 100 });
    expect(evaluateToken(token({ pause_key: KEY, pause_status: "PAUSED" }), spread, NOW).verdict).toBe("block");
  });

  it("flags freeze-by-default only when a freeze key exists", () => {
    expect(codes(token({ freeze_default: true }))).toEqual([]);
    expect(codes(token({ freeze_default: true, freeze_key: KEY }))).toEqual(["freeze_key", "freeze_default"]);
  });

  it("blocks a new, keyed, concentrated token on its total score", () => {
    const rug = token({
      created_timestamp: `${NOW / 1000 - 600}.0`,
      wipe_key: KEY,
      supply_key: KEY,
      admin_key: KEY,
    });
    const whale: HolderSnapshot = { balances: [{ account: "0.0.5000", balance: 990_000 }], truncated: false };
    const r = evaluateToken(rug, whale, NOW);
    expect(r.score).toBe(85);
    expect(r.verdict).toBe("block");
  });
});

describe("notFoundResult", () => {
  it("blocks an unknown token ID", () => {
    expect(notFoundResult("0.0.1", "hedera:testnet")).toMatchObject({ verdict: "block", score: 100, confidence: "high" });
  });
});

describe("mirrorTimestampMs", () => {
  it("parses seconds.nanoseconds and rejects junk", () => {
    expect(mirrorTimestampMs("1700000000.123456789")).toBe(1_700_000_000_123);
    expect(mirrorTimestampMs("nope")).toBeNull();
    expect(mirrorTimestampMs(null)).toBeNull();
  });
});
