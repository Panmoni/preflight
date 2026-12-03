// Decodes the bytes of a frozen Hedera transaction, as the Hedera Agent Kit returns them in
// RETURN_BYTES mode, into a plain summary the rules and the model can read: who pays,
// who receives what, which allowances it grants and which keys it replaces.
//
// Decoding goes through the Hiero SDK's Transaction.fromBytes, which also checks that every
// node's copy of the body is the same transaction.

import {
  AccountAllowanceApproveTransaction,
  AccountDeleteTransaction,
  AccountUpdateTransaction,
  ContractExecuteTransaction,
  ContractId,
  ContractUpdateTransaction,
  DelegateContractId,
  KeyList,
  PublicKey,
  TokenUpdateTransaction,
  TopicUpdateTransaction,
  Transaction,
  TransferTransaction,
  type Key,
} from "@hiero-ledger/sdk";

/** Hedera's limit on a signed transaction's size. */
export const MAX_TX_BYTES = 6144;

export interface HbarTransfer {
  account: string;
  tinybars: string;
  /** Spent from an allowance the account granted earlier. */
  approved: boolean;
}

export interface TokenTransfer {
  tokenId: string;
  account: string;
  /** In the token's smallest unit. */
  amount: string;
  approved: boolean;
}

export interface NftTransfer {
  tokenId: string;
  sender: string;
  receiver: string;
  serial: string;
  approved: boolean;
}

export type Allowance =
  | { kind: "hbar"; owner: string | null; spender: string | null; tinybars: string }
  | { kind: "token"; tokenId: string; owner: string | null; spender: string | null; amount: string }
  | { kind: "nft"; tokenId: string; owner: string | null; spender: string | null; serials: string[] | null; allSerials: boolean };

export interface KeyChange {
  /** What kind of entity, and which key on it. */
  entity: "account" | "token" | "topic" | "contract";
  id: string | null;
  key: string;
  /** The new key, described. */
  newKey: string;
}

export interface DecodedTx {
  /** The body's transaction type, e.g. cryptoTransfer. */
  type: string;
  transactionId: string | null;
  /** The account that pays the fee: the transaction ID's account. */
  payer: string;
  validStart: string | null;
  validDurationSeconds: number;
  maxFeeTinybars: string | null;
  /** Free text the transaction's author wrote: untrusted. */
  memo: string;
  /** Distinct public keys that have already signed. */
  signatureCount: number;
  hbarTransfers: HbarTransfer[];
  tokenTransfers: TokenTransfer[];
  nftTransfers: NftTransfer[];
  allowances: Allowance[];
  keyChanges: KeyChange[];
  /** A token update that moves the treasury. */
  treasuryChange: { tokenId: string | null; newTreasury: string } | null;
  accountDelete: { accountId: string | null; transferTo: string | null } | null;
  contractCall: { contractId: string | null; payableTinybars: string; selector: string | null } | null;
}

/** Hex (with or without 0x) or base64 transaction bytes; null when it is neither or out of size. */
export function parseTxBytes(input: unknown): Uint8Array | null {
  if (typeof input !== "string") return null;
  const s = input.trim();
  let bytes: Uint8Array;
  const hex = s.startsWith("0x") || s.startsWith("0X") ? s.slice(2) : s;
  if (/^[0-9a-fA-F]+$/.test(hex) && hex.length % 2 === 0) {
    bytes = Buffer.from(hex, "hex");
  } else if (/^[A-Za-z0-9+/]+={0,2}$/.test(s) && s.length % 4 === 0) {
    bytes = Buffer.from(s, "base64");
  } else {
    return null;
  }
  return bytes.length > 0 && bytes.length <= MAX_TX_BYTES ? new Uint8Array(bytes) : null;
}

/** A plain description of a key; never the key object itself. */
export function describeKey(key: Key | null | undefined): string {
  if (!key) return "no key";
  if (key instanceof PublicKey) return `public key ${key.toStringRaw()}`;
  if (key instanceof KeyList) {
    const n = key.toArray().length;
    return `a list of ${n} keys, ${key.threshold ?? n} of which must sign`;
  }
  if (key instanceof DelegateContractId || key instanceof ContractId) return `contract ${key.toString()}`;
  return "a key of another kind";
}

const str = (v: { toString(): string } | null | undefined): string | null => (v == null ? null : v.toString());

function signerCount(tx: Transaction): number {
  const keys = new Set<string>();
  // Node account ID -> transaction ID -> public key -> signature.
  for (const [, perNode] of tx.getSignatures()) for (const [, pairs] of perNode) for (const [publicKey] of pairs) keys.add(publicKey.toStringRaw());
  return keys.size;
}

function dataCase(tx: Transaction): string {
  // The SDK minifies class names, so the body's own case name is the only general label.
  const name = (tx as unknown as { _getTransactionDataCase?: () => string })._getTransactionDataCase?.();
  return typeof name === "string" && /^[A-Za-z]{1,60}$/.test(name) ? name : "unknown";
}

const TOKEN_KEYS = ["adminKey", "kycKey", "freezeKey", "wipeKey", "supplyKey", "feeScheduleKey", "pauseKey", "metadataKey"] as const;

/** Body types the decoder reads in full; anything else is decoded only in outline. */
export const DECODED_TYPES = new Set([
  "cryptoTransfer",
  "cryptoApproveAllowance",
  "cryptoUpdateAccount",
  "cryptoDelete",
  "tokenUpdate",
  "consensusUpdateTopic",
  "contractUpdateInstance",
  "contractCall",
]);

/**
 * Decode transaction bytes. Returns null when they are not a Hedera transaction with a payer.
 * The reason is logged, never the bytes: an SDK regression must show in the logs, not only as 400s.
 */
export function decodeTransaction(bytes: Uint8Array): DecodedTx | null {
  let tx: Transaction;
  try {
    tx = Transaction.fromBytes(bytes);
  } catch (err) {
    console.error(JSON.stringify({ at: new Date().toISOString(), level: "warn", event: "tx_decode_refused", error: err instanceof Error ? err.message : String(err) }));
    return null;
  }
  const id = tx.transactionId;
  const payer = str(id?.accountId);
  if (payer === null) return null;
  const out: DecodedTx = {
    type: dataCase(tx),
    transactionId: str(id),
    payer,
    validStart: id?.validStart ? id.validStart.toDate().toISOString() : null,
    validDurationSeconds: tx.transactionValidDuration,
    maxFeeTinybars: tx.maxTransactionFee ? tx.maxTransactionFee.toTinybars().toString() : null,
    memo: tx.transactionMemo,
    signatureCount: signerCount(tx),
    hbarTransfers: [],
    tokenTransfers: [],
    nftTransfers: [],
    allowances: [],
    keyChanges: [],
    treasuryChange: null,
    accountDelete: null,
    contractCall: null,
  };

  // The type label comes from the body; the fields come from the class. They must agree, or a
  // fully decoded label would be scored over lists the decoder never filled.
  const matched = [
    TransferTransaction,
    AccountAllowanceApproveTransaction,
    AccountUpdateTransaction,
    AccountDeleteTransaction,
    TokenUpdateTransaction,
    TopicUpdateTransaction,
    ContractUpdateTransaction,
    ContractExecuteTransaction,
  ].some((cls) => tx instanceof cls);
  if (DECODED_TYPES.has(out.type) !== matched) throw new Error(`tx decode: body type ${out.type} and its class disagree`);

  if (tx instanceof TransferTransaction) {
    out.hbarTransfers = tx.hbarTransfersList.map((t) => ({ account: t.accountId.toString(), tinybars: t.amount.toTinybars().toString(), approved: t.isApproved }));
    // The public tokenTransfers and nftTransfers getters drop isApproved, so the lists are read
    // from the SDK's own fields. The SDK is pinned and the decode tests cover both; if a field
    // went missing, .map throws before settlement and the buyer is not charged.
    const tokens = (tx as unknown as { _tokenTransfers: Array<{ tokenId: unknown; accountId: unknown; amount: unknown; isApproved: boolean }> })._tokenTransfers;
    out.tokenTransfers = tokens.map((t) => ({ tokenId: String(t.tokenId), account: String(t.accountId), amount: String(t.amount), approved: t.isApproved }));
    const nfts = (tx as unknown as { _nftTransfers: Array<{ tokenId: unknown; senderAccountId: unknown; receiverAccountId: unknown; serialNumber: unknown; isApproved: boolean }> })
      ._nftTransfers;
    out.nftTransfers = nfts.map((t) => ({
      tokenId: String(t.tokenId),
      sender: String(t.senderAccountId),
      receiver: String(t.receiverAccountId),
      serial: String(t.serialNumber),
      approved: t.isApproved,
    }));
  } else if (tx instanceof AccountAllowanceApproveTransaction) {
    out.allowances = [
      ...tx.hbarApprovals.map((a): Allowance => ({
        kind: "hbar",
        owner: str(a.ownerAccountId),
        spender: str(a.spenderAccountId),
        // An unset amount is 0 on the wire, and a 0 allowance removes it (HIP-336).
        tinybars: a.amount ? a.amount.toTinybars().toString() : "0",
      })),
      ...tx.tokenApprovals.map((a): Allowance => ({
        kind: "token",
        tokenId: a.tokenId.toString(),
        owner: str(a.ownerAccountId),
        spender: str(a.spenderAccountId),
        amount: str(a.amount) ?? "0",
      })),
      ...tx.tokenNftApprovals.map((a): Allowance => ({
        kind: "nft",
        tokenId: a.tokenId.toString(),
        owner: str(a.ownerAccountId),
        spender: str(a.spenderAccountId),
        serials: a.serialNumbers ? a.serialNumbers.map(String) : null,
        allSerials: a.allSerials === true,
      })),
    ];
  } else if (tx instanceof AccountUpdateTransaction) {
    if (tx.key) out.keyChanges.push({ entity: "account", id: str(tx.accountId), key: "key", newKey: describeKey(tx.key) });
  } else if (tx instanceof AccountDeleteTransaction) {
    out.accountDelete = { accountId: str(tx.accountId), transferTo: str(tx.transferAccountId) };
  } else if (tx instanceof TokenUpdateTransaction) {
    for (const k of TOKEN_KEYS) {
      const key = tx[k];
      if (key) out.keyChanges.push({ entity: "token", id: str(tx.tokenId), key: k, newKey: describeKey(key) });
    }
    if (tx.treasuryAccountId) out.treasuryChange = { tokenId: str(tx.tokenId), newTreasury: tx.treasuryAccountId.toString() };
  } else if (tx instanceof TopicUpdateTransaction) {
    if (tx.adminKey) out.keyChanges.push({ entity: "topic", id: str(tx.topicId), key: "adminKey", newKey: describeKey(tx.adminKey) });
    if (tx.submitKey) out.keyChanges.push({ entity: "topic", id: str(tx.topicId), key: "submitKey", newKey: describeKey(tx.submitKey) });
  } else if (tx instanceof ContractUpdateTransaction) {
    if (tx.adminKey) out.keyChanges.push({ entity: "contract", id: str(tx.contractId), key: "adminKey", newKey: describeKey(tx.adminKey) });
  } else if (tx instanceof ContractExecuteTransaction) {
    const params = tx.functionParameters;
    out.contractCall = {
      contractId: str(tx.contractId),
      payableTinybars: tx.payableAmount ? tx.payableAmount.toTinybars().toString() : "0",
      selector: params && params.length >= 4 ? `0x${Buffer.from(params.subarray(0, 4)).toString("hex")}` : null,
    };
  }
  return out;
}
