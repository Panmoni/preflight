// Worker for the concurrent-spend test: its own SQLite connection to a shared
// file, released by a barrier, debiting the same hour as fast as it can.

import { parentPort, workerData } from "node:worker_threads";
import { openDb } from "../../src/db.js";
import { createSpendCap, SpendCapExceeded } from "../../src/spendCap.js";

const { path, cap, cost, attempts, at, barrier } = workerData as {
  path: string;
  cap: number;
  cost: number;
  attempts: number;
  at: string;
  barrier: SharedArrayBuffer;
};

// Each refusal logs a line; hundreds of them would bury the test output.
console.error = () => {};

const db = openDb(path);
const spendCap = createSpendCap(db, cap, () => new Date(at));
const gate = new Int32Array(barrier);
Atomics.add(gate, 1, 1);
Atomics.wait(gate, 0, 0);

let ok = 0;
let refused = 0;
for (let i = 0; i < attempts; i++) {
  try {
    spendCap.debit(cost, "concurrency test");
    ok++;
  } catch (err) {
    if (!(err instanceof SpendCapExceeded)) throw err;
    refused++;
  }
}
db.close();
parentPort!.postMessage({ ok, refused });
