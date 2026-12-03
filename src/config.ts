// Service configuration, read from the environment only. Secrets come from env
// at runtime and are never logged or committed.

import { DEFAULT_MIRROR_URLS } from "./mirrorNode.js";
import type { TokenPrice } from "./spend.js";
import { CURRENT_LABEL_SET } from "./labels/set.js";

import type { EnsNetwork } from "./ens.js";

export type HederaNetwork = "hedera:testnet" | "hedera:mainnet";

export interface Config {
  port: number;
  trustProxyHops: number;
  network: HederaNetwork;
  payTo: string;
  facilitatorUrls: string[];
  priceQuickUsd: string;
  priceStandardUsd: string;
  priceDeepUsd: string;
  databasePath: string;
  rateLimitIpPerMin: number;
  rateLimitPayerPerMin: number;
  /** Builder-controlled payer accounts: their payments are shown in the ledger, never counted as revenue. */
  builderAccountIds: string[];
  spendCapUsdMicroPerHour: number;
  /** Most the agent pays for one x402 data purchase. */
  maxPurchaseUsdMicro: number;
  /** Null until the VPS exists: no hosting rows are accrued. */
  hosting: HostingConfig | null;
  /** Public origin of the service, used for the absolute URLs in the agent card. No trailing slash. */
  publicBaseUrl: string;
  /** ERC-8004 agentId on Hedera testnet, once registered. */
  erc8004AgentId: number | null;
  /** HCS-14 UAID of the mainnet agent, once derived. */
  hcs14Uaid: string | null;
  /** Public half of the response-signing key, lowercase hex, published in the agent card. */
  signingPublicKey: string | null;
  mirrorNodeUrl: string;
  /** Ed25519 key that signs results; never the paying key. Unset on testnet means a per-process key. */
  signingPrivateKey: string | undefined;
  deepinfraApiKey: string | undefined;
  deepinfraModel: string;
  anthropicApiKey: string | undefined;
  anthropicModel: string;
  /** List price per million tokens, used to reserve and book each LLM call's cost. */
  deepinfraPrice: TokenPrice;
  anthropicPrice: TokenPrice;
  llmTimeoutMs: number;
  /** Frozen label set under labels/sets to load, or "none" to run without one. */
  labelSetVersion: string;
  /** Preflight's own ENS name (Sepolia), once registered. */
  ensName: string | null;
  /** Where counterparty ENS names are looked up. Null: the lookup is off. */
  ensLookup: { rpcUrl: string; network: EnsNetwork } | null;
  /** Payers who agreed to be named on the public books: account ID to public name. Everyone else is counted, never named. */
  booksPublicPayers: Map<string, string>;
  /** Origins of the other networks' instances, whose books the dashboard shows beside this one's. */
  booksPeerUrls: string[];
  policy: PolicyConfig;
  /** Null until a topic exists: ledger rows, receipt roots and policy changes queue in the outbox. */
  hcs: HcsConfig | null;
  /** Null until the Bloxchain treasury is deployed (R27): the ledger shows no guard. */
  treasuryGuard: TreasuryGuardConfig | null;
}

export interface PolicyConfig {
  /** "demo" is the separate instance whose float is drained on stage; it may never use the main agent's account. */
  instance: "main" | "demo";
  /** MAIN_AGENT_ACCOUNT_ID on a demo instance, null on main: the boot refuses demo keys that are this account's paying key. */
  mainAgentAccountId: string | null;
  /** DAILY_FIXED_COST_USD, shared with the balance alert; Hibernate is judged against it. */
  fixedCostUsdMicroPerDay: number;
  /** Settled paid checks per minute above which demand pricing switches on. */
  demandRpmThreshold: number;
  /** How far demand pricing raises prices, in percent. */
  demandPriceUpPct: number;
}

/** The public HCS topic. Its keys stay in env (HCS_OPERATOR_KEY, HCS_SUBMIT_KEY), never here. */
export interface HcsConfig {
  topicId: string;
  /** Account that pays HCS fees, signing with HCS_OPERATOR_KEY. */
  operatorId: string;
}

function optional(env: NodeJS.ProcessEnv, key: string): string | null {
  const raw = env[key];
  return raw === undefined || raw.trim() === "" ? null : raw.trim();
}

/** An absolute https URL (http only for localhost). `shown` is how errors quote the raw value. */
export function httpsUrl(key: string, raw: string, shown: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${key} must be an absolute URL, got ${shown}`);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error(`${key} must use https (http only for localhost)`);
  }
  return url;
}

/** An https origin (http only for localhost), with no path, query or credentials. */
function httpsOrigin(key: string, raw: string, example: string): string {
  const url = httpsUrl(key, raw, `"${raw}" (e.g. ${example})`);
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error(`${key} must give origins only, with no path, query or credentials`);
  }
  return url.origin;
}

function publicBaseUrl(raw: string | null, port: number): string {
  return raw === null ? `http://localhost:${port}` : httpsOrigin("PUBLIC_BASE_URL", raw, "https://preflight.example");
}

const PAYER_NAME = /^[\p{L}\p{N} .'&()_-]{1,40}$/u;

/** "0.0.8001=Team Alpha,0.0.8002=Beta Bot": payers who gave permission to be named. */
function publicPayers(raw: string | null): Map<string, string> {
  const payers = new Map<string, string>();
  for (const pair of (raw ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
    const eq = pair.indexOf("=");
    const account = pair.slice(0, eq).trim();
    const name = pair.slice(eq + 1).trim();
    if (eq < 0 || !ACCOUNT_ID.test(account) || !PAYER_NAME.test(name)) {
      throw new Error(`BOOKS_PUBLIC_PAYERS must list account=name pairs like 0.0.8001=Team Alpha (name: up to 40 letters, digits, spaces or .'&()_-), got "${pair}"`);
    }
    if (payers.has(account)) throw new Error(`BOOKS_PUBLIC_PAYERS names ${account} twice`);
    payers.set(account, name);
  }
  return payers;
}

/**
 * Other networks' instances: https origins, fetched by the dashboard in the reader's browser.
 * Duplicates and this instance's own origin are dropped, so one env file can serve both.
 */
function peerUrls(raw: string | null, self: string): string[] {
  const origins = (raw ?? "")
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean)
    .map((u) => httpsOrigin("BOOKS_PEER_URLS", u, "https://mainnet.preflight.example"));
  return [...new Set(origins)].filter((o) => o !== self);
}

function agentId(raw: string | null): number | null {
  if (raw === null) return null;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n)) throw new Error(`ERC8004_AGENT_ID must be a non-negative integer, got "${raw}"`);
  return n;
}

/** The label set version is a directory name under labels/sets, so it is held to a safe shape. */
function labelSetVersion(raw: string | undefined): string {
  const v = raw?.trim() || CURRENT_LABEL_SET;
  if (!/^(none|v\d+)$/.test(v)) throw new Error(`LABEL_SET_VERSION must be "none" or a version like v1, got "${v}"`);
  return v;
}

function uaid(raw: string | null): string | null {
  if (raw === null) return null;
  // No spaces, CR or LF: the UAID goes into a response header.
  if (!/^uaid:(aid:[1-9A-HJ-NP-Za-km-z]+|did:[A-Za-z0-9._:%-]+)(;[A-Za-z0-9._:@=%/+-]+)*$/.test(raw)) {
    throw new Error(`HCS14_UAID must be an HCS-14 UAID like uaid:aid:...;uid=0;..., got "${raw}" (run pnpm identity:uaid)`);
  }
  return raw;
}

// Lowercase ASCII labels only, so the name is safe in a response header. ENSIP-15
// also rejects "--" in a label's third and fourth places.
function ensName(raw: string | null): string | null {
  if (raw === null) return null;
  if (!/^(?:(?!..--)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+eth$/.test(raw)) {
    throw new Error(`ENS_NAME must be a lowercase .eth name like preflight.eth, got "${raw}"`);
  }
  return raw;
}

// Hosted RPC URLs carry an API key in the path or query, so errors never echo the value.
function ensLookup(env: NodeJS.ProcessEnv): Config["ensLookup"] {
  const rpcUrl = optional(env, "ENS_RPC_URL");
  if (rpcUrl === null) return null;
  const network = optional(env, "ENS_NETWORK") ?? "mainnet";
  if (network !== "mainnet" && network !== "sepolia") throw new Error(`ENS_NETWORK must be mainnet or sepolia, got "${network}"`);
  httpsUrl("ENS_RPC_URL", rpcUrl, "a value not shown here (it may hold an API key)");
  return { rpcUrl, network };
}

// Only public-key shapes pass, so a pasted private key is never published on the card.
// A raw 32-byte Ed25519 public key is refused because it looks like a raw private key; use DER.
const PUBLIC_KEY_SHAPES = [
  /^302a300506032b6570032100[0-9a-f]{64}$/, // Ed25519, DER SubjectPublicKeyInfo
  /^302d300706052b8104000a032200[0-9a-f]{66}$/, // ECDSA secp256k1 compressed, DER SubjectPublicKeyInfo
  /^0[23][0-9a-f]{64}$/, // ECDSA secp256k1 compressed, raw
];

function publicKey(raw: string | null): string | null {
  if (raw === null) return null;
  const hex = raw.replace(/^0x/, "").toLowerCase();
  if (!PUBLIC_KEY_SHAPES.some((shape) => shape.test(hex))) {
    throw new Error(
      "PREFLIGHT_SIGNING_PUBLIC_KEY must be a DER-encoded Ed25519/ECDSA public key or a raw compressed ECDSA public key in hex, never a private key",
    );
  }
  return hex;
}

/** Where the agent's guarded treasury lives: a Bloxchain account and its AgentSpendGuard. */
export interface TreasuryGuardConfig {
  rpcUrl: string;
  chainId: number;
  account: `0x${string}`;
  guard: `0x${string}`;
}

export interface HostingConfig {
  provider: string;
  usdMicroPerMonth: number;
  invoiceLine: string;
  /** First UTC day (YYYY-MM-DD) to accrue. */
  startDate: string;
}

/** Hedera entity ID (account or topic). */
const ACCOUNT_ID = /^0\.0\.\d+$/;

/** "input,output" in USD per million tokens, like "0.20,0.60". */
function tokenPrice(env: NodeJS.ProcessEnv, key: string, modelKey: string, defaultModel: string, fallback: string): TokenPrice {
  // The default price fits only the default model; a changed model would be billed at the wrong rate.
  const model = env[modelKey]?.trim();
  if (model && model !== defaultModel && !env[key]?.trim()) throw new Error(`${key} must be set when ${modelKey} is: a changed model needs its price`);
  const raw = env[key]?.trim() || fallback;
  const m = /^(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(raw.replace(/\s/g, ""));
  const ok = (n: number) => Number.isFinite(n) && n > 0 && n <= 1000;
  if (!m || !ok(Number(m[1])) || !ok(Number(m[2]))) {
    throw new Error(`${key} must be "input,output" USD per million tokens, each above 0 and at most 1000, like "0.20,0.60", got "${raw}"`);
  }
  return { inputPerMillionUsd: Number(m[1]), outputPerMillionUsd: Number(m[2]) };
}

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

function dailyFixedCost(env: NodeJS.ProcessEnv): number {
  const micro = usdToMicro("DAILY_FIXED_COST_USD", env.DAILY_FIXED_COST_USD || "0.50");
  // Zero would mean the agent could never hibernate, however empty its float.
  if (micro === 0) throw new Error("DAILY_FIXED_COST_USD must be above 0");
  return micro;
}

function policy(env: NodeJS.ProcessEnv, payTo: string): PolicyConfig {
  const instance = env.PREFLIGHT_INSTANCE || "main";
  if (instance !== "main" && instance !== "demo") throw new Error(`PREFLIGHT_INSTANCE must be main or demo, got "${instance}"`);
  let mainAgentAccountId: string | null = null;
  if (instance === "demo") {
    // The demo drains its float on stage; pointing it at the real agent's account would drain the real agent.
    const main = env.MAIN_AGENT_ACCOUNT_ID ?? "";
    if (!ACCOUNT_ID.test(main)) throw new Error("MAIN_AGENT_ACCOUNT_ID must name the real agent's account when PREFLIGHT_INSTANCE=demo");
    // Compared as numbers: 0.0.0123 and 0.0.123 are the same account.
    if (Number(main.slice(4)) === Number(payTo.slice(4))) throw new Error("The demo instance must use its own account: PREFLIGHT_ACCOUNT_ID equals MAIN_AGENT_ACCOUNT_ID");
    mainAgentAccountId = main;
  }
  const demandRpmThreshold = int(env, "DEMAND_RPM_THRESHOLD", 30);
  if (demandRpmThreshold < 2 || demandRpmThreshold > 100_000) throw new Error("DEMAND_RPM_THRESHOLD must be from 2 to 100000");
  const demandPriceUpPct = int(env, "DEMAND_PRICE_UP_PCT", 50);
  // A typo like 5000 would charge 51 times the price.
  if (demandPriceUpPct > 500) throw new Error("DEMAND_PRICE_UP_PCT must be from 0 to 500");
  return {
    instance,
    mainAgentAccountId,
    fixedCostUsdMicroPerDay: dailyFixedCost(env),
    demandRpmThreshold,
    demandPriceUpPct,
  };
}

function hcs(env: NodeJS.ProcessEnv, payTo: string, mainAgentAccountId: string | null): HcsConfig | null {
  const topicId = env.HCS_TOPIC_ID?.trim() ?? "";
  const operatorId = env.HCS_OPERATOR_ID?.trim() ?? "";
  const hasKey = (env.HCS_OPERATOR_KEY?.trim() ?? "") !== "";
  const hasSubmitKey = (env.HCS_SUBMIT_KEY?.trim() ?? "") !== "";
  if (topicId === "") {
    // A half-set block would leave the books unpublished without a word.
    if (operatorId !== "" || hasKey || hasSubmitKey) {
      throw new Error("HCS_TOPIC_ID must be set when HCS_OPERATOR_ID, HCS_OPERATOR_KEY or HCS_SUBMIT_KEY is");
    }
    return null;
  }
  if (!ACCOUNT_ID.test(topicId)) throw new Error(`HCS_TOPIC_ID must be a topic ID like 0.0.1234567, got "${topicId}"`);
  if (!ACCOUNT_ID.test(operatorId)) throw new Error("HCS_OPERATOR_ID must be a Hedera account ID when HCS_TOPIC_ID is set");
  if (!hasKey) throw new Error("HCS_OPERATOR_KEY must be set when HCS_TOPIC_ID is set");
  // Key separation: HCS fees never come from the account that receives payments.
  // Compared as numbers: 0.0.0123 and 0.0.123 are the same account.
  if (Number(operatorId.slice(4)) === Number(payTo.slice(4))) throw new Error("HCS_OPERATOR_ID must be its own account, not PREFLIGHT_ACCOUNT_ID");
  // Nor, on a demo, from the real agent's account (PAN-586): checked here, offline, so a mirror outage cannot skip it.
  if (mainAgentAccountId && Number(operatorId.slice(4)) === Number(mainAgentAccountId.slice(4))) {
    throw new Error("HCS_OPERATOR_ID must not be MAIN_AGENT_ACCOUNT_ID: the demo would pay HCS fees from the real agent");
  }
  return { topicId, operatorId };
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function treasuryGuard(env: NodeJS.ProcessEnv): TreasuryGuardConfig | null {
  // The owner key can reconfigure the treasury at once; the service must never hold it.
  if (env.GUARD_OWNER_PRIVATE_KEY?.trim()) {
    throw new Error("GUARD_OWNER_PRIVATE_KEY must not be in the service's env; it belongs in .env.guard, offline");
  }
  const keys = ["GUARD_RPC_URL", "GUARD_CHAIN_ID", "GUARD_ACCOUNT_ADDRESS", "GUARD_CONTRACT_ADDRESS"] as const;
  const read = (k: (typeof keys)[number]) => env[k]?.trim() ?? "";
  const missing = keys.filter((k) => read(k) === "");
  if (missing.length === keys.length) return null;
  if (missing.length > 0) throw new Error(`${missing.join(", ")} must be set when any GUARD_* variable is`);
  const [rpcUrl, chainId, account, guard] = keys.map(read) as [string, string, string, string];
  // The shown value omits the URL: an RPC URL often carries a provider key.
  httpsUrl("GUARD_RPC_URL", rpcUrl, "a URL that is not https");
  const id = Number(chainId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`GUARD_CHAIN_ID must be a positive integer, got "${chainId}"`);
  for (const [key, value] of [["GUARD_ACCOUNT_ADDRESS", account], ["GUARD_CONTRACT_ADDRESS", guard]] as const) {
    if (!EVM_ADDRESS.test(value)) throw new Error(`${key} must be a 0x-prefixed 20-byte address, got "${value}"`);
  }
  return { rpcUrl, chainId: id, account: account as `0x${string}`, guard: guard as `0x${string}` };
}

function int(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${key} must be a non-negative integer, got "${raw}"`);
  return n;
}

function price(env: NodeJS.ProcessEnv, key: string, fallback: string): string {
  const raw = env[key] ?? fallback;
  // At most 6 decimals: USDC's precision, so the card advertises exactly what the paywall charges.
  if (!/^\d+(\.\d{1,6})?$/.test(raw) || Number(raw) < 0.000001) {
    throw new Error(`${key} must be a decimal of at least 0.000001 with at most 6 decimals (USDC precision), got "${raw}"`);
  }
  return raw;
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
  // The facilitator settles real payments on mainnet: https only, no credentials, and never
  // a testnet one (x402.org's default facilitator is testnet only, as above).
  for (const raw of facilitatorUrls) {
    const url = httpsUrl("FACILITATOR_URLS", raw, "an entry not shown here (it may hold credentials)");
    if (url.username || url.password) throw new Error("FACILITATOR_URLS entries must not carry credentials");
    if (network === "hedera:mainnet" && (url.hostname === "x402.org" || url.hostname.split(".").includes("testnet"))) {
      throw new Error(`FACILITATOR_URLS names a testnet facilitator (${url.hostname}) on mainnet`);
    }
  }
  const priceQuickUsd = price(env, "PRICE_QUICK_USD", "0.005");
  const priceStandardUsd = price(env, "PRICE_STANDARD_USD", "0.02");
  if (Number(priceStandardUsd) < Number(priceQuickUsd)) {
    throw new Error("PRICE_STANDARD_USD must not be below PRICE_QUICK_USD");
  }
  const priceDeepUsd = price(env, "PRICE_DEEP_USD", "0.10");
  if (Number(priceDeepUsd) < Number(priceStandardUsd)) {
    throw new Error("PRICE_DEEP_USD must not be below PRICE_STANDARD_USD");
  }
  const mirrorNodeUrl = env.MIRROR_NODE_URL || DEFAULT_MIRROR_URLS[network];
  let mirror: URL;
  try {
    mirror = new URL(mirrorNodeUrl);
  } catch {
    throw new Error(`MIRROR_NODE_URL must be a URL, got "${mirrorNodeUrl}"`);
  }
  // Mirror URLs are echoed to buyers as evidence: https only, never credentials in them.
  if (mirror.protocol !== "https:" || mirror.username || mirror.password) {
    throw new Error("MIRROR_NODE_URL must be an https URL without credentials");
  }
  const llmTimeoutMs = int(env, "LLM_TIMEOUT_MS", 4000);
  if (llmTimeoutMs < 500) throw new Error(`LLM_TIMEOUT_MS must be at least 500, got ${llmTimeoutMs}`);
  const databasePath = env.DATABASE_PATH ?? "./data/preflight.sqlite";
  if (databasePath === "") throw new Error("DATABASE_PATH is set but empty; unset it or give a file path");
  const builderAccountIds = (env.BUILDER_ACCOUNT_IDS ?? "")
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);
  const badBuilder = builderAccountIds.find((a) => !ACCOUNT_ID.test(a));
  if (badBuilder !== undefined) throw new Error(`BUILDER_ACCOUNT_IDS must list Hedera account IDs, got "${badBuilder}"`);
  const maxPurchaseUsdMicro = usdToMicro("MAX_PURCHASE_USD", env.MAX_PURCHASE_USD || "0.01");
  if (maxPurchaseUsdMicro <= 0) throw new Error("MAX_PURCHASE_USD must be above zero");

  const port = int(env, "PORT", 8402);
  const baseUrl = publicBaseUrl(optional(env, "PUBLIC_BASE_URL"), port);
  const policyConfig = policy(env, payTo);
  return {
    port,
    trustProxyHops: int(env, "TRUST_PROXY_HOPS", 0),
    network,
    payTo,
    facilitatorUrls,
    priceQuickUsd,
    priceStandardUsd,
    priceDeepUsd,
    databasePath,
    rateLimitIpPerMin: int(env, "RATE_LIMIT_IP_PER_MIN", 60),
    rateLimitPayerPerMin: int(env, "RATE_LIMIT_PAYER_PER_MIN", 30),
    builderAccountIds,
    spendCapUsdMicroPerHour: usdToMicro("SPEND_CAP_USD_PER_HOUR", env.SPEND_CAP_USD_PER_HOUR || "0.50"),
    maxPurchaseUsdMicro,
    hosting: hosting(env),
    publicBaseUrl: baseUrl,
    erc8004AgentId: agentId(optional(env, "ERC8004_AGENT_ID")),
    hcs14Uaid: uaid(optional(env, "HCS14_UAID")),
    signingPublicKey: publicKey(optional(env, "PREFLIGHT_SIGNING_PUBLIC_KEY")),
    mirrorNodeUrl,
    signingPrivateKey: optional(env, "SIGNING_PRIVATE_KEY") ?? undefined,
    deepinfraApiKey: optional(env, "DEEPINFRA_API_KEY") ?? undefined,
    deepinfraModel: env.DEEPINFRA_MODEL || "deepseek-ai/DeepSeek-V4.1-Flash",
    anthropicApiKey: optional(env, "ANTHROPIC_API_KEY") ?? undefined,
    anthropicModel: env.ANTHROPIC_MODEL || "claude-haiku-5-5",
    deepinfraPrice: tokenPrice(env, "DEEPINFRA_PRICE_USD_PER_MTOK", "DEEPINFRA_MODEL", "deepseek-ai/DeepSeek-V4.1-Flash", "0.20,0.60"),
    anthropicPrice: tokenPrice(env, "ANTHROPIC_PRICE_USD_PER_MTOK", "ANTHROPIC_MODEL", "claude-haiku-5-5", "0.10,0.50"),
    llmTimeoutMs,
    labelSetVersion: labelSetVersion(env.LABEL_SET_VERSION),
    ensName: ensName(optional(env, "ENS_NAME")),
    ensLookup: ensLookup(env),
    booksPublicPayers: publicPayers(optional(env, "BOOKS_PUBLIC_PAYERS")),
    booksPeerUrls: peerUrls(optional(env, "BOOKS_PEER_URLS"), baseUrl),
    policy: policyConfig,
    hcs: hcs(env, payTo, policyConfig.mainAgentAccountId),
    treasuryGuard: treasuryGuard(env),
  };
}
