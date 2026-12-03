// The adaptive policy (R11): runway modes plus demand pricing.
//
// Each evaluation reads the balance and the trailing 24 hours of the ledger, moves
// the mode per runway.ts (at most once per 15 minutes), and switches demand pricing
// on or off from the paid-route request rate. Any change to the mode or to a price
// is written as one policy_events row and one HCS outbox message, in one
// transaction, so the public topic shows every economic decision the agent makes.

import type { Tier } from "./checks/token.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { formatUsd } from "./ledger.js";
import { nextMode, runwayDays, type Mode } from "./runway.js";

/** A mode holds this long before it may change again. */
export const MODE_HOLD_MS = 15 * 60_000;
/** With no balance read for this long, the agent drops to Survival rather than keep working blind. */
export const BALANCE_STALE_MS = 10 * 60_000;
/** Demand pricing stays on at least this long once it switches on. */
export const SURGE_MIN_MS = 5 * 60_000;
/** Lean raises every tier above Quick by this much, in percent. */
export const LEAN_UPLIFT_PCT = 25;
const DAY_MS = 86_400_000;

export interface PolicyState {
  instance: Config["policy"]["instance"];
  /** Healthy until the first evaluation that could read a balance. */
  mode: Mode;
  modeSince: string | null;
  demandPricing: boolean;
  paidChecksPerMinute: number;
  /** Current price per tier, in USD. */
  prices: Record<string, string>;
  balanceUsd: string | null;
  netBurn24hUsd: string | null;
  runwayDays: number | "unlimited" | null;
  evaluatedAt: string | null;
}

export interface Policy {
  /** Count one settled paid check, for demand pricing. Unpaid requests never count, so nobody can raise prices for free. */
  recordRequest(): void;
  /** Read the balance and books, apply any mode or price change, and return the new state. */
  evaluate(): Promise<PolicyState>;
  state(): PolicyState;
  /** The tier's current price as x402 money, e.g. "$0.00625". */
  price(tier: Tier): string;
  /** Whether the current mode accepts new work on this tier. */
  allows(tier: Tier): boolean;
}

export interface PolicyDeps {
  db: Db;
  config: Config;
  /** Each tier's base price in micro-USD, before the Lean and demand uplifts. */
  basePrices: Record<Tier, number>;
  /** The agent's spendable balance in micro-USD. */
  fetchBalanceUsdMicro: () => Promise<number>;
  now?: () => number;
}

/** Outside revenue counts against burn; builder revenue and internal transfers do not. */
export function netBurnUsdMicro(db: Db, sinceIso: string): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(CASE kind WHEN 'cost' THEN usd_micro WHEN 'revenue_external' THEN -usd_micro ELSE 0 END), 0) AS burn
       FROM ledger WHERE created_at > ?`,
    )
    .get(sinceIso) as { burn: number };
  return row.burn;
}

/** Base price with the Lean uplift (above Quick only) and any demand uplift, rounded up to a micro-USD. */
export function priceUsdMicro(tier: Tier, baseUsdMicro: number, mode: Mode, demand: boolean, demandUpPct: number): number {
  const lean = mode === "lean" && tier !== "quick" ? LEAN_UPLIFT_PCT : 0;
  const surge = demand ? demandUpPct : 0;
  return Math.ceil((baseUsdMicro * (100 + lean) * (100 + surge)) / 10_000);
}

export function modeAllows(mode: Mode, tier: Tier): boolean {
  if (mode === "hibernate") return false;
  if (mode === "survival") return tier === "quick";
  return true;
}

/** Per-second buckets over the last minute. */
function createRequestCounter(now: () => number) {
  const counts = new Array<number>(60).fill(0);
  const seconds = new Array<number>(60).fill(-1);
  return {
    hit() {
      const s = Math.floor(now() / 1000);
      const i = s % 60;
      if (seconds[i] !== s) {
        seconds[i] = s;
        counts[i] = 0;
      }
      counts[i]! += 1;
    },
    perMinute() {
      const s = Math.floor(now() / 1000);
      let total = 0;
      for (let i = 0; i < 60; i++) if (seconds[i]! > s - 60) total += counts[i]!;
      return total;
    },
  };
}

interface EventRow {
  at: string;
  mode: Mode;
  mode_since: string;
  demand_pricing: number;
  prices_json: string;
}

const causeOf = (err: unknown): string | undefined => (err instanceof Error && err.cause !== undefined ? String(err.cause) : undefined);

function log(level: "info" | "error", fields: Record<string, unknown>): void {
  const line = JSON.stringify({ at: new Date().toISOString(), level, ...fields });
  if (level === "error") console.error(line);
  else console.log(line);
}

export function createPolicy(deps: PolicyDeps): Policy {
  const { db, config, basePrices } = deps;
  const now = deps.now ?? Date.now;
  const { instance, fixedCostUsdMicroPerDay, demandRpmThreshold, demandPriceUpPct } = config.policy;
  const counter = createRequestCounter(now);

  const last = db
    .prepare("SELECT at, mode, mode_since, demand_pricing, prices_json FROM policy_events ORDER BY id DESC LIMIT 1")
    .get() as EventRow | undefined;
  // A restart keeps the mode, its hold, and any demand pricing already published.
  let mode: Mode | null = last?.mode ?? null;
  let modeSince: string | null = last?.mode_since ?? null;
  let demand = last?.demand_pricing === 1;
  let demandSince = last?.at ?? null;
  let published: Record<string, string> = last ? (JSON.parse(last.prices_json) as Record<string, string>) : {};
  let publishedMode: Mode | null = mode;
  let reading: Pick<PolicyState, "balanceUsd" | "netBurn24hUsd" | "runwayDays" | "evaluatedAt"> = {
    balanceUsd: null,
    netBurn24hUsd: null,
    runwayDays: null,
    evaluatedAt: null,
  };
  let inFlight: Promise<PolicyState> | null = null;
  // The staleness clock starts at boot, so an agent that never reads its balance still fails closed.
  let lastBalanceAt = now();

  const effectiveMode = (): Mode => mode ?? "healthy";
  const tiers = Object.keys(basePrices) as Tier[];
  const pricesFor = (m: Mode, d: boolean): Record<string, string> =>
    Object.fromEntries(tiers.map((t) => [t, formatUsd(priceUsdMicro(t, basePrices[t], m, d, demandPriceUpPct))]));

  const insertEvent = db.prepare(
    `INSERT INTO policy_events (at, mode, previous_mode, mode_since, demand_pricing, prices_json, reason, detail_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // The topic is empty until HCS_TOPIC_ID is set; the outbox worker posts the row once it is.
  const insertOutbox = db.prepare("INSERT INTO hcs_outbox (topic_id, message_json) VALUES (?, ?)");

  function state(): PolicyState {
    return {
      instance,
      mode: effectiveMode(),
      modeSince,
      demandPricing: demand,
      paidChecksPerMinute: counter.perMinute(),
      prices: pricesFor(effectiveMode(), demand),
      ...reading,
    };
  }

  async function run(): Promise<PolicyState> {
    let balance: number | null = null;
    try {
      balance = await deps.fetchBalanceUsdMicro();
      if (!Number.isSafeInteger(balance)) throw new Error(`balance is not an integer micro-USD amount: ${balance}`);
    } catch (err) {
      // Without a balance the mode stays put, until the reading is stale (below).
      balance = null;
      log("error", { event: "policy_balance_failed", error: String(err), cause: causeOf(err) });
    }
    const t = now();
    const at = new Date(t).toISOString();
    let burn: number | null = null;
    try {
      burn = netBurnUsdMicro(db, new Date(t - DAY_MS).toISOString());
    } catch (err) {
      // An unreadable ledger counts as an unknown balance: runway cannot be judged.
      balance = null;
      log("error", { event: "policy_burn_failed", error: String(err) });
    }
    const reasons: string[] = [];

    let want: Mode | null = null;
    let runway: number | null = null;
    let stale = false;
    if (balance !== null && burn !== null) {
      runway = runwayDays(balance, burn);
      want = nextMode(mode, balance, runway, fixedCostUsdMicroPerDay);
    } else if (t - lastBalanceAt >= BALANCE_STALE_MS && mode !== "survival" && mode !== "hibernate") {
      // Fail closed: a drained agent must not keep selling Standard checks because the mirror node is down.
      want = "survival";
      stale = true;
      log("error", { event: "policy_balance_stale", minutes: Math.floor((t - lastBalanceAt) / 60_000) });
    }
    // Hibernate and the stale fallback are safety floors, so they skip the hold.
    const held = modeSince !== null && t - Date.parse(modeSince) < MODE_HOLD_MS && want !== "hibernate" && !stale;
    if (want !== null && want !== mode && !held) {
      reasons.push(`mode ${mode ?? "start"} -> ${want}${stale ? " (balance unknown)" : ""}`);
      mode = want;
      modeSince = at;
    }

    const rpm = counter.perMinute();
    // No demand pricing until a mode is known, so nothing is published before the first balance read.
    if (mode === null) {
      // Leave demand as it is.
    } else if (!demand && rpm > demandRpmThreshold) {
      demand = true;
      demandSince = at;
      reasons.push(`demand pricing on at ${rpm} paid checks/min`);
    } else if (demand && rpm <= demandRpmThreshold / 2 && (demandSince === null || t - Date.parse(demandSince) >= SURGE_MIN_MS)) {
      demand = false;
      demandSince = at;
      reasons.push(`demand pricing off at ${rpm} paid checks/min`);
    }

    reading = {
      balanceUsd: balance === null ? null : formatUsd(balance),
      netBurn24hUsd: burn === null ? null : formatUsd(burn),
      runwayDays: runway === null ? null : runway === Infinity ? ("unlimited" as const) : Math.round(runway * 100) / 100,
      evaluatedAt: at,
    };
    if (balance !== null) lastBalanceAt = t;

    // Decisions above take effect at once, so a failed write can never keep a drained agent
    // selling. The books catch up: an unpublished change is retried on every run until it lands.
    // Nothing is published until a mode is known, so the books never claim a mode nobody decided.
    const prices = pricesFor(effectiveMode(), demand);
    const priceChanged = JSON.stringify(prices) !== JSON.stringify(published);
    if (mode !== null && (mode !== publishedMode || priceChanged)) {
      if (priceChanged) reasons.push("prices changed");
      const reason = reasons.length > 0 ? reasons.join("; ") : "publishing a change an earlier write missed";
      const message = {
        type: "preflight.policy",
        version: 1,
        instance,
        network: config.network,
        at,
        mode,
        previousMode: publishedMode,
        demandPricing: demand,
        prices,
        ...reading,
        paidChecksPerMinute: rpm,
        reason,
        ...(mode === "hibernate" && publishedMode !== "hibernate" ? { notice: "shutdown: refusing new work until the balance recovers" } : {}),
        ...(publishedMode === "hibernate" && mode !== "hibernate" ? { notice: "resumed: accepting work again" } : {}),
      };
      db.exec("BEGIN IMMEDIATE");
      try {
        insertEvent.run(at, mode, publishedMode, modeSince ?? at, demand ? 1 : 0, JSON.stringify(prices), reason, JSON.stringify(message));
        insertOutbox.run(config.hcsTopicId ?? "", JSON.stringify(message));
        db.exec("COMMIT");
      } catch (err) {
        if (db.isTransaction) db.exec("ROLLBACK");
        log("error", { event: "policy_publish_failed", mode, error: String(err) });
        throw err;
      }
      publishedMode = mode;
      published = prices;
      log("info", { event: "policy_changed", mode, demandPricing: demand, prices, reason });
    }
    return state();
  }

  return {
    recordRequest: () => counter.hit(),
    evaluate() {
      // One evaluation at a time: a slow balance read must not let two interleave.
      inFlight ??= run().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    state,
    price(tier) {
      const base = basePrices[tier];
      if (base === undefined) throw new Error(`policy: no price for tier ${tier}`);
      // Trailing zeros dropped: "$0.005", the form the config and agent card use.
      return `$${formatUsd(priceUsdMicro(tier, base, effectiveMode(), demand, demandPriceUpPct)).replace(/\.?0+$/, "")}`;
    },
    allows: (tier) => modeAllows(effectiveMode(), tier),
  };
}
