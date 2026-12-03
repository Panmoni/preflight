// Hedera-settled x402 data the agent buys (R4). Fallback order and the sellers left
// out: docs/sellers.md.
//
// No circular swaps: a product is listed here only when a check reads its data, and
// `feeds` names that check. The buyer accepts nothing else, so the agent cannot buy
// data just to put a payment on HashScan.

import type { HederaNetwork } from "./config.js";

export type CheckName = "token" | "address";

export interface DataProduct {
  /** Stable ID, written to each purchase's ledger evidence. */
  id: string;
  seller: string;
  network: HederaNetwork;
  /** The check whose verdict uses this data. */
  feeds: CheckName;
  /** The seller's payee account. Terms naming any other account are refused before the spend cap is debited. */
  payTo: string;
  /** URL for one subject: a token ID for the token check, an account ID for the address check. */
  url(subject: string): string;
}

const ENTITY_ID = /^0\.0\.\d{1,19}$/;

function subjectUrl(base: string, param: string): (subject: string) => string {
  return (subject) => {
    if (!ENTITY_ID.test(subject)) throw new Error(`a Hedera entity ID like 0.0.1234 is required, got "${subject}"`);
    return `${base}?${param}=${subject}`;
  };
}

const HBAR402 = "https://hbar402.vercel.app/api/v1";
/** hbar402's payee in its live 402 terms, Dec 2-3, 2026. */
const HBAR402_PAY_TO = "0.0.9841120";

/** hbar402, testnet: supply, treasury, freeze/KYC posture and top holders of an HTS token. */
export const HBAR402_TOKEN_SNAPSHOT: DataProduct = {
  id: "hbar402:token-snapshot",
  seller: "hbar402",
  network: "hedera:testnet",
  feeds: "token",
  payTo: HBAR402_PAY_TO,
  url: subjectUrl(`${HBAR402}/token-snapshot`, "tokenId"),
};

/** hbar402, testnet: recent large transfers touching an account, with counterparties. */
export const HBAR402_WHALE_WATCH: DataProduct = {
  id: "hbar402:whale-watch",
  seller: "hbar402",
  network: "hedera:testnet",
  feeds: "address",
  payTo: HBAR402_PAY_TO,
  url: subjectUrl(`${HBAR402}/whale-watch`, "accountId"),
};

export const DATA_PRODUCTS: readonly DataProduct[] = [HBAR402_TOKEN_SNAPSHOT, HBAR402_WHALE_WATCH];
