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

export function createMirrorNode(baseUrl: string, fetchImpl: typeof fetch = fetch, timeoutMs = 4000): MirrorNode {
  const base = baseUrl.replace(/\/+$/, "");

  async function get(url: string): Promise<Response> {
    return fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  }

  return {
    async readToken(tokenId) {
      const tokenUrl = `${base}/api/v1/tokens/${tokenId}`;
      const res = await get(tokenUrl);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`mirror node returned ${res.status} for token ${tokenId}`);
      const token = (await res.json()) as MirrorToken;

      // Only holders above the threshold: at most 1 / HOLDER_THRESHOLD of them, so one page.
      const supply = BigInt(/^\d+$/.test(token.total_supply ?? "") ? token.total_supply! : "0");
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
        }
      } catch {
        // Holders are a secondary read: the rules run without them at lower confidence.
      }
      return { token, holders, sources: holders ? [tokenUrl, holdersUrl] : [tokenUrl] };
    },
  };
}
