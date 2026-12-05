# ENS prize: integration notes and feedback (draft)

Draft text for the ETHGlobal submission form's ENS fields. Edit before pasting. Part 2
describes the address check once it calls `ensEvidence`; until then, no paid check cites ENS,
so describe part 2 as built and tested, not live.

## How Preflight uses ENS

Preflight is the check an agent runs before it pays an address, token or agent it has never
seen. ENS does two jobs in it.

**1. A name for the agent.** `preflight.eth` (Sepolia, ENSv2) is Preflight's address book
entry. Its text records point at everything another agent needs to use it:

- `url`: the service.
- `agent-card`: the ERC-8004 registration file at `/.well-known/agent-card.json`, with prices,
  networks and the response-signing key.
- `x402`: the paid endpoint.
- `agent-registration[0x0001000002012814…][<agentId>] = 1`: an ENSIP-25 record that links the
  name to Preflight's ERC-8004 entry on **Hedera testnet** (chain 296). The registry is encoded
  as an ERC-7930 address, so the link works across chains: the name lives on Ethereum and the
  identity on Hedera.

The agent card points back: it lists `preflight.eth` as an `ENS` service, and every HTTP
response carries an `X-Agent-ENS` header. `pnpm ens:records --check` reads every record back
through the Universal Resolver and fails if the name and the card disagree.

**2. Evidence about a counterparty (built and tested, not live).** Before an agent pays a
counterparty, Preflight's `lookupPrimaryName` can ask the ENS Universal Resolver for that
address's primary name. No paid check calls it yet. The resolver reverse-resolves the
address and then forward-resolves the name, so only a name that resolves both ways counts.

- A verified name is cited in the verdict with a link to the ENS app.
- No name is neutral. Most addresses have none, so it is never a flag by itself.
- A reverse record that claims a name it doesn't own is reported as an ignored claim, and the
  claimed text is dropped. Anyone can claim `vitalik.eth` that way.
- Names are untrusted text. A verified name is cited exactly as it resolved, or not at all: a
  name with whitespace, control or bidi characters never reaches a verdict or a prompt.

The lookup is about 250 lines of TypeScript with no EVM library: the calls are ABI-encoded by
hand, tested against vectors from viem.

**Code:** `src/ens.ts` (lookup, ENSIP-25 key, evidence), `src/identity.ts` (`ensTextRecords`,
agent card), `scripts/ens-records.ts`, `test/ens.test.ts`.

## Feedback for the ENS team

- **The Universal Resolver's `reverse()` is the best part.** One `eth_call` gives a name
  that is verified both ways, with a typed error (`ReverseAddressMismatch`) when it isn't.
  It made a client with no library practical.
- **Publish the selectors.** ENSIP-23 gives the interface ID but not the 4-byte selector of
  `reverse(bytes,uint256)` or its error selectors. Every hand-rolled client has to compute
  them.
- **ENSIP-25 needs a second worked example.** The only example uses chain 1, whose ERC-7930
  chain reference is one byte. Hedera testnet (296) takes two, and getting that right took the
  ERC-7930 spec plus the CAIP-350 eip155 profile. An example for a chain ID above 255 would
  save the trip.
- **Sepolia moved to ENSv2, and it's easy to miss.** The v1 controller is still deployed on
  Sepolia and still answers, but the apps and the Universal Resolver now resolve through v2,
  and a v1 registration made by mistake doesn't show up. A revert or a warning on the old
  controller would catch it.
- **ENSv2 registration pays in ERC-20.** That's sensible, but it means the faucet ETH that
  every Sepolia tutorial assumes doesn't cover it. Say that on the registrar page, along with
  where to get the mock USDC.
- **viem's `getEnsName` calls `reverseWithGateways`, not `reverse`.** That's worth a line in
  the docs for anyone matching viem's behaviour with their own client, especially around
  which reverts mean "no name" and which mean "lookup failed".
