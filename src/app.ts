// The Express app: per-IP rate limit, input validation, then the x402 paywall
// in front of the paid check routes.

import express, { type ErrorRequestHandler, type Express, type RequestHandler } from "express";
import type { FacilitatorClient } from "@x402/core/server";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { paymentIdOf, registerPaymentHooks } from "./payments.js";
import { createRateLimiter, ipRateLimit } from "./rateLimit.js";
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

  const server = new x402ResourceServer(deps.facilitators).register(config.network, new ExactHederaScheme());
  const payments = registerPaymentHooks(server, db, createRateLimiter(config.rateLimitPayerPerMin));

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxyHops);

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.use(ipRateLimit(createRateLimiter(config.rateLimitIpPerMin)));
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
      const result = await tokenCheck({ tokenId: (req.body as TokenCheckInput).tokenId });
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
