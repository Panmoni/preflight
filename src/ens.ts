// ENS over plain JSON-RPC: the counterparty's primary name, checked both ways by
// the Universal Resolver, as evidence for a verdict; and the text records that
// point Preflight's own name at its agent card. ABI-encoded by hand, like
// erc8004.ts, so the service needs no EVM library. Selectors are keccak-256 of
// the signatures, computed with viem 2.58 and pinned here; the test vectors in
// test/ens.test.ts came from viem too.

import { createHash } from "node:crypto";

export type EnsNetwork = "mainnet" | "sepolia";

/** ENS Universal Resolver: the same proxy address on mainnet and Sepolia (docs.ens.domains/resolvers/universal). */
export const UNIVERSAL_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
/** SLIP-44 coin type for Ethereum: the primary name most addresses set. */
export const ETH_COIN_TYPE = 60;

/** reverse(bytes lookupAddress, uint256 coinType) returns (string primary, address resolver, address reverseResolver) — ENSIP-23 */
const REVERSE_SELECTOR = "5d78a217";
/** resolve(bytes name, bytes data) returns (bytes result, address resolver) */
const RESOLVE_SELECTOR = "9061b923";
/** text(bytes32 node, string key) returns (string) — ENSIP-5 */
const TEXT_SELECTOR = "59d1d43c";

/** ReverseAddressMismatch(string primary, bytes primaryAddress): a reverse record whose name resolves elsewhere. */
const REVERSE_ADDRESS_MISMATCH = "0xef9c03ce";
/** OffchainLookup(...): the name needs CCIP-Read (EIP-3668), which this client does not follow. */
const OFFCHAIN_LOOKUP = "0x556f1830";
/** ResolverNotFound(bytes): the name has no resolver. */
const RESOLVER_NOT_FOUND = "0x77209fe8";
/**
 * Reverts that mean "no usable name", as viem's getEnsName treats them: ResolverNotFound,
 * ResolverNotContract, UnsupportedResolverProfile, ResolverError and HttpError.
 */
const NO_NAME_ERRORS = new Set([RESOLVER_NOT_FOUND, "0x1e9535f2", "0x7b1c461b", "0x95c0c752", "0x01800152"]);

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const MAX_NAME_LENGTH = 255;
const DEFAULT_TIMEOUT_MS = 4_000;

const word = (n: bigint | number) => BigInt(n).toString(16).padStart(64, "0");

function encodeBytes(hex: string): string {
  return word(hex.length / 2) + hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
}

function keccak256(data: Buffer): Buffer {
  return createHash("keccak-256").update(data).digest();
}

/** ENSIP-1 namehash. The name must already be normalised (ENSIP-15). */
export function namehash(name: string): string {
  let node: Buffer = Buffer.alloc(32);
  if (name !== "") {
    for (const label of name.split(".").reverse()) {
      node = keccak256(Buffer.concat([node, keccak256(Buffer.from(label, "utf8"))]));
    }
  }
  return "0x" + node.toString("hex");
}

/** DNS wire format, as the Universal Resolver takes names (ENSIP-10). */
export function dnsEncode(name: string): string {
  const parts = name.split(".").map((label) => {
    const bytes = Buffer.from(label, "utf8");
    if (bytes.length === 0 || bytes.length > 255) throw new Error(`ENS label "${label}" must be 1 to 255 bytes`);
    return Buffer.concat([Buffer.from([bytes.length]), bytes]);
  });
  return "0x" + Buffer.concat([...parts, Buffer.from([0])]).toString("hex");
}

export function encodeReverse(address: string, coinType = ETH_COIN_TYPE): string {
  if (!ADDRESS.test(address)) throw new Error(`Not an EVM address: ${address}`);
  return "0x" + REVERSE_SELECTOR + word(64) + word(coinType) + encodeBytes(address.slice(2).toLowerCase());
}

/** resolve(dnsEncode(name), text(namehash(name), key)) */
export function encodeResolveText(name: string, key: string): string {
  const inner = TEXT_SELECTOR + namehash(name).slice(2) + word(64) + encodeBytes(Buffer.from(key, "utf8").toString("hex"));
  const encodedName = encodeBytes(dnsEncode(name).slice(2));
  return "0x" + RESOLVE_SELECTOR + word(64) + word(64 + encodedName.length / 2) + encodedName + encodeBytes(inner);
}

/** The dynamic `bytes`/`string` whose offset sits in head word `index` of `hex` (no 0x). */
function readDynamic(hex: string, index: number): Buffer {
  const offset = Number(BigInt("0x" + hex.slice(index * 64, index * 64 + 64))) * 2;
  const length = Number(BigInt("0x" + hex.slice(offset, offset + 64))) * 2;
  const start = offset + 64;
  if (!Number.isSafeInteger(start + length) || start + length > hex.length) throw new Error("ABI data is truncated");
  return Buffer.from(hex.slice(start, start + length), "hex");
}

function strip0x(hex: string): string {
  if (!/^0x([0-9a-fA-F]{2})*$/.test(hex)) throw new Error("Not hex data");
  return hex.slice(2);
}

/** The text value from a resolve(name, text(...)) result. */
export function decodeResolvedText(result: string): string {
  const inner = readDynamic(strip0x(result), 0).toString("hex");
  return readDynamic(inner, 0).toString("utf8");
}

/**
 * An on-chain name is untrusted text, and a verified one must be cited exactly as it
 * resolved: altering it could name someone else. So a name is shown whole or not at
 * all. Refused: whitespace, control and format characters (newlines, bidi overrides),
 * except the zero-width joiner that ENSIP-15 allows in emoji sequences, and anything
 * over 255 code points.
 */
function safeName(raw: string): boolean {
  return [...raw].length <= MAX_NAME_LENGTH && !/[\s\p{Cc}\p{Cf}]/u.test(raw.replaceAll("\u200d", ""));
}

// ERC-7930 interoperable address for an eip155 chain: version 1, chain type 0,
// the chain ID in minimal big-endian bytes, then the 20-byte address.
export function erc7930Address(chainId: number, address: string): string {
  if (!ADDRESS.test(address)) throw new Error(`Not an EVM address: ${address}`);
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error(`Not a chain ID: ${chainId}`);
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = "0" + ref;
  const len = (n: number) => n.toString(16).padStart(2, "0");
  return "0x" + "0001" + "0000" + len(ref.length / 2) + ref + len(20) + address.slice(2).toLowerCase();
}

/** ENSIP-25 text-record key linking an ENS name to an ERC-8004 registry entry. Its value is "1". */
export function agentRegistrationKey(chainId: number, registry: string, agentId: number): string {
  return `agent-registration[${erc7930Address(chainId, registry)}][${agentId}]`;
}

export type EnsSignal =
  /** The address's primary name resolves back to the same address. */
  | { status: "verified"; address: string; name: string }
  /** No primary name: true of most addresses. */
  | { status: "none"; address: string }
  /**
   * A reverse record names something that does not resolve back: anyone can claim any
   * name this way. The claimed text is attacker-chosen, so it is not kept.
   */
  | { status: "unverified"; address: string }
  /** The lookup could not finish (RPC down, timeout, an offchain name). */
  | { status: "unavailable"; address: string; reason: string };

/** The revert data in a JSON-RPC error: nodes put it in error.data or error.data.data. */
function revertData(error: unknown): string | null {
  const data = (error as { data?: unknown } | null)?.data;
  if (typeof data === "string") return data;
  const nested = (data as { data?: unknown } | null)?.data;
  return typeof nested === "string" ? nested : null;
}

/** One eth_call. Errors never carry the RPC URL: hosted RPC URLs embed an API key. */
async function ethCall(
  rpcUrl: string,
  to: string,
  data: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ result: string } | { revert: string } | { failure: string }> {
  let res: Response;
  try {
    res = await fetchImpl(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    return { failure: name === "TimeoutError" || name === "AbortError" ? `RPC timed out after ${timeoutMs} ms` : "RPC request failed" };
  }
  if (!res.ok) return { failure: `RPC returned HTTP ${res.status}` };
  let body: { result?: unknown; error?: unknown };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    return { failure: "RPC returned a body that is not JSON" };
  }
  if (typeof body !== "object" || body === null) return { failure: "RPC returned a body that is not a JSON-RPC object" };
  if (typeof body.result === "string") return { result: body.result };
  const revert = revertData(body.error);
  if (revert !== null) return { revert };
  return { failure: "RPC returned an error without revert data" };
}

/**
 * The address's ENS primary name on Ethereum (coin type 60), verified both ways: the
 * Universal Resolver reverse-resolves the address, then forward-resolves the name and
 * reverts if it points elsewhere. Never throws for a lookup failure; it says so instead.
 */
export async function lookupPrimaryName(
  rpcUrl: string,
  address: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<EnsSignal> {
  if (!ADDRESS.test(address)) return { status: "unavailable", address, reason: "not an EVM address" };
  const call = await ethCall(rpcUrl, UNIVERSAL_RESOLVER, encodeReverse(address), fetchImpl, timeoutMs);
  try {
    if ("failure" in call) return { status: "unavailable", address, reason: call.failure };
    if ("revert" in call) {
      const selector = call.revert.slice(0, 10).toLowerCase();
      if (selector === REVERSE_ADDRESS_MISMATCH) return { status: "unverified", address };
      if (NO_NAME_ERRORS.has(selector)) return { status: "none", address };
      if (selector === OFFCHAIN_LOOKUP) return { status: "unavailable", address, reason: "the name is stored offchain (CCIP-Read), which this check does not follow" };
      return { status: "unavailable", address, reason: `the resolver reverted with ${selector}` };
    }
    const name = readDynamic(strip0x(call.result), 0).toString("utf8");
    if (name === "") return { status: "none", address };
    if (!safeName(name)) return { status: "unavailable", address, reason: "its primary name has characters that cannot be shown safely" };
    return { status: "verified", address, name };
  } catch {
    return { status: "unavailable", address, reason: "RPC returned malformed ABI data" };
  }
}

/**
 * One text record of a name, read through the Universal Resolver. Null when the name has
 * no resolver; an empty string when the record is unset. Throws on any other failure,
 * naming the revert selector.
 */
export async function resolveText(
  rpcUrl: string,
  name: string,
  key: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<string | null> {
  const call = await ethCall(rpcUrl, UNIVERSAL_RESOLVER, encodeResolveText(name, key), fetchImpl, timeoutMs);
  if ("failure" in call) throw new Error(call.failure);
  if ("revert" in call) {
    if (call.revert.slice(0, 10).toLowerCase() === RESOLVER_NOT_FOUND) return null;
    throw new Error(`the resolver reverted with ${call.revert.slice(0, 10)}`);
  }
  return decodeResolvedText(call.result);
}

function appUrl(network: EnsNetwork, name: string): string {
  return `https://${network === "sepolia" ? "sepolia." : ""}app.ens.domains/${encodeURIComponent(name)}`;
}

/**
 * Plain-language reasons and evidence links for a verdict. Only a verified name is cited
 * with a link. No name, or a failed lookup, is neutral: never a flag by itself.
 */
export function ensEvidence(signal: EnsSignal, network: EnsNetwork): { reasons: string[]; evidence: string[] } {
  const where = network === "mainnet" ? "ENS" : `ENS (${network})`;
  switch (signal.status) {
    case "verified":
      return {
        reasons: [`${where}: ${signal.address} has the primary name ${signal.name}, which resolves both ways.`],
        evidence: [appUrl(network, signal.name)],
      };
    case "none":
      return { reasons: [`${where}: ${signal.address} has no ENS primary name. Most addresses have none, so this is neutral.`], evidence: [] };
    case "unverified":
      return {
        reasons: [
          `${where}: ${signal.address} has a reverse record naming an ENS name that does not resolve back to it. ` +
            "Anyone can claim any name this way, so the claim was ignored.",
        ],
        evidence: [],
      };
    case "unavailable":
      return { reasons: [`${where}: the name for ${signal.address} could not be checked (${signal.reason}). This is neutral.`], evidence: [] };
  }
}
