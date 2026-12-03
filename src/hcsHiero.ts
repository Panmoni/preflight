// The real HCS publisher, on the Hiero JS SDK. Keys come from env only:
// HCS_OPERATOR_KEY pays the fee; HCS_SUBMIT_KEY also signs when the topic has a
// submit key. Neither is the key that holds the agent's float, and neither may be the
// response-signing key: the plan keeps paying, signing and HCS keys distinct (Plan &
// Requirements, "Keys: three separate keys"; PAN-579).

import { Client, PrivateKey, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import type { HcsConfig, HederaNetwork } from "./config.js";
import type { HcsPublisher } from "./hcs.js";

/** Raw 64-character hex is read as ECDSA; anything else as DER (302...). */
export function parsePrivateKey(name: string, raw: string): PrivateKey {
  const text = raw.trim();
  try {
    return /^(0x)?[0-9a-fA-F]{64}$/.test(text) ? PrivateKey.fromStringECDSA(text) : PrivateKey.fromStringDer(text);
  } catch {
    // Never echo the value: it is a private key.
    throw new Error(`${name} is not a DER-encoded or raw ECDSA hex private key`);
  }
}

/**
 * Refuses an HCS key built from the response-signing key's secret (`signingPublicKey` is its raw
 * 32-byte Ed25519 public key, hex). The HCS key's 32 secret bytes are read as an Ed25519 seed,
 * so the signing seed is caught whether it arrives as Ed25519 DER or as raw hex, which
 * parsePrivateKey reads as ECDSA.
 */
function assertNotSigningKey(name: string, key: PrivateKey, signingPublicKey: string): void {
  const asEd25519 = PrivateKey.fromBytesED25519(key.toBytesRaw()).publicKey.toBytesRaw();
  if (Buffer.from(asEd25519).toString("hex") === signingPublicKey.toLowerCase()) {
    throw new Error(`${name} is the response-signing key; give HCS its own key`);
  }
}

export function createHieroPublisher(
  network: HederaNetwork,
  hcs: HcsConfig,
  signingPublicKey: string,
  env: NodeJS.ProcessEnv = process.env,
): HcsPublisher {
  const operatorKey = parsePrivateKey("HCS_OPERATOR_KEY", env.HCS_OPERATOR_KEY ?? "");
  const submitRaw = env.HCS_SUBMIT_KEY?.trim() ?? "";
  const submitKey = submitRaw === "" ? null : parsePrivateKey("HCS_SUBMIT_KEY", submitRaw);
  assertNotSigningKey("HCS_OPERATOR_KEY", operatorKey, signingPublicKey);
  if (submitKey) assertNotSigningKey("HCS_SUBMIT_KEY", submitKey, signingPublicKey);
  const client = (network === "hedera:mainnet" ? Client.forMainnet() : Client.forTestnet())
    .setOperator(hcs.operatorId, operatorKey)
    .setRequestTimeout(30_000);

  return {
    topicId: hcs.topicId,
    async submit(message) {
      const tx = new TopicMessageSubmitTransaction().setTopicId(hcs.topicId).setMessage(message).freezeWith(client);
      if (submitKey) await tx.sign(submitKey);
      const response = await tx.execute(client);
      const receipt = await response.getReceipt(client);
      if (receipt.topicSequenceNumber === null) throw new Error("HCS receipt has no topic sequence number");
      return { sequenceNumber: receipt.topicSequenceNumber.toNumber(), transactionId: response.transactionId.toString() };
    },
  };
}
