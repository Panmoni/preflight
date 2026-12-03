// Turns source snapshots into label rows. Pure apart from the mirror-node reads,
// which go through a getter: build-set records them on --fetch and replays them
// offline, so the same snapshot always gives the same rows.
//
// Tier 1: OFAC SDN and UK Sanctions List EVM-format addresses. onchain_verified
//   says whether a Hedera mainnet account has that EVM address.
// Tier 2: freezes and KYC revocations by named issuers, read from the issuer's
//   own accounts' transactions and confirmed against the account's current
//   token status. A random token's freeze key is a token risk, not a label.
// Tier 3: exploits and scams from public reports in curated.json, kept only when
//   the report's named transaction succeeded on the mirror node and names the account.
// Tier 4: must-pass accounts and contracts from curated.json, each confirmed on
//   the mirror node. Sources are listed in labels/README.md.
// Tier 5: accounts paid $100 or more, 1 or 2 hops out from a tier 1-3 Hedera
//   account, in HBAR or USDC. Tracing stops at must-pass accounts, contracts (DEXs,
//   bridges), system accounts and exchanges (hubs too busy to scan, or deposit
//   accounts paid with numeric memos).

import { isEvmAddress, isHbarAccount, parseOfacSdn, parseUkSanctions } from "./sanctions.js";
import type { LabelRow } from "./set.js";

export interface Curated {
  /** Issuers whose freezes count as tier 2 evidence. */
  issuers: Array<{ token: string; symbol: string; issuer: string; accounts: string[]; sourceUrl: string }>;
  /** Tier 4: owner-attested or protocol infrastructure accounts. */
  mustPass: Array<{ account: string; kind: "account" | "contract"; category: string; name: string; sourceUrl: string; sourceDate: string }>;
  /** Tier 3: accounts a public report ties to an exploit or scam, with the transaction it names. Absent before v2. */
  exploits?: Array<{ account: string; category: string; name: string; txId: string; sourceUrl: string; sourceDate: string }>;
}

export interface MirrorResponse {
  status: number;
  body: unknown;
}

/** GET a mirror-node path such as /api/v1/accounts/0.0.98. */
export type MirrorGet = (path: string) => Promise<MirrorResponse>;

export interface BuildInputs {
  ofacXml: string;
  ukXml: string;
  curated: Curated;
  mirror: MirrorGet;
}

export interface BuildOutput {
  rows: LabelRow[];
  counts: Record<string, unknown>;
}

const OFAC_ENTRY_URL = "https://sanctionssearch.ofac.treas.gov/Details.aspx?id=";
const UK_LIST_URL = "https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.xml";
const MAX_PAGES = 1000;
const HEDERA_ID = /^0\.0\.(0|[1-9]\d*)$/;

const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** True when the mirror node knows a live (not deleted) entity at this path. */
async function exists(mirror: MirrorGet, path: string): Promise<boolean> {
  const r = await mirror(path);
  if (r.status === 404) return false;
  if (r.status !== 200) throw new Error(`mirror node answered ${r.status} for ${path}`);
  return obj(r.body).deleted !== true;
}

/** Every transaction on a paged /transactions query, following links.next to the end. */
async function allTransactions(mirror: MirrorGet, first: string): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  let path: string | null = first;
  for (let pages = 0; path !== null; pages++) {
    if (pages >= MAX_PAGES) throw new Error(`more than ${MAX_PAGES} pages for ${first}`);
    const r = await mirror(path);
    if (r.status !== 200) throw new Error(`mirror node answered ${r.status} for ${path}`);
    const body = obj(r.body);
    if (!Array.isArray(body.transactions)) throw new Error(`no transactions array for ${path}`);
    out.push(...(body.transactions as unknown[]).map(obj));
    const next = obj(body.links).next;
    path = typeof next === "string" && next.startsWith("/api/v1/") ? next : null;
  }
  return out;
}

/** "1733212345.123456789" to "2024-12-03". */
const consensusDate = (ts: string) => new Date(Number(ts.split(".")[0]) * 1000).toISOString().slice(0, 10);

const TX_ID = /^0\.0\.(0|[1-9]\d*)-\d+-\d+$/;
const hashscanTx = (ts: string) => `https://hashscan.io/mainnet/transaction/${ts}`;

/** True when the account pays for, is the entity of, or moves value in the transaction. */
function involves(tx: Record<string, unknown>, account: string): boolean {
  if (typeof tx.transaction_id === "string" && tx.transaction_id.startsWith(`${account}-`)) return true;
  if (tx.entity_id === account) return true;
  const lists = [tx.transfers, tx.token_transfers, tx.nft_transfers].filter(Array.isArray) as unknown[][];
  return lists.some((l) => l.map(obj).some((t) => t.account === account || t.sender_account_id === account || t.receiver_account_id === account));
}

/** The successful transaction with this ID that involves the account, or null when the mirror node shows none. */
async function confirmedTx(mirror: MirrorGet, txId: string, account: string): Promise<Record<string, unknown> | null> {
  const path = `/api/v1/transactions/${txId}`;
  const r = await mirror(path);
  if (r.status === 404) return null;
  if (r.status !== 200) throw new Error(`mirror node answered ${r.status} for ${path}`);
  const txs = obj(r.body).transactions;
  if (!Array.isArray(txs)) throw new Error(`no transactions array for ${path}`);
  return txs.map(obj).find((tx) => tx.result === "SUCCESS" && typeof tx.consensus_timestamp === "string" && involves(tx, account)) ?? null;
}

// Tier 5 hop tracing.
const USDC_MAINNET = "0.0.456858"; // 6 decimals, priced at $1
const DUST_CENTS = 10_000n; // transfers under $100 are skipped: dusting taints innocent accounts
const SEED_MAX_TRANSFERS = 10_000; // a tier 1-3 account is traced through its first 10,000 transactions
const HUB_TRANSFERS = 5_000; // a recipient with at least 5,000 transactions to scan is a hub (an exchange)
// A recipient paid by at least 20 senders with at least 20 distinct numeric memos is an
// exchange deposit account: each customer pays with their own deposit tag.
const DEPOSIT_MEMOS = 20;
const SYSTEM_MAX = 1000; // 0.0.1-0.0.1000 are nodes and fee accounts

/** A tier 1-3 account, or an account found 1 hop out, that tracing starts from. */
interface Seed {
  account: string;
  /** Consensus timestamp from which the account's payments count. "0" means its whole history. */
  since: string;
  /** Text for the source column, e.g. "0.0.5 (tier 3 illicit, exploit)". */
  origin: string;
  /** The seed's label and category, e.g. "illicit:exploit"; a tier 5 row's category is "from:" plus this. */
  taint: string;
  /** Path so far, e.g. "0.0.5 -[$200.00 HBAR, 0.0.5-1-2]-> 0.0.9". Empty for a tier 1-3 seed. */
  path: string;
}

interface Payment {
  to: string;
  txId: string;
  at: string;
  /** Amount in cents, or null for a token Preflight cannot price. */
  cents: bigint | null;
  /** Cents before the pro-rata share: what the recipient got, capped at what `from` sent. */
  undiluted: bigint | null;
  asset: string;
}

const isSystem = (account: string) => Number(account.slice(4)) <= SYSTEM_MAX;
const amount = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? BigInt(Math.trunc(v)) : 0n);
const moves = (v: unknown) => (Array.isArray(v) ? v.map(obj) : []);

/**
 * The account's successful transactions of every type since a timestamp, oldest first,
 * up to maxTransfers. `full` is false when more remain. Pages under a timestamp bound can
 * be sparse, so the cap counts transactions, with MAX_PAGES only as a safety stop.
 */
async function transactionsSince(mirror: MirrorGet, account: string, since: string, maxTransfers: number): Promise<{ txs: Array<Record<string, unknown>>; full: boolean }> {
  const txs: Array<Record<string, unknown>> = [];
  let path: string | null = `/api/v1/transactions?account.id=${account}&result=success&limit=100&order=asc` + (since === "0" ? "" : `&timestamp=gte:${since}`);
  for (let pages = 0; path !== null; pages++) {
    if (pages >= MAX_PAGES || txs.length >= maxTransfers) return { txs, full: false };
    const r = await mirror(path);
    if (r.status !== 200) throw new Error(`mirror node answered ${r.status} for ${path}`);
    const body = obj(r.body);
    if (!Array.isArray(body.transactions)) throw new Error(`no transactions array for ${path}`);
    txs.push(...(body.transactions as unknown[]).map(obj));
    const next = obj(body.links).next;
    path = typeof next === "string" && next.startsWith("/api/v1/") ? next : null;
  }
  return { txs, full: true };
}

/**
 * True when the account looks like an exchange deposit account: paid with at least
 * DEPOSIT_MEMOS distinct all-digit memos (4 or more digits) by at least as many distinct
 * senders. Senders in `tainted` (the seeds and the account that paid it) don't count, so
 * the traced cluster can't make a laundering wallet look like an exchange by itself.
 */
function isDepositAccount(account: string, txs: Array<Record<string, unknown>>, tainted: Set<string>): boolean {
  const memos = new Set<string>();
  const senders = new Set<string>();
  for (const tx of txs) {
    if (typeof tx.memo_base64 !== "string" || tx.memo_base64 === "") continue;
    const list = [...moves(tx.transfers), ...moves(tx.token_transfers)];
    if (!list.some((t) => t.account === account && amount(t.amount) > 0n)) continue;
    const memo = Buffer.from(tx.memo_base64, "base64").toString("utf8").trim();
    if (!/^\d{4,}$/.test(memo)) continue;
    const from = list.map((t) => t.account).filter((a): a is string => typeof a === "string" && a !== account && HEDERA_ID.test(a) && !isSystem(a) && !tainted.has(a));
    const paying = from.filter((a) => list.some((t) => t.account === a && amount(t.amount) < 0n));
    if (paying.length === 0) continue;
    memos.add(memo);
    for (const a of paying) senders.add(a);
  }
  return memos.size >= DEPOSIT_MEMOS && senders.size >= DEPOSIT_MEMOS;
}

/**
 * Every payment out of `from` in these transactions, HBAR and USDC priced in cents. Each
 * recipient is credited its share of what `from` sent, pro rata over every sender in the
 * transfer list (the haircut method), so another sender's money never reads as paid by
 * `from`. The undiluted amount lets the caller count payments the sharing pushed under $100.
 */
async function paymentsOut(mirror: MirrorGet, from: string, txs: Array<Record<string, unknown>>, rates: Map<string, [bigint, bigint]>): Promise<Payment[]> {
  const out: Payment[] = [];
  const rate = async (ts: string): Promise<[bigint, bigint]> => {
    // One rate per hour: Hedera's exchange rate file changes hourly.
    const hour = String(Math.floor(Number(ts.split(".")[0]) / 3600) * 3600);
    if (!rates.has(hour)) {
      const path = `/api/v1/network/exchangerate?timestamp=${hour}`;
      const r = await mirror(path);
      if (r.status !== 200) throw new Error(`mirror node answered ${r.status} for ${path}`);
      const cur = obj(obj(r.body).current_rate);
      if (typeof cur.cent_equivalent !== "number" || typeof cur.hbar_equivalent !== "number" || cur.hbar_equivalent <= 0) throw new Error(`no exchange rate for ${path}`);
      rates.set(hour, [BigInt(cur.cent_equivalent), BigInt(cur.hbar_equivalent)]);
    }
    return rates.get(hour)!;
  };
  /** Recipients outside the system range, each with its pro-rata share of `from`'s outflow. */
  const shares = (list: Array<Record<string, unknown>>) => {
    const sent = (acc: unknown) => list.filter((t) => t.account === acc).reduce((a, t) => a + amount(t.amount), 0n);
    const fromOut = -sent(from);
    if (fromOut <= 0n) return [];
    const accounts = [...new Set(list.map((t) => t.account))].filter((a): a is string => typeof a === "string");
    const totalOut = accounts.reduce((a, acc) => (sent(acc) < 0n ? a - sent(acc) : a), 0n);
    return accounts
      .filter((acc) => acc !== from && HEDERA_ID.test(acc) && !isSystem(acc) && sent(acc) > 0n)
      .map((acc) => ({ to: acc, units: (sent(acc) * fromOut) / totalOut, capped: sent(acc) < fromOut ? sent(acc) : fromOut }));
  };
  for (const tx of txs) {
    const txId = tx.transaction_id;
    const at = tx.consensus_timestamp;
    if (typeof txId !== "string" || typeof at !== "string") continue;
    for (const { to, units, capped } of shares(moves(tx.transfers))) {
      const [cents, hbars] = await rate(at);
      const toCents = (u: bigint) => (u * cents) / (hbars * 100_000_000n);
      out.push({ to, txId, at, cents: toCents(units), undiluted: toCents(capped), asset: "HBAR" });
    }
    const tokens = moves(tx.token_transfers);
    for (const token of new Set(tokens.map((t) => t.token_id))) {
      if (typeof token !== "string") continue;
      const usdc = token === USDC_MAINNET;
      for (const { to, units, capped } of shares(tokens.filter((t) => t.token_id === token))) {
        out.push({ to, txId, at, cents: usdc ? units / 10_000n : null, undiluted: usdc ? capped / 10_000n : null, asset: usdc ? "USDC" : token });
      }
    }
  }
  return out;
}

const dollars = (cents: bigint) => `$${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;

export async function buildRows({ ofacXml, ukXml, curated, mirror }: BuildInputs): Promise<BuildOutput> {
  const rows: LabelRow[] = [];
  const seeds: Seed[] = [];
  const onHedera = new Map<string, boolean>();
  const evmOnHedera = async (address: string) => {
    if (!onHedera.has(address)) onHedera.set(address, await exists(mirror, `/api/v1/accounts/${address}?transactions=false`));
    return onHedera.get(address)!;
  };

  // Tier 1, OFAC: one row per entry and address, naming every symbol it is listed under.
  const ofac = parseOfacSdn(ofacXml);
  const bySymbol: Record<string, number> = {};
  for (const a of ofac.addresses) bySymbol[a.symbol] = (bySymbol[a.symbol] ?? 0) + 1;
  const ofacEvm = new Map<string, { uid: string; name: string; programs: string[]; address: string; symbols: Set<string> }>();
  for (const a of ofac.addresses.filter((x) => isEvmAddress(x.address))) {
    const address = a.address.toLowerCase();
    const key = `${a.uid} ${address}`;
    const seen = ofacEvm.get(key) ?? { uid: a.uid, name: a.name, programs: a.programs, address, symbols: new Set<string>() };
    seen.symbols.add(a.symbol);
    ofacEvm.set(key, seen);
  }
  for (const e of ofacEvm.values()) {
    rows.push({
      address: e.address,
      label: "sanctioned",
      category: `ofac:${e.programs.join(";")}`,
      tier: 1,
      source: `OFAC SDN entry ${e.uid}, ${e.name} (${[...e.symbols].sort().join(", ")})`,
      sourceUrl: `${OFAC_ENTRY_URL}${e.uid}`,
      sourceDate: ofac.publishDate,
      onchainVerified: await evmOnHedera(e.address),
    });
  }

  // Tier 1, OFAC native Hedera accounts listed under HBAR (none so far).
  const hbar = ofac.addresses.filter(isHbarAccount);
  for (const a of hbar) {
    rows.push({
      address: `hedera:mainnet:${a.address}`,
      label: "sanctioned",
      category: `ofac:${a.programs.join(";")}`,
      tier: 1,
      source: `OFAC SDN entry ${a.uid}, ${a.name} (HBAR)`,
      sourceUrl: `${OFAC_ENTRY_URL}${a.uid}`,
      sourceDate: ofac.publishDate,
      onchainVerified: await exists(mirror, `/api/v1/accounts/${a.address}?transactions=false`),
    });
  }

  // Tier 1, UK.
  const uk = parseUkSanctions(ukXml);
  for (const a of uk.addresses) {
    rows.push({
      address: a.address,
      label: "sanctioned",
      category: `uk:${a.regime}`,
      tier: 1,
      source: `UK Sanctions List ${a.uniqueId}, ${a.name}`,
      sourceUrl: UK_LIST_URL,
      sourceDate: uk.dateGenerated,
      onchainVerified: await evmOnHedera(a.address),
    });
  }

  // Tier 2: named-issuer freezes and KYC revocations still in force.
  const issuerCounts: Array<Record<string, unknown>> = [];
  for (const issuer of curated.issuers) {
    const actions = new Map<string, { type: string; txId: string; at: string }>();
    let freezeTxs = 0;
    let kycRevokeTxs = 0;
    for (const account of issuer.accounts) {
      for (const type of ["TOKENFREEZE", "TOKENREVOKEKYC"]) {
        const txs = await allTransactions(mirror, `/api/v1/transactions?account.id=${account}&transactiontype=${type}&result=success&limit=100&order=desc`);
        for (const tx of txs) {
          const target = tx.entity_id;
          if (typeof target !== "string" || !HEDERA_ID.test(target) || typeof tx.transaction_id !== "string" || typeof tx.consensus_timestamp !== "string") continue;
          if (type === "TOKENFREEZE") freezeTxs++;
          else kycRevokeTxs++;
          // Newest first, so the first action seen per account and type is the latest.
          const key = `${type} ${target}`;
          if (!actions.has(key)) actions.set(key, { type, txId: tx.transaction_id, at: tx.consensus_timestamp });
        }
      }
    }
    let frozenNow = 0;
    let revokedNow = 0;
    for (const [key, action] of actions) {
      const target = key.split(" ")[1]!;
      const r = await mirror(`/api/v1/accounts/${target}/tokens?token.id=${issuer.token}`);
      if (r.status !== 200) throw new Error(`mirror node answered ${r.status} for ${target}'s ${issuer.symbol} relationship`);
      const rel = (obj(r.body).tokens as unknown[] | undefined)?.map(obj).find((t) => t.token_id === issuer.token);
      const inForce = action.type === "TOKENFREEZE" ? rel?.freeze_status === "FROZEN" : rel?.kyc_status === "REVOKED";
      if (!inForce) continue;
      if (action.type === "TOKENFREEZE") frozenNow++;
      else revokedNow++;
      rows.push({
        address: `hedera:mainnet:${target}`,
        label: "issuer-frozen",
        category: `${action.type === "TOKENFREEZE" ? "frozen" : "kyc-revoked"}:${issuer.symbol}`,
        tier: 2,
        source: `${issuer.issuer} ${action.type === "TOKENFREEZE" ? "froze" : "revoked KYC on"} ${issuer.symbol} (${issuer.token}) for this account in transaction ${action.txId}`,
        sourceUrl: hashscanTx(action.at),
        sourceDate: consensusDate(action.at),
        onchainVerified: true,
      });
      seeds.push({ account: target, since: action.at, origin: `${target} (tier 2 issuer-frozen, ${issuer.symbol})`, taint: `issuer-frozen:${issuer.symbol}`, path: "" });
    }
    issuerCounts.push({ token: issuer.token, symbol: issuer.symbol, issuer: issuer.issuer, freezeTxs, kycRevokeTxs, frozenNow, kycRevokedNow: revokedNow });
  }

  // Tier 3: exploits and scams from public reports, kept only once the named transaction is confirmed.
  const exploits = curated.exploits ?? [];
  const unconfirmed: string[] = [];
  const mustPassIds = new Set(curated.mustPass.map((m) => m.account));
  for (const [i, e] of exploits.entries()) {
    if (!HEDERA_ID.test(e.account)) throw new Error(`exploit entry ${e.name} has a bad account ID "${e.account}"`);
    if (!TX_ID.test(e.txId)) throw new Error(`exploit entry ${e.name} has a bad transaction ID "${e.txId}"`);
    // One account can't both block and pass. One entry per account: add a second incident to its name.
    if (mustPassIds.has(e.account)) throw new Error(`exploit entry ${e.name}: ${e.account} is also a must-pass account`);
    if (exploits.findIndex((x) => x.account === e.account) !== i) throw new Error(`exploit entry ${e.name}: ${e.account} is listed twice`);
    const tx = await confirmedTx(mirror, e.txId, e.account);
    if (!tx) {
      unconfirmed.push(`${e.account} ${e.txId}`);
      continue;
    }
    rows.push({
      address: `hedera:mainnet:${e.account}`,
      label: "illicit",
      category: e.category,
      tier: 3,
      source: `${e.name}; transaction ${e.txId} confirmed on the mirror node`,
      sourceUrl: e.sourceUrl,
      sourceDate: e.sourceDate,
      onchainVerified: true,
    });
    seeds.push({ account: e.account, since: tx.consensus_timestamp as string, origin: `${e.account} (tier 3 illicit, ${e.category})`, taint: `illicit:${e.category}`, path: "" });
  }

  // Tier 4: must-pass accounts and contracts.
  let mustPassVerified = 0;
  for (const m of curated.mustPass) {
    if (!HEDERA_ID.test(m.account)) throw new Error(`must-pass entry ${m.name} has a bad account ID "${m.account}"`);
    const verified = await exists(mirror, m.kind === "contract" ? `/api/v1/contracts/${m.account}` : `/api/v1/accounts/${m.account}?transactions=false`);
    if (verified) mustPassVerified++;
    rows.push({
      address: `hedera:mainnet:${m.account}`,
      label: "must-pass",
      category: m.category,
      tier: 4,
      source: m.name,
      sourceUrl: m.sourceUrl,
      sourceDate: m.sourceDate,
      onchainVerified: verified,
    });
  }

  // Tier 5: exposure 1-2 hops out from every tier 1-3 account on Hedera mainnet.
  for (const r of rows.filter((x) => x.tier === 1 && x.onchainVerified)) {
    // The EVM lookup is the same path tier 1 already read, so it adds nothing to the snapshot.
    const account = r.address.startsWith("0x")
      ? obj((await mirror(`/api/v1/accounts/${r.address}?transactions=false`)).body).account
      : r.address.slice("hedera:mainnet:".length);
    if (typeof account === "string" && HEDERA_ID.test(account)) seeds.push({ account, since: "0", origin: `${account} (tier 1 sanctioned)`, taint: "sanctioned", path: "" });
  }
  // One seed per account, from its earliest evidence: a sanctioned account's whole history
  // outranks a later freeze or exploit.
  const decided = new Set<string>();
  let frontier = [...seeds].sort((a, b) => Number(a.since) - Number(b.since)).filter((s) => !decided.has(s.account) && decided.add(s.account));
  const seedIds = new Set(frontier.map((s) => s.account));
  const rates = new Map<string, [bigint, bigint]>();
  const hops = {
    seeds: frontier.length,
    oneHop: 0,
    twoHop: 0,
    dustSkipped: 0,
    /** Payments of $100 or more that fell under $100 once shared pro rata with another sender. */
    dilutedBelowDust: 0,
    unpricedSkipped: 0,
    stoppedMustPass: 0,
    stoppedContract: 0,
    stoppedExchange: [] as string[],
    seedsTruncated: [] as string[],
  };
  const scanned = new Map<string, Array<Record<string, unknown>>>();
  for (const hop of [1, 2] as const) {
    const next: Seed[] = [];
    for (const from of frontier) {
      let txs = scanned.get(from.account);
      if (!txs) {
        const scan = await transactionsSince(mirror, from.account, from.since, SEED_MAX_TRANSFERS);
        if (!scan.full) hops.seedsTruncated.push(from.account);
        txs = scan.txs;
      }
      for (const p of await paymentsOut(mirror, from.account, txs, rates)) {
        if (decided.has(p.to)) continue;
        if (p.cents === null) {
          hops.unpricedSkipped++;
          continue;
        }
        if (p.cents < DUST_CENTS) {
          if (p.undiluted !== null && p.undiluted >= DUST_CENTS) hops.dilutedBelowDust++;
          else hops.dustSkipped++;
          continue;
        }
        decided.add(p.to);
        if (mustPassIds.has(p.to)) {
          hops.stoppedMustPass++;
          continue;
        }
        if (await exists(mirror, `/api/v1/contracts/${p.to}`)) {
          hops.stoppedContract++;
          continue;
        }
        // An exchange is neither labelled nor traced: a hub with too many transactions to
        // scan, or a deposit account its customers pay with numeric memos.
        const scan = await transactionsSince(mirror, p.to, p.at, HUB_TRANSFERS);
        if (!scan.full || isDepositAccount(p.to, scan.txs, new Set([...seedIds, from.account]))) {
          hops.stoppedExchange.push(p.to);
          continue;
        }
        const path = `${from.path || from.account} -[${dollars(p.cents)} ${p.asset}, ${p.txId}]-> ${p.to}`;
        rows.push({
          address: `hedera:mainnet:${p.to}`,
          label: `exposure-${hop}hop`,
          category: `from:${from.taint}`,
          tier: 5,
          source: `${hop} hop${hop === 1 ? "" : "s"} from ${from.origin}. Path: ${path}`,
          sourceUrl: hashscanTx(p.at),
          sourceDate: consensusDate(p.at),
          onchainVerified: true,
        });
        if (hop === 1) {
          hops.oneHop++;
          scanned.set(p.to, scan.txs);
          next.push({ account: p.to, since: p.at, origin: from.origin, taint: from.taint, path });
        } else hops.twoHop++;
      }
    }
    frontier = next;
  }

  const tiers: Record<string, number> = { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 };
  for (const r of rows) tiers[String(r.tier)]! += 1;
  const distinctEvm = new Set([...ofacEvm.values()].map((e) => e.address));
  const ukEvm = new Set(uk.addresses.map((a) => a.address));
  return {
    rows,
    counts: {
      tiers,
      ofac: {
        publishDate: ofac.publishDate,
        publishedRecordCount: ofac.publishedRecordCount,
        parsedRecordCount: ofac.parsedRecordCount,
        digitalCurrencyAddresses: ofac.addresses.length,
        bySymbol: Object.fromEntries(Object.entries(bySymbol).sort(([a], [b]) => (a < b ? -1 : 1))),
        hbarAddresses: bySymbol.HBAR ?? 0,
        evmAddresses: distinctEvm.size,
        evmOnHedera: [...distinctEvm].filter((a) => onHedera.get(a)).length,
      },
      uk: {
        dateGenerated: uk.dateGenerated,
        designations: uk.designations,
        evmAddresses: ukEvm.size,
        evmOnHedera: [...ukEvm].filter((a) => onHedera.get(a)).length,
      },
      issuers: issuerCounts,
      mustPass: { listed: curated.mustPass.length, verified: mustPassVerified },
      exploits: { listed: exploits.length, confirmed: exploits.length - unconfirmed.length, unconfirmed },
      hops,
    },
  };
}
