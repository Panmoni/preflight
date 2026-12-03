import { describe, expect, it } from "vitest";
import { nextMode, runwayDays } from "../src/runway.js";

const FIXED = 250_000; // $0.25 a day
const RICH = 100_000_000; // far above any fixed-cost line

describe("runwayDays", () => {
  it("divides balance by the trailing 24h net burn", () => {
    expect(runwayDays(10_000_000, 1_000_000)).toBe(10);
  });

  it("is unlimited when net burn is zero or negative", () => {
    expect(runwayDays(1, 0)).toBe(Infinity);
    expect(runwayDays(1, -5)).toBe(Infinity);
  });

  it("never goes negative", () => {
    expect(runwayDays(-3, 1)).toBe(0);
  });
});

describe("nextMode", () => {
  it("starts on the conservative side of each gap", () => {
    expect(nextMode(null, RICH, Infinity, FIXED)).toBe("healthy");
    expect(nextMode(null, RICH, 16.5, FIXED)).toBe("healthy");
    expect(nextMode(null, RICH, 15, FIXED)).toBe("lean");
    expect(nextMode(null, RICH, 3, FIXED)).toBe("lean");
    expect(nextMode(null, RICH, 2.9, FIXED)).toBe("survival");
    expect(nextMode(null, FIXED - 1, Infinity, FIXED)).toBe("hibernate");
  });

  it("holds Healthy down to 14 days, then drops to Lean", () => {
    expect(nextMode("healthy", RICH, 14, FIXED)).toBe("healthy");
    expect(nextMode("healthy", RICH, 13.9, FIXED)).toBe("lean");
    expect(nextMode("healthy", RICH, 2, FIXED)).toBe("survival");
  });

  it("leaves Lean only above 16 days or below 3", () => {
    expect(nextMode("lean", RICH, 16, FIXED)).toBe("lean");
    expect(nextMode("lean", RICH, 16.1, FIXED)).toBe("healthy");
    expect(nextMode("lean", RICH, 3, FIXED)).toBe("lean");
    expect(nextMode("lean", RICH, 2.9, FIXED)).toBe("survival");
  });

  it("holds Survival up to 4 days", () => {
    expect(nextMode("survival", RICH, 4, FIXED)).toBe("survival");
    expect(nextMode("survival", RICH, 4.1, FIXED)).toBe("lean");
    expect(nextMode("survival", RICH, 20, FIXED)).toBe("healthy");
  });

  it("hibernates below one day of fixed costs from any mode", () => {
    for (const [m, runway] of [["healthy", 20], ["lean", 10], ["survival", 2]] as const) {
      expect(nextMode(m, FIXED - 1, runway, FIXED)).toBe("hibernate");
      expect(nextMode(m, FIXED, runway, FIXED)).toBe(m);
    }
  });

  it("wakes from Hibernate only above two days of fixed costs", () => {
    expect(nextMode("hibernate", 2 * FIXED, Infinity, FIXED)).toBe("hibernate");
    expect(nextMode("hibernate", 2 * FIXED + 1, Infinity, FIXED)).toBe("healthy");
    expect(nextMode("hibernate", 2 * FIXED + 1, 1, FIXED)).toBe("survival");
  });
});
