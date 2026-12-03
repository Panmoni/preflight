// HOL Registry Broker (hol.org/registry): the agent directory Preflight lists itself in.
//
// Plain fetch against the broker's REST API. The calls and body shapes match the
// registry-broker client in @hashgraphonline/standards-sdk 0.1.192 (dist/es chunks es170,
// es173, es229, es231), which the repo does not depend on because of its install size.
//
// Auth is the broker's ledger login: it issues a challenge, a Hedera key signs it here,
// and the broker answers with an API key. The private key never leaves this process.
// Registration costs broker credits. This module never buys them: the SDK's
// purchaseCreditsWithHbar (es227) posts the payer's raw private key to /credits/purchase
// as `payerKey`.

export const HOL_API = "https://hol.org/registry/api/v1";
/** The broker's own directory, where a direct registration is listed. */
export const HOL_REGISTRY = "hashgraph-online";

const TIMEOUT_MS = 20_000;
/** Registration does on-chain work for the broker, so it gets longer before we give up. */
const REGISTER_TIMEOUT_MS = 120_000;
const PROGRESS_INTERVAL_MS = 1_500;
const PROGRESS_TIMEOUT_MS = 300_000;
const MAX_POLL_ERRORS = 3;
const SEARCH_LIMIT = 100;
const MAX_CHALLENGE_LENGTH = 512;
/** Longest login validity the key will sign for. */
const MAX_CHALLENGE_TTL_MS = 60 * 60_000;
/** Answers that mean the broker refused /register before doing any work. Any other failure is an unknown outcome. */
const CLEAN_REFUSALS = new Set([400, 401, 402, 403, 422]);

// HCS-11 profile codes, from the standards SDK's AIAgentType and AIAgentCapability.
const PROFILE_TYPE_AI_AGENT = 1;
const AI_AGENT_AUTONOMOUS = 1;
const CAPABILITIES = [
  10, // TRANSACTION_ANALYTICS
  13, // SECURITY_MONITORING
  15, // FRAUD_DETECTION
  17, // API_INTEGRATION
];

export type HederaNetwork = "testnet" | "mainnet";

export interface HolRegistration {
  profile: { display_name: string; properties: { agentCard: string } } & Record<string, unknown>;
  endpoint: string;
  protocol: string;
  communicationProtocol: string;
  registry: string;
  metadata: Record<string, unknown>;
}

function str(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  if (typeof value !== "string" || value.trim() === "") throw new Error(`Agent card has no ${key}`);
  return value.trim();
}

function parseHttps(value: string, what: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Agent card ${what} is not a URL: ${value}`);
  }
  if (url.protocol !== "https:") throw new Error(`Agent card ${what} must be https, got ${value}`);
  return url;
}

/** One spelling per URL, so a listing matches whatever case or trailing slash it was stored with. */
export function sameUrl(a: string, b: string): boolean {
  const norm = (s: string) => {
    try {
      return new URL(s).href.replace(/\/$/, "");
    } catch {
      return s;
    }
  };
  return norm(a) === norm(b);
}

/**
 * The broker's registration body, built from the live agent card (`buildAgentCard`) so the
 * listing says what the card says. `cardUrl` is where the card was fetched from; the endpoints
 * the listing advertises must be on that same origin.
 */
export function holRegistration(card: unknown, cardUrl: string): HolRegistration {
  if (typeof card !== "object" || card === null) throw new Error("Agent card is not a JSON object");
  const c = card as Record<string, unknown>;
  const origin = parseHttps(cardUrl, "URL").origin;
  const onCardOrigin = (value: string, what: string): string => {
    if (parseHttps(value, what).origin !== origin) throw new Error(`Agent card ${what} ${value} is not on ${origin}`);
    return value;
  };

  const endpoints = Array.isArray(c.endpoints) ? (c.endpoints as Record<string, unknown>[]) : [];
  const check = endpoints.find((e) => typeof e?.url === "string" && e.url.endsWith("/v1/check/token"));
  if (!check) throw new Error("Agent card lists no /v1/check/token endpoint");
  const services = Array.isArray(c.services) ? (c.services as Record<string, unknown>[]) : [];
  const web = services.find((s) => s?.name === "web" && typeof s.endpoint === "string");
  if (!web) throw new Error("Agent card lists no web service");

  return {
    profile: {
      version: "1.0",
      type: PROFILE_TYPE_AI_AGENT,
      display_name: str(c, "name"),
      bio: str(c, "description"),
      aiAgent: { type: AI_AGENT_AUTONOMOUS, capabilities: CAPABILITIES },
      properties: { agentCard: cardUrl },
    },
    endpoint: onCardOrigin(check.url as string, "check endpoint"),
    protocol: "x402",
    communicationProtocol: "x402",
    registry: HOL_REGISTRY,
    metadata: { publicUrl: onCardOrigin(web.endpoint as string, "web endpoint"), category: "risk-checks" },
  };
}

export interface HolClientOptions {
  fetch?: typeof fetch;
  api?: string;
}

/** A broker answer that was not 2xx. */
export class HolError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call(
  opts: HolClientOptions,
  path: string,
  init: { method: "GET" | "POST"; body?: unknown; headers?: Record<string, string>; timeoutMs?: number },
): Promise<Record<string, unknown>> {
  const f = opts.fetch ?? fetch;
  const res = await f((opts.api ?? HOL_API) + path, {
    method: init.method,
    headers: { ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    // A redirect would carry x-api-key to wherever it points.
    redirect: "error",
    signal: AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS),
  });
  const text = await res.text();
  // Login answers can hold the API key, so their bodies are never printed.
  const shown = path.startsWith("/auth/") ? "(body withheld)" : text.slice(0, 300);
  if (!res.ok) throw new HolError(`HOL ${init.method} ${path} returned ${res.status}: ${shown}`, res.status);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (typeof json !== "object" || json === null) throw new Error(`HOL ${path} returned no JSON object: ${shown}`);
  return json as Record<string, unknown>;
}

export interface HolSession {
  apiKey: string;
  accountId: string;
}

function authHeaders(session: HolSession): Record<string, string> {
  return { "x-api-key": session.apiKey, "x-account-id": session.accountId };
}

/**
 * True only for the broker's login message for this account and network, line for line:
 * header, Account, Network, Secret, Expires, and expiring within the hour. Anything else is
 * refused unsigned.
 */
export function isLoginChallenge(message: string, accountId: string, network: HederaNetwork, now = Date.now()): boolean {
  if (message.length > MAX_CHALLENGE_LENGTH) return false;
  const lines = message.split("\n");
  const expires = /^Expires: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z)$/.exec(lines[4] ?? "");
  const expiresAt = expires ? Date.parse(expires[1] as string) : NaN;
  return (
    lines.length === 5 &&
    lines[0] === "Registry Broker Ledger Authorization" &&
    lines[1] === `Account: ${accountId}` &&
    lines[2] === `Network: hedera:${network}` &&
    /^Secret: [0-9a-f]{16,128}$/.test(lines[3] ?? "") &&
    expiresAt > now &&
    expiresAt <= now + MAX_CHALLENGE_TTL_MS
  );
}

/**
 * Log in to the broker as a Hedera account. `sign` gets the challenge's UTF-8 bytes and
 * returns the raw signature; `publicKey` is the signer's public key as the Hedera SDK
 * prints it. The challenge must pass `isLoginChallenge` first, so the key signs nothing else.
 */
export async function holLogin(
  account: { accountId: string; network: HederaNetwork; publicKey: string; sign: (message: Uint8Array) => Uint8Array },
  opts: HolClientOptions & { now?: number } = {},
): Promise<HolSession> {
  if (!/^0\.0\.\d+$/.test(account.accountId)) throw new Error(`Account must look like 0.0.1234567, got ${account.accountId}`);
  const challenge = await call(opts, "/auth/ledger/challenge", {
    method: "POST",
    body: { accountId: account.accountId, network: account.network },
  });
  const { challengeId, message } = challenge;
  if (typeof challengeId !== "string" || typeof message !== "string") throw new Error("HOL challenge has no challengeId or message");
  if (!isLoginChallenge(message, account.accountId, account.network, opts.now)) {
    throw new Error(`HOL challenge is not a login message for ${account.accountId} on ${account.network}; refusing to sign it`);
  }

  const signature = Buffer.from(account.sign(new TextEncoder().encode(message))).toString("base64");
  const verified = await call(opts, "/auth/ledger/verify", {
    method: "POST",
    body: {
      challengeId,
      accountId: account.accountId,
      network: account.network,
      signature,
      signatureKind: "raw",
      publicKey: account.publicKey,
    },
  });
  if (typeof verified.key !== "string" || verified.key === "") throw new Error("HOL verify returned no API key");
  return { apiKey: verified.key, accountId: account.accountId };
}

export interface HolQuote {
  requiredCredits: number;
  /** Null when the broker does not say. */
  availableCredits: number | null;
  /** Null when the broker gives neither the shortfall nor the balance; it still refuses an underfunded --send. */
  shortfallCredits: number | null;
  /** HBAR the shortfall costs at the broker's rate, or null when unknown. An estimate, not a price. */
  shortfallHbar: number | null;
}

function num(obj: Record<string, unknown>, key: string): number | null {
  const value = obj[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** What the registration costs in credits, and what the account is short. */
export async function holQuote(session: HolSession, body: HolRegistration, opts: HolClientOptions = {}): Promise<HolQuote> {
  const q = await call(opts, "/register/quote", { method: "POST", body, headers: authHeaders(session) });
  const required = num(q, "requiredCredits");
  if (required === null) throw new Error(`HOL quote has no requiredCredits: ${JSON.stringify(q).slice(0, 300)}`);
  const available = num(q, "availableCredits");
  const given = num(q, "shortfallCredits");
  const shortfall = given !== null ? Math.max(0, given) : available !== null ? Math.max(0, required - available) : null;
  const perHbar = num(q, "creditsPerHbar");
  return {
    requiredCredits: required,
    availableCredits: available,
    shortfallCredits: shortfall,
    shortfallHbar: shortfall !== null && perHbar && perHbar > 0 ? Math.ceil((shortfall / perHbar) * 1e8) / 1e8 : null,
  };
}

/**
 * UAIDs of agents already in the broker's directory at this endpoint or card. Throws when the
 * broker's answer has no hit list, so an unreadable search never reads as "not listed".
 */
export async function holFindListing(body: HolRegistration, opts: HolClientOptions = {}): Promise<{ uaids: string[]; complete: boolean }> {
  const params = new URLSearchParams({ registry: HOL_REGISTRY, q: body.profile.display_name, limit: String(SEARCH_LIMIT) });
  const res = await call(opts, `/search?${params}`, { method: "GET" });
  if (!Array.isArray(res.hits)) throw new Error(`HOL search returned no hit list: ${JSON.stringify(res).slice(0, 300)}`);
  const hits = res.hits as Record<string, unknown>[];
  const total = num(res, "total");
  const matches = (h: Record<string, unknown>) => {
    const primary = (h.endpoints as { primary?: unknown } | undefined)?.primary;
    const card = (h.profile as { properties?: { agentCard?: unknown } } | undefined)?.properties?.agentCard;
    return (
      (typeof primary === "string" && sameUrl(primary, body.endpoint)) ||
      (typeof card === "string" && sameUrl(card, body.profile.properties.agentCard))
    );
  };
  return {
    uaids: hits.filter(matches).map((h) => (typeof h.uaid === "string" ? h.uaid : "(broker gave no UAID)")),
    // A full page with no total may have been cut short.
    complete: hits.length < SEARCH_LIMIT && (total === null || total <= hits.length),
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The register call reached the broker, or may have, and did not end cleanly. Credits may be
 * spent and the listing may still appear, so the caller must check before trying again.
 */
export class HolOutcomeUnknown extends Error {
  constructor(
    message: string,
    readonly attemptId: string | null = null,
    readonly uaid: string | null = null,
  ) {
    super(message);
  }
}

const SUCCESS = new Set(["created", "duplicate", "updated"]);

/**
 * Register and wait for the broker to finish. Returns the listing's UAID. A pending
 * registration is polled until it completes. A refused registration throws `Error`; one
 * whose outcome is unclear (a timeout, a partial result, a dropped poll) throws
 * `HolOutcomeUnknown`.
 */
export async function holRegister(
  session: HolSession,
  body: HolRegistration,
  opts: HolClientOptions & { pollMs?: number; timeoutMs?: number } = {},
): Promise<{ uaid: string; status: string }> {
  let res: Record<string, unknown>;
  try {
    res = await call(opts, "/register", { method: "POST", body, headers: authHeaders(session), timeoutMs: REGISTER_TIMEOUT_MS });
  } catch (err) {
    if (err instanceof HolError && CLEAN_REFUSALS.has(err.status)) throw err;
    throw new HolOutcomeUnknown(`HOL register did not answer cleanly: ${err instanceof Error ? err.message : String(err)}`);
  }
  const uaid = typeof res.uaid === "string" ? res.uaid : null;
  const attemptId = typeof res.attemptId === "string" && res.attemptId !== "" ? res.attemptId : null;
  const status = typeof res.status === "string" ? res.status : null;
  const where = `attemptId ${attemptId ?? "none"}, uaid ${uaid ?? "none"}`;

  const unknown = (message: string, u = uaid) => new HolOutcomeUnknown(message, attemptId, u);

  if (res.success === true && (status === null || SUCCESS.has(status))) {
    if (!uaid) throw unknown(`HOL registration succeeded with no UAID (${where})`);
    return { uaid, status: status ?? "created" };
  }
  if (res.success !== true || status !== "pending") {
    throw unknown(`HOL registration ${status ?? "failed"} (${where}): ${JSON.stringify(res.errors ?? res).slice(0, 500)}`);
  }
  if (!attemptId) throw unknown("HOL registration is pending with no attemptId");

  const deadline = Date.now() + (opts.timeoutMs ?? PROGRESS_TIMEOUT_MS);
  let last = "pending";
  let errors = 0;
  while (Date.now() < deadline) {
    await sleep(opts.pollMs ?? PROGRESS_INTERVAL_MS);
    let progress: Record<string, unknown>;
    try {
      const raw = await call(opts, `/register/progress/${encodeURIComponent(attemptId)}`, {
        method: "GET",
        headers: authHeaders(session),
      });
      if (typeof raw.progress !== "object" || raw.progress === null) {
        throw new Error(`HOL progress answer has no progress object: ${JSON.stringify(raw).slice(0, 300)}`);
      }
      progress = raw.progress as Record<string, unknown>;
      errors = 0;
    } catch (err) {
      // The broker answers 404 until it has recorded the attempt.
      if (err instanceof HolError && err.status === 404) {
        last = "not yet recorded (404)";
        continue;
      }
      if (++errors < MAX_POLL_ERRORS) continue;
      throw unknown(`HOL progress for ${where} failed ${errors} times: ${err instanceof Error ? err.message : String(err)}`);
    }
    last = typeof progress.status === "string" ? progress.status : "no status";
    const finalUaid = typeof progress.uaid === "string" ? progress.uaid : uaid;
    if (last === "completed") {
      if (!finalUaid) throw unknown(`HOL registration completed with no UAID (${where})`);
      return { uaid: finalUaid, status: "created" };
    }
    if (last === "partial" || last === "failed") {
      throw unknown(`HOL registration ${last} (${where}): ${JSON.stringify(progress.errors ?? progress).slice(0, 500)}`, finalUaid);
    }
  }
  throw unknown(`HOL registration still ${last} after the timeout (${where}); it may yet complete`);
}

/** Where to watch an attempt the broker has not finished. */
export function holProgressUrl(attemptId: string): string {
  return `${HOL_API}/register/progress/${encodeURIComponent(attemptId)}`;
}

/** Public link that resolves the listing, for the submission checklist. */
export function holListingUrl(uaid: string): string {
  return `${HOL_API}/resolve/${encodeURIComponent(uaid)}`;
}
