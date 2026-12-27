import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { optimizeNodes } from "../src/lib/nodeOptimizer/optimize";
import { parsePathNodes } from "../src/lib/svg";

const binary = readFileSync("src/lib/nodeOptimizer/optimizer.wasm");
const paths = [
  // A glyph with a counter, two straight segments on each side.
  parsePathNodes("M0 0L5 0L10 0L10 5L10 10L0 10Z M2 2L2 8L8 8L8 2Z"),
  parsePathNodes("M25 0L28 0L30 0L40 0"),
  parsePathNodes("M50 0C50 10 60 10 60 0"),
  parsePathNodes("M0 0L0 10L10 10L10 0Z"),
];
const before = JSON.stringify(paths);
const [letter, cut, bezier, square] = await optimizeNodes(binary, { groups: paths, tolerance: 0.01 });
assert.equal(JSON.stringify(paths), before, "preview never modifies the input");
assert.equal(letter.length, 2);
assert.ok(letter.every((p) => p.closed && p.pts.length >= 4));
assert.equal(letter[0].nodes?.length ?? letter[0].pts.length, 4);
assert.equal(cut.length, 1);
assert.equal(cut[0].closed, false);
assert.equal(cut[0].nodes?.length ?? cut[0].pts.length, 2);
assert.ok(bezier[0].nodes?.some((n) => n.in || n.out));
assert.deepEqual(square, paths[3], "keep parametric metadata when no nodes were removed");
await assert.rejects(() => optimizeNodes(new Uint8Array(8), { groups: paths, tolerance: 0.01 }));
console.log("Node Optimizer: glyph, open cut, curve, unchanged shape and invalid WASM passed.");
