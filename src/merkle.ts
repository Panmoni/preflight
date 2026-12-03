// A SHA-256 Merkle tree over check hashes, for batched HCS receipts (R10).
//
// Leaves and inner nodes are domain-separated, so a leaf can never pass for an
// inner node: leaf = sha256(0x00 || checkHash), node = sha256(0x01 || left || right).
// An odd node at the end of a level moves up unchanged; it is never paired with
// itself, which would let two different leaf lists share a root.

import { createHash } from "node:crypto";

const HEX32 = /^[0-9a-f]{64}$/;

export interface ProofStep {
  /** Which side the sibling sits on. */
  position: "left" | "right";
  hash: string;
}

function digest(prefix: number, ...parts: string[]): string {
  const h = createHash("sha256").update(Buffer.from([prefix]));
  for (const p of parts) h.update(Buffer.from(p, "hex"));
  return h.digest("hex");
}

export function leafHash(checkHash: string): string {
  if (!HEX32.test(checkHash)) throw new Error(`merkle: a leaf must be 64 lowercase hex characters, got "${checkHash}"`);
  return digest(0x00, checkHash);
}

const nodeHash = (left: string, right: string) => digest(0x01, left, right);

/** Every level of the tree, leaves first. */
function levels(checkHashes: string[]): string[][] {
  if (checkHashes.length === 0) throw new Error("merkle: no leaves");
  const out = [checkHashes.map(leafHash)];
  while (out.at(-1)!.length > 1) {
    const level = out.at(-1)!;
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? nodeHash(level[i]!, level[i + 1]!) : level[i]!);
    out.push(next);
  }
  return out;
}

export function merkleRoot(checkHashes: string[]): string {
  return levels(checkHashes).at(-1)![0]!;
}

/** The sibling path from leaf `index` to the root. */
export function merkleProof(checkHashes: string[], index: number): ProofStep[] {
  if (!Number.isInteger(index) || index < 0 || index >= checkHashes.length) throw new Error(`merkle: no leaf at index ${index}`);
  const proof: ProofStep[] = [];
  let i = index;
  for (const level of levels(checkHashes).slice(0, -1)) {
    const sibling = i % 2 === 0 ? i + 1 : i - 1;
    if (sibling < level.length) proof.push({ position: i % 2 === 0 ? "right" : "left", hash: level[sibling]! });
    i = Math.floor(i / 2);
  }
  return proof;
}

/** The root a check hash and its proof lead to. */
export function rootFromProof(checkHash: string, proof: ProofStep[]): string {
  return proof.reduce((acc, step) => {
    if (!HEX32.test(step.hash)) throw new Error(`merkle: proof hash must be 64 lowercase hex characters, got "${step.hash}"`);
    if (step.position === "left") return nodeHash(step.hash, acc);
    if (step.position === "right") return nodeHash(acc, step.hash);
    throw new Error(`merkle: proof position must be left or right, got "${String(step.position)}"`);
  }, leafHash(checkHash));
}
