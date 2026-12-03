// Reads for the agent check: the ERC-8004 registries on Hedera testnet (eth_call
// through the mirror node), the agent's registration file, the HOL Registry
// Broker for HCS-14 UAIDs, and the USDC payments an agent wallet has received.
//
// The registration file URI is chosen by whoever registered the agent, so the
// fetch is guarded: https (or ipfs:// through a public gateway, or an inline
// data: URI) only, port 443, no host that resolves to a private, loopback or
// link-local address, no redirects, and a size and time cap. A DNS answer that
// changes between the check and the connection is not caught; the cap on what
// is read and the fact that only parsed fields reach the response bound that.

import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import {
  decodeAddress,
  decodeAddressArray,
  decodeString,
  decodeSummary,
  encodeGetAgentWallet,
  encodeGetClients,
  encodeGetSummary,
  encodeOwnerOf,
  encodeTokenURI,
  NONEXISTENT_TOKEN_ERROR,
} from "./erc8004.js";
import { HOL_API } from "./hol.js";
import { ERC8004_IDENTITY_REGISTRY } from "./identity.js";
import { cleanLabel } from "./checks/token.js";
import type { HolListing, PaymentFacts, RegistrationRead, ReputationFacts } from "./checks/agentRules.js";

/** ERC-8004 ReputationRegistry on Hedera testnet (plan, Identity). */
export const ERC8004_REPUTATION_REGISTRY = "0x8004B663056A597Dffe9eCcC1965A193B7388713";
/** ipfs.io and dweb.link now answer with a service-worker notice; Pinata's gateway still serves files. */
export const IPFS_GATEWAY = "https://gateway.pinata.cloud/ipfs/";
/** getSummary over more clients risks the mirror node's gas limit; the result says how many it covered. */
export const MAX_SUMMARY_CLIENTS = 100;
/** One mirror-node page of the wallet's newest transactions. */
export const PAYMENT_PAGE = 100;
const MAX_FILE_BYTES = 64 * 1024;
const ZERO_ADDRESS = "0x" + "0".repeat(40);

export interface Erc8004Entry {
  /** Null when no agent has this ID. */
  owner: string | null;
  registrationUri: string | null;
  wallet: string | null;
}

export interface AgentRegistry {
  /** Throws when the mirror node fails. */
  readEntry(agentId: number): Promise<Erc8004Entry>;
  /** Never throws: a file that cannot be read is reported as unreadable. */
  readRegistration(uri: string): Promise<RegistrationRead>;
  /** Throws when the mirror node fails. */
  readReputation(agentId: number): Promise<ReputationFacts>;
  /** Throws when the mirror node fails. */
  readPayments(wallet: string): Promise<PaymentFacts>;
  /** Null when the broker does not know the UAID. Throws when the broker fails. */
  resolveUaid(uaid: string): Promise<HolListing | null>;
}

export interface AgentRegistryOptions {
  /** A Hedera testnet mirror node: ERC-8004 is deployed on testnet only. */
  mirrorUrl: string;
  /** Hedera testnet USDC, the asset x402 payments settle in. */
  usdcTokenId: string;
  holApi?: string;
  fetchImpl?: typeof fetch;
  /** Resolves a host to every address it has; injectable for tests. */
  lookup?: (host: string) => Promise<string[]>;
  timeoutMs?: number;
}

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) blocked.addSubnet(net, prefix, "ipv6");

/** True for any address a server-side fetch must not reach: private, loopback, link-local, multicast and the like. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  // IPv4-mapped IPv6 is refused outright. Not a BlockList rule: BlockList also matches plain
  // IPv4 addresses against ::ffff:0:0/96, which would refuse every IPv4 host.
  // The URL parser normalises every spelling (0:0:0:0:0:ffff:7f00:1, ::FFFF:127.0.0.1) to ::ffff:.
  if (family === 6 && new URL(`http://[${address}]`).hostname.startsWith("[::ffff:")) return true;
  return blocked.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** A registrant- or broker-chosen name: control and format characters (bidi, zero-width) removed. */
export const displayName = (v: unknown): string | null => {
  const s = cleanLabel(v)?.replace(/\p{Cf}/gu, "").trim();
  return s ? s : null;
};

/** A registration URI fit to sign and show: https or ipfs, at most 512 characters, no control or format characters. */
export function shownUri(uri: string | null): string | null {
  if (uri === null || uri.length > 512 || /[\p{Cc}\p{Cf}\s]/u.test(uri)) return null;
  return /^(https|ipfs):\/\//.test(uri) ? uri : null;
}

const defaultLookup = async (host: string) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** The https URL to fetch for a registration URI, or the reason it is refused. */
export function registrationUrl(uri: string): { url: URL } | { refused: string } {
  let target = uri;
  if (uri.startsWith("ipfs://")) {
    const path = uri.slice("ipfs://".length).replace(/^ipfs\//, "");
    if (!/^[A-Za-z0-9]{46,100}(\/[A-Za-z0-9._~-]+)*$/.test(path)) return { refused: "not an IPFS CID path" };
    target = IPFS_GATEWAY + path;
  }
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return { refused: "not a URL" };
  }
  if (url.protocol !== "https:") return { refused: `scheme ${url.protocol} is not https, ipfs or data` };
  if (url.port !== "" && url.port !== "443") return { refused: "a port other than 443" };
  if (url.username || url.password) return { refused: "credentials in the URL" };
  return { url };
}

/** A data: URI's JSON, decoded locally with no fetch. */
function dataUriJson(uri: string): string {
  const m = /^data:application\/json(;charset=utf-8)?(;base64)?,(.*)$/is.exec(uri);
  if (!m) throw new Error("data URI is not application/json");
  const body = m[3]!;
  const text = m[2] ? Buffer.from(body, "base64").toString("utf8") : decodeURIComponent(body);
  if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new Error(`data URI is over ${MAX_FILE_BYTES} bytes`);
  return text;
}

/** Reads a response body, stopping at maxBytes. */
async function cappedText(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get("content-length"));
  if (declared > maxBytes) throw new Error(`file is ${declared} bytes, over ${maxBytes}`);
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(`file is over ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createAgentRegistry(opts: AgentRegistryOptions): AgentRegistry {
  const mirror = opts.mirrorUrl.replace(/\/+$/, "");
  const hol = (opts.holApi ?? HOL_API).replace(/\/+$/, "");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const lookup = opts.lookup ?? defaultLookup;
  const timeoutMs = opts.timeoutMs ?? 5000;

  /** eth_call through the mirror node. Returns the result, or the revert data when the call reverts. */
  async function ethCall(to: string, data: string): Promise<{ result: string } | { revert: string }> {
    const res = await fetchImpl(`${mirror}/api/v1/contracts/call`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ block: "latest", estimate: false, to, data }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await res.json().catch(() => null)) as { result?: unknown; _status?: { messages?: Array<{ message?: unknown; data?: unknown }> } } | null;
    if (res.ok && typeof body?.result === "string") return { result: body.result };
    const msg = body?._status?.messages?.[0];
    if (res.status === 400 && msg?.message === "CONTRACT_REVERT_EXECUTED") return { revert: typeof msg.data === "string" ? msg.data : "0x" };
    throw new Error(`mirror node contracts/call returned ${res.status} for ${data.slice(0, 10)}`);
  }

  async function view(to: string, data: string): Promise<string> {
    const out = await ethCall(to, data);
    if ("revert" in out) throw new Error(`${data.slice(0, 10)} reverted with ${out.revert.slice(0, 10)}`);
    return out.result;
  }

  async function mirrorGet(path: string): Promise<Response> {
    return fetchImpl(`${mirror}${path}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  }

  return {
    async readEntry(agentId) {
      const owned = await ethCall(ERC8004_IDENTITY_REGISTRY, encodeOwnerOf(agentId));
      if ("revert" in owned) {
        if (owned.revert.toLowerCase().startsWith(NONEXISTENT_TOKEN_ERROR)) return { owner: null, registrationUri: null, wallet: null };
        throw new Error(`ownerOf(${agentId}) reverted with ${owned.revert.slice(0, 10)}`);
      }
      const [uri, wallet] = await Promise.all([
        view(ERC8004_IDENTITY_REGISTRY, encodeTokenURI(agentId)),
        view(ERC8004_IDENTITY_REGISTRY, encodeGetAgentWallet(agentId)),
      ]);
      const w = decodeAddress(wallet);
      // Above the 64 KB file cap, so an on-chain data: registration file is judged by its contents, not refused here.
      const registrationUri = decodeString(uri, 96 * 1024).trim();
      return { owner: decodeAddress(owned.result), registrationUri: registrationUri === "" ? null : registrationUri, wallet: w === ZERO_ADDRESS ? null : w };
    },

    async readRegistration(uri) {
      try {
        let text: string;
        if (uri.startsWith("data:")) {
          text = dataUriJson(uri);
        } else {
          const target = registrationUrl(uri);
          if ("refused" in target) return { status: "unreadable", detail: `refused: ${target.refused}` };
          const host = target.url.hostname.replace(/^\[|\]$/g, "");
          const addresses = isIP(host) ? [host] : await lookup(host);
          if (addresses.length === 0 || addresses.some(isBlockedAddress)) return { status: "unreadable", detail: "refused: host resolves to a private or reserved address" };
          const res = await fetchImpl(target.url, { redirect: "error", headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
          if (!res.ok) return { status: "unreadable", detail: `HTTP ${res.status}` };
          text = await cappedText(res, MAX_FILE_BYTES);
        }
        const file = JSON.parse(text) as unknown;
        if (file === null || typeof file !== "object" || Array.isArray(file)) return { status: "unreadable", detail: "not a JSON object" };
        return { status: "ok", file: file as Record<string, unknown> };
      } catch (err) {
        return { status: "unreadable", detail: String(err).slice(0, 200) };
      }
    },

    async readReputation(agentId) {
      const clients = decodeAddressArray(await view(ERC8004_REPUTATION_REGISTRY, encodeGetClients(agentId)));
      if (clients.length === 0) return { clients: 0, clientsRead: 0, count: 0, value: 0 };
      const read = clients.slice(0, MAX_SUMMARY_CLIENTS);
      const summary = decodeSummary(await view(ERC8004_REPUTATION_REGISTRY, encodeGetSummary(agentId, read)));
      return { clients: clients.length, clientsRead: read.length, ...summary };
    },

    async readPayments(wallet) {
      const acct = await mirrorGet(`/api/v1/accounts/${wallet}?transactions=false`);
      // A wallet with no Hedera account has never received anything.
      if (acct.status === 404) return { receipts: 0, transactionsRead: 0, truncated: false };
      if (!acct.ok) throw new Error(`mirror node returned ${acct.status} for account ${wallet}`);
      const id = ((await acct.json()) as { account?: unknown }).account;
      if (typeof id !== "string" || !/^0\.0\.\d+$/.test(id)) throw new Error(`mirror node gave no account ID for ${wallet}`);

      const res = await mirrorGet(`/api/v1/transactions?account.id=${id}&result=success&order=desc&limit=${PAYMENT_PAGE}`);
      if (!res.ok) throw new Error(`mirror node returned ${res.status} for ${id}'s transactions`);
      const body = (await res.json()) as {
        transactions?: Array<{ token_transfers?: Array<{ token_id?: unknown; account?: unknown; amount?: unknown }> }>;
        links?: { next?: string | null };
      };
      if (!Array.isArray(body.transactions)) throw new Error(`mirror node returned no transaction list for ${id}`);
      const receipts = body.transactions.filter((t) =>
        (t.token_transfers ?? []).some((x) => x.token_id === opts.usdcTokenId && x.account === id && Number(x.amount) > 0),
      ).length;
      return { receipts, transactionsRead: body.transactions.length, truncated: Boolean(body.links?.next) };
    },

    async resolveUaid(uaid) {
      const res = await fetchImpl(`${hol}/resolve/${encodeURIComponent(uaid)}`, {
        redirect: "error",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs * 2),
      });
      if (res.status === 404) {
        // Only the broker's own answer means "not registered"; a proxy or moved-path 404 is a failed read.
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        if (typeof body?.error === "string" && /UAID not found/i.test(body.error)) return null;
        throw new Error("HOL Registry Broker returned a 404 without its not-found body");
      }
      if (!res.ok) throw new Error(`HOL Registry Broker returned ${res.status} resolving a UAID`);
      const agent = ((await res.json()) as { agent?: Record<string, unknown> }).agent;
      if (!agent || typeof agent !== "object") throw new Error("HOL Registry Broker answered with no agent");
      // Fail closed on an answer for another UAID.
      if (agent.uaid !== uaid && !(typeof agent.uaid === "string" && uaid.startsWith(agent.uaid + ";"))) {
        throw new Error("HOL Registry Broker answered for a different UAID");
      }
      const meta = (agent.metadata ?? {}) as Record<string, unknown>;
      const profile = (agent.profile ?? {}) as Record<string, unknown>;
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
      const registry = typeof agent.registry === "string" && /^[A-Za-z0-9._-]{1,40}$/.test(agent.registry) ? agent.registry : "unknown";
      const status = typeof meta.status === "string" && /^[A-Za-z_-]{1,20}$/.test(meta.status) ? meta.status.toLowerCase() : null;
      return {
        // The broker's own UAID, so parameters the caller added are never signed as if the listing vouched for them.
        uaid: agent.uaid as string,
        registry,
        name: displayName(agent.name ?? profile.display_name),
        status,
        rating: num(meta.rating),
        totalInteractions: num(meta.totalInteractions),
      };
    },
  };
}
