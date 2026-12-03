# Preflight ✈️

**The check agents run before they pay.**

Preflight is a self-funding, x402-paid risk-check agent on Hedera. Before an agent pays a
counterparty, it asks Preflight for a risk verdict and pays a fraction of a cent for the answer.

Built for ETHGlobal Agentic Markets (Dec 3–6, 2026), From Scratch track.

Status: hacking started Dec 3 12:00 COT. Code lands in small commits from here on.

- Pre-event plan: [`docs/planning/`](docs/planning/)
- AI usage: documented per file in `AI_USAGE.md` (added during the build)

## Run it

Node 24 and pnpm.

```sh
pnpm install
cp env.example .env           # set PREFLIGHT_ACCOUNT_ID to the agent's testnet account
pnpm start                    # reads .env if present
```

`POST /v1/check/token` with `{"tokenId":"0.0.429274"}` returns HTTP 402 and x402 payment
terms. Paid, it returns the check result. Payment settles in USDC on Hedera testnet through
`x402.org/facilitator`, with Blocky402 testnet as backup.

Paid flow: verify → claim the payment's transaction ID → run the check → settle → respond. A
replayed payment gets the cached result and does no new work. Rate limits run per IP before
the 402 and per payer after it.

```sh
pnpm test     # unit and payment-flow tests
pnpm smoke    # one paid testnet call against the running service; prints the HashScan link
```

The smoke script pays from `SMOKE_PAYER_ACCOUNT_ID`, a funded testnet buyer account that
holds testnet USDC, separate from the agent's account.

## The books

`GET /v1/ledger` is free. It returns every ledger row, totals by kind, and the current hour's
spend cap. Each row has a timestamp, direction, counterparty, amount, asset, USD value,
purpose and evidence.

- **Four kinds, kept apart:** outside revenue, builder-controlled revenue (shown, never
  counted), costs, and internal transfers such as top-ups. Net is outside revenue minus costs.
- **On-chain rows** link to HashScan. Each settled payment writes its revenue row in the same
  transaction that marks it settled. Payers listed in `BUILDER_ACCOUNT_IDS` count as builder
  revenue. If that row cannot be written, the payment still records as settled, the ledger
  shows it under `unbookedPayments`, and the next start writes the row.
- **Off-chain rows** carry their own evidence: token counts and a request ID for inference, or
  the invoice line for hosting. Hosting is pro-rated to one row per UTC day.
- **Hourly spend cap:** every outbound spend must debit the hour first with one conditional
  `UPDATE` (`remaining >= cost`). Zero rows updated means the spend is refused and logged.
  `SPEND_CAP_USD_PER_HOUR` sets it; the default is $0.50. No spend path exists yet; each one
  calls `debit()` before it pays.

Schema version 2 added the ledger's dedupe key. A local database from an earlier build refuses
to open: delete `./data/preflight.sqlite` and restart.

## Identity

`GET /.well-known/agent-card.json` is free. It is an ERC-8004 registration file that also lists
the paid endpoints, prices, networks and the response-signing public key. Every response
carries `X-Agent-Card`, plus `X-Agent-ERC8004` and `X-Agent-UAID` once set, and a paid result
carries the same identity in its `agent` field.

```sh
pnpm identity:register          # dry run: checks the live card, simulates on testnet
pnpm identity:register --send   # registers in the ERC-8004 IdentityRegistry on Hedera testnet
pnpm identity:uaid              # prints the HCS-14 UAID for the mainnet agent (no transaction)
```

Set `PUBLIC_BASE_URL` to the public https origin first; the card's URLs and the agentURI come
from it. Registration is signed by a dedicated owner account (`ERC8004_OWNER_ACCOUNT_ID`), never
the payment account. After registering, the script clears the registry's `agentWallet`, so the
card's `payTo` is the only payee. Set the printed `ERC8004_AGENT_ID` and `HCS14_UAID` in the service's environment. With
`ERC8004_AGENT_ID` already set, `identity:register` updates the agentURI instead.

Deploying to the VPS with Kamal: [docs/deploy.md](docs/deploy.md).

## License

MIT — see [LICENSE](LICENSE).
