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
