// ERC-8004 IdentityRegistry calls, ABI-encoded by hand so the service needs no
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
