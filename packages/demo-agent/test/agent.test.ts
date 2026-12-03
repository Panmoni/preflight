import type { CheckResult } from "preflight-agent";
import { describe, expect, it, vi } from "vitest";
import { runTrades, type Trade } from "../src/agent.js";

const result = (check: "token" | "address", verdict: CheckResult["verdict"], reasons: string[] = []): CheckResult => ({
  checkId: `chk_${check}`,
  check,
  tier: "quick",
  network: "hedera:testnet",
  verdict,
  score: verdict === "block" ? 90 : verdict === "warn" ? 40 : 5,
  confidence: "high",
  reasons,
  findings: [],
  evidence: [],
  checkedAt: "2026-12-03T00:00:00Z",
  signature: { alg: "ed25519", publicKey: "pk", value: "sig" },
  payment: { transaction: `0.0.7001@1764786300.${check === "token" ? 1 : 2}`, settled: true },
});

function fakePreflight(verdicts: { token?: Record<string, CheckResult["verdict"]>; address?: Record<string, CheckResult["verdict"]> }) {
  return {
    checkToken: vi.fn(async ({ tokenId }: { tokenId: string }) => result("token", verdicts.token?.[tokenId] ?? "allow", [`token ${tokenId}`])),
    checkAddress: vi.fn(async ({ address }: { address: string }) => result("address", verdicts.address?.[address] ?? "allow", [`account ${address}`])),
  };
}

const buy = (tokenId: string, counterparty?: string): Trade => ({ tokenId, amountUsd: 1, ...(counterparty ? { counterparty } : {}) });

describe("runTrades", () => {
  it("trades on allow and warn, and refuses on block", async () => {
    const preflight = fakePreflight({ token: { "0.0.2": "warn", "0.0.3": "block" } });
    const execute = vi.fn(async (t: Trade) => `paper fill ${t.tokenId}`);
    const outcomes = await runTrades([buy("0.0.1"), buy("0.0.2"), buy("0.0.3")], { preflight, execute });

    expect(outcomes.map((o) => o.action)).toEqual(["traded", "traded", "refused"]);
    expect(execute.mock.calls.map(([t]) => t.tokenId)).toEqual(["0.0.1", "0.0.2"]);
    const refused = outcomes[2]!;
    expect(refused.action === "refused" && refused.reason).toContain("blocked the token: token 0.0.3");
  });

  it("checks the counterparty too, and refuses when it is blocked", async () => {
    const preflight = fakePreflight({ address: { "0.0.666": "block" } });
    const execute = vi.fn(async () => "filled");
    const outcomes = await runTrades([buy("0.0.1", "0.0.666")], { preflight, execute });

    expect(preflight.checkAddress).toHaveBeenCalledWith({ address: "0.0.666", tier: "quick" });
    expect(outcomes[0]).toMatchObject({ action: "refused" });
    expect(outcomes[0]!.checks.map((c) => c.check)).toEqual(["token", "address"]);
    expect(execute).not.toHaveBeenCalled();
  });

  it("buys no address check once the token is blocked", async () => {
    const preflight = fakePreflight({ token: { "0.0.3": "block" } });
    const execute = vi.fn(async () => "filled");
    const outcomes = await runTrades([buy("0.0.3", "0.0.666")], { preflight, execute });
    expect(preflight.checkAddress).not.toHaveBeenCalled();
    expect(outcomes[0]).toMatchObject({ action: "refused" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("fails closed when the counterparty check returns no verdict, keeping the paid token check", async () => {
    const preflight = fakePreflight({});
    preflight.checkAddress.mockRejectedValueOnce(Object.assign(new Error("Preflight timed out"), { paymentTx: "0.0.7001@1764786300.8" }));
    const execute = vi.fn(async () => "filled");
    const outcomes = await runTrades([buy("0.0.1", "0.0.666")], { preflight, execute });

    const only = outcomes[0]!;
    expect(only.action === "refused" && only.reason).toContain("no verdict, so no trade: Preflight timed out (payment 0.0.7001@1764786300.8 sent");
    expect(only.checks.map((c) => c.check)).toEqual(["token"]);
    expect(execute).not.toHaveBeenCalled();
  });

  it("fails closed when a check returns no verdict, names the sent payment, and goes on", async () => {
    const preflight = fakePreflight({});
    preflight.checkToken.mockRejectedValueOnce(Object.assign(new Error("Preflight answered 503"), { paymentTx: "0.0.7001@1764786300.9" }));
    const execute = vi.fn(async () => "filled");
    const lines: string[] = [];
    const outcomes = await runTrades([buy("0.0.1"), buy("0.0.2")], { preflight, execute, log: (l) => lines.push(l) });

    expect(outcomes.map((o) => o.action)).toEqual(["refused", "traded"]);
    const first = outcomes[0]!;
    expect(first.action === "refused" && first.reason).toContain("no verdict, so no trade: Preflight answered 503 (payment 0.0.7001@1764786300.9 sent");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(lines[0]).toMatch(/^REFUSED buy \$1 of 0\.0\.1/);
  });

  it("passes the tier and logs each paid check", async () => {
    const preflight = fakePreflight({});
    const lines: string[] = [];
    await runTrades([{ ...buy("0.0.1"), note: "USDC" }], { preflight, execute: async () => "filled", tier: "standard", log: (l) => lines.push(l) });

    expect(preflight.checkToken).toHaveBeenCalledWith({ tokenId: "0.0.1", tier: "standard" });
    expect(lines).toEqual(["  checked token allow (score 5): token 0.0.1, paid in 0.0.7001@1764786300.1", "TRADED USDC: buy $1 of 0.0.1 — filled"]);
  });
});
