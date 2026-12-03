// Canonical JSON: keys sorted at every depth, so equal values hash and sign the same.

import { createHash } from "node:crypto";

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

export const canonicalJson = (v: unknown): string => JSON.stringify(sortKeys(v));

export const sha256Hex = (s: string): string => createHash("sha256").update(s).digest("hex");

export const canonicalHash = (v: unknown): string => sha256Hex(canonicalJson(v));
