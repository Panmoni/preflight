// The demo's settings and its trade plan, both checked before anything is paid.

import type { Tier } from "preflight-agent";
import type { Trade } from "./agent.js";

/**
 * A Hedera ID in the canonical form the SDK prints, like 0.0.1234: no leading zeros. Preflight's
 * ledger matches a payer against BUILDER_ACCOUNT_IDS by exact string, so 0.0.01234 would slip
 * past a looser check here and still be booked as outside revenue.
 */
const CANONICAL_ID = /^(0|[1-9]\d{0,9})\.(0|[1-9]\d{0,18})\.(0|[1-9]\d{0,18})$/;

export interface DemoConfig {
  /** The paying testnet account. It must be one of the builder's own. */
  accountId: string;
  privateKey: string;
  /** Preflight's origin; the client falls back to PREFLIGHT_URL. */
  baseUrl?: string;
  tier: Tier;
}

export function loadConfig(env: Record<string, string | undefined>): DemoConfig {
  const accountId = (env.DEMO_ACCOUNT_ID ?? "").trim();
  if (!CANONICAL_ID.test(accountId)) throw new Error("DEMO_ACCOUNT_ID must be the paying testnet account, written like 0.0.1234");
  const privateKey = (env.DEMO_PRIVATE_KEY ?? "").trim();
  if (!privateKey) throw new Error("DEMO_PRIVATE_KEY is not set");

  // The demo is the builder buying from the builder. Its payments must land in the ledger as
  // builder revenue (shown, never counted), so it refuses to pay from any account the
  // ledger would count as an outside customer.
  const builders = (env.BUILDER_ACCOUNT_IDS ?? "").split(",").map((id) => id.trim());
  if (!builders.includes(accountId)) {
    throw new Error(
      `DEMO_ACCOUNT_ID ${accountId} is not in BUILDER_ACCOUNT_IDS, so Preflight would count its payments as outside revenue. ` +
        "Add it to BUILDER_ACCOUNT_IDS on the Preflight server and here, then run the demo again.",
    );
  }

  const tier = env.DEMO_TIER?.trim() || "quick";
  if (tier !== "quick" && tier !== "standard") throw new Error(`DEMO_TIER must be quick or standard, got "${tier}"`);
  const baseUrl = env.PREFLIGHT_URL?.trim() || undefined;
  return { accountId, privateKey, tier, ...(baseUrl ? { baseUrl } : {}) };
}

/** Reads a trade plan: a non-empty JSON array of trades. Throws on the first bad entry. */
export function parseTrades(json: unknown): Trade[] {
  if (!Array.isArray(json) || json.length === 0) throw new Error("the trade plan must be a non-empty JSON array");
  return json.map((raw: unknown, i) => {
    const at = `trade ${i + 1}`;
    if (typeof raw !== "object" || raw === null) throw new Error(`${at} is not an object`);
    const t = raw as Record<string, unknown>;
    if (typeof t.tokenId !== "string" || !CANONICAL_ID.test(t.tokenId)) throw new Error(`${at}: tokenId must be a Hedera token ID like 0.0.429274`);
    if (typeof t.amountUsd !== "number" || !Number.isFinite(t.amountUsd) || t.amountUsd <= 0) throw new Error(`${at}: amountUsd must be a positive number`);
    if (t.counterparty !== undefined && (typeof t.counterparty !== "string" || t.counterparty.trim() === "")) {
      throw new Error(`${at}: counterparty must be an account ID or 0x address`);
    }
    if (t.note !== undefined && typeof t.note !== "string") throw new Error(`${at}: note must be text`);
    return {
      tokenId: t.tokenId,
      amountUsd: t.amountUsd,
      ...(t.counterparty !== undefined ? { counterparty: (t.counterparty as string).trim() } : {}),
      ...(t.note !== undefined ? { note: t.note as string } : {}),
    };
  });
}
