import { describe, expect, it } from "vitest";
import { createAddressCheck } from "../src/checks/address.js";
import { lowerBound95, MIN_JUDGED, runBenchmark, toMarkdown, type CheckAnswer } from "../src/labels/benchmark.js";
import { labelSetFromRows, type LabelRow } from "../src/labels/set.js";
import type { AccountReading } from "../src/mirrorNode.js";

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

const blocked: CheckAnswer = { verdict: "block", labelTiers: [1] };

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
  it("counts a label-backed tier 1-3 block as caught and a tier 4 non-allow as a false alert", async () => {
    const rows = [row(evm(1), 1), row(evm(2), 1), row(evm(3), 1), row("hedera:mainnet:0.0.98", 4), row("hedera:mainnet:0.0.800", 4)];
    const answers: Record<string, CheckAnswer> = {
      [evm(1)]: blocked,
      [evm(2)]: { verdict: "warn", labelTiers: [1] },
      // Blocked by another rule while the label went unmatched: not credited to the set.
      [evm(3)]: { verdict: "block", labelTiers: [] },
      "0.0.98": { verdict: "allow", labelTiers: [4] },
      "0.0.800": { verdict: "block", labelTiers: [4] },
    };
    const asked: string[] = [];
    const groups = await runBenchmark(rows, "hedera:mainnet", async (a) => {
      asked.push(a);
      return answers[a]!;
    });
    const by = Object.fromEntries(groups.map((g) => [g.group, g]));
    expect(asked.sort()).toEqual(["0.0.800", "0.0.98", evm(1), evm(2), evm(3)].sort());
    expect(by["tier 1"]).toMatchObject({
      n: 3,
      passed: 1,
      judged: false,
      misses: [
        { address: evm(2), verdict: "warn", labelTiers: [1] },
        { address: evm(3), verdict: "block", labelTiers: [] },
      ],
    });
    expect(by["tiers 1-3"]).toMatchObject({ n: 3, passed: 1, expected: "block" });
    expect(by["tier 2"]).toMatchObject({ n: 0, share: null, lowerBound95: null });
    expect(by["tier 4"]).toMatchObject({ n: 2, passed: 1, expected: "allow", misses: [{ address: "0.0.800", verdict: "block" }] });
  });

  it("checks each address once, in the group of its strongest tier, and skips other networks and tier 5 exposure", async () => {
    const rows = [
      row(evm(1), 1), row(evm(1), 1), row(evm(1), 4), row(evm(1), 5),
      row("hedera:testnet:0.0.5", 4),
      row(evm(3), 5),
      // Exposure on a must-pass account warns by design: not graded as a tier 4 false alert.
      row("hedera:mainnet:0.0.98", 4), row("hedera:mainnet:0.0.98", 5),
    ];
    const asked: string[] = [];
    const groups = await runBenchmark(rows, "hedera:mainnet", async (a) => {
      asked.push(a);
      return blocked;
    });
    expect(asked).toEqual([evm(1)]);
    expect(groups.find((g) => g.group === "tier 1")!.n).toBe(1);
    expect(groups.find((g) => g.group === "tier 4")!.n).toBe(0);
  });

  it(`judges a group only from ${MIN_JUDGED} addresses`, async () => {
    const rows = Array.from({ length: MIN_JUDGED }, (_, i) => row(evm(i + 1), 1));
    const groups = await runBenchmark(rows, "hedera:mainnet", async () => blocked);
    expect(groups.find((g) => g.group === "tier 1")).toMatchObject({ n: 30, judged: true, share: 1 });
    const fewer = await runBenchmark(rows.slice(1), "hedera:mainnet", async () => blocked);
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

describe("runBenchmark through the real address check", () => {
  it("blocks a tier 1 EVM address with no account on its label and allows a live tier 4 account", async () => {
    const now = Date.parse("2026-12-03T12:00:00Z");
    const rows = [row("0x098b716b8aaf21512996dc57eb0615e2383e2f96", 1), row("hedera:mainnet:0.0.800", 4)];
    const live: AccountReading = {
      account: { account: "0.0.800", evm_address: null, created_timestamp: "1568411616.000000000", deleted: false, key: { _type: "ED25519", key: "ab" } },
      isContract: false,
      activity: { timestamps: [`${(now - 3_600_000) / 1000}.000000000`], truncated: false },
      recent: [],
      sources: [],
    };
    const check = createAddressCheck({
      network: "hedera:mainnet",
      mirror: { readAccount: async (a) => (a === "0.0.800" ? live : null) },
      writers: [],
      labels: labelSetFromRows("v1", rows, "hedera:mainnet"),
      pastVerdicts: () => [],
      now: () => now,
    });
    const groups = await runBenchmark(rows, "hedera:mainnet", async (address) => {
      const out = await check({ address, tier: "quick" });
      if (out.kind !== "result") throw new Error(out.kind);
      return { verdict: out.result.verdict, labelTiers: out.result.labels.map((l) => l.tier) };
    });
    expect(groups.find((g) => g.group === "tier 1")).toMatchObject({ n: 1, passed: 1 });
    expect(groups.find((g) => g.group === "tier 4")).toMatchObject({ n: 1, passed: 1 });
  });
});

describe("toMarkdown", () => {
  it("marks small and empty groups", async () => {
    const groups = await runBenchmark([row("hedera:mainnet:0.0.98", 4)], "hedera:mainnet", async () => ({ verdict: "allow", labelTiers: [4] }));
    const md = toMarkdown(groups);
    expect(md).toContain("| tier 4 | allow | 1 | 1 | 100.0% | 20.7% | too small to judge |");
    expect(md).toContain("| tier 2 | block | 0 | 0 | – | – | no addresses |");
  });
});
