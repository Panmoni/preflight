"""Write the local pages the shot lists show: the newest ledger rows, the agent card and the snippet.

usage: python3 pages.py <out-dir>   (fetches the live ledger and agent card at run time)
"""
import html, json, pathlib, re, sys, urllib.request

out = pathlib.Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
base = "https://preflight.panmoni.com"
repo = pathlib.Path(__file__).resolve().parents[2]
css = """body{margin:0;background:#fafafa;font:26px/1.45 ui-monospace,'DejaVu Sans Mono',monospace;color:#111}
header{background:#202124;color:#e8eaed;padding:18px 40px;font:22px system-ui,sans-serif}
pre{margin:0;padding:36px 48px;white-space:pre-wrap}.k{color:#881391}.s{color:#1a1aa6}.hl{background:#fff3b0}"""

def get(path):
    req = urllib.request.Request(base + path, headers={"User-Agent": "Mozilla/5.0 (preflight video build)"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)

def colour(text):
    text = html.escape(text)
    text = re.sub(r'(&quot;[^&]*?&quot;)(: )', r'<span class="k">\1</span>\2', text)
    return re.sub(r'(: )(&quot;.*?&quot;)', r'\1<span class="s">\2</span>', text)

def page(name, title, body):
    (out / name).write_text(f"<!doctype html><meta charset=utf-8><style>{css}</style><header>{html.escape(title)}</header>{body}")

keep = ["timestamp", "kind", "direction", "counterparty", "usdValue", "purpose"]
rows = [{k: r[k] for k in keep} for r in get("/v1/ledger")["rows"][:3]]
page("ledger.html", f"{base}/v1/ledger  ·  newest three rows, selected fields", f"<pre>{colour(json.dumps(rows, indent=2))}</pre>")

card = json.dumps(get("/.well-known/agent-card.json"), indent=2)
lines = [f'<span id="registrations" class="hl">{colour(l)}</span>' if l.startswith('  "registrations"')
         else f'<span class="hl">{colour(l)}</span>' if l.startswith('  "signingKey"') else colour(l) for l in card.split("\n")]
page("agent-card.html", f"{base}/.well-known/agent-card.json", "<pre>" + "\n".join(lines) + "</pre>")

script = (repo / "docs/video-script.md").read_text()
snippet = script.split("## The snippet for tab 8", 1)[1].split("```ts\n", 1)[1].split("```", 1)[0]
page("snippet.html", "agent.ts", f'<pre style="font-size:34px;padding:70px 90px">{html.escape(snippet)}</pre>')
print("pages written to", out)

# npmjs.com puts headless browsers behind a bot check, so show the package from the public registry.
req = urllib.request.Request("https://registry.npmjs.org/preflight-agent", headers={"User-Agent": "Mozilla/5.0 (preflight video build)"})
with urllib.request.urlopen(req, timeout=30) as r:
    pkg = json.load(r)
latest = pkg["dist-tags"]["latest"]; v = pkg["versions"][latest]
info = {"name": pkg["name"], "version": latest, "description": v.get("description"), "license": v.get("license"),
        "exports": sorted(v.get("exports", {}).keys()) if isinstance(v.get("exports"), dict) else v.get("exports"),
        "published": pkg["time"].get(latest)}
body = (f'<pre style="font-size:34px;padding:60px 80px 10px"><b>npm install preflight-agent</b></pre>'
        f'<pre style="padding:10px 80px">{colour(json.dumps(info, indent=2))}</pre>')
page("npm.html", "https://www.npmjs.com/package/preflight-agent  ·  from registry.npmjs.org", body)
print("npm page:", pkg["name"], latest)
