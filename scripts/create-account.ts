// Create one testnet account, funded from the agent account (PREFLIGHT_ACCOUNT_ID, the one
// account made by hand in the Hedera portal). Go-live step 2 (PAN-593) runs it once each for
// the smoke buyer, the demo buyer, the HCS operator and the ERC-8004 owner.
//
//   pnpm -s accounts:create --hbar 10 --memo "Preflight smoke buyer"
//
// The new account gets a fresh ECDSA key with its EVM alias, so EVM tools reach it too. It
// prints {"accountId", "privateKey"} (DER hex) as one JSON line on stdout and nothing else
// there: scripts/go-live.sh captures it straight into the env file. Never run it where stdout
// is logged. Testnet only.

import { AccountCreateTransaction, Client, Hbar, PrivateKey } from "@hiero-ledger/sdk";
import { parsePrivateKey } from "../src/hederaKey.js";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

const network = process.env.HEDERA_NETWORK?.trim() || "hedera:testnet";
if (network !== "hedera:testnet") fail(`accounts:create runs on testnet only, got HEDERA_NETWORK=${network}`);
const hbar = Number(arg("--hbar") ?? "10");
if (!Number.isFinite(hbar) || hbar <= 0 || hbar > 100) fail("--hbar must be a number above 0 and at most 100");
const memo = arg("--memo") ?? "";
if (memo.length > 100) fail("--memo is at most 100 characters");
const payer = process.env.PREFLIGHT_ACCOUNT_ID?.trim() ?? "";
if (!/^0\.0\.\d+$/.test(payer)) fail("Set PREFLIGHT_ACCOUNT_ID to the funded portal account, like 0.0.1234567.");
let payerKey: PrivateKey;
try {
  payerKey = parsePrivateKey("PREFLIGHT_PRIVATE_KEY", process.env.PREFLIGHT_PRIVATE_KEY ?? "");
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}

const client = Client.forTestnet().setOperator(payer, payerKey);
try {
  const key = PrivateKey.generateECDSA();
  const tx = new AccountCreateTransaction().setECDSAKeyWithAlias(key).setInitialBalance(new Hbar(hbar)).setAccountMemo(memo);
  const receipt = await (await tx.execute(client)).getReceipt(client);
  if (!receipt.accountId) fail("the account create receipt holds no account ID");
  console.log(JSON.stringify({ accountId: receipt.accountId.toString(), privateKey: key.toStringDer() }));
} catch (err) {
  fail(`account create failed: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  client.close();
}
