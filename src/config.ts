// Service configuration, read from the environment only. No secrets live here.

export type HederaNetwork = "hedera:testnet" | "hedera:mainnet";

export interface Config {
  port: number;
  trustProxyHops: number;
  network: HederaNetwork;
  payTo: string;
  facilitatorUrls: string[];
  priceCheckUsd: string;
  databasePath: string;
  rateLimitIpPerMin: number;
  rateLimitPayerPerMin: number;
  /** Builder-controlled payer accounts: their payments are shown in the ledger, never counted as revenue. */
  builderAccountIds: string[];
  spendCapUsdMicroPerHour: number;
  /** Null until the VPS exists: no hosting rows are accrued. */
  hosting: HostingConfig | null;
}

export interface HostingConfig {
  provider: string;
  usdMicroPerMonth: number;
  invoiceLine: string;
  /** First UTC day (YYYY-MM-DD) to accrue. */
  startDate: string;
}

const ACCOUNT_ID = /^0\.0\.\d+$/;

/** Exact decimal USD (up to six places) to integer micro-USD. */
export function usdToMicro(key: string, raw: string): number {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(raw);
  const micro = m ? Number(m[1]) * 1_000_000 + Number((m[2] ?? "").padEnd(6, "0")) : NaN;
  if (!Number.isSafeInteger(micro)) throw new Error(`${key} must be a USD amount with at most six decimals, got "${raw}"`);
  return micro;
}

function hosting(env: NodeJS.ProcessEnv): HostingConfig | null {
  const monthly = env.HOSTING_USD_PER_MONTH?.trim() ?? "";
  const provider = env.HOSTING_PROVIDER?.trim() ?? "";
  const invoiceLine = env.HOSTING_INVOICE_LINE?.trim() ?? "";
  if (monthly === "") {
    // A half-set hosting block would silently drop hosting from the books.
    if (provider !== "" || invoiceLine !== "") throw new Error("HOSTING_USD_PER_MONTH must be set when HOSTING_PROVIDER or HOSTING_INVOICE_LINE is");
    return null;
  }
  if (provider === "" || invoiceLine === "") {
    throw new Error("HOSTING_PROVIDER and HOSTING_INVOICE_LINE must be set when HOSTING_USD_PER_MONTH is");
  }
  const startDate = env.HOSTING_START_DATE || "2026-12-03";
  const parsed = Date.parse(`${startDate}T00:00:00Z`);
  // The round-trip rejects dates like 2026-02-31, which Date.parse rolls into March.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(parsed) || new Date(parsed).toISOString().slice(0, 10) !== startDate) {
    throw new Error(`HOSTING_START_DATE must be a date like 2026-12-03, got "${startDate}"`);
  }
  return { provider, usdMicroPerMonth: usdToMicro("HOSTING_USD_PER_MONTH", monthly), invoiceLine, startDate };
}

function int(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${key} must be a non-negative integer, got "${raw}"`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const payTo = env.PREFLIGHT_ACCOUNT_ID ?? "";
  if (!ACCOUNT_ID.test(payTo)) {
    throw new Error("PREFLIGHT_ACCOUNT_ID must be a Hedera account ID like 0.0.1234567 (see env.example)");
  }
  const network = env.HEDERA_NETWORK ?? "hedera:testnet";
  if (network !== "hedera:testnet" && network !== "hedera:mainnet") {
    throw new Error(`HEDERA_NETWORK must be hedera:testnet or hedera:mainnet, got "${network}"`);
  }
  if (network === "hedera:mainnet" && !env.FACILITATOR_URLS) {
    throw new Error("FACILITATOR_URLS must be set on mainnet; the default facilitator is testnet only");
  }
  const facilitatorUrls = (env.FACILITATOR_URLS ?? "https://x402.org/facilitator")
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
  if (facilitatorUrls.length === 0) throw new Error("FACILITATOR_URLS must name at least one facilitator");
  const priceCheckUsd = env.PRICE_CHECK_USD ?? "0.001";
  if (!/^\d+(\.\d+)?$/.test(priceCheckUsd) || Number(priceCheckUsd) < 0.000001) {
    throw new Error(`PRICE_CHECK_USD must be a decimal of at least 0.000001 (one USDC atomic unit), got "${priceCheckUsd}"`);
  }
  const databasePath = env.DATABASE_PATH ?? "./data/preflight.sqlite";
  if (databasePath === "") throw new Error("DATABASE_PATH is set but empty; unset it or give a file path");
  const builderAccountIds = (env.BUILDER_ACCOUNT_IDS ?? "")
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);
  const badBuilder = builderAccountIds.find((a) => !ACCOUNT_ID.test(a));
  if (badBuilder !== undefined) throw new Error(`BUILDER_ACCOUNT_IDS must list Hedera account IDs, got "${badBuilder}"`);

  return {
    port: int(env, "PORT", 8402),
    trustProxyHops: int(env, "TRUST_PROXY_HOPS", 0),
    network,
    payTo,
    facilitatorUrls,
    priceCheckUsd,
    databasePath,
    rateLimitIpPerMin: int(env, "RATE_LIMIT_IP_PER_MIN", 60),
    rateLimitPayerPerMin: int(env, "RATE_LIMIT_PAYER_PER_MIN", 30),
    builderAccountIds,
    spendCapUsdMicroPerHour: usdToMicro("SPEND_CAP_USD_PER_HOUR", env.SPEND_CAP_USD_PER_HOUR || "0.50"),
    hosting: hosting(env),
  };
}
