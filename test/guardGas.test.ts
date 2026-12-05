import { GAS_ENVELOPE } from "@bloxchain/sdk";
import { foundry, sepolia } from "viem/chains";
import { describe, expect, it } from "vitest";
import { cloneSendGasLimit, explainCloneFailure, gasProfileFor } from "../src/guard/bloxchain.js";

describe("cloneSendGasLimit", () => {
  // Sepolia's clone uses about 76.7M gas since its repricing; at the 16.7M cap, initialize
  // runs out of gas and the factory reverts OperationFailed (PAN-572, Dec 5, 2026).
  it("sends Sepolia's clone with Bloxchain's declared 100M limit", () => {
    expect(cloneSendGasLimit(sepolia.id)).toBe(100_000_000n);
  });

  it("keeps the EIP-7825 cap on a chain Bloxchain has not declared", () => {
    expect(cloneSendGasLimit(foundry.id)).toBe(GAS_ENVELOPE.cloneSendGasLimit);
  });
});

describe("gasProfileFor", () => {
  // Simulated on Sepolia: role batch 15.0M, agentPay 1.82M. The anvil profile is far below.
  it("gives Sepolia limits above its measured gas", () => {
    const gas = gasProfileFor(sepolia.id);
    expect(gas.configOuter).toBeGreaterThan(15_003_028n);
    expect(gas.configInner).toBeLessThan(gas.configOuter);
    expect(gas.payOuter).toBeGreaterThan(1_822_023n);
    expect(gas.payInner).toBeLessThan(gas.payOuter);
  });

  it("keeps the anvil-measured limits on a local chain", () => {
    expect(gasProfileFor(foundry.id)).toMatchObject({ payOuter: 800_000n, configOuter: 8_000_000n });
  });
});

describe("explainCloneFailure", () => {
  const opFailed = new Error('The contract function "cloneBlox" reverted. Error: OperationFailed()');

  it("names the RPC gas shortfall for OperationFailed on Sepolia", () => {
    const out = explainCloneFailure(sepolia.id, opFailed) as Error;
    expect(out.message).toMatch(/nothing was sent/);
    expect(out.message).toMatch(/100000000/);
    expect(out.message).toMatch(/Original error: .*OperationFailed/);
    expect(out.cause).toBe(opFailed);
  });

  it("passes OperationFailed through unchanged on a local chain", () => {
    expect(explainCloneFailure(foundry.id, opFailed)).toBe(opFailed);
  });

  it("passes any other Sepolia error through unchanged", () => {
    const other = new Error("insufficient funds for gas * price + value");
    expect(explainCloneFailure(sepolia.id, other)).toBe(other);
  });
});
