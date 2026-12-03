// Turns source snapshots into label rows. Pure apart from the mirror-node reads,
// which go through a getter: build-set records them on --fetch and replays them
// offline, so the same snapshot always gives the same rows.
//
// Tier 1: OFAC SDN and UK Sanctions List EVM-format addresses. onchain_verified
//   says whether a Hedera mainnet account has that EVM address.
// Tier 2: freezes and KYC revocations by named issuers, read from the issuer's
//   own accounts' transactions and confirmed against the account's current
//   token status. A random token's freeze key is a token risk, not a label.
// Tier 4: must-pass accounts and contracts from curated.json, each confirmed on
//   the mirror node. Sources are listed in labels/README.md.

import { isEvmAddress, isHbarAccount, parseOfacSdn, parseUkSanctions } from "./sanctions.js";
import type { LabelRow } from "./set.js";

export interface Curated {
  /** Issuers whose freezes count as tier 2 evidence. */
  issuers: Array<{ token: string; symbol: string; issuer: string; accounts: string[]; sourceUrl: string }>;
  /** Tier 4: owner-attested or protocol infrastructure accounts. */
  mustPass: Array<{ account: string; kind: "account" | "contract"; category: string; name: string; sourceUrl: string; sourceDate: string }>;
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

export async function buildRows({ ofacXml, ukXml, curated, mirror }: BuildInputs): Promise<BuildOutput> {
  const rows: LabelRow[] = [];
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
        sourceUrl: `https://hashscan.io/mainnet/transaction/${action.at}`,
        sourceDate: consensusDate(action.at),
        onchainVerified: true,
      });
    }
    issuerCounts.push({ token: issuer.token, symbol: issuer.symbol, issuer: issuer.issuer, freezeTxs, kycRevokeTxs, frozenNow, kycRevokedNow: revokedNow });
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
    },
  };
}
