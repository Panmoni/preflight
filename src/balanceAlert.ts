// Balance alert: reads the agent account's USDC and HBAR from the mirror node and alerts
// when either runs low. It only reads and notifies; it never moves money.
//
// The two assets are checked apart, because a total would let one hide the other (testnet
// HBAR is priced at the mainnet rate, so a few faucet HBAR would mask an empty USDC float):
// - USDC pays for checks the agent buys, so it is low below one day of costs: the larger of
//   the fixed daily cost and the ledger's cost rows over the trailing 24 hours.
// - HBAR pays network fees, so it is low below a fixed floor (MIN_HBAR).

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
  minHbarTinybars: number;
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
const TINYBARS_PER_HBAR = 100_000_000;
/** While the balance stays low, the low alert repeats this often. */
const REALERT_MS = 6 * 60 * 60 * 1000;
/** Recovery needs twice the low line, so a balance hovering at the line does not flap. */
const RECOVERY_FACTOR = 2;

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
  const intervalMs = Number(intervalRaw) * 60_000;

  const dailyFixedCostUsdMicro = usdMicro("DAILY_FIXED_COST_USD", env.DAILY_FIXED_COST_USD || "0.50");
  if (dailyFixedCostUsdMicro === 0) {
    throw new Error("DAILY_FIXED_COST_USD must be above 0, or the alert can never fire on an empty ledger");
  }

  const minHbarRaw = env.MIN_HBAR || "5";
  if (!/^\d+$/.test(minHbarRaw) || Number(minHbarRaw) === 0 || Number(minHbarRaw) > 1_000_000) {
    throw new Error(`MIN_HBAR must be a whole number of HBAR from 1 to 1000000, got "${minHbarRaw}"`);
  }

  const topic = env.NTFY_TOPIC?.trim() || "";
  // Mainnet holds real money: the float must never run without someone hearing about it.
  if (network === "hedera:mainnet") {
    if (intervalMs === 0) throw new Error("BALANCE_CHECK_INTERVAL_MIN must be above 0 on mainnet: the balance alert cannot be off");
    if (!topic) throw new Error("NTFY_TOPIC must be set on mainnet, or balance alerts reach no one");
  }
  if (!topic && intervalMs > 0 && env.NODE_ENV === "production") {
    throw new Error(
      "NTFY_TOPIC must be set in production, or balance alerts reach no one; set BALANCE_CHECK_INTERVAL_MIN=0 to turn the monitor off",
    );
  }

  return {
    accountId: env.PREFLIGHT_ACCOUNT_ID ?? "",
    mirrorNodeUrl: httpsBase("MIRROR_NODE_URL", env.MIRROR_NODE_URL || defaults.mirror),
    usdcTokenId: defaults.usdc,
    dailyFixedCostUsdMicro,
    minHbarTinybars: Number(minHbarRaw) * TINYBARS_PER_HBAR,
    intervalMs,
    ntfy: topic
      ? { server: httpsBase("NTFY_SERVER", env.NTFY_SERVER || "https://ntfy.sh"), topic, token: env.NTFY_TOKEN || null }
      : null,
  };
}

/** One day of costs: the fixed daily floor, or the trailing 24h of ledger costs if higher. */
export function dayOfCostsUsdMicro(db: Db, dailyFixedCostUsdMicro: number, now: Date): number {
  const since = new Date(now.getTime() - DAY_MS).toISOString();
  const row = db
    .prepare("SELECT COALESCE(SUM(usd_micro), 0) AS total FROM ledger WHERE kind = 'cost' AND created_at >= ?")
    .get(since) as { total: number };
  return Math.max(dailyFixedCostUsdMicro, Number(row.total));
}

/** An error's message plus its cause (undici puts the real network reason in `cause`). */
function describe(err: unknown): string {
  const cause = (err as { cause?: { code?: unknown; message?: unknown } } | undefined)?.cause;
  const detail = cause ? ` (${String(cause.code ?? cause.message ?? cause)})` : "";
  return `${String(err)}${detail}`;
}

/** GET a mirror node path. Errors name the path only, never the base URL, which may carry a key. */
async function getJson(fetchImpl: typeof fetch, base: string, path: string): Promise<unknown> {
  try {
    const res = await fetchImpl(`${base}${path}`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    return await res.json();
  } catch (err) {
    throw new Error(`GET ${path} failed: ${describe(err)}`);
  }
}

const isAmount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

interface BalanceReading {
  usdcAtomic: number;
  tinybars: number;
}

/** Reads the account's HBAR and USDC. USDC has 6 decimals, so its atomic units are micro-USD at par. */
async function readBalance(fetchImpl: typeof fetch, config: BalanceAlertConfig): Promise<BalanceReading> {
  const id = encodeURIComponent(config.accountId);
  const [account, tokens] = (await Promise.all([
    getJson(fetchImpl, config.mirrorNodeUrl, `/api/v1/accounts/${id}?transactions=false`),
    // Filtered server-side: the account endpoint's embedded token list is capped and could omit USDC.
    getJson(fetchImpl, config.mirrorNodeUrl, `/api/v1/accounts/${id}/tokens?token.id=${config.usdcTokenId}`),
  ])) as [{ balance?: { balance?: unknown } }, { tokens?: unknown }];
  const tinybars = account.balance?.balance;
  if (!isAmount(tinybars)) throw new Error("mirror node HBAR balance is missing or malformed");
  if (!Array.isArray(tokens.tokens)) throw new Error("mirror node token answer has no tokens list");
  // Absent means the account holds no USDC (or is not associated with it): a real zero.
  const usdcRow = (tokens.tokens as { token_id?: unknown; balance?: unknown }[]).find(
    (t) => t.token_id === config.usdcTokenId,
  );
  const usdcAtomic = usdcRow === undefined ? 0 : usdcRow.balance;
  if (!isAmount(usdcAtomic)) throw new Error("mirror node USDC balance is malformed");
  return { usdcAtomic, tinybars };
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
    if (!res.ok) {
      const reason = (await res.text().catch(() => "")).slice(0, 200);
      throw new Error(`ntfy answered ${res.status}: ${reason}`);
    }
  };
}

function log(level: "info" | "error", event: string, fields: Record<string, unknown>) {
  const line = JSON.stringify({ at: new Date().toISOString(), level, event, ...fields });
  if (level === "error") console.error(line);
  else console.log(line);
}

/** Rounded down, so an amount just under a line never prints as equal to it. */
const usdc = (atomic: number) => `${(Math.floor(atomic / 10_000) / 100).toFixed(2)} USDC`;
const hbar = (tinybars: number) => `${(Math.floor(tinybars / 1_000_000) / 100).toFixed(2)} HBAR`;

export interface BalanceMonitorDeps {
  db: Db;
  config: BalanceAlertConfig;
  notify: Notify;
  fetch?: typeof fetch;
  now?: () => Date;
}

/**
 * Alerts when USDC or HBAR runs low, repeats that alert every 6 hours while it stays low,
 * and sends one recovery once both are back above twice their low lines. It also alerts
 * once after three failed checks in a row, and once when checks work again. An alert
 * whose send fails is not marked as sent, so the next check sends it again.
 */
export function createBalanceMonitor(deps: BalanceMonitorDeps) {
  const { config } = deps;
  const fetchImpl = deps.fetch ?? fetch;
  const now = deps.now ?? (() => new Date());
  let low = false;
  let lastLowAlertAt = 0;
  let failures = 0;
  let failureAlerted = false;
  let running = false;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  /** True when the alert reached ntfy (or there is no ntfy target). */
  async function send(title: string, message: string): Promise<boolean> {
    try {
      await deps.notify(title, message);
      log("info", "alert_sent", { title, delivered: config.ntfy !== null });
      return true;
    } catch (err) {
      log("error", "alert_send_failed", { title, error: describe(err) });
      return false;
    }
  }

  async function check(): Promise<void> {
    let reading: BalanceReading;
    let dayOfCosts: number;
    try {
      reading = await readBalance(fetchImpl, config);
      if (stopped) return; // shutting down: the database may already be closed
      dayOfCosts = dayOfCostsUsdMicro(deps.db, config.dailyFixedCostUsdMicro, now());
    } catch (err) {
      if (stopped) return;
      failures += 1;
      log("error", "balance_check_failed", { failures, error: describe(err) });
      if (failures >= FAILURES_BEFORE_ALERT && !failureAlerted) {
        failureAlerted = await send(
          "Preflight balance check failing",
          `${failures} balance checks in a row failed, so a low balance would go unnoticed: ${describe(err)}`,
        );
      }
      return;
    }
    if (failureAlerted) {
      const sent = await send("Preflight balance check recovered", "Balance checks work again.");
      if (!sent) return; // keep failureAlerted, so the next check retries this notice
    }
    failures = 0;
    failureAlerted = false;

    const { usdcAtomic, tinybars } = reading;
    const usdcLow = usdcAtomic < dayOfCosts;
    const hbarLow = tinybars < config.minHbarTinybars;
    const isLow = usdcLow || hbarLow;
    const recovered =
      usdcAtomic >= RECOVERY_FACTOR * dayOfCosts && tinybars >= RECOVERY_FACTOR * config.minHbarTinybars;
    const fields = {
      account: config.accountId,
      usdcAtomic,
      tinybars,
      dayOfCostsUsdMicro: dayOfCosts,
      minHbarTinybars: config.minHbarTinybars,
    };
    log(isLow ? "error" : "info", isLow ? "balance_low" : "balance_checked", fields);

    const holdings = `Account ${config.accountId} holds ${usdc(usdcAtomic)} and ${hbar(tinybars)}`;
    if (isLow && (!low || now().getTime() - lastLowAlertAt >= REALERT_MS)) {
      const reasons = [
        usdcLow ? `USDC is below one day of costs (${usdc(dayOfCosts)})` : "",
        hbarLow ? `HBAR is below the fee floor (${hbar(config.minHbarTinybars)})` : "",
      ].filter(Boolean);
      const sent = await send("Preflight balance low", `${holdings}. ${reasons.join("; ")}. Top it up.`);
      if (sent) {
        low = true;
        lastLowAlertAt = now().getTime();
      }
    } else if (low && recovered) {
      const sent = await send("Preflight balance recovered", `${holdings} again.`);
      if (sent) low = false;
    }
  }

  /** Runs one check. Never rejects, and skips if a check is already running. */
  async function checkOnce(): Promise<void> {
    if (running || stopped) return;
    running = true;
    try {
      await check();
    } catch (err) {
      log("error", "balance_monitor_error", { error: describe(err) });
    } finally {
      running = false;
    }
  }

  return {
    checkOnce,
    start() {
      if (config.intervalMs <= 0) {
        log("info", "balance_monitor_disabled", { reason: "BALANCE_CHECK_INTERVAL_MIN=0" });
        return;
      }
      if (timer) return;
      // Never log the ntfy topic: on public ntfy.sh the topic name is the credential.
      log("info", "balance_monitor_started", {
        account: config.accountId,
        mirrorNode: new URL(config.mirrorNodeUrl).origin, // origin only: a keyed URL stays out of the log
        intervalMs: config.intervalMs,
        ntfy: config.ntfy !== null,
      });
      void checkOnce();
      timer = setInterval(() => void checkOnce(), config.intervalMs);
      timer.unref();
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
