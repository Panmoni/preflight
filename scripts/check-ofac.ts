// Daily listing check: are the live OFAC SDN and UK Sanctions lists still what
// the current label set was built from?
//
//   pnpm labels:check [version]     (default: LABEL_SET_VERSION unless "none", else the current version)
//
// Exit 0: no change that alters a label row. Exit 1: cut a new version
// (pnpm labels:fetch, then pnpm labels:build). Exit 2: a source could not be read.
// The OFAC daily check workflow runs this every day through Dec 9, 2026.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { diffListings } from "../src/labels/listingCheck.js";
import { parseOfacSdn, parseUkSanctions } from "../src/labels/sanctions.js";
import { CURRENT_LABEL_SET, type SetManifest } from "../src/labels/set.js";
import { download, OFAC_SDN_URL, readSnapshot, UK_SANCTIONS_URL } from "../src/labels/snapshot.js";

const labelsDir = resolve(process.env.LABELS_DIR ?? "labels");
const fromEnv = process.env.LABEL_SET_VERSION?.trim();
const version = process.argv[2] ?? (fromEnv && fromEnv !== "none" ? fromEnv : CURRENT_LABEL_SET);

async function main(): Promise<number> {
  const manifest = JSON.parse(readFileSync(join(labelsDir, "sets", version, "manifest.json"), "utf8")) as SetManifest;
  const snap = readSnapshot(labelsDir, manifest.snapshot);
  const frozen = { ofac: parseOfacSdn(snap.ofacXml), uk: parseUkSanctions(snap.ukXml) };
  let live;
  try {
    live = {
      ofac: parseOfacSdn((await download(OFAC_SDN_URL)).toString("utf8")),
      uk: parseUkSanctions((await download(UK_SANCTIONS_URL)).toString("utf8")),
    };
  } catch (err) {
    console.error(`could not read a live source: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  const d = diffListings(frozen, live);
  console.log(JSON.stringify({ version, snapshot: manifest.snapshot, ...d }, null, 2));
  if (d.newVersionNeeded) {
    console.error(`Listing changes that alter label rows since label set ${version}: cut a new version (pnpm labels:fetch, then pnpm labels:build).`);
    return 1;
  }
  console.log(`No listing changes to label rows since label set ${version}.`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  },
);
