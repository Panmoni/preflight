// Puts a frozen label set's SHA-256 on HCS. The message goes to the HCS outbox
// once per version and hash, as a policy_event: the set decides what the service blocks.
// The outbox worker posts it to the public topic. A restart, or a second
// instance, finds the row and queues nothing more.

import type { HederaNetwork } from "../config.js";
import type { Db } from "../db.js";
import type { SetManifest } from "./set.js";

export function queueLabelSetHash(db: Db, network: HederaNetwork, m: SetManifest, at = new Date()): boolean {
  const message = {
    type: "preflight.label_set",
    version: 1,
    network,
    at: at.toISOString(),
    labelSetVersion: m.version,
    sha256: m.sha256,
    rows: m.rows,
    snapshot: m.snapshot,
    tiers: (m.counts as { tiers?: unknown }).tiers ?? null,
  };
  db.exec("BEGIN IMMEDIATE");
  try {
    const queued = db
      .prepare(
        "SELECT 1 FROM hcs_outbox WHERE kind = 'policy_event' AND json_extract(message_json, '$.type') = 'preflight.label_set' AND json_extract(message_json, '$.labelSetVersion') = ? AND json_extract(message_json, '$.sha256') = ?",
      )
      .get(m.version, m.sha256);
    if (!queued) db.prepare("INSERT INTO hcs_outbox (kind, message_json) VALUES ('policy_event', ?)").run(JSON.stringify(message));
    db.exec("COMMIT");
    return !queued;
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw err;
  }
}
