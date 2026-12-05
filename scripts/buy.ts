// One x402 data purchase from the agent's own account, booked in the agent's ledger (R4).
//
//   pnpm buy                          # hbar402 token-snapshot of testnet USDC
//   pnpm buy token-snapshot 0.0.5001  # hbar402 token-snapshot of another token
//
// The service makes these purchases itself on Standard token checks (PAN-592); this script
// is for testing a seller by hand.
//
// Needs PREFLIGHT_ACCOUNT_ID and PREFLIGHT_PRIVATE_KEY for the agent's account, with
// USDC associated and funded, and the same DATABASE_PATH the service uses. Debits the
// hourly spend cap like any other buy. Exits 0 and prints the HashScan link once the
// purchase settles and is booked; exits 1 otherwise, naming any transaction that may
// have settled without a cost row.

import type { PrivateKey } from "@x402/hedera";
import { createAgentPaymentClient, createBuyer, PurchaseError } from "../src/buyer.js";
import { type Config, loadConfig } from "../src/config.js";
import { assertDbNetwork, openDb } from "../src/db.js";
import { assertHcsKeysNotPayingKey, assertSigningKeyNotPayingKey, parsePrivateKey } from "../src/hederaKey.js";
import { DATA_PRODUCTS } from "../src/sellers.js";
import { createSpendCap } from "../src/spendCap.js";

const [name = "token-snapshot", subject = "0.0.429274"] = process.argv.slice(2);
const product = DATA_PRODUCTS.find((p) => p.id === `hbar402:${name}` || p.id === name);
if (!product) {
  console.error(`Unknown product "${name}". Known: ${DATA_PRODUCTS.map((p) => p.id).join(", ")}`);
  process.exit(1);
}

function setup(): { config: Config; key: PrivateKey } {
  const config = loadConfig();
  const keyText = process.env.PREFLIGHT_PRIVATE_KEY;
  if (!keyText) throw new Error("Set PREFLIGHT_PRIVATE_KEY to the agent account's key (see env.example).");
  const key = parsePrivateKey("PREFLIGHT_PRIVATE_KEY", keyText);
  assertHcsKeysNotPayingKey(key);
  assertSigningKeyNotPayingKey(key);
  return { config, key };
}

let config: Config;
let key: PrivateKey;
try {
  ({ config, key } = setup());
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const db = openDb(config.databasePath);
assertDbNetwork(db, config.network);
const buyer = createBuyer({
  db,
  spendCap: createSpendCap(db, config.spendCapUsdMicroPerHour),
  network: config.network,
  payer: config.payTo,
  http: createAgentPaymentClient(config.network, config.payTo, key, config.maxPurchaseUsdMicro),
  maxPurchaseUsdMicro: config.maxPurchaseUsdMicro,
});

try {
  const p = await buyer.buy(product, subject);
  console.log("Data:", JSON.stringify(p.data).slice(0, 500));
  console.log(`Cost: ${p.costUsdMicro} micro-USD`);
  console.log(`Transaction: ${p.txId}`);
  console.log(`HashScan: ${p.hashscanUrl}`);
  if (!p.booked) {
    console.error("The cost is NOT booked. Check the transaction on HashScan and book it by hand if it settled.");
    process.exitCode = 1;
  }
} catch (err) {
  console.error(`Purchase failed: ${err instanceof Error ? err.message : String(err)}`);
  if (err instanceof PurchaseError && err.txId) {
    console.error(`A payment was sent as ${err.txId}; it is ${err.booked ? "booked" : "NOT booked"}. Check it on HashScan.`);
  }
  process.exitCode = 1;
} finally {
  db.close();
}
