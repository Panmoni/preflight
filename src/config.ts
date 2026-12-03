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
  if (!/^0\.0\.\d+$/.test(payTo)) {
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
  };
}
