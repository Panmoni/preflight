// The label set file format and its runtime loader.
//
// One set.csv per version, frozen: a new listing means a new version, never an
// edit. The loader refuses a set.csv whose SHA-256 differs from its manifest,
// so the version a verdict names is exactly the bytes whose hash went to HCS.
//
// Addresses: EVM addresses are lower-case 0x and apply on every network. Hedera
// account IDs differ per network, so they carry their CAIP-2 network as a
// prefix: hedera:mainnet:0.0.1234.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HederaNetwork } from "../config.js";
import type { LabelSet } from "../checks/address.js";
import type { EvidenceTier, LabelHit } from "../checks/addressRules.js";

export const CURRENT_LABEL_SET = "v1";

export const COLUMNS = ["address", "label", "category", "tier", "source", "source_url", "source_date", "onchain_verified"] as const;

export interface LabelRow {
  address: string;
  label: string;
  category: string;
  tier: EvidenceTier;
  source: string;
  sourceUrl: string;
  /** ISO date of the source the row came from. */
  sourceDate: string;
  /** True when the mirror node confirmed the account or contract on Hedera mainnet. */
  onchainVerified: boolean;
}

export interface SetManifest {
  version: string;
  sha256: string;
  rows: number;
  /** Snapshot directory under labels/snapshots the set was built from. */
  snapshot: string;
  counts: Record<string, unknown>;
}

const ADDRESS = /^(0x[0-9a-f]{40}|hedera:(mainnet|testnet):0\.0\.(0|[1-9]\d*))$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

function csvField(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

const order = (a: LabelRow, b: LabelRow) =>
  a.tier - b.tier || cmp(a.address, b.address) || cmp(a.label, b.label) || cmp(a.source, b.source);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Serialises rows in a fixed order, so the same rows always give the same bytes and hash. */
export function toCsv(rows: LabelRow[]): string {
  for (const r of rows) validateRow(r);
  const lines = [...rows].sort(order).map((r) =>
    [r.address, r.label, r.category, String(r.tier), r.source, r.sourceUrl, r.sourceDate, String(r.onchainVerified)].map(csvField).join(","),
  );
  return [COLUMNS.join(","), ...lines].join("\n") + "\n";
}

function validateRow(r: LabelRow): void {
  if (!ADDRESS.test(r.address)) throw new Error(`label row has a bad address "${r.address}"`);
  if (![1, 2, 3, 4, 5].includes(r.tier)) throw new Error(`label row for ${r.address} has a bad tier ${r.tier}`);
  if (!r.label || !r.source) throw new Error(`label row for ${r.address} lacks a label or source`);
  if (!ISO_DATE.test(r.sourceDate)) throw new Error(`label row for ${r.address} has a bad source_date "${r.sourceDate}"`);
}

/** Parses set.csv (RFC 4180 quoting) back into rows; throws on any malformed line. */
export function parseCsv(text: string): LabelRow[] {
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let quoted = false;
  const endField = () => {
    record.push(field);
    field = "";
  };
  const endRecord = () => {
    endField();
    records.push(record);
    record = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") endField();
    else if (c === "\n") endRecord();
    else if (c !== "\r") field += c;
  }
  if (quoted) throw new Error("set.csv ends inside a quoted field");
  if (field !== "" || record.length > 0) endRecord();
  const [header, ...body] = records;
  if (header?.join(",") !== COLUMNS.join(",")) throw new Error(`set.csv header must be ${COLUMNS.join(",")}`);
  return body.map((f, n) => {
    if (f.length !== COLUMNS.length) throw new Error(`set.csv line ${n + 2} has ${f.length} fields, expected ${COLUMNS.length}`);
    const [address, label, category, tier, source, sourceUrl, sourceDate, verified] = f as [string, string, string, string, string, string, string, string];
    if (verified !== "true" && verified !== "false") throw new Error(`set.csv line ${n + 2}: onchain_verified must be true or false`);
    const row: LabelRow = { address, label, category, tier: Number(tier) as EvidenceTier, source, sourceUrl, sourceDate, onchainVerified: verified === "true" };
    validateRow(row);
    return row;
  });
}

/** The lookup keys a row answers to on a network: a bare 0x address, or the 0.0.N of a same-network account. */
export function keyOn(address: string, network: HederaNetwork): string | null {
  if (address.startsWith("0x")) return address;
  const prefix = `${network}:`;
  return address.startsWith(prefix) ? address.slice(prefix.length) : null;
}

export function labelSetFromRows(version: string, rows: LabelRow[], network: HederaNetwork): LabelSet {
  const byKey = new Map<string, LabelHit[]>();
  for (const r of rows) {
    const key = keyOn(r.address, network);
    if (key === null) continue;
    const hit: LabelHit = { label: r.label, category: r.category || null, tier: r.tier, source: r.source, sourceUrl: r.sourceUrl || null };
    byKey.set(key, [...(byKey.get(key) ?? []), hit]);
  }
  return {
    version,
    lookup: (keys) => [...new Set(keys.map((k) => k.toLowerCase()))].flatMap((k) => byKey.get(k) ?? []),
  };
}

export interface LoadedLabelSet {
  set: LabelSet;
  manifest: SetManifest;
  rows: LabelRow[];
}

/** Loads labels/sets/<version>, refusing a set.csv whose hash differs from its manifest. */
export function loadLabelSet(labelsDir: string, version: string, network: HederaNetwork): LoadedLabelSet {
  const dir = join(labelsDir, "sets", version);
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as SetManifest;
  const csv = readFileSync(join(dir, "set.csv"));
  const hash = sha256(csv);
  if (manifest.version !== version) throw new Error(`label set ${version}: manifest names version ${manifest.version}`);
  if (hash !== manifest.sha256) throw new Error(`label set ${version}: set.csv hashes to ${hash}, manifest says ${manifest.sha256}`);
  const rows = parseCsv(csv.toString("utf8"));
  if (rows.length !== manifest.rows) throw new Error(`label set ${version}: ${rows.length} rows, manifest says ${manifest.rows}`);
  return { set: labelSetFromRows(version, rows, network), manifest, rows };
}
