// Balance alert: reads the agent account's USDC and HBAR from the mirror node and
// alerts when the total falls below one day of costs. It only reads and notifies; it
// never moves money. One day of costs is the larger of the configured fixed daily cost
// and the ledger's cost rows over the trailing 24 hours.

import type { Db } from "./db.js";

export interface NtfyTarget {
  server: string;
  topic: string;
  token: string | null;
}

export interface BalanceAlertConfig {
  accountId: string;
  mirrorNodeUrl: string;
  usdcTokenId: string;
  dailyFixedCostUsdMicro: number;
  /** 0 turns the monitor off. */
  intervalMs: number;
  ntfy: NtfyTarget | null;
}

const NETWORKS = {
  "hedera:testnet": { mirror: "https://testnet.mirrornode.hedera.com", usdc: "0.0.429274" },
  "hedera:mainnet": { mirror: "https://mainnet.mirrornode.hedera.com", usdc: "0.0.456858" },
} as const;

const FAILURES_BEFORE_ALERT = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Parses a USD decimal with at most 6 places into integer micro-USD. */
function usdMicro(key: string, raw: string): number {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(raw);
  if (!m) throw new Error(`${key} must be a USD decimal with at most 6 places, got "${raw}"`);
  return Number(m[1]) * 1_000_000 + Number((m[2] ?? "").padEnd(6, "0"));
}

export function loadBalanceAlertConfig(env: NodeJS.ProcessEnv = process.env): BalanceAlertConfig {
  const network = (env.HEDERA_NETWORK ?? "hedera:testnet") as keyof typeof NETWORKS;
  const defaults = NETWORKS[network];
  if (!defaults) throw new Error(`HEDERA_NETWORK must be hedera:testnet or hedera:mainnet, got "${network}"`);

  const intervalRaw = env.BALANCE_CHECK_INTERVAL_MIN || "15";
  const intervalMin = Number(intervalRaw);
  if (!Number.isInteger(intervalMin) || intervalMin < 0) {
    throw new Error(`BALANCE_CHECK_INTERVAL_MIN must be a non-negative integer, got "${intervalRaw}"`);
  }

  const topic = env.NTFY_TOPIC || "";
  return {
    accountId: env.PREFLIGHT_ACCOUNT_ID ?? "",
    mirrorNodeUrl: (env.MIRROR_NODE_URL || defaults.mirror).replace(/\/+$/, ""),
    usdcTokenId: defaults.usdc,
    dailyFixedCostUsdMicro: usdMicro("DAILY_FIXED_COST_USD", env.DAILY_FIXED_COST_USD || "0.50"),
    intervalMs: intervalMin * 60_000,
    ntfy: topic
      ? { server: (env.NTFY_SERVER || "https://ntfy.sh").replace(/\/+$/, ""), topic, token: env.NTFY_TOKEN || null }
      : null,
  };
}

/** USD value of `tinybars` at the mirror node rate (`centEquivalent` cents per `hbarEquivalent` HBAR). */
export function hbarToUsdMicro(tinybars: bigint, centEquivalent: number, hbarEquivalent: number): number {
  // micro-USD = tinybars / 1e8 HBAR * (cents / hbarEq) / 100 * 1e6 = tinybars * cents / (hbarEq * 1e4)
  return Number((tinybars * BigInt(centEquivalent)) / (BigInt(hbarEquivalent) * 10_000n));
}

/** One day of costs: the fixed daily floor, or the trailing 24h of ledger costs if higher. */
export function dayOfCostsUsdMicro(db: Db, dailyFixedCostUsdMicro: number, now: Date): number {
  const since = new Date(now.getTime() - DAY_MS).toISOString();
  const row = db
    .prepare("SELECT COALESCE(SUM(usd_micro), 0) AS total FROM ledger WHERE kind = 'cost' AND created_at >= ?")
    .get(since) as { total: number };
  return Math.max(dailyFixedCostUsdMicro, Number(row.total));
}

async function getJson(fetchImpl: typeof fetch, url: string): Promise<unknown> {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`GET ${url} answered ${res.status}`);
  return res.json();
}

/** Total balance of the account in micro-USD: USDC at par plus HBAR at the current rate. */
async function readBalanceUsdMicro(fetchImpl: typeof fetch, config: BalanceAlertConfig): Promise<number> {
  const [account, rate] = (await Promise.all([
    getJson(fetchImpl, `${config.mirrorNodeUrl}/api/v1/accounts/${config.accountId}?transactions=false`),
    getJson(fetchImpl, `${config.mirrorNodeUrl}/api/v1/network/exchangerate`),
  ])) as [
    { balance?: { balance?: number; tokens?: { token_id: string; balance: number }[] } },
    { current_rate?: { cent_equivalent?: number; hbar_equivalent?: number } },
  ];
  const tinybars = account.balance?.balance;
  const cents = rate.current_rate?.cent_equivalent;
  const hbars = rate.current_rate?.hbar_equivalent;
  if (typeof tinybars !== "number" || typeof cents !== "number" || typeof hbars !== "number" || hbars <= 0) {
    throw new Error("mirror node answer is missing the account balance or the exchange rate");
  }
  // USDC has 6 decimals, so its atomic units are micro-USD at par. Absent means none held.
  const usdc = account.balance?.tokens?.find((t) => t.token_id === config.usdcTokenId)?.balance ?? 0;
  return usdc + hbarToUsdMicro(BigInt(tinybars), cents, hbars);
}

export type Notify = (title: string, message: string) => Promise<void>;

/** Sends an alert to ntfy; with no topic configured it only logs. */
export function ntfyNotifier(target: NtfyTarget | null, fetchImpl: typeof fetch = fetch): Notify {
  return async (title, message) => {
    if (!target) return;
    const headers: Record<string, string> = { Title: title, Priority: "high", Tags: "warning" };
    if (target.token) headers.Authorization = `Bearer ${target.token}`;
    const res = await fetchImpl(`${target.server}/${encodeURIComponent(target.topic)}`, {
      method: "POST",
      headers,
      body: message,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`ntfy answered ${res.status}`);
  };
}

function log(level: "info" | "error", event: string, fields: Record<string, unknown>) {
  const line = JSON.stringify({ at: new Date().toISOString(), level, event, ...fields });
  if (level === "error") console.error(line);
  else console.log(line);
}

const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(2)}`;

export interface BalanceMonitorDeps {
  db: Db;
  config: BalanceAlertConfig;
  notify: Notify;
  fetch?: typeof fetch;
  now?: () => Date;
}

/**
 * Alerts on the edges only: once when the balance drops below one day of costs, once when
 * it recovers, and once when the check itself has failed three times in a row.
 */
export function createBalanceMonitor(deps: BalanceMonitorDeps) {
  const fetchImpl = deps.fetch ?? fetch;
  const now = deps.now ?? (() => new Date());
  let low = false;
  let failures = 0;
  let timer: NodeJS.Timeout | undefined;

  async function send(title: string, message: string) {
    try {
      await deps.notify(title, message);
    } catch (err) {
      log("error", "alert_send_failed", { title, error: String(err) });
    }
  }

  async function checkOnce(): Promise<void> {
    let balance: number;
    try {
      balance = await readBalanceUsdMicro(fetchImpl, deps.config);
    } catch (err) {
      failures += 1;
      log("error", "balance_check_failed", { failures, error: String(err) });
      if (failures === FAILURES_BEFORE_ALERT) {
        await send("Preflight balance check failing", `${failures} balance checks in a row failed: ${String(err)}`);
      }
      return;
    }
    failures = 0;

    const dayOfCosts = dayOfCostsUsdMicro(deps.db, deps.config.dailyFixedCostUsdMicro, now());
    const isLow = balance < dayOfCosts;
    const fields = { account: deps.config.accountId, balanceUsdMicro: balance, dayOfCostsUsdMicro: dayOfCosts };
    if (isLow && !low) {
      log("error", "balance_low", fields);
      await send(
        "Preflight balance low",
        `Account ${deps.config.accountId} holds ${usd(balance)}, below one day of costs (${usd(dayOfCosts)}). Top it up.`,
      );
    } else if (!isLow && low) {
      log("info", "balance_recovered", fields);
      await send("Preflight balance recovered", `Account ${deps.config.accountId} holds ${usd(balance)} again.`);
    }
    low = isLow;
  }

  return {
    checkOnce,
    start() {
      if (deps.config.intervalMs <= 0 || timer) return;
      void checkOnce();
      timer = setInterval(() => void checkOnce(), deps.config.intervalMs);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
