// The Express app: per-IP rate limit, the free ledger, policy and receipt routes, input
// validation, the policy gate, then the x402 paywall in front of the paid check routes.

import express, { type ErrorRequestHandler, type Express, type RequestHandler } from "express";
import type { FacilitatorClient } from "@x402/core/server";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { mirrorUsdcBalance } from "./balance.js";
import { usdToMicro, type Config, type HederaNetwork } from "./config.js";
import type { Db } from "./db.js";
import { readBooks } from "./books.js";
import { BOOKS_PAGE_HTML, booksPageCsp } from "./booksPage.js";
import { outboxStatus } from "./hcs.js";
import { formatUsd, readLedger, recordLedgerRow } from "./ledger.js";
import type { TxReader } from "./mirrorNode.js";
import { paymentIdOf, registerPaymentHooks, type SettledPayment } from "./payments.js";
import { createPolicy, type Policy } from "./policy.js";
import { createRateLimiter, ipRateLimit } from "./rateLimit.js";
import { checkHash, pendingReceiptCount, readReceipt, recordReceipt } from "./receipts.js";
import type { SpendCap } from "./spendCap.js";
import { AGENT_CARD_PATH, agentIdentity, buildAgentCard, identityHeaders } from "./identity.js";
import type { Signer } from "./signing.js";
import { TIERS, TOKEN_ID, type Tier, type TokenCheck } from "./checks/token.js";
import { isAddress, type AddressCheck } from "./checks/address.js";
import { createGuardStatusReader, type TreasuryGuardView } from "./guard/status.js";
import { isAgentId, isUaid, type AgentCheck } from "./checks/agent.js";

export interface AppDeps {
  config: Config;
  db: Db;
  facilitators: FacilitatorClient | FacilitatorClient[];
  tokenCheck: TokenCheck;
  addressCheck: AddressCheck;
  agentCheck: AgentCheck;
  signer: Signer;
  /** The adaptive policy; built from config with a mirror-node balance when omitted. */
  policy?: Policy;
  /** The process's one hourly spend cap, shared with every outbound spend path. */
  spendCap: SpendCap;
  /** Reads settle transactions back from the chain. When set, unsure payments are reconciled at start and every minute. */
  txReader?: TxReader;
  /** Override the treasury guard's status read (tests). Defaults to a live read when configured. */
  guardStatus?: () => Promise<TreasuryGuardView>;
}

type CheckOutcome = Awaited<ReturnType<TokenCheck>> | Awaited<ReturnType<AddressCheck>> | Awaited<ReturnType<AgentCheck>>;

/** One paid check route: how to validate its body, describe it to buyers and run it. */
interface CheckRoute {
  path: string;
  isValid(body: Record<string, unknown>): boolean;
  invalidMessage: string;
  description: string;
  run(body: Record<string, unknown>, tier: Tier): Promise<CheckOutcome>;
}

const CHECK_ID = /^[A-Za-z0-9-]{1,64}$/;

const RECONCILE_INTERVAL_MS = 60_000;

/** Each tier's base price in micro-USD, before the policy's Lean and demand uplifts. */
export function basePrices(config: Config): Record<Tier, number> {
  return {
    quick: usdToMicro("PRICE_QUICK_USD", config.priceQuickUsd),
    standard: usdToMicro("PRICE_STANDARD_USD", config.priceStandardUsd),
  };
}

export function createDefaultPolicy(config: Config, db: Db): Policy {
  return createPolicy({
    db,
    config,
    basePrices: basePrices(config),
    fetchBalanceUsdMicro: mirrorUsdcBalance(config.network, config.mirrorNodeUrl, config.payTo),
  });
}

/** The tier a validated body asks for; Quick when it names none. */
const tierOf = (body: unknown): Tier => ((body as { tier?: Tier } | undefined)?.tier === "standard" ? "standard" : "quick");

/** Validate before the paywall, so a malformed request is never asked to pay. */
const validateBody =
  (route: CheckRoute): RequestHandler =>
  (req, res, next) => {
    const body = req.body as Record<string, unknown> | undefined;
    const tierOk = body?.tier === undefined || TIERS.includes(body.tier as Tier);
    if (!body || typeof body !== "object" || !route.isValid(body) || !tierOk) {
      res.status(400).json({ error: "invalid_request", message: route.invalidMessage });
      return;
    }
    next();
  };

export function createApp(deps: AppDeps): Express {
  const { config, db, tokenCheck, addressCheck, agentCheck, signer, spendCap } = deps;
  const policy = deps.policy ?? createDefaultPolicy(config, db);
  // Read per request, so a mode or demand change reprices the next 402.
  const priceOf = (tier: Tier) => policy.price(tier);

  const scheme = new ExactHederaScheme();
  // Prices are set in USD and settle in the network's default USDC, whose 6 decimals make
  // one atomic unit one micro-USD. Any other asset throws rather than book a wrong value.
  const usdcMicro = (p: SettledPayment): number => {
    const decimals = scheme.getAssetDecimals(p.asset, p.network as HederaNetwork);
    if (decimals !== 6) throw new Error(`revenue in asset ${p.asset} has ${decimals ?? "unknown"} decimals, expected USDC's 6`);
    return Number(p.amountAtomic);
  };
  const builders = new Set(config.builderAccountIds);
  // False while old payments are backfilled at boot, so they are not counted as new demand.
  let live = false;
  const recordRevenue = (p: SettledPayment) => {
    // Demand is measured in outside buyers' settled checks: unpaid requests, the builder's
    // own payers and old payments found by reconciliation cannot push prices up.
    if (live && !p.reconciled && !builders.has(p.payer)) policy.recordRequest();
    recordLedgerRow(db, {
      network: config.network,
      kind: builders.has(p.payer) ? "revenue_builder" : "revenue_external",
      direction: "in",
      counterparty: p.payer,
      amountAtomic: p.amountAtomic,
      asset: p.asset,
      usdMicro: usdcMicro(p),
      purpose: `x402 payment for ${p.route}`,
      txId: p.settleTx,
      // Booked from a mirror-node read, after the request that paid had ended.
      evidence: { paymentId: p.paymentId, network: p.network, ...(p.reconciled ? { reconciled: true } : {}) },
      dedupeKey: `payment:${p.paymentId}`,
    });
  };

  const server = new x402ResourceServer(deps.facilitators).register(config.network, scheme);
  const payments = registerPaymentHooks(server, db, createRateLimiter(config.rateLimitPayerPerMin), recordRevenue);
  // Settled payments whose revenue row failed earlier get another try at each start.
  payments.backfillRevenue();
  live = true;

  const reader = deps.txReader;
  if (reader) {
    const reconcile = () =>
      payments.reconcile(reader, config.payTo, config.network).catch((err: unknown) => {
        console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "payment_reconcile_sweep_failed", error: String(err) }));
      });
    void reconcile();
    setInterval(reconcile, RECONCILE_INTERVAL_MS).unref();
  }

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

  // Before the rate limit, so a peer's dashboard can read a 429 or an error from /v1/books too.
  app.use("/v1/books", (_req, res, next) => {
    res.set("Access-Control-Allow-Origin", "*");
    next();
  });

  app.use(ipRateLimit(createRateLimiter(config.rateLimitIpPerMin)));

  // The public HCS topic, and what has not reached it yet.
  const hcsStatus = () => ({ topicId: config.hcs?.topicId ?? null, ...outboxStatus(db), pendingReceipts: pendingReceiptCount(db) });

  // The public books: every ledger row, the totals, this hour's spend cap and the
  // on-chain treasury guard (null until it is deployed).
  const guardStatus = deps.guardStatus ?? (config.treasuryGuard ? createGuardStatusReader(config.treasuryGuard) : null);
  app.get("/v1/ledger", async (_req, res) => {
    const treasuryGuard = guardStatus ? await guardStatus() : null;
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
      hcs: hcsStatus(),
      treasuryGuard,
    });
  });

  // The dashboard's data: this instance's books, runway and pending HCS posts. Open to any
  // origin, so one network's dashboard can show the other network's books beside its own.
  app.get("/v1/books", (_req, res) => {
    res.json({
      instance: config.policy.instance,
      ...readBooks(db, { network: config.network, publicPayers: config.booksPublicPayers, builderAccountIds: config.builderAccountIds }),
      policy: policy.state(),
      unbookedPayments: payments.unbookedCount(),
      hcs: hcsStatus(),
      peers: config.booksPeerUrls,
    });
  });

  const booksCsp = booksPageCsp(config.booksPeerUrls);
  app.get("/books", (_req, res) => {
    res.set({ "Content-Security-Policy": booksCsp, "Cache-Control": "public, max-age=60", "X-Content-Type-Options": "nosniff" });
    res.type("html").send(BOOKS_PAGE_HTML);
  });

  // The card advertises the key that actually signs responses.
  const agentCard = buildAgentCard({ ...config, signingPublicKey: signer.publicKey });
  app.get(AGENT_CARD_PATH, (_req, res) => {
    res.set({ "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=300" });
    res.json(agentCard);
  });

  // The agent's mode, runway, demand and current prices.
  app.get("/v1/policy", (_req, res) => {
    res.json(policy.state());
  });

  // A check's receipt: its Merkle proof, and the HCS sequence number once its batch posts.
  app.get("/v1/receipts/:checkId", (req, res) => {
    const receipt = CHECK_ID.test(req.params.checkId) ? readReceipt(db, req.params.checkId) : null;
    if (!receipt) {
      res.status(404).json({ error: "not_found", message: "No published receipt for that checkId" });
      return;
    }
    res.json({ network: config.network, ...receipt });
  });

  app.use(express.json({ limit: "16kb" }));

  const settledPayment = db.prepare("SELECT 1 FROM consumed_payments WHERE payment_id = ? AND status = 'settled'");
  const takenPayment = db.prepare("SELECT amount_atomic, asset FROM consumed_payments WHERE payment_id = ? AND status <> 'released'");
  /** The payment ID a header names, or null when there is none or it does not decode. */
  const paymentIdIn = (header: string | undefined): string | null => {
    if (!header) return null;
    try {
      return paymentIdOf(decodePaymentSignatureHeader(header));
    } catch {
      return null; // Not a decodable payment; the paywall rejects it on its own terms.
    }
  };
  // Refuses work the current mode does not take (Survival: Quick only; Hibernate: nothing).
  // A paid replay of finished work is still answered from the payment record.
  const policyGate: RequestHandler = (req, res, next) => {
    const tier = tierOf(req.body);
    if (policy.allows(tier)) return next();
    const paymentId = paymentIdIn(req.get("payment-signature") ?? req.get("x-payment"));
    if (paymentId !== null && settledPayment.get(paymentId) !== undefined) return next();
    const { mode } = policy.state();
    res
      .status(503)
      .set("Retry-After", "900")
      .json({ error: "unavailable_in_mode", mode, message: `Preflight is in ${mode} mode and is not taking ${tier} checks` });
  };

  const routes: CheckRoute[] = [
    {
      path: "/v1/check/token",
      isValid: (b) => typeof b.tokenId === "string" && TOKEN_ID.test(b.tokenId),
      invalidMessage: 'Body must be JSON with tokenId like 0.0.456858 and an optional tier of "quick" (default) or "standard"',
      description: "Preflight token risk check (Quick: rules only; Standard: rules plus LLM-written reasons)",
      run: (b, tier) => tokenCheck({ tokenId: b.tokenId as string, tier }),
    },
    {
      path: "/v1/check/address",
      isValid: (b) => isAddress(b.address),
      invalidMessage:
        'Body must be JSON with address as a Hedera account ID like 0.0.1234 or a 0x EVM address, and an optional tier of "quick" (default) or "standard"',
      description: "Preflight address risk check (Quick: rules only; Standard: rules plus LLM-written reasons)",
      run: (b, tier) => addressCheck({ address: b.address as string, tier }),
    },
    {
      path: "/v1/check/agent",
      // Exactly one identity: an ERC-8004 agent ID or an HCS-14 UAID.
      isValid: (b) => (b.agentId === undefined ? isUaid(b.uaid) : isAgentId(b.agentId) && b.uaid === undefined),
      invalidMessage:
        'Body must be JSON with either agentId (an ERC-8004 agent ID on Hedera testnet, a non-negative integer) or uaid (an HCS-14 UAID), and an optional tier of "quick" (default) or "standard"',
      description: "Preflight agent check (Quick: the identity resolves; Standard: adds ERC-8004 reputation and settled payments)",
      run: (b, tier) => agentCheck(b.agentId === undefined ? { uaid: b.uaid as string, tier } : { agentId: b.agentId as number, tier }),
    },
  ];

  // Validate before the paywall, so a malformed request is never asked to pay, and gate on
  // the mode before it, so a refused request is never charged.
  for (const route of routes) app.post(route.path, validateBody(route), policyGate);

  app.use(
    paymentMiddleware(
      Object.fromEntries(
        routes.map((route) => [
          `POST ${route.path}`,
          {
            accepts: {
              scheme: "exact",
              network: config.network,
              payTo: config.payTo,
              // Priced per tier from the validated body; a payment made for Quick does not match Standard.
              // getBody is called unconditionally: an adapter without it must fail, never default to the Quick price.
              // A retry of a payment already taken keeps the amount it was taken at, so a reprice in
              // between never turns a lost response into a second charge; the payment hooks still pin
              // the exact payload and request.
              price: (ctx: { adapter: unknown; paymentHeader?: string }) => {
                const tier = tierOf((ctx.adapter as { getBody(): unknown }).getBody());
                const paymentId = paymentIdIn(ctx.paymentHeader);
                const taken = paymentId === null ? undefined : (takenPayment.get(paymentId) as { amount_atomic: string; asset: string } | undefined);
                return taken ? { amount: taken.amount_atomic, asset: taken.asset } : priceOf(tier);
              },
            },
            description: route.description,
            mimeType: "application/json",
          },
        ]),
      ),
      server,
    ),
  );

  for (const route of routes) {
    app.post(route.path, async (req, res, next) => {
      try {
        const header = req.get("payment-signature") ?? req.get("x-payment");
        if (!header) throw new Error("paid route reached without a payment header");
        const paymentId = paymentIdOf(decodePaymentSignatureHeader(header));
        const tier = tierOf(req.body);
        const outcome = await route.run(req.body as Record<string, unknown>, tier);
        if (outcome.kind === "llm_down") {
          // A 4xx/5xx makes the x402 middleware cancel instead of settle, so this payment is never taken.
          res.status(503).json({
            error: "llm_unavailable",
            ...(outcome.cause === "spend_cap" && { cause: "spend_cap" }),
            message:
              outcome.cause === "spend_cap"
                ? "This hour's outbound spend cap is reached, so the Standard check could not run. This payment was not settled; Quick is offered instead."
                : "Every LLM provider is down, so the Standard check could not run. This payment was not settled.",
            offer: { tier: "quick", price: priceOf("quick"), retry: `POST ${route.path} with tier "quick"` },
          });
          return;
        }
        // The identity is inside the signed payload, so a relay cannot swap whose verdict it is.
        const verdict = { ...outcome.result, agent: identity };
        // The receipt commits to the verdict and is itself signed. It is recorded before
        // the result, so no stored result lacks one.
        const hash = checkHash(verdict);
        const signed = signer.sign({ ...verdict, receipt: { checkHash: hash, url: `/v1/receipts/${verdict.checkId}` } });
        recordReceipt(db, { checkId: verdict.checkId, paymentId, checkHash: hash });
        payments.recordResult(paymentId, signed);
        res.json(signed);
      } catch (err) {
        next(err);
      }
    });
  }

  app.use(jsonErrors);

  return app;
}

/** Final error handler: JSON only, never a stack trace. Body-parser errors keep their 4xx status. */
const jsonErrors: ErrorRequestHandler = (err, req, res, _next) => {
  // Only body-parser's own errors (type "entity.*" / "charset.*") keep their 4xx; anything else is a 500.
  const fromBodyParser = typeof err?.type === "string" && /^(entity|charset|encoding)\./.test(err.type);
  const status = fromBodyParser && typeof err.status === "number" && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) {
    const body = req.body as { tokenId?: unknown; address?: unknown; agentId?: unknown; uaid?: unknown; tier?: unknown } | undefined;
    console.error(
      JSON.stringify({
        at: new Date().toISOString(),
        level: "error",
        event: "request_failed",
        method: req.method,
        path: req.path,
        tokenId: typeof body?.tokenId === "string" ? body.tokenId : null,
        address: typeof body?.address === "string" ? body.address : null,
        agentId: typeof body?.agentId === "number" ? body.agentId : null,
        uaid: typeof body?.uaid === "string" ? body.uaid.slice(0, 200) : null,
        tier: typeof body?.tier === "string" ? body.tier : null,
        error: String(err),
        stack: err instanceof Error ? err.stack : undefined,
      }),
    );
  }
  if (res.headersSent) return;
  res.status(status).json({ error: status === 500 ? "internal_error" : "invalid_request" });
};
