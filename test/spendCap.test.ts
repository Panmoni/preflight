import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { createSpendCap, hourWindow, SpendCapExceeded } from "../src/spendCap.js";

const AT = new Date("2026-12-03T18:25:00.000Z");

describe("spend cap", () => {
  it("debits until the hour's cap, then refuses and spends nothing", () => {
    const cap = createSpendCap(openDb(":memory:"), 1000, () => AT);
    cap.debit(600, "a");
    cap.debit(400, "b");
    expect(() => cap.debit(1, "c")).toThrow(SpendCapExceeded);
    expect(cap.status()).toEqual({
      windowStart: "2026-12-03T18:00:00.000Z",
      capUsdMicro: 1000,
      spentUsdMicro: 1000,
      remainingUsdMicro: 0,
    });
  });

  it("refuses a debit larger than what remains, leaving the remainder spendable", () => {
    const cap = createSpendCap(openDb(":memory:"), 1000, () => AT);
    cap.debit(700, "a");
    expect(() => cap.debit(301, "b")).toThrow(SpendCapExceeded);
    cap.debit(300, "c");
    expect(cap.status().remainingUsdMicro).toBe(0);
  });

  it("refuses a zero, negative or fractional debit", () => {
    const cap = createSpendCap(openDb(":memory:"), 1000, () => AT);
    expect(() => cap.debit(0, "x")).toThrow(/positive integer/);
    expect(() => cap.debit(-500, "x")).toThrow(/positive integer/);
    expect(() => cap.debit(1.5, "x")).toThrow(/positive integer/);
    expect(cap.status().spentUsdMicro).toBe(0);
  });

  it("refuses to debit inside an open transaction, where a rollback would refund it", () => {
    const db = openDb(":memory:");
    const cap = createSpendCap(db, 1000, () => AT);
    db.exec("BEGIN");
    expect(() => cap.debit(1, "x")).toThrow(/open transaction/);
    db.exec("ROLLBACK");
    cap.debit(1, "x");
    expect(cap.status().spentUsdMicro).toBe(1);
  });

  it("starts a fresh window each UTC hour", () => {
    let now = AT;
    const cap = createSpendCap(openDb(":memory:"), 1000, () => now);
    cap.debit(1000, "a");
    expect(() => cap.debit(1, "b")).toThrow(SpendCapExceeded);
    now = new Date("2026-12-03T19:00:00.000Z");
    cap.debit(1000, "c");
    expect(cap.status().windowStart).toBe("2026-12-03T19:00:00.000Z");
  });

  it("logs a refusal at error level", () => {
    const cap = createSpendCap(openDb(":memory:"), 0, () => AT);
    const lines: string[] = [];
    const orig = console.error;
    console.error = (l: string) => lines.push(l);
    try {
      expect(() => cap.debit(1, "llm call")).toThrow(SpendCapExceeded);
    } finally {
      console.error = orig;
    }
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: "error", event: "spend_cap_refused", purpose: "llm call" });
  });

  it("floors the hour", () => {
    expect(hourWindow(new Date("2026-12-03T23:59:59.999Z"))).toBe("2026-12-03T23:00:00.000Z");
  });

  it("cannot be overrun by concurrent spenders on separate connections", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "preflight-cap-")), "p.sqlite");
    openDb(path).close();
    const workers = 8;
    const attempts = 50;
    const cost = 7;
    const capUsdMicro = 1000;
    const barrier = new SharedArrayBuffer(8);
    const gate = new Int32Array(barrier);

    const results = Array.from(
      { length: workers },
      () =>
        new Promise<{ ok: number; refused: number }>((resolve, reject) => {
          const w = new Worker(new URL("./fixtures/spendWorker.ts", import.meta.url), {
            execArgv: ["--import", "tsx"],
            workerData: { path, cap: capUsdMicro, cost, attempts, at: AT.toISOString(), barrier },
          });
          w.once("message", resolve);
          w.once("error", reject);
        }),
    );
    // Release every worker at once, after all have opened their connection.
    while (Atomics.load(gate, 1) < workers) await new Promise((r) => setTimeout(r, 5));
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);

    const done = await Promise.all(results);
    const ok = done.reduce((a, r) => a + r.ok, 0);
    const refused = done.reduce((a, r) => a + r.refused, 0);
    expect(ok + refused).toBe(workers * attempts);
    expect(ok).toBe(Math.floor(capUsdMicro / cost));

    const db = openDb(path);
    const row = db.prepare("SELECT spent_usd_micro FROM spend_cap").get() as { spent_usd_micro: number };
    expect(row.spent_usd_micro).toBe(ok * cost);
    expect(row.spent_usd_micro).toBeLessThanOrEqual(capUsdMicro);
  }, 30_000);
});
