# Preflight: the 3-minute demo video script

Target **3:00**. ETHGlobal rejects anything under 2:00 or over 4:00. Own voice, no music,
720p or better. Learn the system first with [`walkthrough.md`](walkthrough.md).

## How to record it

- **Six sections, one take each.** Record each section as one continuous take, then join the
  six clips end to end. No cuts inside a section, so a fluffed line means re-taking only that
  section.
- **Screen:** 1920×1080 (or 1280×720), one browser window, zoom at 125–150% so text reads on a
  phone. Close other tabs, hide bookmarks, turn off notifications.
- **Numbers:** say what is on screen. Totals move with every check and hosting adds a cost row
  each day, so the script gives the shape ("zero outside revenue") and you read the figures.
- **Warm it up:** run one Quick check on `/books` five minutes before recording. Mirror-node
  reads are slow when cold, and the warm-up makes the on-camera check fast.
- **Budget:** if the button says "Today's free checks are used up", the demo budget resets at
  00:00 UTC.

## Tabs to pre-open, in order

1. <https://preflight.panmoni.com/books>, scrolled to the top.
2. <https://preflight.panmoni.com/v1/ledger> (Firefox's JSON viewer, or *Raw Data* with
   *Pretty Print*).
3. <https://hashscan.io/testnet/topic/0.0.11750054>
4. <https://preflight.panmoni.com/.well-known/agent-card.json>
5. <https://sepolia.app.ens.domains/preflight.eth>, on the *Records* tab.
6. <https://sepolia.etherscan.io/tx/0x81e6f719c1ae5b3afe1c6938837ef366cb151fcc034ede56c8dd9e4b5cc9d631#eventlog>
   (the over-cap refusal, on its *Logs* tab).
7. <https://www.npmjs.com/package/preflight-agent>
8. An editor window with the snippet at the end of this file, large font.

The HashScan payment tab is not pre-opened: the check's *payment on HashScan* link opens it
during section 2.

## The script

Times are cumulative. A line in *italics* is an action, not something to say.

### 1. The problem (0:00–0:20)

| Time | ON SCREEN | SAY |
| --- | --- | --- |
| 0:00 | Tab 1, `/books`, top of page | Agents are starting to pay strangers. Tokens they've never seen. Accounts nobody vouches for. Other agents. |
| 0:10 | Same; point at the title | And on chain, there's no chargeback. So I built Preflight: the check an agent runs before it pays. |

### 2. Try a check, live (0:20–1:05)

| Time | ON SCREEN | SAY |
| --- | --- | --- |
| 0:20 | *Check: a token. ID `0.0.429274`. Tier: Standard.* | Here's a real check. This is USDC on Hedera testnet, and I'll ask for the Standard tier. |
| 0:28 | *Press Try a check.* "Paying and checking…" | No wallet needed. A demo agent pays for it over x402: two cents, in USDC, on Hedera. |
| 0:38 | The verdict: `WARN`, score, the Reasons list | The verdict is warn. The issuer can freeze it, mint more, and change its keys, and two holders own almost all of it. |
| 0:50 | Scroll to Evidence, then the payment line | Rules set the verdict. A model only writes the reasons. And every reason links to its evidence on chain. |
| 0:58 | *Click "payment on HashScan".* New tab opens | And here's the payment. |
| 1:00 | HashScan: SUCCESS, the two USDC transfer lines | Two cents of USDC, straight from the buyer to Preflight's own account. Settled before the answer came back. |

### 3. The books (1:05–1:50)

| Time | ON SCREEN | SAY |
| --- | --- | --- |
| 1:05 | Tab 1, *reload*. Point at the four numbers | Preflight is an agent with its own business, and its books are public. |
| 1:12 | Recent checks: the check you just ran, payer `builder` | There's my check. But look: outside revenue is zero. |
| 1:18 | The "Builder-controlled revenue, shown and never counted" line | That payment came from my own demo account. Builder money is shown, but never counted as revenue. No outside agent has paid yet, and I'm not going to pretend one has. |
| 1:30 | Tab 2, `/v1/ledger`, the top three rows | Here's what that one check did. It earned two cents. It spent three-tenths of a cent buying holder data from another x402 agent, and a fraction of a cent on the model. |
| 1:42 | Tab 3, the HCS topic | Every row also goes to a public Hedera topic, with a Merkle root of every check. Anyone can audit the books without trusting me. |

### 4. Trust (1:50–2:35)

| Time | ON SCREEN | SAY |
| --- | --- | --- |
| 1:50 | Tab 4, the agent card; point at `registrations` and `signingKey` | Why trust the answer? Preflight has an ERC-8004 identity on Hedera, agent 398. Every verdict is signed by this key, and the key holds no funds. |
| 2:03 | Tab 5, `preflight.eth` records | It has a name: preflight.eth. Its records point to the service, the agent card, the paid endpoint, and that ERC-8004 entry. |
| 2:15 | Tab 6, Etherscan, Logs tab | And it can't drain its own treasury. It runs in a Bloxchain account with a vendor list and a daily cap. Here the agent tried to pay one wei over the cap. |
| 2:27 | Point at Status: Success, then the treasury's last log, whose data contains `6e58bce9` | The transaction says Success, but inside, the guard refused it: DailyCapExceeded. No money moved. |

### 5. Integrate (2:35–2:50)

| Time | ON SCREEN | SAY |
| --- | --- | --- |
| 2:35 | Tab 7, npm `preflight-agent` | To use it: npm install preflight-agent. It's a Hedera Agent Kit plugin, and a plain fetch client. |
| 2:42 | Tab 8, the snippet | Three steps: create the client, check the token, refuse on block. Your key signs locally and never leaves. |

### 6. Close (2:50–3:00)

| Time | ON SCREEN | SAY |
| --- | --- | --- |
| 2:50 | Tab 1, `/books` | Preflight: live on Hedera testnet, paying its own way, with every number public. Next step: outside customers. Check before you pay. |

## If you run over

Cut in this order. Each cut is a whole row, so the section's take still flows.

| Cut | Saves | What goes |
| --- | --- | --- |
| 1 | ~8 s | The HCS topic row (1:42). The ledger row already says the books are public. |
| 2 | ~12 s | The `preflight.eth` row (2:03). Keep ERC-8004 and the guard. |
| 3 | ~8 s | The snippet row (2:42). End section 5 on the npm page. |
| 4 | ~8 s | The evidence row (0:50). Say "every reason links to its evidence" over the verdict instead. |
| 5 | ~6 s | The Recent checks row (1:12). Go straight to the builder-revenue line. |

All five save about 40 s, which brings a 3:40 take back to 3:00. Never cut the payment on
HashScan, the $0 outside revenue line, or the guard refusal: they are the three claims the
judges check.

## If you run short

Under 2:30 is still fine. Under 2:10, add the Quick check before the Standard one (0:20) and
say what changes: Quick is rules only, half a cent; Standard adds bought data and written
reasons.

## The snippet for tab 8

```ts
// npm i preflight-agent
import { createPreflight } from "preflight-agent/fetch";

const preflight = createPreflight({
  accountId: process.env.ACCOUNT_ID!,   // pays in USDC on Hedera
  privateKey: process.env.PRIVATE_KEY!, // signs locally, never sent
  baseUrl: "https://preflight.panmoni.com",
});

const check = await preflight.checkToken({ tokenId: "0.0.429274" });
if (check.verdict === "block") throw new Error(check.reasons.join(" "));
```
