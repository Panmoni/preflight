import { describe, expect, it, vi } from "vitest";
import { openDb } from "../src/db.js";
import { readLedger, type LedgerEntry } from "../src/ledger.js";
import { inferenceCostRow, inferenceCostUsdMicro, spendWithCap } from "../src/spend.js";
import { createSpendCap, SpendCapExceeded } from "../src/spendCap.js";

const AT = new Date("2026-12-03T18:25:00.000Z");

function setup(capUsdMicro = 1000) {
  const db = openDb(":memory:");
  return { db, cap: createSpendCap(db, capUsdMicro, () => AT) };
}

const row = (usdMicro: number, key: string): LedgerEntry => ({
  kind: "cost",
  direction: "out",
  counterparty: "deepinfra",
  amountAtomic: String(usdMicro),
  asset: "USD",
  usdMicro,
  purpose: "test spend",
  evidence: { provider: "deepinfra", requestId: key, inputTokens: 10, outputTokens: 5 },
  dedupeKey: key,
});

describe("spendWithCap", () => {
  it("debits before the call, runs it, and writes its cost row", async () => {
    const { db, cap } = setup();
    const order: string[] = [];
    const result = await spendWithCap(db, cap, {
      reserveUsdMicro: 400,
      purpose: "test spend",
      call: async () => {
        order.push(`call with ${cap.status().spentUsdMicro} spent`);
        return "answer";
      },
      costRow: () => row(120, "req-1"),
    });
    expect(result).toBe("answer");
    expect(order).toEqual(["call with 400 spent"]);
    const ledger = readLedger(db, "hedera:testnet");
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0]).toMatchObject({ kind: "cost", amount: "120", purpose: "test spend" });
  });

  it("makes no outbound call when the cap refuses the debit", async () => {
    const { db, cap } = setup(1000);
    cap.debit(900, "earlier");
    const call = vi.fn(async () => "never");
    await expect(
      spendWithCap(db, cap, { reserveUsdMicro: 101, purpose: "test spend", call, costRow: () => row(1, "x") }),
    ).rejects.toThrow(SpendCapExceeded);
    expect(call).not.toHaveBeenCalled();
    expect(readLedger(db, "hedera:testnet").rows).toHaveLength(0);
    expect(cap.status().spentUsdMicro).toBe(900);
  });

  it("keeps the debit when the call fails, and writes no row", async () => {
    const { db, cap } = setup();
    await expect(
      spendWithCap(db, cap, {
        reserveUsdMicro: 300,
        purpose: "test spend",
        call: async () => {
          throw new Error("provider down");
        },
        costRow: () => row(1, "x"),
      }),
    ).rejects.toThrow("provider down");
    expect(cap.status().spentUsdMicro).toBe(300);
    expect(readLedger(db, "hedera:testnet").rows).toHaveLength(0);
  });

  it("writes no row when the call reports nothing billed", async () => {
    const { db, cap } = setup();
    await spendWithCap(db, cap, { reserveUsdMicro: 10, purpose: "test spend", call: async () => null, costRow: () => null });
    expect(readLedger(db, "hedera:testnet").rows).toHaveLength(0);
  });

  it("still returns what was bought when the cost row cannot be written", async () => {
    const { db, cap } = setup();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = { ...row(5, "bad"), purpose: "" };
    const result = await spendWithCap(db, cap, { reserveUsdMicro: 10, purpose: "test spend", call: async () => "data", costRow: () => bad });
    expect(result).toBe("data");
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('"event":"cost_row_failed"'));
    errors.mockRestore();
  });
});

describe("inference cost", () => {
  it("prices tokens per million in micro-USD, rounding up", () => {
    // $0.20 / $0.60 per million: 1000 in + 500 out = 200 + 300 micro-USD.
    expect(inferenceCostUsdMicro({ inputPerMillionUsd: 0.2, outputPerMillionUsd: 0.6 }, 1000, 500)).toBe(500);
    expect(inferenceCostUsdMicro({ inputPerMillionUsd: 0.2, outputPerMillionUsd: 0.6 }, 1, 0)).toBe(1);
  });

  it("builds an off-chain cost row with usage evidence", () => {
    const e = inferenceCostRow(
      { provider: "anthropic", model: "claude-haiku-5-5", requestId: "req_9", inputTokens: 2000, outputTokens: 100 },
      { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.5 },
      "Standard reasons for 0.0.456858",
    );
    expect(e).toEqual({
      kind: "cost",
      direction: "out",
      counterparty: "anthropic",
      amountAtomic: "250",
      asset: "USD",
      usdMicro: 250,
      purpose: "Standard reasons for 0.0.456858 (claude-haiku-5-5)",
      evidence: { provider: "anthropic", requestId: "req_9", inputTokens: 2000, outputTokens: 100 },
      dedupeKey: "inference:anthropic:req_9",
    });
  });

  it("marks a call the provider gave no request ID, and still books it once", () => {
    const usage = { provider: "deepinfra", model: "m", requestId: null, inputTokens: 1, outputTokens: 1 };
    const price = { inputPerMillionUsd: 0.2, outputPerMillionUsd: 0.6 };
    const a = inferenceCostRow(usage, price, "p");
    const b = inferenceCostRow(usage, price, "p");
    expect((a.evidence as { requestId: string }).requestId).toMatch(/^unreported-/);
    expect(a.dedupeKey).not.toBe(b.dedupeKey);
  });
});
