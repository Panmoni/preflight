import { describe, expect, it } from "vitest";
import {
  createBalanceMonitor,
  dayOfCostsUsdMicro,
  hbarToUsdMicro,
  loadBalanceAlertConfig,
  ntfyNotifier,
  type BalanceAlertConfig,
} from "../src/balanceAlert.js";
import { openDb, type Db } from "../src/db.js";

const NOW = new Date("2026-12-03T12:00:00.000Z");

function addCost(db: Db, usdMicro: number, createdAt: string) {
  db.prepare(
    `INSERT INTO ledger (created_at, kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose)
     VALUES (?, 'cost', 'out', 'seller', '1', 'USDC', ?, 'test')`,
  ).run(createdAt, usdMicro);
}

const baseConfig: BalanceAlertConfig = {
  accountId: "0.0.1234",
  mirrorNodeUrl: "https://mirror.test",
  usdcTokenId: "0.0.429274",
  dailyFixedCostUsdMicro: 500_000,
  intervalMs: 60_000,
  ntfy: null,
};

/** A fake mirror node: the account holds `tinybars` and `usdcAtomic`; 1 HBAR = 10 cents. */
function mirror(state: { tinybars: number; usdcAtomic: number; fail?: boolean }): typeof fetch {
  return (async (input: string | URL | Request) => {
    if (state.fail) throw new Error("network down");
    const url = String(input);
    if (url.endsWith("/api/v1/network/exchangerate")) {
      return Response.json({ current_rate: { cent_equivalent: 10, hbar_equivalent: 1 } });
    }
    if (url.includes("/api/v1/accounts/0.0.1234")) {
      return Response.json({
        balance: { balance: state.tinybars, tokens: [{ token_id: "0.0.429274", balance: state.usdcAtomic }] },
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

describe("hbarToUsdMicro", () => {
  it("prices tinybars at the mirror node exchange rate", () => {
    // 3 HBAR at 12 cents per 1 HBAR = $0.36
    expect(hbarToUsdMicro(300_000_000n, 12, 1)).toBe(360_000);
    // The live rate shape (cents per 30,000 HBAR): 360,000 / 30,000 = 12 cents per HBAR
    expect(hbarToUsdMicro(100_000_000n, 360_000, 30_000)).toBe(120_000);
  });
});

describe("dayOfCostsUsdMicro", () => {
  it("uses the fixed daily cost when the ledger holds less", () => {
    const db = openDb(":memory:");
    addCost(db, 100_000, "2026-12-03T06:00:00.000Z");
    expect(dayOfCostsUsdMicro(db, 500_000, NOW)).toBe(500_000);
  });

  it("uses the trailing 24 hours of ledger costs when they are higher", () => {
    const db = openDb(":memory:");
    addCost(db, 400_000, "2026-12-03T06:00:00.000Z");
    addCost(db, 300_000, "2026-12-02T12:00:01.000Z");
    addCost(db, 9_000_000, "2026-12-02T11:59:59.000Z"); // older than 24h: ignored
    expect(dayOfCostsUsdMicro(db, 500_000, NOW)).toBe(700_000);
  });
});

describe("balance monitor", () => {
  it("alerts once when the balance drops below one day of costs, then once on recovery", async () => {
    const db = openDb(":memory:");
    const state = { tinybars: 0, usdcAtomic: 2_000_000 };
    const sent: string[] = [];
    const monitor = createBalanceMonitor({
      db,
      config: baseConfig,
      fetch: mirror(state),
      notify: async (title) => void sent.push(title),
      now: () => NOW,
    });

    await monitor.checkOnce(); // $2.00 >= $0.50: healthy, no alert
    expect(sent).toEqual([]);

    state.usdcAtomic = 300_000; // $0.30 + 1 HBAR ($0.10) = $0.40 < $0.50
    state.tinybars = 100_000_000;
    await monitor.checkOnce();
    await monitor.checkOnce(); // still low: no repeat
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/balance low/i);

    state.usdcAtomic = 5_000_000;
    await monitor.checkOnce();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatch(/recovered/i);
  });

  it("treats a missing USDC balance as zero", async () => {
    const db = openDb(":memory:");
    const sent: string[] = [];
    const fetchNoTokens = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/v1/network/exchangerate")) {
        return Response.json({ current_rate: { cent_equivalent: 10, hbar_equivalent: 1 } });
      }
      return Response.json({ balance: { balance: 0, tokens: [] } });
    }) as typeof fetch;
    const monitor = createBalanceMonitor({
      db,
      config: baseConfig,
      fetch: fetchNoTokens,
      notify: async (title) => void sent.push(title),
      now: () => NOW,
    });
    await monitor.checkOnce();
    expect(sent).toHaveLength(1);
  });

  it("alerts once after three failed checks in a row", async () => {
    const db = openDb(":memory:");
    const state = { tinybars: 0, usdcAtomic: 2_000_000, fail: true };
    const sent: string[] = [];
    const monitor = createBalanceMonitor({
      db,
      config: baseConfig,
      fetch: mirror(state),
      notify: async (title) => void sent.push(title),
      now: () => NOW,
    });
    await monitor.checkOnce();
    await monitor.checkOnce();
    expect(sent).toEqual([]);
    await monitor.checkOnce();
    await monitor.checkOnce();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/check failing/i);

    state.fail = false; // a good read resets the counter
    await monitor.checkOnce();
    state.fail = true;
    await monitor.checkOnce();
    await monitor.checkOnce();
    await monitor.checkOnce();
    expect(sent).toHaveLength(2);
  });

  it("rejects a non-2xx mirror node answer instead of reading it as zero", async () => {
    const db = openDb(":memory:");
    const sent: string[] = [];
    const monitor = createBalanceMonitor({
      db,
      config: { ...baseConfig, accountId: "0.0.9999" }, // the fake answers 404
      fetch: mirror({ tinybars: 0, usdcAtomic: 0 }),
      notify: async (title) => void sent.push(title),
      now: () => NOW,
    });
    await monitor.checkOnce();
    expect(sent).toEqual([]); // one failure is not yet an alert, and never a "balance low"
  });
});

describe("ntfyNotifier", () => {
  it("posts the message to the topic with the title and bearer token", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response("ok");
    }) as typeof fetch;
    await ntfyNotifier({ server: "https://ntfy.test", topic: "pf alerts", token: "tk_x" }, fake)("Low", "Top it up");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://ntfy.test/pf%20alerts");
    expect(calls[0]!.init.body).toBe("Top it up");
    expect(calls[0]!.init.headers).toMatchObject({ Title: "Low", Authorization: "Bearer tk_x" });
  });

  it("sends nothing without a topic", async () => {
    let called = false;
    const fake = (async () => {
      called = true;
      return new Response("ok");
    }) as typeof fetch;
    await ntfyNotifier(null, fake)("Low", "Top it up");
    expect(called).toBe(false);
  });
});

describe("loadBalanceAlertConfig", () => {
  const env = { PREFLIGHT_ACCOUNT_ID: "0.0.1234", HEDERA_NETWORK: "hedera:testnet" };

  it("defaults to the testnet mirror node and testnet USDC", () => {
    const c = loadBalanceAlertConfig(env);
    expect(c).toMatchObject({
      mirrorNodeUrl: "https://testnet.mirrornode.hedera.com",
      usdcTokenId: "0.0.429274",
      dailyFixedCostUsdMicro: 500_000,
      intervalMs: 15 * 60_000,
      ntfy: null,
    });
  });

  it("uses mainnet USDC on mainnet", () => {
    const c = loadBalanceAlertConfig({ ...env, HEDERA_NETWORK: "hedera:mainnet" });
    expect(c.usdcTokenId).toBe("0.0.456858");
    expect(c.mirrorNodeUrl).toBe("https://mainnet.mirrornode.hedera.com");
  });

  it("reads the ntfy target and the fixed daily cost", () => {
    const c = loadBalanceAlertConfig({
      ...env,
      NTFY_TOPIC: "preflight-alerts",
      NTFY_TOKEN: "tk_x",
      DAILY_FIXED_COST_USD: "1.25",
    });
    expect(c.ntfy).toEqual({ server: "https://ntfy.sh", topic: "preflight-alerts", token: "tk_x" });
    expect(c.dailyFixedCostUsdMicro).toBe(1_250_000);
  });

  it("turns the monitor off at interval 0", () => {
    expect(loadBalanceAlertConfig({ ...env, BALANCE_CHECK_INTERVAL_MIN: "0" }).intervalMs).toBe(0);
  });

  it("rejects a malformed fixed daily cost", () => {
    expect(() => loadBalanceAlertConfig({ ...env, DAILY_FIXED_COST_USD: "-1" })).toThrow(/DAILY_FIXED_COST_USD/);
    expect(() => loadBalanceAlertConfig({ ...env, DAILY_FIXED_COST_USD: "0.0000001" })).toThrow(/DAILY_FIXED_COST_USD/);
  });
});
