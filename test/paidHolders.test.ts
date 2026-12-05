import { describe, expect, it } from "vitest";
import type { Buyer, Purchase } from "../src/buyer.js";
import type { MirrorToken } from "../src/checks/tokenRules.js";
import { createBuyHolders, snapshotHolders } from "../src/paidHolders.js";
import { HBAR402_TOKEN_SNAPSHOT } from "../src/sellers.js";

const token: MirrorToken = { token_id: "0.0.5001", type: "FUNGIBLE_COMMON", total_supply: "1000000" };

describe("snapshotHolders", () => {
  it("converts the seller's balances to the mirror's units through its own supply", () => {
    // The seller reports whole tokens (2 decimals): 10,000.00 supply, top holder 9,000.00.
    const body = { tokenId: "0.0.5001", totalSupply: "10000", topHolders: [{ accountId: "0.0.7", balance: 9000 }, { account: "0.0.8", balance: "1000" }] };
    expect(snapshotHolders(body, token)).toEqual({
      balances: [{ account: "0.0.7", balance: 900000 }, { account: "0.0.8", balance: 100000 }],
      truncated: false,
    });
  });

  it("reads the snapshot inside hbar402's paid response envelope", () => {
    // hbar402's live answer (Dec 5): { product, data, network }, balances and supply in whole tokens.
    const body = {
      product: { id: "token-snapshot" },
      network: "hedera:testnet",
      data: { tokenId: "0.0.5001", decimals: 2, totalSupply: 10000, topHolders: [{ account: "0.0.7", balance: 9000 }, { account: "0.0.8", balance: 1000 }] },
    };
    expect(snapshotHolders(body, token)).toEqual({
      balances: [{ account: "0.0.7", balance: 900000 }, { account: "0.0.8", balance: 100000 }],
      truncated: false,
    });
    expect(snapshotHolders({ ...body, data: { ...body.data, tokenId: "0.0.9" } }, token)).toBeNull();
  });

  it("keeps the top ten and marks a short list that misses supply as truncated", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ accountId: `0.0.${100 + i}`, balance: 12 - i }));
    const all = snapshotHolders({ tokenId: "0.0.5001", totalSupply: 1000, topHolders: many }, token)!;
    expect(all.balances).toHaveLength(10);
    expect(all.truncated).toBe(false);
    expect(snapshotHolders({ tokenId: "0.0.5001", totalSupply: 1000, topHolders: [{ accountId: "0.0.7", balance: 10 }] }, token)!.truncated).toBe(true);
  });

  it.each([
    ["another token", { tokenId: "0.0.9", totalSupply: 10, topHolders: [] }],
    ["no supply", { tokenId: "0.0.5001", totalSupply: 0, topHolders: [] }],
    ["no holders array", { tokenId: "0.0.5001", totalSupply: 10 }],
    ["a bad account", { tokenId: "0.0.5001", totalSupply: 10, topHolders: [{ accountId: "x", balance: 1 }] }],
    ["a negative balance", { tokenId: "0.0.5001", totalSupply: 10, topHolders: [{ accountId: "0.0.7", balance: -1 }] }],
    ["a balance over supply", { tokenId: "0.0.5001", totalSupply: 10, topHolders: [{ accountId: "0.0.7", balance: 11 }] }],
    ["holders over supply", { tokenId: "0.0.5001", totalSupply: 10, topHolders: [{ accountId: "0.0.7", balance: 6 }, { accountId: "0.0.8", balance: 6 }] }],
    ["not an object", "nope"],
  ])("refuses %s", (_, body) => {
    expect(snapshotHolders(body, token)).toBeNull();
  });
});

describe("createBuyHolders", () => {
  const purchase = (data: unknown): Purchase => ({ data, costUsdMicro: 3000, txId: "0.0.700@1.1", hashscanUrl: "https://hashscan.io/testnet/transaction/x", booked: true });

  it("buys hbar402's token-snapshot for the token and returns its holders with the payment link", async () => {
    const asked: Array<[string, string]> = [];
    const buyer: Buyer = { buy: async (p, s) => (asked.push([p.id, s]), purchase({ tokenId: "0.0.5001", totalSupply: 1000000, topHolders: [{ accountId: "0.0.7", balance: 5 }] })) };
    const got = await createBuyHolders(buyer)(token);
    expect(asked).toEqual([[HBAR402_TOKEN_SNAPSHOT.id, "0.0.5001"]]);
    expect(got?.evidence).toBe("https://hashscan.io/testnet/transaction/x");
    expect(got?.holders.balances).toEqual([{ account: "0.0.7", balance: 5 }]);
  });

  it("returns null when the buy throws or its data is unreadable", async () => {
    expect(await createBuyHolders({ buy: async () => { throw new Error("spend cap"); } })(token)).toBeNull();
    expect(await createBuyHolders({ buy: async () => purchase({ unexpected: true }) })(token)).toBeNull();
  });

  it("reuses a usable snapshot for the same token until it expires", async () => {
    let t = 0;
    let buys = 0;
    const body = { tokenId: "0.0.5001", totalSupply: 1000000, topHolders: [{ accountId: "0.0.7", balance: 5 }] };
    const bh = createBuyHolders({ buy: async () => (buys++, purchase(body)) }, { ttlMs: 1000, now: () => t });
    await bh(token);
    t = 999;
    expect((await bh(token))?.holders.balances).toEqual([{ account: "0.0.7", balance: 5 }]);
    expect(buys).toBe(1);
    t = 1000;
    await bh(token);
    expect(buys).toBe(2);
  });

  it("does not cache an unreadable snapshot", async () => {
    let buys = 0;
    const bh = createBuyHolders({ buy: async () => (buys++, purchase({ unexpected: true })) });
    await bh(token);
    await bh(token);
    expect(buys).toBe(2);
  });

  it("skips the buy when the spend cap has no room", async () => {
    let buys = 0;
    const bh = createBuyHolders({ buy: async () => (buys++, purchase({})) }, { hasRoom: () => false });
    expect(await bh(token)).toBeNull();
    expect(buys).toBe(0);
  });

  it("stops waiting for a slow buy, which keeps running to its booking", async () => {
    let finished = false;
    const slow: Buyer = { buy: () => new Promise((r) => setTimeout(() => ((finished = true), r(purchase({}))), 50)) };
    expect(await createBuyHolders(slow, { waitMs: 5 })(token)).toBeNull();
    expect(finished).toBe(false);
    await new Promise((r) => setTimeout(r, 80));
    expect(finished).toBe(true);
  });
});
