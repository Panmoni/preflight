// Hedera mirror-node reads for the token check. Free, public REST; no key.

import { HOLDER_THRESHOLD, type HolderSnapshot, type MirrorToken } from "./checks/tokenRules.js";
import type { HederaNetwork } from "./config.js";

export const DEFAULT_MIRROR_URLS: Record<HederaNetwork, string> = {
  "hedera:testnet": "https://testnet.mirrornode.hedera.com",
  "hedera:mainnet": "https://mainnet-public.mirrornode.hedera.com",
};

const HOLDER_PAGE = 100;

export interface TokenReading {
  token: MirrorToken;
  /** Null when the balances query failed; the rules then lower their confidence. */
  holders: HolderSnapshot | null;
  /** Mirror-node URLs read, for the evidence list. */
  sources: string[];
}

export interface MirrorNode {
  /** Null when the mirror node does not know the token. Throws when the mirror node fails. */
  readToken(tokenId: string): Promise<TokenReading | null>;
}

/** The mirror node's own not-found body. Any other 404 (wrong base URL, a proxy) is an error, not an unknown token. */
function isMirrorNotFound(body: unknown): boolean {
  const messages = (body as { _status?: { messages?: Array<{ message?: unknown }> } } | null)?._status?.messages;
  return Array.isArray(messages) && messages.some((m) => typeof m?.message === "string" && /not found/i.test(m.message));
}

function warn(fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ at: new Date().toISOString(), level: "warn", ...fields }));
}

export function createMirrorNode(baseUrl: string, fetchImpl: typeof fetch = fetch, timeoutMs = 4000): MirrorNode {
  const base = baseUrl.replace(/\/+$/, "");

  async function get(url: string): Promise<Response> {
    return fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  }

  return {
    async readToken(tokenId) {
      const tokenUrl = `${base}/api/v1/tokens/${tokenId}`;
      const res = await get(tokenUrl);
      if (res.status === 404) {
        if (isMirrorNotFound(await res.json().catch(() => null))) return null;
        throw new Error(`mirror node returned a 404 without its not-found body for token ${tokenId}; check MIRROR_NODE_URL`);
      }
      if (!res.ok) throw new Error(`mirror node returned ${res.status} for token ${tokenId}`);
      const token = (await res.json()) as MirrorToken;
      // Fail closed on a body that is not this token: an empty or foreign body would otherwise score as clean.
      if (token?.token_id !== tokenId) throw new Error(`mirror node answered for ${String(token?.token_id)} when asked for ${tokenId}`);

      if (!/^\d+$/.test(token.total_supply ?? "")) {
        warn({ event: "mirror_supply_unreadable", tokenId });
        return { token, holders: null, sources: [tokenUrl] };
      }
      // Only holders above the threshold: at most 1 / HOLDER_THRESHOLD of them, so one page.
      const supply = BigInt(token.total_supply!);
      if (supply === 0n) return { token, holders: { balances: [], truncated: false }, sources: [tokenUrl] };
      const min = supply / BigInt(Math.round(1 / HOLDER_THRESHOLD));
      const holdersUrl = `${base}/api/v1/tokens/${tokenId}/balances?account.balance=gte:${min}&limit=${HOLDER_PAGE}`;
      let holders: HolderSnapshot | null = null;
      try {
        const hr = await get(holdersUrl);
        if (hr.ok) {
          const body = (await hr.json()) as { balances?: Array<{ account: string; balance: number }>; links?: { next?: string | null } };
          holders = {
            balances: (body.balances ?? []).map((b) => ({ account: b.account, balance: Number(b.balance) })),
            truncated: Boolean(body.links?.next),
          };
        } else {
          warn({ event: "mirror_holders_failed", tokenId, status: hr.status });
        }
      } catch (err) {
        // Holders are a secondary read: the rules run without them at lower confidence.
        warn({ event: "mirror_holders_failed", tokenId, error: String(err) });
      }
      return { token, holders, sources: holders ? [tokenUrl, holdersUrl] : [tokenUrl] };
    },
  };
}
