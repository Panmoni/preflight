// Compares the live OFAC and UK lists with a version's snapshot, entry by entry.
// Any change to an entry that becomes a tier 1 row (an EVM-format address, or an
// HBAR account) changes the set, so it calls for a new version: a new or removed
// address, the same address on another entry, or a changed name, program or
// regime. Listings under other symbols (XBT, TRX and so on) are counted only.

import { isLabelledOfacAddress, type OfacParse, type UkParse } from "./sanctions.js";

export interface ListingDiff {
  /** True when the set's rows would change: cut a new version. */
  newVersionNeeded: boolean;
  /** Changed entries as "uid|address|symbol|name|programs". */
  ofac: { added: string[]; removed: string[]; otherSymbolsAdded: number; otherSymbolsRemoved: number; publishDate: string };
  /** Changed entries as "uniqueId|address|name|regime". */
  uk: { added: string[]; removed: string[]; dateGenerated: string };
}

const diff = (before: Set<string>, after: Set<string>) => ({
  added: [...after].filter((a) => !before.has(a)).sort(),
  removed: [...before].filter((a) => !after.has(a)).sort(),
});

export function diffListings(frozen: { ofac: OfacParse; uk: UkParse }, live: { ofac: OfacParse; uk: UkParse }): ListingDiff {
  const rowsOf = (p: OfacParse) =>
    new Set(p.addresses.filter(isLabelledOfacAddress).map((a) => [a.uid, a.address.toLowerCase(), a.symbol, a.name, a.programs.join(";")].join("|")));
  const other = (p: OfacParse) => new Set(p.addresses.filter((a) => !isLabelledOfacAddress(a)).map((a) => `${a.symbol} ${a.address}`));
  const ukRows = (p: UkParse) => new Set(p.addresses.map((a) => [a.uniqueId, a.address, a.name, a.regime].join("|")));
  const ofac = diff(rowsOf(frozen.ofac), rowsOf(live.ofac));
  const ofacOther = diff(other(frozen.ofac), other(live.ofac));
  const uk = diff(ukRows(frozen.uk), ukRows(live.uk));
  return {
    newVersionNeeded: ofac.added.length + ofac.removed.length + uk.added.length + uk.removed.length > 0,
    ofac: { ...ofac, otherSymbolsAdded: ofacOther.added.length, otherSymbolsRemoved: ofacOther.removed.length, publishDate: live.ofac.publishDate },
    uk: { ...uk, dateGenerated: live.uk.dateGenerated },
  };
}
