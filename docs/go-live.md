# Go-live steps only George can do

Each step needs a key, funds, a dashboard or a post in George's name. Where a step can be
scripted, `scripts/go-live.sh <step>` runs it; it prints what it would do unless given `--run`.

## 1. First x402 data purchase (R4, PAN-592)

The testnet service buys hbar402's token snapshot on every Standard token check, once it holds
the testnet agent's paying key. Details: [sellers](sellers.md).

1. Put the testnet agent account's key in Infisical `prod` as `PREFLIGHT_PRIVATE_KEY` (the key
   of `PREFLIGHT_ACCOUNT_ID`, PAN-543). Mainnet never reads it.
2. Associate the agent account with testnet USDC and fund it with at least $1 of testnet USDC
   from the Circle faucet (`https://faucet.circle.com`, Hedera testnet):
   `scripts/go-live.sh usdc-associate --run`
3. Redeploy the testnet service: `scripts/go-live.sh deploy --run`. Its boot log shows
   `x402_data_buying` with `enabled: true`.
4. Make the first purchase through Try a check and confirm the cost row:
   `scripts/go-live.sh first-purchase --run`. It prints the row's HashScan link.
5. Ask the Hedera Discord (`#x402` or `#developer-general`) for other Hedera-settled data
   sellers, with this post:

   > Building Preflight, an x402 risk-check agent on Hedera for ETHGlobal Agentic Markets. It
   > buys its own inputs over x402 on Hedera, today hbar402's token snapshot. Does anyone sell
   > Hedera-settled data an agent could use for token, account or transaction risk (labels,
   > holder data, transfer history, sanctions)? Testnet or mainnet, USDC terms preferred.
