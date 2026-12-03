# x402 data sellers on Hedera

Preflight must pay for at least one input on Hedera from its own account (R4). It buys data
over x402 from other teams' services, and only data a check reads. This page lists the
sellers found, the order Preflight uses them in, and the ones it leaves out.

Probed Dec 2–3, 2026, with unpaid calls only. Every seller below answered with a valid x402 v2
`402` carrying Hedera terms.

## Fallback order

| # | Seller and product | Network | Price | Feeds | Status |
|---|---|---|---|---|---|
| 1 | hbar402 `token-snapshot` | testnet | $0.003 USDC | token check: supply, treasury, freeze/KYC posture, top holders | Payable by the buyer. Live 402 on Dec 3 |
| 2 | hbar402 `whale-watch` | testnet | $0.005 USDC | address check: large transfers and their counterparties | Payable by the buyer. Live 402 on Dec 3 |
| 3 | h402 `POST /api/protected/basic` | testnet | $0.0001 USDC | Standard-check inference | Live 402 on Dec 3. **Not payable as-is:** its terms carry no `extra.feePayer`, which the `@x402/hedera` client requires |
| 4 | Agent Weather `pulse/*` | **mainnet** | $0.001–0.003 USDC | nothing a check reads today | Left out: buying it only to show a payment would be a circular buy |

hbar402 is the primary R4 purchase. It is the only seller whose data the checks use, and one
team runs it. If hbar402 goes down, the checks read the same facts from the Hedera mirror node
for free, so verdicts do not depend on it. Only R4 does: h402 is then the second
Hedera-settled seller, once a Standard check sends its inference there and the buyer supports
terms with no fee payer.

Use the Vercel host for hbar402. Its custom domain, `hbar402.okeyamy.xyz`, redirects to itself.

## What the buyer will buy

`src/sellers.ts` lists every product the agent can buy. Each one names the check that reads its
data, and the buyer accepts nothing else. Each purchase:

1. takes the USDC term on the agent's network, never HBAR, so its cost in USD needs no price
   lookup;
2. refuses a price over `MAX_PURCHASE_USD` (default $0.01);
3. debits the hourly spend cap before it signs;
4. books the settled transaction as a `cost` row in the ledger, linked to HashScan.

## The first purchase

Once the agent account (`PREFLIGHT_ACCOUNT_ID`) holds testnet USDC:

```sh
pnpm buy                          # hbar402 token-snapshot of testnet USDC
pnpm buy whale-watch 0.0.5864587  # hbar402 whale-watch of an account
```

It prints the HashScan link, and the cost row shows on `GET /v1/ledger`.

## Bounty winners checked and left out

Pinout (compute rental), Tally (payment-scheme infrastructure; site down), Xorv (rented AI
quota; app down), Qisma (local demo with no hosted endpoint) and Mystic (VPN by the minute)
sell nothing a check reads. The CDP x402 Bazaar lists 16 Hedera services out of 93,168, and
all of them are Agent Weather on mainnet.
