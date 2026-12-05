# x402 data sellers on Hedera

Preflight must pay for at least one input on Hedera from its own account (R4). It buys data
over x402 from other teams' services, and only data a check reads. This page lists the
sellers found, the order Preflight uses them in, and the ones it leaves out.

Probed Dec 2–3, 2026, with unpaid calls only. Every seller below answered with a valid x402 v2
`402` carrying Hedera terms. The full probe notes are the Dec 2 seller-hunt comment on PAN-547
in Linear. Prices are read from each seller's live terms.

All payable products are on testnet. With `HEDERA_NETWORK=hedera:mainnet` the buyer refuses
them, and no mainnet seller sells data a check reads.

## Fallback order

| # | Seller and product | Network | Price | Feeds | Status |
|---|---|---|---|---|---|
| 1 | hbar402 `token-snapshot` | testnet | $0.003 USDC | token check: top holders, for holder concentration | **Bought** by every Standard token check on testnet. Live 402 on Dec 5 |
| 2 | hbar402 `whale-watch` | testnet | $0.005 USDC | nothing yet: the address check does not read it | Left out of `src/sellers.ts` until the address check reads it |
| 3 | h402 `POST /api/protected/basic` | testnet | $0.0001 USDC | Standard-check inference | Live 402 on Dec 3. **Not payable as-is:** its terms carry no `extra.feePayer`, which the `@x402/hedera` client requires |
| 4 | Agent Weather `pulse/*` | **mainnet** | $0.001–0.003 USDC | nothing a check reads today | Left out: buying it only to show a payment would be a circular buy |

hbar402 is the primary R4 purchase. It is the only seller whose data a check reads, and one
team runs it. The token check does not depend on it for a verdict: the same holders are on the
Hedera mirror node for free, so a check whose buy fails scores them from the mirror instead. If hbar402 goes down, h402 is the second Hedera-settled seller for R4,
once a Standard check sends its inference there and the buyer supports terms with no fee
payer.

The buyer pins each seller's payee account. If hbar402 changes it, buys fail with a `terms`
error until `src/sellers.ts` is updated.

Use the Vercel host for hbar402. Its custom domain, `hbar402.okeyamy.xyz`, redirects to itself.

## When the agent buys

A Standard token check on the testnet service buys hbar402's `token-snapshot` for the token it
checks, and scores holder concentration on the snapshot's top ten holders (PAN-592). It
converts their balances to the mirror's units through the snapshot's own total supply. The
answer's `evidence` then holds the HashScan link to the agent's payment in place of the
mirror's holder query. It does not buy on Quick, for an NFT, for a token with no supply, or
for a token that does not exist: none of those reads holders.

Buying needs `PREFLIGHT_PRIVATE_KEY` in the service's environment. Without it, or on mainnet,
the check reads holders from the mirror node and logs `x402_data_buying` as disabled at boot.
A buy that fails, or whose data is unreadable, falls back to the mirror's holders and logs
`paid_holders_failed` or `paid_holders_unreadable`; a paid buy is still booked. The check waits
20 seconds for a buy, then scores on the mirror's holders and logs `paid_holders_late`; the buy
runs on and is booked when it settles.

The buy comes before the LLM call and before the customer's payment settles, so a check that
fails after it has paid for data with no revenue against it. A usable snapshot is therefore
reused for the same token for ten minutes, so a retry does not buy it again. No buy starts
unless the hourly spend cap has room for the buy plus $0.05 for the LLM call; otherwise the
check logs `paid_holders_skipped` and uses the mirror's holders.

The seller learns which token was checked. The public ledger row does not name it.

## What the buyer will buy

`src/sellers.ts` lists every product the agent can buy. Each one names the check that reads its
data, and the buyer accepts nothing else. Each purchase:

1. takes the USDC term on the agent's network, never HBAR, so its cost in USD needs no price
   lookup, and refuses terms paying anyone but the pinned payee;
2. refuses a price over `MAX_PURCHASE_USD` (default $0.01);
3. debits the hourly spend cap before it signs;
4. logs the signed transaction's ID before sending it;
5. books that transaction as a `cost` row linked to HashScan, once the seller's receipt names
   it. The public row names the product and check, not the token or account looked up.

A buy that may have settled without a row is logged as `x402_purchase_unbooked` with its
transaction ID. Booking trusts the seller's receipt that the transaction settled; the mirror
node is not checked yet, so a lying seller can only make the books overstate a cost. The
buyer also refuses terms that would make the agent pay the network fee.

## The first purchase

Once the testnet agent account (`PREFLIGHT_ACCOUNT_ID`) holds testnet USDC and the service has
its `PREFLIGHT_PRIVATE_KEY`, run one Standard token check on the testnet service, for example
through Try a check. The cost row shows on `GET /v1/ledger`, linked to HashScan. The steps are
in [go-live](go-live.md).

To test the seller by hand, outside the service:

```sh
pnpm buy                          # hbar402 token-snapshot of testnet USDC
```

It prints the HashScan link and books the cost in the `DATABASE_PATH` it runs against. It exits
1 whenever the cost is not booked.

## Bounty winners checked and left out

Pinout (compute rental), Tally (payment-scheme infrastructure; site down), Xorv (rented AI
quota; app down), Qisma (local demo with no hosted endpoint) and Mystic (VPN by the minute)
sell nothing a check reads. The CDP x402 Bazaar lists 16 Hedera services out of 93,168, and
all of them are Agent Weather on mainnet.
