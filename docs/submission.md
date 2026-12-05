# Preflight: ETHGlobal submission text

Paste-ready text for the Agentic Markets dashboard form. Each heading below names the form
field it fills.

- **Live values** are filled from the testnet deploy of Dec 5. Re-fetch the live numbers from
  `/v1/ledger` just before pasting: hosting adds a cost row each day.
- **Not live by freeze** marks a feature that is built and tested but not running in the paid
  service. Keep the marker in the pasted text unless the feature goes live first.
- **Only claims the code backs.** Every file named here exists on `main`. If a claim stops
  being true, cut it rather than soften it.

## Short description

> The check agents run before they pay: x402-paid risk checks on Hedera, with public books.

## Description

Agents are starting to pay strangers: tokens they have never seen, accounts they cannot vouch
for, other agents with nothing behind them but a name. Preflight is the check an agent runs
before it pays. It asks one question about a counterparty and sells the answer for a fraction
of a cent over x402, settled in USDC on Hedera.

**What it checks.** Four paid checks, each a plain HTTP POST that answers 402 until paid:

- **Token** (`/v1/check/token`): an HTS token's admin, freeze, wipe, supply, pause and KYC
  keys, its custom fees, holder concentration, age and status, from the Hedera mirror node.
- **Address** (`/v1/check/address`): account age, key structure, activity, and hits in a
  frozen, versioned label set built from the OFAC and UK sanctions lists and public exploit
  reports.
- **Transaction** (`/v1/check/tx`, Deep tier): decodes the unsigned bytes an agent is about to
  sign and flags key changes, account deletion, unlimited allowances and unusual outflows.
- **Agent** (`/v1/check/agent`): resolves an ERC-8004 identity on Hedera or an HCS-14 UAID,
  then reads its reputation and the USDC payments it has received.

Rules set every verdict (`allow`, `warn` or `block`) and score. On the Standard tier a model
writes the reasons, but it never sets the verdict. Each result cites its evidence with
HashScan and mirror-node links, and is signed by an Ed25519 key that holds no funds.

**How it earns.** Quick checks cost $0.005, Standard $0.02 and Deep $0.10. A buyer pays from
its own Hedera account through x402; the payment settles to Preflight's own account before
the check runs. Builder-controlled payers are shown in the books but never counted as
revenue.

**How it spends.** Preflight pays for its own inputs: model calls for Standard reasons,
HCS messages for its public books, hosting, and x402 data purchases from Hedera-settled
sellers (first booked purchase: $0.003 to hbar402 for a token snapshot, [HashScan](https://hashscan.io/testnet/transaction/0.0.9185802-1796497508-610352661)). Every spend debits an hourly cap first, in one conditional `UPDATE`, and is booked
as a cost row with its evidence.

**How it stays alive.** Every minute it reads its USDC balance and computes its runway
against the last 24 hours of net burn. As runway falls it moves from Healthy to Lean (dearer
Standard and Deep checks), Survival (Quick only) and Hibernate (no new work), and each change
is published to HCS.

**The books are public.** `GET /v1/ledger` and the `/books` dashboard show every revenue and
cost row, with HashScan links for on-chain rows. Ledger rows and Merkle roots of check
receipts post to a public HCS topic ([`0.0.11750054`](https://hashscan.io/testnet/topic/0.0.11750054)), so anyone can prove a
verdict was published and audit the totals without trusting the service.

**Live numbers** (from [`GET /v1/ledger`](https://preflight.panmoni.com/v1/ledger) at 2026-12-05 20:34 UTC). No outside
agent has paid yet, so outside revenue is $0. The only revenue is the builder's own test
payments, shown below and not counted. Mainnet is not launched: this submission is
testnet-only.

| | Testnet | Mainnet |
| --- | --- | --- |
| Paid checks from outside payers | 0 | not launched |
| Distinct outside payers | 0 | not launched |
| Outside revenue (USD) | 0.000000 | not launched |
| Costs (USD) | 0.496331 | not launched |
| Net (USD) | -0.496331 | not launched |
| Builder revenue, not counted (USD) | 0.025000 | not launched |

Fill the table from each instance's ledger:

```sh
curl -s "$PREFLIGHT_URL/v1/ledger" | jq '{
  paidChecks: ([.rows[] | select(.kind == "revenue_external")] | length),
  outsidePayers: ([.rows[] | select(.kind == "revenue_external") | .counterparty] | unique | length),
  outside: .totals.outsideRevenueUsd, cost: .totals.costUsd, net: .totals.netUsd,
  builder: .totals.builderRevenueUsd }'
```

`rows` holds the latest 5,000 rows and `totals` covers every row. If an instance has more than
5,000 rows, take the two counts from the `/books` dashboard instead.

## Partner prize: Hedera (Most Profitable Agent, Smartest DeFi Agent)

Both Hedera tracks use one partner slot. Preflight is built on Hedera end to end: it earns in
USDC on Hedera, spends from its own Hedera account, publishes its books on HCS, and reads
every check's evidence from the mirror node.

**Most Profitable Agent.** Preflight has its own account that earns from other teams' agents
and pays for its own inputs, and its books are public. The live instance runs on
Hedera testnet. The code supports a second instance on Hedera mainnet that settles real USDC
(`0.0.456858`) through Blocky402, with its own account, keys and ledger, but it is not
launched: this submission is testnet-only. No outside agent has paid yet, so outside revenue
is $0.

**Smartest DeFi Agent.** `packages/demo-agent/` is a small DeFi agent that pays Preflight
over x402 for a check on every token it is about to buy, and on the counterparty when the
trade names one. It refuses the trade on `block`, and it fails closed: no verdict, no trade.
Its trades are paper trades; its checks are real x402 payments on Hedera testnet. It pays from
a builder account, so its payments are shown in the books and never counted as revenue.

### Where Hedera is used

| What | Files | On-chain artifact |
| --- | --- | --- |
| x402 paywall on Hedera: verify, claim the payment's transaction, run the check, settle | `src/app.ts`, `src/payments.ts` | No outside paid check yet. First paid check (builder payer, not counted): [HashScan](https://hashscan.io/testnet/transaction/0.0.9185802-1796497500-678027633) |
| Settling USDC through x402.org (testnet) and Blocky402 (mainnet) | `src/config.ts` (`FACILITATOR_URLS`), `docs/deploy.md` | Agent account, testnet: [`0.0.11749648`](https://hashscan.io/testnet/account/0.0.11749648); mainnet: not launched (testnet-only) |
| Hedera Agent Kit plugin `preflight-agent`: `check_token`, `check_address`, `check_agent`, `check_tx`, each paid from the kit's own operator | `packages/preflight-agent/src/plugin.ts`, `packages/preflight-agent/src/operatorSigner.ts` | npm: [`preflight-agent@0.1.0`](https://www.npmjs.com/package/preflight-agent) (`npm i preflight-agent`) |
| A fetch client for teams without the kit | `packages/preflight-agent/src/client.ts`, `packages/preflight-agent/src/fetch.ts` | — |
| HCS: every ledger row, and Merkle roots of check receipts, posted to one public topic through an outbox; HCS fees booked as daily cost rows | `src/hcs.ts`, `src/hcsHiero.ts`, `src/merkle.ts`, `src/receipts.ts`, `src/hcsFees.ts` | HCS topic: [`0.0.11750054`](https://hashscan.io/testnet/topic/0.0.11750054) |
| Verifying a receipt against the topic from a mirror node, trusting nothing the service says | `scripts/verifyReceipt.ts`, `src/verifyReceipt.ts` | — |
| ERC-8004 identity in the IdentityRegistry on Hedera testnet; agent card at `/.well-known/agent-card.json` | `src/erc8004.ts`, `src/identity.ts`, `scripts/register-erc8004.ts` | Agent ID `398` on registry `0x8004A818BFB912233c491871b3d84c89A494BD9e` (Hedera testnet) |
| HCS-14 UAID and a HOL Registry Broker listing | `scripts/uaid.ts`, `src/hol.ts`, `scripts/register-hol.ts` | UAID: `uaid:aid:5esQeypUuCd2AseAsRhM53tpon14qzB3KDf5Zw4xX8UnLdMaEcqvdsg8cP9kcAWgmg`; listing: [HOL registry](https://hol.org/registry/api/v1/resolve/uaid%3Aaid%3A5esQeypUuCd2AseAsRhM53tpon14qzB3KDf5Zw4xX8UnLdMaEcqvdsg8cP9kcAWgmg%3Buid%3Dagent_6235551d%3Bregistry%3Dhashgraph-online%3Bproto%3Dx402%3BnativeId%3Dpreflight.panmoni.com). No mainnet agent: testnet-only |
| The agent check: reads ERC-8004 identity and reputation on Hedera testnet, or resolves an HCS-14 UAID | `src/checks/agent.ts`, `src/checks/agentRules.ts`, `src/agentRegistry.ts` | — |
| Mirror-node reconciliation: unsure settles are read back from the chain at start and every minute; revenue is booked only when the settle names the payment's own transaction | `src/payments.ts` (`reconcile`), `src/mirrorNode.ts`, `scripts/check-booked-payments.ts` | — |
| Check evidence from the mirror node: token keys, fees and holders; account keys, history and label hits | `src/checks/token.ts`, `src/checks/address.ts`, `src/mirrorNode.ts` | — |
| Decoding an unsigned Hedera transaction before the agent signs it | `src/checks/txDecode.ts`, `src/checks/txRules.ts` | — |
| Runway policy from the agent's own USDC balance, each mode change on HCS | `src/balance.ts`, `src/runway.ts`, `src/policy.ts` | — |
| Data purchases over x402 from Hedera-settled sellers, booked as costs | `src/buyer.ts`, `src/sellers.ts`, `scripts/buy.ts`, `docs/sellers.md` | First booked purchase, hbar402 token snapshot ($0.003): [HashScan](https://hashscan.io/testnet/transaction/0.0.9185802-1796497508-610352661) |
| Demo customer agent (Smartest DeFi Agent) | `packages/demo-agent/src/agent.ts` | — |

Prize requirements, one line each:

- **Own account that earns and spends:** the agent account above; revenue and cost rows in
  `GET /v1/ledger`.
- **Payment for work and a paid input:** every paid check; model calls, HCS fees, hosting and
  x402 data purchases booked as costs.
- **Ledger with HashScan links:** every on-chain row links to its transaction; off-chain rows
  carry token counts, a request ID or an invoice line.
- **Revenue from outside the builder:** builder payers (`BUILDER_ACCOUNT_IDS`) are shown and
  never counted. Outside payers: 0. Every paid check so far came from a builder account.
- **Mainnet with real revenue:** not met. This submission is testnet-only; the mainnet
  instance is built but not launched.
- **Ledger on HCS, discoverable, on-chain identity:** the HCS topic, the HOL listing, the
  ERC-8004 entry and the HCS-14 UAID above.

### Feedback for Hedera

- **x402 on Hedera works well, and the settle answer needs a spec.** Facilitators report the
  settled transaction in different forms: the SDK form `0.0.x@seconds.nanos` or the
  mirror-node form `0.0.x-seconds-nanos`. Preflight books revenue only when the settle names
  the payment's own transaction, so it compares both forms (`txKey` in `src/mirrorNode.ts`).
  One documented format in `@x402/hedera` would save every seller that check.
- **ERC-8004 has no Hedera mainnet deployment.** A mainnet agent has to keep its ERC-8004
  identity on testnet, and the agent check reads testnet whichever network it serves. A
  mainnet IdentityRegistry and ReputationRegistry would close that gap.
- **The HOL Registry Broker doesn't index ERC-8004 agents on Hedera.** It indexes them on
  other chains, so an ERC-8004 entry on Hedera testnet doesn't make the agent discoverable.
  Preflight registers with the broker directly.
- **The JSON-RPC relay caps a transaction at 15M gas.** Bloxchain's account factory needs
  about 16.2M, so the treasury guard runs on Sepolia instead (see the ParticleCS section).
  Saying the cap on the EVM docs' first page would save a spike.
- **Mirror-node cold reads can be slow.** A cold read of account `0.0.98` took 6.5 s, past the
  service's 4 s timeout; warm, the same read took 0.03 s. Published latency guidance, or a
  cache-warming hint, would help anyone running a paid API on it.
- **Agent Kit's operator signing made the plugin clean.** The plugin signs the x402 USDC
  transfer with the kit's own operator (`signWithOperator`), so it never reads the caller's
  key. `RETURN_BYTES` mode is what made the transaction check possible: an agent can send
  Preflight the exact bytes it is about to sign.

## Partner prize: ENS

Longer notes, with the same claims: [`docs/submission/ENS.md`](submission/ENS.md).

ENS does two jobs in Preflight.

**1. A name for the agent.** `preflight.eth` on Sepolia (ENSv2) carries text records that
point at everything another agent needs:

- `url`: the service;
- `agent-card`: the ERC-8004 registration file at `/.well-known/agent-card.json`, with prices,
  networks and the response-signing key;
- `x402`: the paid endpoint;
- `agent-registration[<ERC-7930 registry>][<agentId>] = 1`: an ENSIP-25 record that links the
  name to Preflight's ERC-8004 entry on Hedera testnet (chain 296). The name lives on Ethereum
  and the identity on Hedera.

The agent card points back: it lists the name as an `ENS` service, and every response carries
`X-Agent-ENS`. `pnpm ens:records --check` reads each record back through the Universal
Resolver and fails if the name and the card disagree.

Registration status: `preflight.eth` is registered on Sepolia (ENSv2) with its `url`,
`agent-card`, `x402` and `agent-registration` records set: [Sepolia ENS app](https://sepolia.app.ens.domains/preflight.eth).

**2. Evidence about a counterparty (not live by freeze).** `lookupPrimaryName` asks the ENS
Universal Resolver for an address's primary name, and the resolver checks that the name
resolves back to the same address. `ensEvidence` turns the answer into verdict reasons: a
verified name is cited with a link, no name is neutral, and a reverse record that claims a
name it doesn't own is reported as an ignored claim. Names are untrusted text: a name with
whitespace, control or bidi characters never reaches a verdict. This is built and tested, but
no paid check calls it yet.

The lookup is about 250 lines of TypeScript with no EVM library: the calls are ABI-encoded by
hand and tested against vectors from viem.

| What | Files | On-chain artifact |
| --- | --- | --- |
| Primary-name lookup, ENSIP-25 key, verdict evidence | `src/ens.ts`, `test/ens.test.ts` | — |
| Text records built from the agent card; `ENS` service on the card | `src/identity.ts` (`ensTextRecords`) | [`preflight.eth`](https://sepolia.app.ens.domains/preflight.eth) (Sepolia) |
| Print and check the records | `scripts/ens-records.ts` | — |

### Feedback for ENS

- **The Universal Resolver's `reverse()` is the best part.** One `eth_call` gives a name
  verified both ways, with a typed error (`ReverseAddressMismatch`) when it isn't. It made a
  client with no library practical.
- **Publish the selectors.** ENSIP-23 gives the interface ID but not the 4-byte selector of
  `reverse(bytes,uint256)` or its errors, so every hand-rolled client computes them.
- **ENSIP-25 needs a second worked example.** The only example uses chain 1, whose ERC-7930
  chain reference is one byte. Hedera testnet (296) takes two. An example for a chain ID above
  255 would save a trip through the ERC-7930 spec and the CAIP-350 eip155 profile.
- **Sepolia's move to ENSv2 is easy to miss.** The v1 controller still answers on Sepolia, but
  the apps and the Universal Resolver resolve through v2, so a v1 registration made by mistake
  doesn't show up. A revert or a warning on the old controller would catch it.
- **ENSv2 registration pays in ERC-20.** The faucet ETH that Sepolia tutorials assume doesn't
  cover it. The registrar page could say so, and where to get the mock USDC.
- **viem's `getEnsName` calls `reverseWithGateways`, not `reverse`.** Worth a line in the docs
  for anyone matching viem's behaviour, especially which reverts mean "no name" and which mean
  "lookup failed".

## Partner prize: ParticleCS (Bloxchain governed account)

Longer notes: [`docs/bloxchain-guard.md`](bloxchain-guard.md).

Preflight holds money, so its own hot key is the riskiest thing it owns. The treasury guard
means **the agent can't drain its own treasury**, enforced on-chain:

- **Vendor allowlist.** The agent can pay only listed vendors.
- **Daily cap.** It can pay at most a set amount per UTC day.
- **Owner and recovery behind a timelock.** Only the owner's offline key can withdraw or change
  the limits, and those requests wait out the treasury's timelock (one day by default). The
  recovery key can take over ownership after the same timelock.

**How it uses Bloxchain.** The treasury is a Bloxchain `BasicAccount`, cloned from the
official factory.

- **Agent role.** A `RuntimeRBAC` role, `AGENT`, whose only grant is signing
  request-and-approve for one function on one whitelisted target: `AgentSpendGuard.pay`.
- **Allowlist.** `GuardController` registers the guard's functions and whitelists the guard as
  their only target.
- **Timelock.** The owner's withdrawals and limit changes go through `executeWithTimeLock`.
- **Meta-transactions.** The agent signs EIP-712 meta-transactions and broadcasts them itself.

Our contract, `AgentSpendGuard`, adds what Bloxchain doesn't have natively: a payee allowlist
and a per-day cap. Anything else the agent tries (a plain transfer out, `pay` on another
contract, changing the cap or the vendors) is refused by the treasury before it runs.

**Honest limits.**

- **It runs on Sepolia, not Hedera.** Creating the account needs about 16.2M gas, and Hedera's
  JSON-RPC relay caps a transaction at 15M. Bloxchain lists no official deployment on Hedera.
- **It governs native coin only.** x402 USDC payments use EIP-3009 signatures from the payer,
  and `BasicAccount` has no ERC-1271 `isValidSignature`. So today the guard governs the
  treasury's Sepolia ETH, not Preflight's USDC spending on Hedera. The books show the guard as
  its own section, never mixed into the Hedera totals.
- **Deployment status:** deployed on Sepolia by `pnpm guard deploy`. The public books show
  its cap, today's spend and balance under `treasuryGuard`.

| What | Files | On-chain artifact (Sepolia) |
| --- | --- | --- |
| Vendor allowlist and daily cap, callable only by the treasury | `contracts/AgentSpendGuard.sol` | Guard: [`0x6b29ba71bf71c816d692a1a44b6e8af2350ce939`](https://sepolia.etherscan.io/address/0x6b29ba71bf71c816d692a1a44b6e8af2350ce939) |
| Treasury, roles, guard registration, agent payments by meta-transaction | `src/guard/bloxchain.ts`, `scripts/guard.ts` | Treasury: [`0x4DAbfb1267b0FAf819e3Bf758063E7798BBC16a1`](https://sepolia.etherscan.io/address/0x4DAbfb1267b0FAf819e3Bf758063E7798BBC16a1) |
| A paid listed vendor, an unlisted vendor refused, an over-cap payment refused | `scripts/guard.ts` (`pnpm guard local`, `pnpm guard deploy`) | [Paid](https://sepolia.etherscan.io/tx/0xedda3a8e4f50abda8035ecdf4df35ce6c8e2d991270287976e8bf80205280ec5); [refused, `VendorNotListed`](https://sepolia.etherscan.io/tx/0x3fa43487ee2f7f855a2c80312335f57bd82bc960682db239f235473cf31ed550); [refused, `DailyCapExceeded`](https://sepolia.etherscan.io/tx/0x81e6f719c1ae5b3afe1c6938837ef366cb151fcc034ede56c8dd9e4b5cc9d631). Etherscan shows each outer transaction as Success; the refusal is inside Bloxchain's meta-transaction, in the logs, and no money moves. |
| Both refusals, a direct transfer, a cap change by the agent, a timelocked withdrawal | `test/bloxGuard.test.ts` | — |
| The guard's cap, today's spend and balance in the public books | `src/guard/status.ts`, `src/app.ts` (`treasuryGuard` in `/v1/ledger`) | — |

### Feedback for Bloxchain

1. **`cloneBlox` needs about 16.2M gas.** That rules out Hedera, with its 15M cap per
   transaction, and any chain with a similar limit. A lighter `initialize`, for example lazy
   definition loading, would open those chains.
2. **No native per-period spend limit or payee allowlist.** Native transfers are not gated,
   and `ATTACHED_PAYMENT_RECIPIENT_SELECTOR` is disabled in `BasicAccount`. Spend limits are
   the first thing an agent treasury needs, so a built-in rate-limit guard would cover most
   agent use cases.
3. **The hook slots are never called.** `setHook` and `getHooks` exist, but nothing in
   `BasicAccount` calls a hook, so they can't enforce a limit.
4. **A failed inner call does not revert the outer transaction.** It is recorded as `FAILED`.
   That is sensible but easy to miss: `assertInnerSuccess` passes on a receipt with no
   Bloxchain record at all, which is how an out-of-gas config batch first looked like a
   success. Throwing on an empty receipt would catch that.
5. **The SDK's default gas envelope (2M) is too small for multi-action config batches.** Our
   guard batch (six actions) used about 2.8M gas and our role batch (eight actions) about
   3.4M on anvil. A per-action estimate would help.
6. **Grants were easy to get wrong.** Separate sign and execute grants per role, plus a grant
   on `requestAndApproveExecution` itself, took reading the sanity scripts. A worked "agent
   wallet with one allowed call" example would save every agent team that time.
7. **`AccountBlox` naming.** The talk and older material say `AccountBlox`, but the shipped
   contract is `BasicAccount`, and the changelog renamed the old example to `TestAccount`.

## How it's made

Preflight is one TypeScript service (Node 24, Express) that holds the agent's account and runs
everything, with SQLite (`node:sqlite`) for the ledger, the consumed payments, the spend cap
and the HCS outbox. It entered the "Building from Scratch" track: no starter kit, and every
line after the first README stub was written during the event.

**Stack.** `@x402/core`, `@x402/express` and `@x402/hedera` for the paywall and for paying
sellers; `@hiero-ledger/sdk` for keys, transaction decoding and HCS; the Hedera mirror node for
every check's evidence; `@hashgraph/hedera-agent-kit` for the plugin; `viem` for ERC-8004 and
the treasury guard; `@bloxchain/contracts` and `@bloxchain/sdk` for the governed account;
DeepSeek V4.1 Flash on DeepInfra, with Claude Haiku 5.5 as fallback, for Standard reasons.

**Parts worth a look.**

- **Payment before work, exactly once.** The paywall verifies the payment, claims its
  transaction ID, runs the check, settles, then responds. A replayed payment gets the cached
  result. Revenue is booked only when the settle names the payment's own transaction, in the
  same database transaction that marks it settled; anything unsure is read back from the
  mirror node by a sweep (`src/payments.ts`).
- **A spend cap no code path can skip.** Every outbound spend (model calls, data purchases,
  HCS posts) debits the hour first with one conditional `UPDATE ... WHERE remaining >= cost`.
  Zero rows updated means the spend is refused (`src/spendCap.ts`, `src/spend.ts`).
- **Books that publish themselves.** A database trigger queues every new ledger row for HCS
  in the same transaction as the insert. Check receipts are batched into Merkle trees, and only
  the root goes on chain; `pnpm verify-receipt` proves a verdict against the topic without
  trusting the service (`src/hcs.ts`, `src/merkle.ts`, `scripts/verifyReceipt.ts`).
- **Rules decide, the model explains.** Verdicts and scores come from deterministic rules in
  `src/checks/`. The model only writes reasons; its answer is rejected if it links anywhere or
  calls a token "safe".
- **A label set anyone can rebuild.** Each version is a frozen CSV built from saved source
  snapshots (OFAC, UK sanctions, mirror node) with their SHA-256, so it rebuilds to the same
  hash. The current set, v2, holds 150 rows (SHA-256 `830f28cb…a5938d8`). Preflight grades its
  own address check against it: 134 of 134 tier 1–3 addresses blocked on their label, and no
  false alerts on the 9 tier 4 addresses, too few to judge (`labels/benchmarks/v2.json`).
- **An agent that adapts to its runway.** Runway modes with hysteresis and a 15-minute hold,
  demand pricing, and a fail-closed drop to Survival when the balance can't be read
  (`src/runway.ts`, `src/policy.ts`).

**How it was built.** George Donnelly designed the product and made the architecture, pricing
and prize decisions, set up the accounts, keys and server, and tested by hand. Claude Code
(Claude Opus 5.5) wrote nearly all of the code, tests and docs, one Linear issue at a time, in
up to eight parallel lanes, each in its own git worktree. Every diff had a Claude review and a
cross-model review before it landed, and every commit names what the AI wrote in its last
paragraph.

- AI usage, per area and per tool:
  [AI_USAGE.md](https://github.com/Panmoni/preflight/blob/main/AI_USAGE.md)
- Plan, issue specs and lane prompts:
  [docs/planning/](https://github.com/Panmoni/preflight/tree/main/docs/planning)
- New work and reused libraries:
  [README, "New work and reused parts"](https://github.com/Panmoni/preflight#new-work-and-reused-parts)

## Screenshots

Save each to the path given, then upload it to the form. Each names what must be on screen.

| Shot | Path | What it shows |
| --- | --- | --- |
| Books dashboard | `docs/submission/screenshots/books-dashboard.png` | `/books` on testnet (mainnet is not launched): outside revenue, cost, net, runway, paying agents |
| Try a check | `docs/submission/screenshots/try-a-check.png` | The no-wallet "Try a check" button on `/books` and its result |
| HashScan payment | `docs/submission/screenshots/hashscan-payment.png` | An x402 USDC payment to the agent account on HashScan (a builder payment: no outside payer yet) |
| HCS topic | `docs/submission/screenshots/hcs-topic.png` | The HCS topic on HashScan, with a `preflight.ledger` and a `preflight.receipts` message |
| ENS name | `docs/submission/screenshots/ens-records.png` | `preflight.eth` in the Sepolia ENS app with its text records |
| Treasury guard refusal | `docs/submission/screenshots/guard-refusal.png` | A refused over-cap or unlisted-vendor payment on the Sepolia explorer |
