// The Hedera Agent Kit plugin: check_token and check_address tools. Each call pays Preflight
// in USDC over x402 from the account the kit's client runs as.

import type { Client } from "@hiero-ledger/sdk";
import type { Context, Plugin, Tool } from "@hashgraph/hedera-agent-kit";
import type { ClientHederaSigner } from "@x402/hedera";
import { z } from "zod";
import { type CheckResult, createPreflightClient, type PreflightClient, PreflightError, resolveBaseUrl, summarize } from "./client.js";
import { networkOf, operatorSigner } from "./operatorSigner.js";

export interface PreflightPluginOptions {
  /** Preflight's origin. Defaults to the PREFLIGHT_URL environment variable. */
  baseUrl?: string;
  /** Refuse any check priced above this, in USD. Default $0.05. */
  maxPaymentUsd?: number;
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
      fetch: options.fetch,
    });
  };

  return {
    name: "preflight-agent",
    version: "0.1.0",
    description: "Paid risk checks on Hedera tokens and addresses from Preflight, settled over x402 from your own account",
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
      ];
    },
  };
}
