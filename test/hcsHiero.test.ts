import { PrivateKey } from "@hiero-ledger/sdk";
import { describe, expect, it } from "vitest";
import { createHieroPublisher, parsePrivateKey } from "../src/hcsHiero.js";

const ecdsa = PrivateKey.generateECDSA();

describe("Hiero HCS publisher", () => {
  it("reads raw ECDSA hex and DER keys", () => {
    expect(parsePrivateKey("K", ecdsa.toStringRaw()).toStringRaw()).toBe(ecdsa.toStringRaw());
    expect(parsePrivateKey("K", ecdsa.toStringDer()).toStringRaw()).toBe(ecdsa.toStringRaw());
  });

  it("refuses a malformed key without echoing it", () => {
    let message = "";
    try {
      parsePrivateKey("HCS_OPERATOR_KEY", "not-a-key-secret123");
    } catch (err) {
      message = String(err);
    }
    expect(message).toMatch(/HCS_OPERATOR_KEY is not a DER-encoded or raw ECDSA hex private key/);
    expect(message).not.toContain("secret123");
  });

  it("builds a publisher for the configured topic without touching the network", () => {
    const env = { HCS_OPERATOR_KEY: ecdsa.toStringDer(), HCS_SUBMIT_KEY: PrivateKey.generateECDSA().toStringRaw() };
    const pub = createHieroPublisher("hedera:testnet", { topicId: "0.0.9001", operatorId: "0.0.7002" }, env);
    expect(pub.topicId).toBe("0.0.9001");
  });
});
