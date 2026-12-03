import { PrivateKey } from "@hiero-ledger/sdk";
import { describe, expect, it } from "vitest";
import { checkHcsKeysNotPayingKey, createHieroPublisher, parsePrivateKey } from "../src/hcsHiero.js";
import { createSigner } from "../src/signing.js";

const ecdsa = PrivateKey.generateECDSA();
const hcs = { topicId: "0.0.9001", operatorId: "0.0.7002" };
const signingKey = PrivateKey.generateED25519();
// SIGNING_PRIVATE_KEY in its Hedera DER form; the signer reports the raw public key.
const signer = createSigner(signingKey.toStringDer(), "hedera:testnet");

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
    const pub = createHieroPublisher("hedera:testnet", hcs, signer.publicKey, env);
    expect(pub.topicId).toBe("0.0.9001");
  });

  it("refuses an operator or submit key that is the response-signing key, without echoing it", () => {
    const reused = signingKey.toStringDer();
    // The same seed as raw hex parses as ECDSA, with a different public key; it is still refused.
    const rawSeed = signingKey.toStringRaw();
    for (const env of [
      { HCS_OPERATOR_KEY: reused },
      { HCS_OPERATOR_KEY: ecdsa.toStringDer(), HCS_SUBMIT_KEY: reused },
      { HCS_OPERATOR_KEY: rawSeed },
      { HCS_OPERATOR_KEY: ecdsa.toStringDer(), HCS_SUBMIT_KEY: `0x${rawSeed.toUpperCase()}` },
    ]) {
      const name = env.HCS_SUBMIT_KEY ? "HCS_SUBMIT_KEY" : "HCS_OPERATOR_KEY";
      let message = "";
      try {
        createHieroPublisher("hedera:testnet", hcs, signer.publicKey, env);
      } catch (err) {
        message = String(err);
      }
      expect(message).toContain(`${name} is the response-signing key`);
      expect(message).not.toContain(reused);
      expect(message.toLowerCase()).not.toContain(rawSeed);
    }
    // An unrelated Ed25519 operator key is fine.
    expect(() => createHieroPublisher("hedera:testnet", hcs, signer.publicKey, { HCS_OPERATOR_KEY: PrivateKey.generateED25519().toStringDer() })).not.toThrow();
  });
});

describe("checkHcsKeysNotPayingKey", () => {
  const payTo = "0.0.5005";
  const mirror = "https://mirror.test/";
  const answer = (body: unknown, status = 200) =>
    (async (url: string | URL | Request) => {
      expect(String(url)).toBe(`https://mirror.test/api/v1/accounts/${payTo}`);
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
  const accountKey = (type: string, key: string) => answer({ account: payTo, key: { _type: type, key } });
  const ed = PrivateKey.generateED25519();
  const other = { HCS_OPERATOR_KEY: PrivateKey.generateECDSA().toStringDer() };

  it("refuses an operator or submit key whose public key is the paying account's key, without echoing it", async () => {
    const cases: Array<[NodeJS.ProcessEnv, typeof fetch, string]> = [
      [{ HCS_OPERATOR_KEY: ecdsa.toStringDer() }, accountKey("ECDSA_SECP256K1", ecdsa.publicKey.toStringRaw()), "HCS_OPERATOR_KEY"],
      [{ ...other, HCS_SUBMIT_KEY: ed.toStringDer() }, accountKey("ED25519", ed.publicKey.toStringRaw()), "HCS_SUBMIT_KEY"],
      // The paying key is Ed25519; the same seed given as raw hex parses as ECDSA, and is still refused.
      [{ HCS_OPERATOR_KEY: ed.toStringRaw() }, accountKey("ED25519", ed.publicKey.toStringRaw()), "HCS_OPERATOR_KEY"],
      // The reverse: an ECDSA paying key whose seed is given as an Ed25519 DER key.
      [{ HCS_OPERATOR_KEY: PrivateKey.fromBytesED25519(ecdsa.toBytesRaw()).toStringDer() }, accountKey("ECDSA_SECP256K1", ecdsa.publicKey.toStringRaw()), "HCS_OPERATOR_KEY"],
      // A key list or threshold key arrives protobuf-encoded, with each member's raw bytes inside.
      [{ HCS_OPERATOR_KEY: ecdsa.toStringRaw() }, accountKey("ProtobufEncoded", `32250a233a21${ecdsa.publicKey.toStringRaw().toUpperCase()}`), "HCS_OPERATOR_KEY"],
    ];
    for (const [env, fetchImpl, name] of cases) {
      let message = "";
      try {
        await checkHcsKeysNotPayingKey(mirror, payTo, env, fetchImpl);
      } catch (err) {
        message = String(err);
      }
      expect(message).toContain(`${name} is the paying key of ${payTo}`);
      for (const value of Object.values(env)) expect(message.toLowerCase()).not.toContain(String(value).toLowerCase());
    }
  });

  it("passes HCS keys the paying account does not hold", async () => {
    const env = { ...other, HCS_SUBMIT_KEY: PrivateKey.generateED25519().toStringDer() };
    await expect(checkHcsKeysNotPayingKey(mirror, payTo, env, accountKey("ED25519", ed.publicKey.toStringRaw()))).resolves.toEqual({ checked: true });
  });

  it("skips the check, with a reason, when the mirror node cannot answer for the account", async () => {
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    for (const fetchImpl of [down, answer({ _status: "boom" }, 503), answer({ account: "0.0.9", key: { _type: "ED25519", key: ed.publicKey.toStringRaw() } }), answer({ account: payTo, key: null })]) {
      const result = await checkHcsKeysNotPayingKey(mirror, payTo, other, fetchImpl);
      expect(result.checked).toBe(false);
      expect(result.checked === false && result.reason).toBeTruthy();
    }
  });

  it("refuses a malformed HCS key before reading the mirror node", async () => {
    const never = (async () => {
      throw new Error("must not be called");
    }) as typeof fetch;
    await expect(checkHcsKeysNotPayingKey(mirror, payTo, { HCS_OPERATOR_KEY: "nope" }, never)).rejects.toThrow(/HCS_OPERATOR_KEY is not/);
  });
});
