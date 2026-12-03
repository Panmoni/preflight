// An x402 signer backed by a Hedera SDK client's operator: the account the Agent Kit already
// runs as. It builds the same USDC transfer as @x402/hedera's own signer, but signs with the
// client's operator key, so the caller never hands Preflight a private key.

import { AccountId, type Client, TokenId, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import type { ClientHederaSigner } from "@x402/hedera";
import type { HederaNetwork } from "./client.js";

/** The x402 network a client is connected to. Only testnet and mainnet settle x402. */
export function networkOf(client: Client): HederaNetwork {
  const ledger = client.ledgerId;
  if (ledger?.isMainnet()) return "hedera:mainnet";
  if (ledger?.isTestnet()) return "hedera:testnet";
  throw new Error(`Preflight takes x402 payments on Hedera testnet and mainnet only, not ${ledger?.toString() ?? "an unknown network"}`);
}

export function operatorSigner(client: Client): ClientHederaSigner {
  const operator = client.operatorAccountId;
  if (!operator) {
    throw new Error("The Hedera client has no operator to pay with: call client.setOperator(accountId, privateKey), or pass a signer");
  }
  const network = networkOf(client);
  return {
    accountId: operator.toString(),
    createPartiallySignedTransferTransaction: async (requirements) => {
      if (requirements.network !== network) throw new Error(`Preflight asked for payment on ${requirements.network}; this client is on ${network}`);
      const feePayer = requirements.extra?.feePayer;
      if (typeof feePayer !== "string") throw new Error("Preflight's terms name no fee payer");
      const amount = BigInt(requirements.amount);
      if (amount <= 0n) throw new Error("Preflight's price must be above zero");
      const token = TokenId.fromString(requirements.asset);
      const tx = new TransferTransaction()
        .addTokenTransfer(token, operator, -amount)
        .addTokenTransfer(token, AccountId.fromString(requirements.payTo), amount)
        .setTransactionId(TransactionId.generate(AccountId.fromString(feePayer)))
        .freezeWith(client);
      const signed = await tx.signWithOperator(client);
      return Buffer.from(signed.toBytes()).toString("base64");
    },
  };
}
