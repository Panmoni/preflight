// Rules for the Deep transaction check. They score what a decoded transaction does to the
// account that pays for it: allowances it grants, keys it replaces, an account it deletes,
// and HBAR it sends compared with what that account has sent in its recent transactions.

import type { RecentTransaction } from "./addressRules.js";
import type { Confidence, Finding, RulesResult, Verdict } from "./tokenRules.js";
import { DECODED_TYPES, type DecodedTx } from "./txDecode.js";

const BLOCK_AT = 70;
const WARN_AT = 25;

/** An outflow this many times the largest recent one is far above history. */
const FAR_ABOVE = 10n;

/** Hedera's int64 ceiling; an allowance at or near it has no practical limit. */
const UNLIMITED_FROM = 2n ** 62n;

/** ERC-20 approve, ERC-721 setApprovalForAll and increaseAllowance. */
const APPROVE_SELECTORS: Record<string, string> = {
  "0x095ea7b3": "approve",
  "0xa22cb465": "setApprovalForAll",
  "0x39509351": "increaseAllowance",
};

const TINYBARS_PER_HBAR = 100_000_000n;

export const NO_EVIDENCE_REASON = "No allowance grants, key changes or unusual amounts found in this transaction.";
export const HISTORY_UNREAD_REASON = "The payer's recent transactions could not be read, so amounts were not compared with its history.";
export const TOKEN_HISTORY_REASON = "Token amounts were not compared with history: only the payer's HBAR history is read.";

export interface TxFacts {
  tx: DecodedTx;
  /** The payer's recent transactions, newest first; null when they could not be read. */
  history: RecentTransaction[] | null;
  /** False when the mirror node has no such account; null when it was not asked. */
  payerFound: boolean | null;
}

/** Tinybars as HBAR, without trailing zeros. */
export function formatHbar(tinybars: bigint): string {
  const neg = tinybars < 0n;
  const abs = neg ? -tinybars : tinybars;
  const whole = abs / TINYBARS_PER_HBAR;
  const frac = (abs % TINYBARS_PER_HBAR).toString().padStart(8, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""} HBAR`;
}

/** Amounts come from the SDK as integer strings; anything else is a decode fault, never a zero. */
const big = (s: string): bigint => {
  if (!/^-?\d+$/.test(s)) throw new Error(`tx rules: amount "${s}" is not an integer`);
  return BigInt(s);
};

/** HBAR the payer sends: its debits in the transfer list plus any amount paid into a contract. */
export function payerOutflowTinybars(tx: DecodedTx): bigint {
  let out = 0n;
  for (const t of tx.hbarTransfers) {
    const amount = big(t.tinybars);
    if (t.account === tx.payer && amount < 0n) out -= amount;
  }
  if (tx.contractCall) out += big(tx.contractCall.payableTinybars);
  return out;
}

function allowanceFindings(tx: DecodedTx): Finding[] {
  return tx.allowances.map((a): Finding => {
    const owner = a.owner ?? tx.payer;
    const spender = a.spender ?? "an unnamed spender";
    if (a.kind === "hbar") {
      const amount = big(a.tinybars);
      if (amount === 0n) return { code: "allowance_removed", severity: "info", points: 0, reason: `This transaction removes ${spender}'s HBAR allowance on ${owner}.` };
      if (amount >= UNLIMITED_FROM) {
        return {
          code: "allowance_unlimited",
          severity: "high",
          points: 50,
          reason: `This transaction lets ${spender} take an effectively unlimited amount of HBAR from ${owner}.`,
        };
      }
      return {
        code: "allowance_hbar",
        severity: "high",
        points: 30,
        reason: `This transaction lets ${spender} spend up to ${formatHbar(amount)} from ${owner} without asking again.`,
      };
    }
    if (a.kind === "token") {
      const amount = big(a.amount);
      if (amount === 0n) return { code: "allowance_removed", severity: "info", points: 0, reason: `This transaction removes ${spender}'s allowance on token ${a.tokenId} held by ${owner}.` };
      if (amount >= UNLIMITED_FROM) {
        return {
          code: "allowance_unlimited",
          severity: "high",
          points: 50,
          reason: `This transaction lets ${spender} take an effectively unlimited amount of token ${a.tokenId} from ${owner}.`,
        };
      }
      return {
        code: "allowance_token",
        severity: "high",
        points: 30,
        reason: `This transaction lets ${spender} spend up to ${amount} base units of token ${a.tokenId} from ${owner} without asking again.`,
      };
    }
    if (a.allSerials) {
      return {
        code: "allowance_nft_all",
        severity: "high",
        points: 40,
        reason: `This transaction lets ${spender} transfer every NFT of token ${a.tokenId} that ${owner} holds, now or later.`,
      };
    }
    if (!a.serials || a.serials.length === 0) {
      return { code: "allowance_removed", severity: "info", points: 0, reason: `This transaction names no serials of token ${a.tokenId} for ${spender}, so it grants no NFT allowance.` };
    }
    return {
      code: "allowance_nft",
      severity: "medium",
      points: 15,
      reason: `This transaction lets ${spender} transfer NFT serials ${a.serials.slice(0, 10).join(", ")}${a.serials.length > 10 ? ` and ${a.serials.length - 10} more` : ""} of token ${a.tokenId} from ${owner}.`,
    };
  });
}

function keyFindings(tx: DecodedTx): Finding[] {
  const out: Finding[] = tx.keyChanges.map((k): Finding => {
    if (k.entity === "account") {
      return {
        code: "account_key_change",
        severity: "critical",
        points: 100,
        reason: `This transaction replaces the key of account ${k.id ?? "(unnamed)"} with ${k.newKey}. Whoever holds the new key controls the account and its funds.`,
      };
    }
    if (k.entity === "token") {
      return {
        code: "token_key_change",
        severity: "high",
        points: 30,
        reason: `This transaction sets the ${k.key} of token ${k.id ?? "(unnamed)"} to ${k.newKey}, which hands that power over the token to the new key.`,
      };
    }
    return {
      code: `${k.entity}_key_change`,
      severity: "medium",
      points: 15,
      reason: `This transaction sets the ${k.key} of ${k.entity} ${k.id ?? "(unnamed)"} to ${k.newKey}.`,
    };
  });
  if (tx.treasuryChange) {
    out.push({
      code: "token_treasury_change",
      severity: "high",
      points: 30,
      reason: `This transaction moves the treasury of token ${tx.treasuryChange.tokenId ?? "(unnamed)"} to ${tx.treasuryChange.newTreasury}.`,
    });
  }
  if (tx.accountDelete) {
    out.push({
      code: "account_delete",
      severity: "critical",
      points: 100,
      reason: `This transaction deletes account ${tx.accountDelete.accountId ?? "(unnamed)"} and sends its whole HBAR balance to ${tx.accountDelete.transferTo ?? "(unnamed)"}.`,
    });
  }
  return out;
}

function contractFindings(tx: DecodedTx): Finding[] {
  const call = tx.contractCall;
  if (!call) return [];
  const approve = call.selector ? APPROVE_SELECTORS[call.selector] : undefined;
  if (approve) {
    return [
      {
        code: "contract_approve",
        severity: "high",
        points: 30,
        reason: `This transaction calls ${approve} on contract ${call.contractId ?? "(unnamed)"}, which grants another account the right to move the payer's tokens.`,
      },
    ];
  }
  return [
    {
      code: "contract_call",
      severity: "medium",
      // What the contract does is unread, so it warns, as an undecoded type does.
      points: WARN_AT,
      reason: `This transaction calls contract ${call.contractId ?? "(unnamed)"}; what the call does inside the contract was not decoded.`,
    },
  ];
}

/** Types the decoder reads only in outline: the rules cannot see what they move. */
function typeFindings(tx: DecodedTx): Finding[] {
  if (DECODED_TYPES.has(tx.type)) return [];
  return [
    {
      code: "type_not_decoded",
      severity: "medium",
      // Enough to warn on its own: what the rules cannot see is never allowed by default.
      points: WARN_AT,
      reason: `This is a ${tx.type} transaction, which Preflight does not decode in detail, so what it moves was not checked.`,
    },
  ];
}

function amountFindings(tx: DecodedTx, history: RecentTransaction[] | null): Finding[] {
  const outflow = payerOutflowTinybars(tx);
  if (outflow === 0n || history === null) return [];
  const pastOutflows = history.flatMap((t) => (t.hbarDelta < 0 ? [BigInt(Math.round(-t.hbarDelta * 1e8))] : []));
  const n = history.length;
  const sends = formatHbar(outflow);
  if (pastOutflows.length === 0) {
    return [
      {
        code: "amount_no_history",
        severity: "medium",
        points: 15,
        reason:
          n === 0
            ? `The payer has no recent transactions on record; this one sends ${sends}.`
            : `The payer sent no HBAR in its last ${n} transactions; this one sends ${sends}.`,
      },
    ];
  }
  const largest = pastOutflows.reduce((a, b) => (b > a ? b : a));
  const was = formatHbar(largest);
  if (outflow > largest * FAR_ABOVE) {
    return [
      {
        code: "amount_far_above_history",
        severity: "high",
        points: 30,
        reason: `This transaction sends ${sends}, more than ${FAR_ABOVE} times the largest the payer sent in its last ${n} transactions (${was}).`,
      },
    ];
  }
  if (outflow > largest) {
    return [
      {
        code: "amount_above_history",
        severity: "low",
        points: 10,
        reason: `This transaction sends ${sends}, more than the largest the payer sent in its last ${n} transactions (${was}).`,
      },
    ];
  }
  return [
    {
      code: "amount_within_history",
      severity: "info",
      points: 0,
      reason: `This transaction sends ${sends}, within what the payer sent in its last ${n} transactions (largest ${was}).`,
    },
  ];
}

/** Tokens and NFTs leaving the payer. Not compared with history, so stated, never left to the model. */
function tokenOutflowFindings(tx: DecodedTx): Finding[] {
  const out: Finding[] = [];
  const debits = new Map<string, bigint>();
  for (const t of tx.tokenTransfers) {
    const amount = big(t.amount);
    if (t.account === tx.payer && amount < 0n) debits.set(t.tokenId, (debits.get(t.tokenId) ?? 0n) - amount);
  }
  for (const [tokenId, amount] of debits) {
    out.push({ code: "token_outflow", severity: "low", points: 10, reason: `This transaction sends ${amount} base units of token ${tokenId} from the payer.` });
  }
  const nfts = tx.nftTransfers.filter((t) => t.sender === tx.payer);
  if (nfts.length > 0) {
    const what = nfts.slice(0, 10).map((t) => `${t.tokenId} #${t.serial}`).join(", ") + (nfts.length > 10 ? ` and ${nfts.length - 10} more` : "");
    out.push({ code: "nft_outflow", severity: "low", points: 10, reason: `This transaction sends ${nfts.length} NFT(s) from the payer: ${what}.` });
  }
  return out;
}

/**
 * Debits from accounts other than the payer. Each such account must sign a transfer from it, so
 * the buyer may be that account and not the fee payer. Spends of an allowance (approved) are signed
 * by the spender, not the owner, and are left out.
 */
function otherDebitFindings(tx: DecodedTx): Finding[] {
  const debits = new Map<string, string[]>();
  const add = (account: string, what: string) => debits.set(account, [...(debits.get(account) ?? []), what]);
  for (const t of tx.hbarTransfers) {
    const amount = big(t.tinybars);
    if (t.account !== tx.payer && !t.approved && amount < 0n) add(t.account, formatHbar(-amount));
  }
  for (const t of tx.tokenTransfers) {
    const amount = big(t.amount);
    if (t.account !== tx.payer && !t.approved && amount < 0n) add(t.account, `${-amount} base units of token ${t.tokenId}`);
  }
  for (const t of tx.nftTransfers) if (t.sender !== tx.payer && !t.approved) add(t.sender, `NFT ${t.tokenId} #${t.serial}`);
  return [...debits].map(([account, what]) => ({
    code: "debit_other_account",
    severity: "medium",
    points: WARN_AT,
    reason: `This transaction takes ${what.slice(0, 5).join(", ")}${what.length > 5 ? ` and ${what.length - 5} more` : ""} from ${account}, which is not the fee payer and must sign for it.`,
  }));
}

function payerFindings(tx: DecodedTx, payerFound: boolean | null): Finding[] {
  const out: Finding[] = [];
  if (payerFound === false) {
    out.push({
      code: "payer_not_found",
      severity: "medium",
      points: 15,
      reason: `The paying account ${tx.payer} does not exist on this network or is deleted, so the transaction cannot run here as built.`,
    });
  }
  if (tx.signatureCount > 0) {
    out.push({ code: "already_signed", severity: "info", points: 0, reason: `The transaction already carries ${tx.signatureCount} signature(s).` });
  }
  return out;
}

const rank = (s: Finding["severity"]) => ["critical", "high", "medium", "low", "info"].indexOf(s);

export function evaluateTx(f: TxFacts): RulesResult {
  const all = [
    ...keyFindings(f.tx),
    ...allowanceFindings(f.tx),
    ...contractFindings(f.tx),
    ...typeFindings(f.tx),
    ...amountFindings(f.tx, f.history),
    ...tokenOutflowFindings(f.tx),
    ...otherDebitFindings(f.tx),
    ...payerFindings(f.tx, f.payerFound),
  ];
  const findings = [...all].sort((a, b) => rank(a.severity) - rank(b.severity));
  const score = Math.min(100, all.reduce((s, x) => s + x.points, 0));
  const critical = all.some((x) => x.severity === "critical");
  const verdict: Verdict = critical || score >= BLOCK_AT ? "block" : score >= WARN_AT ? "warn" : "allow";

  const notDecoded = !DECODED_TYPES.has(f.tx.type);
  const confidence: Confidence = notDecoded ? "low" : f.history === null || f.payerFound !== true ? "medium" : "high";

  const scored = findings.filter((x) => x.severity !== "info");
  const reasons = scored.length > 0 ? findings.map((x) => x.reason) : [NO_EVIDENCE_REASON, ...findings.map((x) => x.reason)];
  if (f.history === null && payerOutflowTinybars(f.tx) > 0n) reasons.push(HISTORY_UNREAD_REASON);
  if (f.tx.tokenTransfers.some((t) => t.account === f.tx.payer && big(t.amount) < 0n)) reasons.push(TOKEN_HISTORY_REASON);
  return { verdict, score, confidence, findings, reasons };
}
