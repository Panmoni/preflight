// Self-benchmark the address check against a frozen label set (plan R22).
//
//   pnpm labels:benchmark [version]     default: the current label set
//
// Runs every address in the set through the Quick address check on Hedera
// mainnet, the network its account rows were verified on, reading the public
// mirror node. Writes labels/benchmarks/<version>.json and prints the README
// table. Any failed read fails the run, so no partial result is written.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createAddressCheck } from "../src/checks/address.js";
import type { HederaNetwork } from "../src/config.js";
import { runBenchmark, toMarkdown } from "../src/labels/benchmark.js";
import { CURRENT_LABEL_SET, loadLabelSet } from "../src/labels/set.js";
import { createMirrorNode, DEFAULT_MIRROR_URLS } from "../src/mirrorNode.js";

const NETWORK: HederaNetwork = "hedera:mainnet";
// The service reads with a 4 s timeout. The benchmark grades verdicts, not latency, so a busy
// system account (0.0.98 has years of fee transfers) gets longer to answer.
const READ_TIMEOUT_MS = 30_000;
const labelsDir = resolve(process.env.LABELS_DIR ?? "labels");
const version = process.argv[2] ?? CURRENT_LABEL_SET;

async function main(): Promise<void> {
  const { set, manifest, rows } = loadLabelSet(labelsDir, version, NETWORK);
  const mirrorUrl = DEFAULT_MIRROR_URLS[NETWORK];
  // Quick tier: rules only, no LLM. Past verdicts are left out so one run cannot feed the next.
  const check = createAddressCheck({ network: NETWORK, mirror: createMirrorNode(mirrorUrl, fetch, READ_TIMEOUT_MS), writers: [], labels: set, pastVerdicts: () => [] });

  let done = 0;
  const groups = await runBenchmark(rows, NETWORK, async (address) => {
    const outcome = await check({ address, tier: "quick" });
    if (outcome.kind !== "result") throw new Error(`no result (${outcome.kind})`);
    if (++done % 25 === 0) console.error(`${done} addresses checked`);
    return outcome.result.verdict;
  });

  const out = { version, sha256: manifest.sha256, network: NETWORK, mirrorUrl, ranAt: new Date().toISOString(), groups };
  const dir = join(labelsDir, "benchmarks");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${version}.json`), JSON.stringify(out, null, 2) + "\n");
  console.log(`Label set ${version} (${manifest.sha256.slice(0, 12)}…), ${NETWORK}, ${out.ranAt}\n`);
  console.log(toMarkdown(groups));
}

main().catch((err) => {
  console.error(String(err));
  process.exit(1);
});
