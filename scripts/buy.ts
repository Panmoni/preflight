// One x402 data purchase from the agent's own account, booked in the agent's ledger (R4).
//
//   pnpm buy                          # hbar402 token-snapshot of testnet USDC
//   pnpm buy whale-watch 0.0.5864587  # hbar402 whale-watch of an account
//
// Needs PREFLIGHT_ACCOUNT_ID and PREFLIGHT_PRIVATE_KEY for the agent's account, with
// USDC associated and funded, and the same DATABASE_PATH the service uses. Debits the
// hourly spend cap like any other buy. Exits 0 and prints the HashScan link once the
// purchase settles and is booked; exits 1 otherwise.

import { createAgentPaymentClient, createBuyer } from "../src/buyer.js";
import { loadConfig } from "../src/config.js";
import { openDb } from "../src/db.js";
import { parsePrivateKey } from "../src/hederaKey.js";
import { DATA_PRODUCTS } from "../src/sellers.js";
import { createSpendCap } from "../src/spendCap.js";

const [name = "token-snapshot", subject = "0.0.429274"] = process.argv.slice(2);
const product = DATA_PRODUCTS.find((p) => p.id === `hbar402:${name}` || p.id === name);
if (!product) {
  console.error(`Unknown product "${name}". Known: ${DATA_PRODUCTS.map((p) => p.id).join(", ")}`);
  process.exit(1);
}

let config, key;
try {
  config = loadConfig();
  const keyText = process.env.PREFLIGHT_PRIVATE_KEY;
  if (!keyText) throw new Error("Set PREFLIGHT_PRIVATE_KEY to the agent account's key (see env.example).");
  key = parsePrivateKey("PREFLIGHT_PRIVATE_KEY", keyText);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const db = openDb(config.databasePath);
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
  if (!p.txId) {
    console.error("Delivered without a settle receipt: the cost is NOT booked. Find the transfer on HashScan and book it.");
    process.exit(1);
  }
  console.log(`Settled: ${p.txId}${p.booked ? "" : " (already booked)"}`);
  console.log(`HashScan: ${p.hashscanUrl}`);
} catch (err) {
  console.error(`Purchase failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
} finally {
  db.close();
}
