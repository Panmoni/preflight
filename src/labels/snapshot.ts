// Source snapshots and frozen versions on disk, under labels/:
//
//   snapshots/<name>/  every input of a build, each with its fetch time and SHA-256
//     manifest.json, ofac-sdn.xml.gz, uk-sanctions.xml.gz, curated.json, mirror.json.gz
//   sets/<version>/    the frozen output: set.csv and manifest.json
//
// fetchSnapshot is the only step that touches the network. buildVersion reads a
// snapshot, checks every file against its recorded hash and replays the recorded
// mirror-node answers, so a version rebuilds offline to the same SHA-256.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { buildRows, type Curated, type MirrorGet, type MirrorResponse } from "./build.js";
import { parseOfacSdn, parseUkSanctions } from "./sanctions.js";
import { sha256, toCsv, type SetManifest } from "./set.js";

export const OFAC_SDN_URL = "https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML";
export const UK_SANCTIONS_URL = "https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.xml";
export const MAINNET_MIRROR = "https://mainnet.mirrornode.hedera.com";

const SAFE_NAME = /^[\w.-]+$/;

export interface SnapshotFile {
  name: "ofac-sdn" | "uk-sanctions" | "curated" | "mirror";
  file: string;
  /** Where it came from: a URL, or the repo path of the curated list. */
  source: string;
  fetchedAt: string;
  /** SHA-256 of the uncompressed bytes. */
  sha256: string;
  bytes: number;
}

export interface SnapshotManifest {
  snapshot: string;
  mirrorNode: string;
  files: SnapshotFile[];
}

type Fetch = typeof fetch;

function checkName(kind: string, name: string): void {
  if (!SAFE_NAME.test(name)) throw new Error(`${kind} name must be letters, digits, dot, dash or underscore, got "${name}"`);
}

/** Downloads a URL whole, refusing a non-200 answer or a body shorter than Content-Length. */
export async function download(url: string, fetchImpl: Fetch = fetch): Promise<Buffer> {
  const res = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  const declared = res.headers.get("content-length");
  if (declared !== null && res.headers.get("content-encoding") === null && Number(declared) !== body.length) {
    throw new Error(`${url} sent ${body.length} bytes but declared ${declared}`);
  }
  return body;
}

/** A mirror-node getter that answers live and records every answer for the snapshot. */
export function recordingMirror(base: string, fetchImpl: Fetch = fetch): { get: MirrorGet; recorded: Record<string, MirrorResponse> } {
  const recorded: Record<string, MirrorResponse> = {};
  const get: MirrorGet = async (path) => {
    if (recorded[path]) return recorded[path];
    for (let attempt = 1; ; attempt++) {
      const res = await fetchImpl(base + path, { signal: AbortSignal.timeout(60_000) });
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
        continue;
      }
      const text = await res.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        if (res.status === 200) throw new Error(`mirror node sent non-JSON for ${path}`);
      }
      recorded[path] = { status: res.status, body };
      return recorded[path];
    }
  };
  return { get, recorded };
}

/** A mirror-node getter that only replays a snapshot's recorded answers. */
export function replayMirror(recorded: Record<string, MirrorResponse>): MirrorGet {
  return async (path) => {
    const r = recorded[path];
    if (!r) throw new Error(`the snapshot has no mirror-node answer for ${path}; fetch a new snapshot`);
    return r;
  };
}

const stableMirrorJson = (base: string, recorded: Record<string, MirrorResponse>) =>
  JSON.stringify({ base, responses: Object.fromEntries(Object.keys(recorded).sort().map((k) => [k, recorded[k]])) });

/** Fetches every source into labels/snapshots/<name>. Refuses to overwrite an existing snapshot. */
export async function fetchSnapshot(
  labelsDir: string,
  name: string,
  opts: { fetchImpl?: Fetch; now?: () => Date; mirrorBase?: string; log?: (line: string) => void } = {},
): Promise<SnapshotManifest> {
  checkName("snapshot", name);
  const dir = join(labelsDir, "snapshots", name);
  if (existsSync(dir)) throw new Error(`snapshot ${name} already exists; snapshots are never rewritten`);
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? (() => {});
  const mirrorBase = opts.mirrorBase ?? MAINNET_MIRROR;
  const files: SnapshotFile[] = [];
  const store = (name: SnapshotFile["name"], file: string, source: string, fetchedAt: string, raw: Buffer, gzip: boolean) => {
    files.push({ name, file, source, fetchedAt, sha256: sha256(raw), bytes: raw.length });
    return gzip ? gzipSync(raw, { level: 9 }) : raw;
  };

  log(`downloading ${OFAC_SDN_URL}`);
  const ofacAt = now().toISOString();
  const ofac = await download(OFAC_SDN_URL, opts.fetchImpl);
  log(`downloading ${UK_SANCTIONS_URL}`);
  const ukAt = now().toISOString();
  const uk = await download(UK_SANCTIONS_URL, opts.fetchImpl);
  // Parse now, so a broken download fails before anything is written.
  parseOfacSdn(ofac.toString("utf8"));
  parseUkSanctions(uk.toString("utf8"));
  const curatedRaw = readFileSync(join(labelsDir, "curated.json"));
  const curated = JSON.parse(curatedRaw.toString("utf8")) as Curated;

  log(`reading the mirror node at ${mirrorBase}`);
  const mirrorAt = now().toISOString();
  const mirror = recordingMirror(mirrorBase, opts.fetchImpl);
  await buildRows({ ofacXml: ofac.toString("utf8"), ukXml: uk.toString("utf8"), curated, mirror: mirror.get });
  const mirrorRaw = Buffer.from(stableMirrorJson(mirrorBase, mirror.recorded));

  const out: Array<[string, Buffer]> = [
    ["ofac-sdn.xml.gz", store("ofac-sdn", "ofac-sdn.xml.gz", OFAC_SDN_URL, ofacAt, ofac, true)],
    ["uk-sanctions.xml.gz", store("uk-sanctions", "uk-sanctions.xml.gz", UK_SANCTIONS_URL, ukAt, uk, true)],
    ["curated.json", store("curated", "curated.json", "labels/curated.json", now().toISOString(), curatedRaw, false)],
    ["mirror.json.gz", store("mirror", "mirror.json.gz", mirrorBase, mirrorAt, mirrorRaw, true)],
  ];
  const manifest: SnapshotManifest = { snapshot: name, mirrorNode: mirrorBase, files };
  mkdirSync(dir, { recursive: true });
  for (const [file, data] of out) writeFileSync(join(dir, file), data);
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** Reads a snapshot, refusing any file whose bytes differ from the hash in its manifest. */
export function readSnapshot(labelsDir: string, name: string) {
  checkName("snapshot", name);
  const dir = join(labelsDir, "snapshots", name);
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as SnapshotManifest;
  const raw = (n: SnapshotFile["name"]) => {
    const f = manifest.files.find((x) => x.name === n);
    if (!f) throw new Error(`snapshot ${name} has no ${n} file`);
    const stored = readFileSync(join(dir, f.file));
    const bytes = f.file.endsWith(".gz") ? gunzipSync(stored) : stored;
    if (sha256(bytes) !== f.sha256) throw new Error(`snapshot ${name}: ${f.file} does not match its recorded SHA-256`);
    return bytes.toString("utf8");
  };
  const mirror = JSON.parse(raw("mirror")) as { responses: Record<string, MirrorResponse> };
  return {
    manifest,
    ofacXml: raw("ofac-sdn"),
    ukXml: raw("uk-sanctions"),
    curated: JSON.parse(raw("curated")) as Curated,
    mirror: replayMirror(mirror.responses),
  };
}

export type BuildResult = { status: "written" | "same"; manifest: SetManifest } | { status: "differs"; manifest: SetManifest; frozen: SetManifest };

/**
 * Builds a version offline from a snapshot. A new version is written; an existing
 * one is never touched, only compared: "same" when it rebuilds to its frozen hash.
 */
export async function buildVersion(labelsDir: string, version: string, snapshot: string): Promise<BuildResult> {
  checkName("version", version);
  const s = readSnapshot(labelsDir, snapshot);
  const { rows, counts } = await buildRows({ ofacXml: s.ofacXml, ukXml: s.ukXml, curated: s.curated, mirror: s.mirror });
  const csv = toCsv(rows);
  const manifest: SetManifest = { version, sha256: sha256(csv), rows: rows.length, snapshot, counts };
  const dir = join(labelsDir, "sets", version);
  if (existsSync(join(dir, "manifest.json"))) {
    const frozen = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as SetManifest;
    const onDisk = existsSync(join(dir, "set.csv")) ? sha256(readFileSync(join(dir, "set.csv"))) : null;
    const same = frozen.sha256 === manifest.sha256 && onDisk === manifest.sha256 && frozen.snapshot === snapshot;
    return same ? { status: "same", manifest: frozen } : { status: "differs", manifest, frozen };
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "set.csv"), csv);
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return { status: "written", manifest };
}
