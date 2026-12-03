// Print the HCS-14 UAID of Preflight's mainnet agent, for HCS14_UAID.
//
//   pnpm identity:uaid
//
// The AID form is a hash of the agent's canonical data, so this submits no
// transaction and needs no key: only PREFLIGHT_MAINNET_ACCOUNT_ID.

import { deriveUaid, preflightUaidInput } from "../src/identity.js";

const account = process.env.PREFLIGHT_MAINNET_ACCOUNT_ID?.trim();
if (!account) {
  console.error("Set PREFLIGHT_MAINNET_ACCOUNT_ID to the mainnet agent's account, e.g. 0.0.1234567.");
  process.exit(1);
}
try {
  const input = preflightUaidInput(account);
  console.log(JSON.stringify(input));
  console.log(`HCS14_UAID=${deriveUaid(input)}`);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
