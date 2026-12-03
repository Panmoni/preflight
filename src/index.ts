// Entry point: load config, open the database, start the balance alert and the HTTP server.

import { HTTPFacilitatorClient } from "@x402/core/server";
import { createApp } from "./app.js";
import { createBalanceMonitor, loadBalanceAlertConfig, ntfyNotifier } from "./balanceAlert.js";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { accrueHosting } from "./hosting.js";

const config = loadConfig();
const db = openDb(config.databasePath);
if (!process.env.PUBLIC_BASE_URL?.trim()) {
  console.warn(`PUBLIC_BASE_URL is unset: the agent card and identity headers advertise ${config.publicBaseUrl}`);
}
const facilitators = config.facilitatorUrls.map((url) => new HTTPFacilitatorClient({ url }));
const alertConfig = loadBalanceAlertConfig();
if (!alertConfig.ntfy) console.warn(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "alerts_log_only", reason: "NTFY_TOPIC is not set" }));
const monitor = createBalanceMonitor({ db, config: alertConfig, notify: ntfyNotifier(alertConfig.ntfy) });
monitor.start();

// Hosting accrues one ledger row per day: at boot, then hourly to pick up each new day.
const hosting = config.hosting;
if (hosting) {
  const accrue = () => {
    try {
      const written = accrueHosting(db, hosting);
      if (written > 0) console.log(JSON.stringify({ at: new Date().toISOString(), level: "info", event: "hosting_accrued", days: written }));
    } catch (err) {
      console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "hosting_accrual_failed", error: String(err) }));
    }
  };
  accrue();
  setInterval(accrue, 3_600_000).unref();
}

const server = createApp({ config, db, facilitators }).listen(config.port, () => {
  console.log(`preflight listening on :${config.port} (${config.network}, pay to ${config.payTo})`);
});

// Node runs as PID 1 in the container, where an unhandled SIGTERM is ignored. Stop cleanly
// so a Kamal deploy does not wait out its stop timeout and then SIGKILL mid-request.
function shutdown(signal: string) {
  console.log(`preflight stopping on ${signal}`);
  monitor.stop();
  server.close((err) => {
    if (err) console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "shutdown_close_failed", error: String(err) }));
    db.close();
    process.exit(err ? 1 : 0);
  });
  server.closeIdleConnections();
  setTimeout(() => {
    console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "shutdown_timeout" }));
    process.exit(1);
  }, 10_000).unref();
}
process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));
