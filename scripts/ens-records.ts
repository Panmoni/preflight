// Print the text records for Preflight's ENS name, or check that they are live.
//
//   pnpm ens:records           # prints each record to set on ENS_NAME
//   pnpm ens:records --check   # reads each one back through the Universal Resolver
//
// Register the name and set the records in the ENS app on Sepolia
// (https://sepolia.app.ens.domains), signed by your own wallet: this script holds no
// key and sends no transaction. It reads the same env as the service, so the
// records always match the agent card. Set ERC8004_AGENT_ID first to include the
// ENSIP-25 record. --check reads Sepolia through ENS_SEPOLIA_RPC_URL, apart from the
// service's ENS_RPC_URL, which usually points at mainnet for counterparty lookups.

import { httpsUrl, loadConfig } from "../src/config.js";
import { resolveText } from "../src/ens.js";
import { ensTextRecords } from "../src/identity.js";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

let config;
try {
  config = loadConfig();
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
const name = config.ensName ?? fail("Set ENS_NAME to Preflight's ENS name, e.g. preflight.eth (see env.example).");
if (!/^https:\/\//.test(config.publicBaseUrl)) fail(`Set PUBLIC_BASE_URL to the public https origin first; the records would point at ${config.publicBaseUrl}.`);

const records = ensTextRecords(config);
if (config.erc8004AgentId === null) console.log("# ERC8004_AGENT_ID is unset: the ENSIP-25 record is left out. Register first (pnpm identity:register --send).");

if (!process.argv.includes("--check")) {
  console.log(`# Text records for ${name}. Set each in the ENS app: ${name} > Records > Edit > Add record.`);
  for (const r of records) console.log(`${r.key}\t${r.value}`);
  process.exit(0);
}

const rpcUrl = process.env.ENS_SEPOLIA_RPC_URL?.trim() || fail("Set ENS_SEPOLIA_RPC_URL to a Sepolia JSON-RPC URL to check the records.");
try {
  httpsUrl("ENS_SEPOLIA_RPC_URL", rpcUrl, "a value not shown here (it may hold an API key)");
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}

let wrong = 0;
for (const r of records) {
  let live: string | null;
  try {
    live = await resolveText(rpcUrl, name, r.key);
  } catch (err) {
    fail(`Could not read ${r.key}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (live === null) fail(`${name} has no resolver on Sepolia: register it and set a resolver first.`);
  const ok = live === r.value;
  if (!ok) wrong++;
  console.log(`${ok ? "ok  " : "DIFF"} ${r.key}\n     want ${r.value}\n     live ${JSON.stringify(live)}`);
}
if (wrong > 0) fail(`${wrong} of ${records.length} records differ: fix them in the ENS app and run --check again.`);
console.log(`All ${records.length} records on ${name} match the agent card.`);
