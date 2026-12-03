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
//
// --send writes data/hol-register-attempt.json before it calls the broker and removes it once
// the broker has answered cleanly. While that file exists, --send refuses: an earlier attempt
// may still be listing Preflight and charging credits. Check the links it holds, then delete it.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PrivateKey } from "@x402/hedera";
import {
  HolOutcomeUnknown,
  holFindListing,
  holListingUrl,
  holLogin,
  holProgressUrl,
  holQuote,
  holRegister,
  holRegistration,
} from "../src/hol.js";
import { AGENT_CARD_PATH } from "../src/identity.js";

const TIMEOUT_MS = 15_000;
const ATTEMPT_FILE = "data/hol-register-attempt.json";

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
// The owner is never the payee or the smoke payer. identity:register --send, which runs first
// with the same account and key, also compares their keys on the mirror node.
const payTo = process.env.PREFLIGHT_ACCOUNT_ID?.trim();
if (send && !payTo) fail("--send needs PREFLIGHT_ACCOUNT_ID, to keep the owner apart from it.");
if (owner && (owner === payTo || owner === process.env.SMOKE_PAYER_ACCOUNT_ID?.trim())) {
  fail("ERC8004_OWNER_ACCOUNT_ID must be a dedicated account, not PREFLIGHT_ACCOUNT_ID or SMOKE_PAYER_ACCOUNT_ID.");
}

function ownerKey(): PrivateKey {
  const rawHex = keyText.replace(/^0x/, "");
  let key: PrivateKey;
  try {
    key = /^[0-9a-fA-F]{64}$/.test(rawHex) ? PrivateKey.fromStringECDSA(rawHex) : PrivateKey.fromStringDer(keyText);
  } catch {
    fail("ERC8004_OWNER_PRIVATE_KEY is neither raw ECDSA hex (64 chars) nor a DER key.");
  }
  const signingKey = process.env.PREFLIGHT_SIGNING_PUBLIC_KEY?.trim().replace(/^0x/, "").toLowerCase();
  if (signingKey && [key.publicKey.toStringRaw(), key.publicKey.toStringDer()].includes(signingKey)) {
    fail("ERC8004_OWNER_PRIVATE_KEY is the response-signing key. Use a dedicated key for the ERC-8004 owner.");
  }
  return key;
}

function writeAttempt(record: Record<string, unknown>): void {
  mkdirSync(dirname(ATTEMPT_FILE), { recursive: true });
  writeFileSync(ATTEMPT_FILE, JSON.stringify(record, null, 2) + "\n");
}

/** The links that show what an earlier attempt did. */
function attemptLinks(attemptId: string | null, uaid: string | null): string {
  const links = [];
  if (attemptId) links.push(`Progress: ${holProgressUrl(attemptId)} (send the x-api-key from a login)`);
  if (uaid) links.push(`Listing:  ${holListingUrl(uaid)}`);
  links.push("Directory: https://hol.org/registry (search for Preflight)");
  return links.join("\n");
}

async function main(): Promise<void> {
  // 0. An earlier --send that did not finish cleanly blocks another one.
  if (existsSync(ATTEMPT_FILE)) {
    const record = JSON.parse(readFileSync(ATTEMPT_FILE, "utf8")) as { attemptId?: string | null; uaid?: string | null };
    const message =
      `${ATTEMPT_FILE} records an earlier registration whose outcome is unknown:\n${readFileSync(ATTEMPT_FILE, "utf8")}` +
      `${attemptLinks(record.attemptId ?? null, record.uaid ?? null)}\n` +
      `Once you have checked that it registered (or that it did not), delete ${ATTEMPT_FILE}.`;
    if (send) fail(`Not registering. ${message}`);
    console.log(message);
  }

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

  // 4. Register. The attempt file goes down first, so a crash mid-call still blocks a re-run.
  writeAttempt({ startedAt: new Date().toISOString(), account: owner, endpoint: body.endpoint, attemptId: null, uaid: null });
  let result: { uaid: string; status: string };
  try {
    result = await holRegister(session, body);
  } catch (err) {
    if (err instanceof HolOutcomeUnknown) {
      writeAttempt({
        startedAt: new Date().toISOString(),
        account: owner,
        endpoint: body.endpoint,
        attemptId: err.attemptId,
        uaid: err.uaid,
        error: err.message,
      });
      fail(
        `Outcome unknown: ${err.message}\nCredits may be spent and the listing may still appear, and the directory ` +
          `search can lag, so an empty dry run proves nothing. Check:\n${attemptLinks(err.attemptId, err.uaid)}\n` +
          `--send stays blocked until you delete ${ATTEMPT_FILE}.`,
      );
    }
    rmSync(ATTEMPT_FILE, { force: true }); // A clean refusal: nothing was registered.
    throw err;
  }
  rmSync(ATTEMPT_FILE, { force: true });
  const { uaid, status } = result;
  console.log(`Registered (${status}): ${uaid}`);
  console.log(`Listing link: ${holListingUrl(uaid)}`);
}

main().catch((err) => fail(`Directory registration failed: ${describe(err)}`));
