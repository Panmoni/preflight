# Preflight label set

The address check's evidence. Each row cites its source. Every verdict names the
label-set version it used. Versions are frozen: a new listing means a new
version, never an edit.

## v2 (current)

| | |
| --- | --- |
| Version | `v2`, built from snapshot `2026-12-03c` |
| SHA-256 of `sets/v2/set.csv` | `830f28cb6f6f3ec19f3de977c97664853727d912f84f3db921a181f09a5938d8` |
| Rows | 150: tier 1 = 134, tier 2 = 0, tier 3 = 5, tier 4 = 9, tier 5 = 2 |
| HCS | Queued on startup, as for v1 |

v2 keeps every v1 source (the OFAC, UK and issuer counts are unchanged) and adds:

- **Tier 3, exploits.** 5 listed in `curated.json`, 5 confirmed: the report's named
  transaction succeeded on the mirror node and involves the account.
- **Tier 5, hop exposure.** Traced from the 5 tier 3 accounts, none truncated: 2 accounts
  1 hop out, 0 at 2 hops. `0.0.2022732`, created four days after the 2023 exploit, took
  $20,338.71 in HBAR from the attacker. 206 payments were skipped as dust (under $100)
  and 72 as tokens with no price. Tracing stopped at 6 contracts and 5 exchanges
  (`0.0.1325168`, `0.0.180409`, `0.0.16952`, `0.0.3824814`, `0.0.4735544`).

Self-benchmark (`labels/benchmarks/v2.json`, `pnpm labels:benchmark v2`): the Quick
address check blocks all 134 tier 1–3 addresses (5 of 5 tier 3, too few to judge) and
allows all 9 tier 4 accounts. It does not grade tier 5.

## v1

| | |
| --- | --- |
| Version | `v1`, built from snapshot `2026-12-03` |
| SHA-256 of `sets/v1/set.csv` | `ad65c2e7fde886ea837cacac0003637c47065508a9678d7beaac1cb743dc270a` |
| Rows | 143: tier 1 = 134, tier 2 = 0, tier 3 = 0, tier 4 = 9, tier 5 = 0 |
| HCS | The service queues the hash for the HCS topic on startup (message type `preflight.label_set`) |

Counts behind the rows (full detail in `sets/v1/manifest.json`):

- **OFAC SDN**, published 2026-12-02. 19,630 records published and 19,630 parsed.
  1,082 digital currency addresses, 0 of them HBAR. 127 distinct EVM-format
  addresses (ETH, USDT, USDC, ETC, ARB, BSC) apply to a Hedera account's EVM alias.
  0 of them belong to a Hedera mainnet account today.
- **UK Sanctions List**, generated 2026-12-02. 6,475 designations. 6 EVM addresses
  were found in free text, 0 of them on Hedera mainnet.
- **Tier 2, named-issuer freezes.** Circle's USDC (`0.0.456858`): 0 freezes and 0 KYC
  revocations paid from Circle's treasury account `0.0.439909`.
- **Tier 4, must-pass.** 9 listed, 9 confirmed on the mirror node.

The Hedera set is small, as the plan expected. Tier 1 rows still matter: a
sanctioned EVM address that later appears as a Hedera alias is blocked at once.

## Tiers and verdicts

| Tier | Evidence | Label | Verdict |
| --- | --- | --- | --- |
| 1 | OFAC SDN and UK Sanctions List EVM addresses | `sanctioned` | block |
| 2 | Freeze or KYC revocation by a named issuer, still in force | `issuer-frozen` | block |
| 3 | Exploit or scam confirmed on chain (from v2) | `illicit` | block |
| 4 | Owner-attested or protocol infrastructure | `must-pass` | allow |
| 5 | 1–2 hop exposure traced by Preflight (from v2) | `exposure-1hop`, `exposure-2hop` | warn |

Every flag in an address answer carries its tier, label, category, source, source URL
and the set version (`labels` in the response).

## Must-pass accounts (tier 4)

All on Hedera mainnet. Each was confirmed on the mirror node (exists, not deleted) when
the snapshot was taken.

| Account | Name | Kind | Source |
| --- | --- | --- | --- |
| `0.0.98` | Network Admin Fee Account | system | [Hedera network accounts](https://docs.hedera.com/learn/core-concepts/accounts/network-accounts) |
| `0.0.800` | Staking Rewards Account | system | [Hedera network accounts](https://docs.hedera.com/learn/core-concepts/accounts/network-accounts) |
| `0.0.801` | Node Rewards Account | system | [Hedera network accounts](https://docs.hedera.com/learn/core-concepts/accounts/network-accounts) |
| `0.0.802` | Fee Collection Account | system | [Hedera network accounts](https://docs.hedera.com/learn/core-concepts/accounts/network-accounts) |
| `0.0.439909` | Circle USDC treasury (token `0.0.456858`) | stablecoin issuer | [Circle USDC addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses); the treasury is named in the token's mirror-node record |
| `0.0.1062784` | SaucerSwapV1Factory | DEX | [SaucerSwap deployments](https://docs.saucerswap.finance/developerx/contract-deployments) |
| `0.0.3045981` | SaucerSwapV1RouterV3 | DEX | [SaucerSwap deployments](https://docs.saucerswap.finance/developerx/contract-deployments) |
| `0.0.3946833` | SaucerSwapV2Factory | DEX | [SaucerSwap deployments](https://docs.saucerswap.finance/developerx/contract-deployments) |
| `0.0.3949434` | SaucerSwapV2SwapRouter | DEX | [SaucerSwap deployments](https://docs.saucerswap.finance/developerx/contract-deployments) |

These are mainnet accounts, so they match only when the service runs on `hedera:mainnet`.
On testnet only the tier 1 EVM rows apply. These are also the infrastructure where hop
tracing (tier 5) stops. Preflight's own
mainnet accounts join the list in the version cut after they exist.

## Exploit accounts (tier 3)

All on Hedera mainnet. Each row's source names the report and the transaction the build
confirmed on the mirror node.

| Account | Incident | Confirming transaction | Source |
| --- | --- | --- | --- |
| `0.0.2015705` | Hedera HSCS precompile exploit, March 2023: deployed the exploit contract | `0.0.2015705-1678215654-200464051` | [Hedera](https://hedera.com/blog/analysis-remediation-of-the-precompile-attack-on-the-hedera-network) |
| `0.0.2015717` | Same exploit: received the drained pool tokens | `0.0.2015717-1678354301-249281606` | [Hedera](https://hedera.com/blog/analysis-remediation-of-the-precompile-attack-on-the-hedera-network) |
| `0.0.2015837` | Same exploit: the attacker's authorization contract | `0.0.2015705-1678215654-200464051` | [Hedera](https://hedera.com/blog/analysis-remediation-of-the-precompile-attack-on-the-hedera-network) |
| `0.0.2015850` | Same exploit: the attacker's token-extraction contract | `0.0.2015717-1678295172-757995189` | [Hedera](https://hedera.com/blog/analysis-remediation-of-the-precompile-attack-on-the-hedera-network) |
| `0.0.10633526` | Bonzo Lend oracle exploit, July 2026: received the drained USDC | `0.0.995584-1783731103-632042789` | [REKT](https://rekt.news/bonzo-finance-rekt) |

Left out on purpose: the JSON-RPC relay `0.0.995584` that paid for the Bonzo
transactions, the self-described white-hat "Wallet B", the Binance account that funded
the 2023 attacker, the HashPort bridge, and every victim protocol contract. A report that
names no Hedera account (phishing alerts, the FBI's NFT-airdrop drainer notice) gives no
row.

## Hop exposure (tier 5)

From every tier 1–3 Hedera account, the build reads its successful transactions of every
type from the time of its evidence (the confirming or freezing transaction; a sanctioned
account's whole history, which wins when an account is under two tiers) and follows every
HBAR or USDC payment of $100 or more:

- **Priced at the time.** HBAR uses the mirror node's exchange rate for that hour; USDC is
  $1. Other tokens have no price and are skipped, and the count says how many.
- **Credited pro rata.** In a transfer list with several senders, each recipient is
  credited its share of the traced account's outflow (the haircut method), so another
  sender's money never reads as paid by it. A payment the sharing pushes under $100 is
  counted as `dilutedBelowDust` in the manifest (0 in v2).
- **Stops at infrastructure.** Must-pass accounts, contracts (DEXs, bridges) and system
  accounts `0.0.1`–`0.0.1000` are neither labelled nor traced through. Nor are exchanges:
  an account with at least 5,000 transactions to scan from the payment on, or a deposit
  account paid by at least 20 senders with at least 20 distinct numeric memos
  (customers' deposit tags). Memos from the traced accounts themselves don't count. The
  attacker and laundering accounts in v2 carry none; their memos are airdrop spam.
- **Path stored.** The source column holds the hop path with each transaction ID, and the
  source URL points at the last transaction on HashScan.
- **The nearest hop wins.** An account found 1 hop out is not also labelled 2 hops out.

## Files

- `curated.json`: the hand-kept inputs, meaning the named issuers (tier 2), the exploit
  accounts with their confirming transactions (tier 3) and the must-pass list (tier 4).
  Every entry needs a source URL.
- `snapshots/<date>/`: every input of a build, each with its fetch time and SHA-256 in
  `manifest.json`. That covers the OFAC and UK XML, a copy of `curated.json`, and every
  mirror-node answer the build read.
- `sets/<version>/set.csv`: columns `address`, `label`, `category`, `tier`, `source`,
  `source_url`, `source_date`, `onchain_verified`. EVM addresses are lower-case `0x`
  and match on any network. Hedera account IDs carry their network
  (`hedera:mainnet:0.0.98`) because the same `0.0.N` is a different account on each
  network.
- `sets/<version>/manifest.json`: the set's SHA-256, row count, snapshot and counts.
  The service refuses to start on a `set.csv` whose hash differs from it.

## Rebuild and verify

```sh
pnpm labels:build v1 2026-12-03   # offline; exit 0 means it rebuilt to the frozen SHA-256
pnpm labels:build v2 2026-12-03c
```

## Cut a new version

```sh
pnpm labels:fetch                 # snapshot today's sources (the only networked step)
pnpm labels:build v2 <snapshot>   # build the new version offline
```

Then set `LABEL_SET_VERSION=v2` (or bump `CURRENT_LABEL_SET` in `src/labels/set.ts`) and
deploy. The new hash is queued for HCS on startup.

Through Dec 9, 2026, the `OFAC daily check` GitHub workflow
(`.github/workflows/ofac-daily.yml`) runs `pnpm labels:check` every day at 08:00 COT. It
compares the live OFAC and UK lists with the current version's snapshot, entry by entry,
and fails on any change that alters a label row: an EVM or HBAR address listed or
delisted, or a changed entry name, program or regime. A failure means: cut a new version.

## What it can't do

- **Tier 2 reads only freezes paid from the issuer's own named accounts.** It can't
  scan every freeze on the network: there were over 40,000 in the eight months to
  Dec 2026, most of them paid by a handful of accounts. A freeze paid by another Circle account would be
  missed.
- **Stay fresh by itself.** The daily check catches new listings; a person cuts the
  version.
- **Tier 3 covers only reported incidents** that name a Hedera account. Most phishing and
  drainer reports name none.
- **Tier 5 can't see through an exchange or a swap.** Funds that pass through a contract
  or an exchange are not followed, and a payment in an unpriced token is not counted. An
  exchange paid just before the snapshot, with few transactions since and no memo
  deposits yet, could be labelled; its row names the payment, so it can be challenged.
- **A seed's scan stops at 10,000 transactions.** The build records any tier 1–3 account it
  could not scan to the end (`seedsTruncated` in the manifest; none in v2).
