import { PrivateKey } from "@hiero-ledger/sdk";
import { describe, expect, it } from "vitest";
import { checkKeysNotPayingKey, checkServerKeysNotPayingKeys, createHieroPublisher, hcsKeyList, parsePrivateKey, signingKeyForCheck } from "../src/hcsHiero.js";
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

describe("checkKeysNotPayingKey", () => {
  const payTo = "0.0.5005";
  const mirror = "https://mirror.test/";
  const check = async (env: NodeJS.ProcessEnv, fetchImpl: typeof fetch, account = payTo) =>
    checkKeysNotPayingKey(mirror, account, hcsKeyList(env), fetchImpl);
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
        await check(env, fetchImpl);
      } catch (err) {
        message = String(err);
      }
      expect(message).toContain(`${name} is the paying key of ${payTo}`);
      for (const value of Object.values(env)) expect(message.toLowerCase()).not.toContain(String(value).toLowerCase());
    }
  });

  it("refuses a SIGNING_PRIVATE_KEY whose seed is the paying account's key, as Ed25519 or as ECDSA", async () => {
    const edAccount = accountKey("ED25519", ed.publicKey.toStringRaw());
    const ecdsaAccount = accountKey("ECDSA_SECP256K1", ecdsa.publicKey.toStringRaw());
    for (const [signingDer, fetchImpl] of [
      [ed.toStringDer(), edAccount],
      // An ECDSA paying key whose seed was reused as the Ed25519 signing key.
      [PrivateKey.fromBytesED25519(ecdsa.toBytesRaw()).toStringDer(), ecdsaAccount],
    ] as const) {
      let message = "";
      try {
        await checkKeysNotPayingKey(mirror, payTo, [signingKeyForCheck(signingDer)], fetchImpl);
      } catch (err) {
        message = String(err);
      }
      expect(message).toContain(`SIGNING_PRIVATE_KEY is the paying key of ${payTo}`);
      expect(message.toLowerCase()).not.toContain(signingDer.toLowerCase());
    }
    const distinct = PrivateKey.generateED25519().toStringDer();
    await expect(checkKeysNotPayingKey(mirror, payTo, [...hcsKeyList(other), signingKeyForCheck(distinct)], edAccount)).resolves.toEqual({ checked: true });
  });

  it("refuses a malformed SIGNING_PRIVATE_KEY without echoing it", () => {
    expect(() => signingKeyForCheck("nope-secret")).toThrow(/SIGNING_PRIVATE_KEY must be/);
  });

  it("passes HCS keys the paying account does not hold", async () => {
    const env = { ...other, HCS_SUBMIT_KEY: PrivateKey.generateED25519().toStringDer() };
    await expect(check(env, accountKey("ED25519", ed.publicKey.toStringRaw()))).resolves.toEqual({ checked: true });
  });

  it("skips the check, with a reason, only when the mirror node is down", async () => {
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    for (const fetchImpl of [down, answer({ _status: "boom" }, 503), answer({ _status: "slow down" }, 429)]) {
      const result = await check(other, fetchImpl);
      expect(result.checked).toBe(false);
      expect(result.checked === false && result.reason).toBeTruthy();
    }
  });

  it("refuses to start on a definite answer that leaves the check undone", async () => {
    for (const [fetchImpl, pattern] of [
      [answer({ _status: { messages: [{ message: "Not found" }] } }, 404), /returned 404 for PREFLIGHT_ACCOUNT_ID/],
      [answer({ _status: "bad" }, 400), /returned 400 for PREFLIGHT_ACCOUNT_ID/],
      [answer({ account: "0.0.9", key: { _type: "ED25519", key: ed.publicKey.toStringRaw() } }), /answered for 0\.0\.9 when asked for/],
      // A hollow account has no key on the mirror node yet.
      [answer({ account: payTo, key: null }), /shows no key for PREFLIGHT_ACCOUNT_ID/],
      // A redirect is a definite answer too. fetch throws on one under redirect: "error", as an outage would.
      [(async (_url: string | URL | Request, init?: RequestInit) => {
        if (init?.redirect === "error") throw new TypeError("fetch failed");
        return new Response(null, { status: 301, headers: { location: "https://elsewhere.test/" } });
      }) as typeof fetch, /returned 301 for PREFLIGHT_ACCOUNT_ID/],
      // A 200 the mirror node did answer, but not with JSON, is not an outage.
      [(async () => new Response("<html>portal</html>", { status: 200 })) as typeof fetch, /unreadable body for PREFLIGHT_ACCOUNT_ID/],
    ] as const) {
      await expect(check(other, fetchImpl)).rejects.toThrow(pattern);
    }
  });

  it("matches the mirror node's account to a PREFLIGHT_ACCOUNT_ID with leading zeros", async () => {
    const padded = "0.0.05005";
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ account: payTo, key: { _type: "ECDSA_SECP256K1", key: ecdsa.publicKey.toStringRaw() } }))) as typeof fetch;
    await expect(check({ HCS_OPERATOR_KEY: ecdsa.toStringDer() }, fetchImpl, padded)).rejects.toThrow(/HCS_OPERATOR_KEY is the paying key of 0\.0\.05005/);
  });

  it("names the account variable it checked, so a demo's check against the main agent says so (PAN-586)", async () => {
    const mainKey = accountKey("ED25519", ed.publicKey.toStringRaw());
    await expect(checkKeysNotPayingKey(mirror, payTo, [signingKeyForCheck(ed.toStringDer())], mainKey, 4000, "MAIN_AGENT_ACCOUNT_ID")).rejects.toThrow(
      /SIGNING_PRIVATE_KEY is the paying key of 0\.0\.5005 \(MAIN_AGENT_ACCOUNT_ID\)/,
    );
    await expect(checkKeysNotPayingKey(mirror, payTo, hcsKeyList(other), answer({ _status: "bad" }, 400), 4000, "MAIN_AGENT_ACCOUNT_ID")).rejects.toThrow(
      /returned 400 for MAIN_AGENT_ACCOUNT_ID 0\.0\.5005/,
    );
    await expect(checkKeysNotPayingKey(mirror, payTo, hcsKeyList(other), answer({ account: payTo, key: null }), 4000, "MAIN_AGENT_ACCOUNT_ID")).rejects.toThrow(
      /shows no key for MAIN_AGENT_ACCOUNT_ID/,
    );
  });

  it("refuses a malformed HCS key before reading the mirror node", async () => {
    const never = (async () => {
      throw new Error("must not be called");
    }) as typeof fetch;
    await expect(check({ HCS_OPERATOR_KEY: "nope" }, never)).rejects.toThrow(/HCS_OPERATOR_KEY is not/);
  });
});

describe("checkServerKeysNotPayingKeys", () => {
  const demoAccount = "0.0.6006";
  const mainAccount = "0.0.7007";
  const mirror = "https://mirror.test";
  const demoPaying = PrivateKey.generateED25519();
  const mainPaying = PrivateKey.generateECDSA();
  // Answers each account with its own paying key, or with a 503 when that account is listed as down.
  const mirrorFor = (down: string[] = []) => {
    const asked: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      const account = String(url).split("/").pop() ?? "";
      asked.push(account);
      if (down.includes(account)) return new Response("busy", { status: 503 });
      const key = account === mainAccount ? { _type: "ECDSA_SECP256K1", key: mainPaying.publicKey.toStringRaw() } : { _type: "ED25519", key: demoPaying.publicKey.toStringRaw() };
      return new Response(JSON.stringify({ account, key }));
    }) as typeof fetch;
    return { asked, fetchImpl };
  };
  const distinctKeys = () => [signingKeyForCheck(PrivateKey.generateED25519().toStringDer())];

  it("refuses a demo key that is the main agent's paying key, though the demo's own account passes it", async () => {
    const { asked, fetchImpl } = mirrorFor();
    const keys = [...hcsKeyList({ HCS_OPERATOR_KEY: mainPaying.toStringDer() })];
    await expect(checkServerKeysNotPayingKeys(mirror, demoAccount, mainAccount, keys, null, fetchImpl)).rejects.toThrow(
      /HCS_OPERATOR_KEY is the paying key of 0\.0\.7007 \(MAIN_AGENT_ACCOUNT_ID\)/,
    );
    expect(asked).toEqual([demoAccount, mainAccount]);
    // The same seed reused as the response-signing key is refused too.
    await expect(
      checkServerKeysNotPayingKeys(mirror, demoAccount, mainAccount, [signingKeyForCheck(PrivateKey.fromBytesED25519(mainPaying.toBytesRaw()).toStringDer())], null, fetchImpl),
    ).rejects.toThrow(/SIGNING_PRIVATE_KEY is the paying key of 0\.0\.7007/);
  });

  it("checks both accounts on a demo instance and only its own on the main instance", async () => {
    const demo = mirrorFor();
    await expect(checkServerKeysNotPayingKeys(mirror, demoAccount, mainAccount, distinctKeys(), null, demo.fetchImpl)).resolves.toEqual([
      { accountVar: "PREFLIGHT_ACCOUNT_ID", account: demoAccount, keys: ["SIGNING_PRIVATE_KEY"], checked: true },
      { accountVar: "MAIN_AGENT_ACCOUNT_ID", account: mainAccount, keys: ["SIGNING_PRIVATE_KEY"], checked: true },
    ]);
    const main = mirrorFor();
    await expect(checkServerKeysNotPayingKeys(mirror, demoAccount, null, distinctKeys(), null, main.fetchImpl)).resolves.toEqual([
      { accountVar: "PREFLIGHT_ACCOUNT_ID", account: demoAccount, keys: ["SIGNING_PRIVATE_KEY"], checked: true },
    ]);
    expect(main.asked).toEqual([demoAccount]);
  });

  it("skips only the account the mirror node could not answer for, and still refuses on the other", async () => {
    const { fetchImpl } = mirrorFor([demoAccount]);
    const results = await checkServerKeysNotPayingKeys(mirror, demoAccount, mainAccount, distinctKeys(), null, fetchImpl);
    expect(results).toEqual([
      { accountVar: "PREFLIGHT_ACCOUNT_ID", account: demoAccount, keys: ["SIGNING_PRIVATE_KEY"], checked: false, reason: `mirror node returned 503 for ${demoAccount}` },
      { accountVar: "MAIN_AGENT_ACCOUNT_ID", account: mainAccount, keys: ["SIGNING_PRIVATE_KEY"], checked: true },
    ]);
    await expect(checkServerKeysNotPayingKeys(mirror, demoAccount, mainAccount, hcsKeyList({ HCS_OPERATOR_KEY: mainPaying.toStringDer() }), null, fetchImpl)).rejects.toThrow(
      /MAIN_AGENT_ACCOUNT_ID/,
    );
  });

  it("stops the boot on a definite answer for MAIN_AGENT_ACCOUNT_ID, and skips both accounts only on an outage", async () => {
    const hollowMain = (async (url: string | URL | Request) => {
      const account = String(url).split("/").pop() ?? "";
      const key = account === mainAccount ? null : { _type: "ED25519", key: demoPaying.publicKey.toStringRaw() };
      return new Response(JSON.stringify({ account, key }));
    }) as typeof fetch;
    await expect(checkServerKeysNotPayingKeys(mirror, demoAccount, mainAccount, distinctKeys(), null, hollowMain)).rejects.toThrow(
      /shows no key for MAIN_AGENT_ACCOUNT_ID 0\.0\.7007/,
    );
    const { fetchImpl } = mirrorFor([demoAccount, mainAccount]);
    const results = await checkServerKeysNotPayingKeys(mirror, demoAccount, mainAccount, distinctKeys(), null, fetchImpl);
    expect(results.map((r) => [r.accountVar, r.checked])).toEqual([
      ["PREFLIGHT_ACCOUNT_ID", false],
      ["MAIN_AGENT_ACCOUNT_ID", false],
    ]);
  });

  it("refuses a demo PREFLIGHT_PRIVATE_KEY that is the main agent's paying key, checked against the main account only", async () => {
    const { asked, fetchImpl } = mirrorFor();
    // The demo's own paying key is its own account's key: checked against MAIN_AGENT_ACCOUNT_ID only, it passes.
    await expect(checkServerKeysNotPayingKeys(mirror, demoAccount, mainAccount, [], ["PREFLIGHT_PRIVATE_KEY", demoPaying], fetchImpl)).resolves.toEqual([
      { accountVar: "MAIN_AGENT_ACCOUNT_ID", account: mainAccount, keys: ["PREFLIGHT_PRIVATE_KEY"], checked: true },
    ]);
    expect(asked).toEqual([mainAccount]);
    await expect(checkServerKeysNotPayingKeys(mirror, demoAccount, mainAccount, distinctKeys(), ["PREFLIGHT_PRIVATE_KEY", mainPaying], fetchImpl)).rejects.toThrow(
      /PREFLIGHT_PRIVATE_KEY is the paying key of 0\.0\.7007 \(MAIN_AGENT_ACCOUNT_ID\)/,
    );
    // On the main instance it is the paying key itself, compared directly elsewhere, never read here.
    const main = mirrorFor();
    await expect(checkServerKeysNotPayingKeys(mirror, demoAccount, null, [], ["PREFLIGHT_PRIVATE_KEY", demoPaying], main.fetchImpl)).resolves.toEqual([]);
    expect(main.asked).toEqual([]);
  });

  it("reads nothing when the instance holds no keys", async () => {
    const { asked, fetchImpl } = mirrorFor();
    await expect(checkServerKeysNotPayingKeys(mirror, demoAccount, mainAccount, [], null, fetchImpl)).resolves.toEqual([]);
    expect(asked).toEqual([]);
  });
});
