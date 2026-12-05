# Preflight: a hands-on walkthrough of the live system

A 15-minute tour of the live testnet service, in clicking order. Each stop says what to open,
what you will see, what it means, and why a judge cares. Do it once before recording the
video ([`video-script.md`](video-script.md)).

Values were checked against the live endpoints on 2026-12-05 at 22:00 UTC. Totals and row
counts move with every check; IDs, addresses and links do not.

## The accounts you will keep seeing

| ID | Who it is |
| --- | --- |
| `0.0.11749648` | Preflight's own agent account. Every payment lands here; every spend leaves from here. |
| `0.0.11750050` | The demo buyer behind Try a check. A builder account: shown in the books, never counted. |
| `0.0.11750048` | Another builder test payer (the first paid check on Dec 5). Also never counted. |
| `0.0.9185802` | The x402.org facilitator's fee payer. It submits each payment and pays the network fee. |
| `0.0.429274` | USDC on Hedera testnet. Every price is paid in it. |
| `0.0.9841120` | hbar402, a data seller Preflight pays over x402. |
| `0.0.11750054` | Preflight's public HCS topic: its books and receipts. |

## 1. The site and the books (3 min)

**Open** <https://preflight.panmoni.com/books>.

**You see**, top to bottom:

- **Try a check**: a form with *Check* (a token or an account), an ID box, *Tier* (Quick or
  Standard) and a *Try a check* button. The note under it reads "Quick $0.005, Standard $0.02,
  paid by the demo agent. $… left in today's demo budget; 10 checks an hour per visitor." The
  demo budget is $1 a day.
- **Testnet**: four numbers, *outside revenue*, *cost*, *net (outside revenue − cost)* and
  *runway · mode healthy*. Under them, one line: builder-controlled revenue (shown, never
  counted), the USDC balance and the 24-hour net burn.
- **By day**: one row per UTC day since Dec 3: outside, cost, net, builder.
- **Paying agents**: "No outside payers yet."
- **Recent checks**: when, check and tier, subject, verdict and score, price, payer
  (`builder`), and a HashScan link per payment.
- **Runway over time**: the mode changes. One so far: `healthy` at Dec 5 19:04, $20 balance.
- **HCS posts pending**: "None: every message has gone out", and a link to the HCS topic.

**Do this: run a Quick check.** Check *a token*, ID `0.0.429274`, Tier *Quick*, press *Try a
check*. In 5 to 10 seconds you see:

- **`WARN`**, then `score 55 of 100 · confidence high · token · quick · USDC · USD Coin ·
  0.0.429274`.
- **Reasons**, four lines: the issuer holds a freeze key, a supply key and an admin key, and
  the top 2 holders own 99% of the supply. All true of testnet USDC: Circle can freeze and
  mint it. A `warn` on USDC is the right answer; it tells the agent who holds power over it.
- **Evidence**: the HashScan token page and two mirror-node URLs. Every reason traces to a
  public source.
- **Paid $0.005000 USDC over x402 by the demo agent: payment on HashScan.** Open this in a new
  tab for stop 2.
- **HCS receipt: waiting for the next batch…** It changes to "batch root posted to topic
  0.0.11750054 as message #N" within about 10 minutes.
- **Check `<uuid>`, signed by Preflight's key `480e645a…2c07`.** Copy the check ID for stop 6.

**Then run a Standard check** on the same token. It costs $0.02 and takes longer. The score
drops to about 35 and the reasons read as prose: a model wrote them. The rules still set the
verdict; the model only explains it.

**Reload the page.** Your checks are at the top of *Recent checks*, and builder revenue went
up by $0.025. *Outside revenue* stays at $0.00: the demo buyer is a builder account.

**Why it matters.** A judge can pay for a real check without a wallet, and the books never
dress up the builder's own money as revenue. That honesty is the Most Profitable Agent pitch.

## 2. The payment on HashScan (2 min)

**Open** the *payment on HashScan* link from your Quick check. The one from the
verification run is
<https://hashscan.io/testnet/transaction/0.0.9185802-1796508010-497212161>.

**You see:**

- **Type** `CRYPTO TRANSFER`, **Result** `SUCCESS`.
- **Transaction ID** starts `0.0.9185802@…`. The ID names its fee payer, so `0.0.9185802` (the
  x402.org facilitator) paid the network fee, about 0.024 ℏ.
- **Token transfers**: `0.0.11750050` sends 0.005 of token `0.0.429274` (USDC), and
  `0.0.11749648` receives it. The mirror node stores this as 5,000 base units: USDC has 6
  decimals.
- **Hbar transfers**: only the fee, from `0.0.9185802` to the network.

**What it means.** The buyer signed a USDC transfer to Preflight and handed it over in the
x402 header. The facilitator checked it, submitted it and paid the gas. Preflight ran the
check only after it had verified the payment and claimed its transaction ID, so a replay gets
the cached answer, not a second check.

**Why it matters.** x402 on Hedera, end to end: payment before work, settled on chain in
seconds, buyer pays no gas, and the money goes straight from buyer to seller.

## 3. The ledger (2 min)

**Open** <https://preflight.panmoni.com/v1/ledger> (a JSON viewer helps; Firefox has one built
in).

**You see** these top-level fields:

- **`totals`**:
  - `outsideRevenueUsd`: `"0.000000"`. Payments from anyone the builder doesn't control. None
    yet.
  - `builderRevenueUsd`: the builder's own test payments, $0.025 before today's demo runs. Shown,
    never counted.
  - `costUsd`: about $0.50. Three days of hosting at $0.164384 a day is most of it.
  - `netUsd`: outside revenue minus cost, so negative: about −$0.50.
  - `internalTransfersInUsd` / `OutUsd`: zero. Moves between Preflight's own accounts.
- **`rows`**, newest first. Each row: `id`, `timestamp`, `kind` (`revenue_builder`,
  `revenue_external` or `cost`), `direction`, `counterparty`, `amount` and `asset`, `usdValue`,
  `purpose`, `txId`, `hashscanUrl` and `evidence`. Row IDs skip numbers; only the order
  matters.
- **`spendCap`**: this hour's budget for outbound spending, $0.50, with what is spent and left.
- **`hcs`**: the topic `0.0.11750054`, and `unposted: 0` (nothing waiting to go on chain).
- **`treasuryGuard`**: the Bloxchain guard on Sepolia (stop 11): `status: live`, daily cap
  0.001 SepoliaETH, today's spend, the treasury balance and its 86,400 s timelock.
- **`unbookedPayments`**, **`unsurePayments`**: both 0. A settled payment that could not be
  booked would show here, so revenue is never silently understated.

**The rows to read**, from the first Standard check on Dec 5 at 19:05:

| Row | Kind | Counterparty | USD | Purpose |
| --- | --- | --- | --- | --- |
| 7 | revenue_builder | `0.0.11750050` | 0.020000 | x402 payment for `/v1/check/token` |
| 6 | cost | deepinfra | 0.000179 | Standard-tier reasons (DeepSeek V4.1 Flash); evidence holds the token counts and request ID |
| 5 | cost | `0.0.9841120` | 0.003000 | x402 data for the token check: `hbar402:token-snapshot` |
| 4 | revenue_builder | `0.0.11750048` | 0.005000 | x402 payment for `/v1/check/token` |
| 1–3 | cost | Panmoni shared server | 0.164384 each | hosting, pro-rated per day; evidence names the invoice line |

Your Standard check from stop 1 wrote the same three rows at the top.

**Why it matters.** One Standard check earned $0.02 and spent about $0.0032 on its inputs:
data bought from another agent, and a model call. Every cost carries its evidence. The only
cost that loses money is hosting, which is why outside payers are what the business needs.

## 4. The hbar402 purchase on HashScan (1 min)

**Open** <https://hashscan.io/testnet/transaction/0.0.9185802-1796497508-610352661> (row 5's
`hashscanUrl`).

**You see** `SUCCESS`, and the mirror image of stop 2: `0.0.11749648` (Preflight) sends −3,000
USDC units, `0.0.9841120` (hbar402) receives +3,000. The same facilitator `0.0.9185802` paid the
fee.

**What it means.** For a Standard token check, Preflight buys the token's top holders from
hbar402 over x402 and uses them for the holder-concentration rule. Preflight is the buyer
here, paying the same way its own customers pay it. The spend first debits the hourly cap with
one conditional `UPDATE`; over the cap, no purchase.

**Why it matters.** An agent that earns and spends: it pays another agent for an input, and
the books show it with a HashScan link.

## 5. The HCS topic (1 min)

**Open** <https://hashscan.io/testnet/topic/0.0.11750054>.

**You see** the topic's messages by sequence number. Open any one to read its JSON:

| Messages | `type` | What it holds |
| --- | --- | --- |
| #1–#3 | `preflight.ledger` | The three hosting cost rows |
| #4 | `preflight.label_set` | Label set `v2` and its SHA-256 (`830f28cb…`) |
| #5 | `preflight.policy` | Mode start: `healthy` |
| #6–#9 | `preflight.ledger` | Rows 4–7 above |
| #10 | `preflight.receipts` | A Merkle `root` over 2 check receipts, with `count`, `from` and `to` |
| #11 on | `preflight.ledger`, `preflight.receipts` | Today's demo checks and their receipt batches |

**What it means.** A database trigger queues every ledger row for HCS in the same transaction
as the insert, so no row can skip the topic. Check results are batched: only the Merkle root
goes on chain.

**Why it matters.** Anyone can rebuild the books from the topic without trusting Preflight's
server.

## 6. A receipt and its signature (2 min)

**Open** `https://preflight.panmoni.com/v1/receipts/<check ID from stop 1>`.

**You see**, once the batch has posted (up to 10 minutes after the check):

- `checkId`, and `checkHash`: SHA-256 of the canonical JSON of your result, without its
  `receipt` and `signature` fields.
- `status`: `pending` until the batch seals, then `sealed`, then `posted`.
- `batch`: `root`, `leafIndex` and `leafCount`, the Merkle `proof` path, `topicId`
  `0.0.11750054`, `sequenceNumber` (the HCS message), the HCS `transactionId` and `postedAt`.
- `hcsHashscanUrl`: the HCS message on HashScan.

**Prove it against the chain**, from the repo:

```sh
HCS_TOPIC_ID=0.0.11750054 pnpm verify-receipt https://preflight.panmoni.com <checkId>
```

It fetches the receipt, walks the proof to the root, reads that message from the mirror node,
and exits 0 only if they match. The topic comes from you, never from the service.

**Check the signature.** The result is signed with Ed25519 over its canonical JSON (keys
sorted at every depth, `signature` left out). Save the Try a check answer and run this from the
repo (Node only, no dependencies):

```sh
curl -s -X POST https://preflight.panmoni.com/v1/try -H 'content-type: application/json' \
  -d '{"kind":"token","subject":"0.0.429274","tier":"quick"}' > /tmp/check.json
node -e '
const { createPublicKey, verify } = require("node:crypto");
const sort = (v) => Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v;
const { signature, ...signed } = JSON.parse(require("node:fs").readFileSync("/tmp/check.json", "utf8")).result;
const key = createPublicKey({ key: Buffer.from("302a300506032b6570032100" + signature.publicKey, "hex"), format: "der", type: "spki" });
console.log(verify(null, Buffer.from(JSON.stringify(sort(signed))), key, Buffer.from(signature.value, "base64")) ? "VALID " + signature.publicKey : "INVALID");'
```

It prints `VALID 480e645a711e058c1683a1689787ef40a5df75f99e13e6eab6e6ff470b482c07`. (The `curl`
is one more $0.005 builder check.)

**Why it matters.** Two proofs: the signature says Preflight said it, and the HCS receipt says
it said it at that time and can't take it back. The signing key holds no funds.

## 7. The agent card (1 min)

**Open** <https://preflight.panmoni.com/.well-known/agent-card.json>.

**You see:**

- `type`: the ERC-8004 registration-v1 schema; `name` `Preflight`; the one-line `description`.
- `services`: `web` (the site) and `ENS` (`preflight.eth`).
- `registrations`: registry `eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e`, `agentId`
  `398`. Chain 296 is Hedera testnet.
- `identity`: the card URL, the ERC-8004 entry, `uaid: null` (the UAID is not on the card yet)
  and `ens: preflight.eth`.
- `networks` `["hedera:testnet"]`, `payTo` `0.0.11749648`.
- `endpoints`: the four checks, each with its input fields and x402 terms: `exact` scheme,
  Quick $0.005, Standard $0.02 (Deep $0.10 for `/v1/check/tx`), settled in USDC.
- `signingKey.publicKey`: `480e645a…2c07`, "Response signing. This key holds no funds." The
  same key as the signature in stop 6.

**Why it matters.** Another agent can find Preflight, read its prices and verify its answers
from this one file, with no human in the loop.

## 8. ERC-8004 agent 398 (1 min)

**Open** the IdentityRegistry on HashScan: <https://hashscan.io/testnet/contract/0.0.7919997>
(EVM address `0x8004A818BFB912233c491871b3d84c89A494BD9e`).

**Read it directly** (no wallet needed):

```sh
curl -s https://testnet.hashio.io/api -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":"0x8004A818BFB912233c491871b3d84c89A494BD9e","data":"0xc87b56dd000000000000000000000000000000000000000000000000000000000000018e"},"latest"]}' \
  | jq -r .result | cut -c131- | xxd -r -p | tr -d '\0'; echo
```

`0xc87b56dd` is `tokenURI(uint256)` and `0x18e` is 398. It prints
`https://preflight.panmoni.com/.well-known/agent-card.json`: the on-chain entry points at the
card from stop 7, and the card points back at entry 398.

**Why it matters.** The agent's identity is on Hedera, in the shared ERC-8004 registry, not
only on its own website.

## 9. The HOL listing (30 s)

**Open**
<https://hol.org/registry/api/v1/resolve/uaid%3Aaid%3A5esQeypUuCd2AseAsRhM53tpon14qzB3KDf5Zw4xX8UnLdMaEcqvdsg8cP9kcAWgmg%3Buid%3Dagent_6235551d%3Bregistry%3Dhashgraph-online%3Bproto%3Dx402%3BnativeId%3Dpreflight.panmoni.com>.

**You see** JSON: `agent.name` `Preflight`, `uaid`
`uaid:aid:5esQeypUuCd2AseAsRhM53tpon14qzB3KDf5Zw4xX8UnLdMaEcqvdsg8cP9kcAWgmg`, `registry`
`hashgraph-online`, `protocol` `x402`, `endpoints.primary` the token check, `registeredAt` Dec 5
19:08 UTC, and capability labels such as `fraud_detection` and `security_monitoring`.

**Why it matters.** The Hashgraph Online Registry Broker is where Hedera agents look for each
other. It doesn't index ERC-8004 entries on Hedera, so Preflight registered directly with an
HCS-14 UAID.

## 10. preflight.eth (1 min)

**Open** <https://sepolia.app.ens.domains/preflight.eth> and go to the *Records* tab.

**You see** the text records:

| Key | Value |
| --- | --- |
| `url` | `https://preflight.panmoni.com` |
| `agent-card` | `https://preflight.panmoni.com/.well-known/agent-card.json` |
| `x402` | `https://preflight.panmoni.com/v1/check/token` |
| `agent-registration[0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e][398]` | `1` |

The long key is ENSIP-25: an ERC-7930 address for the registry on chain 296 (`0x0128`), then
agent ID `398`. The value `1` says "this name claims that entry".

**What it means.** The name lives on Ethereum (Sepolia, ENSv2) and the identity on Hedera.
The `agent-registration` record (ENSIP-25) ties the two together, and the agent card lists
the name back, so neither can claim the other alone. `pnpm ens:records --check` reads every
record through the Universal Resolver and fails if the name and the card disagree.

**Why it matters.** The ENS prize: a human-readable name another agent can resolve to the
service, its card, its paid endpoint and its on-chain identity.

## 11. The Bloxchain treasury guard (2 min)

**Open** the treasury
<https://sepolia.etherscan.io/address/0x4DAbfb1267b0FAf819e3Bf758063E7798BBC16a1> and the guard
<https://sepolia.etherscan.io/address/0x6b29ba71bf71c816d692a1a44b6e8af2350ce939>. Then the
three transactions:

All three were sent on Dec 5 between 20:21 and 20:22 UTC, from the agent's key
`0x0117…d5b9` to the treasury, with 0 ETH attached. All three say **Status: Success**.

| Tx | What the agent asked | What the Logs tab shows |
| --- | --- | --- |
| [Paid](https://sepolia.etherscan.io/tx/0xedda3a8e4f50abda8035ecdf4df35ce6c8e2d991270287976e8bf80205280ec5) | Pay listed vendor `0x1dde…a913` 0.0005 ETH | The guard's `Paid` event (vendor, 0.0005 ETH, today's spend 0.0005). 0.0005 ETH moves treasury → guard → vendor. The treasury's last log has empty data: no error. |
| [Refused, unlisted](https://sepolia.etherscan.io/tx/0x3fa43487ee2f7f855a2c80312335f57bd82bc960682db239f235473cf31ed550) | Pay `0x…dEaD`, not on the list | No `Paid`, no transfer. The treasury's last log carries the error `0x1213c842` = `VendorNotListed(address)`, with `0x…dEaD`. |
| [Refused, over cap](https://sepolia.etherscan.io/tx/0x81e6f719c1ae5b3afe1c6938837ef366cb151fcc034ede56c8dd9e4b5cc9d631) | Pay a listed vendor 0.0005 ETH + 1 wei, with 0.0005 ETH left today | No `Paid`, no transfer. The last log carries `0x6e58bce9` = `DailyCapExceeded(uint256,uint256,uint256)`: the day, the amount asked and the amount left. |

Etherscan may show the log's data as raw hex. Look for the error selector (`1213c842` or
`6e58bce9`) inside it; the paid transaction's log has no error bytes.

**Why "refused" shows Success.** The agent doesn't call the treasury directly. It signs an
EIP-712 meta-transaction and broadcasts it; the treasury, a Bloxchain `BasicAccount`, runs the
inner call to `AgentSpendGuard.pay`. When the guard refuses (`VendorNotListed`,
`DailyCapExceeded`), Bloxchain records the operation as `FAILED` and does not revert the outer
transaction. So Etherscan shows *Success* for the envelope, the refusal is in the *Logs* tab,
and no ETH moves.

**Why it matters.** The agent can't drain its own treasury, enforced on chain: it can pay only
listed vendors, up to a daily cap, and only the owner's offline key (after a one-day timelock)
can withdraw or change the limits. Honest limits: it runs on Sepolia because Bloxchain's
account needs about 16.2M gas and Hedera's relay caps a transaction at 15M, and it guards
Sepolia ETH, not the USDC on Hedera.

## 12. The npm package (1 min)

**Open** <https://www.npmjs.com/package/preflight-agent>. Version `0.1.0`: "Hedera Agent Kit
plugin and fetch client for Preflight".

**Install and use it**, without the Agent Kit:

```ts
// npm i preflight-agent
import { createPreflight } from "preflight-agent/fetch";

const preflight = createPreflight({
  accountId: process.env.ACCOUNT_ID!,   // your Hedera testnet account; it pays in USDC
  privateKey: process.env.PRIVATE_KEY!, // signs locally, never sent
  baseUrl: "https://preflight.panmoni.com",
});

const check = await preflight.checkToken({ tokenId: "0.0.429274" });
if (check.verdict === "block") throw new Error(check.reasons.join(" "));
```

With the Agent Kit, add `preflightPlugin({ baseUrl, maxPaymentUsd: 0.02 })` to the toolkit's
`plugins`. The agent gets `check_token`, `check_address`, `check_agent` and `check_tx`, each
paid from the kit's own operator: the plugin asks the client to sign one USDC transfer and
never reads the key.

**Why it matters.** Integration is one install and three lines. The client refuses to sign a
price above `maxPaymentUsd`, and never pays the network fee.

## Before you record

- Re-run one Quick check so *Recent checks* shows a fresh row.
- Note today's totals from `/books`: the video says the real numbers.
- If the Try a check note says today's free checks are used up, the budget resets at 00:00
  UTC.
