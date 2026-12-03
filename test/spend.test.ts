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
  network: "hedera:testnet",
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

  it("keeps the debit when the call fails, writes no row, and logs the spend as unbooked", async () => {
    const { db, cap } = setup();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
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
    const logged = JSON.parse(String(errors.mock.calls.at(-1)?.[0]));
    expect(logged).toMatchObject({ level: "error", event: "spend_unbooked", stage: "call_threw", purpose: "test spend", reserveUsdMicro: 300 });
    expect(logged.error).toContain("provider down");
    errors.mockRestore();
  });

  it("writes no row when the call reports nothing billed, and logs the spend as unbooked", async () => {
    const { db, cap } = setup();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await spendWithCap(db, cap, { reserveUsdMicro: 10, purpose: "test spend", call: async () => null, costRow: () => null });
    expect(readLedger(db, "hedera:testnet").rows).toHaveLength(0);
    expect(JSON.parse(String(errors.mock.calls.at(-1)?.[0]))).toMatchObject({
      level: "warn",
      event: "spend_unbooked",
      stage: "no_usage",
      purpose: "test spend",
      reserveUsdMicro: 10,
    });
    errors.mockRestore();
  });

  it("still returns what was bought when the cost row cannot be written", async () => {
    const { db, cap } = setup();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = { ...row(5, "bad"), purpose: "" };
    const result = await spendWithCap(db, cap, { reserveUsdMicro: 10, purpose: "test spend", call: async () => "data", costRow: () => bad });
    expect(result).toBe("data");
    expect(JSON.parse(String(errors.mock.calls.at(-1)?.[0]))).toMatchObject({ event: "cost_row_failed", stage: "record", entry: bad });
    errors.mockRestore();
  });

  it("logs a cost row that could not be built", async () => {
    const { db, cap } = setup();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const costRow = () => {
      throw new TypeError("no usage");
    };
    expect(await spendWithCap(db, cap, { reserveUsdMicro: 10, purpose: "test spend", call: async () => "data", costRow })).toBe("data");
    const logged = JSON.parse(String(errors.mock.calls.at(-1)?.[0]));
    expect(logged).toMatchObject({ event: "cost_row_failed", stage: "build", entry: null });
    expect(logged.error).toContain("TypeError: no usage");
    errors.mockRestore();
  });

  it("logs a cost row the ledger dropped as a duplicate", async () => {
    const { db, cap } = setup();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const spend = { reserveUsdMicro: 10, purpose: "test spend", call: async () => "data", costRow: () => row(5, "same") };
    await spendWithCap(db, cap, spend);
    await spendWithCap(db, cap, spend);
    expect(readLedger(db, "hedera:testnet").rows).toHaveLength(1);
    expect(JSON.parse(String(errors.mock.calls.at(-1)?.[0]))).toMatchObject({ level: "error", event: "cost_row_duplicate", entry: row(5, "same") });
    errors.mockRestore();
  });

  it("debits a billed cost over the reserve against the cap", async () => {
    const { db, cap } = setup(1000);
    await spendWithCap(db, cap, { reserveUsdMicro: 100, purpose: "test spend", call: async () => "data", costRow: () => row(150, "over") });
    expect(cap.status().spentUsdMicro).toBe(150);
    expect(readLedger(db, "hedera:testnet").rows).toHaveLength(1);
  });

  it("takes what the cap has left of a billed excess, logs the rest, and still books the row", async () => {
    const { db, cap } = setup(120);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await spendWithCap(db, cap, { reserveUsdMicro: 100, purpose: "test spend", call: async () => "data", costRow: () => row(150, "over") });
    expect(result).toBe("data");
    expect(cap.status().spentUsdMicro).toBe(120);
    expect(readLedger(db, "hedera:testnet").rows).toHaveLength(1);
    expect(JSON.parse(String(errors.mock.calls.at(-1)?.[0]))).toMatchObject({
      level: "error",
      event: "spend_over_reserve_uncapped",
      purpose: "test spend",
      reserveUsdMicro: 100,
      usdMicro: 150,
      absorbedUsdMicro: 20,
      uncappedUsdMicro: 30,
    });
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
      "hedera:testnet",
    );
    expect(e).toEqual({
      network: "hedera:testnet",
      kind: "cost",
      direction: "out",
      counterparty: "anthropic",
      amountAtomic: "250",
      asset: "USD",
      usdMicro: 250,
      purpose: "Standard reasons for 0.0.456858 (claude-haiku-5-5)",
      evidence: { provider: "anthropic", requestId: "req_9", inputTokens: 2000, outputTokens: 100 },
      dedupeKey: expect.stringMatching(/^inference:[0-9a-f-]{36}$/),
    });
  });

  it("keys every row uniquely, so a reused provider request ID never drops a real spend", () => {
    const usage = { provider: "deepinfra", model: "m", requestId: "same", inputTokens: 1, outputTokens: 1 };
    const price = { inputPerMillionUsd: 0.2, outputPerMillionUsd: 0.6 };
    expect(inferenceCostRow(usage, price, "p", "hedera:testnet").dedupeKey).not.toBe(inferenceCostRow(usage, price, "p", "hedera:testnet").dedupeKey);
  });

  it("marks a call the provider gave no usable request ID as unreported", () => {
    const price = { inputPerMillionUsd: 0.2, outputPerMillionUsd: 0.6 };
    for (const requestId of [null, "", 42 as unknown as string]) {
      const e = inferenceCostRow({ provider: "deepinfra", model: "m", requestId, inputTokens: 1, outputTokens: 1 }, price, "p", "hedera:testnet");
      expect((e.evidence as { requestId: string }).requestId).toMatch(/^unreported-/);
    }
  });

  it("books an estimated cost when the caller gives one, and marks it", () => {
    const e = inferenceCostRow(
      { provider: "deepinfra", model: "m", requestId: "r", inputTokens: 0, outputTokens: 0 },
      { inputPerMillionUsd: 0.2, outputPerMillionUsd: 0.6 },
      "p",
      "hedera:testnet",
      { estimatedUsdMicro: 777 },
    );
    expect(e).toMatchObject({ usdMicro: 777, amountAtomic: "777", evidence: { requestId: "r", inputTokens: 0, outputTokens: 0, estimated: true } });
  });
});
