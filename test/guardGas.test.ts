import { GAS_ENVELOPE } from "@bloxchain/sdk";
import { foundry, sepolia } from "viem/chains";
import { describe, expect, it } from "vitest";
import { cloneSendGasLimit } from "../src/guard/bloxchain.js";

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
