// HOL Registry Broker (hol.org/registry): the agent directory Preflight lists itself in.
//
// Plain fetch against the broker's REST API. The calls and body shapes match the
// registry-broker client in @hashgraphonline/standards-sdk 0.1.192, which the repo does
// not depend on because it installs about 1.1 GB.
//
// Auth is the broker's ledger login: it issues a challenge, a Hedera key signs it here,
// and the broker answers with an API key. The private key never leaves this process.
// Registration costs broker credits. This module never buys them: the SDK's credit
// purchase sends the payer's raw private key to the broker.

export const HOL_API = "https://hol.org/registry/api/v1";
/** The broker's own directory, where a direct registration is listed. */
export const HOL_REGISTRY = "hashgraph-online";

const TIMEOUT_MS = 20_000;
const PROGRESS_INTERVAL_MS = 1_500;
const PROGRESS_TIMEOUT_MS = 300_000;
const CHALLENGE_HEADER = "Registry Broker Ledger Authorization\n";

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
  profile: Record<string, unknown>;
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

function httpsUrl(value: string, what: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Agent card ${what} is not a URL: ${value}`);
  }
  if (url.protocol !== "https:") throw new Error(`Agent card ${what} must be https, got ${value}`);
  return value;
}

/**
 * The broker's registration body, built from the live agent card (`buildAgentCard`) so the
 * listing says what the card says. `cardUrl` is where the card was fetched from.
 */
export function holRegistration(card: unknown, cardUrl: string): HolRegistration {
  if (typeof card !== "object" || card === null) throw new Error("Agent card is not a JSON object");
  const c = card as Record<string, unknown>;
  const endpoints = Array.isArray(c.endpoints) ? (c.endpoints as Record<string, unknown>[]) : [];
  const check = endpoints.find((e) => typeof e?.url === "string" && e.url.endsWith("/v1/check/token"));
  if (!check) throw new Error("Agent card lists no /v1/check/token endpoint");
  const endpoint = httpsUrl(check.url as string, "check endpoint");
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
      properties: { agentCard: httpsUrl(cardUrl, "URL") },
    },
    endpoint,
    protocol: "x402",
    communicationProtocol: "x402",
    registry: HOL_REGISTRY,
    metadata: { publicUrl: httpsUrl(web.endpoint as string, "web endpoint"), category: "risk-checks" },
  };
}

export interface HolClientOptions {
  fetch?: typeof fetch;
  api?: string;
}

async function call(
  opts: HolClientOptions,
  path: string,
  init: { method: "GET" | "POST"; body?: unknown; headers?: Record<string, string> },
): Promise<Record<string, unknown>> {
  const f = opts.fetch ?? fetch;
  const res = await f((opts.api ?? HOL_API) + path, {
    method: init.method,
    headers: { ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) throw new Error(`HOL ${init.method} ${path} returned ${res.status}: ${text.slice(0, 300)}`);
  if (typeof json !== "object" || json === null) throw new Error(`HOL ${path} returned no JSON object: ${text.slice(0, 300)}`);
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
 * Log in to the broker as a Hedera account. `sign` gets the challenge's UTF-8 bytes and
 * returns the raw signature; `publicKey` is the signer's public key as the Hedera SDK
 * prints it. Before signing, the challenge must read as the broker's login message for
 * this account and network, so the key never signs anything else.
 */
export async function holLogin(
  account: { accountId: string; network: HederaNetwork; publicKey: string; sign: (message: Uint8Array) => Uint8Array },
  opts: HolClientOptions = {},
): Promise<HolSession> {
  if (!/^0\.0\.\d+$/.test(account.accountId)) throw new Error(`Account must look like 0.0.1234567, got ${account.accountId}`);
  const challenge = await call(opts, "/auth/ledger/challenge", {
    method: "POST",
    body: { accountId: account.accountId, network: account.network },
  });
  const { challengeId, message } = challenge;
  if (typeof challengeId !== "string" || typeof message !== "string") throw new Error("HOL challenge has no challengeId or message");
  const lines = message.split("\n");
  if (
    !message.startsWith(CHALLENGE_HEADER) ||
    !lines.includes(`Account: ${account.accountId}`) ||
    !lines.includes(`Network: hedera:${account.network}`)
  ) {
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
  availableCredits: number;
  shortfallCredits: number;
  /** HBAR the shortfall costs at the broker's rate, or null when it gives no rate. */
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
  const available = num(q, "availableCredits") ?? 0;
  const shortfall = num(q, "shortfallCredits") ?? Math.max(0, required - available);
  const perHbar = num(q, "creditsPerHbar");
  return {
    requiredCredits: required,
    availableCredits: available,
    shortfallCredits: shortfall,
    shortfallHbar: perHbar && perHbar > 0 ? Math.ceil((shortfall / perHbar) * 1e8) / 1e8 : null,
  };
}

/** Agents already listed in the broker's directory at this endpoint. */
export async function holFindListing(endpoint: string, name: string, opts: HolClientOptions = {}): Promise<string[]> {
  const params = new URLSearchParams({ registry: HOL_REGISTRY, q: name, limit: "50" });
  const res = await call(opts, `/search?${params}`, { method: "GET" });
  const hits = Array.isArray(res.hits) ? (res.hits as Record<string, unknown>[]) : [];
  return hits
    .filter((h) => (h.endpoints as { primary?: unknown } | undefined)?.primary === endpoint)
    .map((h) => String(h.uaid));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Register and wait for the broker to finish. Returns the listing's UAID. A pending
 * registration is polled until it completes; a partial or failed one throws with the
 * broker's errors.
 */
export async function holRegister(
  session: HolSession,
  body: HolRegistration,
  opts: HolClientOptions & { pollMs?: number; timeoutMs?: number } = {},
): Promise<{ uaid: string; status: string }> {
  const res = await call(opts, "/register", { method: "POST", body, headers: authHeaders(session) });
  const uaid = typeof res.uaid === "string" ? res.uaid : null;
  const status = typeof res.status === "string" ? res.status : res.success === true ? "created" : "unknown";
  if (res.success !== true) throw new Error(`HOL registration ${status}: ${JSON.stringify(res.errors ?? res).slice(0, 500)}`);
  if (status !== "pending") {
    if (!uaid) throw new Error("HOL registration returned no UAID");
    return { uaid, status };
  }

  const attemptId = res.attemptId;
  if (typeof attemptId !== "string" || attemptId === "") throw new Error("HOL registration is pending with no attemptId");
  const deadline = Date.now() + (opts.timeoutMs ?? PROGRESS_TIMEOUT_MS);
  while (Date.now() < deadline) {
    await sleep(opts.pollMs ?? PROGRESS_INTERVAL_MS);
    let progress: Record<string, unknown>;
    try {
      const raw = await call(opts, `/register/progress/${encodeURIComponent(attemptId)}`, {
        method: "GET",
        headers: authHeaders(session),
      });
      progress = (raw.progress ?? {}) as Record<string, unknown>;
    } catch (err) {
      // The broker answers 404 until it has recorded the attempt.
      if (err instanceof Error && / returned 404:/.test(err.message)) continue;
      throw err;
    }
    const done = progress.status;
    const finalUaid = typeof progress.uaid === "string" ? progress.uaid : uaid;
    if (done === "completed") {
      if (!finalUaid) throw new Error("HOL registration completed with no UAID");
      return { uaid: finalUaid, status: "created" };
    }
    if (done === "partial" || done === "failed") {
      throw new Error(`HOL registration ${done}: ${JSON.stringify(progress.errors ?? progress).slice(0, 500)}`);
    }
  }
  throw new Error(`HOL registration ${attemptId} still pending after the timeout; check ${HOL_API}/register/progress/${attemptId}`);
}

/** Public link that resolves the listing, for the submission checklist. */
export function holListingUrl(uaid: string): string {
  return `${HOL_API}/resolve/${encodeURIComponent(uaid)}`;
}
