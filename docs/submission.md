# Preflight: ETHGlobal submission text

Paste-ready text for the Agentic Markets dashboard form. Each heading below names the form
field it fills.

- **Pending values** read `⟨PENDING: …⟩` and name what produces them. Fill each one before
  pasting, or cut the sentence that holds it.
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
sellers (first booked purchase: ⟨PENDING: HashScan link of the first `pnpm buy`⟩). Every spend debits an hourly cap first, in one conditional `UPDATE`, and is booked
as a cost row with its evidence.

**How it stays alive.** Every minute it reads its USDC balance and computes its runway
against the last 24 hours of net burn. As runway falls it moves from Healthy to Lean (dearer
Standard and Deep checks), Survival (Quick only) and Hibernate (no new work), and each change
is published to HCS.

**The books are public.** `GET /v1/ledger` and the `/books` dashboard show every revenue and
cost row, with HashScan links for on-chain rows. Ledger rows and Merkle roots of check
receipts post to a public HCS topic (⟨PENDING: `HCS_TOPIC_ID`⟩), so anyone can prove a
verdict was published and audit the totals without trusting the service.

**Live numbers** (from `GET /v1/ledger` at ⟨PENDING: time of export, UTC⟩):

| | Testnet | Mainnet |
| --- | --- | --- |
| Paid checks from outside payers | ⟨PENDING⟩ | ⟨PENDING⟩ |
| Distinct outside payers | ⟨PENDING⟩ | ⟨PENDING⟩ |
| Outside revenue (USD) | ⟨PENDING⟩ | ⟨PENDING⟩ |
| Costs (USD) | ⟨PENDING⟩ | ⟨PENDING⟩ |
| Net (USD) | ⟨PENDING⟩ | ⟨PENDING⟩ |
| Builder revenue, not counted (USD) | ⟨PENDING⟩ | ⟨PENDING⟩ |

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
and pays for its own inputs, and its books are public. Testnet stays up for free
integration; a second instance on Hedera mainnet settles real USDC (`0.0.456858`) through
Blocky402, with its own account, keys and ledger.

**Smartest DeFi Agent.** `packages/demo-agent/` is a small DeFi agent that pays Preflight
over x402 for a check on every token it is about to buy, and on the counterparty when the
trade names one. It refuses the trade on `block`, and it fails closed: no verdict, no trade.
Its trades are paper trades; its checks are real x402 payments on Hedera testnet. It pays from
a builder account, so its payments are shown in the books and never counted as revenue.

### Where Hedera is used

| What | Files | On-chain artifact |
| --- | --- | --- |
| x402 paywall on Hedera: verify, claim the payment's transaction, run the check, settle | `src/app.ts`, `src/payments.ts` | First outside paid check: ⟨PENDING: HashScan link⟩ |
| Settling USDC through x402.org (testnet) and Blocky402 (mainnet) | `src/config.ts` (`FACILITATOR_URLS`), `docs/deploy.md` | Agent account, testnet: ⟨PENDING: `PREFLIGHT_ACCOUNT_ID`⟩; mainnet: ⟨PENDING: `PREFLIGHT_MAINNET_ACCOUNT_ID`⟩ |
| Hedera Agent Kit plugin `preflight-agent`: `check_token`, `check_address`, `check_agent`, `check_tx`, each paid from the kit's own operator | `packages/preflight-agent/src/plugin.ts`, `packages/preflight-agent/src/operatorSigner.ts` | npm: ⟨PENDING: npm link for `preflight-agent`⟩ |
| A fetch client for teams without the kit | `packages/preflight-agent/src/client.ts`, `packages/preflight-agent/src/fetch.ts` | — |
| HCS: every ledger row, and Merkle roots of check receipts, posted to one public topic through an outbox; HCS fees booked as daily cost rows | `src/hcs.ts`, `src/hcsHiero.ts`, `src/merkle.ts`, `src/receipts.ts`, `src/hcsFees.ts` | HCS topic: ⟨PENDING: `HCS_TOPIC_ID`⟩ |
| Verifying a receipt against the topic from a mirror node, trusting nothing the service says | `scripts/verifyReceipt.ts`, `src/verifyReceipt.ts` | — |
| ERC-8004 identity in the IdentityRegistry on Hedera testnet; agent card at `/.well-known/agent-card.json` | `src/erc8004.ts`, `src/identity.ts`, `scripts/register-erc8004.ts` | Agent ID: ⟨PENDING: printed by `pnpm identity:register --send`⟩ |
| HCS-14 UAID for the mainnet agent, and a HOL Registry Broker listing | `scripts/uaid.ts`, `src/hol.ts`, `scripts/register-hol.ts` | UAID: ⟨PENDING⟩; listing: ⟨PENDING: HOL link⟩ |
| The agent check: reads ERC-8004 identity and reputation on Hedera testnet, or resolves an HCS-14 UAID | `src/checks/agent.ts`, `src/checks/agentRules.ts`, `src/agentRegistry.ts` | — |
| Mirror-node reconciliation: unsure settles are read back from the chain at start and every minute; revenue is booked only when the settle names the payment's own transaction | `src/payments.ts` (`reconcile`), `src/mirrorNode.ts`, `scripts/check-booked-payments.ts` | — |
| Check evidence from the mirror node: token keys, fees and holders; account keys, history and label hits | `src/checks/token.ts`, `src/checks/address.ts`, `src/mirrorNode.ts` | — |
| Decoding an unsigned Hedera transaction before the agent signs it | `src/checks/txDecode.ts`, `src/checks/txRules.ts` | — |
| Runway policy from the agent's own USDC balance, each mode change on HCS | `src/balance.ts`, `src/runway.ts`, `src/policy.ts` | — |
| Data purchases over x402 from Hedera-settled sellers, booked as costs | `src/buyer.ts`, `src/sellers.ts`, `scripts/buy.ts`, `docs/sellers.md` | First booked purchase: ⟨PENDING: HashScan link⟩ |
| Demo customer agent (Smartest DeFi Agent) | `packages/demo-agent/src/agent.ts` | — |

Prize requirements, one line each:

- **Own account that earns and spends:** the agent account above; revenue and cost rows in
  `GET /v1/ledger`.
- **Payment for work and a paid input:** every paid check; model calls, HCS fees, hosting and
  x402 data purchases booked as costs.
- **Ledger with HashScan links:** every on-chain row links to its transaction; off-chain rows
  carry token counts, a request ID or an invoice line.
- **Revenue from outside the builder:** builder payers (`BUILDER_ACCOUNT_IDS`) are shown and
  never counted. Outside payers: ⟨PENDING: count, and names of those who agreed to be named⟩.
- **Mainnet with real revenue:** the mainnet instance; its revenue is in the live numbers
  above.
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
