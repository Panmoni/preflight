// Fixed-window rate limiter, in memory. One process serves all traffic, so no shared store.

import type { RequestHandler } from "express";

export interface RateLimiter {
  /** Counts one hit for `key`; returns false once the key is over its limit this window. */
  hit(key: string): boolean;
}

export function createRateLimiter(limitPerWindow: number, windowMs = 60_000, now: () => number = Date.now): RateLimiter {
  const windows = new Map<string, { start: number; count: number }>();
  let lastSweep = now();

  return {
    hit(key) {
      const t = now();
      // Drop expired windows once per window so the map cannot grow without bound.
      if (t - lastSweep >= windowMs) {
        for (const [k, w] of windows) if (t - w.start >= windowMs) windows.delete(k);
        lastSweep = t;
      }
      const w = windows.get(key);
      if (!w || t - w.start >= windowMs) {
        windows.set(key, { start: t, count: 1 });
        return limitPerWindow > 0;
      }
      w.count += 1;
      return w.count <= limitPerWindow;
    },
  };
}

/** Express middleware: 429 once an IP passes its limit. Mount it before the payment middleware. */
export function ipRateLimit(limiter: RateLimiter): RequestHandler {
  return (req, res, next) => {
    if (limiter.hit(req.ip ?? "unknown")) return next();
    res.status(429).set("Retry-After", "60").json({ error: "rate_limited", scope: "ip" });
  };
}
