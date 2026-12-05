// Holder balances bought over x402 for the token check (R4, PAN-592).
//
// A Standard token check on testnet buys hbar402's token-snapshot and reads its top
// holders for the holder-concentration rule. The mirror node's holder read stays the
// fallback: any failed or unreadable buy returns null, and the check runs on the
// mirror's holders instead. A buy that went through is booked as a cost row by the
// buyer whether or not its data is usable.
//
// The buy runs before the Standard check's LLM call and before the customer's payment settles,
// so a check that then fails would have bought for nothing. Two guards keep that from repeating:
// a usable snapshot is reused for the same token for ten minutes, so a retry does not buy again,
// and no buy starts unless the hourly spend cap has room for it and the LLM call after it.
//
// The snapshot's balances are converted to the mirror's units through the snapshot's own
// total supply, so each holder's share of supply is what the seller reported, whatever
// unit it uses for balances.

import type { Buyer } from "./buyer.js";
import type { HolderSnapshot, MirrorToken } from "./checks/tokenRules.js";
import { HBAR402_TOKEN_SNAPSHOT } from "./sellers.js";

export interface PaidHolders {
  holders: HolderSnapshot;
  /** HashScan link to the agent's payment for the data. */
  evidence: string;
}

/** Buys the holder balances of a token. Null when the buy or its data failed. */
export type BuyHolders = (token: MirrorToken) => Promise<PaidHolders | null>;

const ENTITY_ID = /^0\.0\.\d{1,19}$/;
/** The concentration rule reads the top ten holders. */
const TOP = 10;
/**
 * How long a check waits for a buy. The buyer's own timeouts run to 75 s, past Try a check's
 * 60 s loopback; a slower buy keeps running, and is still booked, while the check scores on the
 * mirror's holders.
 */
export const BUY_WAIT_MS = 20_000;
/** How long a usable snapshot is reused for the same token. */
export const SNAPSHOT_TTL_MS = 10 * 60_000;
const MAX_CACHED = 500;

export interface BuyHoldersOptions {
  /** False when the spend cap cannot take a buy and the LLM call after it: the check skips the buy. */
  hasRoom?: () => boolean;
  waitMs?: number;
  ttlMs?: number;
  now?: () => number;
}

const log = (event: string, fields: Record<string, unknown>) =>
  console.error(JSON.stringify({ at: new Date().toISOString(), level: "warn", event, ...fields }));

function amount(v: unknown): number | null {
  const n = typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * The snapshot itself. hbar402 answers a paid request with `{ product, data, network }` and the
 * snapshot in `data`; a bare snapshot is read as-is.
 */
function unwrap(body: unknown): Record<string, unknown> | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  return !("topHolders" in b) && typeof b.data === "object" && b.data !== null ? (b.data as Record<string, unknown>) : b;
}

/**
 * The snapshot's top holders in the mirror's units for `token`, or null when the body is
 * not a snapshot of that token. Seller JSON with no schema: every field is tested.
 */
export function snapshotHolders(body: unknown, token: MirrorToken): HolderSnapshot | null {
  const b = unwrap(body);
  if (b === null) return null;
  if (b.tokenId !== token.token_id) return null;
  const snapSupply = amount(b.totalSupply);
  const mirrorSupply = amount(token.total_supply);
  if (!snapSupply || !mirrorSupply || !Array.isArray(b.topHolders)) return null;

  const balances: HolderSnapshot["balances"] = [];
  for (const h of b.topHolders as unknown[]) {
    if (typeof h !== "object" || h === null) return null;
    const r = h as Record<string, unknown>;
    const account = r.accountId ?? r.account ?? r.account_id;
    const balance = amount(r.balance);
    if (typeof account !== "string" || !ENTITY_ID.test(account) || balance === null || balance > snapSupply) return null;
    balances.push({ account, balance: (balance / snapSupply) * mirrorSupply });
  }
  const top = [...balances].sort((x, y) => y.balance - x.balance).slice(0, TOP);
  const share = top.reduce((sum, h) => sum + h.balance, 0) / mirrorSupply;
  if (share > 1.000001) return null;
  // Fewer than ten holders that do not add up to the supply: the seller cut the list short.
  return { balances: top, truncated: top.length < TOP && share < 0.999 };
}

export function createBuyHolders(buyer: Buyer, opts: BuyHoldersOptions = {}): BuyHolders {
  const { hasRoom = () => true, waitMs = BUY_WAIT_MS, ttlMs = SNAPSHOT_TTL_MS, now = Date.now } = opts;
  // Raw snapshots, read again against each check's mirror supply. Map order is insertion order.
  const cache = new Map<string, { at: number; data: unknown; evidence: string }>();

  const buy = async (token: MirrorToken): Promise<PaidHolders | null> => {
    const hit = cache.get(token.token_id);
    if (hit && now() - hit.at < ttlMs) {
      const holders = snapshotHolders(hit.data, token);
      if (holders) return { holders, evidence: hit.evidence };
    }
    if (!hasRoom()) {
      log("paid_holders_skipped", { tokenId: token.token_id, reason: "spend cap has no room for the buy and the LLM call" });
      return null;
    }
    let purchase;
    try {
      purchase = await buyer.buy(HBAR402_TOKEN_SNAPSHOT, token.token_id);
    } catch (err) {
      log("paid_holders_failed", { tokenId: token.token_id, error: err instanceof Error ? err.message : String(err) });
      return null;
    }
    const holders = snapshotHolders(purchase.data, token);
    if (!holders) {
      const d = unwrap(purchase.data);
      const first = Array.isArray(d?.topHolders) ? d.topHolders[0] : undefined;
      // Field names only, so a changed snapshot format can be fixed from the log.
      log("paid_holders_unreadable", {
        tokenId: token.token_id,
        txId: purchase.txId,
        keys: d && typeof d === "object" ? Object.keys(d) : typeof d,
        holderKeys: first && typeof first === "object" ? Object.keys(first) : typeof first,
      });
      return null;
    }
    cache.delete(token.token_id);
    cache.set(token.token_id, { at: now(), data: purchase.data, evidence: purchase.hashscanUrl });
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
    return { holders, evidence: purchase.hashscanUrl };
  };
  return async (token) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        log("paid_holders_late", { tokenId: token.token_id, waitMs });
        resolve(null);
      }, waitMs);
    });
    // `buy` never rejects, so the buy left running after a timeout cannot raise an unhandled rejection.
    try {
      return await Promise.race([buy(token), late]);
    } finally {
      clearTimeout(timer);
    }
  };
}
