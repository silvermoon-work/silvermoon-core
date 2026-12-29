import assert from "node:assert/strict";
import { test } from "node:test";
import { directory, fileSize } from "../dist/unixfs/directory.js";

// IPAB kernel-abi-1.0 §4.1, spec/golden-vectors/unixfs-v1.json.
const file = {
  cid: "bafybeiatqrf5qpcdvxj4bh574zy2fjx6u373pnxb3jhnus4mtodpg4w4f4",
  size: 53n,
};
await test("UnixFS directory encodes UTF-8 link order and cumulative file sizes", () => {
  assert.deepEqual(
    [0, 1, 11, 262144, 262145, 45613056, 45875200].map(fileSize),
    [6n, 53n, 63n, 262202n, 262249n, 45621766n, 45884079n],
  );
  assert.deepEqual(
    directory(
      new Map(["😀", "é", "z", "\ue000", "a"].map((name) => [name, file])),
    ),
    {
      cid: "bafybeid24s36f4da6pfcadpyzmnqgg5fscrbygy7x46hjenre73uttiykm",
      size: 500n,
    },
  );
});
await test("UnixFS directory switches to the canonical HAMT only beyond 256 KiB", () => {
  const entries = new Map(
    Array.from(
      { length: 5460 },
      (_, i) => [String(i).padStart(4, "0"), file] as const,
    ),
  );
  const last = "5460" + "x".repeat(12);
  entries.set(last, file);
  assert.deepEqual(directory(entries), {
    cid: "bafybeibupoubigv3zirxfjh73elrti5oxvqimb7wh2ipq7f7lu76oppxpq",
    size: 551577n,
  });
  entries.delete(last);
  entries.set(last + "x", file);
  assert.deepEqual(directory(entries), {
    cid: "bafybeia7dq442pmotw7tq4fpw3yhyhkpu6keydrcsnhlsduwmcgzvuhkx4",
    size: 604406n,
  });
});
