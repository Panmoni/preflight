// Compares the live OFAC and UK lists with a version's snapshot. Any EVM-format
// address added or removed changes the set, so it calls for a new version.
// Listings under other symbols (XBT, TRX and so on) are reported but do not.

import { isEvmAddress, type OfacParse, type UkParse } from "./sanctions.js";

export interface ListingDiff {
  /** True when the set's rows would change: cut a new version. */
  newVersionNeeded: boolean;
  ofac: { added: string[]; removed: string[]; otherSymbolsAdded: number; otherSymbolsRemoved: number; publishDate: string };
  uk: { added: string[]; removed: string[]; dateGenerated: string };
}

const diff = (before: Set<string>, after: Set<string>) => ({
  added: [...after].filter((a) => !before.has(a)).sort(),
  removed: [...before].filter((a) => !after.has(a)).sort(),
});

export function diffListings(frozen: { ofac: OfacParse; uk: UkParse }, live: { ofac: OfacParse; uk: UkParse }): ListingDiff {
  const evm = (p: OfacParse) => new Set(p.addresses.filter((a) => isEvmAddress(a.address)).map((a) => a.address.toLowerCase()));
  const other = (p: OfacParse) => new Set(p.addresses.filter((a) => !isEvmAddress(a.address)).map((a) => `${a.symbol} ${a.address}`));
  const ukSet = (p: UkParse) => new Set(p.addresses.map((a) => a.address));
  const ofacEvm = diff(evm(frozen.ofac), evm(live.ofac));
  const ofacOther = diff(other(frozen.ofac), other(live.ofac));
  const uk = diff(ukSet(frozen.uk), ukSet(live.uk));
  return {
    newVersionNeeded: ofacEvm.added.length + ofacEvm.removed.length + uk.added.length + uk.removed.length > 0,
    ofac: { ...ofacEvm, otherSymbolsAdded: ofacOther.added.length, otherSymbolsRemoved: ofacOther.removed.length, publishDate: live.ofac.publishDate },
    uk: { ...uk, dateGenerated: live.uk.dateGenerated },
  };
}
