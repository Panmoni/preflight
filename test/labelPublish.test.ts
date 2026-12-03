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
    expect(queueLabelSetHash(db, "0.0.5005", "hedera:mainnet", manifest, at)).toBe(true);
    expect(queueLabelSetHash(db, "0.0.5005", "hedera:mainnet", manifest, at)).toBe(false);
    const rows = db.prepare("SELECT topic_id, message_json FROM hcs_outbox").all() as Array<{ topic_id: string; message_json: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.topic_id).toBe("0.0.5005");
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

  it("queues with an empty topic until HCS_TOPIC_ID is set, and queues a new version's hash", () => {
    const db = openDb(":memory:");
    queueLabelSetHash(db, null, "hedera:testnet", manifest);
    expect(queueLabelSetHash(db, null, "hedera:testnet", { ...manifest, version: "v2", sha256: "b".repeat(64) })).toBe(true);
    expect(db.prepare("SELECT topic_id FROM hcs_outbox").all()).toEqual([{ topic_id: "" }, { topic_id: "" }]);
  });
});
