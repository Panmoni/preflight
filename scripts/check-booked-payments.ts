// Read-only check of one live database for revenue booked on another transaction's word.
//
//   pnpm payments:check-booked [database-path]    # default: DATABASE_PATH, as the service
//
// Lists every ledger row with dedupe key payment:<id> whose tx_id does not name the
// payment's own transaction (rows booked before PAN-580 checked the settle). Opens the
// database read-only, so it is safe against a running service. Exits 0 when there are
// none, 1 when it finds any, 2 when it cannot run.

import { DatabaseSync } from "node:sqlite";
import { findMisbookedRevenue } from "../src/payments.js";

const path = process.argv[2] ?? process.env.DATABASE_PATH ?? "./data/preflight.sqlite";
if (path === "" || path === ":memory:") {
  console.error("usage: pnpm payments:check-booked <database-path> (or set DATABASE_PATH)");
  process.exit(2);
}

let found;
try {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    found = findMisbookedRevenue(db);
  } finally {
    db.close();
  }
} catch (err) {
  console.error(`Could not read ${path}: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
}

for (const row of found) console.log(JSON.stringify(row));
console.log(found.length === 0 ? `OK: every payment revenue row in ${path} names its own transaction.` : `FOUND ${found.length} revenue row(s) naming another transaction.`);
process.exit(found.length === 0 ? 0 : 1);
