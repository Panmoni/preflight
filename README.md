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

## License

MIT — see [LICENSE](LICENSE).
