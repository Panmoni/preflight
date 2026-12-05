// Runs the dashboard's inline script against stubbed /v1/books responses in a minimal DOM:
// only the calls the script makes (createElement, createTextNode, append, textContent).
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { BOOKS_PAGE_HTML, booksPageCsp } from "../src/booksPage.js";

class FakeNode {}
class FakeText extends FakeNode {
  constructor(public textContent: string) {
    super();
  }
}
class FakeEl extends FakeNode {
  children: FakeNode[] = [];
  className = "";
  href = "";
  rel = "";
  target = "";
  private text = "";
  set textContent(v: string) {
    this.text = v;
    this.children = [];
  }
  get textContent(): string {
    return this.text + this.children.map((c) => (c as FakeEl | FakeText).textContent).join("");
  }
  append(...n: FakeNode[]) {
    this.children.push(...n);
  }
  replaceChildren(...n: FakeNode[]) {
    this.text = "";
    this.children = n;
  }
  /** Every element under this one, depth first. */
  all(): FakeEl[] {
    return this.children.flatMap((c) => (c instanceof FakeEl ? [c, ...c.all()] : []));
  }
}

const books = (network: string, peers: string[] = []) => ({
  instance: "main",
  network,
  period: { from: "2026-12-03T10:00:00.000Z", to: "2026-12-04T10:00:00.000Z" },
  totals: { outsideRevenueUsd: "0.010000", builderRevenueUsd: "0.005000", costUsd: "0.020000", netUsd: "-0.010000" },
  rowCount: 3,
  daily: [{ day: "2026-12-03", outsideRevenueUsd: "0.010000", builderRevenueUsd: "0.005000", costUsd: "0.020000", netUsd: "-0.010000" }],
  payers: {
    outsideCount: 2,
    named: [{ name: "Team <b>Alpha</b>", accountId: "0.0.8001", checks: 1, revenueUsd: "0.005000" }],
    unnamed: { count: 1, checks: 1, revenueUsd: "0.005000" },
  },
  recentChecks: [
    {
      at: "2026-12-03T10:00:00.000Z",
      check: "token",
      tier: "quick",
      subject: "0.0.456858",
      verdict: "allow",
      score: 3,
      priceUsd: "0.005000",
      payer: "Team Alpha",
      hashscanUrl: "https://hashscan.io/testnet/transaction/0.0.7002-1796292000-000000005",
    },
    { at: "2026-12-03T09:00:00.000Z", check: "address", tier: "quick", subject: null, verdict: null, score: null, priceUsd: null, payer: "outside agent", hashscanUrl: "javascript:alert(1)" },
  ],
  policyHistory: [{ at: "2026-12-03T10:00:00.000Z", mode: "healthy", reason: "first reading", balanceUsd: "5.000000", runwayDays: "unlimited" }],
  policy: { mode: "lean", runwayDays: 12.5, balanceUsd: "5.000000", netBurn24hUsd: "0.400000" },
  unbookedPayments: 1,
  unsurePayments: 2,
  hcs: { topicId: "0.0.5001", unposted: 2, oldestUnpostedAt: "2026-12-03T10:00:00.000Z", headAttempts: 3, pendingReceipts: 4 },
  peers,
});

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of ["document", "location", "fetch", "Node"]) delete g[k];
});

/** Runs the page script; resolves with the rendered columns once the fetches settle. */
async function renderPage(fetchBooks: (url: string) => Promise<unknown>): Promise<FakeEl[]> {
  const script = /<script data-cfasync="false">([\s\S]*?)<\/script>/.exec(BOOKS_PAGE_HTML)![1]!;
  const cols = new FakeEl();
  g.Node = FakeNode;
  g.document = { createElement: () => new FakeEl(), createTextNode: (t: string) => new FakeText(t), getElementById: () => cols };
  g.location = { origin: "https://testnet.example" };
  g.fetch = async (url: string) => ({ ok: true, json: () => fetchBooks(url) });
  new Function(script)();
  await new Promise((r) => setTimeout(r, 10));
  return cols.children as FakeEl[];
}

describe("books page script", () => {
  it("shows each network's books, mainnet first, and reports a peer it cannot reach", async () => {
    const cols = await renderPage(async (url) => {
      if (url === "/v1/books") return books("hedera:testnet", ["https://mainnet.example", "https://down.example"]);
      if (url.startsWith("https://down.example")) throw new Error("network down");
      return books("hedera:mainnet");
    });
    const text = cols.map((c) => c.textContent);
    expect(text).toHaveLength(3);
    expect(text[0]).toMatch(/^Mainnethttps:\/\/mainnet\.example/);
    expect(text[1]).toMatch(/^Testnethttps:\/\/testnet\.example/);
    expect(text[2]).toBe("https://down.exampleCould not load these books: network down");
  });

  it("shows a peer whose data it cannot read as failed, and still shows its own books", async () => {
    const cols = await renderPage(async (url) => (url === "/v1/books" ? books("hedera:testnet", ["https://old.example"]) : { network: "hedera:mainnet" }));
    expect(cols).toHaveLength(2);
    expect(cols[0]!.textContent).toMatch(/^https:\/\/old\.exampleCould not load these books: unexpected data/);
    expect(cols[1]!.textContent).toMatch(/^Testnet/);
  });

  it("does not call queued HCS messages failed", async () => {
    const [col] = await renderPage(async () => ({ ...books("hedera:testnet"), hcs: { topicId: null, unposted: 12, oldestUnpostedAt: "2026-12-03T10:00:00.000Z", headAttempts: 0, pendingReceipts: 0 } }));
    expect(col!.textContent).toContain("12 message(s) waiting since 2026-12-03 10:00 UTC. No HCS topic is set yet");
    expect(col!.textContent).not.toContain("failed");
  });

  it("renders totals, runway, payers, checks, history and pending HCS posts as text", async () => {
    const [col] = await renderPage(async () => books("hedera:testnet"));
    const text = col!.textContent;
    expect(text).toContain("$0.010000outside revenue");
    expect(text).toContain("−$0.010000net (outside revenue − cost)");
    expect(text).toContain("12.5 daysrunway · mode lean");
    expect(text).toContain("Builder-controlled revenue, shown and never counted: $0.005000.");
    expect(text).toContain("1 settled payment(s) not yet booked");
    expect(text).toContain("2 payment(s) waiting on an on-chain check: any that landed are missing from revenue.");
    // A name is shown as given, never parsed as markup.
    expect(text).toContain("Team <b>Alpha</b>0.0.80011$0.005000");
    expect(text).toContain("1 not named (no permission given)");
    expect(text).toContain("token · quick0.0.456858allow (3)$0.005000Team Alpha");
    expect(text).toContain("address · quickprivate——outside agent");
    expect(text).toContain("unlimited (earning more than it spends)");
    expect(text).toContain("2 message(s) waiting since 2026-12-03 10:00 UTC; the oldest has failed 3 time(s).");
    expect(text).toContain("4 check receipt(s) waiting for the next batch.");
    const links = col!.all().filter((e) => e.href !== "");
    expect(links.map((a) => a.href)).toEqual([
      "https://hashscan.io/testnet/transaction/0.0.7002-1796292000-000000005",
      "https://hashscan.io/testnet/topic/0.0.5001",
    ]);
  });
});

describe("Try a check on the books page (PAN-588)", () => {
  const scripts = [...BOOKS_PAGE_HTML.matchAll(/<script data-cfasync="false">([\s\S]*?)<\/script>/g)].map((m) => m[1]!);

  it("has the form: token or account, Quick or Standard", () => {
    expect(BOOKS_PAGE_HTML).toContain('<form id="try-form">');
    expect(BOOKS_PAGE_HTML).toMatch(/<option value="token">[\s\S]*<option value="address">/);
    expect(BOOKS_PAGE_HTML).toMatch(/<option value="quick">Quick<\/option><option value="standard">Standard<\/option>/);
  });

  it("pins every inline script by hash, and each one parses", () => {
    expect(scripts).toHaveLength(2);
    const csp = booksPageCsp([]);
    for (const s of scripts) {
      expect(csp).toContain(`'sha256-${createHash("sha256").update(s).digest("base64")}'`);
      expect(() => new Function(s)).not.toThrow();
    }
  });
});
