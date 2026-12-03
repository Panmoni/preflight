import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildRows, type Curated, type MirrorGet } from "../src/labels/build.js";
import { labelSetFromRows, loadLabelSet, parseCsv, sha256, toCsv, type LabelRow } from "../src/labels/set.js";

const EVM = "0x098b716b8aaf21512996dc57eb0615e2383e2f96";

const row = (over: Partial<LabelRow> = {}): LabelRow => ({
  address: EVM,
  label: "sanctioned",
  category: "ofac:CYBER2",
  tier: 1,
  source: 'OFAC SDN entry 1, "Quoted, Name"',
  sourceUrl: "https://sanctionssearch.ofac.treas.gov/Details.aspx?id=1",
  sourceDate: "2026-12-02",
  onchainVerified: false,
  ...over,
});

describe("set.csv", () => {
  it("round-trips rows, quoting commas and quotes, in a fixed order whatever the input order", () => {
    const rows = [row({ address: "hedera:mainnet:0.0.98", label: "must-pass", tier: 4, onchainVerified: true }), row()];
    const csv = toCsv(rows);
    expect(csv.split("\n")[0]).toBe("address,label,category,tier,source,source_url,source_date,onchain_verified");
    expect(csv).toContain('"OFAC SDN entry 1, ""Quoted, Name"""');
    expect(parseCsv(csv)).toEqual([rows[1], rows[0]]);
    expect(toCsv([...rows].reverse())).toBe(csv);
  });

  it.each([
    ["a mixed-case EVM address", { address: EVM.toUpperCase().replace("0X", "0x") }],
    ["an account ID with no network", { address: "0.0.98" }],
    ["tier 6", { tier: 6 as never }],
    ["a non-ISO date", { sourceDate: "12/02/2026" }],
  ])("refuses %s", (_, over) => {
    expect(() => toCsv([row(over)])).toThrow();
  });

  it("refuses a file with the wrong header or a short line", () => {
    expect(() => parseCsv("address,label\n")).toThrow(/header/);
    expect(() => parseCsv(toCsv([row()]).replace(/,false\n$/, "\n"))).toThrow(/fields/);
  });
});

describe("labelSetFromRows", () => {
  const rows = [row(), row({ address: "hedera:mainnet:0.0.98", label: "must-pass", category: "system", tier: 4, source: "Network Admin Fee Account", onchainVerified: true })];

  it("matches EVM rows on any network and account IDs only on their own network", () => {
    const mainnet = labelSetFromRows("v1", rows, "hedera:mainnet");
    expect(mainnet.lookup([EVM.toUpperCase().replace("0X", "0x")])).toMatchObject([{ label: "sanctioned", tier: 1 }]);
    expect(mainnet.lookup(["0.0.98"])).toEqual([
      { label: "must-pass", category: "system", tier: 4, source: "Network Admin Fee Account", sourceUrl: "https://sanctionssearch.ofac.treas.gov/Details.aspx?id=1" },
    ]);
    const testnet = labelSetFromRows("v1", rows, "hedera:testnet");
    expect(testnet.lookup(["0.0.98"])).toEqual([]);
    expect(testnet.lookup([EVM])).toHaveLength(1);
  });

  it("returns a hit once when two keys name the same address", () => {
    expect(labelSetFromRows("v1", rows, "hedera:mainnet").lookup([EVM, EVM.toUpperCase().replace("0X", "0x")])).toHaveLength(1);
  });
});

describe("loadLabelSet", () => {
  const write = (csv: string, manifest: object) => {
    const dir = mkdtempSync(join(tmpdir(), "labels-"));
    mkdirSync(join(dir, "sets", "v1"), { recursive: true });
    writeFileSync(join(dir, "sets", "v1", "set.csv"), csv);
    writeFileSync(join(dir, "sets", "v1", "manifest.json"), JSON.stringify(manifest));
    return dir;
  };

  it("loads a set whose hash matches its manifest", () => {
    const csv = toCsv([row()]);
    const dir = write(csv, { version: "v1", sha256: sha256(csv), rows: 1, snapshot: "2026-12-03", counts: {} });
    const { set, manifest } = loadLabelSet(dir, "v1", "hedera:mainnet");
    expect(set.version).toBe("v1");
    expect(manifest.sha256).toBe(sha256(csv));
    expect(set.lookup([EVM])).toHaveLength(1);
  });

  it("refuses a set.csv edited after it was frozen", () => {
    const csv = toCsv([row()]);
    const dir = write(csv.replace("sanctioned", "must-pass"), { version: "v1", sha256: sha256(csv), rows: 1, snapshot: "x", counts: {} });
    expect(() => loadLabelSet(dir, "v1", "hedera:mainnet")).toThrow(/hashes to/);
  });
});

describe("buildRows", () => {
  const OFAC = `<?xml version="1.0"?><sdnList><publshInformation><Publish_Date>12/02/2026</Publish_Date><Record_Count>1</Record_Count></publshInformation>
    <sdnEntry><uid>7</uid><lastName>LAZARUS</lastName><programList><program>DPRK3</program></programList><idList>
      <id><idType>Digital Currency Address - ETH</idType><idNumber>${EVM.toUpperCase().replace("0X", "0x")}</idNumber></id>
      <id><idType>Digital Currency Address - USDT</idType><idNumber>${EVM}</idNumber></id>
      <id><idType>Digital Currency Address - XBT</idType><idNumber>1BTC</idNumber></id>
    </idList></sdnEntry></sdnList>`;
  const UK = `<Designations><DateGenerated>01/12/2026</DateGenerated><Designation><UniqueID>RUS1</UniqueID><RegimeName>Russia</RegimeName>
    <Names><Name><Name6>GARANTEX</Name6><NameType>Primary Name</NameType></Name></Names><OtherInformation>ETH ${EVM}</OtherInformation></Designation></Designations>`;
  const curated: Curated = {
    issuers: [{ token: "0.0.456858", symbol: "USDC", issuer: "Circle", accounts: ["0.0.439909"], sourceUrl: "https://developers.circle.com/x" }],
    mustPass: [
      { account: "0.0.98", kind: "account", category: "system", name: "Network Admin Fee Account", sourceUrl: "https://docs.hedera.com/x", sourceDate: "2026-12-03" },
      { account: "0.0.3045981", kind: "contract", category: "dex", name: "SaucerSwapV1RouterV3", sourceUrl: "https://docs.saucerswap.finance/x", sourceDate: "2026-12-03" },
    ],
  };
  const scan = (account: string, since: string) =>
    `/api/v1/transactions?account.id=${account}&result=success&limit=100&order=asc` + (since === "0" ? "" : `&timestamp=gte:${since}`);
  const empty = { status: 200, body: { transactions: [], links: { next: null } } };
  const txPath = (type: string) => `/api/v1/transactions?account.id=0.0.439909&transactiontype=${type}&result=success&limit=100&order=desc`;
  const responses: Record<string, { status: number; body: unknown }> = {
    [`/api/v1/accounts/${EVM}?transactions=false`]: { status: 200, body: { account: "0.0.5000", deleted: false } },
    [txPath("TOKENFREEZE")]: {
      status: 200,
      body: {
        transactions: [{ entity_id: "0.0.6001", transaction_id: "0.0.439909-1764700000-1", consensus_timestamp: "1764700000.000000001" }],
        links: { next: "/api/v1/transactions?page=2" },
      },
    },
    "/api/v1/transactions?page=2": {
      status: 200,
      body: { transactions: [{ entity_id: "0.0.6002", transaction_id: "0.0.439909-1700000000-1", consensus_timestamp: "1700000000.000000001" }], links: { next: null } },
    },
    [txPath("TOKENREVOKEKYC")]: { status: 200, body: { transactions: [], links: { next: null } } },
    "/api/v1/accounts/0.0.6001/tokens?token.id=0.0.456858": { status: 200, body: { tokens: [{ token_id: "0.0.456858", freeze_status: "FROZEN", kyc_status: "NOT_APPLICABLE" }] } },
    // Frozen once, since unfrozen: not a label.
    "/api/v1/accounts/0.0.6002/tokens?token.id=0.0.456858": { status: 200, body: { tokens: [{ token_id: "0.0.456858", freeze_status: "UNFROZEN" }] } },
    "/api/v1/accounts/0.0.98?transactions=false": { status: 200, body: { account: "0.0.98", deleted: false } },
    "/api/v1/contracts/0.0.3045981": { status: 404, body: {} },
    // Hop tracing reads every tier 1-3 account's transactions from its evidence on: none here.
    [scan("0.0.5000", "0")]: empty,
    [scan("0.0.6001", "1764700000.000000001")]: empty,
  };
  const mirror: MirrorGet = async (path) => {
    const r = responses[path];
    if (!r) throw new Error(`unexpected mirror read ${path}`);
    return r;
  };

  it("builds tier 1, 2 and 4 rows with their sources and counts", async () => {
    const { rows, counts } = await buildRows({ ofacXml: OFAC, ukXml: UK, curated, mirror });
    expect(rows).toEqual([
      {
        address: EVM,
        label: "sanctioned",
        category: "ofac:DPRK3",
        tier: 1,
        source: "OFAC SDN entry 7, LAZARUS (ETH, USDT)",
        sourceUrl: "https://sanctionssearch.ofac.treas.gov/Details.aspx?id=7",
        sourceDate: "2026-12-02",
        onchainVerified: true,
      },
      expect.objectContaining({ address: EVM, tier: 1, category: "uk:Russia", source: "UK Sanctions List RUS1, GARANTEX", sourceDate: "2026-12-01" }),
      {
        address: "hedera:mainnet:0.0.6001",
        label: "issuer-frozen",
        category: "frozen:USDC",
        tier: 2,
        source: "Circle froze USDC (0.0.456858) for this account in transaction 0.0.439909-1764700000-1",
        sourceUrl: "https://hashscan.io/mainnet/transaction/1764700000.000000001",
        sourceDate: "2025-12-02",
        onchainVerified: true,
      },
      expect.objectContaining({ address: "hedera:mainnet:0.0.98", label: "must-pass", tier: 4, onchainVerified: true }),
      expect.objectContaining({ address: "hedera:mainnet:0.0.3045981", tier: 4, onchainVerified: false }),
    ]);
    expect(counts).toMatchObject({
      tiers: { "1": 2, "2": 1, "3": 0, "4": 2, "5": 0 },
      ofac: { publishedRecordCount: 1, parsedRecordCount: 1, digitalCurrencyAddresses: 3, hbarAddresses: 0, evmAddresses: 1, evmOnHedera: 1 },
      uk: { designations: 1, evmAddresses: 1, evmOnHedera: 1 },
      issuers: [{ symbol: "USDC", freezeTxs: 2, kycRevokeTxs: 0, frozenNow: 1, kycRevokedNow: 0 }],
      mustPass: { listed: 2, verified: 1 },
      exploits: { listed: 0, confirmed: 0, unconfirmed: [] },
      hops: { seeds: 2, oneHop: 0, twoHop: 0 },
    });
  });

  it("adds an OFAC HBAR listing as a tier 1 row on the Hedera account", async () => {
    const hbarOfac = OFAC.replace("<id><idType>Digital Currency Address - XBT</idType><idNumber>1BTC</idNumber></id>", "<id><idType>Digital Currency Address - HBAR</idType><idNumber>0.0.777</idNumber></id>");
    const withAccount: MirrorGet = async (path) =>
      path === "/api/v1/accounts/0.0.777?transactions=false" ? { status: 200, body: { account: "0.0.777" } } : path === scan("0.0.777", "0") ? empty : mirror(path);
    const { rows } = await buildRows({ ofacXml: hbarOfac, ukXml: UK, curated, mirror: withAccount });
    expect(rows).toContainEqual(
      expect.objectContaining({ address: "hedera:mainnet:0.0.777", label: "sanctioned", tier: 1, source: "OFAC SDN entry 7, LAZARUS (HBAR)", onchainVerified: true }),
    );
  });

  it("adds a KYC revocation that is still in force", async () => {
    const withKyc: MirrorGet = async (path) =>
      path === txPath("TOKENREVOKEKYC")
        ? { status: 200, body: { transactions: [{ entity_id: "0.0.6003", transaction_id: "0.0.439909-1764000000-9", consensus_timestamp: "1764000000.000000009" }], links: { next: null } } }
        : path === "/api/v1/accounts/0.0.6003/tokens?token.id=0.0.456858"
          ? { status: 200, body: { tokens: [{ token_id: "0.0.456858", freeze_status: "UNFROZEN", kyc_status: "REVOKED" }] } }
          : path === scan("0.0.6003", "1764000000.000000009")
            ? empty
            : mirror(path);
    const { rows, counts } = await buildRows({ ofacXml: OFAC, ukXml: UK, curated, mirror: withKyc });
    expect(rows).toContainEqual(
      expect.objectContaining({ address: "hedera:mainnet:0.0.6003", label: "issuer-frozen", category: "kyc-revoked:USDC", tier: 2, source: expect.stringContaining("revoked KYC on USDC") }),
    );
    expect(counts).toMatchObject({ issuers: [{ kycRevokeTxs: 1, kycRevokedNow: 1, frozenNow: 1 }] });
  });

  it.each([
    ["a must-pass contract read", "/api/v1/contracts/0.0.3045981", 503],
    ["an issuer's transaction page", "/api/v1/transactions?page=2", 500],
    ["an account's token relationship", "/api/v1/accounts/0.0.6001/tokens?token.id=0.0.456858", 500],
    ["an EVM alias lookup", `/api/v1/accounts/${EVM}?transactions=false`, 429],
  ])("stops on a mirror-node error in %s instead of building a thinner set", async (_, failingPath, status) => {
    const failing: MirrorGet = async (path) => (path === failingPath ? { status, body: {} } : mirror(path));
    await expect(buildRows({ ofacXml: OFAC, ukXml: UK, curated, mirror: failing })).rejects.toThrow(String(status));
  });

  describe("tier 3 and tier 5", () => {
    const T0 = "1764800000.000000001";
    const exploit = (account: string, txId: string) => ({
      account,
      category: "exploit",
      name: `Test exploit attacker ${account}`,
      txId,
      sourceUrl: "https://example.org/post-mortem",
      sourceDate: "2025-12-04",
    });
    const withExploits: Curated = {
      ...curated,
      exploits: [exploit("0.0.7001", "0.0.7001-1764799990-1"), exploit("0.0.7002", "0.0.7002-1764799990-2"), exploit("0.0.7003", "0.0.7003-1764799990-3")],
    };
    const hour = (ts: string) => `/api/v1/network/exchangerate?timestamp=${Math.floor(Number(ts.split(".")[0]) / 3600) * 3600}`;
    const hbarTx = (n: number, from: string, to: string, tinybar: number, extra: Array<{ account: string; amount: number }> = []) => ({
      transaction_id: `${from}-1-${n}`,
      consensus_timestamp: `176480000${n}.000000000`,
      transfers: [{ account: from, amount: -tinybar - 100 }, { account: to, amount: tinybar }, { account: "0.0.3", amount: 100 }, ...extra],
    });
    const tokenTx = (n: number, from: string, to: string, token: string, units: number) => ({
      transaction_id: `${from}-1-${n}`,
      consensus_timestamp: `176480000${n}.000000000`,
      transfers: [{ account: from, amount: -100 }, { account: "0.0.3", amount: 100 }],
      token_transfers: [
        { token_id: token, account: from, amount: -units },
        { token_id: token, account: to, amount: units },
      ],
    });
    const deposits = (to: string, sender: (i: number) => string) =>
      Array.from({ length: 20 }, (_, i) => ({
        memo_base64: Buffer.from(`10${i}000`).toString("base64"),
        transfers: [
          { account: sender(i), amount: -5 },
          { account: to, amount: 5 },
        ],
      }));
    const page = (transactions: unknown[], next: string | null = null) => ({ status: 200, body: { transactions, links: { next } } });
    const hopResponses: Record<string, { status: number; body: unknown }> = {
      // 0.0.7001 confirmed as a receiver; 0.0.7002's transaction is missing; 0.0.7003's does not name it.
      "/api/v1/transactions/0.0.7001-1764799990-1": {
        status: 200,
        body: { transactions: [{ result: "SUCCESS", transaction_id: "0.0.1234-1764799990-1", consensus_timestamp: T0, transfers: [{ account: "0.0.7001", amount: 5 }] }] },
      },
      "/api/v1/transactions/0.0.7002-1764799990-2": { status: 404, body: {} },
      "/api/v1/transactions/0.0.7003-1764799990-3": {
        status: 200,
        body: { transactions: [{ result: "SUCCESS", transaction_id: "0.0.1234-1764799990-3", consensus_timestamp: T0, transfers: [{ account: "0.0.1234", amount: 5 }] }] },
      },
      [scan("0.0.7001", T0)]: page([
        hbarTx(1, "0.0.7001", "0.0.8001", 500_000_000_000), // 5,000 HBAR at 12 cents = $600.00
        hbarTx(2, "0.0.7001", "0.0.8002", 1_000_000_000), // 10 HBAR = $1.20: dust
        tokenTx(3, "0.0.7001", "0.0.8003", "0.0.456858", 1_000_000_000), // 1,000 USDC to a contract
        tokenTx(4, "0.0.7001", "0.0.3045981", "0.0.456858", 500_000_000), // must-pass
        tokenTx(5, "0.0.7001", "0.0.8004", "0.0.731861", 9_000_000_000), // a token Preflight cannot price
        tokenTx(6, "0.0.7001", "0.0.8005", "0.0.456858", 200_000_000), // 200 USDC to a hub
        tokenTx(9, "0.0.7001", "0.0.8007", "0.0.456858", 300_000_000), // 300 USDC to an exchange deposit account
        // Another sender pays 0.0.8006 1M HBAR; 0.0.7001 sent 1 tinybar of it, so 0.0.8006 is dust, not its payee.
        hbarTx(7, "0.0.9999", "0.0.8006", 100_000_000_000_000, [{ account: "0.0.7001", amount: -1 }, { account: "0.0.9999", amount: 1 }]),
      ]),
      [hour("1764800001.0")]: { status: 200, body: { current_rate: { cent_equivalent: 12, hbar_equivalent: 1 } } },
      [scan("0.0.8001", "1764800001.000000000")]: page([tokenTx(8, "0.0.8001", "0.0.8101", "0.0.456858", 300_000_000)]),
      // A hub: 100 transactions a page with no end, so the scan stops at 5,000.
      [scan("0.0.8005", "1764800006.000000000")]: page(Array.from({ length: 100 }, () => ({})), scan("0.0.8005", "1764800006.000000000")),
      // A deposit account: 20 customers paid it, each with their own numeric memo tag.
      [scan("0.0.8007", "1764800009.000000000")]: page(deposits("0.0.8007", (i) => `0.0.${9100 + i}`)),
      [scan("0.0.8101", "1764800008.000000000")]: empty,
      "/api/v1/contracts/0.0.8001": { status: 404, body: {} },
      "/api/v1/contracts/0.0.8003": { status: 200, body: { contract_id: "0.0.8003" } },
      "/api/v1/contracts/0.0.8005": { status: 404, body: {} },
      "/api/v1/contracts/0.0.8007": { status: 404, body: {} },
      "/api/v1/contracts/0.0.8101": { status: 404, body: {} },
    };
    const hopMirror: MirrorGet = async (path) => hopResponses[path] ?? mirror(path);

    it("keeps a reported exploit only when its named transaction succeeded and names the account", async () => {
      const { rows, counts } = await buildRows({ ofacXml: OFAC, ukXml: UK, curated: withExploits, mirror: hopMirror });
      expect(rows.filter((r) => r.tier === 3)).toEqual([
        {
          address: "hedera:mainnet:0.0.7001",
          label: "illicit",
          category: "exploit",
          tier: 3,
          source: "Test exploit attacker 0.0.7001; transaction 0.0.7001-1764799990-1 confirmed on the mirror node",
          sourceUrl: "https://example.org/post-mortem",
          sourceDate: "2025-12-04",
          onchainVerified: true,
        },
      ]);
      expect(counts).toMatchObject({ exploits: { listed: 3, confirmed: 1, unconfirmed: ["0.0.7002 0.0.7002-1764799990-2", "0.0.7003 0.0.7003-1764799990-3"] } });
    });

    it("traces payments of $100 or more 1 and 2 hops out, storing the transaction path", async () => {
      const { rows, counts } = await buildRows({ ofacXml: OFAC, ukXml: UK, curated: withExploits, mirror: hopMirror });
      const path1 = "0.0.7001 -[$600.00 HBAR, 0.0.7001-1-1]-> 0.0.8001";
      expect(rows.filter((r) => r.tier === 5)).toEqual([
        {
          address: "hedera:mainnet:0.0.8001",
          label: "exposure-1hop",
          category: "from:illicit:exploit",
          tier: 5,
          source: `1 hop from 0.0.7001 (tier 3 illicit, exploit). Path: ${path1}`,
          sourceUrl: "https://hashscan.io/mainnet/transaction/1764800001.000000000",
          sourceDate: "2025-12-03",
          onchainVerified: true,
        },
        expect.objectContaining({
          address: "hedera:mainnet:0.0.8101",
          label: "exposure-2hop",
          category: "from:illicit:exploit",
          source: `2 hops from 0.0.7001 (tier 3 illicit, exploit). Path: ${path1} -[$300.00 USDC, 0.0.8001-1-8]-> 0.0.8101`,
        }),
      ]);
      expect(counts).toMatchObject({
        tiers: { "3": 1, "5": 2 },
        hops: { oneHop: 1, twoHop: 1, dustSkipped: 2, unpricedSkipped: 1, stoppedMustPass: 1, stoppedContract: 1, stoppedExchange: ["0.0.8005", "0.0.8007"], seedsTruncated: [] },
      });
    });

    it("stops on a mirror-node error while tracing instead of building a thinner set", async () => {
      const failing: MirrorGet = async (path) => (path === hour("1764800001.0") ? { status: 503, body: {} } : hopMirror(path));
      await expect(buildRows({ ofacXml: OFAC, ukXml: UK, curated: withExploits, mirror: failing })).rejects.toThrow("503");
    });

    it.each([
      ["a malformed transaction ID", [exploit("0.0.7001", "0.0.7001@1764799990.1")], /bad transaction ID/],
      ["a must-pass account", [exploit("0.0.98", "0.0.98-1764799990-1")], /also a must-pass account/],
      ["an account listed twice", [exploit("0.0.7001", "0.0.7001-1764799990-1"), exploit("0.0.7001", "0.0.7001-1764799990-1")], /listed twice/],
    ])("refuses an exploit entry with %s", async (_, exploits, error) => {
      await expect(buildRows({ ofacXml: OFAC, ukXml: UK, curated: { ...curated, exploits }, mirror: hopMirror })).rejects.toThrow(error);
    });

    it("credits each recipient only its pro-rata share when another account also sends", async () => {
      // 0.0.7001 sends 1,250 HBAR ($150) to 0.0.8008 while 0.0.9998 sends 83,333 HBAR ($10,000) to
      // 0.0.8009 in the same transfer list. Each recipient gets 1.5% of what it received.
      const mixed = hbarTx(1, "0.0.7001", "0.0.8008", 125_000_000_000, [
        { account: "0.0.9998", amount: -8_333_333_333_333 },
        { account: "0.0.8009", amount: 8_333_333_333_333 },
      ]);
      const only7001: Curated = { ...curated, exploits: [exploit("0.0.7001", "0.0.7001-1764799990-1")] };
      const m: MirrorGet = async (path) =>
        path === scan("0.0.7001", T0)
          ? page([mixed])
          : path === "/api/v1/contracts/0.0.8009"
            ? { status: 404, body: {} }
            : path === scan("0.0.8009", "1764800001.000000000")
              ? empty
              : hopMirror(path);
      const { rows, counts } = await buildRows({ ofacXml: OFAC, ukXml: UK, curated: only7001, mirror: m });
      expect(rows.filter((r) => r.tier === 5)).toEqual([
        expect.objectContaining({ address: "hedera:mainnet:0.0.8009", source: expect.stringMatching(/-\[\$147\.7\d HBAR, 0\.0\.7001-1-1\]-> 0\.0\.8009$/) }),
      ]);
      // 0.0.8008 got all of 0.0.7001's $150 but only a $2.21 share: counted, not silently dropped.
      expect(counts).toMatchObject({ hops: { oneHop: 1, dustSkipped: 0, dilutedBelowDust: 1 } });
    });

    it("doesn't take memos the tainted accounts sent as an exchange's deposit tags", async () => {
      const spoofed: MirrorGet = async (path) =>
        path === scan("0.0.8007", "1764800009.000000000") ? page(deposits("0.0.8007", () => "0.0.7001")) : hopMirror(path);
      const { rows, counts } = await buildRows({ ofacXml: OFAC, ukXml: UK, curated: withExploits, mirror: spoofed });
      expect(rows).toContainEqual(expect.objectContaining({ address: "hedera:mainnet:0.0.8007", label: "exposure-1hop" }));
      expect(counts).toMatchObject({ hops: { stoppedExchange: ["0.0.8005"] } });
    });

    it("reports a seed whose transactions run past the 10,000 it scans", async () => {
      const endless: MirrorGet = async (path) =>
        path === scan("0.0.7001", T0) ? page(Array.from({ length: 100 }, () => ({})), scan("0.0.7001", T0)) : hopMirror(path);
      const { counts } = await buildRows({ ofacXml: OFAC, ukXml: UK, curated: withExploits, mirror: endless });
      expect(counts).toMatchObject({ hops: { seedsTruncated: ["0.0.7001"], oneHop: 0 } });
    });

    it("traces an account that is both sanctioned and reported from its whole history", async () => {
      const hbarOfac = OFAC.replace(
        "<id><idType>Digital Currency Address - XBT</idType><idNumber>1BTC</idNumber></id>",
        "<id><idType>Digital Currency Address - HBAR</idType><idNumber>0.0.7001</idNumber></id>",
      );
      const only7001: Curated = { ...curated, exploits: [exploit("0.0.7001", "0.0.7001-1764799990-1")] };
      const reads: string[] = [];
      const m: MirrorGet = async (path) => {
        reads.push(path);
        if (path === "/api/v1/accounts/0.0.7001?transactions=false") return { status: 200, body: { account: "0.0.7001" } };
        return path === scan("0.0.7001", "0") ? hopResponses[scan("0.0.7001", T0)]! : hopMirror(path);
      };
      const { rows } = await buildRows({ ofacXml: hbarOfac, ukXml: UK, curated: only7001, mirror: m });
      expect(reads).toContain(scan("0.0.7001", "0"));
      expect(reads).not.toContain(scan("0.0.7001", T0));
      expect(rows).toContainEqual(expect.objectContaining({ address: "hedera:mainnet:0.0.8001", category: "from:sanctioned", source: expect.stringContaining("(tier 1 sanctioned)") }));
    });
  });
});
