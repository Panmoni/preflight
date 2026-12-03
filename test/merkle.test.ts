import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { leafHash, merkleProof, merkleRoot, rootFromProof } from "../src/merkle.js";

const h = (s: string) => createHash("sha256").update(s).digest("hex");
const leaves = (n: number) => Array.from({ length: n }, (_, i) => h(`check-${i}`));

describe("merkle", () => {
  it("hashes a single leaf as its own root", () => {
    const [only] = leaves(1);
    expect(merkleRoot([only!])).toBe(leafHash(only!));
    expect(merkleProof([only!], 0)).toEqual([]);
  });

  it("matches a hand-built two-leaf root", () => {
    const [a, b] = leaves(2);
    const node = createHash("sha256")
      .update(Buffer.from([0x01]))
      .update(Buffer.from(leafHash(a!), "hex"))
      .update(Buffer.from(leafHash(b!), "hex"))
      .digest("hex");
    expect(merkleRoot([a!, b!])).toBe(node);
  });

  it("proves every leaf of every tree size up to 50", () => {
    for (let n = 1; n <= 50; n++) {
      const ls = leaves(n);
      const root = merkleRoot(ls);
      ls.forEach((leaf, i) => expect(rootFromProof(leaf, merkleProof(ls, i))).toBe(root));
    }
  });

  it("rejects a proof for a leaf that is not in the tree", () => {
    const ls = leaves(5);
    expect(rootFromProof(h("forged"), merkleProof(ls, 2))).not.toBe(merkleRoot(ls));
  });

  it("does not let a duplicated last leaf share the root", () => {
    const ls = leaves(3);
    expect(merkleRoot([...ls, ls[2]!])).not.toBe(merkleRoot(ls));
  });

  it("keeps leaves and inner nodes apart", () => {
    const [a, b] = leaves(2);
    // A two-leaf root presented as a one-leaf tree must not verify.
    expect(merkleRoot([merkleRoot([a!, b!])])).not.toBe(merkleRoot([a!, b!]));
  });

  it("refuses malformed input", () => {
    expect(() => merkleRoot([])).toThrow(/no leaves/);
    expect(() => merkleRoot(["XYZ"])).toThrow(/64 lowercase hex/);
    expect(() => merkleProof(leaves(2), 2)).toThrow(/no leaf/);
    expect(() => rootFromProof(leaves(1)[0]!, [{ position: "up" as "left", hash: leaves(1)[0]! }])).toThrow(/left or right/);
  });
});
