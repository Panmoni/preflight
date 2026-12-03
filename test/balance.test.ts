import { describe, expect, it } from "vitest";
import { mirrorUsdcBalance } from "../src/balance.js";

const respond = (status: number, body: unknown, seen: string[] = []) =>
  (async (url: string | URL | Request) => {
    seen.push(String(url));
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;

describe("mirrorUsdcBalance", () => {
  it("reads the account's testnet USDC from the mirror node", async () => {
    const seen: string[] = [];
    const read = mirrorUsdcBalance("hedera:testnet", "0.0.7001", respond(200, { tokens: [{ token_id: "0.0.429274", balance: 1_234_567 }] }, seen));
    expect(await read()).toBe(1_234_567);
    expect(seen).toEqual(["https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.7001/tokens?token.id=0.0.429274"]);
  });

  it("treats an account with no USDC association as holding none", async () => {
    expect(await mirrorUsdcBalance("hedera:mainnet", "0.0.7001", respond(200, { tokens: [] }))()).toBe(0);
  });

  it("throws on an error status or a malformed body, so the mode stays put", async () => {
    await expect(mirrorUsdcBalance("hedera:testnet", "0.0.7001", respond(503, {}))()).rejects.toThrow(/503/);
    await expect(mirrorUsdcBalance("hedera:testnet", "0.0.7001", respond(200, {}))()).rejects.toThrow(/tokens/);
    const bad = respond(200, { tokens: [{ token_id: "0.0.429274", balance: "lots" }] });
    await expect(mirrorUsdcBalance("hedera:testnet", "0.0.7001", bad)()).rejects.toThrow(/bad USDC balance/);
  });
});
