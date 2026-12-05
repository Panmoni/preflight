# preflight-agent

```ts
import { preflightAgentPlugin } from "preflight-agent";
import { HederaLangchainToolkit } from "@hashgraph/hedera-agent-kit-langchain";
const toolkit = new HederaLangchainToolkit({ client, configuration: { plugins: [preflightAgentPlugin] } });
```

Your agent now has `check_token`, `check_address`, `check_agent` and `check_tx`, and each call pays Preflight from
`client`'s account.

Set `PREFLIGHT_URL` to Preflight's address first. Fund the paying testnet account from the
[Hedera faucet](https://portal.hedera.com/faucet) (HBAR) and the
[Circle faucet](https://faucet.circle.com) (USDC: choose Hedera, and associate token
`0.0.429274` first). One faucet drop of 1 USDC buys 200 Quick checks.

## What it is

Preflight is the check agents run before they pay. Before your agent buys a Hedera token or
pays an account, it asks Preflight for a verdict (`allow`, `warn` or `block`) with reasons and
links to the evidence. Each check costs cents or less in USDC, paid over
[x402](https://x402.org) from your own account.

What sets it apart from other x402 "preflight" packages (`preflight-x402`, `@paystage/preflight`):

- **Hedera-native token checks.** It reads HTS admin, freeze, wipe, supply and pause keys,
  custom fees and holder concentration from the mirror node.
- **Verdicts cite evidence.** Every reason links to the HashScan or mirror-node data it rests
  on, and every result is signed with Preflight's Ed25519 key.
- **Public books.** Preflight publishes every payment in and out at `/v1/ledger`, so you can
  see what it earns and spends.

| Tool | Checks | Quick (base $0.005) | Standard (base $0.02) |
| --- | --- | --- | --- |
| `check_token` | A Hedera token ID | Rules on mirror-node data | Same rules, reasons written by an LLM |
| `check_address` | A Hedera account ID or 0x EVM address | Rules on mirror-node data | Same rules, plus a summary of recent transactions |
| `check_agent` | An ERC-8004 agent ID (Hedera testnet) or an HCS-14 UAID | The identity resolves and its registration file points back at it | Adds ERC-8004 reputation feedback and the USDC payments its wallet received |

`check_tx` takes a frozen, unsigned transaction (the kit's `RETURN_BYTES` output, as hex or
base64) and sells one tier, Deep (base $0.10): it decodes the transaction, compares it with
the payer's history and says in plain language what it does. Preflight's verdict names the
SHA-256 of the bytes it read; the tool compares that with the SHA-256 of the bytes you passed,
and on a difference it returns `hash_mismatch` instead of a verdict. It also refuses an answer
that is not a Deep tx verdict (`malformed_result`). On `block`, or on any error, do not sign;
otherwise sign only the bytes you checked, unchanged.

Prices are base prices. Preflight raises them in Lean mode (Standard and Deep +25%) and under
heavy demand; `GET /v1/policy` shows the current ones. The default caps, $0.05 a check and
$0.20 a Deep check, cover both at default settings.

## Install

```sh
npm install preflight-agent@0.1.0 @hashgraph/hedera-agent-kit @hashgraph/hedera-agent-kit-langchain @hiero-ledger/sdk zod
```

Node 20 or later. ESM only.

## With the Hedera Agent Kit

`preflightAgentPlugin` pays with the operator of the client you give the kit. Your key stays
with the client: the plugin asks it to sign one USDC transfer per check, and never reads the key.

```ts
import { Client, PrivateKey } from "@hiero-ledger/sdk";
import { HederaLangchainToolkit } from "@hashgraph/hedera-agent-kit-langchain";
import { preflightPlugin } from "preflight-agent";

const client = Client.forTestnet().setOperator(
  process.env.ACCOUNT_ID!,
  PrivateKey.fromStringECDSA(process.env.PRIVATE_KEY!),
);

const toolkit = new HederaLangchainToolkit({
  client,
  configuration: {
    plugins: [preflightPlugin({ baseUrl: "https://<preflight host>", maxPaymentUsd: 0.02 })],
  },
});
```

`preflightPlugin(options)` takes:

| Option | Default | Meaning |
| --- | --- | --- |
| `baseUrl` | `PREFLIGHT_URL` | Preflight's origin. https, or http on localhost |
| `maxPaymentUsd` | `0.05` | Refuse a token, address or agent check priced above this |
| `maxDeepPaymentUsd` | `0.20` | Refuse a Deep transaction check (`check_tx`) priced above this |
| `signer` | the client's operator | An x402 `ClientHederaSigner`, for a client with no operator key (for example in `RETURN_BYTES` mode) |

Each tool returns `{ raw, humanMessage }`, as the kit's own tools do. `raw` holds the signed
result plus `payment`: the Hedera transaction that paid for it, and `settled` (true when
Preflight's receipt names that transaction). On a failure `raw.status` is `"ERROR"`, and
`raw.paymentTx` names the payment if one was already sent.

## Without the kit

```ts
import { createPreflight } from "preflight-agent/fetch";

const preflight = createPreflight({
  accountId: process.env.ACCOUNT_ID!, // pays, in USDC
  privateKey: process.env.PRIVATE_KEY!, // DER hex, or raw ECDSA hex; it signs locally
  baseUrl: "https://<preflight host>",
});

const result = await preflight.checkToken({ tokenId: "0.0.456858" });
if (result.verdict === "block") throw new Error(result.reasons.join(" "));

await preflight.checkAddress({ address: "0.0.1234", tier: "standard" });
await preflight.checkAgent({ agentId: 12 }); // or { uaid: "uaid:aid:..." }
await preflight.checkTx({ transaction: frozenTx.toBytes() }); // or hex or base64
```

`createPreflight` needs only `preflight-agent`; the kit, `@hiero-ledger/sdk` and `zod` are
optional peers. A failed check throws `PreflightError` with Preflight's `status`, `code` and
`message`, plus `paymentTx` when a signed payment had already been sent.

## Money safety

- **Capped per check.** The client signs a payment only in USDC on your network, and only up to
  `maxPaymentUsd` (`maxDeepPaymentUsd` for a Deep check). A higher price is refused before
  anything is signed.
- **A transaction verdict covers your bytes.** `check_tx` sends the bytes as hex, so Preflight
  reads exactly what was hashed, and refuses a verdict whose `transaction.bytesSha256` differs.
  The check runs on Preflight's answer, so the payment for a refused verdict is already spent;
  the error names it.
- **You never pay the network fee.** Terms that put the paying account in the transaction ID's
  fee-payer slot, in any spelling, are refused, since anyone holding such a transfer could
  submit it. The paying account must be a plain ID like `0.0.1234`, not an EVM address or
  alias. Every signed transfer is read back before it is sent.
- **Errors should not be charged.** Bad input is refused before the 402. Preflight's x402
  middleware settles only a successful answer, so an error answer leaves the payment unsettled.
  Any failure after the payment left (an error answer, a timeout) names the transaction and
  the time until which it can still settle (about two minutes). Check it on HashScan after
  that, before paying again.
- **No redirects.** A redirect would carry the signed payment to another host, so it fails.
- **Network is fixed by the client.** With the built-in signers, a testnet client never signs
  a mainnet payment. A custom `signer` must sign for the client's network.
- **Return-bytes mode is respected.** When the kit runs in `returnBytes` mode, the tools do not
  sign with the operator; they pay only through a `signer` you pass.

## Result

```json
{
  "check": "token",
  "tier": "quick",
  "verdict": "warn",
  "score": 40,
  "confidence": "medium",
  "reasons": ["The token has an active wipe key, so its issuer can remove it from any holder."],
  "findings": [{ "code": "wipe_key", "severity": "high" }],
  "evidence": ["https://hashscan.io/testnet/token/0.0.456858"],
  "signature": { "alg": "ed25519", "publicKey": "…", "value": "…" },
  "payment": { "transaction": "0.0.9185802@1764786300.123456789", "settled": true }
}
```

`score` runs from 0 (no evidence of risk) to 100. The signature covers the result without its
`signature` and `payment` fields; Preflight's agent card publishes the key.

## License

MIT
