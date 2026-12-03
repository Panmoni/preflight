// Build or verify a frozen label set.
//
//   pnpm labels:fetch [snapshot]          download every source into labels/snapshots/<snapshot>
//                                         (default: today's UTC date); the only networked step
//   pnpm labels:build <version> <snapshot>
//                                         build labels/sets/<version> offline from the snapshot.
//                                         A version that exists is only compared: exit 0 when it
//                                         rebuilds to its frozen SHA-256, exit 1 when it does not.
//
// A frozen version is never edited. New listings mean a new snapshot and a new version.

import { resolve } from "node:path";
import { buildVersion, fetchSnapshot } from "../src/labels/snapshot.js";

const labelsDir = resolve(process.env.LABELS_DIR ?? "labels");
const [mode, ...args] = process.argv.slice(2);

async function main(): Promise<number> {
  if (mode === "--fetch") {
    const name = args[0] ?? new Date().toISOString().slice(0, 10);
    const manifest = await fetchSnapshot(labelsDir, name, { log: (l) => console.error(l) });
    console.log(JSON.stringify(manifest, null, 2));
    console.log(`snapshot ${name} written; now run: pnpm labels:build <version> ${name}`);
    return 0;
  }
  const [version, snapshot] = [mode, args[0]];
  if (!version || !snapshot || version.startsWith("-")) {
    console.error("usage: build-set --fetch [snapshot] | build-set <version> <snapshot>");
    return 2;
  }
  const r = await buildVersion(labelsDir, version, snapshot);
  console.log(JSON.stringify(r.manifest, null, 2));
  if (r.status === "written") console.log(`label set ${version} written: sha256 ${r.manifest.sha256}`);
  if (r.status === "same") console.log(`label set ${version} rebuilds offline to its frozen sha256 ${r.manifest.sha256}`);
  if (r.status === "differs") {
    console.error(`label set ${version} is frozen at sha256 ${r.frozen.sha256} from snapshot ${r.frozen.snapshot}; this build gives ${r.manifest.sha256}. Cut a new version instead.`);
    return 1;
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
