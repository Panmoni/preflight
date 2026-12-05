// The public books dashboard (R15), served at GET /books.
//
// One static page with no build step. It reads this instance's GET /v1/books, then each
// peer instance's (BOOKS_PEER_URLS), and shows one column per network. Above the books, the
// Try a check form (PAN-588) runs a paid check that the demo buyer pays for, so a visitor needs
// no wallet; it shows the verdict, the evidence, the payment and the HCS receipt once batched. Every value is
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
#try { border: 1px solid var(--line); border-radius: 8px; padding: 12px 16px; margin-top: 16px; }
#try form { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0; }
#try input { min-width: 200px; flex: 1; }
#try input, #try select, #try button { font: inherit; padding: 4px 8px; }
#try ul { margin: 4px 0; padding-left: 20px; overflow-wrap: anywhere; }
.verdict { font-size: 18px; font-weight: 600; }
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

const TRY_SCRIPT = `
"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined && text !== null) e.textContent = String(text); if (cls) e.className = cls; return e; };
  // Only https links are made clickable; anything else is shown as text.
  const link = (url, text) => { if (typeof url !== "string" || !url.startsWith("https://")) return el("span", text); const a = el("a", text); a.href = url; a.rel = "noopener noreferrer"; a.target = "_blank"; return a; };
  const sec = $("try"), form = $("try-form"), kind = $("try-kind"), subject = $("try-subject"), tier = $("try-tier"), go = $("try-go"), note = $("try-note"), out = $("try-out");
  if (!sec) return;
  // Each submit bumps this, so a receipt poll for an earlier check stops.
  let gen = 0;

  function showState(s) {
    sec.hidden = false;
    if (!s.enabled) { form.hidden = true; note.textContent = "Try a check is not set up on this instance."; return; }
    if (s.capReached) {
      go.disabled = true; go.textContent = "Today's free checks are used up";
      note.textContent = "The demo budget resets at 00:00 UTC. Any agent can still pay for its own checks over x402.";
      return;
    }
    go.disabled = false; go.textContent = "Try a check";
    note.textContent = "Quick " + s.prices.quick + ", Standard " + s.prices.standard + ", paid by the demo agent. " +
      "$" + s.remainingTodayUsd + " left in today's demo budget; " + s.perIpPerHour + " checks an hour per visitor.";
  }

  async function refresh() {
    try { const r = await fetch("/v1/try", { headers: { accept: "application/json" } }); if (r.ok) showState(await r.json()); } catch (err) { /* the books still load */ }
  }

  function pollReceipt(url, node, tries, mine) {
    if (mine !== gen) return;
    if (!/^\\/v1\\/receipts\\/[A-Za-z0-9-]{1,64}$/.test(url || "")) { node.textContent = "No receipt for this check."; return; }
    fetch(url, { headers: { accept: "application/json" } }).then((r) => r.ok ? r.json() : null).then((rc) => {
      const b = rc && rc.batch;
      if (rc && rc.status === "posted" && b) {
        node.replaceChildren(el("span", "HCS receipt: batch root posted to topic " + b.topicId + " as message #" + b.sequenceNumber + " (leaf " + (b.leafIndex + 1) + " of " + b.leafCount + "). "),
          link(rc.hcsHashscanUrl, "HCS message on HashScan"));
        const proof = el("a", " · Merkle proof"); proof.href = url; proof.target = "_blank"; node.append(proof);
        return;
      }
      node.textContent = rc && rc.status === "sealed" ? "HCS receipt: sealed into a batch, waiting to post…" : "HCS receipt: waiting for the next batch (posted within about 10 minutes)…";
      if (tries > 0) setTimeout(() => pollReceipt(url, node, tries - 1, mine), 20000);
      else node.textContent += " Still waiting; check " + url + " later.";
    }).catch(() => {
      if (tries > 0) setTimeout(() => pollReceipt(url, node, tries - 1, mine), 20000);
      else node.textContent = "HCS receipt: could not be read; check " + url + " later.";
    });
  }

  function showResult(b, mine) {
    if (!b || !b.result || !b.payment) { out.replaceChildren(el("p", "Preflight's answer could not be read.", "neg")); return; }
    const r = b.result;
    const subj = r.token ? [r.token.symbol, r.token.name, r.token.id].filter(Boolean).join(" · ") : r.account ? (r.account.id || r.account.evmAddress) : "";
    const v = el("p", null);
    v.append(el("span", String(r.verdict).toUpperCase(), "verdict " + (r.verdict === "allow" ? "pos" : r.verdict === "block" ? "neg" : "")),
      el("span", "  score " + r.score + " of 100 · confidence " + r.confidence + " · " + [r.check, r.tier].join(" · ") + (subj ? " · " + subj : ""), "muted"));
    const reasons = el("ul"); (r.reasons || []).forEach((x) => reasons.append(el("li", x)));
    const evidence = el("ul"); (r.evidence || []).forEach((x) => { const li = el("li"); li.append(link(x, x)); evidence.append(li); });
    const pay = el("p", "Paid $" + b.payment.priceUsd + " USDC over x402 by the demo agent: ");
    pay.append(link(b.payment.hashscanUrl, "payment on HashScan"));
    const receipt = el("p", "HCS receipt: waiting for the next batch…", "muted");
    out.replaceChildren(v, el("h3", "Reasons"), reasons, el("h3", "Evidence"), evidence.children.length ? evidence : el("p", "None listed.", "muted"), pay, receipt,
      el("p", "Check " + r.checkId + ", signed by Preflight's key " + (r.signature ? r.signature.publicKey : "—") + ".", "muted"));
    pollReceipt(b.receiptUrl, receipt, 45, mine);
  }

  kind.addEventListener("change", () => { subject.placeholder = kind.value === "token" ? "token ID, like 0.0.429274" : "account ID like 0.0.1234, or a 0x address"; });

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const mine = ++gen;
    go.disabled = true; go.textContent = "Paying and checking…";
    out.replaceChildren(el("p", "The demo agent is paying Preflight over x402 on testnet. This takes a few seconds.", "muted"));
    try {
      const res = await fetch("/v1/try", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ kind: kind.value, subject: subject.value.trim(), tier: tier.value }) });
      const body = await res.json().catch(() => ({}));
      if (res.ok) { showResult(body, mine); }
      else {
        // A 5xx with no JSON is a proxy that gave up waiting: the check may still have run and been paid.
        const lost = !body.error && res.status >= 500;
        const p = el("p", body.message || (lost ? "The answer was lost on the way back (HTTP " + res.status + "). The check may still have run and been paid; today's budget below shows it." : "The check failed (HTTP " + res.status + ")."), "neg");
        if (body.payment && body.payment.settled === false) p.append(el("span", " Nothing was charged: Preflight cancelled the signed payment."));
        else if (body.payment) { p.append(el("span", " The payment was signed and may still settle: ")); p.append(link(body.payment.hashscanUrl, "look it up on HashScan")); }
        out.replaceChildren(p);
      }
    } catch (err) {
      out.replaceChildren(el("p", "Could not reach Preflight: " + err.message, "neg"));
    }
    // Re-enabled here, so a failed refresh never leaves it stuck; refresh disables it again at the cap.
    go.disabled = false; go.textContent = "Try a check";
    await refresh();
  });

  refresh();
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
<section id="try" hidden>
<h2>Try a check</h2>
<p class="muted">No wallet needed. Preflight's demo customer agent pays for your check over x402 in USDC on Hedera testnet, from a builder account whose payments the books show and never count.</p>
<form id="try-form">
<label>Check <select id="try-kind"><option value="token">a token</option><option value="address">an account</option></select></label>
<input id="try-subject" aria-label="Token or account ID" placeholder="token ID, like 0.0.429274" maxlength="80" autocomplete="off" required>
<label>Tier <select id="try-tier"><option value="quick">Quick</option><option value="standard">Standard</option></select></label>
<button id="try-go" type="submit">Try a check</button>
</form>
<p id="try-note" class="muted"></p>
<div id="try-out"></div>
</section>
<div id="cols"><p class="muted">Loading…</p></div>
<script data-cfasync="false">${SCRIPT}</script>
<script data-cfasync="false">${TRY_SCRIPT}</script>
</body>
</html>
`;

/** The page's CSP: only its own inline script and style run, and it fetches only this origin and the peers. */
export function booksPageCsp(peerUrls: readonly string[]): string {
  return [
    "default-src 'none'",
    `script-src ${sha256(SCRIPT)} ${sha256(TRY_SCRIPT)}`,
    `style-src ${sha256(STYLE)}`,
    `connect-src 'self'${peerUrls.map((u) => ` ${u}`).join("")}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}
