# Preflight — Plan & Requirements

ETHGlobal Agentic Markets, Dec 3–10 2026 · v3, Dec 2, 2026 (renamed from Agent Risk Desk; revised after adversarial review and the event info page) · @George Donnelly

**Tracking:** Linear project [Ship Preflight for ETHGlobal Agentic Markets](https://linear.app/panmoni/project/ship-preflight-for-ethglobal-agentic-markets-03ba787b2d34) (PAN-541 to PAN-570).

## Summary

Preflight is a self-funding AI agent on Hedera. Other agents pay it a few cents per call, over x402, to check a payment, token or counterparty before they act. **Tagline:** "The check agents run before they pay." ✈️

It targets Hedera's **Most Profitable Agent** prize ($4,000 / $2,000 / $1,000). It aims to win on what most entries will lack: real revenue from other teams, and books that show a profit.

**Pitch:** every agent in this hackathon is about to send money to addresses, tokens and agents it has never seen. Preflight is the check it runs first. It earns per check, pays for its own inference and data, changes its prices and spending as its balance moves, and publishes its books on HCS.

**Scope:** a build from Dec 3 to the **submission close on Sunday Dec 6, 12:00 EST**, in TypeScript, with up to 8 Claude Code lanes in parallel and George testing by hand. Testnet first, so other teams can integrate for free. Mainnet runs alongside from Dec 4 for real revenue.

**Entry track:** "Building from Scratch", selected on the dashboard. The choice is permanent, and it keeps the project eligible for Most Profitable Agent.

**Naming:** the product is Preflight; the npm package is `preflight-agent` (free on npm as of Dec 2). Two packages already use the word: `preflight-x402` (a CLEAR/HOLD/ABORT gate for x402 payments) and `@paystage/preflight` (drainer checks). Preflight sets itself apart with Hedera-native token checks (HTS keys and custom fees), verdicts that cite evidence, and books published on chain. Say this in the README's first screen.

## Prize fit

Every hard requirement of Most Profitable Agent maps to a must-have feature. Every extra-points item maps to a planned feature. The prize goes to "the agent with the healthiest books", so after qualifying, the target is **net profit** from outside revenue. Volume alone does not count.

| Prize item | Type | How Preflight meets it |
| --- | --- | --- |
| Own Hedera account that both earns and spends | Required | A dedicated agent account; earns from x402 checks, spends on data and inference |
| At least one payment for work, at least one paid input | Required | Paid `/check` calls in; x402 data purchases on Hedera out |
| Revenue and cost ledger for the demo period, on HashScan | Required | Every on-chain row links to its HashScan transaction; off-chain rows carry usage evidence |
| Revenue from counterparties other than the builder | Required | Agent Kit plugin plus outreach to other teams; no builder-funded wallets |
| Public repo, README with setup, architecture, economic model | Required | Repo from day 1; README written alongside the code |
| Demo video of 2–4 minutes | Required | Script in the last section |
| Mainnet with real revenue | Extra | Mainnet runs alongside testnet from Dec 4 (Blocky402 mainnet facilitator) |
| Earning from other teams' agents | Extra | The core plan, not an extra |
| Ledger published on HCS | Extra | Ledger rows and receipt roots on a public HCS topic |
| Discoverable via UCP or a directory | Extra | Listed in an agent directory, with a machine-readable agent card |
| On-chain identity via ERC-8004 or HCS-14 | Extra | ERC-8004 on Hedera testnet (registries deployed there); HCS-14 UAID for mainnet |

**Partner prizes:** up to three per submission, and a partner's several tracks count as one. Entering both Hedera tracks therefore costs one slot. A small DeFi agent that buys its own checks before trading (R18) enters Smartest DeFi Agent, which gives extra points for guardrails and for paying for data via x402. The other two slots go to the best fit among Uniswap ($5,000), ENS ($5,000), Tachi ($1,750) and ParticleCS ($1,750), picked on day 1. Picked Dec 3: **ENS** (a `preflight` name whose text records point at the agent card, plus ENS resolution as evidence in the address check; R19) and **ParticleCS** (the spending wallet behind a Bloxchain governed account with a vendor allowlist, a daily cap and a withdrawal timelock, so the agent can't drain its own treasury; R27). Neither adds a second set of books. Uniswap is out because it doesn't run on Hedera, and Tachi because it is a Bitcoin rail with no link to Preflight. The pick switches only if a signed-in prize page rules one out.

**Event rules that shape the build:** no project code before kickoff (From Scratch); incremental commits, since large single commits can disqualify; AI use documented per file, with spec and planning artifacts in the repo. A project built entirely by AI without meaningful team contribution can lose partner-prize eligibility, so `AI_USAGE.md` records George's design, decisions and testing.

## Product

Preflight sells four checks. Each answers one question an agent should ask before it moves money. Deterministic rules run first and cost almost nothing. The LLM runs only for the paid tiers that include it, so cost per check stays well below price.

**Customers:** other hackathon teams' agents first, especially DeFi agents chasing Smartest DeFi Agent's "guardrails" and "pays for data via x402" extra points. After the event: any Hedera agent that pays strangers.

### Checks

| Check | Question it answers | Signals (Quick = rules only) | Added in Standard / Deep |
| --- | --- | --- | --- |
| Token | Can I safely buy or accept this HTS token? | Admin, freeze, wipe, supply, pause and KYC keys present; custom fees (fixed and fractional); supply held by top holders; token age | LLM reading of token memo and metadata; comparison with known scam patterns |
| Address | Can I safely pay this account? | Account age, key structure, recent activity, whether it's a contract, label-set hits with their evidence tier, past Preflight verdicts | LLM summary of recent transaction patterns |
| Agent | Is this agent who it says it is, and does it deliver? | ERC-8004 or HCS-14 identity resolves; registry presence | Reputation feedback; history of paid jobs settled |
| Transaction (Deep only) | What will this unsigned transaction actually do? | Decodes transaction bytes (Agent Kit's `RETURN_BYTES` mode produces them); checks amounts against the account's own history; flags allowance grants and key changes | Plain-language explanation plus verdict |

The token check is the strongest hook. HTS keys and custom fees are risks only Hedera has. A wipe key lets the issuer take tokens back from a holder, and a fractional fee quietly skims every transfer. Most agents won't check these.

### Evidence-based address risk

Every address flag cites its evidence. Preflight never passes off another vendor's score as fact. That's the selling point against black-box scores: a buyer can see exactly why a payment was blocked.

**Principles**

- **A label comes from evidence, never from a vendor.** A third-party API (Chainalysis, Scorechain) can *point* at an address. It becomes a label only once Preflight holds tier 1–5 evidence for it.
- **Every label cites its source:** a sanctions entry, an official document, an on-chain transaction checked, or an owner's own published list.
- **The label set is versioned, frozen and hashed,** and the hash goes on HCS. Every verdict names the label-set version it used.

**Five tiers of evidence, strongest first**

| Tier | Evidence | Hedera source | Label |
| --- | --- | --- | --- |
| 1 | Government sanctions designation | [OFAC SDN list](https://ofac.treasury.gov/faqs/topic/1626) `Digital Currency Address - <SYMBOL>` entries and the UK Sanctions List, matched against a Hedera account's EVM alias | `sanctioned` |
| 2 | Issuer or law-enforcement action | HTS freezes and KYC revocations by a named issuer, read from the mirror node; addresses listed in FBI notices or DOJ forfeiture filings | `issuer-frozen`, `illicit` |
| 3 | Exploit or scam, checked on chain | Public post-mortems and incident reports, kept only after the named transaction is confirmed on the mirror node | `illicit` + category |
| 4 | Clean, attested by the owner | Exchange proof-of-reserves lists that include Hedera accounts; Preflight's own accounts; DEX and bridge contracts named in the set's README | `must-pass` |
| 5 | Exposure traced by Preflight | Transfers 1–2 hops out from tier 1–3 accounts, via the mirror node | `exposure-1hop`, `exposure-2hop` |

**Hedera-specific rules**

- **Tier 1 will be nearly empty.** OFAC lists each address under a currency symbol (ETH, XBT, TRX and so on); none for HBAR was found. Parse anyway and record the count, zero included. ETH-format entries apply to a Hedera account's EVM alias.
- **Tier 2 is Hedera's strongest native signal.** An HTS token with a freeze key can stop an account sending or receiving it. The mirror node shows each account's freeze and KYC status per token. Count freezes only by issuers you can name (for example a regulated stablecoin). A random token's freeze key is a *token* risk, not an address label.
- **Read files whole.** Validate the XML before parsing, and compare OFAC's published record count with the parsed count. Then a truncated download can't silently shrink the list.
- **Delistings leave tier 1.** OFAC delisted Tornado Cash on March 21, 2025; it stays only as a tier 3 mixer.
- **Hops stop at infrastructure.** Don't trace through exchanges, DEXs or bridges (tier 4 and the README list). Skip transfers under $100, since dusting sanctioned addresses is a known trick to taint innocent ones. Store the path of transaction IDs.

**How a verdict uses it:** a tier 1–3 hit means `block`; tier 5 means `warn` with the hop path; a tier 4 hit means `allow`. With no evidence, behaviour signals from the mirror node decide, and the answer says "no evidence of risk", never "safe".

**Label set:** one `set.csv` per version, with columns `address`, `label`, `category`, `tier`, `source`, `source_url`, `source_date`, `onchain_verified`. Every source is saved as a snapshot with its fetch time and SHA-256, so the set rebuilds offline to the same hash. A new listing means a new version, never an edit.

**Self-benchmark (Could):** grade Preflight against its own frozen set: share of tier 1–3 addresses caught, and false alerts on tier 4. With a perfect score on *n* addresses, the 95% lower bound is about n ÷ (n + 3.84), so groups under 30 are reported but marked too small to judge. The Hedera set will be small; say so.

**What it can't do:** prove a true "medium" (that's a human judgement), or stay fresh by itself. During the event, check [OFAC recent actions](https://ofac.treasury.gov/recent-actions) daily and cut a new version for any listing.

### API

- `POST /v1/check/{token|address|agent|tx}` returns HTTP 402 with payment terms, then the result once paid
- `GET /v1/pricing` returns current prices (they change; see Economic model)
- `GET /v1/ledger` returns the revenue and cost ledger
- `GET /.well-known/agent-card.json` returns the service description for directories and other agents

**Response:** `verdict` (allow / warn / block), `score` (0–100), `confidence`, `reasons[]` in plain language, `evidence[]` with mirror-node or HashScan links, `checkId`, the label-set version used, the receipt's Merkle proof and HCS sequence number (once posted), and a signature. The signature comes from a **separate signing key** published in the agent card, never from the key that holds funds.

### Payment flow and failure handling

x402 verifies a payment, then settles it. The order matters, because a Standard or Deep check costs real money to run.

1. **Verify** the payment through the facilitator.
2. **Claim** it: insert the payment's transaction ID into `consumed_payments` (unique constraint) before any work. A repeat of the same payment gets the first result from cache and triggers no new work.
3. **Run** the rules and, for Standard and Deep, the LLM.
4. **Settle.** If settlement fails, discard the result and record the wasted cost. A per-payer rate limit caps how often this can happen.
5. **Respond.**

If both LLM providers are down, a Standard or Deep request is **not settled**. It returns 503 with the Quick result offered at the Quick price. The buyer is never charged a higher tier for a lower-tier answer. A failure therefore never needs a refund, and the ledger only ever shows settled payments.

Rate limits run per IP before the 402 and per payer account after it.

### Pricing (starting points, tuned on Dec 3 from measured costs)

| Tier | Includes | Price (USDC) |
| --- | --- | --- |
| Quick | Rules only, no LLM | 0.005 |
| Standard | Rules plus LLM-written reasons | 0.02 |
| Deep | Transaction decode plus LLM explanation | 0.10 |

Prices are set by the books, not by guesswork. At the v1 prices ($0.001 / $0.01 / $0.03), 200 checks would earn about $1.50 against about $2.65 of costs, so the books would show a loss of about $1.15 (see Unit economics). Testnet buyers pay with faucet USDC, so they don't care about price; mainnet buyers are paying cents. Payments settle in USDC (an HTS token) or HBAR through x402's Hedera `exact` scheme. The facilitator's fee-payer account pays network fees, so sub-cent prices still work.

## Economic model

The agent makes money on every paid check because most checks need no LLM call. It watches its own runway to decide prices and spending. All figures below are estimates until measured on Dec 3.

### Revenue

- Per-check fees in USDC or HBAR, settled to the agent's own account through x402
- Optional later: prepaid bundles (pay once, get N checks) to cut settlement overhead for heavy users

### Costs

| Input | How it's paid | Visible on HashScan? | Notes |
| --- | --- | --- | --- |
| Data | x402 calls to Hedera-settled data services, including other teams' | Yes | **The required Hedera-visible paid input.** None is confirmed live yet (see Risks) |
| LLM inference | DeepInfra API, billed by card | No; an off-chain row with token counts | DeepSeek V4.1 Flash; see Models |
| HCS messages | Hedera fees from the agent's account | Yes | About $0.0008 per message; batched (below) |
| Hosting | Card, off-chain | No | The dedicated VPS, pro-rated per day as an off-chain row so the books stay honest |

### Paying for inference (open question 1, researched Dec 1)

No established LLM provider accepts x402 payments that settle on Hedera. The x402 inference providers found (BlockRun, GPU-Bridge, Cloudflare AI Gateway's Machine Payments) settle on Base or Solana. Of the five [x402-on-Hedera bounty winners](https://hedera.com/blog/x402-bounty-on-hedera-winners-announced/), only Xorv sells AI access, by reselling people's Claude, Codex or Grok subscriptions. It's a testnet project, and reselling consumer subscriptions likely breaks those providers' terms, so don't depend on it.

**Decision:**

1. **The Hedera-visible paid input is data,** bought via x402 on Hedera. That alone meets the "pays for at least one of its own inputs" rule.
2. **Inference goes to DeepInfra** (DeepSeek V4.1 Flash). Each call is logged as an off-chain cost with its token counts, so the books are complete.
3. **Watch the Hedera Discord from Dec 3.** If another team ships Hedera-settled inference, route Standard checks through it. Inference then becomes a HashScan cost paid to another team, which is itself an extra-points item. [h402](https://github.com/altaga/h402) (an LLM behind a Hedera x402 paywall) is worth testing on day 1.

Not recommended: paying Base-settled inference from a second EVM wallet (not on HashScan, and adds a chain), or running your own inference proxy (paying yourself isn't a real cost).

**Batch the receipts.** Hash each check result. Post one HCS message holding the Merkle root of the pending checks every 10 minutes or every 50 checks, whichever comes first. **Post nothing when nothing is pending.** A fixed once-a-minute post would cost about $1.15 a day while idle, roughly $9 over the event, more than the revenue. Each response includes its Merkle proof once its batch posts, so a buyer can prove its verdict was published.

**HCS posts can fail.** Pending roots and ledger rows sit in a persistent outbox with an `hcs_posted` flag and a retry count. Each cycle drains the outbox first. After 5 failed attempts the agent alerts, and posts a gap notice once HCS recovers. The dashboard shows anything still pending.

### Unit economics (estimates)

| Tier | Price | Variable cost | Margin |
| --- | --- | --- | --- |
| Quick | $0.005 | \~$0.00002 (mirror node and label set are free; a share of one batched HCS message) | \~99% |
| Standard | $0.02 | \~$0.005 (about 3k tokens in and 400 out ≈ $0.0009, plus one data call ≈ $0.001–0.005) | \~75% |
| Deep | $0.10 | \~$0.007 (about 10k in and 1k out ≈ $0.0026, plus one data call) | \~93% |

**Break-even for the event:** fixed costs are about $0.80 (VPS pro-rated over 4 days) plus HCS batches and policy messages (under $0.50). At a mix of 50% Quick, 40% Standard and 10% Deep, the average check earns about $0.021 and costs about $0.003. Break-even is about **75 paid checks**. The 150-check target nets about $1.40. At the v1 prices the same 200 checks lose about $1.15.

Token prices are budgeted at DeepInfra's list price ($0.20 / $0.60 per million). A 30% promotion ($0.14 / $0.42) runs today and can end without notice. Measure real token counts on Dec 3. Prompt caching cuts input cost further, since the system prompt and rules text repeat on every call.

### Adaptive policy

The agent computes **runway** = balance ÷ trailing 24-hour net burn. If net burn is zero or negative (the agent is profitable), runway is unlimited and the mode is Healthy. It moves between four modes on its own:

| Mode | Enter when | Leave when | Behaviour |
| --- | --- | --- | --- |
| Healthy | Runway over 16 days | Runway under 14 days | Normal prices; best model for Deep checks |
| Lean | Runway 3–14 days | Over 16, or under 3 | Cheaper model; Standard and Deep prices up 25%; fewer data purchases |
| Survival | Runway under 3 days | Over 4 days | Quick checks only; LLM off |
| Hibernate | Balance below one day of fixed costs | Balance above two days of fixed costs | Refuses new work, posts a shutdown notice to HCS, keeps answering from cache |

The gap between each pair of thresholds is hysteresis: it stops the agent flapping between modes, and filling HCS with mode changes, when runway hovers near a line. A mode must also hold for 15 minutes before it changes again.

Prices also rise when demand spikes (requests per minute above a threshold) and fall back afterwards. Every mode change and price change is itself an HCS message, so judges can watch the agent make economic decisions.

### Ledger

Each earn or spend becomes a ledger row: timestamp, direction, counterparty, amount, asset, USD value at the time, purpose, and evidence. On-chain rows carry their transaction ID linked to HashScan. Off-chain rows (inference, hosting) carry the provider's usage record: token counts and request ID, or the invoice line. Rows go to a public HCS topic and to `/v1/ledger`. A small dashboard shows revenue, cost, net and runway over the demo period.

The ledger keeps **four separate kinds of row:** revenue from outside payers, revenue from builder-controlled test accounts (shown, never counted), costs, and internal transfers (top-ups from George). Judges can then see that outside revenue excludes anything the builder funded.

## Architecture

One TypeScript service holds the agent's account and runs everything. The only outside dependencies are the facilitator, the mirror node and the paid inputs.

&#91;embedded content: Preflight architecture · one agent, four internal parts\]

A request clears payment at the gateway before the check engine runs. The policy engine reads the ledger to set prices and choose the model, and receipts and ledger rows go to HCS.

### Stack

- **Language:** TypeScript (decided Dec 1)
- **Service:** Node.js with Express (or Hono if its x402 adapter is current). Use the `@x402/express` middleware with `x402ResourceServer` from `@x402/core/server` and `ExactHederaScheme` from `@x402/hedera/exact/server`, all at 2.33.0. `@x402/hedera` is the scheme package, not the middleware.
- **Hedera:** Hiero JS SDK for account, HTS and HCS; mirror-node REST API for reads
- **Facilitators:** testnet, the official `x402.org/facilitator` with Blocky402 testnet as backup; mainnet, Blocky402 (`api.blocky402.com`)
- **Paying for inputs:** the `@x402/hedera/exact/client` scheme wrapped around `fetch` for data; OpenAI SDK pointed at DeepInfra for inference
- **LLM:** DeepSeek V4.1 Flash on DeepInfra, structured JSON output (see Models)
- **Label set:** versioned `set.csv` plus source snapshots in the repo, built by a `build-set` script that can run offline
- **Storage:** SQLite (one writer, enough for this load). It holds the ledger, `consumed_payments`, the HCS outbox, the spend cap and cached verdicts.
- **Identity:** ERC-8004 on Hedera testnet (IdentityRegistry `0x8004A818…BD9e`, ReputationRegistry `0x8004B663…8713`); HCS-14 UAID via `@hashgraphonline/standards-sdk` for mainnet, since ERC-8004 has no Hedera mainnet deployment
- **Distribution:** Hedera Agent Kit plugin `preflight-agent` for `@hashgraph/hedera-agent-kit` v4, exposing `check_token`, `check_address` and `check_agent`. A plugin exports `{ name, version, description, tools(context) }`, and each tool's `execute` makes the paid call. Also a plain `fetch` wrapper for teams that don't use the kit.
- **Tests:** unit tests on the rules engine (pure functions) and a smoke script that makes one paid testnet call end to end, run before every deploy
- **Hosting:** a new small dedicated VPS, deployed with Kamal behind Cloudflare (see Hosting)

### Models

Rules compute the score. The model only writes the reasons and flags ambiguous cases, so it never decides alone. Ask for structured JSON output so verdicts always parse. If the JSON fails to parse twice, return the rules-only reasons and mark the response `llm: unavailable`.

| Use | Model and provider | Price per million tokens (in / out) | Why |
| --- | --- | --- | --- |
| Standard reasons, Deep explanations | DeepSeek V4.1 Flash on DeepInfra (`deepseek-ai/DeepSeek-V4.1-Flash`) | $0.20 / $0.60 list ($0.14 / $0.42 on promotion now); cheaper Flex tier | Cheap, OpenAI-compatible API, JSON output; DeepInfra has been reliable for you |
| Lean mode | DeepInfra Flex tier, or an older V4 Flash build | Lower than list | Cuts cost when runway is short |
| Fallback if DeepInfra is down | Claude Haiku 5.5 (Anthropic API) | $0.10 / $0.50 for prompts up to 100K tokens | A different provider, so one outage doesn't stop Standard checks |

DeepInfra's API is OpenAI-compatible: point the OpenAI client at `https://api.deepinfra.com/v1/openai` with a DeepInfra token and the model name. Prices checked Dec 2 against [DeepInfra's model page](https://deepinfra.com/deepseek-ai/DeepSeek-V4.1-Flash) and [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing).

### TypeScript or Rust

**Decided: TypeScript.** Hedera's x402, Agent Kit and identity tooling are TypeScript-first, and with 8 days solo, shipping speed matters more than runtime speed. The comparison is kept for the record.

|  | TypeScript | Rust |
| --- | --- | --- |
| x402 on Hedera | Official `@x402/core` + `@x402/express` + `@x402/hedera` | Community crate [`r402-hedera`](https://docs.rs/r402-hedera) (exact scheme, in-process facilitator) |
| Hedera SDK | Hiero JS SDK, most examples and tutorials | [Hiero Rust SDK](https://github.com/hiero-ledger/hiero-sdk-rust) (`hiero-sdk` crate), fewer examples |
| Agent Kit plugin | Native (the kit supports JS and Python only) | Not possible; the plugin would still be a TS package |
| HCS-14 identity | Hashgraph Online standards SDK | No SDK found; implement by hand |
| Time to ship | Fastest; your strongest language | Slower; your Rust is intermediate |
| Runtime speed | Fine: latency is set by mirror-node and LLM calls | Faster, but that isn't the bottleneck |
| Security story | Good with strict types and validation | Stronger: memory safety, fits a security product |

**Middle path:** keep the rules engine as pure functions with no I/O. After the event it can be ported to Rust on its own, or compiled to WebAssembly, without touching the rest.

### Hosting

**Decided: a new small dedicated VPS,** set up before Dec 3. The agent holds a hot key that can spend money, so it's isolated from tucker and your other services. A compromise elsewhere can't reach the key, and the agent's load or crashes can't touch anything else.

- **Box:** the smallest VPS tier from your usual provider (Ubuntu LTS); 1–2 vCPU and 2–4 GB RAM is plenty, since the heavy work is remote calls
- **Hardening:** unattended-upgrades, UFW, fail2ban, SSH keys only, no root login
- **Deploy:** Kamal with Docker, behind Cloudflare, origins locked to Cloudflare IPs, like your other hosts
- **Keys:** three separate keys: the paying key (holds the float), the response-signing key, and the HCS topic submit key. All live in env or a secrets manager, never in the image or the repo.
- **Data:** the SQLite database and label-set snapshots on the box, backed up daily off the box
- **Monitoring:** health endpoint plus an alert if the balance drops below one day of costs, or an HCS post fails 5 times
- **Cost:** a few dollars a month, recorded in the ledger as a pro-rated off-chain cost

## Requirements

The musts are exactly what qualifies for the prize plus the minimum product other teams will pay for. Everything else is ranked so it can be cut on Dec 5 without breaking the submission.

### Must (qualifies and earns)

- [ ] **R1** The agent has its own Hedera account and key, separate from George's wallets
- [ ] **R2** x402-protected `/v1/check/token` and `/v1/check/address`, settling USDC and HBAR on Hedera through a listed facilitator, following the payment flow above (claim before work, settle before respond, no settle on LLM failure)
- [ ] **R3** Token and address checks return verdict, score, confidence, reasons and evidence links from mirror-node data
- [ ] **R4** The agent pays for at least one input on Hedera from its own account (x402 data), recorded as a cost
- [ ] **R5** A revenue and cost ledger for the demo period: on-chain rows linked to HashScan, off-chain rows with usage evidence, outside revenue kept apart from builder-funded rows
- [ ] **R6** At least one paying counterparty that isn't George; target five or more teams
- [ ] **R7** Public repo; README covering setup, architecture and economic model
- [ ] **R8** Demo video of 2–4 minutes showing earning and spending
- [ ] **R26** `AI_USAGE.md` and planning artifacts in the repo (event rule)
- [ ] **R25** Key safety: an hourly spend cap enforced atomically (`UPDATE … SET remaining = remaining - cost WHERE remaining >= cost`; zero rows updated means refuse), and a small float

### Should (extra points and differentiation)

- [ ] **R9** Hedera Agent Kit plugin `preflight-agent` published to npm, so another team adds checks in a few lines
- [ ] **R10** Ledger rows and batched receipt roots posted to a public HCS topic, through the outbox with retries
- [ ] **R11** Adaptive policy: runway modes with hysteresis, and demand pricing, each change logged to HCS
- [ ] **R12** On-chain identity via ERC-8004 (testnet) or HCS-14 (mainnet), returned with every response
- [ ] **R13** Listed in an agent directory, with `agent-card.json`
- [ ] **R15** Public dashboard: revenue, cost, net, runway, recent checks, outside payers
- [ ] **R18** A demo customer agent that buys checks before trading (enters Smartest DeFi Agent at no extra partner slot)
- [ ] **R17** Mainnet deployment (Quick and Standard) with real revenue, from Dec 4
- [ ] **R20** Label set v1 with tiers 1, 2 and 4 (OFAC and UK lists, named-issuer HTS freezes, must-pass accounts), snapshotted and frozen, with its hash posted to HCS
- [ ] **R21** Every address flag returns its tier, label, source and label-set version

### Could (if time allows)

- [ ] **R14** Agent check (`/v1/check/agent`)
- [ ] **R16** Deep transaction check (`/v1/check/tx`)
- [ ] **R19** ENS name with text records for the agent card, and ENS resolution as evidence in the address check
- [ ] **R27** Spending wallet behind a Bloxchain governed account: vendor allowlist, daily cap, withdrawal timelock
- [ ] **R22** Self-benchmark against the frozen set, published in the README
- [ ] **R23** Tier 3 labels: Hedera exploits and scams from public reports, each confirmed on the mirror node
- [ ] **R24** Tier 5 hop exposure (1–2 hops, dust filter, stop at infrastructure)

### Non-functional

- **Latency:** Quick under 1 second, Standard under 5 seconds, measured from paid request to response
- **Honesty:** verdicts carry a confidence and say "no evidence of risk", never "safe"; no check claims more than its evidence supports
- **Reproducibility:** the label set rebuilds offline from its snapshots to the same hash. Anyone can recompute the on-chain half of the ledger from mirror-node data and the HCS topic; the off-chain rows carry their own evidence.
- **Key safety:** keys only on the dedicated VPS; paying, signing and HCS keys kept separate; an atomic hourly spend cap; top-ups never automatic
- **Abuse:** rate limits per IP and per payer; a payment is claimed before any work, so a replayed payment costs nothing

## Go-to-market inside the hackathon

Outside revenue decides this prize, so a live endpoint on Dec 3 matters more than polish. The pitch to other teams is simple: adding Preflight earns *them* extra points too.

1. **Dec 3: ship early.** A working, paid `/check/token` on testnet with a copy-paste snippet, before most teams have chosen their stack.
2. **Make it one line.** The Agent Kit plugin plus a plain `fetch` wrapper for teams that don't use the kit. The README opens with the snippet, not the architecture.
3. **Sell the extra points.** Smartest DeFi Agent rewards guardrails and paying for data via x402. Most Profitable Agent rewards earning from and spending with other teams. Preflight gives DeFi teams both, and gives profit-prize rivals a cost line to show.
4. **Never fund a payer.** Point integrating teams to the Circle testnet faucet (1 USDC per account per day buys 200 Quick checks) and the Hedera faucet. Don't send them testnet USDC. Money that flows George → team → Preflight is traceable on HashScan, and judges can read it as self-funded revenue whatever the ledger labels say.
5. **Be a customer too.** Buy data from other teams' Hedera x402 services where it's genuinely useful. That's a real cost line, and it gives them a reason to return the favour. Avoid circular swaps of money with no real work behind them; judges will look.
6. **Show the board.** A public dashboard listing paying agents (with permission) gives teams a reason to appear on it.

**Where to post:** the Hedera Discord, the ETHGlobal event Discord, and X: one post on Dec 3 or 4 ("live"), one on Dec 5 ("N agents paying, now on mainnet"). Recruiting posts for teammates and customers go out on Dec 2.

**Target:** three or more paying outside agents and at least 150 paid checks by submission on Dec 6, with the books in profit. A small real number beats a large self-funded one under these rules.

## 4-day build plan

**Hacking begins Thu Dec 3, 12:00 COT. Submissions close Sun Dec 6, 12:00 COT** (the same moment as 12:00 EST). Async judging starts Dec 6 at 15:00 and live judging is Mon Dec 7 at 12:00. That leaves exactly three days. The plan runs up to 8 Claude Code lanes in parallel from kickoff, and George tests by hand and directs fixes. A paid endpoint goes live on day 1 so outside revenue has as long as possible to build up.

**From Scratch rule:** no project code, designs or assets before hacking officially starts. Before kickoff, only accounts, keys, server hardening and Discord work are allowed. This plan is a planning artifact; it goes into the repo under `docs/planning/`, labelled as pre-event planning.

**Before kickoff (Dec 2, no code):**

- [x] Apply (deadline Dec 2, 12:00pm COT)
- [ ] Dashboard: "Building from Scratch"; project created (Preflight, AI/Agents, ✈️); packs tried; Hacker Pack perks read
- [ ] VPS ordered and hardened, with Docker, Cloudflare DNS and origin lock (no project code)
- [ ] Testnet accounts (agent and test buyer) funded with HBAR and USDC; paying, signing and HCS keys generated
- [ ] DeepInfra token and Anthropic key in the secrets manager
- [ ] Joined the Hedera and ETHGlobal Discords; posts out for teammates and customers
- [x] Kickoff confirmed: Dec 3, 12:00 COT. Lanes launch at 12:06 COT.

1. **Thu Dec 3 (from 12:00 COT): repo, skeleton, token check, ledger, deploy.** Create Panmoni/preflight at kickoff. Then, in parallel: the service scaffold with x402 and the payment flow, the data-seller hunt, the token check (Quick and Standard), the ledger with the atomic spend cap, and the Kamal deploy. Pick the second and third partner prizes. *Exit:* a paid call to the live box shows on HashScan, and the "live" post goes out.
2. **Fri Dec 4: breadth.** Address check, label set v1 frozen on HCS, the `preflight-agent` plugin on npm, identity and agent card, HCS receipts, and mainnet on Blocky402. *Exit:* another team can integrate in under 10 minutes; first paid input on HashScan.
3. **Sat Dec 5: policy, books, story, freeze.** Adaptive policy, dashboard, demo customer agent (Smartest DeFi track), README, `AI_USAGE.md`, and stretch items if lanes are free. Second outreach post with live numbers. **Feature freeze at end of day.** *Exit:* frozen build deployed; George's manual test pass is clean.
4. **Sun Dec 6: ship by 09:00 EST.** Record the 2–4 minute video in George's own voice, export the ledger, fill in the form (Finalist and Partner Prizes), and submit three hours before the close.

**Cut order if behind:** R24 hops, R23 tier 3, R22 benchmark, R16 Deep check, R14 agent check, R15 dashboard, R11 demand pricing (keep runway modes), R18 demo customer, R17 mainnet. Never cut R4, R6 or outreach.

## Risks and open questions

The biggest risk is commercial: too few teams pay. The second is that the one hard requirement Preflight can't meet on its own, a paid input on Hedera, depends on another team's service staying up.

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Few outside teams integrate | Weak books, low ranking | Live Dec 3; plugin; sell the extra points; point teams to faucets; Discord posts from Dec 2 |
| No live Hedera-settled data seller (hbar402 is deployed but not callable on Dec 2) | **Fails R4, a hard requirement** | Hunt from day 1; line up two or three sellers, including other teams'; route Standard inference through h402 if it works |
| No x402 inference provider settles on Hedera (confirmed Dec 1) | Inference cost not on HashScan | Data purchases are the HashScan-visible input; DeepInfra logged off-chain with usage evidence |
| Prices too low for the volume | Books show a loss | Prices set from the break-even model; re-tuned on Dec 3 from measured costs |
| Judges read builder-sourced funds as self-funding | Revenue disqualified | Never fund payers; builder test accounts kept in their own ledger column, never counted |
| Name collision with `preflight-x402` and `@paystage/preflight` | Confusion with judges and buyers | Package `preflight-agent`; README leads with what only Preflight does |
| Replayed or concurrent payments | Work done for free | Claim the payment ID with a unique constraint before any work |
| HCS posts fail | Gaps in the published books | Outbox with retries, `hcs_posted` flag, alert, gap notice |
| Hedera label set is small (few sanctioned or frozen Hedera accounts) | Thin label set | Report counts per tier honestly; lean on token checks and behaviour signals |
| A verdict wrongly blocks a clean account | Harm to a counterparty; credibility | Must-pass tier; blocks only on tier 1–3 evidence; every flag shows its source so it can be challenged |
| False verdicts (a scam marked clean) | Trust and credibility | Say "no evidence of risk", never "safe"; show evidence; conservative defaults |
| Agent key leak or runaway spend | Drained account | Dedicated VPS; separate keys; atomic hourly spend cap; small float; top-ups never automatic |
| DeepInfra or facilitator downtime | Failed checks during the demo | Claude Haiku 5.5 as LLM fallback; no settle when both are down; Blocky402 as second facilitator |
| Submission closes Dec 6, four days earlier than first assumed | Far less time for outside revenue | 8 parallel lanes; paid endpoint live Dec 3; feature freeze end of Dec 5; submit by 09:00 EST Dec 6 |
| Code written before kickoff | Partner prizes and Finalist lost | Repo created after kickoff; only accounts, keys and servers before it |
| Judged as AI-only work | Partner prizes refused | `AI_USAGE.md` records George's design, decisions and testing; planning artifacts in the repo |

### Open questions

1. ~~Is there an x402 inference provider that settles on Hedera?~~ Answered Dec 1: no established one. See "Paying for inference" under Economic model.
2. ~~Can one project enter both Hedera tracks?~~ Yes: a partner's tracks count as one partner prize.
3. What exactly counts as "the demo period" for the ledger? Assume Dec 3–10.
4. ~~Which two partner prizes fill the other slots: Uniswap, ENS, Tachi or ParticleCS?~~ ENS and ParticleCS, picked Dec 3. See "Partner prizes" above.
5. ~~When do submissions close?~~ Sunday Dec 6, 12:00 EST, per the info page. The schedule agrees.
7. ~~When does hacking start?~~ Thu Dec 3, 12:00 COT.
6. Do judges weigh mainnet revenue above testnet revenue? Assume yes, which is why mainnet starts on Dec 4.

## Submission checklist and demo script

The video's job is to prove the books in under five minutes: a real outside agent pays, the agent spends, and the ledger ties out on HashScan.

### Checklist

- [ ] Public GitHub repo, MIT or Apache-2.0
- [ ] README: one-line pitch, integration snippet, setup, architecture diagram, economic model with the break-even, label-set method, ledger link
- [ ] Ledger export for Dec 3–10 with HashScan links and off-chain evidence; HCS topic ID; outside revenue total
- [ ] Label set: version, SHA-256, HCS message holding the hash, counts per tier (and self-benchmark results, if built)
- [ ] Agent account IDs (testnet and mainnet), identity (ERC-8004 or UAID), directory listing link (HOL Registry Broker; `pnpm directory:register --send` prints it)
- [ ] npm link for `preflight-agent`
- [ ] List of paying outside agents (with their permission)
- [ ] Demo video, 2–4 minutes, 720p or better, George's own voice
- [ ] `AI_USAGE.md`, `docs/planning/` and a section separating new work from reused libraries
- [ ] ETHGlobal submission form: Finalist and Partner Prizes; Hedera (both tracks) plus two more partners, each with its integration notes and feedback

### Demo video (2–4 minutes; uploads outside that range are rejected)

Rules from the info page: 2–4 minutes, at least 720p, George's own voice (no AI voiceover, no music with on-screen text instead of talking), not sped up, screen-recorded rather than filmed on a phone. Keep the intro under 20 seconds and slides to four bullets or fewer.

1. **0:00–0:20 — Problem.** Agents are about to pay strangers. Show an HTS token with a wipe key and a 10% fractional fee that looks harmless.
2. **0:20–1:10 — A check, live.** Another team's agent calls Preflight, gets a 402, pays, and receives "block" with reasons. Show the payment on HashScan.
3. **1:10–1:50 — The agent spends.** Preflight buys a data feed on Hedera and an LLM call for a Standard check. Show both costs in the ledger.
4. **1:50–2:40 — The books.** Dashboard: revenue, cost, net, runway, outside payers, mainnet revenue. Open the HCS topic and verify one Merkle receipt.
5. **2:40–3:20 — It adapts.** On a **separate demo instance with its own account** and a tiny float, drain the float and watch it switch to Lean, then Survival, with each change on HCS. Never drain the real agent.
6. **3:20–3:50 — Integrate it.** The three-line plugin snippet. Close on the outside revenue total and net profit.

**If Preflight makes the finals:** a live 4-minute demo, then 3 minutes of Q&A. Prepare answers to "what inspired it", "which tools and why", and "which challenges, and how you solved them".

### Judging criteria

Technicality, Originality, Practicality, Usability (UI/UX/DX) and WOW factor. The async first round screens for live judging (about the top 20%). Partner prizes are judged separately, and most prizes go to projects that don't reach the live round.

## Reference links

Everything needed to build this somewhere else, grouped by job. Checked Dec 1–2, 2026; the event pages need you to be signed in.

### Hackathon

- [Agentic Markets event](https://ethglobal.com/events/agenticmarkets) · [Prizes](https://ethglobal.com/events/agenticmarkets/prizes) · [Hedera prize page](https://ethglobal.com/events/agenticmarkets/prizes/hedera) · [ETHGlobal rules](https://ethglobal.com/rules)
- [Hedera Discord](https://hedera.com/discord)

### Hedera accounts and funds

- [Create and fund a testnet account](https://docs.hedera.com/hedera/getting-started/create-and-fund-your-hedera-testnet-account)
- [Hedera Portal](https://portal.hedera.com/) · [Web faucet](https://portal.hedera.com/faucet) · [Faucet API](https://docs.hedera.com/learn/getting-started/faucet-api) (fund accounts from scripts)
- [Circle testnet faucet](https://faucet.circle.com) for testnet USDC (choose Hedera; 1 request per 24h; associate the token first). USDC token IDs: testnet `0.0.429274`, mainnet `0.0.456858`
- [HashScan testnet explorer](https://hashscan.io/testnet)

### x402 on Hedera

- [About x402 on Hedera](https://docs.hedera.com/solutions/ai/x402) · [How it works](https://docs.hedera.com/solutions/ai/x402/how-it-works) · [Exact scheme](https://docs.hedera.com/solutions/ai/x402/exact-scheme)
- [Selling: merchant integration (server middleware)](https://docs.hedera.com/solutions/ai/x402/merchant-integration) · [Buying: pay with x402 (client)](https://docs.hedera.com/solutions/ai/x402/pay-with-x402)
- Packages: `@x402/core`, `@x402/express`, `@x402/hedera` (2.33.0; subpaths `exact/server`, `exact/client`, `exact/facilitator`)
- [Facilitators on Hedera](https://docs.hedera.com/solutions/ai/x402/facilitators): `x402.org/facilitator` (testnet), [Blocky402](https://blocky402.com/) (`api.blocky402.com` mainnet, `api.testnet.blocky402.com` testnet)
- [x402 spec and reference code](https://github.com/x402-foundation/x402) · [Network and token support](https://docs.x402.org/core-concepts/network-and-token-support)
- Working examples: [hbar402](https://github.com/OkeyAmy/hbar402) (paid Hedera data; endpoint not callable on Dec 2) · [h402](https://github.com/altaga/h402) (LLM behind a Hedera x402 paywall)
- [x402 bounty winners on Hedera](https://hedera.com/blog/x402-bounty-on-hedera-winners-announced/) (possible data sellers and design ideas)
- Rust: [`r402-hedera`](https://docs.rs/r402-hedera)

### Hedera data and services

- [Mirror node REST API](https://docs.hedera.com/hedera/sdks-and-apis/rest-api) · [Tokens endpoints](https://docs.hedera.com/reference/rest-api/tokens) · [Token balances (holder distribution)](https://docs.hedera.com/api-reference/tokens/list-token-balances) · [Account by ID, alias or EVM address](https://docs.hedera.com/api-reference/accounts/get-account-by-alias-id-or-evm-address) · [Network fees and exchange rate](https://docs.hedera.com/reference/rest-api/network)
- HCS: [Create a topic and submit a message](https://docs.hedera.com/native/tutorials/consensus/create-first-topic) · [Submit message reference](https://docs.hedera.com/native/consensus/submit-message)
- SDKs: [Hiero JS SDK](https://github.com/hiero-ledger/hiero-sdk-js) · [Hiero Rust SDK](https://github.com/hiero-ledger/hiero-sdk-rust) ([API docs](https://docs.rs/hedera/latest/hedera/))
- [Hedera fee estimator](https://hedera.com/fees)
- Starters: [Scaffold HBAR](https://docs.hedera.com/solutions/tools/scaffold-hbar) · [Hedera Skills](https://github.com/hedera-dev/hedera-skills) · [Code snippets](https://github.com/hedera-dev/hedera-code-snippets)

### Hedera Agent Kit (for the plugin)

- Package `@hashgraph/hedera-agent-kit` v4 (the old name `hedera-agent-kit` stops at 3.8)
- [Repo](https://github.com/hashgraph/hedera-agent-kit-js) · [Plugin catalogue](https://github.com/hashgraph/hedera-agent-kit-js/blob/main/docs/HEDERAPLUGINS.md)
- [Create a JS plugin](https://docs.hedera.com/solutions/ai/agent-kit/js/create-plugins) (also covers publishing and getting listed) · [Plugins overview](https://docs.hedera.com/solutions/ai/agent-kit/plugins)

### Agent identity

- HCS-14: [Standard](https://hol.org/docs/standards/hcs-14/) (draft) · [SDK guide](https://hol.org/docs/libraries/standards-sdk/hcs-14/) (`@hashgraphonline/standards-sdk`)
- ERC-8004: [Spec](https://eips.ethereum.org/EIPS/eip-8004) · [Contracts](https://github.com/erc-8004/erc-8004-contracts) (Hedera testnet: IdentityRegistry `0x8004A818BFB912233c491871b3d84c89A494BD9e`, ReputationRegistry `0x8004B663056A597Dffe9eCcC1965A193B7388713`; no mainnet) · [Awesome list](https://github.com/sudeepb02/awesome-erc8004)

### Risk data

- OFAC: [SDN list (XML)](https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML) · [Digital currency FAQs](https://ofac.treasury.gov/faqs/topic/1626) (address format) · [Recent actions](https://ofac.treasury.gov/recent-actions) (new listings and delistings)
- [UK Sanctions List (XML)](https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.xml) (addresses sit in free text; extract by regex)
- HTS freezes: [Freeze an account](https://docs.hedera.com/native/tokens/freeze) · [Token relationship freeze and KYC status](https://docs.hedera.com/hedera/sdks-and-apis/hedera-api/basic-types/tokenrelationship) · [Account token relationships (mirror node)](https://docs.hedera.com/api-reference/accounts/get-token-relationships-info-for-an-account)
- Exploits: [DeFiHackLabs](https://github.com/SunWeb3Sec/DeFiHackLabs) (mostly EVM; check for Hedera incidents)
- Second opinions (pointers only, never labels): Chainalysis Sanctions API (free key; copy the endpoint from their docs) · [Scorechain free sanctions API](https://www.scorechain.com/developers/free-sanction-api) · [TRM sanctions API](https://docs.trmlabs.com/api/sanctions/screening/submit-one-or-more-addresses-to-be-screened) (paid)

### LLM

- DeepInfra: [DeepSeek V4.1 Flash API](https://deepinfra.com/deepseek-ai/DeepSeek-V4.1-Flash/api) · [Integration and pricing guide](https://deepinfra.com/blog/deepseek-v4-1-flash-model-overview-integration)
- Fallback: [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- [Cloudflare AI Gateway Machine Payments](https://developers.cloudflare.com/ai-gateway/features/machine-payments/) (x402 inference on other chains, for reference)

### Deploy

- [Kamal](https://kamal-deploy.org)

Prize requirements were taken from the Agentic Markets prize page as pasted by George on Nov 30, 2026. The prize pages could not be fetched automatically on Dec 2; re-read them signed in.
