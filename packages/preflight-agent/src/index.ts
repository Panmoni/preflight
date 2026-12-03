// preflight-agent: the Hedera Agent Kit plugin. Without the kit, import "preflight-agent/fetch".

import { preflightPlugin } from "./plugin.js";

export { preflightPlugin, type PreflightPluginOptions } from "./plugin.js";
export { operatorSigner } from "./operatorSigner.js";
export {
  type CheckResult,
  createPreflightClient,
  type HederaNetwork,
  type PreflightClient,
  type PreflightClientOptions,
  PreflightError,
  type Tier,
} from "./client.js";

/** The plugin with defaults: Preflight at PREFLIGHT_URL, at most $0.05 a check. */
export const preflightAgentPlugin = preflightPlugin();
export default preflightAgentPlugin;
