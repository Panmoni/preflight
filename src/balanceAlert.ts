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

// USDC token IDs from Circle's "USDC Contract Addresses" page (developers.circle.com/stablecoins/usdc-contract-addresses).
const NETWORKS = {
  "hedera:testnet": { mirror: "https://testnet.mirrornode.hedera.com", usdc: "0.0.429274" },
  "hedera:mainnet": { mirror: "https://mainnet.mirrornode.hedera.com", usdc: "0.0.456858" },
} as const;

const FAILURES_BEFORE_ALERT = 3;
const MAX_INTERVAL_MIN = 1440;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Parses a USD decimal with at most 6 places into integer micro-USD. */
function usdMicro(key: string, raw: string): number {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(raw);
  if (!m) throw new Error(`${key} must be a USD decimal with at most 6 places, got "${raw}"`);
  return Number(m[1]) * 1_000_000 + Number((m[2] ?? "").padEnd(6, "0"));
}

/** An https base URL without a trailing slash. Tokens and balances never travel in clear text. */
function httpsBase(key: string, raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${key} must be an https URL, got "${raw}"`);
  }
  if (url.protocol !== "https:") throw new Error(`${key} must be an https URL, got "${raw}"`);
  return raw.replace(/\/+$/, "");
}

export function loadBalanceAlertConfig(env: NodeJS.ProcessEnv = process.env): BalanceAlertConfig {
  const network = env.HEDERA_NETWORK ?? "hedera:testnet";
  if (!Object.hasOwn(NETWORKS, network)) {
    throw new Error(`HEDERA_NETWORK must be hedera:testnet or hedera:mainnet, got "${network}"`);
  }
  const defaults = NETWORKS[network as keyof typeof NETWORKS];

  const intervalRaw = env.BALANCE_CHECK_INTERVAL_MIN || "15";
  if (!/^\d+$/.test(intervalRaw) || Number(intervalRaw) > MAX_INTERVAL_MIN) {
    throw new Error(`BALANCE_CHECK_INTERVAL_MIN must be a whole number from 0 to ${MAX_INTERVAL_MIN}, got "${intervalRaw}"`);
  }

  const dailyFixedCostUsdMicro = usdMicro("DAILY_FIXED_COST_USD", env.DAILY_FIXED_COST_USD || "0.50");
  if (dailyFixedCostUsdMicro === 0) {
    throw new Error("DAILY_FIXED_COST_USD must be above 0, or the alert can never fire on an empty ledger");
  }

  const topic = env.NTFY_TOPIC || "";
  return {
    accountId: env.PREFLIGHT_ACCOUNT_ID ?? "",
    mirrorNodeUrl: httpsBase("MIRROR_NODE_URL", env.MIRROR_NODE_URL || defaults.mirror),
    usdcTokenId: defaults.usdc,
    dailyFixedCostUsdMicro,
    intervalMs: Number(intervalRaw) * 60_000,
    ntfy: topic
      ? { server: httpsBase("NTFY_SERVER", env.NTFY_SERVER || "https://ntfy.sh"), topic, token: env.NTFY_TOKEN || null }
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

const isAmount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isRatePart = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

interface BalanceReading {
  usdcAtomic: number;
  tinybars: number;
  centEquivalent: number;
  hbarEquivalent: number;
  totalUsdMicro: number;
}

/** Reads the account's USDC and HBAR and prices the total in micro-USD: USDC at par plus HBAR at the current rate. */
async function readBalance(fetchImpl: typeof fetch, config: BalanceAlertConfig): Promise<BalanceReading> {
  const base = config.mirrorNodeUrl;
  const id = encodeURIComponent(config.accountId);
  const [account, tokens, rate] = (await Promise.all([
    getJson(fetchImpl, `${base}/api/v1/accounts/${id}?transactions=false`),
    // Filtered server-side: the account endpoint's embedded token list is capped and could omit USDC.
    getJson(fetchImpl, `${base}/api/v1/accounts/${id}/tokens?token.id=${config.usdcTokenId}`),
    getJson(fetchImpl, `${base}/api/v1/network/exchangerate`),
  ])) as [
    { balance?: { balance?: unknown } },
    { tokens?: unknown },
    { current_rate?: { cent_equivalent?: unknown; hbar_equivalent?: unknown } },
  ];
  const tinybars = account.balance?.balance;
  const centEquivalent = rate.current_rate?.cent_equivalent;
  const hbarEquivalent = rate.current_rate?.hbar_equivalent;
  if (!isAmount(tinybars) || !isRatePart(centEquivalent) || !isRatePart(hbarEquivalent)) {
    throw new Error("mirror node answer is missing or has a malformed account balance or exchange rate");
  }
  if (!Array.isArray(tokens.tokens)) throw new Error("mirror node token answer has no tokens list");
  // USDC has 6 decimals, so its atomic units are micro-USD at par. Absent means none held.
  const usdcRow = (tokens.tokens as { token_id?: unknown; balance?: unknown }[]).find(
    (t) => t.token_id === config.usdcTokenId,
  );
  const usdcAtomic = usdcRow === undefined ? 0 : usdcRow.balance;
  if (!isAmount(usdcAtomic)) throw new Error("mirror node USDC balance is malformed");
  const totalUsdMicro = usdcAtomic + hbarToUsdMicro(BigInt(tinybars), centEquivalent, hbarEquivalent);
  return { usdcAtomic, tinybars, centEquivalent, hbarEquivalent, totalUsdMicro };
}

export type Notify = (title: string, message: string) => Promise<void>;

/** Sends an alert to ntfy. With no topic configured it sends nothing; the monitor still logs every alert. */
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
 * it recovers, and once when the check itself has failed three times in a row. An alert
 * whose send fails is not marked as sent, so the next check sends it again.
 */
export function createBalanceMonitor(deps: BalanceMonitorDeps) {
  const fetchImpl = deps.fetch ?? fetch;
  const now = deps.now ?? (() => new Date());
  let low = false;
  let failures = 0;
  let failureAlerted = false;
  let running = false;
  let timer: NodeJS.Timeout | undefined;

  /** True when the alert reached ntfy (or there is no ntfy target). */
  async function send(title: string, message: string): Promise<boolean> {
    try {
      await deps.notify(title, message);
      return true;
    } catch (err) {
      log("error", "alert_send_failed", { title, error: String(err) });
      return false;
    }
  }

  async function check(): Promise<void> {
    let reading: BalanceReading;
    let dayOfCosts: number;
    try {
      reading = await readBalance(fetchImpl, deps.config);
      dayOfCosts = dayOfCostsUsdMicro(deps.db, deps.config.dailyFixedCostUsdMicro, now());
    } catch (err) {
      failures += 1;
      log("error", "balance_check_failed", { failures, error: String(err) });
      if (failures >= FAILURES_BEFORE_ALERT && !failureAlerted) {
        failureAlerted = await send(
          "Preflight balance check failing",
          `${failures} balance checks in a row failed: ${String(err)}`,
        );
      }
      return;
    }
    failures = 0;
    failureAlerted = false;

    const balance = reading.totalUsdMicro;
    const isLow = balance < dayOfCosts;
    const fields = { account: deps.config.accountId, ...reading, dayOfCostsUsdMicro: dayOfCosts };
    log(isLow ? "error" : "info", isLow ? "balance_low" : "balance_checked", fields);
    if (isLow && !low) {
      const sent = await send(
        "Preflight balance low",
        `Account ${deps.config.accountId} holds ${usd(balance)}, below one day of costs (${usd(dayOfCosts)}). Top it up.`,
      );
      if (sent) low = true;
    } else if (!isLow && low) {
      const sent = await send("Preflight balance recovered", `Account ${deps.config.accountId} holds ${usd(balance)} again.`);
      if (sent) low = false;
    }
  }

  /** Runs one check. Never rejects, and skips if a check is already running. */
  async function checkOnce(): Promise<void> {
    if (running) return;
    running = true;
    try {
      await check();
    } catch (err) {
      log("error", "balance_monitor_error", { error: String(err) });
    } finally {
      running = false;
    }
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
