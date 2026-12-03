import { describe, expect, it } from "vitest";
import type { RecentTransaction } from "../src/checks/addressRules.js";
import type { DecodedTx } from "../src/checks/txDecode.js";
import {
  evaluateTx,
  formatHbar,
  HISTORY_UNREAD_REASON,
  NO_EVIDENCE_REASON,
  payerOutflowTinybars,
  TOKEN_HISTORY_REASON,
  TRUNCATED_REASON,
} from "../src/checks/txRules.js";

const base: DecodedTx = {
  type: "cryptoTransfer",
  transactionId: "0.0.1001@1.0",
  payer: "0.0.1001",
  validStart: null,
  validDurationSeconds: 120,
  maxFeeTinybars: "100000000",
  memo: "",
  signatureCount: 0,
  hbarTransfers: [],
  tokenTransfers: [],
  nftTransfers: [],
  allowances: [],
  keyChanges: [],
  treasuryChange: null,
  accountDelete: null,
  contractCall: null,
  truncated: false,
};

const sendHbar = (tinybars: number): DecodedTx => ({
  ...base,
  hbarTransfers: [
    { account: "0.0.1001", tinybars: String(-tinybars), approved: false },
    { account: "0.0.2002", tinybars: String(tinybars), approved: false },
  ],
});

const history = (...hbarDeltas: number[]): RecentTransaction[] => hbarDeltas.map((hbarDelta) => ({ at: "2026-12-01T00:00:00.000Z", type: "CRYPTOTRANSFER", result: "SUCCESS", hbarDelta }));

const codes = (r: ReturnType<typeof evaluateTx>) => r.findings.map((f) => f.code);

describe("formatHbar and payerOutflowTinybars", () => {
  it("formats tinybars as HBAR without trailing zeros", () => {
    expect(formatHbar(150_000_000n)).toBe("1.5 HBAR");
    expect(formatHbar(1n)).toBe("0.00000001 HBAR");
    expect(formatHbar(-200_000_000n)).toBe("-2 HBAR");
  });

  it("counts only the payer's debits plus a contract's payable amount", () => {
    expect(payerOutflowTinybars(sendHbar(500))).toBe(500n);
    expect(payerOutflowTinybars({ ...base, contractCall: { contractId: "0.0.7", payableTinybars: "42", selector: null } })).toBe(42n);
    expect(payerOutflowTinybars({ ...base, hbarTransfers: [{ account: "0.0.9", tinybars: "-5", approved: true }] })).toBe(0n);
  });
});

describe("evaluateTx", () => {
  it("allows a transfer within the payer's history at high confidence", () => {
    const r = evaluateTx({ tx: sendHbar(100_000_000), history: history(-2, 5), payerFound: true });
    expect(r).toMatchObject({ verdict: "allow", score: 0, confidence: "high" });
    expect(codes(r)).toEqual(["amount_within_history"]);
    expect(r.reasons[0]).toBe(NO_EVIDENCE_REASON);
    expect(r.reasons[1]).toContain("largest 2 HBAR");
  });

  it("warns on an amount far above anything the payer sent recently", () => {
    const r = evaluateTx({ tx: sendHbar(50 * 100_000_000), history: history(-1, -2), payerFound: true });
    expect(r.verdict).toBe("warn");
    expect(codes(r)).toEqual(["amount_far_above_history"]);
    expect(r.reasons[0]).toBe("This transaction sends 50 HBAR, more than 10 times the largest the payer sent in its last 2 transactions (2 HBAR).");
  });

  it("notes a modest rise above history and a first outflow", () => {
    expect(codes(evaluateTx({ tx: sendHbar(300_000_000), history: history(-2), payerFound: true }))).toEqual(["amount_above_history"]);
    expect(codes(evaluateTx({ tx: sendHbar(1), history: history(3), payerFound: true }))).toEqual(["amount_no_history"]);
  });

  it("says when history could not be read and drops to medium confidence", () => {
    const r = evaluateTx({ tx: sendHbar(1), history: null, payerFound: true });
    expect(r.confidence).toBe("medium");
    expect(r.reasons).toContain(HISTORY_UNREAD_REASON);
  });

  it("says token amounts were not compared with history", () => {
    const tx: DecodedTx = { ...base, tokenTransfers: [{ tokenId: "0.0.5", account: "0.0.1001", amount: "-7", approved: false }] };
    expect(evaluateTx({ tx, history: history(), payerFound: true }).reasons).toContain(TOKEN_HISTORY_REASON);
  });

  it("blocks an account key change and an account deletion", () => {
    const keyTx: DecodedTx = { ...base, type: "cryptoUpdateAccount", keyChanges: [{ entity: "account", id: "0.0.1001", key: "key", newKey: "public key ab" }] };
    const r = evaluateTx({ tx: keyTx, history: history(), payerFound: true });
    expect(r).toMatchObject({ verdict: "block", score: 100 });
    expect(r.reasons[0]).toContain("replaces the key of account 0.0.1001 with public key ab");

    const del: DecodedTx = { ...base, type: "cryptoDelete", accountDelete: { accountId: "0.0.1001", transferTo: "0.0.666" } };
    expect(evaluateTx({ tx: del, history: history(), payerFound: true })).toMatchObject({ verdict: "block", findings: [{ code: "account_delete", severity: "critical" }] });
  });

  it("flags every kind of allowance grant and treats a zero amount as a removal", () => {
    const tx: DecodedTx = {
      ...base,
      type: "cryptoApproveAllowance",
      allowances: [
        { kind: "hbar", owner: null, spender: "0.0.3", tinybars: "1000000000" },
        { kind: "token", tokenId: "0.0.5", owner: "0.0.1001", spender: "0.0.3", amount: "9223372036854775807" },
        { kind: "nft", tokenId: "0.0.6", owner: "0.0.1001", spender: "0.0.3", serials: null, allSerials: true },
        { kind: "token", tokenId: "0.0.8", owner: "0.0.1001", spender: "0.0.3", amount: "0" },
      ],
    };
    const r = evaluateTx({ tx, history: history(), payerFound: true });
    expect(r.verdict).toBe("block");
    expect(r.score).toBe(100);
    expect(codes(r)).toEqual(["allowance_hbar", "allowance_unlimited", "allowance_nft_all", "allowance_removed"]);
    expect(r.reasons[0]).toBe("This transaction lets 0.0.3 spend up to 10 HBAR from 0.0.1001 without asking again.");
  });

  it("warns on a contract approve call and on token key and treasury changes", () => {
    const approve: DecodedTx = { ...base, type: "contractCall", contractCall: { contractId: "0.0.7", payableTinybars: "0", selector: "0x095ea7b3" } };
    expect(codes(evaluateTx({ tx: approve, history: history(), payerFound: true }))).toEqual(["contract_approve"]);

    const token: DecodedTx = {
      ...base,
      type: "tokenUpdate",
      keyChanges: [{ entity: "token", id: "0.0.5", key: "supplyKey", newKey: "public key ab" }],
      treasuryChange: { tokenId: "0.0.5", newTreasury: "0.0.9" },
    };
    expect(evaluateTx({ tx: token, history: history(), payerFound: true })).toMatchObject({ verdict: "warn", score: 60 });
  });

  it("marks a type it does not decode as low confidence", () => {
    const r = evaluateTx({ tx: { ...base, type: "scheduleCreate" }, history: history(), payerFound: true });
    expect(r).toMatchObject({ confidence: "low", findings: [{ code: "type_not_decoded" }] });
  });

  it("notes a missing payer, existing signatures and a cut list", () => {
    const r = evaluateTx({ tx: { ...base, signatureCount: 2, truncated: true }, history: null, payerFound: false });
    expect(codes(r)).toEqual(["payer_not_found", "already_signed"]);
    expect(r.reasons).toContain(TRUNCATED_REASON);
    expect(r.confidence).toBe("medium");
  });
});
