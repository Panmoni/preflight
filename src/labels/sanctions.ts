// Tier 1 parsers: the OFAC SDN list and the UK Sanctions List. Both validate the
// whole XML first (see xml.ts). OFAC publishes a record count, which must equal
// the number of entries parsed, so a truncated file cannot shrink the list.
//
// OFAC files each address under a currency symbol ("Digital Currency Address -
// ETH"). EVM-format addresses (0x and 40 hex digits) apply to a Hedera account's
// EVM alias, whatever the symbol; an HBAR entry naming 0.0.N is a Hedera account. The UK list holds addresses in free text, so
// they are pulled out by regex.

import { allBlocks, assertWellFormedXml, firstText, XmlError } from "./xml.js";

export const EVM_IN_TEXT = /(?<![0-9a-fA-FxX])0[xX][0-9a-fA-F]{40}(?![0-9a-fA-F])/g;
const EVM_EXACT = /^0x[0-9a-fA-F]{40}$/;
const DIGITAL_CURRENCY = /^Digital Currency Address - (\S+)$/;

export interface OfacAddress {
  uid: string;
  name: string;
  programs: string[];
  symbol: string;
  address: string;
}

export interface OfacParse {
  /** ISO date of the publication. */
  publishDate: string;
  publishedRecordCount: number;
  parsedRecordCount: number;
  /** Every digital currency address, any symbol. */
  addresses: OfacAddress[];
}

/** "12/02/2026" (US order) to "2026-12-02". */
function usDate(s: string): string {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (!m) throw new XmlError(`unexpected date "${s}"`);
  return `${m[3]}-${m[1]}-${m[2]}`;
}

/** "02/12/2026" (UK order) to "2026-12-02". */
function ukDate(s: string): string {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (!m) throw new XmlError(`unexpected date "${s}"`);
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function parseOfacSdn(xml: string): OfacParse {
  assertWellFormedXml(xml);
  const info = firstText(xml, "publshInformation");
  const countText = info === null ? null : firstText(info, "Record_Count");
  const dateText = info === null ? null : firstText(info, "Publish_Date");
  if (countText === null || !/^\d+$/.test(countText) || dateText === null) throw new XmlError("missing publshInformation Record_Count or Publish_Date");
  const entries = allBlocks(xml, "sdnEntry");
  const publishedRecordCount = Number(countText);
  if (entries.length !== publishedRecordCount) {
    throw new XmlError(`OFAC publishes ${publishedRecordCount} records but ${entries.length} were parsed`);
  }
  const addresses: OfacAddress[] = [];
  for (const entry of entries) {
    // The entry's own uid and names come before its first *List child; the lists hold aka names and ids.
    const firstList = entry.search(/<\w+List>/);
    const head = firstList >= 0 ? entry.slice(0, firstList) : entry;
    const uid = firstText(head, "uid");
    if (uid === null) throw new XmlError("sdnEntry without a uid");
    const name = [firstText(head, "firstName"), firstText(head, "lastName")].filter(Boolean).join(" ");
    const programs = allBlocks(entry, "program").map((p) => p.trim());
    for (const id of allBlocks(entry, "id")) {
      const type = firstText(id, "idType");
      const m = type === null ? null : DIGITAL_CURRENCY.exec(type);
      const number = firstText(id, "idNumber");
      if (m && number) addresses.push({ uid, name, programs, symbol: m[1]!, address: number });
    }
  }
  return { publishDate: usDate(dateText), publishedRecordCount, parsedRecordCount: entries.length, addresses };
}

export const isEvmAddress = (a: string) => EVM_EXACT.test(a);

/** A native Hedera account listed under the HBAR symbol, e.g. 0.0.123456. */
export const isHbarAccount = (a: Pick<OfacAddress, "symbol" | "address">) => a.symbol === "HBAR" && /^0\.0\.(0|[1-9]\d*)$/.test(a.address);

/** OFAC addresses that become label rows: EVM-format under any symbol, or a native HBAR account. */
export const isLabelledOfacAddress = (a: Pick<OfacAddress, "symbol" | "address">) => isEvmAddress(a.address) || isHbarAccount(a);

export interface UkAddress {
  uniqueId: string;
  name: string;
  regime: string;
  address: string;
}

export interface UkParse {
  /** ISO date the list was generated. */
  dateGenerated: string;
  designations: number;
  /** EVM-format addresses found anywhere in a designation's text, one per designation and address. */
  addresses: UkAddress[];
}

export function parseUkSanctions(xml: string): UkParse {
  assertWellFormedXml(xml);
  const generated = firstText(xml, "DateGenerated");
  if (generated === null) throw new XmlError("missing DateGenerated");
  const designations = allBlocks(xml, "Designation");
  if (designations.length === 0) throw new XmlError("no Designation records");
  const addresses: UkAddress[] = [];
  for (const d of designations) {
    const found = new Set([...d.matchAll(EVM_IN_TEXT)].map((m) => m[0].toLowerCase()));
    if (found.size === 0) continue;
    const uniqueId = firstText(d, "UniqueID");
    if (uniqueId === null) throw new XmlError("Designation without a UniqueID");
    const primary = allBlocks(d, "Name").find((n) => firstText(n, "NameType") === "Primary Name");
    const name = (primary && firstText(primary, "Name6")) ?? firstText(d, "Name6") ?? "";
    const regime = firstText(d, "RegimeName") ?? "";
    for (const address of [...found].sort()) addresses.push({ uniqueId, name, regime, address });
  }
  return { dateGenerated: ukDate(generated), designations: designations.length, addresses };
}
