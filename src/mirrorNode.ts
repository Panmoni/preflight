// Hedera mirror-node reads for the token and address checks, and for payment reconciliation. Free, public REST; no key.

import type { ActivitySnapshot, MirrorAccount, RecentTransaction } from "./checks/addressRules.js";
import { HOLDER_THRESHOLD, mirrorTimestampMs, type HolderSnapshot, type MirrorToken } from "./checks/tokenRules.js";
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

/** Recent transactions read with the account; at most one page. */
const ACTIVITY_PAGE = 25;

export interface AccountReading {
  account: MirrorAccount;
  /** Null when the contracts query failed. */
  isContract: boolean | null;
  /** Null when the account body carried no transaction list. */
  activity: ActivitySnapshot | null;
  /** The same transactions, summarised for the Standard-tier model. */
  recent: RecentTransaction[];
  /** Mirror-node URLs read, for the evidence list. */
  sources: string[];
}

export interface MirrorNode {
  /** Null when the mirror node does not know the token. Throws when the mirror node fails. */
  readToken(tokenId: string): Promise<TokenReading | null>;
  /** Takes a 0.0.N ID or a 0x EVM address. Null when no account has it. Throws when the mirror node fails. */
  readAccount(address: string): Promise<AccountReading | null>;
}

interface MirrorTransaction {
  consensus_timestamp?: string;
  name?: string;
  result?: string;
  transfers?: Array<{ account?: string; amount?: number }>;
}

const TINYBARS_PER_HBAR = 100_000_000;
/** Mirror-node enum values only (CRYPTOTRANSFER, SUCCESS); anything else reaches the model as null. */
const enumOrNull = (v: unknown) => (typeof v === "string" && /^[A-Z_]{1,40}$/.test(v) ? v : null);

/** What the model sees of each transaction: when, what kind, how it ended and the account's HBAR change. */
export function summariseTransactions(transactions: MirrorTransaction[], accountId: string): RecentTransaction[] {
  return transactions.flatMap((t) => {
    const ms = mirrorTimestampMs(t.consensus_timestamp);
    if (ms === null) return [];
    const tinybars = (Array.isArray(t.transfers) ? t.transfers : []).reduce((sum, x) => sum + (x.account === accountId && Number.isFinite(x.amount) ? x.amount! : 0), 0);
    return [{ at: new Date(ms).toISOString(), type: enumOrNull(t.name), result: enumOrNull(t.result), hbarDelta: tinybars / TINYBARS_PER_HBAR }];
  });
}

/** The long-zero EVM address of a shard.realm.num ID. */
export function longZeroAddress(id: string): string | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(id);
  if (!m) return null;
  const hex = (v: string, width: number) => BigInt(v).toString(16).padStart(width, "0");
  return `0x${hex(m[1]!, 8)}${hex(m[2]!, 16)}${hex(m[3]!, 16)}`;
}

/** Whether the body is the account that was asked for, by ID, EVM alias or long-zero address. */
function isAccountAskedFor(account: MirrorAccount | null, address: string): boolean {
  // The ID goes into URLs and signed evidence, so it must be a plain shard.realm.num.
  if (typeof account?.account !== "string" || !/^\d{1,19}\.\d{1,19}\.\d{1,19}$/.test(account.account)) return false;
  if (account.evm_address != null && typeof account.evm_address !== "string") return false;
  if (!address.startsWith("0x")) return account.account === address;
  const want = address.toLowerCase();
  return account.evm_address?.toLowerCase() === want || longZeroAddress(account.account) === want;
}

/** The mirror node's own not-found body. Any other 404 (wrong base URL, a proxy) is an error, not an unknown token. */
function isMirrorNotFound(body: unknown): boolean {
  const messages = (body as { _status?: { messages?: Array<{ message?: unknown }> } } | null)?._status?.messages;
  return Array.isArray(messages) && messages.some((m) => typeof m?.message === "string" && /not found/i.test(m.message));
}

function warn(fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ at: new Date().toISOString(), level: "warn", ...fields }));
}

/**
 * The mirror-node form of a Hedera transaction ID: `0.0.123@1700000000.5` becomes
 * `0.0.123-1700000000-000000005`. Null for anything that is not an SDK-form ID.
 */
/** `0.0.1@1700000000.5` and `0.0.1-1700000000-000000005` name the same transaction. */
export function txKey(txId: string): string {
  const m = /^(\d+\.\d+\.\d+)[@-](\d+)[.-](\d+)$/.exec(txId.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]!.padStart(9, "0")}` : txId.trim();
}

export function toMirrorTxId(txId: string): string | null {
  const m = /^(\d+\.\d+\.\d+)@(\d+)\.(\d{1,9})$/.exec(txId);
  return m ? `${m[1]}-${m[2]}-${m[3]!.padStart(9, "0")}` : null;
}

/** One balance change in a transaction. HBAR is asset `0.0.0`, in tinybars. */
export interface Transfer {
  asset: string;
  account: string;
  amount: bigint;
}

export type TxOutcome =
  /** Reached consensus with SUCCESS: the transfers happened. */
  | { kind: "landed"; consensusTimestamp: string; transfers: Transfer[]; source: string }
  /** Reached consensus and failed: nothing moved but the network fee. */
  | { kind: "failed"; result: string; consensusTimestamp: string; source: string }
  /** The mirror node has no record of it (yet). */
  | { kind: "absent"; source: string };

export interface TxReader {
  /** The transaction's consensus outcome. Throws when the mirror node fails or answers for another transaction. */
  readTransaction(txId: string): Promise<TxOutcome>;
  /** Consensus time, in whole seconds, of the newest transaction the mirror node holds. */
  latestConsensusSeconds(): Promise<number>;
}

interface MirrorTx {
  transaction_id?: string;
  consensus_timestamp?: string;
  result?: string;
  nonce?: number;
  scheduled?: boolean;
  transfers?: Array<{ account?: string; amount?: unknown }>;
  token_transfers?: Array<{ token_id?: string; account?: string; amount?: unknown }>;
}

function toAmount(v: unknown): bigint {
  if (!Number.isSafeInteger(v)) throw new Error(`mirror node gave a transfer amount that is not a safe integer: ${String(v)}`);
  return BigInt(v as number);
}

function transfersOf(tx: MirrorTx): Transfer[] {
  return [
    ...(tx.transfers ?? []).map((t) => ({ asset: "0.0.0", account: String(t.account), amount: toAmount(t.amount) })),
    ...(tx.token_transfers ?? []).map((t) => ({ asset: String(t.token_id), account: String(t.account), amount: toAmount(t.amount) })),
  ];
}

/** Reads transaction outcomes, for reconciling payments whose settlement went unconfirmed. */
export function createTxReader(baseUrl: string, fetchImpl: typeof fetch = fetch, timeoutMs = 4000): TxReader {
  const base = baseUrl.replace(/\/+$/, "");
  // No redirects: the outcome must come from the configured mirror node itself.
  const get = (url: string) =>
    fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs), redirect: "error" });

  return {
    async readTransaction(txId) {
      const mirrorId = toMirrorTxId(txId);
      if (mirrorId === null) throw new Error(`not a Hedera transaction ID: ${txId}`);
      const source = `${base}/api/v1/transactions/${mirrorId}`;
      const res = await get(source);
      if (res.status === 404) {
        if (isMirrorNotFound(await res.json().catch(() => null))) return { kind: "absent", source };
        throw new Error(`mirror node returned a 404 without its not-found body for transaction ${txId}; check MIRROR_NODE_URL`);
      }
      if (!res.ok) throw new Error(`mirror node returned ${res.status} for transaction ${txId}`);
      const body = (await res.json()) as { transactions?: MirrorTx[] };
      if (!Array.isArray(body.transactions)) throw new Error(`mirror node response for ${txId} has no transactions list`);
      // The user-submitted transaction itself, not a child or scheduled one. A resubmission
      // of the same ID shows up as a second entry that failed as a duplicate.
      const parents = body.transactions.filter((t) => t.nonce === 0 && t.scheduled === false);
      if (parents.length === 0) throw new Error(`mirror node listed transaction ${mirrorId} with no user-submitted entry`);
      for (const t of parents) {
        if (t.transaction_id !== mirrorId) throw new Error(`mirror node answered for ${String(t.transaction_id)} when asked for ${mirrorId}`);
        if (typeof t.consensus_timestamp !== "string" || typeof t.result !== "string") {
          throw new Error(`mirror node gave transaction ${mirrorId} without a consensus timestamp or result`);
        }
      }
      const ok = parents.find((t) => t.result === "SUCCESS");
      if (ok) return { kind: "landed", consensusTimestamp: ok.consensus_timestamp!, transfers: transfersOf(ok), source };
      return { kind: "failed", result: parents[0]!.result!, consensusTimestamp: parents[0]!.consensus_timestamp!, source };
    },

    async latestConsensusSeconds() {
      const res = await get(`${base}/api/v1/transactions?limit=1&order=desc`);
      if (!res.ok) throw new Error(`mirror node returned ${res.status} for its latest transaction`);
      const body = (await res.json()) as { transactions?: MirrorTx[] };
      const seconds = Number(/^(\d+)\./.exec(body.transactions?.[0]?.consensus_timestamp ?? "")?.[1]);
      if (!Number.isSafeInteger(seconds)) throw new Error("mirror node gave no latest consensus timestamp");
      return seconds;
    },
  };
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

    async readAccount(address) {
      const accountUrl = `${base}/api/v1/accounts/${address}?transactions=true&order=desc&limit=${ACTIVITY_PAGE}`;
      const res = await get(accountUrl);
      if (res.status === 404) {
        if (isMirrorNotFound(await res.json().catch(() => null))) return null;
        throw new Error(`mirror node returned a 404 without its not-found body for account ${address}; check MIRROR_NODE_URL`);
      }
      if (!res.ok) throw new Error(`mirror node returned ${res.status} for account ${address}`);
      const body = (await res.json()) as MirrorAccount & {
        transactions?: MirrorTransaction[];
        links?: { next?: string | null };
      };
      // Fail closed on a body that is not this account: a foreign or empty body would otherwise score as clean.
      if (!isAccountAskedFor(body, address)) throw new Error(`mirror node answered for ${String(body?.account)} when asked for ${address}`);
      // A cut-down body would score as clean: no deleted flag reads as not deleted, no key as a key check passed.
      if (typeof body.deleted !== "boolean" || !("key" in body)) {
        throw new Error(`mirror node body for account ${address} lacks deleted or key; refusing to score it`);
      }
      const { transactions: rawTransactions, links, ...account } = body;
      const transactions = Array.isArray(rawTransactions)
        ? rawTransactions.filter((t): t is MirrorTransaction => t !== null && typeof t === "object")
        : null;
      if (transactions && rawTransactions && transactions.length !== rawTransactions.length) {
        warn({ event: "mirror_activity_malformed", address, dropped: rawTransactions.length - transactions.length });
      }

      let activity: ActivitySnapshot | null = null;
      if (transactions) {
        activity = {
          timestamps: transactions.map((t) => t.consensus_timestamp).filter((t): t is string => typeof t === "string"),
          truncated: Boolean(links?.next),
        };
      } else {
        warn({ event: "mirror_activity_missing", address });
      }

      const contractUrl = `${base}/api/v1/contracts/${account.account}`;
      let isContract: boolean | null = null;
      try {
        const cr = await get(contractUrl);
        if (cr.ok) {
          const contract = (await cr.json()) as { contract_id?: unknown };
          if (contract?.contract_id === account.account) isContract = true;
          else warn({ event: "mirror_contract_mismatch", address, contractId: String(contract?.contract_id) });
        } else if (cr.status === 404 && isMirrorNotFound(await cr.json().catch(() => null))) {
          isContract = false;
        } else {
          warn({ event: "mirror_contract_failed", address, status: cr.status });
        }
      } catch (err) {
        // The contract read is secondary: the rules run without it at lower confidence.
        warn({ event: "mirror_contract_failed", address, error: String(err) });
      }
      const recent = transactions ? summariseTransactions(transactions, account.account) : [];
      return { account, isContract, activity, recent, sources: isContract === null ? [accountUrl] : [accountUrl, contractUrl] };
    },
  };
}
