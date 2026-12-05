# Go live

Every step left between the code on `main` and a live, submitted Preflight, in dependency
order. `scripts/go-live.sh` runs the scriptable ones and checks all of them:

```sh
cd preflight                       # the repo root
scripts/go-live.sh status          # ✅/⏳ per step, read-only
scripts/go-live.sh                 # dry run: what each step would do
scripts/go-live.sh --apply         # runs every step whose check fails, stops at a blocking one
scripts/go-live.sh --apply --step 11
scripts/go-live.sh --apply --from 10
```

The first PAN-592 version's subcommands still work: `usdc-associate` (step 7), `deploy`
(step 10, forced), `first-purchase` (step 13), with `--run` for `--apply`.

The script re-runs itself under `infisical run --env=prod` (set `GO_LIVE_ENV` for another
environment), so every variable named below comes from Infisical. It prints commands with
variable names, never values. A step whose check already passes is skipped; `--force` runs it
anyway.

**Deadlines.** Feature freeze end of Fri Dec 5. Submission closes **Sun Dec 6, 12:00 ET**; aim
for 09:00 ET (PAN-590). Live judging, if picked as a finalist, is Mon Dec 7 12:00 ET.

**Legend.** 🖐 browser or dashboard only, cannot be scripted. ⚙️ scripted. 🖐⚙️ both.

| # | Step | Issue | Kind |
|---|---|---|---|
| 1 | Link Infisical, install dependencies | PAN-543 | 🖐⚙️ |
| 2 | Create the five testnet accounts | PAN-543 | 🖐 |
| 3 | Generate the response-signing key | PAN-543 | ⚙️ |
| 4 | Store the DeepInfra and Anthropic keys | PAN-544 | 🖐 |
| 5 | Create the public HCS topic | PAN-543 | 🖐 |
| 6 | Set the derived config values | PAN-591 | ⚙️ |
| 7 | Associate testnet USDC (3 accounts) | PAN-543 | ⚙️ |
| 8 | Fund agent, smoke and demo with USDC | PAN-591 | 🖐 |
| 9 | Stand up the VPS and Cloudflare | PAN-542 | 🖐 |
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

## 1. Link Infisical, install dependencies 🖐⚙️

- **What.** Link the repo to the Infisical project, then install the repo's packages.
- **Why.** PAN-543 keeps every key in the secrets manager. Every queued deploy command uses
  `infisical run --env=prod`, but the repo has no `.infisical.json`, so those commands fail
  until it is linked.
- **Do.**
  ```sh
  infisical login          # browser
  infisical init           # pick the Preflight project
  git pull --ff-only origin main && pnpm install --frozen-lockfile
  ```
- **Verify.** `infisical run --env=prod -- true` exits 0; `node_modules/` exists.

## 2. Create the five testnet accounts 🖐

- **What.** Five Hedera testnet accounts at [portal.hedera.com](https://portal.hedera.com),
  ECDSA keys, each funded with testnet HBAR by the portal. Store each ID and DER private key in
  Infisical `prod`:

  | Account | ID variable | Key variable | Used by |
  |---|---|---|---|
  | Agent (receives payments, pays sellers) | `PREFLIGHT_ACCOUNT_ID` | `PREFLIGHT_PRIVATE_KEY` | service, `pnpm buy`, `usdc:associate` |
  | Smoke buyer | `SMOKE_PAYER_ACCOUNT_ID` | `SMOKE_PAYER_PRIVATE_KEY` | `pnpm smoke`, demo agent |
  | Demo buyer (Try a check) | `DEMO_ACCOUNT_ID` | `DEMO_PRIVATE_KEY` | the testnet container |
  | HCS operator (pays topic fees) | `HCS_OPERATOR_ID` | `HCS_OPERATOR_KEY` | the container |
  | ERC-8004 owner (identity, HOL login) | `ERC8004_OWNER_ACCOUNT_ID` | `ERC8004_OWNER_PRIVATE_KEY` | `identity:register`, `directory:register` |

  Write IDs canonically (`0.0.N`, no leading zeros): the ledger matches payers by exact string.
- **Why.** PAN-543 AC1 and AC3. The service refuses to boot when the demo buyer, the HCS
  operator or the signing key reuses the agent's account or paying key (PAN-581, PAN-585,
  PAN-586), and `docs/deploy.md` asks for a demo key used nowhere else. So the demo buyer gets
  its own account rather than sharing the smoke buyer's.
- **Verify.** `scripts/go-live.sh status` step 2: all ten variables set, and each account
  exists on the testnet mirror node.

## 3. Generate the response-signing key ⚙️

- **What.** A fresh Ed25519 key, DER hex, written straight into Infisical as
  `SIGNING_PRIVATE_KEY`, with its public half as `PREFLIGHT_SIGNING_PUBLIC_KEY`.
- **Why.** PAN-543 AC3. Without it, testnet signs with a per-boot key and receipts stop
  verifying after each deploy.
- **Do.** `scripts/go-live.sh --apply --step 3` (runs `openssl genpkey -algorithm ed25519` and
  `infisical secrets set`; the value never reaches the screen).
- **Verify.** Both variables set.

## 4. Store the DeepInfra and Anthropic keys 🖐

- **What.** A DeepInfra API key ([deepinfra.com](https://deepinfra.com) > API keys) and an
  Anthropic API key ([console.anthropic.com](https://console.anthropic.com)), stored as
  `DEEPINFRA_API_KEY` and `ANTHROPIC_API_KEY`.
- **Why.** PAN-544. With neither set, Standard checks answer 503.
- **Verify.** Both set. After step 10, one Standard check from Try a check returns a verdict.
- **Closes.** PAN-544.

## 5. Create the public HCS topic 🖐

- **What.** One testnet topic, paid by `HCS_OPERATOR_ID`, with a submit key. Store
  `HCS_TOPIC_ID`; set `HCS_SUBMIT_KEY` only if the submit key is not `HCS_OPERATOR_KEY`.
- **Why.** PAN-543 AC3 and PAN-555: ledger rows, the label-set hash and receipt roots post
  here. Until it exists they queue in the outbox.
- **Do.** No repo command creates a topic. Any Hedera tool works. A one-off with the repo's SDK
  (not a repo command, untested):
  ```sh
  id=$(infisical run --env=prod -- node --input-type=module -e '
  import { Client, PrivateKey, TopicCreateTransaction } from "@hiero-ledger/sdk";
  const key = PrivateKey.fromStringDer(process.env.HCS_OPERATOR_KEY);
  const c = Client.forTestnet().setOperator(process.env.HCS_OPERATOR_ID, key);
  const tx = await new TopicCreateTransaction().setSubmitKey(key.publicKey).setTopicMemo("Preflight books").execute(c);
  console.log("HCS_TOPIC_ID=" + (await tx.getReceipt(c)).topicId); c.close();' | sed -n 's/^HCS_TOPIC_ID=//p')
  echo "topic $id" && infisical secrets set --env=prod "HCS_TOPIC_ID=$id" >/dev/null
  ```
  The submit key here is the operator's own key, so `HCS_SUBMIT_KEY` stays empty.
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

## 9. Stand up the VPS and Cloudflare 🖐

- **What.** A small dedicated VPS (Ubuntu LTS, 1–2 vCPU, 2–4 GB), hardened, with Docker, behind
  Cloudflare.
- **Why.** PAN-542. The box holds a hot key, so it shares nothing with other hosts.
- **Do.**
  1. Provider dashboard: create the VPS with your SSH key. Note the monthly price.
  2. On the box, as root:
     ```sh
     apt-get update && apt-get install -y unattended-upgrades fail2ban ufw sqlite3 docker.io
     adduser --disabled-password --gecos "" deploy && usermod -aG docker deploy
     install -d -m 700 -o deploy -g deploy ~deploy/.ssh
     install -m 600 -o deploy -g deploy /root/.ssh/authorized_keys ~deploy/.ssh/
     sed -i -E 's/^#?PermitRootLogin.*/PermitRootLogin no/; s/^#?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
     systemctl restart ssh
     ufw default deny incoming && ufw allow 22/tcp && ufw --force enable
     ```
  3. **Ports 80 and 443 from Cloudflare only.** Docker publishes kamal-proxy's ports past UFW,
     so a UFW rule alone does not lock them. Use the provider's cloud firewall: allow 22 from
     anywhere, and 80/443 only from the ranges at <https://www.cloudflare.com/ips-v4> and
     <https://www.cloudflare.com/ips-v6>. The per-IP rate limit trusts `X-Forwarded-For`, so a
     direct hit could forge it (`docs/deploy.md`).
  4. Daily off-box backup, in root's crontab, to an rclone remote you configure with
     `rclone config` and name `offbox`:
     ```sh
     15 3 * * * for v in preflight_data preflight_mainnet_data; do f=/var/lib/docker/volumes/$v/_data/preflight.sqlite; [ -f "$f" ] && sqlite3 "$f" ".backup /var/backups/$v-$(date +\%F).sqlite"; done; rclone copy /var/backups offbox:preflight-backups
     ```
  5. Cloudflare dashboard: a proxied A record for the hostname; SSL/TLS mode **Full (strict)**;
     SSL/TLS > Origin Server > Create certificate covering the testnet and mainnet hostnames.
  6. Store in Infisical `prod`: `PREFLIGHT_VPS_HOST`, `PREFLIGHT_HOSTNAME`,
     `CLOUDFLARE_ORIGIN_CERT_PEM`, `CLOUDFLARE_ORIGIN_KEY_PEM` (paste the full PEMs in the
     dashboard), `HOSTING_USD_PER_MONTH`, `HOSTING_PROVIDER`, `HOSTING_INVOICE_LINE` (plan and
     month only; they are public on `/v1/ledger`). `PREFLIGHT_SSH_USER` defaults to `deploy`.
- **Verify.** `ssh deploy@$PREFLIGHT_VPS_HOST docker info` works without a password.
- **Closes.** PAN-542.

## 10. Deploy the testnet service ⚙️

- **What.** `kamal setup` on a fresh box (boots kamal-proxy and the app), `kamal deploy` after.
- **Why.** PAN-569; PAN-574 AC1 (the agent card goes live at
  `https://$PREFLIGHT_HOSTNAME/.well-known/agent-card.json`).
- **Do.** `scripts/go-live.sh --apply --step 10`, or by hand: `infisical run --env=prod -- kamal setup`
- **Verify.** `curl -fsS https://$PREFLIGHT_HOSTNAME/health` answers 200.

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
  `infisical secrets set ERC8004_AGENT_ID=…` from the output, then `kamal deploy`. If `--send`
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
     (`https://ethereum-sepolia-rpc.publicnode.com`), `GUARD_CHAIN_ID=11155111`,
     `GUARD_OWNER_PRIVATE_KEY`, `GUARD_AGENT_PRIVATE_KEY`, `GUARD_RECOVERY_ADDRESS` and
     `GUARD_VENDOR_ADDRESSES`. Make the keys with `cast wallet new`, one per role; keep the
     recovery key offline. Owner, agent and recovery must differ.
  3. 🖐 Fund the owner (about 0.02 Sepolia ETH) and the agent (about 0.01) from a Sepolia faucet.
  4. `scripts/go-live.sh --apply --step 16`: runs `pnpm guard deploy` and stores the four
     public `GUARD_*` values in Infisical.
- **Verify.** `GUARD_ACCOUNT_ADDRESS` and `GUARD_CONTRACT_ADDRESS` set; the deploy output links
  each payment and refusal on Sepolia Etherscan.
- **Gap.** `config/deploy.yml` does not pass `GUARD_*` to the container, so the live
  `/v1/ledger` keeps `treasuryGuard: null` until it does (see [Gaps](#gaps)).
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
  4. Store `ENS_NAME=preflight.eth` in Infisical.
- **Verify.** `ENS_NAME=preflight.eth ENS_SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com PUBLIC_BASE_URL="https://$PREFLIGHT_HOSTNAME" pnpm ens:records --check`
  ends with `All 4 records on preflight.eth match the agent card.`
- **Gap.** `config/deploy.yml` does not pass `ENS_NAME`, so the live card and `X-Agent-ENS` stay
  without the name (PAN-577 AC4).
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
  wallet): store `PREFLIGHT_MAINNET_ACCOUNT_ID` and `PREFLIGHT_MAINNET_PRIVATE_KEY`. 🖐 A
  proxied Cloudflare record for `PREFLIGHT_MAINNET_HOSTNAME`, covered by the origin
  certificate. ⚙️ The script generates `MAINNET_SIGNING_PRIVATE_KEY` and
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
- **Before submitting.** 🖐 Read the signed-in Hedera prize page and paste the per-track
  qualification text into PAN-545; the deadline and video rules are already settled by the
  event schedule and the Dec 5 organizer email.
- **Why.** PAN-590, PAN-545.
- **Verify.** The dashboard shows the submission as complete.
- **Closes.** PAN-590 and PAN-545.

---

## Gaps

Found while compiling this list; each needs a decision or a small change.

- **The deploy does not pass `ENS_NAME`, `ENS_RPC_URL`, `GUARD_*`, `BOOKS_PEER_URLS` or
  `BOOKS_PUBLIC_PAYERS`.** `config/deploy.yml` lists neither, so the live card has no ENS name,
  `/v1/ledger` has no treasury guard, the address check has no ENS lookup and the books page
  shows no peer network or named payers. Both partner prizes demo from these.
- **No `.infisical.json`.** Every `infisical run --env=prod` command fails until step 1 links
  the repo.
- **No command creates the HCS topic** (step 5).
- **PAN-576 and PAN-592 hold the same purchase.** PAN-547 moved its criteria to PAN-592;
  PAN-576 was opened earlier with the same ones. Step 13 closes both.
- **Demo buyer.** PAN-543's comment makes the demo agent pay from the test buyer; PAN-591's
  `docs/deploy.md` asks for a demo key used nowhere else. Step 2 gives it its own account.
- **Label set version.** The README shows v1; `docs/submission.md` uses v2, the current
  default.
- **Done issues with live steps left.** PAN-569 (exit check: step 11), PAN-552 (steps 19–21),
  PAN-553 (step 18).
- **ENS as evidence.** No paid check calls `ensEvidence` yet (PAN-589), so the submission
  should not claim it runs live.
