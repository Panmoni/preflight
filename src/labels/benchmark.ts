// Self-benchmark: grade the address check against its own frozen label set.
//
// Every address in the set goes through the check. A tier 1-3 address is caught
// when the verdict is block; a tier 4 (must-pass) address raises a false alert
// when the verdict is anything but allow. This measures whether the check applies
// the evidence it holds, not how much unlisted risk it would find.
//
// Each share carries a 95% lower bound (Wilson score, z^2 = 3.84). With a perfect
// score on n addresses that bound is n / (n + 3.84), so a group under 30 is
// reported but marked too small to judge.

import type { HederaNetwork } from "../config.js";
import type { Verdict } from "../checks/tokenRules.js";
import type { LabelRow } from "./set.js";

export const Z2 = 3.84;
export const MIN_JUDGED = 30;

export type GroupName = "tier 1" | "tier 2" | "tier 3" | "tiers 1-3" | "tier 4";

export interface GroupResult {
  group: GroupName;
  /** The verdict that counts as a pass: block for tiers 1-3, allow for tier 4. */
  expected: Verdict;
  /** Distinct addresses in the group. */
  n: number;
  passed: number;
  /** Addresses whose verdict was not the expected one, with the verdict given. */
  misses: Array<{ address: string; verdict: Verdict }>;
  /** passed / n; null for an empty group. */
  share: number | null;
  /** 95% lower bound on the share; null for an empty group. */
  lowerBound95: number | null;
  /** False when n < MIN_JUDGED: reported, but too small to judge. */
  judged: boolean;
}

/** Wilson score lower bound at z^2 = 3.84; equals n / (n + 3.84) when passed = n. */
export function lowerBound95(passed: number, n: number): number | null {
  if (n === 0) return null;
  const p = passed / n;
  const centre = p + Z2 / (2 * n);
  const spread = Math.sqrt(Z2 * (p * (1 - p) / n + Z2 / (4 * n * n)));
  return Math.max(0, (centre - spread) / (1 + Z2 / n));
}

/** The address the check is asked about: a bare 0x address, or 0.0.N for a row on this network. */
function askFor(address: string, network: HederaNetwork): string | null {
  if (address.startsWith("0x")) return address;
  const prefix = `${network}:`;
  return address.startsWith(prefix) ? address.slice(prefix.length) : null;
}

/**
 * Runs every in-network address of the set through the check, one at a time.
 * An address sits in the group of its strongest tier. A check that throws fails
 * the run: a benchmark with unread addresses is not published.
 */
export async function runBenchmark(
  rows: LabelRow[],
  network: HederaNetwork,
  check: (address: string) => Promise<Verdict>,
): Promise<GroupResult[]> {
  const strongest = new Map<string, number>();
  for (const r of rows) {
    const address = askFor(r.address, network);
    if (address === null || r.tier === 5) continue;
    strongest.set(address, Math.min(r.tier, strongest.get(address) ?? r.tier));
  }

  const verdicts = new Map<string, Verdict>();
  for (const address of strongest.keys()) {
    try {
      verdicts.set(address, await check(address));
    } catch (err) {
      throw new Error(`benchmark: the check failed for ${address}: ${String(err)}`);
    }
  }

  const group = (name: GroupName, tiers: number[], expected: Verdict): GroupResult => {
    const members = [...strongest].filter(([, t]) => tiers.includes(t)).map(([a]) => a).sort();
    const misses = members.flatMap((address) => {
      const verdict = verdicts.get(address)!;
      return verdict === expected ? [] : [{ address, verdict }];
    });
    const n = members.length;
    const passed = n - misses.length;
    return { group: name, expected, n, passed, misses, share: n === 0 ? null : passed / n, lowerBound95: lowerBound95(passed, n), judged: n >= MIN_JUDGED };
  };

  return [
    group("tier 1", [1], "block"),
    group("tier 2", [2], "block"),
    group("tier 3", [3], "block"),
    group("tiers 1-3", [1, 2, 3], "block"),
    group("tier 4", [4], "allow"),
  ];
}

const pct = (x: number | null) => (x === null ? "–" : `${(x * 100).toFixed(1)}%`);

/** The results as the README table. */
export function toMarkdown(groups: GroupResult[]): string {
  const lines = [
    "| Group | Pass means | Addresses | Passed | Share | 95% lower bound | Judged |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const g of groups) {
    const judged = g.n === 0 ? "no addresses" : g.judged ? "yes" : "too small to judge";
    lines.push(`| ${g.group} | ${g.expected} | ${g.n} | ${g.passed} | ${pct(g.share)} | ${pct(g.lowerBound95)} | ${judged} |`);
  }
  return lines.join("\n") + "\n";
}
