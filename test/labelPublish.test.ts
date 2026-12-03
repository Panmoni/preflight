import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { queueLabelSetHash } from "../src/labels/publish.js";
import type { SetManifest } from "../src/labels/set.js";

const manifest: SetManifest = {
  version: "v1",
  sha256: "a".repeat(64),
  rows: 3,
  snapshot: "2026-12-03",
  counts: { tiers: { "1": 2, "2": 0, "3": 0, "4": 1, "5": 0 } },
};

describe("queueLabelSetHash", () => {
  it("queues the set's hash for HCS once, however often the service starts", () => {
    const db = openDb(":memory:");
    const at = new Date("2026-12-03T21:00:00Z");
    expect(queueLabelSetHash(db, "hedera:mainnet", manifest, at)).toBe(true);
    expect(queueLabelSetHash(db, "hedera:mainnet", manifest, at)).toBe(false);
    const rows = db.prepare("SELECT kind, hcs_posted, message_json FROM hcs_outbox").all() as Array<{ kind: string; hcs_posted: number; message_json: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "policy_event", hcs_posted: 0 });
    expect(JSON.parse(rows[0]!.message_json)).toEqual({
      type: "preflight.label_set",
      version: 1,
      network: "hedera:mainnet",
      at: "2026-12-03T21:00:00.000Z",
      labelSetVersion: "v1",
      sha256: "a".repeat(64),
      rows: 3,
      snapshot: "2026-12-03",
      tiers: { "1": 2, "2": 0, "3": 0, "4": 1, "5": 0 },
    });
  });

  it("queues a new version's hash alongside the old one", () => {
    const db = openDb(":memory:");
    queueLabelSetHash(db, "hedera:testnet", manifest);
    expect(queueLabelSetHash(db, "hedera:testnet", { ...manifest, version: "v2", sha256: "b".repeat(64) })).toBe(true);
    expect(db.prepare("SELECT json_extract(message_json, '$.labelSetVersion') AS v FROM hcs_outbox ORDER BY id").all()).toEqual([{ v: "v1" }, { v: "v2" }]);
  });

  it("announces a new version even when its set.csv has the same hash as an earlier one", () => {
    const db = openDb(":memory:");
    queueLabelSetHash(db, "hedera:mainnet", manifest);
    expect(queueLabelSetHash(db, "hedera:mainnet", { ...manifest, version: "v2" })).toBe(true);
  });
});
