// Preflight's on-chain identity: the ERC-8004 registration on Hedera testnet, the
// HCS-14 UAID for the mainnet agent, and the agent card that ties both to the
// service's endpoints, prices and response-signing key.

import { createHash } from "node:crypto";
import type { Config } from "./config.js";
import { agentRegistrationKey } from "./ens.js";

/**
 * ERC-8004 IdentityRegistry on Hedera testnet (chain 296). ERC-8004 has no Hedera mainnet
 * deployment (deployment list: github.com/erc-8004/erc-8004-contracts README; plan R12).
 */
export const ERC8004_CHAIN_ID = 296;
export const ERC8004_IDENTITY_REGISTRY = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
export const ERC8004_AGENT_REGISTRY = `eip155:${ERC8004_CHAIN_ID}:${ERC8004_IDENTITY_REGISTRY}`;
export const ERC8004_REGISTRATION_TYPE = "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";

export const AGENT_CARD_PATH = "/.well-known/agent-card.json";
export const AGENT_NAME = "Preflight";
const TIER_INPUT = '"quick" (default, rules only) or "standard" (rules plus LLM-written reasons)';
const AGENT_DESCRIPTION =
  "The check agents run before they pay. Preflight sells x402-paid risk checks on Hedera: " +
  "send a token, an address or an agent identity, get a verdict (allow, warn or block) with plain-language reasons and evidence links.";

export interface AgentIdentity {
  /** Absolute URL of the agent card. */
  card: string;
  /** ERC-8004 registration, once the agent is registered on Hedera testnet. */
  erc8004: { agentRegistry: string; agentId: number } | null;
  /** HCS-14 UAID of the mainnet agent, once derived. */
  uaid: string | null;
  /** ENS name (Sepolia) whose text records point back at this card, once registered. */
  ens: string | null;
}

export function agentIdentity(config: Config): AgentIdentity {
  return {
    card: config.publicBaseUrl + AGENT_CARD_PATH,
    erc8004: config.erc8004AgentId === null ? null : { agentRegistry: ERC8004_AGENT_REGISTRY, agentId: config.erc8004AgentId },
    uaid: config.hcs14Uaid,
    ens: config.ensName,
  };
}

/** Response headers that carry the identity, set on every response. */
export function identityHeaders(identity: AgentIdentity): Record<string, string> {
  const headers: Record<string, string> = { "X-Agent-Card": identity.card };
  if (identity.erc8004) headers["X-Agent-ERC8004"] = `${identity.erc8004.agentRegistry}#${identity.erc8004.agentId}`;
  if (identity.uaid) headers["X-Agent-UAID"] = identity.uaid;
  if (identity.ens) headers["X-Agent-ENS"] = identity.ens;
  return headers;
}

/**
 * The agent card. It is an ERC-8004 registration file (so it doubles as the
 * on-chain agentURI) with Preflight's endpoints, prices, networks and
 * response-signing key added.
 */
export function buildAgentCard(config: Config) {
  const identity = agentIdentity(config);
  const services: { name: string; endpoint: string; version?: string }[] = [
    { name: "web", endpoint: config.publicBaseUrl + "/" },
  ];
  if (identity.uaid) services.push({ name: "DID", endpoint: identity.uaid, version: "hcs-14" });
  // The ENS service entry follows the ERC-8004 registration-file example.
  if (identity.ens) services.push({ name: "ENS", endpoint: identity.ens, version: "v1" });

  // The token and address checks are priced the same per tier; the transaction check sells Deep only.
  const payment = {
    protocol: "x402",
    scheme: "exact",
    network: config.network,
    price: { amount: config.priceQuickUsd, currency: "USD", settlesIn: "USDC" },
    tiers: {
      quick: { amount: config.priceQuickUsd, currency: "USD" },
      standard: { amount: config.priceStandardUsd, currency: "USD" },
    },
    payTo: config.payTo,
  };
  const deepPayment = {
    ...payment,
    price: { amount: config.priceDeepUsd, currency: "USD", settlesIn: "USDC" },
    tiers: { deep: { amount: config.priceDeepUsd, currency: "USD" } },
  };
  return {
    type: ERC8004_REGISTRATION_TYPE,
    name: AGENT_NAME,
    description: AGENT_DESCRIPTION,
    services,
    x402Support: true,
    active: true,
    registrations: identity.erc8004 ? [identity.erc8004] : [],
    supportedTrust: [] as string[],
    identity,
    networks: [config.network],
    payTo: config.payTo,
    endpoints: [
      {
        method: "POST",
        url: config.publicBaseUrl + "/v1/check/token",
        description: "Token risk check",
        input: { tokenId: "Hedera token ID, e.g. 0.0.456858", tier: TIER_INPUT },
        payment,
      },
      {
        method: "POST",
        url: config.publicBaseUrl + "/v1/check/address",
        description: "Address risk check",
        input: { address: "Hedera account ID (e.g. 0.0.1234) or 0x EVM address", tier: TIER_INPUT },
        payment,
      },
      {
        method: "POST",
        url: config.publicBaseUrl + "/v1/check/agent",
        description: "Agent check: does this agent's identity resolve, and does it deliver",
        input: {
          agentId: "ERC-8004 agent ID in the Hedera testnet IdentityRegistry; or, instead, uaid",
          uaid: "HCS-14 UAID, resolved through the HOL Registry Broker",
          tier: '"quick" (default, identity only) or "standard" (adds reputation feedback and settled payments)',
        },
        payment,
      },
      {
        method: "POST",
        url: config.publicBaseUrl + "/v1/check/tx",
        description: "Deep transaction check: what an unsigned transaction will do, explained",
        input: { transaction: "Hex or base64 bytes of a frozen, unsigned Hedera transaction (Agent Kit RETURN_BYTES output)", tier: '"deep" (default and only tier)' },
        payment: deepPayment,
      },
    ],
    signingKey: config.signingPublicKey
      ? { publicKey: config.signingPublicKey, encoding: "hex", use: "Response signing. This key holds no funds." }
      : null,
  };
}

/**
 * Text records for Preflight's ENS name: its site, its agent card, its x402 endpoint
 * and, once registered, the ENSIP-25 link to its ERC-8004 entry on Hedera testnet.
 * Built from the agent card, so the name and the card never disagree.
 */
export function ensTextRecords(config: Config): { key: string; value: string }[] {
  const card = buildAgentCard(config);
  const records = [
    { key: "url", value: config.publicBaseUrl },
    { key: "agent-card", value: card.identity.card },
    { key: "x402", value: card.endpoints[0]!.url },
  ];
  if (card.identity.erc8004) {
    records.push({ key: agentRegistrationKey(ERC8004_CHAIN_ID, ERC8004_IDENTITY_REGISTRY, card.identity.erc8004.agentId), value: "1" });
  }
  return records;
}

// HCS-14 AID-form UAID: SHA-384 over the canonical JSON of six agent fields, in
// Base58. It is a deterministic hash, so deriving it submits no transaction.
// Matches createUaid() in @hashgraphonline/standards-sdk 0.1.192 (test vectors
// in test/identity.test.ts came from that SDK).

export interface UaidInput {
  registry: string;
  name: string;
  version: string;
  protocol: string;
  nativeId: string;
  skills: number[];
}

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) {
    out = BASE58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

export function deriveUaid(input: UaidInput): string {
  const data = {
    registry: input.registry.trim().toLowerCase(),
    name: input.name.trim(),
    version: input.version.trim(),
    protocol: input.protocol.trim().toLowerCase(),
    nativeId: input.nativeId.trim(),
    skills: [...input.skills].sort((a, b) => a - b),
  };
  for (const [key, value] of Object.entries(data)) {
    if (value === "") throw new Error(`UAID field ${key} must not be empty`);
  }
  if (!/^[a-z0-9][a-z0-9-]*$/.test(data.protocol)) throw new Error(`UAID protocol "${data.protocol}" is not a valid identifier`);
  const canonical = JSON.stringify({
    skills: data.skills,
    name: data.name,
    nativeId: data.nativeId,
    protocol: data.protocol,
    registry: data.registry,
    version: data.version,
  });
  const id = base58(createHash("sha384").update(canonical, "utf8").digest());
  return `uaid:aid:${id};uid=0;registry=${data.registry};nativeId=${data.nativeId}`;
}

/** The UAID inputs for Preflight's mainnet agent: self-hosted, a REST service, keyed to its mainnet account. */
export function preflightUaidInput(mainnetAccountId: string): UaidInput {
  if (!/^0\.0\.\d+$/.test(mainnetAccountId)) throw new Error(`Mainnet account must look like 0.0.1234567, got "${mainnetAccountId}"`);
  return { registry: "self", name: AGENT_NAME, version: "1", protocol: "rest", nativeId: `hedera:mainnet:${mainnetAccountId}`, skills: [] };
}
