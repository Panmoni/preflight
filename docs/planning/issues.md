# Issue specs — Linear export

Exported 2026-12-03 from the Linear project "Ship Preflight for ETHGlobal Agentic Markets". These are the specs each coding lane worked from. Issue descriptions were drafted with Claude (Opus 5.5) and edited by George. The state shown is as of export.

| Issue | Title | State | Created (UTC) |
|---|---|---|---|
| PAN-541 | Set up the Preflight project on the ETHGlobal dashboard | Todo | 2026-12-02 03:29 |
| PAN-542 | Stand up the Preflight VPS with Kamal behind Cloudflare | Todo | 2026-12-02 03:29 |
| PAN-543 | Create and fund the Preflight Hedera testnet accounts and keys | Todo | 2026-12-02 03:29 |
| PAN-544 | Get DeepInfra and Anthropic API keys into Preflight secrets | Todo | 2026-12-02 03:29 |
| PAN-545 | Confirm the open Agentic Markets prize rules | Todo | 2026-12-02 03:29 |
| PAN-546 | Scaffold the Preflight service with a paid x402 endpoint | Done | 2026-12-02 03:29 |
| PAN-547 | Line up Hedera-settled x402 data sellers for Preflight | Done | 2026-12-02 03:29 |
| PAN-548 | Build the Preflight token check with Quick and Standard tiers | Done | 2026-12-02 03:29 |
| PAN-549 | Build the Preflight revenue and cost ledger with an atomic spend cap | Done | 2026-12-02 03:29 |
| PAN-550 | Build the Preflight address check with behaviour rules | Done | 2026-12-02 03:29 |
| PAN-551 | Build and freeze Preflight label set v1 | Done | 2026-12-02 03:29 |
| PAN-552 | Launch Preflight on Hedera mainnet alongside testnet | Done | 2026-12-02 03:29 |
| PAN-553 | Publish the preflight-agent Agent Kit plugin to npm | Done | 2026-12-02 03:29 |
| PAN-554 | Register the Preflight on-chain identity and agent card | Done | 2026-12-02 03:29 |
| PAN-555 | Post Preflight receipts and ledger rows to HCS | Done | 2026-12-02 03:29 |
| PAN-556 | Build the Preflight adaptive runway policy | Done | 2026-12-02 03:29 |
| PAN-557 | Build the Preflight public books dashboard | Done | 2026-12-02 03:29 |
| PAN-558 | Recruit outside teams to pay for Preflight checks | Todo | 2026-12-02 03:29 |
| PAN-559 | Write the Preflight README and economic model | Done | 2026-12-02 03:29 |
| PAN-560 | Record the Preflight demo video and submit to ETHGlobal | Todo | 2026-12-02 03:29 |
| PAN-561 | Build the Preflight agent check | Done | 2026-12-02 03:29 |
| PAN-562 | Build the Preflight Deep transaction check | Done | 2026-12-02 03:29 |
| PAN-563 | Build a demo customer agent that buys Preflight checks | Done | 2026-12-02 03:29 |
| PAN-564 | Add tier 3 exploit labels and hop exposure to the Preflight label set | Done | 2026-12-02 03:29 |
| PAN-565 | Run the Preflight label-set self-benchmark | Done | 2026-12-02 03:29 |
| PAN-566 | Pick Preflight's second and third partner prizes | Done | 2026-12-02 03:29 |
| PAN-567 | Join the Hedera and ETHGlobal Discords and post for teammates and customers | Todo | 2026-12-02 22:47 |
| PAN-568 | Create the Panmoni/preflight GitHub repo at kickoff | Done | 2026-12-02 22:47 |
| PAN-569 | Deploy Preflight to its VPS with Kamal | Done | 2026-12-02 22:47 |
| PAN-570 | Document AI tool use and planning artifacts for the Preflight submission | In Progress | 2026-12-02 22:47 |
| PAN-571 | Give Preflight an ENS name and use ENS as a risk signal | Done | 2026-12-03 17:30 |
| PAN-572 | Guard Preflight's spending wallet with a Bloxchain governed account | In Progress | 2026-12-03 17:30 |
| PAN-573 | Reconcile unknown x402 settle outcomes against the mirror node | Done | 2026-12-03 17:54 |
| PAN-574 | Register Preflight on testnet and list it in an agent directory | In Progress | 2026-12-03 18:41 |
| PAN-575 | Wire the hourly spend cap and cost rows into every Preflight outbound spend | Done | 2026-12-03 18:46 |
| PAN-576 | Make the first booked x402 purchase from the Preflight agent account | Todo | 2026-12-03 19:27 |
| PAN-577 | Register preflight.eth on Sepolia and set its text records | Backlog | 2026-12-03 19:42 |
| PAN-578 | Fill the Preflight README's live facts and label-set values before submission | Backlog | 2026-12-03 19:53 |
| PAN-579 | Book HCS fees as ledger cost rows and refuse a reused HCS key | Done | 2026-12-03 20:03 |
| PAN-580 | Verify the settle transaction before booking Preflight revenue | Done | 2026-12-03 20:24 |
| PAN-581 | Refuse an HCS key that is the agent's paying key | Done | 2026-12-03 20:39 |
| PAN-582 | Confirm the live facilitators' settle transaction format and show unsure payments | Done | 2026-12-03 20:52 |
| PAN-583 | Add check_tx to the Preflight Agent Kit plugin | Done | 2026-12-03 20:53 |
| PAN-584 | Pin the live facilitators' settle format and run the booked-payment check on each live database | Backlog | 2026-12-03 21:13 |
| PAN-585 | Refuse a response-signing key that is the agent's paying key | Done | 2026-12-03 21:14 |
| PAN-586 | Refuse demo-instance keys that are the main agent's paying key | Done | 2026-12-03 21:31 |
| PAN-587 | Check a demo's keys against the main agent on the main agent's network | Backlog | 2026-12-03 21:51 |

## PAN-541 — Set up the Preflight project on the ETHGlobal dashboard

State: Todo · Priority: Urgent · Created: 2026-12-02 03:29 UTC

Dashboard steps only George can do.

## Acceptance criteria

- [ ] "Building from Scratch" selected (permanent; keeps Most Profitable Agent eligibility)
- [ ] Project created: name **Preflight**, category AI/Agents (else Security or DeFi), emoji ✈️, tagline "The check agents run before they pay."
- [ ] Builder and Pioneer pack mints tried
- [ ] Hacker Pack perks read; useful faucets and credits noted in a comment here

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-542 — Stand up the Preflight VPS with Kamal behind Cloudflare

State: Todo · Priority: Urgent · Created: 2026-12-02 03:29 UTC · Blocks: PAN-569

A new small dedicated VPS, isolated from [redacted host] and the other hosts, because the agent holds a hot spending key. Server setup only: **no Preflight project code before hacking starts** (From Scratch rule). The Kamal config lives in the Preflight repo and is written after kickoff in the deploy issue.

## Acceptance criteria

- [ ] Smallest tier, Ubuntu LTS, 1–2 vCPU, 2–4 GB RAM
- [ ] Hardened: unattended-upgrades, UFW, fail2ban, SSH keys only, no root login
- [ ] Docker installed and reachable for Kamal; Cloudflare DNS record; origin locked to Cloudflare IPs
- [ ] Daily off-box backup of the data directory configured
- [ ] Monthly cost noted (it becomes a pro-rated off-chain ledger row)

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-543 — Create and fund the Preflight Hedera testnet accounts and keys

State: Todo · Priority: Urgent · Created: 2026-12-02 03:29 UTC · Blocks: PAN-546, PAN-547, PAN-569, PAN-574, PAN-576, PAN-584

## Acceptance criteria

- [ ] Agent account and a test buyer account on testnet, both funded with testnet HBAR (portal or faucet API)
- [ ] USDC (`0.0.429274`) associated with both, then funded from [faucet.circle.com](<http://faucet.circle.com>) (1 request per 24h)
- [ ] Three separate keys generated: paying key, response-signing key, HCS topic submit key
- [ ] Keys stored in the secrets manager, never in the repo or the image
- [ ] The test buyer is labelled builder-controlled; its payments never count as outside revenue

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-544 — Get DeepInfra and Anthropic API keys into Preflight secrets

State: Todo · Priority: High · Created: 2026-12-02 03:29 UTC · Blocks: PAN-548

## Acceptance criteria

- [ ] DeepInfra account and token; `deepseek-ai/DeepSeek-V4.1-Flash` answers a JSON-mode test call
- [ ] Anthropic API key for the Claude Haiku 5.5 fallback
- [ ] Both stored in the secrets manager under agreed names

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-545 — Confirm the open Agentic Markets prize rules

State: Todo · Priority: Urgent · Created: 2026-12-02 03:29 UTC · Blocks: PAN-560, PAN-563, PAN-566

The info page (pasted Dec 2) answered most of this. What it settled:

* Submission deadline: **Sunday Dec 6, 12:00 EST**
* Partner prizes: up to 3; a partner's several tracks count as one, so both Hedera tracks cost one slot
* Video: 2–4 minutes

## Acceptance criteria

- [ ] Confirm in the Hedera or ETHGlobal Discord that Dec 6 12:00 EST is the real close (the event runs Dec 3–10)
- [ ] Confirm the exact moment hacking starts (From Scratch: no code before it)
- [ ] Hedera prize page read signed in: per-track amounts and qualification text pasted into a comment here
- [ ] Uniswap, ENS, Tachi and ParticleCS prize rules noted for the partner-prize pick
- [ ] What counts as the ledger's demo period

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-546 — Scaffold the Preflight service with a paid x402 endpoint

State: Done · Priority: Urgent · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-543, PAN-568 · Blocks: PAN-548, PAN-549, PAN-554, PAN-569

Day 1, first lane after the repo exists. Covers R1 and the skeleton of R2. Deploying to the VPS is its own issue.

## Acceptance criteria

- [ ] TypeScript, Node, Express service in the Panmoni/preflight repo; small commits, no single large commit
- [ ] x402 via `@x402/core` + `@x402/express` + `@x402/hedera` (2.33.0), testnet via `x402.org/facilitator`, Blocky402 testnet as backup
- [ ] SQLite schema: `ledger`, `consumed_payments` (unique on payment tx ID), `hcs_outbox`, `spend_cap`, `verdict_cache`
- [ ] Payment flow: verify → claim payment ID → work → settle → respond. A replayed payment returns the cached result and does no new work
- [ ] Rate limits per IP before the 402 and per payer after it
- [ ] One paid stub endpoint runs locally against testnet
- [ ] Smoke script makes one paid testnet call end to end
- [ ] Exit: a paid call shows on HashScan

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-547 — Line up Hedera-settled x402 data sellers for Preflight

State: Done · Priority: Urgent · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-543

R4 is a hard prize requirement, and no Hedera-settled data seller is confirmed live (hbar402 is deployed but returned an endless 308 redirect on Dec 2).

## Acceptance criteria

- [ ] Test hbar402, h402 (LLM behind a Hedera x402 paywall) and the x402-on-Hedera bounty winners; ask in the Hedera Discord for other teams' services
- [ ] Two or more sellers confirmed callable, with a fallback order
- [ ] First x402 purchase made from the agent's own account, visible on HashScan
- [ ] The purchase is a cost row in the ledger
- [ ] No circular swaps: every purchase buys data the checks actually use

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-548 — Build the Preflight token check with Quick and Standard tiers

State: Done · Priority: Urgent · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-544, PAN-546 · Blocks: PAN-550, PAN-552, PAN-553, PAN-558, PAN-559, PAN-562

Day 2. Covers R2 and R3 for tokens; the strongest sales hook.

## Acceptance criteria

- [ ] Mirror-node rules: admin, freeze, wipe, supply, pause and KYC keys; fixed and fractional custom fees; top-holder concentration; token age
- [ ] Rules engine is pure functions with unit tests
- [ ] Response: verdict, score, confidence, reasons, evidence links, checkId, label-set version, signature from the signing key
- [ ] Standard tier: DeepSeek V4.1 Flash JSON reasons; Haiku 5.5 fallback; after two parse failures, rules-only reasons with `llm: unavailable`
- [ ] Both LLMs down: no settle, 503 with the Quick result offered at the Quick price
- [ ] Says "no evidence of risk", never "safe"
- [ ] Token counts measured; prices tuned from the break-even model
- [ ] Exit: announced in the Hedera Discord with a copy-paste snippet

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-549 — Build the Preflight revenue and cost ledger with an atomic spend cap

State: Done · Priority: Urgent · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-546 · Blocks: PAN-552, PAN-555, PAN-556, PAN-557, PAN-559

Covers R5 and R25.

## Acceptance criteria

- [ ] Row fields: timestamp, direction, counterparty, amount, asset, USD value, purpose, evidence
- [ ] On-chain rows link to HashScan; off-chain rows (inference, hosting) carry token counts and request ID, or the invoice line
- [ ] Four row kinds kept apart: outside revenue, builder-controlled revenue (shown, never counted), costs, internal top-ups
- [ ] Hosting cost pro-rated per day
- [ ] `GET /v1/ledger` serves it
- [ ] Hourly spend cap is atomic: `UPDATE spend_cap SET remaining = remaining - cost WHERE remaining >= cost`; zero rows updated means refuse loudly
- [ ] Concurrent-spend test proves the cap cannot be overrun

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-550 — Build the Preflight address check with behaviour rules

State: Done · Priority: High · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-548 · Blocks: PAN-551

Covers R2 and R3 for addresses.

## Acceptance criteria

- [ ] Rules: account age, key structure, recent activity, contract or not, past Preflight verdicts
- [ ] Label-set hooks ready for tiers (wired in the label-set issue)
- [ ] Quick and Standard tiers, same response shape and failure handling as the token check
- [ ] Unit tests on the rules

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-551 — Build and freeze Preflight label set v1

State: Done · Priority: High · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-550 · Blocks: PAN-564, PAN-565, PAN-578

Covers R20 and R21.

## Acceptance criteria

- [ ] `build-set` script runs offline from saved snapshots to the same SHA-256
- [ ] OFAC SDN XML validated, published record count checked against the parsed count; Digital Currency Address entries matched against Hedera EVM aliases; count recorded, zero included
- [ ] UK Sanctions List addresses extracted by regex
- [ ] Named-issuer HTS freezes and KYC revocations from the mirror node (tier 2)
- [ ] Must-pass accounts (tier 4) with sources in the set's README
- [ ] `set.csv` columns: address, label, category, tier, source, source_url, source_date, onchain_verified
- [ ] v1 frozen; hash posted to HCS
- [ ] Address verdicts: tier 1–3 block, tier 5 warn, tier 4 allow; every flag returns tier, label, source and version
- [ ] Daily check of OFAC recent actions through Dec 9; any listing cuts a new version

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-552 — Launch Preflight on Hedera mainnet alongside testnet

State: Done · Priority: High · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-548, PAN-549 · Blocks: PAN-578

Covers R17. Real revenue is an extra-points item and likely the strongest signal for healthy books.

## Acceptance criteria

- [ ] Mainnet agent account with its own keys and a small float; mainnet USDC `0.0.456858` associated
- [ ] Blocky402 (`api.blocky402.com`) as the mainnet facilitator
- [ ] Quick and Standard live on mainnet; testnet stays up for free integration
- [ ] Ledger tags each row with its network
- [ ] Spend cap and alerts active before the float is funded
- [ ] Exit: one outside mainnet payment on HashScan

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-553 — Publish the preflight-agent Agent Kit plugin to npm

State: Done · Priority: High · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-548 · Blocks: PAN-563, PAN-578

Covers R9. Integration is the revenue funnel.

## Acceptance criteria

- [ ] Package `preflight-agent` for `@hashgraph/hedera-agent-kit` v4: exports `{ name, version, description, tools(context) }`
- [ ] Tools `check_token` and `check_address` (and `check_agent` once that check exists); each makes the paid x402 call from the caller's account
- [ ] Plain `fetch` wrapper for teams that don't use the kit
- [ ] README opens with a three-line snippet and the faucet links
- [ ] Exit: a fresh project integrates in under 10 minutes

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-554 — Register the Preflight on-chain identity and agent card

State: Done · Priority: Medium · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-546 · Blocks: PAN-561

Covers R12 and R13.

## Acceptance criteria

- [ ] ERC-8004 registration on Hedera testnet (IdentityRegistry `0x8004A818BFB912233c491871b3d84c89A494BD9e`): `pnpm identity:register`, dry run verified against the live registry. The `--send` run moved to PAN-574, because it needs the funded owner key and the deployed URL
- [ ] HCS-14 UAID for the mainnet agent (ERC-8004 has no Hedera mainnet deployment), derived to match `@hashgraphonline/standards-sdk` `createUaid` and pinned to its test vectors. The SDK itself pulls \~1.1 GB, so it is not a dependency
- [ ] `/.well-known/agent-card.json` lists endpoints, prices, networks and the signing key
- [ ] Identity returned in every response
- [ ] ~~Listed in at least one agent directory~~ moved to PAN-574

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-555 — Post Preflight receipts and ledger rows to HCS

State: Done · Priority: Medium · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-549 · Blocks: PAN-578

Covers R10.

## Acceptance criteria

- [ ] Merkle root of pending check hashes posted every 10 minutes or 50 checks, whichever comes first; nothing posted when nothing is pending
- [ ] Each response carries its Merkle proof and HCS sequence number once its batch posts
- [ ] Ledger rows posted to the public topic
- [ ] Persistent outbox with `hcs_posted` flag and retry count; drained first each cycle; alert after 5 failures; gap notice once HCS recovers
- [ ] A verify script checks one receipt against the topic

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-556 — Build the Preflight adaptive runway policy

State: Done · Priority: Medium · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-549

Covers R11.

## Acceptance criteria

- [ ] Runway = balance ÷ trailing 24h net burn; net burn ≤ 0 means unlimited runway (Healthy)
- [ ] Modes with hysteresis: Healthy enter >16d / leave <14d; Lean 3–14d; Survival enter <3d / leave >4d; Hibernate below 1 day of fixed costs / leave above 2 days
- [ ] A mode holds 15 minutes before it changes again
- [ ] Demand pricing raises prices above a requests-per-minute threshold and falls back afterwards
- [ ] Every mode and price change posted to HCS
- [ ] Demo runs on a separate instance and account; the real agent is never drained

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-557 — Build the Preflight public books dashboard

State: Done · Priority: Medium · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-549

Covers R15.

## Acceptance criteria

- [ ] Revenue, cost, net and runway over the demo period, split testnet and mainnet
- [ ] Outside revenue shown apart from builder-controlled rows
- [ ] Recent checks and paying agents (with permission)
- [ ] Pending HCS posts visible

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-558 — Recruit outside teams to pay for Preflight checks

State: Todo · Priority: Urgent · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-548

Covers R6, the requirement that decides the prize. Runs from the first live endpoint (Dec 3) to submission (Dec 6).

## Acceptance criteria

- [ ] "Live" post on Dec 3 or 4 in the Hedera Discord, ETHGlobal Discord and X, with the snippet
- [ ] "N agents paying, now on mainnet" post on Dec 5
- [ ] Pitch: integrating earns *them* extra points (guardrails, paying for data via x402)
- [ ] Teams pointed to the Circle and Hedera faucets; no testnet USDC sent from George to any team
- [ ] Integrating teams helped in their channels
- [ ] Target: three or more outside paying agents by submission
- [ ] Permission recorded for each agent listed on the dashboard

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-559 — Write the Preflight README and economic model

State: Done · Priority: High · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-548, PAN-549 · Blocks: PAN-560

Covers R7.

## Acceptance criteria

- [ ] First screen: one-line pitch, the integration snippet, and how Preflight differs from `preflight-x402` and `@paystage/preflight`
- [ ] Setup, architecture diagram, economic model with the break-even, label-set method, ledger and HCS topic links
- [ ] Account IDs (testnet and mainnet), identity, directory listing, npm link
- [ ] Label-set version, SHA-256, counts per tier

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-560 — Record the Preflight demo video and submit to ETHGlobal

State: Todo · Priority: Urgent · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-545, PAN-559, PAN-570, PAN-578

Covers R8 and the submission. Closes **Sun Dec 6, 12:00 EST**; feature freeze end of Dec 5; aim to submit by 09:00 EST.

## Acceptance criteria

- [ ] Video 2–4 minutes, ≥720p, George's own voice (no AI voiceover, no music-with-text), not sped up, screen-recorded (not a phone)
- [ ] Intro under 20 seconds; slides at most 4 bullets
- [ ] Script: outside payment, agent spends, books, adapts on a separate demo instance, integrate
- [ ] Ledger export with HashScan links and off-chain evidence; outside revenue total and net profit
- [ ] Submission option: Finalist and Partner Prizes
- [ ] Partner prizes (max 3): Hedera (both Most Profitable and Smartest DeFi tracks, one slot) plus the picks from the partner-prize issue, each with its integration explanation and feedback
- [ ] A 4-minute live demo plus 3-minute Q&A prepared in case Preflight makes the finals

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-561 — Build the Preflight agent check

State: Done · Priority: Low · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-554

Could, R14.

## Acceptance criteria

- [ ] `/v1/check/agent`: ERC-8004 or HCS-14 identity resolves; registry presence
- [ ] Standard: ERC-8004 reputation feedback; paid jobs settled
- [ ] `check_agent` added to the plugin

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-562 — Build the Preflight Deep transaction check

State: Done · Priority: Low · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-548

Could, R16.

## Acceptance criteria

- [ ] `/v1/check/tx` decodes unsigned transaction bytes (Agent Kit `RETURN_BYTES` output)
- [ ] Checks amounts against the account's history; flags allowance grants and key changes
- [ ] LLM plain-language explanation; Deep price

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-563 — Build a demo customer agent that buys Preflight checks

State: Done · Priority: Medium · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-545, PAN-553

R18, promoted from Could: a partner's several tracks count as one partner prize, so entering Smartest DeFi Agent too costs no extra slot.

## Acceptance criteria

- [ ] A small DeFi agent that runs a Preflight check before each trade and refuses on `block`
- [ ] It pays for its checks via x402 (the Smartest DeFi Agent extra-points item)
- [ ] Its payments are builder-controlled and never counted as Preflight's outside revenue
- [ ] Lives in the same repo under its own folder

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-564 — Add tier 3 exploit labels and hop exposure to the Preflight label set

State: Done · Priority: Low · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-551

Could, R23 and R24. First to cut.

## Acceptance criteria

- [ ] Tier 3: Hedera exploits and scams from public reports, each confirmed on the mirror node
- [ ] Tier 5: 1–2 hops from tier 1–3, skipping transfers under $100, stopping at exchanges, DEXs and bridges; tx-ID path stored
- [ ] Cut as a new label-set version

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-565 — Run the Preflight label-set self-benchmark

State: Done · Priority: Low · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-551

Could, R22.

## Acceptance criteria

- [ ] Share of tier 1–3 addresses caught; false alerts on tier 4
- [ ] 95% lower bound n ÷ (n + 3.84); groups under 30 marked too small to judge
- [ ] Results in the README

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-566 — Pick Preflight's second and third partner prizes

State: Done · Priority: High · Created: 2026-12-02 03:29 UTC · Blocked by: PAN-545

Up to 3 partner prizes per submission; Hedera takes one slot for both its tracks. Two slots are left: Uniswap ($5,000), ENS ($5,000), Tachi ($1,750) and ParticleCS ($1,750). Pick early, because each needs a real integration before the Dec 5 freeze.

## Acceptance criteria

- [ ] Each sponsor's prize rules read (from the confirm-rules issue)
- [ ] Cost in hours and fit noted for each (for example an ENS name and text records for the agent card; Tachi or ParticleCS if they fit agent payments)
- [ ] Decision recorded here; a build issue filed for each pick

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-567 — Join the Hedera and ETHGlobal Discords and post for teammates and customers

State: Todo · Priority: Urgent · Created: 2026-12-02 22:47 UTC

Two goals: grow the team (up to 5 members allowed) and find agents and teams who will pay for Preflight checks.

## Acceptance criteria

- [ ] Joined the Hedera Discord and the ETHGlobal Agentic Markets Discord; X account ready
- [ ] Team post: what Preflight is, what help is wanted (a DeFi agent builder, a frontend or video hand), solo-friendly async
- [ ] Customer post: "building the check agents run before they pay"; ask which teams are building agents that pay strangers, and offer early access with faucet links
- [ ] Replies tracked in a comment here: candidate teammates and candidate customer teams
- [ ] Anyone who joins is added on the ETHGlobal dashboard Team page

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-568 — Create the Panmoni/preflight GitHub repo at kickoff

State: Done · Priority: Urgent · Created: 2026-12-02 22:47 UTC · Blocks: PAN-546

From Scratch: the repo starts after hacking starts. HQ does this before launching lanes.

## Acceptance criteria

- [ ] Public repo Panmoni/preflight, MIT licence, created after the official start
- [ ] First commit: README stub, `.gitignore`, licence
- [ ] Second commit: `docs/planning/` with the plan, labelled as pre-event planning (spec-driven rule: planning artifacts must be included)
- [ ] Cloned at `preflight/` so lanes can work in worktrees
- [ ] No large single commits from here on

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-569 — Deploy Preflight to its VPS with Kamal

State: Done · Priority: Urgent · Created: 2026-12-02 22:47 UTC · Blocked by: PAN-542, PAN-543, PAN-546 · Blocks: PAN-574

## Acceptance criteria

- [X] `config/deploy.yml` in the repo; secrets from the secrets manager, never in the image or repo
- [X] HTTPS behind Cloudflare on the public hostname; health endpoint
- [X] Balance alert below one day of costs
- [ ] Exit: a paid testnet call to the live box shows on HashScan

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-570 — Document AI tool use and planning artifacts for the Preflight submission

State: In Progress · Priority: High · Created: 2026-12-02 22:47 UTC · Blocks: PAN-560

The info page requires AI attribution, and partner prizes can be refused if a project relies entirely on AI without meaningful team contributions.

## Acceptance criteria

- [ ] `AI_USAGE.md`: tools used (Claude Code, DeepSeek in the product), which files and assets were generated or assisted, and how
- [ ] George's own contributions stated plainly: product design, architecture and pricing decisions, prize strategy, manual testing and the fixes it drove
- [ ] Planning artifacts included: the plan, issue specs (export of the Linear project), and lane prompts
- [ ] README section separating new work from reused libraries and starter kits

Plan: `docs/planning/Preflight — Plan & Requirements.md`

## PAN-571 — Give Preflight an ENS name and use ENS as a risk signal

State: Done · Priority: High · Created: 2026-12-03 17:30 UTC

Build issue for the ENS partner prize ($5,000), picked in PAN-566. Covers R19. Estimate 4–6 h.

ENS gives Preflight a name that points at its agent card, and gives every check one more piece of evidence: whether the counterparty has an ENS name that resolves both ways.

## Acceptance criteria

- [ ] Signed-in ENS prize page on [ethglobal.com](<http://ethglobal.com>) read; if it names a track (for example ENSv2 or Namechain), the deploy target follows it
- [ ] A `preflight` ENS name registered (Sepolia; mainnet if cheap); the key comes from env, never committed
- [ ] Text records set: `url`, the agent card URL (`/.well-known/agent-card.json`), the x402 endpoint, and an ENSIP-25 record pointing at Preflight's ERC-8004 entry on Hedera testnet
- [ ] Address check resolves and reverse-resolves the counterparty's EVM address and cites the result as evidence in the verdict (no name is neutral, never a flag by itself)
- [ ] ENS name shown in the README and the agent card
- [ ] ENS integration notes and feedback drafted for the submission form

## Notes

* ENS lives on Ethereum L1 / Sepolia; no Hedera deploy needed. An RPC URL goes in `.env.example`.
* ENS talk: Fri Dec 4 10:00 COT — adjust after it if needed.
* The ENSIP-25 record needs the ERC-8004 registration from PAN-554; set the other records first.
* Research and options: comments on PAN-566.

## PAN-572 — Guard Preflight's spending wallet with a Bloxchain governed account

State: In Progress · Priority: High · Created: 2026-12-03 17:30 UTC

Build issue for the ParticleCS partner prize ($1,750), picked in PAN-566. Covers R27. Estimate 6–10 h plus a 1 h spike.

Preflight's spending wallet pays for inference and data. Putting it behind a Bloxchain AccountBlox means the agent can't drain its own treasury: it can only pay listed vendors, up to a daily cap, and withdrawals wait on a timelock.

## Acceptance criteria

- [ ] Signed-in ParticleCS prize page on [ethglobal.com](<http://ethglobal.com>) read; any required chain or feature noted
- [ ] Spike (1 h, Dec 3): deploy AccountBlox to Hedera testnet EVM (chain 296) with `@bloxchain/sdk` + viem. If it fails, use Sepolia instead, unless the rules require Hedera
- [ ] Spending wallet runs through the AccountBlox: vendor allowlist, per-day cap, timelock on withdrawals
- [ ] A test (or scripted demo) shows a payment to a non-listed address, and a payment over the cap, both refused on-chain
- [ ] Guard status shown in the public books and the demo ("the agent can't drain its own treasury")
- [ ] ParticleCS integration notes and feedback drafted for the submission form

## Notes

* The on-chain guard sits next to the app-level atomic spend cap in PAN-549; it doesn't replace it.
* Keys come from env only (PAN-543 owns the Hedera testnet keys); name every new variable in `.env.example`.
* ParticleCS talk: Fri Dec 4 11:00 COT, "Don't Hand Agents the Master Key".
* Research and options: comments on PAN-566.

## PAN-573 — Reconcile unknown x402 settle outcomes against the mirror node

State: Done · Priority: Medium · Created: 2026-12-03 17:54 UTC

Some paid checks end with the buyer charged and Preflight unsure. Two cases:

* A facilitator timeout, or a "broadcast but receipt unknown" response, marks a payment `settle_failed`. The transaction may still have landed.
* A crash between the facilitator settling and the row update leaves a payment in `worked`.

Either way the buyer may be charged with no result returned, and a replay is refused.

PAN-546 now keeps the result and any broadcast transaction ID on those rows (`consumed_payments.settle_tx`, `settle_response_json`). Nothing yet checks them against the chain.

## Acceptance criteria

- [ ] A sweep finds `settle_failed` rows that have a `settle_tx`, and `worked` or `claimed` rows older than the x402 timeout (300 s)
- [ ] For each, it reads the transaction on the mirror node. A success moves the row to `settled` (with a `payment_events` row); a confirmed failure moves it to `released` or leaves it `settle_failed`, with the evidence recorded
- [ ] A settled-on-reconcile payment then serves its stored result to a byte-identical replay, as it does today
- [ ] The sweep runs on boot and on a timer, and logs one JSON line per row it changes

Proposed default: a `settled` move made by reconciliation also writes the revenue ledger row, once PAN-549's ledger writer exists.

## PAN-574 — Register Preflight on testnet and list it in an agent directory

State: In Progress · Priority: High · Created: 2026-12-03 18:41 UTC · Blocked by: PAN-543, PAN-569 · Blocks: PAN-578

Covers the last part of R13: "Listed in at least one agent directory".

The ERC-8004 registration alone will not list Preflight. HOL's Registry Broker ([hol.org/registry](<http://hol.org/registry>)) indexes ERC-8004 agents on mainnet chains such as Ethereum, Base and BNB, but showed no Hedera-testnet entries on Dec 3. Registering directly with the broker costs credits, which are bought with HBAR.

**Proposed default (George confirms):** register Preflight with the HOL Registry Broker through `registerAgent` in `@hashgraphonline/standards-sdk`, pointing at the live agent card. Run the script from a scratch directory rather than adding the SDK to the repo: the SDK pulls about 1.1 GB, react-native included.

## Acceptance criteria

- [ ] Preflight's card is live at `https://<host>/.well-known/agent-card.json` (needs the deploy)
- [ ] Registered in the ERC-8004 IdentityRegistry on testnet (`pnpm identity:register --send`) and `ERC8004_AGENT_ID` set
- [ ] Listed in the HOL Registry Broker, or in another directory if HOL's credit cost rules it out
- [ ] The listing link is added to the submission checklist

**Agent notes**

* HOL API base: `https://hol.org/registry/api/v1`. `POST /register/quote` returns the credit cost; `registerAgent` can auto top up with HBAR from an account and key.
* Search the erc-8004 registry with `GET /search?registry=erc-8004&q=...`. On Dec 3 none of its 69k entries were on chain 296.

## PAN-575 — Wire the hourly spend cap and cost rows into every Preflight outbound spend

State: Done · Priority: High · Created: 2026-12-03 18:46 UTC

PAN-549 built the atomic hourly spend cap (`createSpendCap(db, cap).debit(costUsdMicro, purpose)`) and the cost ledger (`recordLedgerRow`), but no outbound spend path existed yet. So nothing calls `debit()` today.

Every path that spends money must reserve the cost on the cap before paying, then write its cost row.

## Acceptance criteria

- [ ] Each LLM inference call (Standard and Deep checks) debits the cap with its worst-case cost before the call. A `SpendCapExceeded` refusal falls back as the plan says (Quick result at the Quick price), never paying anyway.
- [ ] Each x402 data purchase debits the cap before it signs the payment.
- [ ] Each spend writes a `cost` ledger row: inference with `{provider, requestId, inputTokens, outputTokens}` evidence; x402 purchases with their Hedera transaction ID.
- [ ] One shared spend cap instance per process, built from `config.spendCapUsdMicroPerHour`.
- [ ] A test proves a refused debit makes no outbound call.

**Agent notes**

Module: `src/spendCap.ts` (`SpendCapExceeded`, `debit`, `status`). Ledger: `src/ledger.ts` (`recordLedgerRow`, `LedgerEntry`, `UsageEvidence`). A debit is never refunded; a failed purchase still counts toward the hour.

## PAN-576 — Make the first booked x402 purchase from the Preflight agent account

State: Todo · Priority: Urgent · Created: 2026-12-03 19:27 UTC · Blocked by: PAN-543

R4 needs one x402 data purchase paid from the agent's own Hedera account, visible on HashScan and booked as a cost row. PAN-547 built the buyer and `pnpm buy`. The purchase itself waits on a funded agent account (PAN-543).

## Acceptance criteria

- [ ] The agent account (`PREFLIGHT_ACCOUNT_ID`) holds testnet USDC (`0.0.429274`, associated) and a little HBAR
- [ ] `pnpm buy` exits 0 and prints a HashScan link to a SUCCESS transaction
- [ ] `GET /v1/ledger` shows the purchase as a `cost` row with that transaction
- [ ] The HashScan link is added to the submission's R4 evidence

## How

On the VPS, or locally against the same `DATABASE_PATH` the service uses, with `PREFLIGHT_ACCOUNT_ID` and `PREFLIGHT_PRIVATE_KEY` set:

```sh
pnpm buy                 # hbar402 token-snapshot of testnet USDC, $0.003
```

A dry run with a throwaway key on Dec 3 reached hbar402's facilitator, which refused the bogus signature (`invalid_exact_hedera_payload_signature_invalid`). The request shape is right; only a funded key is missing.

**Agent notes**

* Seller docs and fallback order: `docs/sellers.md`.
* A non-zero exit prints the signed transaction ID. Look it up on HashScan before retrying: a timeout can still settle.
* Unbooked outcomes log `x402_purchase_unbooked` with the transaction ID.

## PAN-577 — Register preflight.eth on Sepolia and set its text records

State: Backlog · Priority: High · Created: 2026-12-03 19:42 UTC

Does: registers `preflight.eth` on Sepolia (ENSv2) with your own wallet and sets its four text records, so the name points at the live agent card and the ERC-8004 entry.
Why: the last step of the ENS integration; the code, the records and the check script are on main.
Risk: a wrong record points judges at a dead URL; `pnpm ens:records --check` catches it. Nothing touches mainnet or Preflight's funds.
Undo: edit or clear the records in the ENS app; the name expires on its own.

## Steps

1. Read the signed-in ENS prize page on [ethglobal.com](<http://ethglobal.com>). If it names a track other than ENSv2 on Sepolia, stop here and comment.
2. Once the service is live at its public https origin and `ERC8004_AGENT_ID` is set, run `pnpm ens:records` with the service's env. It prints each record key and value.
3. In [https://sepolia.app.ens.domains](<https://sepolia.app.ens.domains>), register `preflight` (`preflight.eth` was free on Dec 3). ENSv2 pays in Sepolia MockUSDC, not ETH. Then open Records > Edit and add each printed record.
4. Set `ENS_NAME=preflight.eth` in the service env.

Expect: `ENS_SEPOLIA_RPC_URL=<a Sepolia RPC> pnpm ens:records --check` ends with `All 4 records on preflight.eth match the agent card.`

## Acceptance criteria

- [ ] Prize page read; the track matches ENSv2 on Sepolia
- [ ] `preflight.eth` registered on Sepolia
- [ ] `pnpm ens:records --check` passes with all 4 records
- [ ] `ENS_NAME` set in the service env, so the card and `X-Agent-ENS` show the name

## PAN-578 — Fill the Preflight README's live facts and label-set values before submission

State: Backlog · Priority: High · Created: 2026-12-03 19:53 UTC · Blocked by: PAN-551, PAN-552, PAN-553, PAN-555, PAN-574 · Blocks: PAN-560

The README now has a **Live** table and a **Label set** values table. Every row that depends on something not yet live says "Pending" and names what produces it. Replace each "Pending" with the real value once it exists.

## Acceptance criteria

- [ ] Agent account IDs, testnet and mainnet, each linked to HashScan
- [ ] Service URL and `<service>/v1/ledger` link
- [ ] HCS topic ID (`HCS_TOPIC_ID`), linked to HashScan
- [ ] ERC-8004 agent ID (testnet) and HCS-14 UAID (mainnet)
- [ ] HOL directory listing link (`pnpm directory:register --send` prints it)
- [ ] `preflight.eth` marked registered, once it resolves
- [ ] npm link marked published
- [ ] Label set v1: version, SHA-256 of `set.csv`, the HCS message holding the hash, and counts per tier
- [ ] Re-check the economic model's VPS line against the real `HOSTING_USD_PER_MONTH`, and the Standard token estimate against the `llm_usage` log lines

**Agent notes**

Rows to edit: README.md, sections `## Live` and the second table under `## Label set`. The economic model's break-even assumes a $6/month VPS and 3,000 in / 400 out tokens per Standard call; recompute the break-even table if either moves.

## PAN-579 — Book HCS fees as ledger cost rows and refuse a reused HCS key

State: Done · Priority: Medium · Created: 2026-12-03 20:03 UTC

Every HCS post spends HBAR, and the spend cap is debited for it. No ledger row is written, though, so the public books overstate net.

Two gaps to close:

1. **Book the fees.** Write one aggregated `cost` row for each closed UTC day. Give it the dedupe key `hcs-fees:<day>`, and put the message count and the first and last transaction IDs in its evidence. Follow the `accrueHosting` pattern. A row per post would loop: each ledger row queues another HCS message through the `ledger_to_hcs` trigger.
2. **Keep the keys separate.** At boot, refuse to start when the public key behind `HCS_OPERATOR_KEY` or `HCS_SUBMIT_KEY` matches the response-signing key. The plan requires paying, signing and HCS keys to be distinct. The config check today compares account IDs only.

Found by the money-path review of PAN-555.

## PAN-580 — Verify the settle transaction before booking Preflight revenue

State: Done · Priority: High · Created: 2026-12-03 20:24 UTC

Preflight books an x402 payment as revenue on the facilitator's `success` answer alone. On mainnet that answer comes from Blocky402 and the money is real.

## Problem

`src/payments.ts` takes `ctx.result.transaction` from the facilitator's settle response and books it as the ledger row's `tx_id` (`src/app.ts` `recordRevenue`). Nothing checks that this is the payment's own transaction (`paymentId`), or that `payTo` received the amount. A wrong or faulty facilitator answer would book a `revenue_external` row with no transfer behind it, or link HashScan to another transaction. The row is then published to HCS for good. The buyer side already compares the transaction ID (`src/buyer.ts`).

## Acceptance criteria

- [ ] Revenue is booked only when the settle transaction equals the payment's transaction ID; a mismatch is logged loudly and not booked as revenue
- [ ] A test covers a facilitator answering success with a different transaction ID
- [ ] Decide (default: no) whether to also confirm the transfer on the mirror node before booking

Found by the PAN-552 money-path review (Filter 3). Pre-existing behaviour, not introduced by PAN-552.

## PAN-581 — Refuse an HCS key that is the agent's paying key

State: Done · Priority: Medium · Created: 2026-12-03 20:39 UTC

The plan requires three separate keys: the paying key (holds the float), the response-signing key, and the HCS key. PAN-579 refuses an HCS key that is the signing key. Nothing refuses an `HCS_OPERATOR_KEY` or `HCS_SUBMIT_KEY` that is the paying key.

The service never loads the paying key; only `scripts/buy.ts` and `scripts/associate-usdc.ts` read `PREFLIGHT_PRIVATE_KEY`. The config check compares account IDs only, and one key can control two accounts. If the paying key is reused as an HCS key, it sits on the VPS, and one server compromise drains the float.

**Proposed default:** at boot, read the key of `PREFLIGHT_ACCOUNT_ID` from the mirror node. Refuse to start when either HCS public key matches it. Add the same refusal to the two scripts that load `PREFLIGHT_PRIVATE_KEY`. If the mirror node is down at boot, log the skipped check loudly and start.

Found by the money-path review of PAN-579.

## PAN-582 — Confirm the live facilitators' settle transaction format and show unsure payments

State: Done · Priority: Medium · Created: 2026-12-03 20:52 UTC

Preflight now books x402 revenue only when the facilitator's settle names the payment's own transaction. It compares the IDs in SDK form (`0.0.x@s.n`) and mirror-node form (`0.0.x-s-n`). Any other answer fails the settle closed and leaves the payment for the reconcile sweep.

Two gaps remain from the PAN-580 review.

## Problem

1. **The live facilitators' format is unproven.** Only the `@x402/hedera` library path is known to return the payer's SDK-form ID. If [x402.org](<http://x402.org>) (testnet) or Blocky402 (mainnet) returns another form, every honest payment fails closed. Each one gets a 402, its revenue waits for reconcile, and it adds nothing to the adaptive-pricing demand signal.
2. **Unsure payments are invisible on the books.** `unbookedPayments` counts only settled rows with no ledger row. Rows in `settle_failed` waiting on reconcile show in logs and `payment_events` only. `/v1/ledger` and `/v1/books` can read clean while revenue is understated.

## Acceptance criteria

- [ ] One real settle response from each configured facilitator is captured on testnet, and its `transaction` string is pinned as a `txKey` test fixture
- [ ] `/v1/ledger` shows a count of unsure payments (`settle_failed`, plus stale `claimed` and `worked`) next to `unbookedPayments`
- [ ] A read-only check on each live database finds no ledger row with dedupe key `payment:<id>` whose `tx_id` names another transaction (rows booked before PAN-580)

## PAN-583 — Add check_tx to the Preflight Agent Kit plugin

State: Done · Priority: Low · Created: 2026-12-03 20:53 UTC

The Agent Kit plugin in `packages/preflight-agent` has `check_token` and `check_address`. It has no tool for the Deep transaction check (`POST /v1/check/tx`).

## Acceptance criteria

- [ ] A `check_tx` tool takes the frozen transaction bytes (the Agent Kit `RETURN_BYTES` output) and pays the Deep price through the plugin's x402 client.
- [ ] Before the agent signs, it compares the returned `transaction.bytesSha256` with the SHA-256 of the bytes.
- [ ] The tests cover the tool against the fake Preflight used by the other tools.

## PAN-584 — Pin the live facilitators' settle format and run the booked-payment check on each live database

State: Backlog · Priority: Medium · Created: 2026-12-03 21:13 UTC · Blocked by: PAN-543

PAN-582 shipped the tools for two checks that need live keys and live databases. No key or database was available in the lane, so neither check has run yet.

## What to run

1. **Capture each testnet facilitator's settle string.** From the preflight checkout, with a testnet `.env` that holds the agent account, the signing key and a funded `SMOKE_PAYER_*` buyer:
   `scripts/capture-settle-formats.sh`
   It starts a throwaway testnet instance for each facilitator ([x402.org](<http://x402.org>), then Blocky402 testnet), with its own database and no HCS or ntfy. It runs one paid `pnpm smoke` and prints `Own transaction:` and `Settled:`. It exits 0 only when each settle names the payment's own transaction.
2. **Pin the strings.** Add each `Settled:` string as a `txKey` test fixture in `test/mirrorNode.test.ts`, asserting `txKey(settled) === txKey(own)`.
3. **Check each live database.** On every running instance (testnet and mainnet), run `pnpm payments:check-booked <DATABASE_PATH>`. It opens the database read-only and lists ledger rows with dedupe key `payment:<id>` whose `tx_id` names another transaction. A clean run prints `OK: N payment revenue row(s) …`.

## Acceptance criteria

- [ ] Both testnet facilitators' `transaction` strings are pinned as `txKey` fixtures
- [ ] `payments:check-booked` prints OK on each live database, or every FOUND row has a decided correction (see below)

## Open points from the PAN-582 money-path review

* **A FOUND row has no remedy yet.** A row booked on another transaction is `settled` with a ledger row, so neither `unbookedPayments` nor `unsurePayments` counts it, and it stays in the revenue totals. The ledger is insert-only and is mirrored to HCS. Proposed default: book a correcting row (a negative-revenue `internal_transfer`, or a new kind) whose evidence names the misbooked row. Decide this only if the check finds any rows.
* **Some unsure rows never clear.** Reconcile skips a payment that landed with the wrong transfers (`payment_reconcile_mismatch`) and one with no valid start (`no_transaction_id`). Both stay in `unsurePayments`, so the books note never clears for them. Proposed default: move them to `released` with a `payment_events` row naming the reason.

## PAN-585 — Refuse a response-signing key that is the agent's paying key

State: Done · Priority: Medium · Created: 2026-12-03 21:14 UTC

The plan requires three separate keys: the paying key, the response-signing key and the HCS key. PAN-579 refuses an HCS key that is the signing key, and PAN-581 refuses an HCS key that is the paying key. Nothing refuses a `SIGNING_PRIVATE_KEY` that is the paying key.

The signing key sits on the VPS for every response. If it is also the key of `PREFLIGHT_ACCOUNT_ID`, one server compromise drains the float.

**Proposed default:** reuse PAN-581's boot read of `PREFLIGHT_ACCOUNT_ID`'s key from the mirror node (`checkHcsKeysNotPayingKey` in `src/hcsHiero.ts`). Refuse to start when the signing key's public key, as Ed25519 or as ECDSA from the same seed, appears in it. When `PREFLIGHT_PRIVATE_KEY` is in the same env, compare the secret bytes directly, as `assertHcsKeysNotPayingKey` in `src/hederaKey.ts` does. Do the same in `scripts/buy.ts` and `scripts/associate-usdc.ts` when `SIGNING_PRIVATE_KEY` is set.

Found by the money-path review of PAN-581.

## PAN-586 — Refuse demo-instance keys that are the main agent's paying key

State: Done · Priority: Medium · Created: 2026-12-03 21:31 UTC

A demo instance (`PREFLIGHT_INSTANCE=demo`) checks its `SIGNING_PRIVATE_KEY` and HCS keys against its own `PREFLIGHT_ACCOUNT_ID` only. If a demo key is the **main** agent's paying key, the demo boots and logs `paying_key_check_passed`. A demo runs with a tiny float on stage, so a leak there would drain the real agent.

`src/config.ts` reads `MAIN_AGENT_ACCOUNT_ID` only to refuse an equal account ID. Nothing checks the demo's keys against that account's key.

**Proposed default:** carry `MAIN_AGENT_ACCOUNT_ID` in the config. When the instance is demo, run `checkKeysNotPayingKey` (`src/hcsHiero.ts`) a second time against it, with the same keys and the same fail-closed rules.

Found by the money-path audit of PAN-585.

## PAN-587 — Check a demo's keys against the main agent on the main agent's network

State: Backlog · Priority: Low · Created: 2026-12-03 21:51 UTC

A demo instance reads `MAIN_AGENT_ACCOUNT_ID` from its own mirror node (`MIRROR_NODE_URL` / `HEDERA_NETWORK`). If the demo runs on testnet and the real agent on mainnet, the check reads a stranger's account with the same number. It then passes falsely, or stops the boot for the wrong reason.

PAN-586 documents the rule: run the demo on the real agent's network (`env.example`, README "The demo instance").

**Proposed default:** keep the same-network rule and leave this unbuilt unless a cross-network demo is planned. If one is, add an optional `MAIN_AGENT_MIRROR_NODE_URL` and read `MAIN_AGENT_ACCOUNT_ID` from it in `checkServerKeysNotPayingKeys` (`src/hcsHiero.ts`).

Found by the money-path audit of PAN-586.
