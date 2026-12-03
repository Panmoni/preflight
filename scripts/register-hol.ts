// List Preflight in the HOL Registry Broker's agent directory (hol.org/registry).
//
//   pnpm directory:register          # dry run: checks the live card, quotes the credit cost
//   pnpm directory:register --send   # registers, then prints the UAID and the listing link
//
// The listing is built from the live agent card at PUBLIC_BASE_URL. The broker login uses the
// ERC-8004 owner account on Hedera testnet, so the identity owner also holds the listing; its
// key signs the login challenge in this process and is never sent. Registration costs broker
// credits held by that account. This script never buys them, because the broker's purchase
// call takes the raw private key: on a shortfall it says how many credits are missing.

import { PrivateKey } from "@x402/hedera";
import { HolOutcomeUnknown, holFindListing, holListingUrl, holLogin, holQuote, holRegister, holRegistration } from "../src/hol.js";
import { AGENT_CARD_PATH } from "../src/identity.js";

const TIMEOUT_MS = 15_000;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function describe(err: unknown): string {
  const cause = err instanceof Error && err.cause ? ` (cause: ${String(err.cause)})` : "";
  return (err instanceof Error ? err.message : String(err)) + cause;
}

const send = process.argv.includes("--send");

const base = process.env.PUBLIC_BASE_URL?.trim().replace(/\/$/, "");
if (!base) fail("Set PUBLIC_BASE_URL to the service's public origin (see env.example).");
const cardUrl = base + AGENT_CARD_PATH;
if (!/^https:\/\//.test(cardUrl)) fail(`The directory needs an https card, got ${cardUrl}`);

const owner = process.env.ERC8004_OWNER_ACCOUNT_ID?.trim();
if (owner && !/^0\.0\.\d+$/.test(owner)) fail(`ERC8004_OWNER_ACCOUNT_ID must look like 0.0.1234567, got "${owner}"`);
const keyText = process.env.ERC8004_OWNER_PRIVATE_KEY?.trim() ?? "";
if (send && (!owner || !keyText)) fail("--send needs ERC8004_OWNER_ACCOUNT_ID and ERC8004_OWNER_PRIVATE_KEY (see env.example).");
// Same separation as identity:register: the owner is never an account that holds or pays funds.
if (owner && (owner === process.env.PREFLIGHT_ACCOUNT_ID?.trim() || owner === process.env.SMOKE_PAYER_ACCOUNT_ID?.trim())) {
  fail("ERC8004_OWNER_ACCOUNT_ID must be a dedicated account, not PREFLIGHT_ACCOUNT_ID or SMOKE_PAYER_ACCOUNT_ID.");
}

function ownerKey(): PrivateKey {
  const rawHex = keyText.replace(/^0x/, "");
  try {
    return /^[0-9a-fA-F]{64}$/.test(rawHex) ? PrivateKey.fromStringECDSA(rawHex) : PrivateKey.fromStringDer(keyText);
  } catch {
    fail("ERC8004_OWNER_PRIVATE_KEY is neither raw ECDSA hex (64 chars) nor a DER key.");
  }
}

async function main(): Promise<void> {
  // 1. The live card, which the listing describes and links.
  let card: unknown;
  try {
    const res = await fetch(cardUrl, { redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) fail(`${cardUrl} returned ${res.status}; deploy the service first.`);
    card = await res.json();
  } catch (err) {
    fail(`Could not read the agent card at ${cardUrl}: ${describe(err)}`);
  }
  const body = holRegistration(card, cardUrl);
  console.log(`Card: ${cardUrl}`);
  console.log(`Listing: ${JSON.stringify(body)}`);

  // 2. Already listed at this endpoint or card? Then registering again would only buy a duplicate.
  const existing = await holFindListing(body);
  if (existing.uaids.length > 0) {
    for (const uaid of existing.uaids) console.log(`Already listed: ${uaid}\nListing link: ${holListingUrl(uaid)}`);
    return;
  }
  if (!existing.complete) {
    const warning = "The broker's search returned only part of its matches for this name, so a listing may exist unseen.";
    if (send) fail(`Not registering: ${warning} Check hol.org/registry by hand first.`);
    console.log(warning);
  }

  if (!owner || !keyText) {
    console.log("Dry run only. Set ERC8004_OWNER_ACCOUNT_ID and ERC8004_OWNER_PRIVATE_KEY to quote the credit cost.");
    return;
  }

  // 3. Log in as the owner account and quote.
  const key = ownerKey();
  const session = await holLogin({
    accountId: owner,
    network: "testnet",
    publicKey: key.publicKey.toString(),
    sign: (message) => key.sign(message),
  });
  const quote = await holQuote(session, body);
  console.log(
    `Quote: ${quote.requiredCredits} credits required, ${quote.availableCredits ?? "unknown"} held by ${owner}, ` +
      `${quote.shortfallCredits ?? "unknown"} short` +
      (quote.shortfallHbar === null ? "" : ` (about ${quote.shortfallHbar} HBAR at the broker's rate)`),
  );
  if (quote.shortfallCredits !== null && quote.shortfallCredits > 0) {
    const message = `Buy at least ${quote.shortfallCredits} HOL credits for ${owner} at hol.org/registry, then re-run.`;
    if (send) fail(`Not registering: ${message}`);
    console.log(message);
  }
  if (!send) {
    console.log("Dry run only. Re-run with --send to register.");
    return;
  }

  // 4. Register.
  let result: { uaid: string; status: string };
  try {
    result = await holRegister(session, body);
  } catch (err) {
    if (err instanceof HolOutcomeUnknown) {
      fail(
        `Outcome unknown: ${err.message}\nCredits may be spent and the listing may still appear. Do NOT re-run --send yet: ` +
          "wait a few minutes, then run the dry run (pnpm directory:register), which finds an existing listing.",
      );
    }
    throw err;
  }
  const { uaid, status } = result;
  console.log(`Registered (${status}): ${uaid}`);
  console.log(`Listing link: ${holListingUrl(uaid)}`);
}

main().catch((err) => fail(`Directory registration failed: ${describe(err)}`));
