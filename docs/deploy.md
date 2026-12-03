# Deploy

Preflight runs as one container on its own VPS (PAN-542), deployed with Kamal behind
Cloudflare. `config/deploy.yml` holds the shape; nothing secret is in the repo or the image.

## What the deployer's environment must hold

The secrets manager supplies these when you run Kamal (for example
`infisical run --env=prod -- kamal deploy`).

| Variable | What it is |
|---|---|
| `PREFLIGHT_VPS_HOST` | The VPS IP address or SSH host |
| `PREFLIGHT_SSH_USER` | SSH user with Docker access (default `deploy`) |
| `PREFLIGHT_SSH_PORT` | SSH port (default `22`) |
| `PREFLIGHT_HOSTNAME` | Public hostname, proxied by Cloudflare |
| `PREFLIGHT_ACCOUNT_ID` | The agent's Hedera account (PAN-543) |
| `NTFY_TOPIC` | ntfy topic for balance alerts (on public ntfy.sh the name is the secret); required, the service will not boot without it |
| `NTFY_TOKEN` | ntfy access token, if the topic needs one (may be empty) |
| `HCS_OPERATOR_KEY` | Key of `HCS_OPERATOR_ID`, which pays HCS fees; empty until the topic exists |
| `HCS_SUBMIT_KEY` | The topic's submit key, if it has one (may be empty) |
| `CLOUDFLARE_ORIGIN_CERT_PEM` | Cloudflare Origin CA certificate for the hostname, full PEM |
| `CLOUDFLARE_ORIGIN_KEY_PEM` | Its private key, full PEM |

These per-deploy values are public, and each is optional until it exists: `BUILDER_ACCOUNT_IDS`,
`ERC8004_AGENT_ID`, `HCS14_UAID`, `PREFLIGHT_SIGNING_PUBLIC_KEY`, `HOSTING_USD_PER_MONTH`,
`HOSTING_PROVIDER`, `HOSTING_INVOICE_LINE`, `HCS_TOPIC_ID` and `HCS_OPERATOR_ID` (see
`env.example`). `PUBLIC_BASE_URL` is set
from `PREFLIGHT_HOSTNAME`.

Set the Cloudflare zone's SSL mode to **Full (strict)**, so Cloudflare checks the origin
certificate.

The host firewall must accept ports 80 and 443 from Cloudflare's IP ranges only (PAN-542).
The per-IP rate limit reads the client IP from `X-Forwarded-For` two hops back, and a
request that reaches the box directly could forge it.

## First deploy

```sh
kamal setup      # boots kamal-proxy and the app on a fresh box
```

After that, every release is `kamal deploy`. Kamal waits for `GET /health` to answer 200
before it switches traffic.

## Check the live box

Run one paid testnet call against the public hostname and open the HashScan link it prints:

```sh
SMOKE_BASE_URL=https://$PREFLIGHT_HOSTNAME pnpm smoke
```

## Balance alert

Every 15 minutes (`BALANCE_CHECK_INTERVAL_MIN`) the service reads the agent account's USDC and
HBAR from the mirror node and logs a `balance_checked` line with both. The two are checked
apart, so plenty of one never hides a shortage of the other:

- **USDC** is low below one day of costs: the larger of `DAILY_FIXED_COST_USD` and the
  ledger's costs over the last 24 hours.
- **HBAR** is low below `MIN_HBAR`, the floor for network fees.

On a drop it posts "Preflight balance low" to `NTFY_TOPIC`, and again every 6 hours while the
balance stays low. It posts "recovered" once both are back above twice their low lines, so a
balance sitting at the line does not flap. Three failed checks in a row post "check failing",
and the next good check posts "check recovered". An alert whose send fails is sent again on
the next check. Each alert sent logs an `alert_sent` line (`kamal app logs`).

## Data and backups

The SQLite database sits in the `preflight_data` Docker volume, which lives under
`/var/lib/docker/volumes/preflight_data/_data` on the host. The daily off-box backup
(PAN-542) copies that directory. The database runs in WAL mode, so take the copy with
SQLite's online backup (`sqlite3 preflight.sqlite ".backup /path/to/copy.sqlite"`), not a
raw file copy.
