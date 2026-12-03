import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { openDb, type Db } from "../src/db.js";
import { recordLedgerRow } from "../src/ledger.js";
import { createPolicy, MODE_HOLD_MS, modeAllows, netBurnUsdMicro, priceUsdMicro, SURGE_MIN_MS, type PricedRoute } from "../src/policy.js";

const config = loadConfig({ PREFLIGHT_ACCOUNT_ID: "0.0.7001", HCS_TOPIC_ID: "0.0.4242" });
const QUICK = "POST /v1/check/token";
const STANDARD = "POST /v1/check/standard";
const routes: Record<string, PricedRoute> = {
  [QUICK]: { tier: "quick", baseUsdMicro: 1_000 },
  [STANDARD]: { tier: "standard", baseUsdMicro: 20_000 },
};
const T0 = Date.parse("2026-12-05T12:00:00.000Z");
const MIN = 60_000;

function cost(db: Db, usdMicro: number, at: string, key: string) {
  recordLedgerRow(db, {
    kind: "cost",
    direction: "out",
    counterparty: "DeepInfra",
    amountAtomic: String(usdMicro),
    asset: "USD",
    usdMicro,
    purpose: "inference",
    evidence: { invoiceLine: "test" },
    dedupeKey: key,
    at,
  });
}

const events = (db: Db) =>
  db.prepare("SELECT mode, previous_mode, demand_pricing, prices_json, reason FROM policy_events ORDER BY id").all() as {
    mode: string;
    previous_mode: string | null;
    demand_pricing: number;
    prices_json: string;
    reason: string;
  }[];
const outbox = (db: Db) =>
  (db.prepare("SELECT topic_id, message_json FROM hcs_outbox ORDER BY id").all() as { topic_id: string; message_json: string }[]).map(
    (r) => ({ topic: r.topic_id, ...(JSON.parse(r.message_json) as Record<string, unknown>) }),
  );

describe("pricing and tiers", () => {
  it("raises only Standard and Deep in Lean, and every tier under demand pricing", () => {
    expect(priceUsdMicro(routes[QUICK]!, "lean", false, 50)).toBe(1_000);
    expect(priceUsdMicro(routes[STANDARD]!, "lean", false, 50)).toBe(25_000);
    expect(priceUsdMicro(routes[QUICK]!, "healthy", true, 50)).toBe(1_500);
    expect(priceUsdMicro(routes[STANDARD]!, "lean", true, 50)).toBe(37_500);
    expect(priceUsdMicro({ tier: "quick", baseUsdMicro: 1 }, "healthy", true, 50)).toBe(2); // rounds up
  });

  it("serves Quick only in Survival and nothing in Hibernate", () => {
    expect(modeAllows("survival", "quick")).toBe(true);
    expect(modeAllows("survival", "standard")).toBe(false);
    expect(modeAllows("hibernate", "quick")).toBe(false);
    expect(modeAllows("lean", "deep")).toBe(true);
  });
});

describe("net burn", () => {
  it("is costs minus outside revenue over the window, ignoring builder revenue and transfers", () => {
    const db = openDb(":memory:");
    cost(db, 500_000, "2026-12-05T10:00:00.000Z", "c1");
    cost(db, 900_000, "2026-12-04T10:00:00.000Z", "old"); // outside the 24h window
    const base = { counterparty: "0.0.8001", amountAtomic: "1", asset: "0.0.429274", purpose: "p", txId: "0.0.8001@1.1" };
    recordLedgerRow(db, { ...base, kind: "revenue_external", direction: "in", usdMicro: 100_000, dedupeKey: "r1", at: "2026-12-05T11:00:00.000Z" });
    recordLedgerRow(db, { ...base, kind: "revenue_builder", direction: "in", usdMicro: 300_000, dedupeKey: "r2", at: "2026-12-05T11:00:00.000Z" });
    recordLedgerRow(db, { ...base, kind: "internal_transfer", direction: "in", usdMicro: 5_000_000, dedupeKey: "t1", at: "2026-12-05T11:00:00.000Z" });
    expect(netBurnUsdMicro(db, "2026-12-04T12:00:00.000Z")).toBe(400_000);
  });
});

describe("createPolicy", () => {
  let db: Db;
  let now: number;
  let balance: number;
  const make = () => createPolicy({ db, config, routes, fetchBalanceUsdMicro: async () => balance, now: () => now });

  beforeEach(() => {
    db = openDb(":memory:");
    now = T0;
    balance = 100_000_000; // $100
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("publishes its first mode and prices once, then stays quiet while nothing changes", async () => {
    const p = make();
    const s = await p.evaluate();
    expect(s).toMatchObject({ mode: "healthy", runwayDays: "unlimited", balanceUsd: "100.000000", demandPricing: false });
    expect(events(db)).toHaveLength(1);
    const [msg] = outbox(db);
    expect(msg).toMatchObject({
      topic: "0.0.4242",
      type: "preflight.policy",
      instance: "main",
      mode: "healthy",
      previousMode: null,
      prices: { [QUICK]: "0.001000", [STANDARD]: "0.020000" },
    });
    now += 20 * MIN;
    await p.evaluate();
    expect(events(db)).toHaveLength(1);
  });

  it("holds a mode for 15 minutes before moving, and logs the move to HCS", async () => {
    const p = make();
    await p.evaluate(); // healthy
    cost(db, 10_000_000, new Date(T0).toISOString(), "burn"); // $10 a day: 10 days of runway
    now += MODE_HOLD_MS - 1;
    expect((await p.evaluate()).mode).toBe("healthy");
    now += 1;
    const s = await p.evaluate();
    expect(s).toMatchObject({ mode: "lean", runwayDays: 10, netBurn24hUsd: "10.000000" });
    expect(p.price(STANDARD)).toBe("$0.025000");
    expect(p.price(QUICK)).toBe("$0.001000");
    expect(events(db).map((e) => [e.previous_mode, e.mode])).toEqual([
      [null, "healthy"],
      ["healthy", "lean"],
    ]);
    expect(outbox(db)[1]).toMatchObject({ mode: "lean", previousMode: "healthy", prices: { [STANDARD]: "0.025000" } });
  });

  it("hibernates below a day of fixed costs with a shutdown notice, and wakes above two days", async () => {
    const p = make();
    balance = 200_000; // below $0.25
    const s = await p.evaluate();
    expect(s.mode).toBe("hibernate");
    expect(p.allows("quick")).toBe(false);
    expect(outbox(db)[0]).toMatchObject({ mode: "hibernate", notice: expect.stringMatching(/^shutdown/) });

    balance = 500_000; // exactly two days: still asleep
    now += MODE_HOLD_MS;
    expect((await p.evaluate()).mode).toBe("hibernate");
    balance = 500_001;
    expect((await p.evaluate()).mode).toBe("healthy");
    expect(outbox(db)[1]).toMatchObject({ previousMode: "hibernate", notice: expect.stringMatching(/^resumed/) });
  });

  it("raises prices when demand passes the threshold and falls back after it subsides", async () => {
    const p = make();
    await p.evaluate();
    for (let i = 0; i < 31; i++) p.recordRequest();
    let s = await p.evaluate();
    expect(s).toMatchObject({ demandPricing: true, requestsPerMinute: 31 });
    expect(p.price(QUICK)).toBe("$0.001500");
    expect(outbox(db)[1]).toMatchObject({ demandPricing: true, prices: { [QUICK]: "0.001500" } });

    now += 2 * MIN; // traffic gone, but demand pricing holds its minimum
    expect((await p.evaluate()).demandPricing).toBe(true);
    now = T0 + SURGE_MIN_MS;
    s = await p.evaluate();
    expect(s.demandPricing).toBe(false);
    expect(p.price(QUICK)).toBe("$0.001000");
    expect(outbox(db)).toHaveLength(3);
  });

  it("keeps the mode when the balance cannot be read", async () => {
    const p = createPolicy({
      db,
      config,
      routes,
      fetchBalanceUsdMicro: async () => {
        throw new Error("mirror node down");
      },
      now: () => now,
    });
    const s = await p.evaluate();
    expect(s).toMatchObject({ mode: "healthy", balanceUsd: null, runwayDays: null });
    expect(events(db)).toHaveLength(1); // the starting prices are still published
  });

  it("keeps its mode, hold and demand pricing across a restart", async () => {
    balance = 200_000;
    await make().evaluate(); // hibernate at T0
    balance = 100_000_000;
    now += MIN;
    const restarted = make();
    expect(restarted.state().mode).toBe("hibernate");
    expect((await restarted.evaluate()).mode).toBe("hibernate"); // still inside the hold
    now = T0 + MODE_HOLD_MS;
    expect((await restarted.evaluate()).mode).toBe("healthy");
  });

  it("runs one evaluation at a time", async () => {
    let calls = 0;
    const p = createPolicy({
      db,
      config,
      routes,
      fetchBalanceUsdMicro: async () => {
        calls++;
        return balance;
      },
      now: () => now,
    });
    await Promise.all([p.evaluate(), p.evaluate()]);
    expect(calls).toBe(1);
    expect(events(db)).toHaveLength(1);
  });
});
