import {
  AccountAllowanceApproveTransaction,
  AccountDeleteTransaction,
  AccountId,
  AccountUpdateTransaction,
  ContractExecuteTransaction,
  Hbar,
  KeyList,
  NftId,
  PrivateKey,
  TokenId,
  TokenUpdateTransaction,
  Transaction,
  TransactionId,
  TransferTransaction,
} from "@hiero-ledger/sdk";
import { describe, expect, it } from "vitest";
import { decodeTransaction, describeKey, MAX_TX_BYTES, parseTxBytes } from "../src/checks/txDecode.js";

const PAYER = AccountId.fromString("0.0.1001");

/** Freeze a transaction the way the Agent Kit does in RETURN_BYTES mode, and return its bytes. */
export function frozenBytes(tx: Transaction, payer = PAYER): Uint8Array {
  return tx.setTransactionId(TransactionId.generate(payer)).setNodeAccountIds([AccountId.fromString("0.0.3")]).freeze().toBytes();
}

const decode = (tx: Transaction) => {
  const d = decodeTransaction(frozenBytes(tx));
  if (!d) throw new Error("did not decode");
  return d;
};

describe("parseTxBytes", () => {
  const bytes = new Uint8Array(frozenBytes(new TransferTransaction().addHbarTransfer(PAYER, Hbar.fromTinybars(-1)).addHbarTransfer("0.0.2", Hbar.fromTinybars(1))));

  it("reads hex, 0x hex and base64", () => {
    const hex = Buffer.from(bytes).toString("hex");
    expect(parseTxBytes(hex)).toEqual(bytes);
    expect(parseTxBytes(`0x${hex}`)).toEqual(bytes);
    expect(parseTxBytes(Buffer.from(bytes).toString("base64"))).toEqual(bytes);
  });

  it("refuses non-strings, empty input, odd hex, bad base64 and oversized bytes", () => {
    expect(parseTxBytes(123)).toBeNull();
    expect(parseTxBytes("")).toBeNull();
    expect(parseTxBytes("0x")).toBeNull();
    expect(parseTxBytes("abc")).toBeNull();
    expect(parseTxBytes("not base64!")).toBeNull();
    expect(parseTxBytes("ab".repeat(MAX_TX_BYTES + 1))).toBeNull();
  });
});

describe("decodeTransaction", () => {
  it("refuses bytes that are not a transaction", () => {
    expect(decodeTransaction(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it("reads a transfer's payer, memo, fee and every HBAR, token and NFT movement", () => {
    const d = decode(
      new TransferTransaction()
        .addHbarTransfer(PAYER, Hbar.fromTinybars(-500))
        .addHbarTransfer("0.0.2002", Hbar.fromTinybars(500))
        .addTokenTransfer(TokenId.fromString("0.0.5005"), PAYER, -7)
        .addTokenTransfer(TokenId.fromString("0.0.5005"), "0.0.2002", 7)
        .addNftTransfer(new NftId(TokenId.fromString("0.0.6006"), 3), PAYER, "0.0.2002")
        .setTransactionMemo("rent"),
    );
    expect(d).toMatchObject({
      type: "cryptoTransfer",
      payer: "0.0.1001",
      memo: "rent",
      maxFeeTinybars: expect.stringMatching(/^\d+$/),
      signatureCount: 0,
      hbarTransfers: expect.arrayContaining([
        { account: "0.0.1001", tinybars: "-500", approved: false },
        { account: "0.0.2002", tinybars: "500", approved: false },
      ]),
      tokenTransfers: expect.arrayContaining([
        { tokenId: "0.0.5005", account: "0.0.1001", amount: "-7", approved: false },
        { tokenId: "0.0.5005", account: "0.0.2002", amount: "7", approved: false },
      ]),
      nftTransfers: [{ tokenId: "0.0.6006", sender: "0.0.1001", receiver: "0.0.2002", serial: "3", approved: false }],
      allowances: [],
      keyChanges: [],
      truncated: false,
    });
    expect(d.transactionId).toMatch(/^0\.0\.1001@\d+\.\d+$/);
  });

  it("reads HBAR, token and all-serials NFT allowances", () => {
    const d = decode(
      new AccountAllowanceApproveTransaction()
        .approveHbarAllowance(PAYER, "0.0.3003", Hbar.fromTinybars(10))
        .approveTokenAllowance("0.0.5005", PAYER, "0.0.3003", 99)
        .approveTokenNftAllowanceAllSerials("0.0.6006", PAYER, "0.0.3003"),
    );
    expect(d.type).toBe("cryptoApproveAllowance");
    expect(d.allowances).toEqual([
      { kind: "hbar", owner: "0.0.1001", spender: "0.0.3003", tinybars: "10" },
      { kind: "token", tokenId: "0.0.5005", owner: "0.0.1001", spender: "0.0.3003", amount: "99" },
      { kind: "nft", tokenId: "0.0.6006", owner: "0.0.1001", spender: "0.0.3003", serials: null, allSerials: true },
    ]);
  });

  it("reads an account key change and counts who already signed", async () => {
    const key = PrivateKey.generateED25519();
    const tx = new AccountUpdateTransaction()
      .setAccountId(PAYER)
      .setKey(key.publicKey)
      .setTransactionId(TransactionId.generate(PAYER))
      .setNodeAccountIds([AccountId.fromString("0.0.3")])
      .freeze();
    const d = decodeTransaction((await tx.sign(key)).toBytes());
    expect(d).toMatchObject({
      type: "cryptoUpdateAccount",
      keyChanges: [{ entity: "account", id: "0.0.1001", key: "key", newKey: `public key ${key.publicKey.toStringRaw()}` }],
      signatureCount: 1,
    });
  });

  it("reads token key and treasury changes", () => {
    const key = PrivateKey.generateED25519().publicKey;
    const d = decode(new TokenUpdateTransaction().setTokenId("0.0.5005").setSupplyKey(key).setTreasuryAccountId("0.0.4004"));
    expect(d.keyChanges).toEqual([{ entity: "token", id: "0.0.5005", key: "supplyKey", newKey: `public key ${key.toStringRaw()}` }]);
    expect(d.treasuryChange).toEqual({ tokenId: "0.0.5005", newTreasury: "0.0.4004" });
  });

  it("reads an account deletion and where its balance goes", () => {
    const d = decode(new AccountDeleteTransaction().setAccountId(PAYER).setTransferAccountId("0.0.4004"));
    expect(d.accountDelete).toEqual({ accountId: "0.0.1001", transferTo: "0.0.4004" });
  });

  it("reads a contract call's payable amount and function selector", () => {
    const params = Buffer.from("095ea7b3" + "00".repeat(64), "hex");
    const d = decode(new ContractExecuteTransaction().setContractId("0.0.7007").setGas(100_000).setPayableAmount(Hbar.fromTinybars(42)).setFunctionParameters(params));
    expect(d.contractCall).toEqual({ contractId: "0.0.7007", payableTinybars: "42", selector: "0x095ea7b3" });
  });

  it("lists at most 25 transfers and says it cut the list", () => {
    const tx = new TransferTransaction().addHbarTransfer(PAYER, Hbar.fromTinybars(-30));
    for (let i = 0; i < 30; i++) tx.addHbarTransfer(`0.0.${2000 + i}`, Hbar.fromTinybars(1));
    const d = decode(tx);
    expect(d.hbarTransfers).toHaveLength(25);
    expect(d.truncated).toBe(true);
  });
});

describe("describeKey", () => {
  it("describes a threshold key list without exposing objects", () => {
    const keys = [PrivateKey.generateED25519().publicKey, PrivateKey.generateED25519().publicKey];
    expect(describeKey(new KeyList(keys, 1))).toBe("a list of 2 keys, 1 of which must sign");
    expect(describeKey(null)).toBe("no key");
  });
});
