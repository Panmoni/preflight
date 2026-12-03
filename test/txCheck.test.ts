import { createHash } from "node:crypto";
import { AccountAllowanceApproveTransaction, AccountId, Hbar, Transaction, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTxCheck, TRUNCATED_REASON, type TxCheckOutcome } from "../src/checks/tx.js";
import { HISTORY_UNREAD_REASON } from "../src/checks/txRules.js";
import type { ReasonRequest, ReasonWriter, WriteOutcome } from "../src/llm.js";
import type { AccountReading, MirrorNode } from "../src/mirrorNode.js";

const NOW = Date.UTC(2026, 11, 3, 12);
const PAYER = AccountId.fromString("0.0.1001");

const bytesOf = (tx: Transaction): Uint8Array =>
  new Uint8Array(tx.setTransactionId(TransactionId.generate(PAYER)).setNodeAccountIds([AccountId.fromString("0.0.3")]).freeze().toBytes());

const transfer = (tinybars: number, memo = "") =>
  bytesOf(
    new TransferTransaction()
      .addHbarTransfer(PAYER, Hbar.fromTinybars(-tinybars))
      .addHbarTransfer("0.0.2002", Hbar.fromTinybars(tinybars))
      .setTransactionMemo(memo),
  );

const reading: AccountReading = {
  account: { account: "0.0.1001", deleted: false, key: null },
  isContract: false,
  activity: { timestamps: ["1764000000.0"], truncated: false },
  recent: [{ at: "2026-12-01T00:00:00.000Z", type: "CRYPTOTRANSFER", result: "SUCCESS", hbarDelta: -2 }],
  sources: ["https://mirror.fake/api/v1/accounts/0.0.1001"],
};

const mirror = (r: AccountReading | null | Error): Pick<MirrorNode, "readAccount"> & { asked: string[] } => {
  const m = {
    asked: [] as string[],
    readAccount: async (address: string) => {
      m.asked.push(address);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return m;
};

const usage = { provider: "deepinfra", model: "m", inputTokens: 1, outputTokens: 1, requestId: null };

function writer(outcome: WriteOutcome): ReasonWriter & { requests: ReasonRequest[] } {
  const w = {
    provider: "deepinfra",
    model: "deepseek-ai/DeepSeek-V4.1-Flash",
    maxOutputTokens: 1000,
    requests: [] as ReasonRequest[],
    write: async (req: ReasonRequest) => (w.requests.push(req), outcome),
  };
  return w;
}

const result = (o: TxCheckOutcome) => {
  if (o.kind !== "result") throw new Error(`expected a result, got ${o.kind}`);
  return o.result;
};

const check = (m: Pick<MirrorNode, "readAccount">, writers: ReasonWriter[]) => createTxCheck({ network: "hedera:testnet", mirror: m, writers, now: () => NOW });

afterEach(() => vi.restoreAllMocks());

describe("transaction check", () => {
  it("decodes the bytes, reads the payer's history and has the model explain them", async () => {
    const bytes = transfer(100_000_000, "rent");
    const m = mirror(reading);
    const w = writer({ status: "ok", reasons: ["This sends 1 HBAR from 0.0.1001 to 0.0.2002."], usage });
    const r = result(await check(m, [w])({ bytes }));
    expect(m.asked).toEqual(["0.0.1001"]);
    expect(r).toMatchObject({
      check: "tx",
      tier: "deep",
      network: "hedera:testnet",
      verdict: "allow",
      confidence: "high",
      findings: [{ code: "amount_within_history", severity: "info" }],
      reasons: ["This sends 1 HBAR from 0.0.1001 to 0.0.2002."],
      llm: "deepseek-ai/DeepSeek-V4.1-Flash",
      checkedAt: "2026-12-03T12:00:00.000Z",
    });
    expect(r.transaction).toMatchObject({ type: "cryptoTransfer", payer: "0.0.1001", memo: "rent" });
    expect(r.transaction.bytesSha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(r.evidence).toEqual(["https://hashscan.io/testnet/account/0.0.1001", "https://mirror.fake/api/v1/accounts/0.0.1001"]);
    expect(w.requests[0]).toMatchObject({ check: "tx", payerHistory: reading.recent, verdict: "allow" });
  });

  it("keeps the rules' wording for a serious finding whatever the model writes", async () => {
    const bytes = bytesOf(new AccountAllowanceApproveTransaction().approveHbarAllowance(PAYER, "0.0.3003", Hbar.fromTinybars(1_000_000_000)));
    const w = writer({ status: "ok", reasons: ["It grants an allowance."], usage });
    const r = result(await check(mirror(reading), [w])({ bytes }));
    expect(r.verdict).toBe("warn");
    expect(r.reasons).toEqual(["This transaction lets 0.0.3003 spend up to 10 HBAR from 0.0.1001 without asking again.", "It grants an allowance."]);
  });

  it("fails before any model call when the mirror node fails, so the buyer is not charged", async () => {
    const w = writer({ status: "ok", reasons: ["Sends 1 HBAR."], usage });
    await expect(check(mirror(new Error("mirror down")), [w])({ bytes: transfer(100_000_000) })).rejects.toThrow("mirror down");
    expect(w.requests).toHaveLength(0);
  });

  it("still checks the transaction at medium confidence when the account body carries no history", async () => {
    const w = writer({ status: "ok", reasons: ["Sends 1 HBAR."], usage });
    const r = result(await check(mirror({ ...reading, activity: null, recent: [] }), [w])({ bytes: transfer(100_000_000) }));
    expect(r.confidence).toBe("medium");
    expect(r.reasons).toEqual(["Sends 1 HBAR.", HISTORY_UNREAD_REASON]);
  });

  it("counts a deleted payer as not found", async () => {
    const w = writer({ status: "ok", reasons: ["ok"], usage });
    const r = result(await check(mirror({ ...reading, account: { ...reading.account, deleted: true } }), [w])({ bytes: transfer(1) }));
    expect(r.findings).toContainEqual({ code: "payer_not_found", severity: "medium" });
  });

  it("serves the rules' reasons, marked unavailable, when the model's answer will not parse", async () => {
    const r = result(await check(mirror(reading), [writer({ status: "parse_error", detail: "x", usage })])({ bytes: transfer(1) }));
    expect(r.llm).toBe("unavailable");
    expect(r.reasons[0]).toContain("No allowance grants");
  });

  it("refuses to answer, so the payment is not settled, when every model is down or capped", async () => {
    expect(await check(mirror(reading), [])({ bytes: transfer(1) })).toEqual({ kind: "llm_down" });
    expect(await check(mirror(reading), [writer({ status: "down", detail: "cap", cause: "spend_cap" })])({ bytes: transfer(1) })).toEqual({
      kind: "llm_down",
      cause: "spend_cap",
    });
  });

  it("scores a payer debit past the listed entries and says the lists were cut", async () => {
    const tx = new TransferTransaction();
    for (let i = 0; i < 30; i++) tx.addHbarTransfer(`0.0.${3000 + i}`, Hbar.fromTinybars(-1));
    tx.addHbarTransfer(PAYER, Hbar.fromTinybars(-50 * 100_000_000)).addHbarTransfer("0.0.2002", Hbar.fromTinybars(50 * 100_000_000 + 30));
    const w = writer({ status: "ok", reasons: ["Many transfers."], usage });
    const r = result(await check(mirror(reading), [w])({ bytes: bytesOf(tx) }));
    expect(r.findings).toContainEqual({ code: "amount_far_above_history", severity: "high" });
    expect(r.transaction.hbarTransfers).toHaveLength(25);
    expect(r.transaction.truncated).toBe(true);
    expect(r.reasons).toContain(TRUNCATED_REASON);
    expect((w.requests[0] as Extract<ReasonRequest, { check: "tx" }>).transaction.hbarTransfers).toHaveLength(25);
  });

  it("bounds the model's prompt while the result keeps every finding", async () => {
    const tx = new AccountAllowanceApproveTransaction();
    for (let i = 0; i < 30; i++) tx.approveTokenAllowance(`0.0.${5000 + i}`, PAYER, "0.0.3003", 1);
    const w = writer({ status: "ok", reasons: ["Grants allowances."], usage });
    const r = result(await check(mirror(reading), [w])({ bytes: bytesOf(tx) }));
    expect(r.findings).toHaveLength(30);
    const req = w.requests[0] as Extract<ReasonRequest, { check: "tx" }>;
    expect(req.findings).toHaveLength(25);
    expect(req.transaction.allowances).toHaveLength(25);
  });

  it("strips control and format characters from the memo before the model or the result sees it", async () => {
    const w = writer({ status: "ok", reasons: ["ok"], usage });
    const r = result(await check(mirror(reading), [w])({ bytes: transfer(1, "pay\u0007 \u202enow") }));
    expect(r.transaction.memo).toBe("pay now");
    expect((w.requests[0] as Extract<ReasonRequest, { check: "tx" }>).transaction.memo).toBe("pay now");
  });
});
