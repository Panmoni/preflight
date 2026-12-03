import { describe, expect, it } from "vitest";
import { createAgentRegistry, displayName, ERC8004_REPUTATION_REGISTRY, IPFS_GATEWAY, isBlockedAddress, MAX_SUMMARY_CLIENTS, registrationUrl, shownUri } from "../src/agentRegistry.js";
import { ERC8004_IDENTITY_REGISTRY } from "../src/identity.js";

const MIRROR = "https://mirror.test";
const HOL = "https://hol.test/api/v1";
const USDC = "0.0.429274";
const w = (n: number | bigint) => BigInt(n).toString(16).padStart(64, "0");
const addrWord = (a: string) => a.slice(2).toLowerCase().padStart(64, "0");
const OWNER = "0x" + "cd".repeat(20);
const WALLET = "0x" + "ab".repeat(20);
const URI = "https://agent.example/card.json";
const stringRet = (s: string) => {
  const hex = Buffer.from(s).toString("hex");
  return "0x" + w(0x20) + w(hex.length / 2) + hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
};
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const revert = (data: string) => json(400, { _status: { messages: [{ message: "CONTRACT_REVERT_EXECUTED", data }] } });

type Handler = (url: string, init: RequestInit | undefined, call: { to: string; data: string } | null) => Response | Promise<Response>;

function registry(handler: Handler, lookup: (h: string) => Promise<string[]> = async () => ["93.184.215.14"]) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const call = url.endsWith("/contracts/call") ? (JSON.parse(String(init?.body)) as { to: string; data: string }) : null;
    return handler(url, init, call);
  }) as typeof fetch;
  return { reg: createAgentRegistry({ mirrorUrl: MIRROR, usdcTokenId: USDC, holApi: HOL, fetchImpl, lookup }), calls };
}

describe("readEntry", () => {
  it("reads the owner, the registration URI and the agent wallet", async () => {
    const { reg } = registry((_u, _i, c) => {
      expect(c!.to).toBe(ERC8004_IDENTITY_REGISTRY);
      if (c!.data.startsWith("0x6352211e")) return json(200, { result: "0x" + addrWord(OWNER) });
      if (c!.data.startsWith("0xc87b56dd")) return json(200, { result: stringRet(URI) });
      return json(200, { result: "0x" + addrWord(WALLET) });
    });
    expect(await reg.readEntry(7)).toEqual({ owner: OWNER, registrationUri: URI, wallet: WALLET });
  });

  it("reads an unregistered ID from ownerOf's ERC721NonexistentToken revert", async () => {
    const { reg, calls } = registry(() => revert("0x7e273289" + w(7)));
    expect(await reg.readEntry(7)).toEqual({ owner: null, registrationUri: null, wallet: null });
    expect(calls).toHaveLength(1);
  });

  it("throws on any other revert or a failed mirror node, so a broken read never reads as unregistered", async () => {
    await expect(registry(() => revert("0x08c379a0")).reg.readEntry(7)).rejects.toThrow(/reverted/);
    await expect(registry(() => json(502, {})).reg.readEntry(7)).rejects.toThrow(/502/);
  });

  it("reads a tokenURI of up to 96 KB, so a large on-chain data: file is judged, not refused", async () => {
    const long = "data:application/json," + "a".repeat(20_000);
    const { reg } = registry((_u, _i, c) => {
      if (c!.data.startsWith("0x6352211e")) return json(200, { result: "0x" + addrWord(OWNER) });
      if (c!.data.startsWith("0xc87b56dd")) return json(200, { result: stringRet(long) });
      return json(200, { result: "0x" + addrWord(WALLET) });
    });
    expect((await reg.readEntry(7)).registrationUri).toBe(long);
  });

  it("reports a zero wallet and an empty URI as unset", async () => {
    const { reg } = registry((_u, _i, c) => {
      if (c!.data.startsWith("0x6352211e")) return json(200, { result: "0x" + addrWord(OWNER) });
      if (c!.data.startsWith("0xc87b56dd")) return json(200, { result: "0x" + w(0x20) + w(0) });
      return json(200, { result: "0x" + w(0) });
    });
    expect(await reg.readEntry(7)).toEqual({ owner: OWNER, registrationUri: null, wallet: null });
  });
});

describe("readRegistration", () => {
  const file = { type: "x", name: "Agent" };

  it("fetches an https file with redirects refused", async () => {
    const { reg } = registry((url, init) => {
      expect(url).toBe(URI);
      expect(init?.redirect).toBe("error");
      return json(200, file);
    });
    expect(await reg.readRegistration(URI)).toEqual({ status: "ok", file });
  });

  it("maps ipfs:// to the gateway", async () => {
    const cid = "bafkreialkdnf4k5wnpsihnhporx46uuymdysg5rt3b36g3qdgwfxj7eokm";
    const { reg, calls } = registry(() => json(200, file));
    await reg.readRegistration(`ipfs://${cid}`);
    expect(calls).toEqual([IPFS_GATEWAY + cid]);
  });

  it("decodes a data: URI without any fetch", async () => {
    const { reg, calls } = registry(() => json(500, {}));
    const b64 = "data:application/json;base64," + Buffer.from(JSON.stringify(file)).toString("base64");
    expect(await reg.readRegistration(b64)).toEqual({ status: "ok", file });
    expect(await reg.readRegistration("data:application/json," + encodeURIComponent(JSON.stringify(file)))).toEqual({ status: "ok", file });
    expect(calls).toEqual([]);
  });

  it("refuses a host that resolves to a private address, without fetching", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "::1", "fd00::1"]) {
      const { reg, calls } = registry(() => json(200, file), async () => ["93.184.215.14", ip]);
      expect(await reg.readRegistration(URI)).toMatchObject({ status: "unreadable", detail: expect.stringMatching(/private or reserved/) });
      expect(calls).toEqual([]);
    }
  });

  it("refuses http, odd ports, credentials and IP literals in private ranges", async () => {
    const { reg, calls } = registry(() => json(200, file));
    for (const uri of ["http://agent.example/card.json", "https://agent.example:8443/card.json", "https://u:p@agent.example/", "https://[::1]/card.json", "https://127.0.0.1/card.json", "file:///etc/passwd", "ipfs://../../etc"]) {
      expect((await reg.readRegistration(uri)).status).toBe("unreadable");
    }
    expect(calls).toEqual([]);
  });

  it("reports an oversize, non-JSON, non-object or failed file as unreadable", async () => {
    const big = "x".repeat(70 * 1024);
    // The streaming cap and the declared-length check each name the cap, so a parse failure cannot stand in for either.
    expect(await registry(() => new Response(big)).reg.readRegistration(URI)).toMatchObject({ status: "unreadable", detail: expect.stringMatching(/over 65536 bytes/) });
    expect(await registry(() => new Response("{}", { headers: { "content-length": String(1 << 20) } })).reg.readRegistration(URI)).toMatchObject({ status: "unreadable", detail: expect.stringMatching(/1048576 bytes, over 65536/) });
    expect((await registry(() => new Response("not json")).reg.readRegistration(URI)).status).toBe("unreadable");
    expect((await registry(() => json(200, [1])).reg.readRegistration(URI)).status).toBe("unreadable");
    expect(await registry(() => json(404, {})).reg.readRegistration(URI)).toEqual({ status: "unreadable", detail: "HTTP 404" });
    expect((await registry(() => Promise.reject(new TypeError("redirect"))).reg.readRegistration(URI)).status).toBe("unreadable");
  });
});

describe("readReputation", () => {
  const clientsRet = (n: number) => "0x" + w(0x20) + w(n) + Array.from({ length: n }, (_, i) => w(i + 1)).join("");

  it("summarises feedback across the registry's clients", async () => {
    const { reg } = registry((_u, _i, c) => {
      expect(c!.to).toBe(ERC8004_REPUTATION_REGISTRY);
      if (c!.data.startsWith("0x42dd519c")) return json(200, { result: clientsRet(2) });
      return json(200, { result: "0x" + w(3) + w(9150) + w(2) });
    });
    expect(await reg.readReputation(7)).toEqual({ clients: 2, clientsRead: 2, count: 3, value: 91.5 });
  });

  it("skips getSummary when no client left feedback", async () => {
    const { reg, calls } = registry(() => json(200, { result: clientsRet(0) }));
    expect(await reg.readReputation(7)).toEqual({ clients: 0, clientsRead: 0, count: 0, value: 0 });
    expect(calls).toHaveLength(1);
  });

  it("caps the clients it summarises over and says so", async () => {
    let asked = 0;
    const { reg } = registry((_u, _i, c) => {
      if (c!.data.startsWith("0x42dd519c")) return json(200, { result: clientsRet(MAX_SUMMARY_CLIENTS + 5) });
      asked = Number(BigInt("0x" + c!.data.slice(10 + 64 * 4, 10 + 64 * 5)));
      return json(200, { result: "0x" + w(1) + w(80) + w(0) });
    });
    expect(await reg.readReputation(7)).toMatchObject({ clients: MAX_SUMMARY_CLIENTS + 5, clientsRead: MAX_SUMMARY_CLIENTS });
    expect(asked).toBe(MAX_SUMMARY_CLIENTS);
  });
});

describe("readPayments", () => {
  const tx = (token: string, account: string, amount: number) => ({ token_transfers: [{ token_id: token, account, amount }] });

  it("counts incoming USDC transfers to the wallet's account", async () => {
    const { reg, calls } = registry((url) => {
      if (url.includes("/accounts/")) return json(200, { account: "0.0.900" });
      return json(200, {
        transactions: [tx(USDC, "0.0.900", 10_000), tx(USDC, "0.0.900", -5_000), tx("0.0.1", "0.0.900", 10), tx(USDC, "0.0.901", 1), tx(USDC, "0.0.900", 1)],
        links: { next: "/api/v1/transactions?..." },
      });
    });
    expect(await reg.readPayments(WALLET)).toEqual({ receipts: 2, transactionsRead: 5, truncated: true });
    expect(calls[1]).toBe(`${MIRROR}/api/v1/transactions?account.id=0.0.900&result=success&order=desc&limit=100`);
  });

  it("reads a wallet with no Hedera account as no payments", async () => {
    expect(await registry(() => json(404, {})).reg.readPayments(WALLET)).toEqual({ receipts: 0, transactionsRead: 0, truncated: false });
  });

  it("throws on a failed or malformed mirror answer", async () => {
    await expect(registry(() => json(500, {})).reg.readPayments(WALLET)).rejects.toThrow(/500/);
    await expect(registry((u) => (u.includes("/accounts/") ? json(200, { account: "0.0.900" }) : json(200, {}))).reg.readPayments(WALLET)).rejects.toThrow(/no transaction list/);
  });
});

describe("resolveUaid", () => {
  const UAID = "uaid:aid:4ZaiV9Me2MBhuAUuPfunREMMs1J7KwoetzmSpdCyj4zY";

  it("reads the broker's listing", async () => {
    const { reg, calls } = registry(() =>
      json(200, { agent: { uaid: UAID, registry: "agentverse", name: "Weather\u0007 Agent", metadata: { status: "active", rating: 4.5, totalInteractions: 12 } } }),
    );
    expect(await reg.resolveUaid(UAID)).toEqual({ uaid: UAID, registry: "agentverse", name: "Weather Agent", status: "active", rating: 4.5, totalInteractions: 12 });
    expect(calls[0]).toBe(`${HOL}/resolve/${encodeURIComponent(UAID)}`);
  });

  it("accepts the base UAID for a UAID with parameters", async () => {
    const { reg } = registry(() => json(200, { agent: { uaid: UAID, registry: "x" } }));
    expect(await reg.resolveUaid(UAID + ";uid=0")).toMatchObject({ uaid: UAID, registry: "x", status: null, rating: null });
  });

  it("throws on a 404 that is not the broker's own not-found answer", async () => {
    await expect(registry(() => new Response("<html>Not Found</html>", { status: 404 })).reg.resolveUaid(UAID)).rejects.toThrow(/without its not-found body/);
  });

  it("returns null on 404 and throws on a failure or an answer for another UAID", async () => {
    expect(await registry(() => json(404, { error: "UAID not found" })).reg.resolveUaid(UAID)).toBeNull();
    await expect(registry(() => json(503, {})).reg.resolveUaid(UAID)).rejects.toThrow(/503/);
    await expect(registry(() => json(200, { agent: { uaid: "uaid:aid:other" } })).reg.resolveUaid(UAID)).rejects.toThrow(/different UAID/);
  });
});

describe("address and URL guards", () => {
  it("blocks private, loopback, link-local, mapped and NAT64 addresses", () => {
    for (const a of ["127.0.0.1", "10.0.0.1", "172.31.0.1", "192.168.1.1", "100.64.0.1", "169.254.169.254", "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "0:0:0:0:0:FFFF:7f00:1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "not-an-ip"]) {
      expect(isBlockedAddress(a), a).toBe(true);
    }
    for (const a of ["93.184.215.14", "2606:2800:220:1::1"]) expect(isBlockedAddress(a), a).toBe(false);
  });

  it("shows a registration URI only when it is a short https or ipfs URI with no control or format characters", () => {
    expect(shownUri("https://agent.example/card.json")).toBe("https://agent.example/card.json");
    expect(shownUri("ipfs://bafkreialkdnf4k5wnpsihnhporx46uuymdysg5rt3b36g3qdgwfxj7eokm")).not.toBeNull();
    for (const u of ["data:application/json,{}", "https://a.example/" + "a".repeat(600), "https://a.example/\u202ex", "https://a.example/ x", null]) expect(shownUri(u)).toBeNull();
  });

  it("strips control and format characters from a display name", () => {
    expect(displayName("Good\u202e Agent\u200b\u0007")).toBe("Good Agent");
    expect(displayName("\u200b")).toBeNull();
    expect(displayName(42)).toBeNull();
  });

  it("refuses ipfs paths that are not a CID", () => {
    expect(registrationUrl("ipfs://ipfs/bafkreialkdnf4k5wnpsihnhporx46uuymdysg5rt3b36g3qdgwfxj7eokm")).toHaveProperty("url");
    expect(registrationUrl("ipfs://short")).toHaveProperty("refused");
  });
});
