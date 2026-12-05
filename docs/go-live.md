# Go live

Every step left between the code on `main` and a live, submitted Preflight, in dependency
order. `scripts/go-live.sh` runs the scriptable ones and checks all of them:

```sh
cd preflight                       # the repo root
scripts/go-live.sh init            # creates the env files, every name blank, mode 600
scripts/go-live.sh status          # ✅/⏳ per step, read-only
scripts/go-live.sh                 # dry run: what each step would do
scripts/go-live.sh --apply         # runs every step whose check fails, stops at a blocking one
scripts/go-live.sh --apply --step 11
scripts/go-live.sh --apply --from 10
scripts/go-live.sh accounts --apply   # step 2: the four testnet accounts
```

The first PAN-592 version's subcommands still work: `usdc-associate` (step 7), `deploy`
(step 10, forced), `first-purchase` (step 13), with `--run` for `--apply`.

Every variable named below lives in one local file, `~/.config/preflight/testnet.env`
(`PREFLIGHT_ENV_FILE` overrides it), plus `mainnet.env` beside it for the `PREFLIGHT_MAINNET_*`
and `MAINNET_*` values. Both are mode 600 and never committed. The script sources them as bash,
so a multi-line value (a PEM) goes in double quotes; a blank value counts as unset. Steps that
make a value write it into the file, and Kamal reads the same environment. The script prints
commands with variable names, never values. A step whose check already passes is skipped; `--force` runs it
anyway.

**Deadlines.** Feature freeze end of Fri Dec 5. Submission closes **Sun Dec 6, 12:00 ET**; aim
for 09:00 ET (PAN-590). Live judging, if picked as a finalist, is Mon Dec 7 12:00 ET.

**Legend.** 🖐 browser or dashboard only, cannot be scripted. ⚙️ scripted. 🖐⚙️ both.

| # | Step | Issue | Kind |
|---|---|---|---|
| 1 | Create the env file, install dependencies | PAN-543 | ⚙️ |
| 2 | Create the testnet accounts | PAN-543, PAN-593 | 🖐⚙️ |
| 3 | Generate the response-signing key | PAN-543 | ⚙️ |
| 4 | Store the DeepInfra and Anthropic keys | PAN-544 | 🖐 |
| 5 | Create the public HCS topic | PAN-543, PAN-593 | ⚙️ |
| 6 | Set the derived config values | PAN-591 | ⚙️ |
| 7 | Associate testnet USDC (3 accounts) | PAN-543 | ⚙️ |
| 8 | Fund agent, smoke and demo with USDC | PAN-591 | 🖐 |
| 9 | Point DNS at tucker, install the nginx block | PAN-542, PAN-593 | 🖐⚙️ |
| 10 | Deploy the testnet service | PAN-569 | ⚙️ |
| 11 | Paid smoke call to the live box | PAN-569, PAN-546 | ⚙️ |
| 12 | Turn on Try a check | PAN-591 | ⚙️🖐 |
| 13 | First x402 data purchase | PAN-592 (PAN-576) | ⚙️🖐 |
| 14 | Register the ERC-8004 identity | PAN-574 | ⚙️ |
| 15 | List Preflight in the HOL directory | PAN-574 | ⚙️ |
| 16 | Deploy the Bloxchain guard on Sepolia | PAN-572 | 🖐⚙️ |
| 17 | Register `preflight.eth` and its records | PAN-577 | 🖐⚙️ |
| 18 | Publish `preflight-agent` to npm | PAN-553 | ⚙️ |
| 19 | Create the mainnet account and keys | PAN-552 | 🖐⚙️ |
| 20 | Associate, deploy mainnet, set the UAID | PAN-552 | ⚙️ |
| 21 | Test alerts, fund the mainnet float | PAN-552 | 🖐⚙️ |
| 22 | Pin settle formats, check booked rows (optional) | PAN-584 | ⚙️ |
| 23 | Get outside teams paying | PAN-558, PAN-567, PAN-548 | 🖐 |
| 24 | Fill the README and submission values | PAN-578 | ⚙️ |
| 25 | Record the demo video | PAN-560 | 🖐 |
| 26 | Submit on the ETHGlobal dashboard | PAN-590, PAN-545 | 🖐 |

Steps 1–11 are the critical path: nothing else works without a live testnet box. Steps 12–18
are independent of each other once 11 passes. Steps 19–21 (mainnet) can wait until the
testnet story is complete.

All commands run from the repo root.

---

## 1. Create the env file, install dependencies ⚙️

- **What.** Create `~/.config/preflight/testnet.env` and `mainnet.env` with every variable name
  blank, mode 600, then install the repo's packages.
- **Why.** PAN-543 keeps every key off the repo and off the screen. The files hold every value
  the steps below need; most names stay blank, and the service keeps its defaults.
- **Do.**
  ```sh
  scripts/go-live.sh init      # prints the names still empty
  git pull --ff-only origin main && pnpm install --frozen-lockfile
  ```
- **Verify.** `testnet.env` exists with mode 600; `node_modules/` exists.

## 2. Create the testnet accounts 🖐⚙️

- **What.** 🖐 ONE account at [portal.hedera.com](https://portal.hedera.com): the agent, ECDSA,
  funded with testnet HBAR by the portal. Put its ID and DER private key in `testnet.env` as
  `PREFLIGHT_ACCOUNT_ID` and `PREFLIGHT_PRIVATE_KEY`. ⚙️ The script makes the other four from
  it (`pnpm accounts:create`: a fresh ECDSA key with its EVM alias and a little HBAR) and writes
  each ID and key into the file:

  | Account | ID variable | Key variable | HBAR | Used by |
  |---|---|---|---|---|
  | Agent (receives payments, pays sellers) | `PREFLIGHT_ACCOUNT_ID` | `PREFLIGHT_PRIVATE_KEY` | portal | service, `pnpm buy`, `usdc:associate` |
  | Smoke buyer | `SMOKE_PAYER_ACCOUNT_ID` | `SMOKE_PAYER_PRIVATE_KEY` | 10 | `pnpm smoke`, demo agent |
  | Demo buyer (Try a check) | `DEMO_ACCOUNT_ID` | `DEMO_PRIVATE_KEY` | 10 | the testnet container |
  | HCS operator (pays topic fees) | `HCS_OPERATOR_ID` | `HCS_OPERATOR_KEY` | 10 | the container |
  | ERC-8004 owner (identity, HOL login) | `ERC8004_OWNER_ACCOUNT_ID` | `ERC8004_OWNER_PRIVATE_KEY` | 25 | `identity:register`, `directory:register` |

  Write the agent's ID canonically (`0.0.N`, no leading zeros): the ledger matches payers by
  exact string. The script writes the others that way.
- **Why.** PAN-543 AC1 and AC3. The service refuses to boot when the demo buyer, the HCS
  operator or the signing key reuses the agent's account or paying key (PAN-581, PAN-585,
  PAN-586), and `docs/deploy.md` asks for a demo key used nowhere else. So the demo buyer gets
  its own account rather than sharing the smoke buyer's.
- **Do.** `scripts/go-live.sh accounts --apply` (the same as `--apply --step 2`). An account
  whose ID is already set is skipped.
- **Verify.** `scripts/go-live.sh status` step 2: all ten variables set, and each account
  exists on the testnet mirror node.

## 3. Generate the response-signing key ⚙️

- **What.** A fresh Ed25519 key, DER hex, written straight into `testnet.env` as
  `SIGNING_PRIVATE_KEY`, with its public half as `PREFLIGHT_SIGNING_PUBLIC_KEY`.
- **Why.** PAN-543 AC3. Without it, testnet signs with a per-boot key and receipts stop
  verifying after each deploy.
- **Do.** `scripts/go-live.sh --apply --step 3` (runs `openssl genpkey -algorithm ed25519` and
  writes the env file; the value never reaches the screen).
- **Verify.** Both variables set.

## 4. Store the DeepInfra and Anthropic keys 🖐

- **What.** A DeepInfra API key ([deepinfra.com](https://deepinfra.com) > API keys) and an
  Anthropic API key ([console.anthropic.com](https://console.anthropic.com)), stored as
  `DEEPINFRA_API_KEY` and `ANTHROPIC_API_KEY`.
- **Why.** PAN-544. With neither set, Standard checks answer 503.
- **Verify.** Both set. After step 10, one Standard check from Try a check returns a verdict.
- **Closes.** PAN-544.

## 5. Create the public HCS topic ⚙️

- **What.** One testnet topic, paid by `HCS_OPERATOR_ID`. Its submit key is `HCS_OPERATOR_KEY`,
  so only Preflight posts and `HCS_SUBMIT_KEY` stays empty; it has no admin key, so nobody can
  change or delete it. The script stores `HCS_TOPIC_ID`.
- **Why.** PAN-543 AC3 and PAN-555: ledger rows, the label-set hash and receipt roots post
  here. Until it exists they queue in the outbox.
- **Do.** `scripts/go-live.sh --apply --step 5` (runs `pnpm hcs:create-topic`, which refuses an
  operator key that is the paying or signing key).
- **Verify.** The topic answers on `https://testnet.mirrornode.hedera.com/api/v1/topics/$HCS_TOPIC_ID`.

## 6. Set the derived config values ⚙️

- **What.** `BUILDER_ACCOUNT_IDS` = `$SMOKE_PAYER_ACCOUNT_ID,$DEMO_ACCOUNT_ID`, and a random
  `NTFY_TOPIC` (`preflight-<24 hex>`). Subscribe to the topic in the ntfy app.
- **Why.** PAN-543 AC5 and PAN-591: builder payments must book as `revenue_builder`, never as
  outside revenue, and the ledger is append-only, so this must be set before the first payment.
  The service refuses to boot without `NTFY_TOPIC` in production.
- **Do.** `scripts/go-live.sh --apply --step 6`
- **Verify.** Both set; `BUILDER_ACCOUNT_IDS` holds both buyer IDs.

## 7. Associate testnet USDC ⚙️

- **What.** Associate USDC `0.0.429274` with the agent, smoke buyer and demo buyer.
- **Why.** PAN-543 AC2. An account can't receive USDC until it is associated.
- **Do.** `scripts/go-live.sh --apply --step 7`, which runs, for each account not yet associated:
  ```sh
  HEDERA_NETWORK=hedera:testnet PREFLIGHT_ACCOUNT_ID="$SMOKE_PAYER_ACCOUNT_ID" \
    PREFLIGHT_PRIVATE_KEY="$SMOKE_PAYER_PRIVATE_KEY" pnpm usdc:associate --send
  ```
- **Verify.** The mirror node lists the token on all three accounts.

## 8. Fund agent, smoke and demo with USDC 🖐

- **What.** [faucet.circle.com](https://faucet.circle.com) > Hedera testnet, one request each for
  `PREFLIGHT_ACCOUNT_ID`, `SMOKE_PAYER_ACCOUNT_ID` and `DEMO_ACCOUNT_ID`. The faucet allows one
  request per address per 24 hours, so do this early.
- **Why.** PAN-543 AC2, PAN-576 AC1 (the agent pays sellers), PAN-591 AC2 (the demo buyer pays
  Try a check; $1 covers a day at the default cap).
- **Verify.** All three hold testnet USDC on the mirror node.
- **Closes.** PAN-543, once steps 2, 3, 5, 6, 7 and 8 pass.

## 9. Point DNS at tucker, install the nginx block 🖐⚙️

- **What.** Preflight runs on tucker, a Panmoni server already paid for, beside its other
  sites. tucker's nginx (a podman container on host networking) owns ports 80 and 443, so
  kamal-proxy listens on `127.0.0.1:8480` only, and `deploy/nginx/preflight.conf` serves
  `preflight.panmoni.com` (testnet) and `preflight-mainnet.panmoni.com` (mainnet) with a
  Cloudflare origin certificate, proxying to it. The apps publish no ports.
- **Why.** PAN-542, PAN-593. One box, no new bill: the hosting cost books as a $5 monthly share
  of tucker by default (`HOSTING_*` in `config/deploy.yml`; set all three to book another
  figure). nginx takes the client IP from `CF-Connecting-IP` on Cloudflare's ranges only and
  replaces `X-Forwarded-For` with it, so the per-IP rate limit cannot be fooled.
- **Do.**
  1. 🖐 Cloudflare dashboard, `panmoni.com`: proxied A records `preflight` and
     `preflight-mainnet` pointing at tucker; SSL/TLS mode **Full (strict)**; SSL/TLS > Origin
     Server > Create Certificate for both names. Paste both PEMs into `testnet.env` in double
     quotes: `CLOUDFLARE_ORIGIN_CERT_PEM="-----BEGIN ..."`, `CLOUDFLARE_ORIGIN_KEY_PEM="..."`.
     Caching > Cache Rules: the rule that matches the two hostnames must set Edge TTL to
     **Use cache-control header if present, bypass cache if not** and Browser TTL to **Respect
     origin TTL**; Caching > Configuration: Browser Cache TTL **Respect Existing Headers**. The
     service marks its books `no-store` and its card 60 s. On Dec 5 the zone ignored those
     headers, cached `/v1/ledger` and the card at the edge for 12 hours (`max-age=43200`) and
     served them stale (PAN-594). After changing it, Caching > Configuration > Purge Cache >
     Custom Purge `https://preflight.panmoni.com/` and `https://preflight-mainnet.panmoni.com/`.
     Verify: `curl -sI https://preflight.panmoni.com/v1/ledger` shows `cache-control: no-store`
     and `cf-cache-status` is `BYPASS` or `DYNAMIC`.
  2. `scripts/go-live.sh --apply --step 9`: installs the certificate under
     `/etc/letsencrypt/preflight-origin/` (the one certificate path the nginx container
     mounts; the key root-only), copies the block into tucker's nginx conf.d, runs `nginx -t`,
     and reloads nginx only when it passes. A failing test restores the previous block.
  3. Backups: tucker's existing backup must also copy `preflight_data` and
     `preflight_mainnet_data` with SQLite's online backup (`docs/deploy.md`, Data and backups).
- **Defaults.** SSH host, user and port come from the `tucker` host alias when
  `PREFLIGHT_VPS_HOST` is unset; `PREFLIGHT_HOSTNAME` defaults to `preflight.panmoni.com`.
- **Verify.** `ssh tucker docker info` works; the certificate and the current block are on the
  host; `https://$PREFLIGHT_HOSTNAME/` answers through Cloudflare.
- **Closes.** PAN-542.

## 10. Deploy the testnet service ⚙️

- **What.** On the first deploy, `kamal proxy boot_config set --publish-host-ip 127.0.0.1
  --http-port 8480 --https-port 8443` (so kamal-proxy never takes tucker's ports 80 and 443),
  then `kamal setup`; `kamal deploy` after.
- **Why.** PAN-569; PAN-574 AC1 (the agent card goes live at
  `https://$PREFLIGHT_HOSTNAME/.well-known/agent-card.json`).
- **Do.** `scripts/go-live.sh --apply --step 10`
- **Verify.** `curl -fsS https://$PREFLIGHT_HOSTNAME/health` answers 200, and `docker port
  kamal-proxy` on tucker shows `127.0.0.1` only.

## 11. Paid smoke call to the live box ⚙️

- **What.** One paid Quick check from the smoke buyer against the public hostname.
- **Why.** The exit criterion of PAN-569 and PAN-546: a paid testnet call to the live box on
  HashScan.
- **Do.** `scripts/go-live.sh --apply --step 11`, which runs
  `SMOKE_BASE_URL="https://$PREFLIGHT_HOSTNAME" pnpm smoke`. It prints the HashScan link.
- **Verify.** `/v1/ledger` shows a `revenue_builder` row.
- **Closes.** The open exit checks on PAN-569 and PAN-546.

## 12. Turn on Try a check ⚙️🖐

- **What.** Redeploy with `DEMO_ACCOUNT_ID` and `DEMO_PRIVATE_KEY` set, then run one check from
  the site.
- **Why.** PAN-591 (PAN-588's finalist rule: a judge can try it with no wallet). Step 10 already
  carries the demo keys if steps 2 and 6 ran first; then this step only verifies.
- **Do.** `scripts/go-live.sh --apply --step 12` (`kamal deploy`, then prints `/v1/try`). Then
  open `https://$PREFLIGHT_HOSTNAME/books` and run one Quick check from **Try a check**.
- **Verify.** `GET /v1/try` reports `"enabled": true`; the check shows a verdict and a HashScan
  link.
- **Closes.** PAN-591.

## 13. First x402 data purchase ⚙️🖐

- **What.** The testnet service buys hbar402's token snapshot ($0.003–0.005) from the agent's own
  account on every Standard token check, and books it as a `cost` row. It does this once its
  deploy carries `PREFLIGHT_PRIVATE_KEY` (on `main` since PAN-592; mainnet never reads it). How
  and when it buys: [sellers](sellers.md).
- **Why.** R4, a hard prize requirement (PAN-592; PAN-576 holds the same criteria).
- **Needs.** Steps 7, 8 and 10 (agent associated and funded, deploy with the key; the boot log
  shows `x402_data_buying` with `enabled: true`), and step 12 (Try a check on).
- **Do.** `scripts/go-live.sh --apply --step 13` runs one Standard token check through Try a
  check:
  ```sh
  curl -fsS -X POST "https://$PREFLIGHT_HOSTNAME/v1/try" -H "content-type: application/json" \
    -d '{"kind":"token","subject":"0.0.429274","tier":"standard"}'
  ```
  No cost row? Check `kamal app logs` for `paid_holders_failed`. `pnpm buy` remains for testing a
  seller by hand.
- **Verify.** `/v1/ledger` shows a `cost` row paid to hbar402 (`0.0.9841120`) with a transaction,
  purpose `x402 data for the token check: hbar402:token-snapshot`. Add its HashScan link to the
  submission's R4 evidence.
- 🖐 **Discord.** Ask the Hedera Discord (`#x402` or `#developer-general`) for other
  Hedera-settled data sellers:

  > Building Preflight, an x402 risk-check agent on Hedera for ETHGlobal Agentic Markets. It
  > buys its own inputs over x402 on Hedera, today hbar402's token snapshot. Does anyone sell
  > Hedera-settled data an agent could use for token, account or transaction risk (labels,
  > holder data, transfer history, sanctions)? Testnet or mainnet, USDC terms preferred.
- **Closes.** PAN-592 and PAN-576.

## 14. Register the ERC-8004 identity ⚙️

- **What.** Register Preflight in the testnet IdentityRegistry, store the printed agent ID as
  `ERC8004_AGENT_ID`, redeploy.
- **Why.** PAN-574 AC2 (moved there from PAN-554). The ENS record in step 17 needs the ID.
- **Do.** `scripts/go-live.sh --apply --step 14`: a dry run, then
  `PUBLIC_BASE_URL="https://$PREFLIGHT_HOSTNAME" pnpm identity:register --send`, then
  stores `ERC8004_AGENT_ID` from the output in the env file, then `kamal deploy`. If `--send`
  fails, do not rerun it: check HashScan first, as the script says.
- **Verify.** The live agent card shows `identity.erc8004.agentId`.

## 15. List Preflight in the HOL directory ⚙️

- **What.** Register the live agent card with the HOL Registry Broker.
- **Why.** PAN-574 AC3 and AC4 (R13: listed in at least one agent directory).
- **Do.** `scripts/go-live.sh --apply --step 15`: `pnpm directory:register` (prints the credit
  quote), then `pnpm directory:register --send`. If credits fall short it stops and names the
  number; buy them at [hol.org/registry](https://hol.org/registry) for the owner account
  (browser), then rerun. If `data/hol-register-attempt.json` exists, an earlier attempt did not
  finish cleanly: check it before deleting the file.
- **Verify.** The dry run prints `Already listed:`. Paste the listing link into the README and
  the submission.
- **Closes.** PAN-574.

## 16. Deploy the Bloxchain guard on Sepolia 🖐⚙️

- **What.** The treasury guard: a Bloxchain account with a vendor allowlist, a daily cap and a
  withdrawal timelock, plus one paid and two refused payments on-chain.
- **Why.** PAN-572 (ParticleCS prize).
- **Do.**
  1. 🖐 Read the signed-in ParticleCS prize page on ethglobal.com; note any required chain.
  2. Create `.env.guard` (never committed, never on the VPS) with `GUARD_RPC_URL`
     (`https://sepolia.gateway.tenderly.co`), `GUARD_CHAIN_ID=11155111`,
     `GUARD_OWNER_PRIVATE_KEY`, `GUARD_AGENT_PRIVATE_KEY`, `GUARD_RECOVERY_ADDRESS` and
     `GUARD_VENDOR_ADDRESSES`. Make the keys with `cast wallet new`, one per role; keep the
     recovery key offline. Owner, agent and recovery must differ.
  3. 🖐 Fund the owner (about 0.02 Sepolia ETH) and the agent (about 0.01) from a Sepolia faucet.
  4. `scripts/go-live.sh --apply --step 16`: runs `pnpm guard deploy`, stores the four
     public `GUARD_*` values in `testnet.env`, and redeploys. `config/deploy.yml` passes
     `GUARD_RPC_URL` as a secret and the other three in the clear; mainnet leaves them empty.
- **If it fails.** `cloneBlox reverted OperationFailed in simulation; nothing was sent` most
  likely means the RPC ran the clone with too little gas. An `.env.guard` made before Dec 5
  names publicnode, which does this at times: set `GUARD_RPC_URL` to
  `https://sepolia.gateway.tenderly.co` and rerun. `owner ... holds ..., needs ...` means a key
  can't cover its gas limits at the current fee: top it up from a faucet and rerun.
- **Verify.** The deploy output links each payment and refusal on Sepolia Etherscan, and the
  live `/v1/ledger` shows `treasuryGuard` with its cap, today's spend and the balance.
- **Closes.** PAN-572, once the prize page is read.

## 17. Register `preflight.eth` and its records 🖐⚙️

- **What.** Register `preflight.eth` on Sepolia (ENSv2) with your own wallet and set its four
  text records.
- **Why.** PAN-577 (ENS prize, split from PAN-571). Needs steps 10 and 14.
- **Do.**
  1. 🖐 Read the signed-in ENS prize page. If it names a track other than ENSv2 on Sepolia,
     stop and comment on PAN-577.
  2. `ENS_NAME=preflight.eth PUBLIC_BASE_URL="https://$PREFLIGHT_HOSTNAME" pnpm ens:records`
     prints the records (`scripts/go-live.sh --apply --step 17` runs it).
  3. 🖐 [sepolia.app.ens.domains](https://sepolia.app.ens.domains): register `preflight` (pays
     Sepolia MockUSDC), then Records > Edit and add each printed record.
  4. `scripts/go-live.sh --apply --step 17` again: once the records match, it stores
     `ENS_NAME=preflight.eth` in `testnet.env` and redeploys, so the card's `ENS` service and
     the `X-Agent-ENS` header carry the name (PAN-577 AC4). Mainnet leaves `ENS_NAME` empty.
- **Verify.** `ENS_NAME=preflight.eth ENS_SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com PUBLIC_BASE_URL="https://$PREFLIGHT_HOSTNAME" pnpm ens:records --check`
  ends with `All 4 records on preflight.eth match the agent card.`, and the live card lists
  `preflight.eth`.
- **Closes.** PAN-577.

## 18. Publish `preflight-agent` to npm ⚙️

- **What.** `preflight-agent@0.1.0`, the Agent Kit plugin, on npm.
- **Why.** PAN-553 (R9).
- **Do.** `npm login` (browser), then `scripts/go-live.sh --apply --step 18`:
  ```sh
  (cd packages/preflight-agent && pnpm install --frozen-lockfile --ignore-workspace && npm publish --access public)
  ```
  Public and permanent: a version can be deprecated, not reused.
- **Verify.** `npm view preflight-agent@0.1.0 version` prints `0.1.0`.

## 19. Create the mainnet account and keys 🖐⚙️

- **What.** 🖐 A mainnet account with its own ECDSA key and a few HBAR (HashPack or another
  wallet): store `PREFLIGHT_MAINNET_ACCOUNT_ID` and `PREFLIGHT_MAINNET_PRIVATE_KEY` in
  `mainnet.env`, with `PREFLIGHT_MAINNET_HOSTNAME=preflight-mainnet.panmoni.com` (step 9 made
  its DNS record, certificate and nginx block). ⚙️ The script generates `MAINNET_SIGNING_PRIVATE_KEY` and
  `MAINNET_SIGNING_PUBLIC_KEY`.
- **Why.** PAN-552 (R17). Mainnet refuses to boot without its own signing key.
- **Optional mainnet values.** `MAINNET_BUILDER_ACCOUNT_IDS` (set before any builder payment),
  and `MAINNET_HCS_TOPIC_ID`, `MAINNET_HCS_OPERATOR_ID`, `MAINNET_HCS_OPERATOR_KEY`,
  `MAINNET_HCS_SUBMIT_KEY` (empty keeps mainnet HCS off).
- **Do.** `scripts/go-live.sh --apply --step 19`
- **Verify.** All five variables set; the account exists on the mainnet mirror node.

## 20. Associate, deploy mainnet, set the UAID ⚙️

- **What.** Associate mainnet USDC `0.0.456858`, derive `HCS14_UAID`, run `kamal setup -d mainnet`
  (`kamal deploy -d mainnet` later), and redeploy testnet so its card carries the UAID.
- **Why.** PAN-552; PAN-554's UAID criterion.
- **Do.** `scripts/go-live.sh --apply --step 20`
- **Verify.** `https://$PREFLIGHT_MAINNET_HOSTNAME/v1/ledger` answers `"network": "hedera:mainnet"`.

## 21. Test alerts, fund the mainnet float 🖐⚙️

- **What.** ⚙️ `curl -d "go-live test" https://ntfy.sh/$NTFY_TOPIC`; confirm it reaches your
  phone. 🖐 Confirm the backup copies `preflight_mainnet_data`. 🖐 Send the mainnet agent a small
  USDC float, above `DAILY_FIXED_COST_USD` ($0.50).
- **Why.** PAN-552: alerts and the spend cap are live before the float lands.
- **Verify.** The mainnet agent holds USDC. PAN-552's exit is one outside mainnet payment on
  HashScan and as a `revenue_external` row (step 23).

## 22. Pin settle formats, check booked rows (optional) ⚙️

- **What.** `scripts/capture-settle-formats.sh` (one paid local smoke per testnet facilitator),
  then pin each `Settled:` string as a `txKey` fixture in `test/mirrorNode.test.ts`; then the
  read-only booked-payment check on each live database:
  ```sh
  kamal app exec --reuse "node dist/scripts/check-booked-payments.js /app/data/preflight.sqlite"
  kamal app exec -d mainnet --reuse "node dist/scripts/check-booked-payments.js /app/data/preflight.sqlite"
  ```
- **Why.** PAN-584 (Backlog). Not needed to submit; it proves revenue rows name their own
  settle transaction.
- **Verify.** Each check prints `OK: N payment revenue row(s) …`.
- **Closes.** PAN-584, once the fixtures are committed.

## 23. Get outside teams paying 🖐

- **What.** Join the Hedera and ETHGlobal Discords; post that Preflight is live with the
  `preflight-agent` snippet and the faucet links; post "N agents paying, now on mainnet" on
  Dec 5; help integrating teams in their channels. Never send testnet USDC to a team. Record
  each team's OK before naming it in `BOOKS_PUBLIC_PAYERS`.
- **Why.** PAN-558 (R6, the requirement that decides the prize), PAN-567, PAN-548's Discord
  announcement.
- **Verify.** Three or more distinct `revenue_external` payers in `/v1/ledger`.

## 24. Fill the README and submission values ⚙️

- **What.** Replace every `Pending` in the README's `## Live` table and every `⟨PENDING …⟩` in
  `docs/submission.md` with the live values. `scripts/go-live.sh --apply --step 24` prints a fact
  sheet of the public values; the live-numbers table has its own `jq` command in
  `docs/submission.md`.
- **Why.** PAN-578. Also re-check the economic model's VPS line against `HOSTING_USD_PER_MONTH`.
- **Verify.** No `Pending` in the README Live table and no `⟨PENDING` in `docs/submission.md`.
- **Closes.** PAN-578.

## 25. Record the demo video 🖐

- **What.** 3:00–3:45 (under 2:00 or over 4:00 is rejected), 720p or more, your own voice, no
  music, not sped up, screen-recorded. Intro under 20 s; slides at most 4 bullets. Script: an
  outside payment, the agent spending, the books, adaptation on a demo instance, Try a check as
  a judge sees it, integrating. Show the ledger with HashScan links, outside revenue and net.
- **Why.** PAN-560. Prepare a 4-minute live demo plus Q&A in case of the finals.
- **Closes.** PAN-560.

## 26. Submit on the ETHGlobal dashboard 🖐

- **What.** Paste `docs/submission.md` (short and long description, how it's made); partner
  prizes Hedera, ENS and ParticleCS (Bloxchain); upload the video and screenshots; link the repo
  and the live site. Judging track: **Finalist and Partner Prizes** if the site and Try a check
  work by 09:00 ET Dec 6, else **Partner Prizes only**. The form accepts placeholders and edits
  until 12:00 ET: **click Submit after every editing session**. Afterwards, post on X tagging
  ETHGlobal.
- **Before submitting, redeploy testnet.** ⚙️ `scripts/go-live.sh deploy --run` (step 10,
  forced). The bare domain answers 404 until the PAN-597 redirect to `/books` is live, and the
  ENS `url` record and the agent card's `web` service both point there. Verify:
  `curl -sI https://$PREFLIGHT_HOSTNAME/` answers 302 to `/books`.
- **Before submitting.** 🖐 Read the signed-in Hedera prize page and paste the per-track
  qualification text into PAN-545; the deadline and video rules are already settled by the
  event schedule and the Dec 5 organizer email.
- **Why.** PAN-590, PAN-545.
- **Verify.** The dashboard shows the submission as complete.
- **Closes.** PAN-590 and PAN-545.

---

## Gaps

Found while compiling this list; each needs a decision or a small change.

- **PAN-576 and PAN-592 hold the same purchase.** PAN-547 moved its criteria to PAN-592;
  PAN-576 was opened earlier with the same ones. Step 13 closes both.
- **Demo buyer.** PAN-543's comment makes the demo agent pay from the test buyer; PAN-591's
  `docs/deploy.md` asks for a demo key used nowhere else. Step 2 gives it its own account.
- **Done issues with live steps left.** PAN-569 (exit check: step 11), PAN-552 (steps 19–21),
  PAN-553 (step 18).
- **ENS as evidence.** No paid check calls `ensEvidence` yet (PAN-589). `docs/submission.md`
  says so; the deploy passes `ENS_RPC_URL` so it works once one does.
- **Books peers.** `BOOKS_PEER_URLS` defaults to both hostnames once
  `PREFLIGHT_MAINNET_HOSTNAME` is set, so testnet's `/books` shows mainnet's column before
  step 20 deploys it; that column reads "Could not load these books" until then.
