// The agent's spendable balance for runway: its USDC, read from the mirror node.
// USDC has 6 decimals, so one atomic unit is one micro-USD. HBAR kept for network
// fees is not counted; runway is about the float that pays for work.

import { getDefaultAsset } from "@x402/hedera";
import type { HederaNetwork } from "./config.js";

export function mirrorUsdcBalance(
  network: HederaNetwork,
  mirrorNodeUrl: string,
  accountId: string,
  fetchFn: typeof fetch = fetch,
): () => Promise<number> {
  const usdc = getDefaultAsset(network);
  if (usdc.decimals !== 6) throw new Error(`expected USDC with 6 decimals on ${network}, got ${usdc.decimals}`);
  const url = `${mirrorNodeUrl.replace(/\/+$/, "")}/api/v1/accounts/${encodeURIComponent(accountId)}/tokens?token.id=${encodeURIComponent(usdc.asset)}`;
  return async () => {
    // No redirects: the balance must come from the configured mirror node itself.
    const res = await fetchFn(url, { signal: AbortSignal.timeout(5_000), redirect: "error" });
    if (!res.ok) throw new Error(`mirror node returned ${res.status} for ${accountId}'s USDC balance`);
    const body = (await res.json()) as { tokens?: { token_id?: string; balance?: unknown }[] };
    if (!Array.isArray(body.tokens)) throw new Error("mirror node response has no tokens list");
    const row = body.tokens.find((t) => t.token_id === usdc.asset);
    // An account not associated with USDC holds none; a row without a valid balance is an error.
    if (row === undefined) return 0;
    const balance = row.balance;
    if (!Number.isSafeInteger(balance) || (balance as number) < 0) throw new Error(`mirror node gave a bad USDC balance: ${String(balance)}`);
    return balance as number;
  };
}
