// Runs the demo customer agent: `pnpm start [plan.json]` (default trades.json).
//
// Checks are real: each one is a USDC payment over x402 on Hedera testnet, from DEMO_ACCOUNT_ID.
// Trades are paper trades: the agent logs the swap it would make and sends nothing else on chain.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createPreflight } from "preflight-agent/fetch";
import { runTrades, type Trade } from "./agent.js";
import { loadConfig, parseTrades } from "./config.js";

const config = loadConfig(process.env);
const planPath = process.argv[2] ?? fileURLToPath(new URL("../trades.json", import.meta.url));
const trades = parseTrades(JSON.parse(await readFile(planPath, "utf8")));

const preflight = createPreflight({
  accountId: config.accountId,
  privateKey: config.privateKey,
  network: "hedera:testnet",
  ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
});

const paperTrade = async (t: Trade) => `paper trade: swapped $${t.amountUsd} USDC for ${t.tokenId}${t.counterparty ? ` with ${t.counterparty}` : ""}`;

console.log(`Demo agent ${config.accountId}: ${trades.length} trades, a ${config.tier} Preflight check before each.`);
const outcomes = await runTrades(trades, { preflight, execute: paperTrade, tier: config.tier, log: (line) => console.log(line) });

const paid = outcomes.flatMap((o) => o.checks).filter((c) => c.payment).length;
const refused = outcomes.filter((o) => o.action === "refused").length;
console.log(`Done: ${outcomes.length - refused} traded, ${refused} refused, ${paid} checks paid over x402.`);
if (paid > 0) console.log("These payments are the builder's own: Preflight's ledger shows them as builder revenue and never counts them.");
