// The Express app: per-IP rate limit, the free ledger route, input validation,
// then the x402 paywall in front of the paid check routes.

import express, { type ErrorRequestHandler, type Express, type RequestHandler } from "express";
import type { FacilitatorClient } from "@x402/core/server";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import type { Config, HederaNetwork } from "./config.js";
import type { Db } from "./db.js";
import { formatUsd, readLedger, recordLedgerRow } from "./ledger.js";
import { paymentIdOf, registerPaymentHooks, type SettledPayment } from "./payments.js";
import { createRateLimiter, ipRateLimit } from "./rateLimit.js";
import { createSpendCap } from "./spendCap.js";
import { AGENT_CARD_PATH, agentIdentity, buildAgentCard, identityHeaders } from "./identity.js";
import { runTokenCheck, TOKEN_ID, type CheckResult, type TokenCheckInput } from "./checks/token.js";

export interface AppDeps {
  config: Config;
  db: Db;
  facilitators: FacilitatorClient | FacilitatorClient[];
  /** Override the token check (tests). */
  tokenCheck?: (input: TokenCheckInput) => Promise<CheckResult>;
}

const TOKEN_ROUTE = "/v1/check/token";

const validateTokenBody: RequestHandler = (req, res, next) => {
  const tokenId = (req.body as { tokenId?: unknown } | undefined)?.tokenId;
  if (typeof tokenId !== "string" || !TOKEN_ID.test(tokenId)) {
    res.status(400).json({ error: "invalid_request", message: "Body must be JSON with tokenId like 0.0.456858" });
    return;
  }
  next();
};

export function createApp(deps: AppDeps): Express {
  const { config, db } = deps;
  const tokenCheck = deps.tokenCheck ?? runTokenCheck;

  const scheme = new ExactHederaScheme();
  // Prices are set in USD and settle in the network's default USDC, whose 6 decimals make
  // one atomic unit one micro-USD. Any other asset throws rather than book a wrong value.
  const usdcMicro = (p: SettledPayment): number => {
    const decimals = scheme.getAssetDecimals(p.asset, p.network as HederaNetwork);
    if (decimals !== 6) throw new Error(`revenue in asset ${p.asset} has ${decimals ?? "unknown"} decimals, expected USDC's 6`);
    return Number(p.amountAtomic);
  };
  const builders = new Set(config.builderAccountIds);
  const recordRevenue = (p: SettledPayment) => {
    recordLedgerRow(db, {
      kind: builders.has(p.payer) ? "revenue_builder" : "revenue_external",
      direction: "in",
      counterparty: p.payer,
      amountAtomic: p.amountAtomic,
      asset: p.asset,
      usdMicro: usdcMicro(p),
      purpose: `x402 payment for ${p.route}`,
      txId: p.settleTx,
      evidence: { paymentId: p.paymentId, network: p.network },
      dedupeKey: `payment:${p.paymentId}`,
    });
  };

  const server = new x402ResourceServer(deps.facilitators).register(config.network, scheme);
  const payments = registerPaymentHooks(server, db, createRateLimiter(config.rateLimitPayerPerMin), recordRevenue);
  // Settled payments whose revenue row failed earlier get another try at each start.
  payments.backfillRevenue();

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxyHops);

  // Every response, 402s and errors included, names the agent that sent it.
  const identity = agentIdentity(config);
  const headers = identityHeaders(identity);
  app.use((_req, res, next) => {
    res.set(headers);
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.use(ipRateLimit(createRateLimiter(config.rateLimitIpPerMin)));

  // The public books: every ledger row, the totals, and this hour's spend cap.
  const spendCap = createSpendCap(db, config.spendCapUsdMicroPerHour);
  app.get("/v1/ledger", (_req, res) => {
    const cap = spendCap.status();
    res.json({
      network: config.network,
      ...readLedger(db, config.network),
      // Settled payments whose revenue row could not be written: revenue is understated by these.
      unbookedPayments: payments.unbookedCount(),
      spendCap: {
        windowStart: cap.windowStart,
        capUsd: formatUsd(cap.capUsdMicro),
        spentUsd: formatUsd(cap.spentUsdMicro),
        remainingUsd: formatUsd(cap.remainingUsdMicro),
      },
    });
  });

  const agentCard = buildAgentCard(config);
  app.get(AGENT_CARD_PATH, (_req, res) => {
    res.set({ "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=300" });
    res.json(agentCard);
  });

  app.use(express.json({ limit: "16kb" }));

  // Validate before the paywall, so a malformed request is never asked to pay.
  app.post(TOKEN_ROUTE, validateTokenBody);

  app.use(
    paymentMiddleware(
      {
        [`POST ${TOKEN_ROUTE}`]: {
          accepts: {
            scheme: "exact",
            network: config.network,
            payTo: config.payTo,
            price: `$${config.priceCheckUsd}`,
          },
          description: "Preflight token risk check",
          mimeType: "application/json",
        },
      },
      server,
    ),
  );

  app.post(TOKEN_ROUTE, async (req, res, next) => {
    try {
      const header = req.get("payment-signature") ?? req.get("x-payment");
      if (!header) throw new Error("paid route reached without a payment header");
      const paymentId = paymentIdOf(decodePaymentSignatureHeader(header));
      const result = { ...(await tokenCheck({ tokenId: (req.body as TokenCheckInput).tokenId })), agent: identity };
      payments.recordResult(paymentId, result);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.use(jsonErrors);

  return app;
}

/** Final error handler: JSON only, never a stack trace. Body-parser errors keep their 4xx status. */
const jsonErrors: ErrorRequestHandler = (err, _req, res, _next) => {
  // Only body-parser's own errors (type "entity.*" / "charset.*") keep their 4xx; anything else is a 500.
  const fromBodyParser = typeof err?.type === "string" && /^(entity|charset|encoding)\./.test(err.type);
  const status = fromBodyParser && typeof err.status === "number" && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "request_failed", error: String(err) }));
  if (res.headersSent) return;
  res.status(status).json({ error: status === 500 ? "internal_error" : "invalid_request" });
};
