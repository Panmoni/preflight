import { describe, expect, it } from "vitest";
import { createRateLimiter } from "../src/rateLimit.js";

describe("createRateLimiter", () => {
  it("allows up to the limit, then refuses, per key", () => {
    let t = 0;
    const rl = createRateLimiter(2, 1000, () => t);
    expect([rl.hit("a"), rl.hit("a"), rl.hit("a")]).toEqual([true, true, false]);
    expect(rl.hit("b")).toBe(true);
  });

  it("resets when the window passes", () => {
    let t = 0;
    const rl = createRateLimiter(1, 1000, () => t);
    expect(rl.hit("a")).toBe(true);
    expect(rl.hit("a")).toBe(false);
    t = 1000;
    expect(rl.hit("a")).toBe(true);
  });

  it("refuses everything at a limit of zero", () => {
    const rl = createRateLimiter(0, 1000, () => 0);
    expect(rl.hit("a")).toBe(false);
  });
});
