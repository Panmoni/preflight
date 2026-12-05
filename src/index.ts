// Entry point: load config, open the database, start the balance alert, the HCS worker and
// the HTTP server.

import { resolve } from "node:path";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { getDefaultAsset } from "@x402/hedera";
import { createAgentRegistry } from "./agentRegistry.js";
import { createAgentPaymentClient, createBuyer } from "./buyer.js";
import { createApp, createDefaultPolicy } from "./app.js";
import { createBalanceMonitor, loadBalanceAlertConfig, ntfyNotifier } from "./balanceAlert.js";
import { createAddressCheck, pastVerdictsFromDb, type LabelSet } from "./checks/address.js";
import { createAgentCheck } from "./checks/agent.js";
import { createTokenCheck } from "./checks/token.js";
import { createTxCheck } from "./checks/tx.js";
import { loadConfig } from "./config.js";
import { assertDbNetwork, openDb } from "./db.js";
import { createHcsWorker } from "./hcs.js";
import { accrueHcsFees } from "./hcsFees.js";
import { checkServerKeysNotPayingKeys, createHieroPublisher, hcsKeyList, signingKeyForCheck } from "./hcsHiero.js";
import { assertHcsKeysNotPayingKey, assertSigningKeyNotPayingKey, parsePrivateKey } from "./hederaKey.js";
import { accrueHosting } from "./hosting.js";
import { anthropicWriter, capWriter, deepInfraWriter, type LlmUsage, type ReasonWriter, type WriteOutcome } from "./llm.js";
import { createMirrorNode, createTxReader, DEFAULT_MIRROR_URLS } from "./mirrorNode.js";
import { createBuyHolders } from "./paidHolders.js";
import { createSigner } from "./signing.js";
import { createSpendCap } from "./spendCap.js";
import { queueLabelSetHash } from "./labels/publish.js";
import { loadLabelSet } from "./labels/set.js";
import { createTryBuyer, loadTryConfig, MAX_TRY_PRICE_USD_MICRO } from "./tryCheck.js";

const log = (level: "info" | "warn", fields: Record<string, unknown>) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), level, ...fields }));

const config = loadConfig();
// The paying key holds the float and must never sit on the VPS as an HCS key (PAN-581) or as the
// response-signing key (PAN-585). When PREFLIGHT_PRIVATE_KEY shares this env, it is compared
// directly; the mirror node check runs either way, against PREFLIGHT_ACCOUNT_ID and, on a demo
// instance, against MAIN_AGENT_ACCOUNT_ID too (PAN-586). A match throws and the service does not
// start; a mirror node that is down skips that account's check, which is logged here and alerted
// once ntfy is up.
const payingKeyText = process.env.PREFLIGHT_PRIVATE_KEY?.trim();
const payingKey = payingKeyText ? parsePrivateKey("PREFLIGHT_PRIVATE_KEY", payingKeyText) : null;
if (payingKey) {
  if (config.hcs) assertHcsKeysNotPayingKey(payingKey);
  assertSigningKeyNotPayingKey(payingKey);
}
// Try a check's demo buyer (PAN-588) pays from DEMO_PRIVATE_KEY on this server, so its key gets the
// same check: it may never be this instance's or the main agent's paying key.
const tryConfig = loadTryConfig(process.env, config);
if (tryConfig) {
  // Compared offline as well, so a mirror outage cannot hide a demo key reused from this server's
  // paying, HCS or signing key. The messages call the demo key "the paying key": it is the demo's.
  if (payingKey && Buffer.from(tryConfig.key.toBytesRaw()).equals(Buffer.from(payingKey.toBytesRaw()))) {
    throw new Error("DEMO_PRIVATE_KEY is PREFLIGHT_PRIVATE_KEY; the demo buyer needs its own key");
  }
  assertHcsKeysNotPayingKey(tryConfig.key);
  assertSigningKeyNotPayingKey(tryConfig.key);
  if (config.hcs && Number(config.hcs.operatorId.split(".")[2]) === Number(tryConfig.accountId.split(".")[2])) {
    throw new Error("DEMO_ACCOUNT_ID is HCS_OPERATOR_ID; the demo buyer needs its own account");
  }
}
const serverKeys = [
  ...(config.hcs ? hcsKeyList() : []),
  ...(config.signingPrivateKey ? [signingKeyForCheck(config.signingPrivateKey)] : []),
  ...(tryConfig ? [["DEMO_PRIVATE_KEY", tryConfig.key] as const] : []),
];
// A demo instance checks the same keys, plus PREFLIGHT_PRIVATE_KEY when present, against MAIN_AGENT_ACCOUNT_ID (PAN-586).
const keyChecks = await checkServerKeysNotPayingKeys(
  config.mirrorNodeUrl,
  config.payTo,
  config.policy.mainAgentAccountId,
  serverKeys,
  payingKey ? ["PREFLIGHT_PRIVATE_KEY", payingKey] : null,
);
const skippedKeyChecks: string[] = [];
for (const check of keyChecks) {
  const fields = { keys: check.keys, accountVar: check.accountVar, account: check.account };
  if (check.checked) {
    log("info", { event: "paying_key_check_passed", ...fields, mirror: config.mirrorNodeUrl });
  } else {
    skippedKeyChecks.push(`${check.keys.join(", ")} against ${check.accountVar}: ${check.reason}`);
    console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "paying_key_check_skipped", ...fields, reason: check.reason }));
  }
}
const db = openDb(config.databasePath);
assertDbNetwork(db, config.network);
if (!process.env.PUBLIC_BASE_URL?.trim()) {
  console.warn(`PUBLIC_BASE_URL is unset: the agent card and identity headers advertise ${config.publicBaseUrl}`);
}
// One spend cap per process: every outbound spend and the ledger route share it.
const spendCap = createSpendCap(db, config.spendCapUsdMicroPerHour);
const facilitators = config.facilitatorUrls.map((url) => new HTTPFacilitatorClient({ url }));
const alertConfig = loadBalanceAlertConfig();
if (!alertConfig.ntfy) console.warn(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "alerts_log_only", reason: "NTFY_TOPIC is not set" }));
const ntfy = ntfyNotifier(alertConfig.ntfy);
// Testnet and mainnet may share one ntfy topic, so every alert title names its network.
const notify: typeof ntfy = (title, message) => ntfy(`${title} [${config.network}]`, message);
if (skippedKeyChecks.length > 0) {
  notify("Preflight: paying key check skipped", `Started without checking that these keys are not a paying key: ${skippedKeyChecks.join("; ")}`).catch((err: unknown) => {
    console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "alert_send_failed", alert: "paying_key_check_skipped", error: String(err) }));
  });
}
const monitor = createBalanceMonitor({ db, config: alertConfig, notify });
monitor.start();

// Hosting accrues one ledger row per day: at boot, then hourly to pick up each new day.
const hosting = config.hosting;
if (hosting) {
  const accrue = () => {
    try {
      const written = accrueHosting(db, hosting, config.network);
      if (written > 0) console.log(JSON.stringify({ at: new Date().toISOString(), level: "info", event: "hosting_accrued", days: written }));
    } catch (err) {
      console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "hosting_accrual_failed", error: String(err) }));
    }
  };
  accrue();
  setInterval(accrue, 3_600_000).unref();
}

// HCS fees book one row per closed UTC day, on the same hourly beat. A failure that
// repeats would leave the books overstating net, so the third in a row alerts, then
// every 24th (once a day).
let feeFailures = 0;
const accrueFees = () => {
  try {
    const written = accrueHcsFees(db, config.network);
    feeFailures = 0;
    if (written > 0) console.log(JSON.stringify({ at: new Date().toISOString(), level: "info", event: "hcs_fees_accrued", days: written }));
  } catch (err) {
    feeFailures++;
    console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "hcs_fee_accrual_failed", failures: feeFailures, error: String(err) }));
    if (feeFailures === 3 || (feeFailures > 3 && (feeFailures - 3) % 24 === 0)) {
      notify("Preflight: HCS fee accrual failing", `${feeFailures} hourly HCS fee accruals in a row failed. Last error: ${String(err)}`).catch(
        (e: unknown) => console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "alert_send_failed", alert: "hcs_fee_accrual_failing", error: String(e) })),
      );
    }
  }
};
accrueFees();
setInterval(accrueFees, 3_600_000).unref();

const signer = createSigner(config.signingPrivateKey, config.network);
// An Ed25519 public key, raw or DER, ends with the same 32 bytes: a different key would make the card lie.
if (config.signingPublicKey && !config.signingPublicKey.endsWith(signer.publicKey)) {
  throw new Error("PREFLIGHT_SIGNING_PUBLIC_KEY does not match the key from SIGNING_PRIVATE_KEY; set it to the signing key's public half or leave it unset");
}
if (signer.ephemeral) {
  log("warn", { event: "signing_key_ephemeral", publicKey: signer.publicKey, message: "SIGNING_PRIVATE_KEY unset; signatures will not survive a restart" });
}

const writers: ReasonWriter[] = [];
if (config.deepinfraApiKey) {
  const writer = deepInfraWriter({ apiKey: config.deepinfraApiKey, model: config.deepinfraModel, timeoutMs: config.llmTimeoutMs });
  writers.push(capWriter(writer, { db, cap: spendCap, price: config.deepinfraPrice, network: config.network }));
}
if (config.anthropicApiKey) {
  const writer = anthropicWriter({ apiKey: config.anthropicApiKey, model: config.anthropicModel, timeoutMs: config.llmTimeoutMs });
  writers.push(capWriter(writer, { db, cap: spendCap, price: config.anthropicPrice, network: config.network }));
}
if (writers.length === 0) log("warn", { event: "llm_unconfigured", message: "No LLM keys set; Standard and Deep checks will answer 503" });

const mirror = createMirrorNode(config.mirrorNodeUrl);
const llmHooks = {
  // Measured token counts per call: the input to the Standard price and the cost ledger.
  onUsage: (usage: LlmUsage, outcome: WriteOutcome["status"]) => log("info", { event: "llm_usage", outcome, ...usage }),
  onLlmFailure: (writer: ReasonWriter, outcome: Exclude<WriteOutcome, { status: "ok" }>) =>
    log("warn", { event: "llm_failed", provider: writer.provider, model: writer.model, status: outcome.status, detail: outcome.detail }),
};

// The token check reads no label set, so its answers say "none".
// R4 (PAN-592): with PREFLIGHT_PRIVATE_KEY on testnet, Standard token checks buy their holder
// balances over x402 from the agent's own account. Every seller is on testnet, so mainnet never buys.
// A buy waits for spend-cap room for itself plus the Standard LLM call that follows it.
const LLM_HEADROOM_USD_MICRO = 50_000;
const buyHolders =
  payingKey && config.network === "hedera:testnet"
    ? createBuyHolders(
        createBuyer({
          db,
          spendCap,
          network: config.network,
          payer: config.payTo,
          http: createAgentPaymentClient(config.network, config.payTo, payingKey, config.maxPurchaseUsdMicro),
          maxPurchaseUsdMicro: config.maxPurchaseUsdMicro,
        }),
        { hasRoom: () => spendCap.status().remainingUsdMicro >= config.maxPurchaseUsdMicro + LLM_HEADROOM_USD_MICRO },
      )
    : undefined;
log("info", { event: "x402_data_buying", enabled: buyHolders !== undefined, network: config.network });
const tokenCheck = createTokenCheck({ network: config.network, mirror, writers, labelSetVersion: "none", buyHolders, ...llmHooks });
// The frozen label set: a set.csv whose hash differs from its manifest stops startup. Its hash is
// queued for HCS once per version. LABEL_SET_VERSION=none runs without one, and address answers say so.
let labels: LabelSet | null = null;
if (config.labelSetVersion !== "none") {
  const loaded = loadLabelSet(resolve("labels"), config.labelSetVersion, config.network);
  labels = loaded.set;
  const queued = queueLabelSetHash(db, config.network, loaded.manifest);
  log("info", { event: "label_set_loaded", version: loaded.manifest.version, sha256: loaded.manifest.sha256, rows: loaded.manifest.rows, hcsQueued: queued });
}
const addressCheck = createAddressCheck({ network: config.network, mirror, writers, labels, pastVerdicts: pastVerdictsFromDb(db, config.network), ...llmHooks });
const txCheck = createTxCheck({ network: config.network, mirror, writers, ...llmHooks });

// ERC-8004 lives on Hedera testnet only, so agent identities are read there whichever network Preflight serves.
const agentRegistry = createAgentRegistry({
  mirrorUrl: config.network === "hedera:testnet" ? config.mirrorNodeUrl : DEFAULT_MIRROR_URLS["hedera:testnet"],
  usdcTokenId: getDefaultAsset("hedera:testnet").asset,
});
const agentCheck = createAgentCheck({ network: config.network, registry: agentRegistry });

// The adaptive policy re-reads the balance and the books every minute, starting now. Until the
// first read lands, prices are the base prices. Not awaited, so the signal handlers below
// register at once.
const policy = createDefaultPolicy(config, db);
const evaluatePolicy = () =>
  policy.evaluate().catch((err: unknown) => {
    console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "policy_evaluate_failed", error: String(err) }));
  });
void evaluatePolicy();
setInterval(evaluatePolicy, 60_000).unref();

// Ledger rows and receipt roots go to the public HCS topic through the outbox.
// With no topic configured yet they queue, and post once one is.
if (!config.hcs) log("warn", { event: "hcs_disabled", reason: "HCS_TOPIC_ID is not set" });
const hcsWorker = createHcsWorker(db, config.hcs ? createHieroPublisher(config.network, config.hcs, signer.publicKey) : null, {
  notify,
  // Each post spends HBAR, so it debits the hourly spend cap first.
  spendCap,
});
hcsWorker.start();

// The demo buyer pays this same process over loopback, through the same paywall as any buyer.
const tryBuyer = tryConfig
  ? createTryBuyer({
      db,
      config,
      tryConfig,
      http: createAgentPaymentClient(config.network, tryConfig.accountId, tryConfig.key, MAX_TRY_PRICE_USD_MICRO),
      targetUrl: `http://127.0.0.1:${config.port}`,
    })
  : null;
log("info", { event: tryBuyer ? "try_enabled" : "try_disabled", ...(tryConfig ? { payer: tryConfig.accountId, dailyCapUsdMicro: tryConfig.dailyCapUsdMicro } : {}) });

const txReader = createTxReader(config.mirrorNodeUrl);
const server = createApp({ config, db, facilitators, tokenCheck, addressCheck, agentCheck, txCheck, signer, policy, spendCap, txReader, tryBuyer }).listen(config.port, () => {
  console.log(`preflight listening on :${config.port} (${config.network}, pay to ${config.payTo}, signing key ${signer.publicKey})`);
});

// Node runs as PID 1 in the container, where an unhandled SIGTERM is ignored. Stop cleanly
// so a Kamal deploy does not wait out its stop timeout and then SIGKILL mid-request.
function shutdown(signal: string) {
  console.log(`preflight stopping on ${signal}`);
  monitor.stop();
  // A cycle mid-post must record its sequence number before the database closes.
  const hcsIdle = hcsWorker.stop();
  server.close((err) => {
    if (err) console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "shutdown_close_failed", error: String(err) }));
    void hcsIdle.finally(() => {
      db.close();
      process.exit(err ? 1 : 0);
    });
  });
  server.closeIdleConnections();
  setTimeout(() => {
    console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "shutdown_timeout" }));
    process.exit(1);
  }, 10_000).unref();
}
process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));
