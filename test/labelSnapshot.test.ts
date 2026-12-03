import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildVersion, download, fetchSnapshot, MAINNET_MIRROR, OFAC_SDN_URL, UK_SANCTIONS_URL } from "../src/labels/snapshot.js";
import { loadLabelSet } from "../src/labels/set.js";

const EVM = "0x098b716b8aaf21512996dc57eb0615e2383e2f96";
const OFAC = `<sdnList><publshInformation><Publish_Date>12/02/2026</Publish_Date><Record_Count>1</Record_Count></publshInformation>
  <sdnEntry><uid>7</uid><lastName>LAZARUS</lastName><programList><program>DPRK3</program></programList>
  <idList><id><idType>Digital Currency Address - ETH</idType><idNumber>${EVM}</idNumber></id></idList></sdnEntry></sdnList>`;
const UK = `<Designations><DateGenerated>02/12/2026</DateGenerated><Designation><UniqueID>X1</UniqueID><OtherInformation>none</OtherInformation></Designation></Designations>`;
const CURATED = {
  issuers: [],
  mustPass: [{ account: "0.0.98", kind: "account", category: "hedera-system", name: "Fee account", sourceUrl: "https://docs.hedera.com/x", sourceDate: "2026-12-03" }],
};

function fakeFetch(): typeof fetch {
  const pages: Record<string, { status: number; body: string }> = {
    [OFAC_SDN_URL]: { status: 200, body: OFAC },
    [UK_SANCTIONS_URL]: { status: 200, body: UK },
    [`${MAINNET_MIRROR}/api/v1/accounts/${EVM}?transactions=false`]: { status: 404, body: '{"_status":{"messages":[{"message":"Not found"}]}}' },
    [`${MAINNET_MIRROR}/api/v1/accounts/0.0.98?transactions=false`]: { status: 200, body: '{"account":"0.0.98","deleted":false}' },
  };
  return (async (url: string | URL) => {
    const p = pages[String(url)];
    if (!p) throw new Error(`unexpected fetch ${String(url)}`);
    return new Response(p.body, { status: p.status });
  }) as typeof fetch;
}

function labelsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "labels-"));
  writeFileSync(join(dir, "curated.json"), JSON.stringify(CURATED));
  return dir;
}

describe("label set snapshots", () => {
  it("fetches once, builds offline, and rebuilds the frozen version to the same SHA-256", async () => {
    const dir = labelsDir();
    const snap = await fetchSnapshot(dir, "2026-12-03", { fetchImpl: fakeFetch(), now: () => new Date("2026-12-03T20:00:00Z") });
    expect(snap.files.map((f) => [f.name, f.fetchedAt])).toEqual([
      ["ofac-sdn", "2026-12-03T20:00:00.000Z"],
      ["uk-sanctions", "2026-12-03T20:00:00.000Z"],
      ["curated", "2026-12-03T20:00:00.000Z"],
      ["mirror", "2026-12-03T20:00:00.000Z"],
    ]);
    await expect(fetchSnapshot(dir, "2026-12-03", { fetchImpl: fakeFetch() })).rejects.toThrow(/never rewritten/);

    const first = await buildVersion(dir, "v1", "2026-12-03");
    expect(first.status).toBe("written");
    expect(first.manifest).toMatchObject({ version: "v1", rows: 2, snapshot: "2026-12-03", counts: { tiers: { "1": 1, "4": 1 } } });

    const again = await buildVersion(dir, "v1", "2026-12-03");
    expect(again).toMatchObject({ status: "same", manifest: { sha256: first.manifest.sha256 } });

    const { set } = loadLabelSet(dir, "v1", "hedera:mainnet");
    expect(set.lookup(["0.0.98"])).toMatchObject([{ label: "must-pass", tier: 4 }]);
  });

  it("reports a frozen version that no longer rebuilds to its hash", async () => {
    const dir = labelsDir();
    await fetchSnapshot(dir, "s1", { fetchImpl: fakeFetch() });
    await buildVersion(dir, "v1", "s1");
    const csvPath = join(dir, "sets", "v1", "set.csv");
    writeFileSync(csvPath, readFileSync(csvPath, "utf8").replace("must-pass", "sanctioned"));
    expect(await buildVersion(dir, "v1", "s1")).toMatchObject({ status: "differs" });
  });

  it("refuses a snapshot file whose bytes differ from its recorded hash", async () => {
    const dir = labelsDir();
    await fetchSnapshot(dir, "s1", { fetchImpl: fakeFetch() });
    writeFileSync(join(dir, "snapshots", "s1", "ofac-sdn.xml.gz"), gzipSync(OFAC.replace("LAZARUS", "SOMEONE")));
    await expect(buildVersion(dir, "v1", "s1")).rejects.toThrow(/does not match its recorded SHA-256/);
  });

  it("writes nothing when a source download is broken", async () => {
    const dir = labelsDir();
    const truncated = (async (url: string | URL) =>
      String(url) === OFAC_SDN_URL ? new Response(OFAC.slice(0, -40)) : fakeFetch()(url)) as typeof fetch;
    await expect(fetchSnapshot(dir, "s1", { fetchImpl: truncated })).rejects.toThrow();
    await expect(buildVersion(dir, "v1", "s1")).rejects.toThrow(/ENOENT/);
  });

  it("refuses a download shorter than its declared Content-Length", async () => {
    const short = (async () => new Response("<a/>", { headers: { "content-length": "999" } })) as typeof fetch;
    await expect(download(OFAC_SDN_URL, short)).rejects.toThrow(/sent 4 bytes but declared 999/);
    const failed = (async () => new Response("nope", { status: 503 })) as typeof fetch;
    await expect(download(OFAC_SDN_URL, failed)).rejects.toThrow(/answered 503/);
  });
});
