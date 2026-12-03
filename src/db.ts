// SQLite storage. One writer process, so node:sqlite's synchronous API is enough.
// USD amounts are integer micro-USD (1 USD = 1_000_000) so sums and caps stay exact.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { HederaNetwork } from "./config.js";

/**
 * The topic message for one ledger row, as SQL over the row alias. `key` is the row's
 * dedupe key: unique for good, unlike `id`, which restarts if the database is rebuilt.
 */
const ledgerMessage = (row: string) => `json_object(
    'type', 'preflight.ledger', 'v', 1, 'key', ${row}.dedupe_key, 'id', ${row}.id, 'at', ${row}.created_at,
    'kind', ${row}.kind, 'direction', ${row}.direction, 'counterparty', ${row}.counterparty,
    'amount', ${row}.amount_atomic, 'asset', ${row}.asset, 'usdMicro', ${row}.usd_micro, 'purpose', ${row}.purpose,
    'txId', ${row}.tx_id, 'evidence', json(${row}.evidence_json))`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ledger (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  -- The Hedera network the row belongs to. No default: every write names it.
  network         TEXT    NOT NULL CHECK (network IN ('hedera:testnet', 'hedera:mainnet')),
  -- Four kinds, kept apart so builder-funded revenue never counts as outside revenue.
  kind            TEXT    NOT NULL CHECK (kind IN ('revenue_external', 'revenue_builder', 'cost', 'internal_transfer')),
  direction       TEXT    NOT NULL CHECK (direction IN ('in', 'out')),
  counterparty    TEXT    NOT NULL,
  amount_atomic   TEXT    NOT NULL,
  asset           TEXT    NOT NULL,
  usd_micro       INTEGER NOT NULL CHECK (usd_micro >= 0),
  purpose         TEXT    NOT NULL,
  tx_id           TEXT,
  evidence_json   TEXT    NOT NULL DEFAULT '{}',
  -- Set on rows that must be written once only (one per settled payment, one per hosting day).
  dedupe_key      TEXT    UNIQUE,
  -- Revenue comes in and costs go out; an internal transfer may go either way.
  CHECK (kind = 'internal_transfer' OR direction = CASE kind WHEN 'cost' THEN 'out' ELSE 'in' END)
);
CREATE INDEX IF NOT EXISTS ledger_created ON ledger (created_at, id);

-- One row per x402 payment. The primary key is the payment's Hedera transaction ID,
-- claimed before any work. payload_sha256 pins the exact signed payment: the
-- transaction ID alone is not secret, so a cached result is served only to a
-- byte-identical replay of the same request.
CREATE TABLE IF NOT EXISTS consumed_payments (
  payment_id            TEXT PRIMARY KEY,
  payload_sha256        TEXT NOT NULL,
  request_sha256        TEXT NOT NULL,
  payer                 TEXT NOT NULL,
  route                 TEXT NOT NULL,
  network               TEXT NOT NULL,
  asset                 TEXT NOT NULL,
  amount_atomic         TEXT NOT NULL,
  status                TEXT NOT NULL CHECK (status IN ('claimed', 'worked', 'settled', 'settle_failed', 'released')),
  result_json           TEXT,
  settle_response_json  TEXT,
  settle_tx             TEXT,
  settle_error          TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS consumed_payments_payer ON consumed_payments (payer);

-- Append-only history: one row per consumed_payments transition, written in the
-- same transaction as the status change.
CREATE TABLE IF NOT EXISTS payment_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id   TEXT NOT NULL,
  from_status  TEXT,
  to_status    TEXT NOT NULL,
  reason       TEXT,
  detail_json  TEXT NOT NULL DEFAULT '{}',
  at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS payment_events_payment ON payment_events (payment_id);

-- Messages waiting to go to the public HCS topic, posted strictly in id order. attempts
-- counts failed posts of a row; the topic and sequence number are set when it posts.
CREATE TABLE IF NOT EXISTS hcs_outbox (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  kind             TEXT    NOT NULL CHECK (kind IN ('ledger_row', 'receipt_root', 'policy_event', 'gap_notice')),
  message_json     TEXT    NOT NULL,
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  hcs_posted       INTEGER NOT NULL DEFAULT 0 CHECK (hcs_posted IN (0, 1)),
  attempts         INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  first_failed_at  TEXT,
  last_attempt_at  TEXT,
  last_error       TEXT,
  posted_at        TEXT,
  topic_id         TEXT,
  sequence_number  INTEGER,
  transaction_id   TEXT,
  CHECK (hcs_posted = 0 OR (topic_id IS NOT NULL AND sequence_number IS NOT NULL AND posted_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS hcs_outbox_unposted ON hcs_outbox (id) WHERE hcs_posted = 0;

-- Every ledger row goes to the public topic. A trigger queues it in the same
-- transaction as the insert, so no write path can book a row and skip the topic.
CREATE TRIGGER IF NOT EXISTS ledger_to_hcs AFTER INSERT ON ledger BEGIN
  INSERT INTO hcs_outbox (kind, message_json) VALUES ('ledger_row', ${ledgerMessage("NEW")});
END;

-- One Merkle batch of check receipts. Its root goes out as one outbox message.
CREATE TABLE IF NOT EXISTS receipt_batches (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  root        TEXT    NOT NULL,
  leaf_count  INTEGER NOT NULL CHECK (leaf_count > 0),
  outbox_id   INTEGER NOT NULL UNIQUE REFERENCES hcs_outbox (id),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- The receipt for each paid check result. It joins a batch only once its payment
-- settles, so an unpaid result is never published. One per payment: a released
-- payment that is retried replaces its unbatched receipt.
CREATE TABLE IF NOT EXISTS receipts (
  check_id    TEXT    PRIMARY KEY,
  payment_id  TEXT    NOT NULL UNIQUE,
  check_hash  TEXT    NOT NULL CHECK (length(check_hash) = 64),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  batch_id    INTEGER REFERENCES receipt_batches (id),
  leaf_index  INTEGER,
  CHECK ((batch_id IS NULL) = (leaf_index IS NULL)),
  UNIQUE (batch_id, leaf_index)
);
CREATE INDEX IF NOT EXISTS receipts_unbatched ON receipts (created_at) WHERE batch_id IS NULL;

-- Hourly spend cap. The CHECK makes an over-cap debit fail inside its transaction.
CREATE TABLE IF NOT EXISTS spend_cap (
  window_start     TEXT    PRIMARY KEY,
  cap_usd_micro    INTEGER NOT NULL CHECK (cap_usd_micro >= 0),
  spent_usd_micro  INTEGER NOT NULL DEFAULT 0 CHECK (spent_usd_micro >= 0 AND spent_usd_micro <= cap_usd_micro)
);

-- Append-only history of the adaptive policy: one row per mode or price change, written in
-- the same transaction as its HCS outbox message. The latest row is the current state.
CREATE TABLE IF NOT EXISTS policy_events (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  at              TEXT    NOT NULL,
  mode            TEXT    NOT NULL CHECK (mode IN ('healthy', 'lean', 'survival', 'hibernate')),
  previous_mode   TEXT    CHECK (previous_mode IN ('healthy', 'lean', 'survival', 'hibernate')),
  -- When the current mode began; the 15-minute hold counts from here, across restarts.
  mode_since      TEXT    NOT NULL,
  demand_pricing  INTEGER NOT NULL CHECK (demand_pricing IN (0, 1)),
  prices_json     TEXT    NOT NULL,
  reason          TEXT    NOT NULL,
  -- The full message sent to HCS.
  detail_json     TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS verdict_cache (
  cache_key          TEXT PRIMARY KEY,
  check_type         TEXT NOT NULL,
  subject            TEXT NOT NULL,
  label_set_version  TEXT,
  verdict_json       TEXT NOT NULL,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at         TEXT NOT NULL
);
`;

export type Db = DatabaseSync;

/** Bump on any schema change, and teach openDb to upgrade from the version before. */
export const SCHEMA_VERSION = 5;

export function openDb(path: string): Db {
  if (path === "") throw new Error("Database path is empty; give a file path or :memory:");
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    // Read the version under the write lock, so two processes opening an old database
    // never both run its upgrade. Closing the handle on any failure rolls back.
    db.exec("BEGIN IMMEDIATE");
    const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    const hasTables = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").get() !== undefined;
    if (hasTables && version >= 2 && version < SCHEMA_VERSION) {
      // Version 5 tags each ledger row with its network. Mainnet first launches with it
      // (PAN-552), so every existing row is testnet; the default only fills those rows, and
      // new writes always name their network. Versions 2 and 3 also take the version 4 step: it adds
      // tables and rebuilds the outbox, which nothing posted before it, moving its waiting
      // policy messages across and queueing every ledger row for the topic in id order.
      // All of it runs in one transaction.
      const rebuildOutbox = version < 4;
      const steps = ["ALTER TABLE ledger ADD COLUMN network TEXT NOT NULL DEFAULT 'hedera:testnet' CHECK (network IN ('hedera:testnet', 'hedera:mainnet'));"];
      if (rebuildOutbox) steps.push("ALTER TABLE hcs_outbox RENAME TO hcs_outbox_old;");
      steps.push(SCHEMA);
      if (rebuildOutbox) {
        steps.push(
          "INSERT INTO hcs_outbox (kind, message_json) SELECT 'policy_event', message_json FROM hcs_outbox_old ORDER BY id;",
          `INSERT INTO hcs_outbox (kind, message_json) SELECT 'ledger_row', ${ledgerMessage("l")} FROM ledger l ORDER BY l.id;`,
          "DROP TABLE hcs_outbox_old;",
        );
      }
      db.exec(`${steps.join("\n")} PRAGMA user_version = ${SCHEMA_VERSION}; COMMIT;`);
      return db;
    }
    if (hasTables && version !== SCHEMA_VERSION) {
      throw new Error(`Database ${path} has schema version ${version}, this build needs ${SCHEMA_VERSION}`);
    }
    db.exec(`${SCHEMA} PRAGMA user_version = ${SCHEMA_VERSION}; COMMIT;`);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

/**
 * Refuses a database that holds another network's rows. Each network runs as its own
 * process with its own DATABASE_PATH, so its books, spend cap and payments stay apart.
 */
export function assertDbNetwork(db: Db, network: HederaNetwork): void {
  for (const table of ["ledger", "consumed_payments"] as const) {
    const other = db.prepare(`SELECT network FROM ${table} WHERE network <> ? LIMIT 1`).get(network) as { network: string } | undefined;
    if (other !== undefined) {
      throw new Error(
        `Database holds ${other.network} rows in ${table}, but this process runs on ${network}; give each network its own DATABASE_PATH`,
      );
    }
  }
}
