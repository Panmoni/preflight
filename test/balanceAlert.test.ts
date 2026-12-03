import { describe, expect, it } from "vitest";
import {
  createBalanceMonitor,
  dayOfCostsUsdMicro,
  loadBalanceAlertConfig,
  ntfyNotifier,
  type BalanceAlertConfig,
  type BalanceMonitorDeps,
} from "../src/balanceAlert.js";
import { openDb, type Db } from "../src/db.js";

const NOW = new Date("2026-12-03T12:00:00.000Z");
const HBAR = 100_000_000; // tinybars

function addCost(db: Db, usdMicro: number, createdAt: string) {
  db.prepare(
    `INSERT INTO ledger (created_at, network, kind, direction, counterparty, amount_atomic, asset, usd_micro, purpose)
     VALUES (?, 'hedera:testnet', 'cost', 'out', 'seller', '1', 'USDC', ?, 'test')`,
  ).run(createdAt, usdMicro);
}

// Low lines: USDC below $0.50 (one day of costs), HBAR below 5.
const baseConfig: BalanceAlertConfig = {
  accountId: "0.0.1234",
  mirrorNodeUrl: "https://mirror.test",
  usdcTokenId: "0.0.429274",
  dailyFixedCostUsdMicro: 500_000,
  minHbarTinybars: 5 * HBAR,
  intervalMs: 60_000,
  ntfy: null,
};

interface MirrorState {
  tinybars: number;
  usdcAtomic: number | string;
  fail?: boolean;
}

/** A fake mirror node for account 0.0.1234. Any other account answers 404. */
function mirror(state: MirrorState): typeof fetch {
  return (async (input: string | URL | Request) => {
    if (state.fail) throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    const url = String(input);
    if (url.includes("/api/v1/accounts/0.0.1234/tokens?token.id=0.0.429274")) {
      return Response.json({ tokens: [{ token_id: "0.0.429274", balance: state.usdcAtomic }] });
    }
    if (url.includes("/api/v1/accounts/0.0.1234?")) {
      return Response.json({ balance: { balance: state.tinybars, tokens: [] } });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

/** A monitor on a fake mirror; `sent` collects alert titles and `clock.t` drives time. */
function setup(state: MirrorState, overrides: Partial<BalanceMonitorDeps> = {}) {
  const sent: string[] = [];
  const messages: string[] = [];
  const clock = { t: NOW.getTime() };
  const monitor = createBalanceMonitor({
    db: openDb(":memory:"),
    config: baseConfig,
    fetch: mirror(state),
    notify: async (title, message) => {
      sent.push(title);
      messages.push(message);
    },
    now: () => new Date(clock.t),
    ...overrides,
  });
  return { monitor, sent, messages, clock };
}

const healthy = () => ({ tinybars: 20 * HBAR, usdcAtomic: 2_000_000 });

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
  it("alerts when USDC drops below one day of costs, even with plenty of HBAR", async () => {
    const state = healthy();
    const { monitor, sent, messages } = setup(state);
    await monitor.checkOnce();
    expect(sent).toEqual([]);

    state.usdcAtomic = 0;
    state.tinybars = 10_000 * HBAR; // HBAR must not mask an empty USDC float
    await monitor.checkOnce();
    expect(sent).toEqual(["Preflight balance low"]);
    expect(messages[0]).toMatch(/0\.00 USDC and 10000\.00 HBAR/);
    expect(messages[0]).toMatch(/USDC is below one day of costs \(0\.50 USDC\)/);
  });

  it("alerts when HBAR drops below the fee floor", async () => {
    const state = healthy();
    const { monitor, sent, messages } = setup(state);
    state.tinybars = 4 * HBAR;
    await monitor.checkOnce();
    expect(sent).toEqual(["Preflight balance low"]);
    expect(messages[0]).toMatch(/HBAR is below the fee floor \(5\.00 HBAR\)/);
  });

  it("measures one day of costs from the ledger when spend runs above the fixed cost", async () => {
    const db = openDb(":memory:");
    addCost(db, 3_000_000, "2026-12-03T06:00:00.000Z");
    const { monitor, sent } = setup(healthy(), { db }); // 2 USDC < 3 USDC of costs today
    await monitor.checkOnce();
    expect(sent).toEqual(["Preflight balance low"]);
  });

  it("recovers only above twice the low line, so a balance at the line does not flap", async () => {
    const state = { tinybars: 20 * HBAR, usdcAtomic: 400_000 };
    const { monitor, sent } = setup(state);
    await monitor.checkOnce();
    expect(sent).toEqual(["Preflight balance low"]);

    state.usdcAtomic = 600_000; // above $0.50 but under $1.00: no flip
    await monitor.checkOnce();
    expect(sent).toHaveLength(1);

    state.usdcAtomic = 1_000_000;
    await monitor.checkOnce();
    expect(sent).toEqual(["Preflight balance low", "Preflight balance recovered"]);
  });

  it("repeats the low alert every 6 hours while the balance stays low", async () => {
    const { monitor, sent, clock } = setup({ tinybars: 20 * HBAR, usdcAtomic: 0 });
    await monitor.checkOnce();
    clock.t += 5 * 60 * 60 * 1000;
    await monitor.checkOnce();
    expect(sent).toHaveLength(1);
    clock.t += 60 * 60 * 1000;
    await monitor.checkOnce();
    expect(sent).toEqual(["Preflight balance low", "Preflight balance low"]);
  });

  it("treats a missing USDC row as zero USDC", async () => {
    const noUsdc = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/tokens?")) return Response.json({ tokens: [] });
      return Response.json({ balance: { balance: 20 * HBAR, tokens: [] } });
    }) as typeof fetch;
    const { monitor, sent } = setup(healthy(), { fetch: noUsdc });
    await monitor.checkOnce();
    expect(sent).toEqual(["Preflight balance low"]);
  });
});

describe("balance monitor failure handling", () => {
  it("alerts once after three failed checks, then once when checks work again", async () => {
    const state: MirrorState = { ...healthy(), fail: true };
    const { monitor, sent, messages } = setup(state);
    await monitor.checkOnce();
    await monitor.checkOnce();
    expect(sent).toEqual([]);
    await monitor.checkOnce();
    await monitor.checkOnce();
    expect(sent).toEqual(["Preflight balance check failing"]);
    expect(messages[0]).toMatch(/ECONNREFUSED/); // the fetch cause survives into the alert

    state.fail = false;
    await monitor.checkOnce();
    expect(sent).toEqual(["Preflight balance check failing", "Preflight balance check recovered"]);
  });

  it("counts a non-2xx answer as a failed check, never as a zero balance", async () => {
    const { monitor, sent, messages } = setup(healthy(), { config: { ...baseConfig, accountId: "0.0.9999" } });
    for (let i = 0; i < 3; i += 1) await monitor.checkOnce();
    expect(sent).toEqual(["Preflight balance check failing"]);
    expect(messages[0]).toMatch(/GET \/api\/v1\/accounts\/0\.0\.9999.* answered 404/);
    expect(messages[0]).not.toMatch(/mirror\.test/); // the base URL stays out of alerts
  });

  it("counts a malformed USDC balance as a failed check, not as zero", async () => {
    const { monitor, sent } = setup({ tinybars: 20 * HBAR, usdcAtomic: "5000000" });
    for (let i = 0; i < 3; i += 1) await monitor.checkOnce();
    expect(sent).toEqual(["Preflight balance check failing"]);
  });

  it("never rejects when the ledger query throws, and counts it as a failed check", async () => {
    const db = openDb(":memory:");
    db.close(); // every query now throws
    const { monitor, sent } = setup(healthy(), { db });
    await expect(monitor.checkOnce()).resolves.toBeUndefined();
    await monitor.checkOnce();
    await monitor.checkOnce();
    expect(sent).toEqual(["Preflight balance check failing"]);
  });

  it("sends a low alert again on the next check when the first send failed", async () => {
    const sent: string[] = [];
    let failNext = true;
    const { monitor } = setup(
      { tinybars: 20 * HBAR, usdcAtomic: 0 },
      {
        notify: async (title) => {
          if (failNext) {
            failNext = false;
            throw new Error("ntfy down");
          }
          sent.push(title);
        },
      },
    );
    await monitor.checkOnce();
    expect(sent).toEqual([]);
    await monitor.checkOnce();
    expect(sent).toEqual(["Preflight balance low"]);
    await monitor.checkOnce();
    expect(sent).toHaveLength(1);
  });

  it("skips a check while another is still running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inner = mirror({ tinybars: 20 * HBAR, usdcAtomic: 0 });
    let calls = 0;
    const slow = (async (input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      await gate;
      return inner(input, init);
    }) as typeof fetch;
    const { monitor, sent } = setup(healthy(), { fetch: slow });
    const first = monitor.checkOnce();
    await monitor.checkOnce(); // returns at once: a check is in flight
    release();
    await first;
    expect(calls).toBe(2); // one check's two mirror calls only
    expect(sent).toEqual(["Preflight balance low"]);
  });

  it("does not count a check that was in flight at shutdown as a failure", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inner = mirror(healthy());
    const slow = (async (input: string | URL | Request, init?: RequestInit) => {
      await gate;
      return inner(input, init);
    }) as typeof fetch;
    const db = openDb(":memory:");
    const { monitor, sent } = setup(healthy(), { fetch: slow, db });
    const inFlight = monitor.checkOnce();
    monitor.stop();
    db.close(); // what shutdown does next
    release();
    await inFlight;
    await monitor.checkOnce(); // stopped: does nothing
    await monitor.checkOnce();
    expect(sent).toEqual([]);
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

  it("includes ntfy's own reason when it refuses", async () => {
    const fake = (async () => new Response('{"error":"unauthorized"}', { status: 401 })) as typeof fetch;
    await expect(ntfyNotifier({ server: "https://ntfy.test", topic: "t", token: null }, fake)("Low", "x")).rejects.toThrow(
      /401: .*unauthorized/,
    );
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

  it("defaults to the testnet mirror node, testnet USDC and a 5 HBAR floor", () => {
    expect(loadBalanceAlertConfig(env)).toMatchObject({
      mirrorNodeUrl: "https://testnet.mirrornode.hedera.com",
      usdcTokenId: "0.0.429274",
      dailyFixedCostUsdMicro: 500_000,
      minHbarTinybars: 5 * HBAR,
      intervalMs: 15 * 60_000,
      ntfy: null,
    });
  });

  it("uses mainnet USDC on mainnet", () => {
    const c = loadBalanceAlertConfig({ ...env, HEDERA_NETWORK: "hedera:mainnet", NTFY_TOPIC: "t" });
    expect(c.usdcTokenId).toBe("0.0.456858");
    expect(c.mirrorNodeUrl).toBe("https://mainnet.mirrornode.hedera.com");
  });

  it("reads the ntfy target, the fixed daily cost and the HBAR floor", () => {
    const c = loadBalanceAlertConfig({
      ...env,
      NTFY_TOPIC: "preflight-alerts",
      NTFY_TOKEN: "tk_x",
      DAILY_FIXED_COST_USD: "1.25",
      MIN_HBAR: "20",
    });
    expect(c.ntfy).toEqual({ server: "https://ntfy.sh", topic: "preflight-alerts", token: "tk_x" });
    expect(c.dailyFixedCostUsdMicro).toBe(1_250_000);
    expect(c.minHbarTinybars).toBe(20 * HBAR);
  });

  it("refuses to start in production without an ntfy topic, unless the monitor is off", () => {
    expect(() => loadBalanceAlertConfig({ ...env, NODE_ENV: "production" })).toThrow(/NTFY_TOPIC must be set/);
    expect(loadBalanceAlertConfig({ ...env, NODE_ENV: "production", BALANCE_CHECK_INTERVAL_MIN: "0" }).intervalMs).toBe(0);
    expect(loadBalanceAlertConfig({ ...env, NODE_ENV: "production", NTFY_TOPIC: "t" }).ntfy?.topic).toBe("t");
  });

  it("refuses to start on mainnet without live alerts, in any environment", () => {
    const mainnet = { ...env, HEDERA_NETWORK: "hedera:mainnet" };
    expect(() => loadBalanceAlertConfig(mainnet)).toThrow(/NTFY_TOPIC must be set on mainnet/);
    expect(() => loadBalanceAlertConfig({ ...mainnet, NTFY_TOPIC: "t", BALANCE_CHECK_INTERVAL_MIN: "0" })).toThrow(/BALANCE_CHECK_INTERVAL_MIN must be above 0 on mainnet/);
    expect(loadBalanceAlertConfig({ ...mainnet, NTFY_TOPIC: "t" }).intervalMs).toBe(15 * 60_000);
  });

  it("turns the monitor off at interval 0", () => {
    expect(loadBalanceAlertConfig({ ...env, BALANCE_CHECK_INTERVAL_MIN: "0" }).intervalMs).toBe(0);
  });

  it("rejects an interval that is not a whole number of minutes up to a day", () => {
    expect(() => loadBalanceAlertConfig({ ...env, BALANCE_CHECK_INTERVAL_MIN: "1e1" })).toThrow(/BALANCE_CHECK_INTERVAL_MIN/);
    expect(() => loadBalanceAlertConfig({ ...env, BALANCE_CHECK_INTERVAL_MIN: "1441" })).toThrow(/BALANCE_CHECK_INTERVAL_MIN/);
    expect(loadBalanceAlertConfig({ ...env, BALANCE_CHECK_INTERVAL_MIN: "1440" }).intervalMs).toBe(86_400_000);
  });

  it("requires https for the mirror node and ntfy", () => {
    expect(() => loadBalanceAlertConfig({ ...env, MIRROR_NODE_URL: "http://mirror.test" })).toThrow(/MIRROR_NODE_URL/);
    expect(() => loadBalanceAlertConfig({ ...env, NTFY_TOPIC: "t", NTFY_SERVER: "http://ntfy.test" })).toThrow(/NTFY_SERVER/);
    expect(() => loadBalanceAlertConfig({ ...env, MIRROR_NODE_URL: "not a url" })).toThrow(/MIRROR_NODE_URL/);
  });

  it("rejects an unknown network, including inherited object keys", () => {
    expect(() => loadBalanceAlertConfig({ ...env, HEDERA_NETWORK: "constructor" })).toThrow(/HEDERA_NETWORK/);
  });

  it("rejects a zero fixed daily cost and a bad HBAR floor", () => {
    expect(() => loadBalanceAlertConfig({ ...env, DAILY_FIXED_COST_USD: "0" })).toThrow(/above 0/);
    expect(() => loadBalanceAlertConfig({ ...env, MIN_HBAR: "0" })).toThrow(/MIN_HBAR/);
    expect(() => loadBalanceAlertConfig({ ...env, MIN_HBAR: "2.5" })).toThrow(/MIN_HBAR/);
  });

  it("rejects a malformed fixed daily cost", () => {
    expect(() => loadBalanceAlertConfig({ ...env, DAILY_FIXED_COST_USD: "-1" })).toThrow(/DAILY_FIXED_COST_USD/);
    expect(() => loadBalanceAlertConfig({ ...env, DAILY_FIXED_COST_USD: "0.0000001" })).toThrow(/DAILY_FIXED_COST_USD/);
  });
});
