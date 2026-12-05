// The real HCS publisher, on the Hiero JS SDK. Keys come from env only:
// HCS_OPERATOR_KEY pays the fee; HCS_SUBMIT_KEY also signs when the topic has a
// submit key. Neither is the key that holds the agent's float, and neither may be the
// response-signing key: the plan keeps paying, signing and HCS keys distinct (Plan &
// Requirements, "Keys: three separate keys"; PAN-579).

import { Client, PrivateKey, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import type { HcsConfig, HederaNetwork } from "./config.js";
import type { HcsPublisher } from "./hcs.js";
import { ed25519Seed } from "./signing.js";

/** Raw 64-character hex is read as ECDSA; anything else as DER (302...). */
export function parsePrivateKey(name: string, raw: string): PrivateKey {
  const text = raw.trim();
  try {
    return /^(0x)?[0-9a-fA-F]{64}$/.test(text) ? PrivateKey.fromStringECDSA(text) : PrivateKey.fromStringDer(text);
  } catch {
    // Never echo the value: it is a private key.
    throw new Error(`${name} is not a DER-encoded or raw ECDSA hex private key`);
  }
}

/**
 * Refuses an HCS key built from the response-signing key's secret (`signingPublicKey` is its raw
 * 32-byte Ed25519 public key, hex). The HCS key's 32 secret bytes are read as an Ed25519 seed,
 * so the signing seed is caught whether it arrives as Ed25519 DER or as raw hex, which
 * parsePrivateKey reads as ECDSA.
 */
function assertNotSigningKey(name: string, key: PrivateKey, signingPublicKey: string): void {
  const asEd25519 = PrivateKey.fromBytesED25519(key.toBytesRaw()).publicKey.toBytesRaw();
  if (Buffer.from(asEd25519).toString("hex") === signingPublicKey.toLowerCase()) {
    throw new Error(`${name} is the response-signing key; give HCS its own key`);
  }
}

function readHcsKeys(env: NodeJS.ProcessEnv): { operatorKey: PrivateKey; submitKey: PrivateKey | null } {
  const submitRaw = env.HCS_SUBMIT_KEY?.trim() ?? "";
  return {
    operatorKey: parsePrivateKey("HCS_OPERATOR_KEY", env.HCS_OPERATOR_KEY ?? ""),
    submitKey: submitRaw === "" ? null : parsePrivateKey("HCS_SUBMIT_KEY", submitRaw),
  };
}

/** Hex public keys the key's 32 secret bytes give as Ed25519 and as ECDSA (compressed), the mirror node's forms. */
function publicKeysOfSecret(key: PrivateKey): string[] {
  // An Ed25519 seed outside the secp256k1 range (odds about 2^-128) throws here, and the boot
  // stops: that fails closed, where skipping the ECDSA form would not.
  const secret = key.toBytesRaw();
  return [PrivateKey.fromBytesED25519(secret), PrivateKey.fromBytesECDSA(secret)].map((k) =>
    Buffer.from(k.publicKey.toBytesRaw()).toString("hex"),
  );
}

/** A key to check against the paying account, with the env variable that names it in errors. */
export type NamedKey = readonly [name: string, key: PrivateKey];

/** HCS_OPERATOR_KEY and, when set, HCS_SUBMIT_KEY. A malformed key throws without echoing it. */
export function hcsKeyList(env: NodeJS.ProcessEnv = process.env): NamedKey[] {
  const { operatorKey, submitKey } = readHcsKeys(env);
  return submitKey ? [["HCS_OPERATOR_KEY", operatorKey], ["HCS_SUBMIT_KEY", submitKey]] : [["HCS_OPERATOR_KEY", operatorKey]];
}

/** SIGNING_PRIVATE_KEY's Ed25519 seed as a Hiero key, for checkKeysNotPayingKey (PAN-585). */
export function signingKeyForCheck(signingPrivateKey: string): NamedKey {
  return ["SIGNING_PRIVATE_KEY", PrivateKey.fromBytesED25519(ed25519Seed(signingPrivateKey))];
}

function accountNumber(id: unknown): number {
  return typeof id === "string" && /^0\.0\.\d+$/.test(id) ? Number(id.slice(4)) : Number.NaN;
}

export type PayingKeyCheck = { checked: true } | { checked: false; reason: string };

/**
 * Refuses an HCS key (PAN-581) or the response-signing key (PAN-585) that is the paying key. The
 * service may not hold PREFLIGHT_PRIVATE_KEY (mainnet never does; the testnet deploy does since
 * PAN-592, and index.ts compares it directly), so it reads the paying account's key from the mirror
 * node and looks for each key's public key in it, as Ed25519 and as ECDSA: a seed reused under the other
 * curve is still the paying secret, and a key list arrives protobuf-encoded with each member's
 * raw bytes inside. Throws on a match, and on any definite mirror answer that leaves the check
 * undone (a 3xx, a 4xx, a body that is not JSON, another account, no key). Returns checked: false, with the reason, only when
 * the mirror node is down (a network error, a 5xx or a 429); the caller logs that loudly and starts.
 * accountVar names the env variable that holds payTo, so a demo's check against MAIN_AGENT_ACCOUNT_ID
 * (PAN-586) says which account it read.
 */
export async function checkKeysNotPayingKey(
  mirrorUrl: string,
  payTo: string,
  keys: readonly NamedKey[],
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 4000,
  accountVar = "PREFLIGHT_ACCOUNT_ID",
): Promise<PayingKeyCheck> {
  const url = `${mirrorUrl.replace(/\/+$/, "")}/api/v1/accounts/${payTo}`;
  let status: number;
  let text: string | null;
  try {
    // "manual", not "error": fetch throws on a redirect under "error", which would read as an outage and skip the check.
    const res = await fetchImpl(url, { headers: { accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    status = res.status;
    text = res.ok ? await res.text() : null;
  } catch (err) {
    return { checked: false, reason: `mirror node could not be read for ${payTo}: ${err instanceof Error ? err.message : String(err)}` };
  }
  // Parsed outside the outage catch: a 200 that is not JSON is a wrong answer, not an outage.
  type AccountBody = { account?: unknown; key?: { key?: unknown } | null } | null;
  let body: AccountBody = null;
  if (text !== null) {
    try {
      body = JSON.parse(text) as AccountBody;
    } catch {
      throw new Error(`mirror node returned an unreadable body for ${accountVar} ${payTo}; check MIRROR_NODE_URL`);
    }
  }
  // Only an outage skips. Any other answer is definite about this account, so it stops the boot.
  if (status >= 500 || status === 429) return { checked: false, reason: `mirror node returned ${status} for ${payTo}` };
  if (!body) throw new Error(`mirror node returned ${status} for ${accountVar} ${payTo}; check MIRROR_NODE_URL and ${accountVar}`);
  // Compared as numbers: the mirror node answers 0.0.0123 as 0.0.123.
  if (accountNumber(body.account) !== accountNumber(payTo)) {
    throw new Error(`mirror node answered for ${String(body.account)} when asked for ${accountVar} ${payTo}`);
  }
  if (typeof body.key?.key !== "string") {
    throw new Error(`mirror node shows no key for ${accountVar} ${payTo}, so its keys cannot be checked against it`);
  }
  const accountKey = body.key.key.toLowerCase();
  for (const [name, key] of keys) {
    if (publicKeysOfSecret(key).some((pub) => accountKey.includes(pub))) {
      throw new Error(`${name} is the paying key of ${payTo} (${accountVar}); give it its own key`);
    }
  }
  return { checked: true };
}

export type AccountKeyCheck = { accountVar: string; account: string; keys: string[] } & PayingKeyCheck;

/**
 * Runs checkKeysNotPayingKey against PREFLIGHT_ACCOUNT_ID and, on a demo instance, against
 * MAIN_AGENT_ACCOUNT_ID too: a demo key that is the main agent's paying key would drain the real
 * agent, not the demo's stage float (PAN-586). Each account keeps the same fail-closed rules, so a
 * match or a definite mirror answer on either throws. payingKey is PREFLIGHT_PRIVATE_KEY when it
 * shares this env: it is this instance's own paying key, so it is checked against
 * MAIN_AGENT_ACCOUNT_ID only. Returns one result per account read, none when there is nothing to check.
 */
export async function checkServerKeysNotPayingKeys(
  mirrorUrl: string,
  payTo: string,
  mainAgentAccountId: string | null,
  keys: readonly NamedKey[],
  payingKey: NamedKey | null,
  fetchImpl: typeof fetch = fetch,
): Promise<AccountKeyCheck[]> {
  const checks: Array<[accountVar: string, account: string, keys: readonly NamedKey[]]> = [["PREFLIGHT_ACCOUNT_ID", payTo, keys]];
  if (mainAgentAccountId) checks.push(["MAIN_AGENT_ACCOUNT_ID", mainAgentAccountId, payingKey ? [...keys, payingKey] : keys]);
  const results: AccountKeyCheck[] = [];
  for (const [accountVar, account, accountKeys] of checks) {
    if (accountKeys.length === 0) continue;
    results.push({ accountVar, account, keys: accountKeys.map(([name]) => name), ...(await checkKeysNotPayingKey(mirrorUrl, account, accountKeys, fetchImpl, undefined, accountVar)) });
  }
  return results;
}

export function createHieroPublisher(
  network: HederaNetwork,
  hcs: HcsConfig,
  signingPublicKey: string,
  env: NodeJS.ProcessEnv = process.env,
): HcsPublisher {
  const { operatorKey, submitKey } = readHcsKeys(env);
  assertNotSigningKey("HCS_OPERATOR_KEY", operatorKey, signingPublicKey);
  if (submitKey) assertNotSigningKey("HCS_SUBMIT_KEY", submitKey, signingPublicKey);
  const client = (network === "hedera:mainnet" ? Client.forMainnet() : Client.forTestnet())
    .setOperator(hcs.operatorId, operatorKey)
    .setRequestTimeout(30_000);

  return {
    topicId: hcs.topicId,
    async submit(message) {
      const tx = new TopicMessageSubmitTransaction().setTopicId(hcs.topicId).setMessage(message).freezeWith(client);
      if (submitKey) await tx.sign(submitKey);
      const response = await tx.execute(client);
      const receipt = await response.getReceipt(client);
      if (receipt.topicSequenceNumber === null) throw new Error("HCS receipt has no topic sequence number");
      return { sequenceNumber: receipt.topicSequenceNumber.toNumber(), transactionId: response.transactionId.toString() };
    },
  };
}
