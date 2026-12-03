import { describe, expect, it } from "vitest";
import { createMirrorNode } from "../src/mirrorNode.js";

const BASE = "https://mirror.example";

function fakeFetch(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const hit = Object.keys(routes).find((p) => url.startsWith(p));
    if (!hit) return Response.json({ _status: { messages: [{ message: "Not found" }] } }, { status: 404 });
    return routes[hit]!();
  }) as typeof fetch;
  return { impl, calls };
}

const json = (v: unknown, status = 200) => () => new Response(JSON.stringify(v), { status });

describe("mirror node", () => {
  it("reads the token and its holders above 1% of supply", async () => {
    const { impl, calls } = fakeFetch({
      [`${BASE}/api/v1/tokens/0.0.5001/balances`]: json({ balances: [{ account: "0.0.9", balance: 500 }], links: { next: null } }),
      [`${BASE}/api/v1/tokens/0.0.5001`]: json({ token_id: "0.0.5001", total_supply: "1000" }),
    });
    const r = await createMirrorNode(`${BASE}/`, impl).readToken("0.0.5001");
    expect(r?.holders).toEqual({ balances: [{ account: "0.0.9", balance: 500 }], truncated: false });
    expect(calls[1]).toBe(`${BASE}/api/v1/tokens/0.0.5001/balances?account.balance=gte:10&limit=100`);
    expect(r?.sources).toEqual([`${BASE}/api/v1/tokens/0.0.5001`, calls[1]]);
  });

  it("keeps precision on a supply above 2^53", async () => {
    const { impl, calls } = fakeFetch({
      [`${BASE}/api/v1/tokens/0.0.5001/balances`]: json({ balances: [] }),
      [`${BASE}/api/v1/tokens/0.0.5001`]: json({ token_id: "0.0.5001", total_supply: "9223372036854775800" }),
    });
    await createMirrorNode(BASE, impl).readToken("0.0.5001");
    expect(calls[1]).toContain("gte:92233720368547758&");
  });

  it("marks holders truncated when there is a next page", async () => {
    const { impl } = fakeFetch({
      [`${BASE}/api/v1/tokens/0.0.5001/balances`]: json({ balances: [], links: { next: "/api/v1/...&account.id=gt:0.0.9" } }),
      [`${BASE}/api/v1/tokens/0.0.5001`]: json({ token_id: "0.0.5001", total_supply: "1000" }),
    });
    expect((await createMirrorNode(BASE, impl).readToken("0.0.5001"))?.holders?.truncated).toBe(true);
  });

  it("returns null holders when the balances read fails", async () => {
    const { impl } = fakeFetch({
      [`${BASE}/api/v1/tokens/0.0.5001/balances`]: json({}, 500),
      [`${BASE}/api/v1/tokens/0.0.5001`]: json({ token_id: "0.0.5001", total_supply: "1000" }),
    });
    const r = await createMirrorNode(BASE, impl).readToken("0.0.5001");
    expect(r?.holders).toBeNull();
    expect(r?.sources).toHaveLength(1);
  });

  it("skips the holder read for a zero supply", async () => {
    const { impl, calls } = fakeFetch({ [`${BASE}/api/v1/tokens/0.0.5001`]: json({ token_id: "0.0.5001", total_supply: "0" }) });
    const r = await createMirrorNode(BASE, impl).readToken("0.0.5001");
    expect(r?.holders).toEqual({ balances: [], truncated: false });
    expect(calls).toHaveLength(1);
  });

  it("throws on a 404 that is not the mirror node's own not-found body", async () => {
    const { impl } = fakeFetch({ [`${BASE}/api/v1/tokens/0.0.5001`]: () => new Response("<html>404</html>", { status: 404 }) });
    await expect(createMirrorNode(BASE, impl).readToken("0.0.5001")).rejects.toThrow("check MIRROR_NODE_URL");
  });

  it("throws on a body for another token or an empty body, so it never scores as clean", async () => {
    const other = fakeFetch({ [`${BASE}/api/v1/tokens/0.0.5001`]: json({ token_id: "0.0.9999", total_supply: "1" }) });
    await expect(createMirrorNode(BASE, other.impl).readToken("0.0.5001")).rejects.toThrow("answered for 0.0.9999");
    const empty = fakeFetch({ [`${BASE}/api/v1/tokens/0.0.5001`]: json({}) });
    await expect(createMirrorNode(BASE, empty.impl).readToken("0.0.5001")).rejects.toThrow("answered for undefined");
  });

  it("returns null holders, without a holder read, when the supply is unreadable", async () => {
    const { impl, calls } = fakeFetch({ [`${BASE}/api/v1/tokens/0.0.5001`]: json({ token_id: "0.0.5001" }) });
    const r = await createMirrorNode(BASE, impl).readToken("0.0.5001");
    expect(r?.holders).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("returns null for an unknown token and throws when the mirror node fails", async () => {
    const { impl } = fakeFetch({ [`${BASE}/api/v1/tokens/0.0.7`]: json({}, 503) });
    const mirror = createMirrorNode(BASE, impl);
    expect(await mirror.readToken("0.0.5001")).toBeNull();
    await expect(mirror.readToken("0.0.7")).rejects.toThrow("mirror node returned 503");
  });
});
