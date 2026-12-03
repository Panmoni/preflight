import { describe, expect, it } from "vitest";
import { parseOfacSdn, parseUkSanctions } from "../src/labels/sanctions.js";
import { assertWellFormedXml, XmlError } from "../src/labels/xml.js";

const ETH = "0x098B716B8Aaf21512996dC57EB0615e2383E2f96";

const sdn = (records: number, entries: string) => `<?xml version="1.0" standalone="yes"?>
<sdnList xmlns="https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/XML">
  <publshInformation><Publish_Date>12/02/2026</Publish_Date><Record_Count>${records}</Record_Count></publshInformation>
  ${entries}
</sdnList>`;

const entry = (uid: string, name: string, ids: string) => `<sdnEntry>
  <uid>${uid}</uid><lastName>${name}</lastName><sdnType>Entity</sdnType>
  <programList><program>CYBER2</program><program>DPRK3</program></programList>
  <akaList><aka><uid>9${uid}</uid><lastName>AKA NAME</lastName></aka></akaList>
  <idList>${ids}</idList>
</sdnEntry>`;

const id = (type: string, number: string) => `<id><uid>1</uid><idType>${type}</idType><idNumber>${number}</idNumber></id>`;

describe("assertWellFormedXml", () => {
  it("accepts a document with a declaration, comments, CDATA and quoted '>'", () => {
    expect(() => assertWellFormedXml(`<?xml version="1.0"?><!-- c --><a x="1>2"><b/><c><![CDATA[<not a tag>]]></c></a>\n`)).not.toThrow();
  });

  it.each([
    ["a truncated file", "<a><b>text</b><c>cut off"],
    ["mismatched closing tags", "<a><b></a></b>"],
    ["a second root", "<a/><b/>"],
    ["text after the root", "<a></a>trailing"],
    ["no root at all", "<?xml version='1.0'?>"],
    ["an unterminated tag", "<a><b"],
  ])("refuses %s", (_, xml) => {
    expect(() => assertWellFormedXml(xml)).toThrow(XmlError);
  });
});

describe("parseOfacSdn", () => {
  it("returns every digital currency address with its entry's uid, name, programs and symbol", () => {
    const xml = sdn(
      2,
      entry("100", "LAZARUS GROUP", id("Digital Currency Address - ETH", ETH) + id("Digital Currency Address - XBT", "1AbC") + id("Passport", "X1")) +
        entry("200", "NO ADDRESSES", ""),
    );
    const r = parseOfacSdn(xml);
    expect(r).toMatchObject({ publishDate: "2026-12-02", publishedRecordCount: 2, parsedRecordCount: 2 });
    expect(r.addresses).toEqual([
      { uid: "100", name: "LAZARUS GROUP", programs: ["CYBER2", "DPRK3"], symbol: "ETH", address: ETH },
      { uid: "100", name: "LAZARUS GROUP", programs: ["CYBER2", "DPRK3"], symbol: "XBT", address: "1AbC" },
    ]);
  });

  it("refuses a file whose published record count differs from the parsed count", () => {
    expect(() => parseOfacSdn(sdn(3, entry("100", "A", "") + entry("200", "B", "")))).toThrow(/publishes 3 records but 2/);
  });

  it("refuses a truncated file before counting", () => {
    expect(() => parseOfacSdn(sdn(1, entry("100", "A", "")).slice(0, -30))).toThrow(XmlError);
  });

  it("records zero addresses when no entry has one", () => {
    expect(parseOfacSdn(sdn(1, entry("100", "A", ""))).addresses).toEqual([]);
  });
});

describe("parseUkSanctions", () => {
  const designation = (uid: string, other: string) => `<Designation>
    <UniqueID>${uid}</UniqueID><RegimeName>Cyber</RegimeName>
    <Names><Name><Name6>Alias Co</Name6><NameType>Alias</NameType></Name><Name><Name6>Byex &amp; Co</Name6><NameType>Primary Name</NameType></Name></Names>
    <OtherInformation>${other}</OtherInformation>
  </Designation>`;

  it("extracts EVM addresses from free text, lower-cased and deduplicated per designation", () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?><Designations><DateGenerated>02/12/2026</DateGenerated>
      ${designation("CYB0001", `Ethereum addresses: \n${ETH} ${ETH.toLowerCase()}\nDigital Currency Address: XBT 3Lpoy53K`)}
      ${designation("CYB0002", "no crypto here")}
    </Designations>`;
    const r = parseUkSanctions(xml);
    expect(r).toMatchObject({ dateGenerated: "2026-12-02", designations: 2 });
    expect(r.addresses).toEqual([{ uniqueId: "CYB0001", name: "Byex & Co", regime: "Cyber", address: ETH.toLowerCase() }]);
  });

  it("finds an address written with an upper-case 0X prefix", () => {
    const xml = `<Designations><DateGenerated>02/12/2026</DateGenerated>${designation("X1", `wallet ${ETH.replace("0x", "0X")}`)}</Designations>`;
    expect(parseUkSanctions(xml).addresses.map((a) => a.address)).toEqual([ETH.toLowerCase()]);
  });

  it("does not take a 0x run longer than 40 hex digits as an address", () => {
    const xml = `<Designations><DateGenerated>02/12/2026</DateGenerated>${designation("X1", `tx 0x${"a".repeat(64)}`)}</Designations>`;
    expect(parseUkSanctions(xml).addresses).toEqual([]);
  });
});
