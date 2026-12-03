import { describe, expect, it } from "vitest";
import { lowerBound95, MIN_JUDGED, runBenchmark, toMarkdown } from "../src/labels/benchmark.js";
import type { LabelRow } from "../src/labels/set.js";
import type { Verdict } from "../src/checks/tokenRules.js";

const row = (address: string, tier: LabelRow["tier"]): LabelRow => ({
  address,
  label: tier === 4 ? "must-pass" : "sanctioned",
  category: "",
  tier,
  source: "test",
  sourceUrl: "",
  sourceDate: "2026-12-03",
  onchainVerified: false,
});

const evm = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

describe("lowerBound95", () => {
  it("is n / (n + 3.84) for a perfect score", () => {
    for (const n of [1, 9, 30, 134]) expect(lowerBound95(n, n)).toBeCloseTo(n / (n + 3.84), 12);
  });

  it("is null for an empty group and zero for no passes", () => {
    expect(lowerBound95(0, 0)).toBeNull();
    expect(lowerBound95(0, 5)).toBeCloseTo(0, 12);
  });

  it("falls with misses", () => {
    expect(lowerBound95(29, 30)!).toBeLessThan(lowerBound95(30, 30)!);
    expect(lowerBound95(29, 30)!).toBeCloseTo(0.8333, 3);
  });
});

describe("runBenchmark", () => {
  it("counts a tier 1-3 block as caught and a tier 4 non-allow as a false alert", async () => {
    const rows = [row(evm(1), 1), row(evm(2), 1), row("hedera:mainnet:0.0.98", 4), row("hedera:mainnet:0.0.800", 4)];
    const verdicts: Record<string, Verdict> = { [evm(1)]: "block", [evm(2)]: "warn", "0.0.98": "allow", "0.0.800": "block" };
    const asked: string[] = [];
    const groups = await runBenchmark(rows, "hedera:mainnet", async (a) => {
      asked.push(a);
      return verdicts[a]!;
    });
    const by = Object.fromEntries(groups.map((g) => [g.group, g]));
    expect(asked.sort()).toEqual(["0.0.800", "0.0.98", evm(1), evm(2)].sort());
    expect(by["tier 1"]).toMatchObject({ n: 2, passed: 1, share: 0.5, judged: false, misses: [{ address: evm(2), verdict: "warn" }] });
    expect(by["tiers 1-3"]).toMatchObject({ n: 2, passed: 1, expected: "block" });
    expect(by["tier 2"]).toMatchObject({ n: 0, share: null, lowerBound95: null });
    expect(by["tier 4"]).toMatchObject({ n: 2, passed: 1, expected: "allow", misses: [{ address: "0.0.800", verdict: "block" }] });
  });

  it("checks each address once, in the group of its strongest tier, and skips other networks and tier 5", async () => {
    const rows = [row(evm(1), 1), row(evm(1), 1), row(evm(1), 4), row("hedera:testnet:0.0.5", 4), row(evm(3), 5)];
    const asked: string[] = [];
    const groups = await runBenchmark(rows, "hedera:mainnet", async (a) => {
      asked.push(a);
      return "block";
    });
    expect(asked).toEqual([evm(1)]);
    expect(groups.find((g) => g.group === "tier 1")!.n).toBe(1);
    expect(groups.find((g) => g.group === "tier 4")!.n).toBe(0);
  });

  it(`judges a group only from ${MIN_JUDGED} addresses`, async () => {
    const rows = Array.from({ length: MIN_JUDGED }, (_, i) => row(evm(i + 1), 1));
    const groups = await runBenchmark(rows, "hedera:mainnet", async () => "block");
    expect(groups.find((g) => g.group === "tier 1")).toMatchObject({ n: 30, judged: true, share: 1 });
    const fewer = await runBenchmark(rows.slice(1), "hedera:mainnet", async () => "block");
    expect(fewer.find((g) => g.group === "tier 1")!.judged).toBe(false);
  });

  it("fails the run, naming the address, when a check throws", async () => {
    await expect(
      runBenchmark([row(evm(7), 1)], "hedera:mainnet", async () => {
        throw new Error("mirror node returned 503");
      }),
    ).rejects.toThrow(`${evm(7)}: Error: mirror node returned 503`);
  });
});

describe("toMarkdown", () => {
  it("marks small and empty groups", async () => {
    const groups = await runBenchmark([row("hedera:mainnet:0.0.98", 4)], "hedera:mainnet", async () => "allow");
    const md = toMarkdown(groups);
    expect(md).toContain("| tier 4 | allow | 1 | 1 | 100.0% | 20.7% | too small to judge |");
    expect(md).toContain("| tier 2 | block | 0 | 0 | – | – | no addresses |");
  });
});
