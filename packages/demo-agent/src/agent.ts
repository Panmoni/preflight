// The demo customer: a small DeFi agent that buys a Preflight check before every trade.
//
// For each trade it checks the token it is about to buy and, when the trade names one, the
// account it is about to pay. A `block` on either refuses the trade. So does any check that
// returns no verdict: the agent fails closed and never trades blind. `warn` trades, with the
// reasons logged. Each check is paid over x402 from the agent's own account.

import type { CheckResult, PreflightClient, Tier } from "preflight-agent";

export interface Trade {
  /** The Hedera token the agent buys, like 0.0.429274. */
  tokenId: string;
  /** USDC the trade spends. */
  amountUsd: number;
  /** The account the trade pays, such as a pool or an OTC desk. Checked when set. */
  counterparty?: string;
  /** A label for the log. */
  note?: string;
}

/** What happened to one trade, with every check it paid for. */
export type Outcome =
  | { trade: Trade; action: "traded"; checks: CheckResult[]; fill: string }
  | { trade: Trade; action: "refused"; reason: string; checks: CheckResult[] };

/** Carries out a trade that passed its checks and says what it did. */
export type Executor = (trade: Trade) => Promise<string>;

export interface AgentDeps {
  preflight: Pick<PreflightClient, "checkToken" | "checkAddress">;
  execute: Executor;
  /** Default quick. */
  tier?: Tier;
  log?: (line: string) => void;
}

const verdictLine = (c: CheckResult) => `${c.check} ${c.verdict} (score ${c.score})${c.reasons.length ? `: ${c.reasons.join("; ")}` : ""}`;

/** Runs the trades in order, each behind its checks. One refusal never stops the rest. */
export async function runTrades(trades: Trade[], deps: AgentDeps): Promise<Outcome[]> {
  const log = deps.log ?? (() => {});
  const tier = deps.tier ?? "quick";
  const outcomes: Outcome[] = [];
  for (const trade of trades) {
    const label = `${trade.note ? `${trade.note}: ` : ""}buy $${trade.amountUsd} of ${trade.tokenId}`;
    const checks: CheckResult[] = [];
    const refuse = (reason: string) => {
      log(`REFUSED ${label} — ${reason}`);
      outcomes.push({ trade, action: "refused", reason, checks });
    };
    try {
      const token = await deps.preflight.checkToken({ tokenId: trade.tokenId, tier });
      checks.push(token);
      log(`  checked ${verdictLine(token)}${paidWith(token)}`);
      // A blocked token refuses the trade before a second check is bought.
      if (token.verdict !== "block" && trade.counterparty !== undefined) {
        const account = await deps.preflight.checkAddress({ address: trade.counterparty, tier });
        checks.push(account);
        log(`  checked ${verdictLine(account)}${paidWith(account)}`);
      }
    } catch (err) {
      refuse(`no verdict, so no trade: ${errorText(err)}`);
      continue;
    }
    const blocked = checks.find((c) => c.verdict === "block");
    if (blocked) {
      refuse(`Preflight blocked the ${blocked.check}: ${blocked.reasons.join("; ") || "no reason given"}`);
      continue;
    }
    const fill = await deps.execute(trade);
    log(`TRADED ${label} — ${fill}`);
    outcomes.push({ trade, action: "traded", checks, fill });
  }
  return outcomes;
}

function paidWith(c: CheckResult): string {
  return c.payment ? `, paid in ${c.payment.transaction}` : "";
}

function errorText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  // A PreflightError names any payment that left before the check failed.
  const tx = (err as { paymentTx?: string } | null)?.paymentTx;
  return tx ? `${message} (payment ${tx} sent; look it up on HashScan before retrying)` : message;
}
