// Try a check (PAN-588): a judge runs a paid check from the public site without a wallet.
//
// The browser sends a token or account ID. Server side, the demo customer agent (PAN-563's
// buyer, DEMO_ACCOUNT_ID) pays this Preflight over x402 on testnet, exactly as an outside agent
// would: an unpaid call for the 402 terms, a signed USDC transfer, then the paid call. Its
// payments land in the ledger as builder revenue, shown and never counted.
//
// Limits, all checked before anything is signed:
//   - testnet only, and the demo account must be a builder account that is neither this
//     instance's account nor the main agent's (its key is checked at boot too, PAN-586);
//   - each term must pay this instance's own account, at most MAX_TRY_PRICE_USD_MICRO;
//   - a daily cap on what the demo buyer spends, debited before signing and never refunded.

import type { x402HTTPClient } from "@x402/core/client";
import type { PaymentRequirements } from "@x402/core/types";
import type { PrivateKey } from "@x402/hedera";
import { signedTransfer, USDC } from "./buyer.js";
import { usdToMicro, type Config } from "./config.js";
import type { Db } from "./db.js";
import { parsePrivateKey } from "./hederaKey.js";
import { hashscanUrl } from "./ledger.js";
import { createSpendCap, SpendCapExceeded } from "./spendCap.js";

export type TryKind = "token" | "address";
export type TryTier = "quick" | "standard";

/**
 * Most one demo check may cost. At default settings Standard's $0.02 base with the Lean uplift
 * (LEAN_UPLIFT_PCT, 25%) and demand pricing (DEMAND_PRICE_UP_PCT, 50%) comes to $0.0375.
 */
export const MAX_TRY_PRICE_USD_MICRO = 50_000;

/** Hedera IDs as the SDK prints them: the ledger matches builder accounts by exact string. */
const CANONICAL_ID = /^(0|[1-9]\d{0,9})\.(0|[1-9]\d{0,18})\.(0|[1-9]\d{0,18})$/;

const TIMEOUT_MS = 60_000;

export interface TryConfig {
  accountId: string;
  key: PrivateKey;
  dailyCapUsdMicro: number;
  perIpPerHour: number;
}

/**
 * The demo buyer's settings, or null when DEMO_ACCOUNT_ID and DEMO_PRIVATE_KEY are both unset
 * (the site then says Try a check is off). Throws on half a setup or any account that would
 * spend real or counted money.
 */
export function loadTryConfig(env: NodeJS.ProcessEnv, config: Pick<Config, "network" | "payTo" | "builderAccountIds" | "policy">): TryConfig | null {
  const accountId = env.DEMO_ACCOUNT_ID?.trim() ?? "";
  const keyText = env.DEMO_PRIVATE_KEY?.trim() ?? "";
  if (!accountId && !keyText) return null;
  if (!accountId || !keyText) throw new Error("Try a check needs both DEMO_ACCOUNT_ID and DEMO_PRIVATE_KEY, or neither");
  if (config.network !== "hedera:testnet") throw new Error("Try a check pays on testnet only; unset DEMO_ACCOUNT_ID and DEMO_PRIVATE_KEY on a mainnet instance");
  if (!CANONICAL_ID.test(accountId)) throw new Error("DEMO_ACCOUNT_ID must be a testnet account written like 0.0.1234");
  if (!config.builderAccountIds.includes(accountId)) {
    throw new Error(`DEMO_ACCOUNT_ID ${accountId} is not in BUILDER_ACCOUNT_IDS, so its payments would be counted as outside revenue`);
  }
  const num = (id: string) => Number(id.split(".")[2]);
  if (num(accountId) === num(config.payTo)) throw new Error("DEMO_ACCOUNT_ID is this instance's own PREFLIGHT_ACCOUNT_ID; the demo buyer needs its own account");
  const main = config.policy.mainAgentAccountId;
  if (main && num(accountId) === num(main)) throw new Error("DEMO_ACCOUNT_ID is MAIN_AGENT_ACCOUNT_ID; the demo buyer may never pay from the main agent");

  const perIpPerHour = Number(env.TRY_PER_IP_PER_HOUR?.trim() || "10");
  if (!Number.isSafeInteger(perIpPerHour) || perIpPerHour < 1) throw new Error("TRY_PER_IP_PER_HOUR must be a positive whole number");
  return {
    accountId,
    key: parsePrivateKey("DEMO_PRIVATE_KEY", keyText),
    dailyCapUsdMicro: usdToMicro("TRY_DAILY_CAP_USD", env.TRY_DAILY_CAP_USD?.trim() || "1"),
    perIpPerHour,
  };
}

/** The daily cap's window key. The "try:" prefix keeps it apart from the hourly cap's ISO hours. */
export const tryDayWindow = (at: Date): string => `try:${at.toISOString().slice(0, 10)}`;

/** Today's demo budget is spent. The site says so instead of failing. */
export class TryCapReached extends Error {
  constructor() {
    super("Today's free demo checks are used up. The budget resets at 00:00 UTC.");
    this.name = "TryCapReached";
  }
}

/**
 * The check gave no verdict. `status` is Preflight's answer to pass back (a 400, or a 503 when
 * its mode does not take the tier); `payment` is set once a signed transfer has left.
 */
export class TryFailed extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** settled false: Preflight cancelled it, nothing was charged. null: it may still settle. */
    readonly payment?: { transaction: string; hashscanUrl: string; settled: false | null },
  ) {
    super(message);
    this.name = "TryFailed";
  }
}

export interface TryResult {
  /** The signed verdict, exactly as Preflight returned it. */
  result: Record<string, unknown>;
  payment: { transaction: string; hashscanUrl: string; priceUsdMicro: number };
}

export interface TryBuyer {
  readonly perIpPerHour: number;
  check(kind: TryKind, subject: string, tier: TryTier): Promise<TryResult>;
  /** What today's cap has left, in micro-USD. */
  remainingTodayUsdMicro(): number;
}

export interface TryBuyerDeps {
  db: Db;
  config: Pick<Config, "network" | "payTo">;
  tryConfig: Pick<TryConfig, "accountId" | "dailyCapUsdMicro" | "perIpPerHour">;
  /** Signs with DEMO_PRIVATE_KEY. */
  http: x402HTTPClient;
  /** This instance's own origin, reached over loopback. */
  targetUrl: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

const log = (level: "info" | "error", event: string, fields: Record<string, unknown>) =>
  (level === "error" ? console.error : console.log)(JSON.stringify({ at: new Date().toISOString(), level, event, ...fields }));

export function createTryBuyer(deps: TryBuyerDeps): TryBuyer {
  const fetchFn = deps.fetch ?? fetch;
  const { network, payTo } = deps.config;
  const payer = deps.tryConfig.accountId;
  const cap = createSpendCap(deps.db, deps.tryConfig.dailyCapUsdMicro, deps.now, tryDayWindow);

  /** The one term the demo buyer will pay: exact USDC on testnet, to this instance, within the price cap. */
  function pickTerm(accepts: PaymentRequirements[]): { term: PaymentRequirements; priceUsdMicro: number } {
    const term = accepts.find((a) => a.scheme === "exact" && a.network === network && a.asset === USDC[network] && a.payTo === payTo);
    if (!term) throw new TryFailed(`Preflight offered no USDC term paying ${payTo} on ${network}`, 502);
    const feePayer = term.extra?.feePayer;
    if (typeof feePayer !== "string" || feePayer === payer) throw new TryFailed("Preflight's terms name no facilitator fee payer", 502);
    const price = /^\d+$/.test(term.amount) ? Number(term.amount) : NaN;
    if (!Number.isSafeInteger(price) || price <= 0 || price > MAX_TRY_PRICE_USD_MICRO) {
      throw new TryFailed(`Preflight asked ${term.amount} micro-USD, over the demo's ${MAX_TRY_PRICE_USD_MICRO} limit`, 502);
    }
    return { term, priceUsdMicro: price };
  }

  return {
    perIpPerHour: deps.tryConfig.perIpPerHour,
    remainingTodayUsdMicro: () => cap.status().remainingUsdMicro,

    async check(kind, subject, tier) {
      const url = `${deps.targetUrl.replace(/\/+$/, "")}/v1/check/${kind}`;
      const body = JSON.stringify(kind === "token" ? { tokenId: subject, tier } : { address: subject, tier });
      const post = (headers: Record<string, string> = {}) =>
        fetchFn(url, { method: "POST", redirect: "error", headers: { "content-type": "application/json", ...headers }, body, signal: AbortSignal.timeout(TIMEOUT_MS) });

      const unpaid = await post();
      if (unpaid.status !== 402) {
        // A 400 (bad ID) or a 503 (the mode does not take this tier) is Preflight's own answer.
        // A 429 is the loopback caller or the demo payer over a global limit: busy, not broken.
        if (unpaid.status === 429) throw new TryFailed("Preflight is busy with other checks. Try again in a minute.", 429);
        const answer = (await unpaid.json().catch(() => null)) as { message?: unknown } | null;
        const message = typeof answer?.message === "string" ? answer.message : `Preflight answered ${unpaid.status}`;
        const own = unpaid.status === 400 || unpaid.status === 503;
        if (!own) log("error", "try_check_refused", { kind, tier, stage: "terms", status: unpaid.status, message });
        throw new TryFailed(message, own ? unpaid.status : 502);
      }
      const unpaidBody = await unpaid.json().catch(() => undefined);
      const required = deps.http.getPaymentRequiredResponse((h) => unpaid.headers.get(h), unpaidBody);
      let picked: ReturnType<typeof pickTerm>;
      try {
        picked = pickTerm(required.accepts);
      } catch (err) {
        log("error", "try_check_refused", { kind, tier, stage: "terms", error: String(err) });
        throw err;
      }
      const { term, priceUsdMicro } = picked;

      try {
        cap.debit(priceUsdMicro, `try a check: ${kind} ${tier}`);
      } catch (err) {
        if (err instanceof SpendCapExceeded) throw new TryCapReached();
        throw err;
      }

      let payload: Awaited<ReturnType<x402HTTPClient["createPaymentPayload"]>>;
      let transaction: string;
      try {
        payload = await deps.http.createPaymentPayload({ ...required, accepts: [term] });
        transaction = signedTransfer(payload, term, payer);
      } catch (err) {
        // Nothing has left: the payload was never sent. The debit stays spent, as the cap errs low.
        log("error", "try_check_failed", { kind, tier, stage: "sign", priceUsdMicro, error: String(err) });
        throw new TryFailed("The demo agent could not sign the payment, so nothing was paid.", 502);
      }
      const payment = { transaction, hashscanUrl: hashscanUrl(network, transaction) };
      log("info", "try_payment_signed", { kind, tier, priceUsdMicro, payer, ...payment });

      let paid: Response;
      try {
        paid = await post(deps.http.encodePaymentSignatureHeader(payload));
      } catch (err) {
        log("error", "try_check_failed", { kind, tier, ...payment, error: String(err) });
        throw new TryFailed("The paid call did not answer. Look the payment up on HashScan.", 502, { ...payment, settled: null });
      }
      if (paid.status !== 200) {
        const answer = (await paid.json().catch(() => null)) as { error?: unknown; message?: unknown } | null;
        log("error", "try_check_failed", { kind, tier, ...payment, status: paid.status, answerError: answer?.error, answerMessage: answer?.message });
        const message = typeof answer?.message === "string" ? answer.message : `Preflight answered ${paid.status} to the paid call`;
        // Any answer but a 402 makes the x402 middleware cancel instead of settle. A 402 here is a
        // verify or settle failure, which the reconcile sweep may still find landed.
        throw new TryFailed(message, 502, { ...payment, settled: paid.status === 402 ? null : false });
      }
      let result: Record<string, unknown>;
      try {
        result = (await paid.json()) as Record<string, unknown>;
      } catch (err) {
        log("error", "try_check_failed", { kind, tier, ...payment, stage: "read", error: String(err) });
        throw new TryFailed("Preflight's answer could not be read. Look the payment up on HashScan.", 502, { ...payment, settled: null });
      }
      return { result, payment: { ...payment, priceUsdMicro } };
    },
  };
}
