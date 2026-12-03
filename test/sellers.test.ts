import { describe, expect, it } from "vitest";
import { DATA_PRODUCTS, HBAR402_TOKEN_SNAPSHOT, HBAR402_WHALE_WATCH } from "../src/sellers.js";

describe("data products", () => {
  it("builds each product's URL for one entity ID", () => {
    expect(HBAR402_TOKEN_SNAPSHOT.url("0.0.429274")).toBe("https://hbar402.vercel.app/api/v1/token-snapshot?tokenId=0.0.429274");
    expect(HBAR402_WHALE_WATCH.url("0.0.5864587")).toBe("https://hbar402.vercel.app/api/v1/whale-watch?accountId=0.0.5864587");
  });

  it("refuses a subject that is not an entity ID, so nothing can be smuggled into the URL", () => {
    expect(() => HBAR402_TOKEN_SNAPSHOT.url("0.0.1&minHbar=0")).toThrow(/entity ID/);
    expect(() => HBAR402_WHALE_WATCH.url("../admin")).toThrow(/entity ID/);
  });

  it("ties every product to a check and gives each a unique ID", () => {
    for (const p of DATA_PRODUCTS) expect(["token", "address"]).toContain(p.feeds);
    expect(new Set(DATA_PRODUCTS.map((p) => p.id)).size).toBe(DATA_PRODUCTS.length);
  });
});
