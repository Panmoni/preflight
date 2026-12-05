# Deploy

Preflight runs as two containers on tucker, a Panmoni server it shares with other sites,
deployed with Kamal behind Cloudflare: the testnet service (`config/deploy.yml`) and the mainnet service
(`config/deploy.mainnet.yml`, see [Mainnet](#mainnet)). Nothing secret is in the repo or the
image.

## What the deployer's environment must hold

They live in `~/.config/preflight/testnet.env` (mode 600, never committed; `scripts/go-live.sh init`
creates it), and `scripts/go-live.sh` loads it before it runs Kamal, treating a blank value as
unset so each default in `config/deploy.yml` applies. Deploy with `scripts/go-live.sh --apply
deploy`, not a bare `kamal deploy` after sourcing the file: plain sourcing exports the blanks,
and `ENV.fetch` keeps a blank instead of its default.

| Variable | What it is |
|---|---|
| `PREFLIGHT_VPS_HOST`, `PREFLIGHT_SSH_USER`, `PREFLIGHT_SSH_PORT` | tucker's SSH address, user (in the `docker` group, with passwordless sudo) and port; `scripts/go-live.sh` fills unset ones from the `tucker` host alias |
| `PREFLIGHT_HOSTNAME` | Public hostname, proxied by Cloudflare (`scripts/go-live.sh` default: `preflight.panmoni.com`) |
| `PREFLIGHT_ACCOUNT_ID` | The agent's Hedera account (PAN-543) |
| `NTFY_TOPIC` | ntfy topic for balance alerts (on public ntfy.sh the name is the secret); required, the service will not boot without it |
| `NTFY_TOKEN` | ntfy access token, if the topic needs one (may be empty) |
| `HCS_OPERATOR_KEY` | Key of `HCS_OPERATOR_ID`, which pays HCS fees; empty until the topic exists. Never the signing key: the service refuses to boot if it or `HCS_SUBMIT_KEY` is |
| `HCS_SUBMIT_KEY` | The topic's submit key, if it has one (may be empty) |
| `PREFLIGHT_PRIVATE_KEY` | Key of the testnet `PREFLIGHT_ACCOUNT_ID`. Standard token checks buy their holder data over x402 with it (R4, PAN-592); empty turns buying off. Mainnet keeps it empty (`.kamal/secrets.mainnet`) |
| `DEMO_PRIVATE_KEY` | Key of the demo buyer that pays for Try a check (PAN-588), testnet only; empty keeps the form off |
| `CLOUDFLARE_ORIGIN_CERT_PEM` | Cloudflare Origin CA certificate for both hostnames, full PEM. Host nginx serves it; go-live step 9 installs it, and Kamal never reads it |
| `CLOUDFLARE_ORIGIN_KEY_PEM` | Its private key, full PEM |

These per-deploy values are public, and each is optional until it exists: `BUILDER_ACCOUNT_IDS`,
`ERC8004_AGENT_ID`, `HCS14_UAID`, `PREFLIGHT_SIGNING_PUBLIC_KEY`, `HCS_TOPIC_ID`,
`HCS_OPERATOR_ID`, `ENS_NAME`, `ENS_NETWORK`, `GUARD_CHAIN_ID`, `GUARD_ACCOUNT_ADDRESS`,
`GUARD_CONTRACT_ADDRESS`, `BOOKS_PUBLIC_PAYERS` and `BOOKS_PEER_URLS` (see `env.example`).
`ENS_RPC_URL` and `GUARD_RPC_URL` go as secrets, since a hosted RPC URL carries a key.
`BOOKS_PEER_URLS` defaults to both hostnames once `PREFLIGHT_MAINNET_HOSTNAME` is set; each
instance drops its own origin. `PUBLIC_BASE_URL` is set from `PREFLIGHT_HOSTNAME`.

`HOSTING_USD_PER_MONTH`, `HOSTING_PROVIDER` and `HOSTING_INVOICE_LINE` default to $5 a month,
Preflight's share of tucker, which is already paid for. Set all three to book another figure.

Try a check (PAN-588) also reads `DEMO_ACCOUNT_ID`, `TRY_DAILY_CAP_USD` and
`TRY_PER_IP_PER_HOUR`, all public. It turns on when `DEMO_ACCOUNT_ID` and `DEMO_PRIVATE_KEY`
are both set; set both or neither. `DEMO_ACCOUNT_ID` must be in `BUILDER_ACCOUNT_IDS`, and
the demo buyer may not reuse this instance's account or its paying, HCS or signing key; the
service refuses to boot otherwise. Make `DEMO_PRIVATE_KEY` a fresh key used nowhere else, on
any network: Hedera keys work on mainnet too, and nothing here compares it with the mainnet
keys. `TRY_DAILY_CAP_USD` (default 1) and `TRY_PER_IP_PER_HOUR` (default 10) are optional.
The day's cap is fixed at its first check, so a new `TRY_DAILY_CAP_USD` applies from the
next 00:00 UTC; to stop spending at once, empty both `DEMO_*` values and redeploy. The
facilitator pays the network fees, so the demo account needs only testnet USDC; keep at
least a day's budget in it. After a deploy, `GET /v1/try` reports `"enabled": true`. The
mainnet service never carries a demo buyer: `config/deploy.mainnet.yml` and
`.kamal/secrets.mainnet` pin both values empty.

## Host: tucker

tucker's own nginx (a podman container on host networking) owns ports 80 and 443 for every
site on the box, so kamal-proxy publishes on `127.0.0.1:8480` only (`kamal proxy boot_config
set --publish-host-ip 127.0.0.1 --http-port 8480 --https-port 8443`, go-live step 10). The
apps publish no ports at all. `deploy/nginx/preflight.conf` serves both hostnames with the
Cloudflare Origin CA certificate and proxies to kamal-proxy, which routes by `Host`. Go-live
step 9 installs it into the conf.d directory the nginx container mounts, runs `nginx -t` and
reloads only when that passes.

Set the Cloudflare zone's SSL mode to **Full (strict)**, so Cloudflare checks the origin
certificate.

The per-IP rate limit reads the client IP two hops back (`TRUST_PROXY_HOPS=2`: nginx, then
kamal-proxy). nginx takes it from `CF-Connecting-IP` only on connections from Cloudflare's
ranges, and replaces `X-Forwarded-For` with it, so a forged header never reaches the service,
even on a request that bypasses Cloudflare.

## First deploy

```sh
kamal proxy boot_config set --publish-host-ip 127.0.0.1 --http-port 8480 --https-port 8443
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

## Mainnet

The mainnet service is a Kamal destination: `config/deploy.mainnet.yml` is merged over
`config/deploy.yml`, and its secrets come from `.kamal/secrets.mainnet`. It runs beside
testnet on the same box and the same kamal-proxy, as service `preflight-mainnet`, settling
through Blocky402 (`https://api.blocky402.com`). It has its own database volume
(`preflight_mainnet_data`), so mainnet books, spend cap and payment claims never mix with
testnet's; every ledger row carries its network, and the service refuses a database holding
the other network's rows.

On top of the testnet list, the deployer's environment must hold:

| Variable | What it is |
|---|---|
| `PREFLIGHT_MAINNET_HOSTNAME` | Public mainnet hostname, `preflight-mainnet.panmoni.com` (the nginx block and the origin certificate cover it) |
| `PREFLIGHT_MAINNET_ACCOUNT_ID` | The mainnet agent account (its own keys, never the testnet ones) |
| `MAINNET_SIGNING_PRIVATE_KEY` | Mainnet response-signing key, Ed25519 DER hex; required, mainnet will not boot without it |
| `MAINNET_SIGNING_PUBLIC_KEY` | Its public half (optional; shown on the agent card) |
| `MAINNET_BUILDER_ACCOUNT_IDS` | Mainnet accounts the builder pays from, kept out of outside revenue; set before any builder payment, since ledger rows are append-only |
| `MAINNET_HCS_TOPIC_ID`, `MAINNET_HCS_OPERATOR_ID` | Mainnet's own public HCS topic and fee account (empty keeps HCS off; messages queue) |
| `MAINNET_HCS_OPERATOR_KEY`, `MAINNET_HCS_SUBMIT_KEY` | Their keys, mainnet-only, never the testnet ones |

`NTFY_TOPIC`, `NTFY_TOKEN`, the LLM keys and the Cloudflare certificate are shared. Mainnet
leaves `ENS_NAME` and the treasury guard empty: both belong to the testnet agent. Every alert
title names its network (`[hedera:mainnet]`), so the two services stay apart on one topic.

Both services accrue the full VPS cost from the inherited `HOSTING_*` values, so neither
ledger understates its costs; adding the two ledgers together counts hosting twice.

Mainnet refuses to boot without `NTFY_TOPIC` or with the balance check off, and refuses a
testnet facilitator, so the spend cap (`SPEND_CAP_USD_PER_HOUR`, inherited) and the balance
alert are live before the float lands. Launch order:

1. Create the mainnet agent account with its own key, and fund it with a few HBAR for fees.
   Store the key in `~/.config/preflight/mainnet.env` as `PREFLIGHT_MAINNET_PRIVATE_KEY`; it
   never goes on the server.
2. Associate it with mainnet USDC. The dry run reads the mirror node and sends nothing. The
   single quotes keep the key out of shell history; the env file fills it in
   (`scripts/go-live.sh --apply --step 20` runs the same):

   ```sh
   sh -c 'set -a; . ~/.config/preflight/mainnet.env; HEDERA_NETWORK=hedera:mainnet PREFLIGHT_ACCOUNT_ID=$PREFLIGHT_MAINNET_ACCOUNT_ID pnpm usdc:associate'
   sh -c 'set -a; . ~/.config/preflight/mainnet.env; HEDERA_NETWORK=hedera:mainnet PREFLIGHT_ACCOUNT_ID=$PREFLIGHT_MAINNET_ACCOUNT_ID PREFLIGHT_PRIVATE_KEY=$PREFLIGHT_MAINNET_PRIVATE_KEY pnpm usdc:associate --send'
   ```

3. Deploy: `kamal deploy -d mainnet` (the first time, `kamal setup -d mainnet`), then check
   `https://$PREFLIGHT_MAINNET_HOSTNAME/health` and `/v1/ledger` (`"network": "hedera:mainnet"`).
4. Before funding: confirm a test message reaches `NTFY_TOPIC` (for example
   `curl -d test ntfy.sh/$NTFY_TOPIC`), and that the off-box backup copies
   `preflight_mainnet_data`.
5. Fund the small USDC float. Keep it above `DAILY_FIXED_COST_USD`, or the low-balance alert fires.
6. The launch is done when one outside payer's mainnet payment shows on HashScan and as a
   `revenue_external` row in `/v1/ledger`. `pnpm smoke` is testnet only; it never pays on mainnet.

## Data and backups

The SQLite database sits in the `preflight_data` Docker volume, which lives under
`/var/lib/docker/volumes/preflight_data/_data` on the host; mainnet's is
`preflight_mainnet_data`. The daily off-box backup (PAN-542) must copy both directories.
The database runs in WAL mode, so take the copy with SQLite's online backup (`sqlite3 preflight.sqlite ".backup /path/to/copy.sqlite"`), not a
raw file copy.
