// The real HCS publisher, on the Hiero JS SDK. Keys come from env only:
// HCS_OPERATOR_KEY pays the fee; HCS_SUBMIT_KEY also signs when the topic has a
// submit key. Neither is the key that holds the agent's float.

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

export function createHieroPublisher(network: HederaNetwork, hcs: HcsConfig, env: NodeJS.ProcessEnv = process.env): HcsPublisher {
  const operatorKey = parsePrivateKey("HCS_OPERATOR_KEY", env.HCS_OPERATOR_KEY ?? "");
  const submitRaw = env.HCS_SUBMIT_KEY?.trim() ?? "";
  const submitKey = submitRaw === "" ? null : parsePrivateKey("HCS_SUBMIT_KEY", submitRaw);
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
