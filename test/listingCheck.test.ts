import { describe, expect, it } from "vitest";
import { diffListings } from "../src/labels/listingCheck.js";
import type { OfacAddress, OfacParse, UkParse } from "../src/labels/sanctions.js";

const A = "0x" + "a".repeat(40);
const B = "0x" + "B".repeat(40);

const ofac = (addresses: Array<Partial<OfacAddress> & Pick<OfacAddress, "symbol" | "address">>): OfacParse => ({
  publishDate: "2026-12-04",
  publishedRecordCount: 1,
  parsedRecordCount: 1,
  addresses: addresses.map((a) => ({ uid: "1", name: "X", programs: ["CYBER2"], ...a })),
});
const uk = (addresses: string[]): UkParse => ({
  dateGenerated: "2026-12-04",
  designations: 1,
  addresses: addresses.map((address) => ({ uniqueId: "U1", name: "Y", regime: "R", address })),
});

describe("diffListings", () => {
  it("needs no new version when only non-EVM listings change", () => {
    const d = diffListings({ ofac: ofac([{ symbol: "ETH", address: A }]), uk: uk([]) }, { ofac: ofac([{ symbol: "ETH", address: A }, { symbol: "XBT", address: "1abc" }]), uk: uk([]) });
    expect(d).toMatchObject({ newVersionNeeded: false, ofac: { added: [], removed: [], otherSymbolsAdded: 1 } });
  });

  it("needs a new version for an OFAC EVM listing, whatever its case", () => {
    const d = diffListings({ ofac: ofac([{ symbol: "ETH", address: A }]), uk: uk([]) }, { ofac: ofac([{ symbol: "ETH", address: A.toUpperCase().replace("0X", "0x") }, { symbol: "USDT", address: B }]), uk: uk([]) });
    expect(d).toMatchObject({ newVersionNeeded: true, ofac: { added: [`1|${B.toLowerCase()}|USDT|X|CYBER2`], removed: [] } });
  });

  it("needs a new version for a delisting or a UK change", () => {
    expect(diffListings({ ofac: ofac([{ symbol: "ETH", address: A }]), uk: uk([]) }, { ofac: ofac([]), uk: uk([]) })).toMatchObject({
      newVersionNeeded: true,
      ofac: { removed: [`1|${A}|ETH|X|CYBER2`] },
    });
    expect(diffListings({ ofac: ofac([]), uk: uk([]) }, { ofac: ofac([]), uk: uk([A]) })).toMatchObject({ newVersionNeeded: true, uk: { added: [`U1|${A}|Y|R`] } });
  });

  it("needs a new version when a listed address joins another entry or an entry's programs change", () => {
    const before = { ofac: ofac([{ symbol: "ETH", address: A }]), uk: uk([]) };
    expect(diffListings(before, { ofac: ofac([{ symbol: "ETH", address: A }, { uid: "2", symbol: "ETH", address: A }]), uk: uk([]) }).newVersionNeeded).toBe(true);
    expect(diffListings(before, { ofac: ofac([{ symbol: "ETH", address: A, programs: ["CYBER2", "DPRK3"] }]), uk: uk([]) }).newVersionNeeded).toBe(true);
  });

  it("needs a new version for a native HBAR account listing", () => {
    const d = diffListings({ ofac: ofac([]), uk: uk([]) }, { ofac: ofac([{ symbol: "HBAR", address: "0.0.123456" }]), uk: uk([]) });
    expect(d).toMatchObject({ newVersionNeeded: true, ofac: { added: ["1|0.0.123456|HBAR|X|CYBER2"], otherSymbolsAdded: 0 } });
  });
});
