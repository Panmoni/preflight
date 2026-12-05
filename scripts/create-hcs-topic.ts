// Create Preflight's public HCS topic on testnet (go-live step 5, PAN-593), paid by
// HCS_OPERATOR_ID. Its submit key is HCS_OPERATOR_KEY's public key, so only Preflight posts and
// HCS_SUBMIT_KEY stays empty. It has no admin key, so nobody can change or delete the topic.
// Prints the topic ID (public) on stdout.
//
//   pnpm -s hcs:create-topic
//
// The operator key may not be the agent's paying key or the response-signing key; the service
// refuses to boot with either, so this refuses up front.

import { Client, type PrivateKey, TopicCreateTransaction } from "@hiero-ledger/sdk";
import { assertHcsKeysNotPayingKey, assertSigningKeyNotPayingKey, parsePrivateKey } from "../src/hederaKey.js";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const network = process.env.HEDERA_NETWORK?.trim() || "hedera:testnet";
if (network !== "hedera:testnet") fail(`hcs:create-topic runs on testnet only, got HEDERA_NETWORK=${network}`);
const operator = process.env.HCS_OPERATOR_ID?.trim() ?? "";
if (!/^0\.0\.\d+$/.test(operator)) fail("Set HCS_OPERATOR_ID to the HCS fee account, like 0.0.1234567.");
if ((process.env.HCS_TOPIC_ID?.trim() ?? "") !== "") fail("HCS_TOPIC_ID is already set; empty it first to make a new topic.");
let key: PrivateKey;
const paying = process.env.PREFLIGHT_PRIVATE_KEY?.trim();
try {
  key = parsePrivateKey("HCS_OPERATOR_KEY", process.env.HCS_OPERATOR_KEY ?? "");
  if (paying) {
    const payingKey = parsePrivateKey("PREFLIGHT_PRIVATE_KEY", paying);
    assertHcsKeysNotPayingKey(payingKey);
    assertSigningKeyNotPayingKey(payingKey);
  }
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}

const client = Client.forTestnet().setOperator(operator, key);
try {
  const tx = new TopicCreateTransaction()
    .setTopicMemo("Preflight public ledger and receipts (testnet)")
    .setSubmitKey(key.publicKey)
    .setAutoRenewAccountId(operator);
  const receipt = await (await tx.execute(client)).getReceipt(client);
  if (!receipt.topicId) fail("the topic create receipt holds no topic ID");
  console.log(receipt.topicId.toString());
} catch (err) {
  fail(`topic create failed: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  client.close();
}
