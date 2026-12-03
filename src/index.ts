// Entry point: load config, open the database, start the HTTP server.

import { HTTPFacilitatorClient } from "@x402/core/server";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";

const config = loadConfig();
const db = openDb(config.databasePath);
const facilitators = config.facilitatorUrls.map((url) => new HTTPFacilitatorClient({ url }));

createApp({ config, db, facilitators }).listen(config.port, () => {
  console.log(`preflight listening on :${config.port} (${config.network}, pay to ${config.payTo})`);
});
