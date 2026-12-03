// The public books dashboard (R15), served at GET /books.
//
// One static page with no build step. It reads this instance's GET /v1/books, then each
// peer instance's (BOOKS_PEER_URLS), and shows one column per network. Every value is
// written with textContent, never as HTML, and the inline script and style are pinned by
// hash in the page's Content-Security-Policy.

import { createHash } from "node:crypto";

const STYLE = `
:root { color-scheme: light dark; --muted: #6b7280; --line: #d1d5db; --good: #15803d; --bad: #b91c1c; }
@media (prefers-color-scheme: dark) { :root { --muted: #9ca3af; --line: #374151; --good: #4ade80; --bad: #f87171; } }
body { font: 14px/1.45 system-ui, sans-serif; margin: 0 auto; max-width: 1200px; padding: 24px; }
h1 { margin: 0 0 4px; font-size: 22px; }
h2 { margin: 0 0 4px; font-size: 18px; }
h3 { margin: 20px 0 6px; font-size: 14px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
p.lede, .muted { color: var(--muted); }
#cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 32px; margin-top: 20px; }
section { min-width: 0; }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 3px 8px 3px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-weight: 600; }
td.num, th.num { text-align: right; }
.wrap { overflow-x: auto; }
.pos { color: var(--good); } .neg { color: var(--bad); }
.kpis { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px 16px; margin-top: 8px; }
.kpi b { display: block; font-size: 20px; font-variant-numeric: tabular-nums; }
.kpi span { color: var(--muted); font-size: 12px; }
a { color: inherit; }
`;

const SCRIPT = `
"use strict";
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined && text !== null) e.textContent = String(text); if (cls) e.className = cls; return e; };
// Amounts arrive as exact six-decimal strings and are shown as they are.
const usd = (s) => s === null || s === undefined ? "—" : String(s).startsWith("-") ? "−$" + String(s).slice(1) : "$" + s;
const signed = (s) => { const e = el("b", usd(s)); e.className = Number(s) < 0 ? "neg" : Number(s) > 0 ? "pos" : ""; return e; };
const when = (iso) => iso ? iso.replace("T", " ").slice(0, 16) + " UTC" : "—";
const runway = (d) => d === null || d === undefined ? "—" : d === "unlimited" ? "unlimited (earning more than it spends)" : d + " days";
const netName = (n) => n === "hedera:mainnet" ? "Mainnet" : n === "hedera:testnet" ? "Testnet" : String(n);

function table(head, rows, numeric) {
  const wrap = el("div", null, "wrap"), t = el("table"), tr = el("tr");
  head.forEach((h, i) => tr.append(el("th", h, numeric.includes(i) ? "num" : "")));
  t.append(tr);
  for (const r of rows) {
    const row = el("tr");
    r.forEach((c, i) => { const td = el("td", null, numeric.includes(i) ? "num" : ""); td.append(c instanceof Node ? c : document.createTextNode(c === null || c === undefined ? "—" : String(c))); row.append(td); });
    t.append(row);
  }
  wrap.append(t);
  return wrap;
}

function txLink(c) {
  if (typeof c.hashscanUrl !== "string" || !c.hashscanUrl.startsWith("https://hashscan.io/")) return "—";
  const a = el("a", "tx"); a.href = c.hashscanUrl; a.rel = "noopener noreferrer"; a.target = "_blank"; return a;
}

function kpi(label, value) { const d = el("div", null, "kpi"); d.append(value instanceof Node ? value : el("b", value), el("span", label)); return d; }

function render(b, origin) {
  const s = el("section");
  s.append(el("h2", netName(b.network) + (b.instance === "demo" ? " (demo instance)" : "")));
  s.append(el("div", origin + " · books from " + when(b.period.from) + " to " + when(b.period.to), "muted"));

  const k = el("div", null, "kpis");
  k.append(
    kpi("outside revenue", usd(b.totals.outsideRevenueUsd)),
    kpi("cost", usd(b.totals.costUsd)),
    kpi("net (outside revenue − cost)", signed(b.totals.netUsd)),
    kpi("runway · mode " + (b.policy ? b.policy.mode : "—"), runway(b.policy ? b.policy.runwayDays : null)),
  );
  s.append(k);
  const notes = [];
  notes.push("Builder-controlled revenue, shown and never counted: " + usd(b.totals.builderRevenueUsd) + ".");
  if (b.policy && b.policy.balanceUsd !== null) notes.push("Balance " + usd(b.policy.balanceUsd) + ", 24h net burn " + usd(b.policy.netBurn24hUsd) + ".");
  if (b.unbookedPayments > 0) notes.push(b.unbookedPayments + " settled payment(s) not yet booked: revenue is understated by these.");
  if (b.unsurePayments > 0) notes.push(b.unsurePayments + " payment(s) waiting on an on-chain check: any that landed are missing from revenue.");
  s.append(el("p", notes.join(" "), "muted"));

  s.append(el("h3", "By day"));
  s.append(b.daily.length === 0 ? el("p", "No rows yet.", "muted") : table(
    ["Day (UTC)", "Outside", "Cost", "Net", "Builder"],
    b.daily.slice().reverse().map((d) => [d.day, usd(d.outsideRevenueUsd), usd(d.costUsd), signed(d.netUsd), usd(d.builderRevenueUsd)]),
    [1, 2, 3, 4],
  ));

  s.append(el("h3", "Paying agents"));
  const p = b.payers;
  if (p.named.length > 0) s.append(table(["Agent", "Account", "Checks", "Paid"], p.named.map((n) => [n.name, n.accountId, n.checks, usd(n.revenueUsd)]), [2, 3]));
  s.append(el("p", p.outsideCount === 0 ? "No outside payers yet." :
    p.outsideCount + " outside payer(s)" + (p.unnamed.count > 0 ? "; " + p.unnamed.count + " not named (no permission given), " + p.unnamed.checks + " checks, " + usd(p.unnamed.revenueUsd) + "." : "."), "muted"));

  s.append(el("h3", "Recent checks"));
  s.append(b.recentChecks.length === 0 ? el("p", "No paid checks yet.", "muted") : table(
    ["When", "Check", "Subject", "Verdict", "Paid", "By", ""],
    b.recentChecks.map((c) => [when(c.at), [c.check, c.tier].filter(Boolean).join(" · ") || null, c.subject === null ? "private" : c.subject, c.verdict === null ? null : c.verdict + (c.score === null ? "" : " (" + c.score + ")"), usd(c.priceUsd), c.payer, txLink(c)]),
    [4],
  ));

  s.append(el("h3", "Runway over time"));
  s.append(b.policyHistory.length === 0 ? el("p", "No mode changes yet.", "muted") : table(
    ["When", "Mode", "Runway", "Balance", "Why"],
    b.policyHistory.map((e) => [when(e.at), e.mode, runway(e.runwayDays), usd(e.balanceUsd), e.reason]),
    [3],
  ));

  s.append(el("h3", "HCS posts pending"));
  const h = b.hcs || {};
  const hcsNotes = [h.unposted === 0 ? "None: every message has gone out." :
    h.unposted + " message(s) waiting since " + when(h.oldestUnpostedAt) + (h.headAttempts > 0 ? "; the oldest has failed " + h.headAttempts + " time(s)." : ".")];
  if (h.pendingReceipts > 0) hcsNotes.push(h.pendingReceipts + " check receipt(s) waiting for the next batch.");
  if (!h.topicId) hcsNotes.push("No HCS topic is set yet, so messages queue until one is.");
  s.append(el("p", hcsNotes.join(" "), h.unposted === 0 ? "muted" : ""));
  if (typeof h.topicId === "string" && /^0\\.0\\.\\d+$/.test(h.topicId)) { const a = el("a", "HCS topic " + h.topicId); a.href = "https://hashscan.io/" + (b.network === "hedera:mainnet" ? "mainnet" : "testnet") + "/topic/" + h.topicId; a.rel = "noopener noreferrer"; a.target = "_blank"; s.append(a); }
  return s;
}

function failed(origin, err) {
  const s = el("section");
  s.append(el("h2", origin), el("p", "Could not load these books: " + err, "muted"));
  return s;
}

async function load(origin) {
  const res = await fetch(origin + "/v1/books", { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
}

(async () => {
  const cols = document.getElementById("cols");
  let own;
  try { own = await load(""); } catch (err) { cols.replaceChildren(failed(location.origin, err.message)); return; }
  const peers = await Promise.all((own.peers || []).map((o) => load(o).then((b) => [o, b], (err) => [o, null, err.message])));
  const rank = (x) => (x[1] && x[1].network === "hedera:mainnet" ? 0 : 1);
  const all = [[location.origin, own], ...peers].sort((a, b) => rank(a) - rank(b));
  // One column's bad data never hides the others.
  const column = ([o, b, e]) => { if (!b) return failed(o, e); try { return render(b, o); } catch (err) { return failed(o, "unexpected data (" + err.message + ")"); } };
  cols.replaceChildren(...all.map(column));
})();
`;

const sha256 = (s: string) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;

export const BOOKS_PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Preflight — public books</title>
<style>${STYLE}</style>
</head>
<body>
<h1>Preflight — public books</h1>
<p class="lede">What Preflight earned and spent, live from its ledger. Net counts outside payers only. Every paid check links to its settlement on HashScan, and the full ledger is at <a href="/v1/ledger">/v1/ledger</a>.</p>
<div id="cols"><p class="muted">Loading…</p></div>
<script>${SCRIPT}</script>
</body>
</html>
`;

/** The page's CSP: only its own inline script and style run, and it fetches only this origin and the peers. */
export function booksPageCsp(peerUrls: readonly string[]): string {
  return [
    "default-src 'none'",
    `script-src ${sha256(SCRIPT)}`,
    `style-src ${sha256(STYLE)}`,
    `connect-src 'self'${peerUrls.map((u) => ` ${u}`).join("")}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}
