// The Hedera Agent Kit plugin: check_token, check_address, check_agent and check_tx tools. Each call pays Preflight
// in USDC over x402 from the account the kit's client runs as.

import type { Client } from "@hiero-ledger/sdk";
import type { Context, Plugin, Tool } from "@hashgraph/hedera-agent-kit";
import type { ClientHederaSigner } from "@x402/hedera";
import { z } from "zod";
import { type CheckResult, createPreflightClient, MAX_TX_BYTES, type PreflightClient, PreflightError, resolveBaseUrl, summarize } from "./client.js";
import { networkOf, operatorSigner } from "./operatorSigner.js";

export interface PreflightPluginOptions {
  /** Preflight's origin. Defaults to the PREFLIGHT_URL environment variable. */
  baseUrl?: string;
  /** Refuse a token, address or agent check priced above this, in USD. Default $0.05. check_tx has its own cap. */
  maxPaymentUsd?: number;
  /** Refuse a Deep transaction check (check_tx) priced above this, in USD. Default $0.20. */
  maxDeepPaymentUsd?: number;
  /** Pays instead of the kit client's operator, for clients that hold no operator key. */
  signer?: ClientHederaSigner;
  fetch?: typeof fetch;
}

const tier = z
  .enum(["quick", "standard"])
  .optional()
  .describe('"quick" (default, base price $0.005): rules only. "standard" (base price $0.02): rules plus reasons written by an LLM.');

const tokenParams = z.object({
  tokenId: z
    .string()
    .regex(/^0\.0\.\d{1,19}$/)
    .describe("Hedera token ID, like 0.0.456858"),
  tier,
});

const addressParams = z.object({
  address: z
    .string()
    .regex(/^(0\.0\.\d{1,19}|0x[0-9a-fA-F]{40})$/)
    .describe("Hedera account ID like 0.0.1234, or a 0x EVM address"),
  tier,
});

const agentParams = z
  .object({
    agentId: z.number().int().nonnegative().optional().describe("ERC-8004 agent ID in the Hedera testnet IdentityRegistry. Give this or uaid, not both."),
    uaid: z
      .string()
      .max(512)
      .regex(/^uaid:(aid|did):\S+$/)
      .optional()
      .describe("HCS-14 UAID, like uaid:aid:..., resolved through the HOL Registry Broker. Give this or agentId, not both."),
    tier: z
      .enum(["quick", "standard"])
      .optional()
      .describe('"quick" (default, base price $0.005): the identity resolves. "standard" (base price $0.02): adds ERC-8004 reputation feedback and settled payments.'),
  })
  .refine((p) => (p.agentId === undefined) !== (p.uaid === undefined), { message: "Give exactly one of agentId or uaid" });

const txParams = z.object({
  transaction: z
    .string()
    .min(1)
    .max(2 + MAX_TX_BYTES * 2)
    .regex(/^\s*(?:(?:0[xX])?[0-9a-fA-F]+|[A-Za-z0-9+/]+={0,2})\s*$/)
    .describe("The frozen, unsigned transaction's bytes as hex or base64: the Agent Kit's RETURN_BYTES output"),
});

type Envelope = { raw: Record<string, unknown>; humanMessage: string };

function failure(err: unknown): Envelope {
  if (err instanceof PreflightError) {
    // The message says whether a payment was sent and, if so, when it stops being able to settle.
    return {
      raw: { status: "ERROR", error: err.code, httpStatus: err.status, paymentTx: err.paymentTx ?? null, payment: err.payment ?? null, body: err.body },
      humanMessage: `Preflight check failed (${err.code}): ${err.message}`,
    };
  }
  // Thrown while setting up, before any request went out (no URL, no operator, a bad cap or payer ID).
  const message = err instanceof Error ? err.message : String(err);
  return { raw: { status: "ERROR", error: message, paymentTx: null }, humanMessage: `Preflight check failed before any payment: ${message}` };
}

function success(subject: string, result: CheckResult): Envelope {
  return { raw: { ...result, status: "SUCCESS" }, humanMessage: summarize(subject, result) };
}

/** A tx check whose client already matched transaction.bytesSha256 to the bytes it sent. */
function txSuccess(result: CheckResult): Envelope {
  const sha = result.transaction!.bytesSha256;
  const envelope = success(`transaction ${sha.slice(0, 16)}`, result);
  const advice =
    result.verdict === "block"
      ? "Preflight blocks this transaction: do not sign it."
      : "If you sign, sign only these bytes, unchanged.";
  return {
    raw: { ...envelope.raw, bytesMatch: true },
    humanMessage: `${envelope.humanMessage} The verdict covers exactly these bytes (SHA-256 ${sha}). ${advice}`,
  };
}

/** A failed tx check: no verdict covers the transaction, so the agent must not sign on it. */
function txFailure(err: unknown): Envelope {
  const envelope = failure(err);
  return { raw: { ...envelope.raw, bytesMatch: false }, humanMessage: `${envelope.humanMessage} No verdict covers this transaction; do not sign it on this check.` };
}

/** Reads a tool's JSON output back into the kit's { raw, humanMessage } shape. */
function outputParser(rawOutput: string): Envelope {
  try {
    const parsed = JSON.parse(rawOutput) as Envelope;
    if (parsed && typeof parsed.humanMessage === "string") return parsed;
  } catch {
    // fall through
  }
  return { raw: { status: "PARSE_ERROR", originalOutput: rawOutput }, humanMessage: "Error: the Preflight tool's output was malformed." };
}

export function preflightPlugin(options: PreflightPluginOptions = {}): Plugin {
  const clientFor = (client: Client, ctx: Context): PreflightClient => {
    // In a return-bytes mode the agent must not sign, so the operator never pays; only an explicit signer can.
    if (!options.signer && ctx.mode !== undefined && /returnbytes/i.test(ctx.mode)) {
      throw new Error(`The kit runs in ${ctx.mode} mode, where the agent signs nothing; pass preflightPlugin({ signer }) to pay for checks`);
    }
    return createPreflightClient({
      baseUrl: options.baseUrl,
      network: networkOf(client),
      signer: options.signer ?? operatorSigner(client),
      maxPaymentUsd: options.maxPaymentUsd,
      maxDeepPaymentUsd: options.maxDeepPaymentUsd,
      fetch: options.fetch,
    });
  };

  return {
    name: "preflight-agent",
    version: "0.1.0",
    description: "Paid risk checks on Hedera tokens, addresses, agents and unsigned transactions from Preflight, settled over x402 from your own account",
    tools: (_context: Context): Tool[] => {
      // Fail at registration, not at the first paid call, when no URL is configured.
      resolveBaseUrl(options.baseUrl);
      return [
        {
          method: "check_token",
          name: "Preflight token check",
          description:
            "Before you buy, accept or pay in a Hedera token, check it for risk: admin, freeze, wipe, supply and pause keys, custom fees, holder concentration, token age. Base price $0.005 (quick) or $0.02 (standard) in USDC, paid from your account; busy periods cost more. Returns allow, warn or block with reasons and evidence links.",
          parameters: tokenParams,
          toolType: "transaction",
          outputParser,
          execute: async (client: Client, ctx: Context, params: z.infer<typeof tokenParams>) => {
            try {
              return success(params.tokenId, await clientFor(client, ctx).checkToken(params));
            } catch (err) {
              return failure(err);
            }
          },
        },
        {
          method: "check_address",
          name: "Preflight address check",
          description:
            "Before you pay or approve a Hedera account or EVM address, check it for risk: scam and sanction labels, account age, key structure, recent activity, deleted or contract accounts. Base price $0.005 (quick) or $0.02 (standard) in USDC, paid from your account; busy periods cost more. Returns allow, warn or block with reasons and evidence links.",
          parameters: addressParams,
          toolType: "transaction",
          outputParser,
          execute: async (client: Client, ctx: Context, params: z.infer<typeof addressParams>) => {
            try {
              return success(params.address, await clientFor(client, ctx).checkAddress(params));
            } catch (err) {
              return failure(err);
            }
          },
        },
        {
          method: "check_agent",
          name: "Preflight agent check",
          description:
            "Before you pay or hire another agent, check that it is who it says it is and that it delivers: its ERC-8004 identity (Hedera testnet) or HCS-14 UAID resolves and its registration file points back at it; standard adds ERC-8004 reputation feedback and the USDC payments its wallet has received. Base price $0.005 (quick) or $0.02 (standard) in USDC, paid from your account; busy periods cost more. Returns allow, warn or block with reasons and evidence links.",
          parameters: agentParams,
          toolType: "transaction",
          outputParser,
          execute: async (client: Client, ctx: Context, params: z.infer<typeof agentParams>) => {
            try {
              const { tier } = params;
              const id = params.agentId !== undefined ? { agentId: params.agentId } : { uaid: params.uaid! };
              const subject = "agentId" in id ? `ERC-8004 agent ${id.agentId}` : id.uaid;
              return success(subject, await clientFor(client, ctx).checkAgent({ ...id, tier }));
            } catch (err) {
              return failure(err);
            }
          },
        },
        {
          method: "check_tx",
          name: "Preflight transaction check",
          description:
            "Before you sign a Hedera transaction, have Preflight read it: pass the frozen, unsigned bytes (the RETURN_BYTES output) and get what it does in plain language, compared with the payer's history, with allow, warn or block. Deep tier, base price $0.10 in USDC, paid from your account; busy periods cost more. The tool checks that the verdict covers exactly the bytes you passed. On block, or on any error (hash_mismatch included), do not sign.",
          parameters: txParams,
          toolType: "transaction",
          outputParser,
          execute: async (client: Client, ctx: Context, params: z.infer<typeof txParams>) => {
            let result: CheckResult;
            try {
              result = await clientFor(client, ctx).checkTx(params);
            } catch (err) {
              return txFailure(err);
            }
            // Outside the try: the check is paid for, so nothing here may read as "before any payment".
            return txSuccess(result);
          },
        },
      ];
    },
  };
}
