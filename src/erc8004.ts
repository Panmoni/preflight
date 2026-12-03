// ERC-8004 IdentityRegistry and ReputationRegistry calls, ABI-encoded by hand so the service needs no
// EVM library. Selectors and topics are keccak-256 of the signatures, computed
// once with viem 2.58 / @ethersproject/keccak256 and pinned here; the test vectors
// came from viem's encodeFunctionData. A wrong selector reverts in simulation.

/** balanceOf(address) — ERC-721 */
const BALANCE_OF_SELECTOR = "70a08231";
/** getAgentWallet(uint256 agentId) returns (address) */
const GET_AGENT_WALLET_SELECTOR = "00339509";
/** unsetAgentWallet(uint256 agentId) */
const UNSET_AGENT_WALLET_SELECTOR = "3fddcf19";
/** register(string agentURI) returns (uint256 agentId) */
const REGISTER_SELECTOR = "f2c298be";
/** setAgentURI(uint256 agentId, string newURI) */
const SET_AGENT_URI_SELECTOR = "0af28bd3";
/** Registered(uint256 indexed agentId, string agentURI, address indexed owner) */
export const REGISTERED_TOPIC = "0xca52e62c367d81bb2e328eb795f7c7ba24afb478408a26c0e201d155c449bc4a";
/** ownerOf(uint256 tokenId) returns (address) — ERC-721 */
const OWNER_OF_SELECTOR = "6352211e";
/** tokenURI(uint256 tokenId) returns (string) — the agent's registration file URI */
const TOKEN_URI_SELECTOR = "c87b56dd";
/** ReputationRegistry getClients(uint256 agentId) returns (address[]) */
const GET_CLIENTS_SELECTOR = "42dd519c";
/** ReputationRegistry getSummary(uint256 agentId, address[] clientAddresses, string tag1, string tag2) returns (uint64, int128, uint8) */
const GET_SUMMARY_SELECTOR = "81bbba58";
/** ERC721NonexistentToken(uint256 tokenId): the revert ownerOf gives for an agentId never registered. */
export const NONEXISTENT_TOKEN_ERROR = "0x7e273289";

const word = (n: bigint | number) => BigInt(n).toString(16).padStart(64, "0");

function encodeString(value: string): string {
  const hex = Buffer.from(value, "utf8").toString("hex");
  return word(hex.length / 2) + hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
}

export function encodeRegister(agentURI: string): string {
  return "0x" + REGISTER_SELECTOR + word(32) + encodeString(agentURI);
}

export function encodeBalanceOf(address: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error(`Not an EVM address: ${address}`);
  return "0x" + BALANCE_OF_SELECTOR + address.slice(2).toLowerCase().padStart(64, "0");
}

export function encodeGetAgentWallet(agentId: number): string {
  return "0x" + GET_AGENT_WALLET_SELECTOR + word(agentId);
}

export function encodeUnsetAgentWallet(agentId: number): string {
  return "0x" + UNSET_AGENT_WALLET_SELECTOR + word(agentId);
}

export function encodeSetAgentURI(agentId: number, agentURI: string): string {
  return "0x" + SET_AGENT_URI_SELECTOR + word(agentId) + word(64) + encodeString(agentURI);
}

export function encodeOwnerOf(agentId: number): string {
  return "0x" + OWNER_OF_SELECTOR + word(agentId);
}

export function encodeTokenURI(agentId: number): string {
  return "0x" + TOKEN_URI_SELECTOR + word(agentId);
}

export function encodeGetClients(agentId: number): string {
  return "0x" + GET_CLIENTS_SELECTOR + word(agentId);
}

/** getSummary with no tag filters. The registry refuses an empty client list. */
export function encodeGetSummary(agentId: number, clients: string[]): string {
  if (clients.length === 0) throw new Error("getSummary needs at least one client address");
  const addrs = clients.map((c) => {
    if (!/^0x[0-9a-fA-F]{40}$/.test(c)) throw new Error(`Not an EVM address: ${c}`);
    return c.slice(2).toLowerCase().padStart(64, "0");
  });
  // Heads: agentId, then offsets to the array and the two empty tag strings.
  const arrayAt = 4 * 32;
  const tag1At = arrayAt + 32 * (1 + addrs.length);
  return "0x" + GET_SUMMARY_SELECTOR + word(agentId) + word(arrayAt) + word(tag1At) + word(tag1At + 32) + word(addrs.length) + addrs.join("") + word(0) + word(0);
}

/** The 32-byte words of an ABI-encoded return value. Throws on anything that is not whole words. */
function words(result: string): string[] {
  if (!/^0x([0-9a-fA-F]{64})*$/.test(result)) throw new Error(`Not ABI-encoded words: ${result.slice(0, 80)}`);
  return result.slice(2).toLowerCase().match(/.{64}/g) ?? [];
}

/** A word read as an offset or length, bounded so a hostile answer cannot ask for a huge read. */
function index(w: string | undefined, max: number): number {
  if (w === undefined) throw new Error("ABI result is cut short");
  const n = BigInt("0x" + w);
  if (n > BigInt(max)) throw new Error(`ABI offset or length ${n} is over ${max}`);
  return Number(n);
}

export function decodeAddress(result: string): string {
  const [w] = words(result);
  if (w === undefined || !w.startsWith("0".repeat(24))) throw new Error(`Not an ABI address: ${result.slice(0, 80)}`);
  return "0x" + w.slice(24);
}

/** A single dynamic string return, at most maxBytes long. */
export function decodeString(result: string, maxBytes = 8192): string {
  const ws = words(result);
  const at = index(ws[0], ws.length * 32) / 32;
  const length = index(ws[at], maxBytes);
  const hex = ws.slice(at + 1).join("").slice(0, length * 2);
  if (hex.length !== length * 2) throw new Error("ABI string is cut short");
  return Buffer.from(hex, "hex").toString("utf8");
}

/** A single address[] return, at most maxItems long. */
export function decodeAddressArray(result: string, maxItems = 10_000): string[] {
  const ws = words(result);
  const at = index(ws[0], ws.length * 32) / 32;
  const length = index(ws[at], maxItems);
  const items = ws.slice(at + 1, at + 1 + length);
  if (items.length !== length) throw new Error("ABI address array is cut short");
  return items.map((w) => decodeAddress("0x" + w));
}

export interface ReputationSummary {
  count: number;
  /** The average feedback value, scaled down by its decimals. */
  value: number;
}

/** getSummary's (uint64 count, int128 summaryValue, uint8 summaryValueDecimals). */
export function decodeSummary(result: string): ReputationSummary {
  const [c, v, d] = words(result);
  if (c === undefined || v === undefined || d === undefined) throw new Error("getSummary result is cut short");
  const count = index(c, Number.MAX_SAFE_INTEGER);
  const decimals = index(d, 255);
  let raw = BigInt("0x" + v);
  if (raw >= 1n << 255n) raw -= 1n << 256n; // two's complement: feedback values can be negative
  return { count, value: Number(raw) / 10 ** decimals };
}

export interface ContractLog {
  address: string;
  topics: string[];
}

/** The agentId from the registry's Registered event, or null when the logs hold none. */
export function registeredAgentId(logs: ContractLog[], registry: string): number | null {
  const log = logs.find(
    (l) => l.address.toLowerCase() === registry.toLowerCase() && l.topics[0]?.toLowerCase() === REGISTERED_TOPIC,
  );
  if (!log?.topics[1]) return null;
  const id = BigInt(log.topics[1]);
  if (id > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`agentId ${id} does not fit a safe integer`);
  return Number(id);
}
