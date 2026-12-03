# Preflight demo customer agent

A small DeFi agent that buys a Preflight check before every trade. It is the builder's own
customer: it shows how an agent uses Preflight, and it enters the Smartest DeFi Agent track.

For each trade in its plan, the agent:

1. Pays Preflight over x402 for a check on the token it is about to buy, in USDC on Hedera
   testnet, from its own account.
2. Checks the trade's counterparty too, when the trade names one. It skips this second check
   once the token is blocked, so it never pays for a check it cannot use.
3. Refuses the trade on `block`. It also refuses when a check returns no verdict: it fails
   closed and never trades blind. On `warn` it trades and logs the reasons.

Trades are paper trades. The agent logs the swap it would make and sends nothing else on chain.
The checks are real payments.

## Its payments are never counted as revenue

The demo pays from an account the builder controls. Preflight's ledger books payments from
any account in `BUILDER_ACCOUNT_IDS` as builder revenue, shown in the books and never counted.
The demo refuses to start unless `DEMO_ACCOUNT_ID` is in that list, written exactly as the
ledger matches it (`0.0.1234`, no leading zeros). Put the same account in the server's
`BUILDER_ACCOUNT_IDS` too.

## Run it

```sh
pnpm --dir packages/preflight-agent install && pnpm --dir packages/preflight-agent build
pnpm --dir packages/demo-agent install
pnpm --dir packages/demo-agent start              # runs trades.json
pnpm --dir packages/demo-agent start my-plan.json # or your own plan
```

`pnpm start` reads the repo's `.env`, then `packages/demo-agent/.env`. It needs:

| Variable | What |
| --- | --- |
| `PREFLIGHT_URL` | Preflight's origin |
| `DEMO_ACCOUNT_ID` | The paying testnet account, like `0.0.1234` |
| `DEMO_PRIVATE_KEY` | Its key: DER hex, or raw 64-char ECDSA hex |
| `BUILDER_ACCOUNT_IDS` | Must list `DEMO_ACCOUNT_ID` |
| `DEMO_TIER` | `quick` (default) or `standard` |

Fund the account with testnet HBAR from the [Hedera faucet](https://portal.hedera.com/faucet)
and USDC from the [Circle faucet](https://faucet.circle.com) (associate token `0.0.429274`
first). A Quick check costs about $0.005, so 1 USDC covers about 200 of them.

## Trade plan

A JSON array. Each trade buys `amountUsd` of `tokenId`; `counterparty` (an account ID or 0x
address) and `note` are optional.

```json
[
  { "note": "USDC", "tokenId": "0.0.429274", "amountUsd": 0.5 },
  { "note": "no such token", "tokenId": "0.0.1", "amountUsd": 0.5 }
]
```

The example plan tries testnet USDC, then a token that does not exist. USDC's verdict rests on
live mirror-node data: its issuer control keys alone make it at least a `warn`, so expect the
agent to trade it and log those reasons. Preflight always blocks the missing token, so the
second trade is always refused.
