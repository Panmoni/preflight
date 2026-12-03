import { describe, expect, it } from "vitest";
import { createGuardStatusReader, GUARD_CLAIM } from "../src/guard/status.js";

const cfg = {
  rpcUrl: "http://127.0.0.1:1",
  chainId: 11155111,
  account: "0x00000000000000000000000000000000000000aa" as const,
  guard: "0x00000000000000000000000000000000000000bb" as const,
};
const status = {
  dailyCapWei: 10n ** 18n,
  spentTodayWei: 25n * 10n ** 16n,
  remainingWei: 75n * 10n ** 16n,
  timeLockPeriodSec: 86_400n,
  treasuryBalanceWei: 3n * 10n ** 18n,
};

const ok = async () => null;

describe("treasury guard status", () => {
  it("shows misconfigured, not numbers, when the chain or guard does not match the config", async () => {
    const orig = console.error;
    console.error = () => {};
    try {
      const view = await createGuardStatusReader(cfg, {
        read: async () => status,
        check: async () => "GUARD_RPC_URL serves chain 1, not GUARD_CHAIN_ID 11155111",
        now: () => 0,
      })();
      expect(view).toMatchObject({ status: "misconfigured", reason: "GUARD_RPC_URL serves chain 1, not GUARD_CHAIN_ID 11155111" });
      expect(view).not.toHaveProperty("dailyCap");
    } finally {
      console.error = orig;
    }
  });

  it("formats a live read with explorer links and the claim", async () => {
    const view = await createGuardStatusReader(cfg, { read: async () => status, check: ok, now: () => 0 })();
    expect(view).toEqual({
      status: "live",
      claim: GUARD_CLAIM,
      chainId: 11155111,
      account: cfg.account,
      guard: cfg.guard,
      accountUrl: `https://sepolia.etherscan.io/address/${cfg.account}`,
      guardUrl: `https://sepolia.etherscan.io/address/${cfg.guard}`,
      unit: "SepoliaETH",
      dailyCap: "1",
      spentToday: "0.25",
      remainingToday: "0.75",
      treasuryBalance: "3",
      timeLockSeconds: 86_400,
      checkedAt: "1970-01-01T00:00:00.000Z",
    });
  });

  it("reads the chain at most once per minute", async () => {
    let reads = 0;
    let t = 0;
    const get = createGuardStatusReader(cfg, { read: async () => (reads++, status), check: ok, now: () => t });
    await get();
    t = 59_999;
    await get();
    expect(reads).toBe(1);
    t = 60_000;
    await get();
    expect(reads).toBe(2);
  });

  it("shares one read between concurrent requests", async () => {
    let reads = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const get = createGuardStatusReader(cfg, { read: async () => (reads++, await gate, status), check: ok, now: () => 0 });
    const both = Promise.all([get(), get(), get()]);
    release();
    await both;
    expect(reads).toBe(1);
  });

  it("shows unavailable, not numbers, when the chain read fails", async () => {
    const orig = console.error;
    const errors: string[] = [];
    console.error = (l: string) => errors.push(l);
    try {
      const view = await createGuardStatusReader(cfg, { read: async () => Promise.reject(Object.assign(new Error("POST https://rpc.example/KEY failed"), { shortMessage: "HTTP request failed." })), check: ok, now: () => 0 })();
      expect(view).toEqual({ status: "unavailable", claim: GUARD_CLAIM, chainId: 11155111, account: cfg.account, guard: cfg.guard, checkedAt: "1970-01-01T00:00:00.000Z" });
    } finally {
      console.error = orig;
    }
    expect(JSON.parse(errors[0]!)).toMatchObject({ event: "guard_status_failed", error: "HTTP request failed." });
    expect(errors[0]).not.toContain("KEY");
  });
});
