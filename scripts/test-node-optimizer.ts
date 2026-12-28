import { recognizeCircle } from "../src/lib/nodeOptimizer/circles";
import { svgShape } from "../src/lib/svgExport";
import { withinDeviation, deStaircase, alignTangents } from "../src/lib/nodeOptimizer/contours";
import { ellipseNodes, withNodes } from "../src/lib/bezier";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { optimizeNodes, optimizeSelection } from "../src/lib/nodeOptimizer/optimize";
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
const steps = { closed: false, pts: Array.from({ length: 41 }, (_, i) => ({
  x: Math.ceil(i / 2) * 0.25, y: Math.floor(i / 2) * 0.25,
})) };
const corner = parsePathNodes("M0 0 L10 0 L10 8 L14 8")[0];
const arc = { closed: false, pts: Array.from({ length: 27 }, (_, i) => ({
  x: 25 * Math.cos(i * Math.PI / 52), y: 25 * Math.sin(i * Math.PI / 52),
})) };
const input = [[steps], [arc], [corner], ...paths];
const snapshot = JSON.stringify(input);
const hybrid = await optimizeNodes(binary, { groups: input, tolerance: 0.5, hybrid: true });
assert.equal(JSON.stringify(input), snapshot);
assert.ok(deStaircase(steps, 0.5) !== steps);
assert.equal(deStaircase(steps, 0.01), steps, "skip steps too large for the tolerance");
assert.equal(deStaircase(corner, 0.5), corner, "keep isolated right angles");
assert.equal(deStaircase(paths[2][0], 0.5), paths[2][0], "do not filter Bézier anchors");
assert.ok((hybrid[0][0].nodes ?? hybrid[0][0].pts).length <= 4, "remove repeated steps");
assert.ok(hybrid[1][0].nodes?.some(n => n.in || n.out), "recover an arc from straight facets");
assert.deepEqual(hybrid[2][0].pts, corner.pts);
for (const [i, group] of hybrid.entries()) {
  assert.equal(group.length, input[i].length);
  group.forEach((p, j) => assert.ok(withinDeviation(input[i][j], p, 0.5)));
}
const line = parsePathNodes("M0 0L10 0")[0];
const fineSteps = await optimizeNodes(binary, { groups: [[steps]], tolerance: 0.01, hybrid: true });
assert.ok(withinDeviation(steps, fineSteps[0][0], 0.01), "a tighter tolerance keeps large steps");
const antiOff = await optimizeNodes(binary, { groups: [[steps]], tolerance: 0.5, hybrid: true, antiAlias: false });
assert.ok(withinDeviation(steps, antiOff[0][0], 0.5));
const spike = parsePathNodes("M0 0C0 4 10 4 10 0")[0];
assert.ok(!withinDeviation(line, spike, 0.5), "check the interior of a cubic, not only its ends");
assert.ok(!withinDeviation(spike, line, 0.5), "check the opposite direction too");
assert.ok(!withinDeviation(line, parsePathNodes("M0 0L9.95 0")[0], 0.5), "fix open cut endpoints");
assert.ok(!withinDeviation(paths[3][0], { ...paths[3][0], pts: paths[3][0].pts.slice().reverse(), nodes: undefined }, 0.5),
  "do not reverse closed outlines");
const join = withNodes([{x:0,y:0},{x:4,y:0,out:{x:6,y:0.2}},{x:10,y:2}], false);
assert.equal(alignTangents(join, 0.5).nodes![1].out!.y, 0);
assert.equal(alignTangents(join, 0.01), join);
const ring = (n: number, turns = 1) => ({
  closed: true,
  pts: Array.from({ length: n }, (_, i) => {
    const theta = 2 * Math.PI * turns * i / n;
    return { x: 103 + 10 * Math.cos(theta), y: -7 + 10 * Math.sin(theta) };
  }),
});
const traced = ring(128);
const rough = { closed: true, pts: traced.pts.map(p => ({ x: Math.round(p.x * 4) / 4, y: Math.round(p.y * 4) / 4 })) };
const circle = recognizeCircle(rough, 0.5)!;
assert.ok(circle && circle.shape.type === "ellipse" && circle.shape.w === circle.shape.h);
assert.ok(Math.abs(circle.shape.w - 20) < 0.05);
assert.ok(withinDeviation(rough, circle.path, 0.5));
assert.match(svgShape([circle.path], ""), /^<circle /);
assert.equal(recognizeCircle(circle.path, 0.5)?.path, circle.path, "a native circle never drifts");
assert.equal(recognizeCircle(rough, 0.01), null, "respect tight tolerances");
assert.equal(recognizeCircle({ ...traced, closed: false }, 0.5), null, "never close open cuts");
assert.equal(recognizeCircle(ring(8), 10), null, "a coarse polygon is not a circle");
assert.equal(recognizeCircle(ring(128, 2), 0.5), null, "reject a double traversal");
assert.equal(recognizeCircle(withNodes(ellipseNodes(5, 5, 10, 8), true), 10), null, "keep ovals");
assert.equal(recognizeCircle({ closed: true, pts: Array(24).fill({ x: 1, y: 1 }) }, 1), null);
const uneven = { closed: true, pts: traced.pts.filter((_, i) => i < 32 || i % 2 === 0) };
const native = recognizeCircle(uneven, 0.1)!;
assert.ok(Math.abs(native.shape.x - 93) < 1e-8 && Math.abs(native.shape.y + 17) < 1e-8);
const hole = { ...traced, pts: [...traced.pts].reverse() };
const frame = parsePathNodes("M80 -30H130V20H80Z")[0];
const objects = [[traced], [frame, hole], [line], [rough]];
const snapshotCircles = JSON.stringify(objects);
const options = { groups: objects, tolerance: 0.5, hybrid: true };
const enabled = await optimizeSelection(binary, { ...options, circles: true });
assert.equal(enabled.circleCount, 3);
assert.deepEqual(enabled.shapes.map(s => s?.type), ["ellipse", undefined, undefined, "ellipse"]);
assert.deepEqual(enabled.groups.map(g => g.length), [1, 2, 1, 1]);
assert.ok(withinDeviation(hole, enabled.groups[1][1], 0.5), "preserve hole position and winding");
assert.equal(enabled.groups[1][1].nodes?.length, 4);
assert.ok(!enabled.groups[2][0].closed);
assert.equal(JSON.stringify(objects), snapshotCircles);
const off = await optimizeSelection(binary, options);
assert.equal(off.circleCount, 0, "recognition is opt-in");
assert.deepEqual(off.groups, await optimizeNodes(binary, options));
assert.equal((await optimizeSelection(binary, { ...options, hybrid: false, circles: true })).circleCount, 0);
// A sparse stepped trace mixed with ordinary vector artwork. A separate
// circle threshold must not relax the regular contour simplifier.
const sparse = parsePathNodes("M-2 -7L2 -7L4 -6L5 -4L5 0L6 1L4 5L1 7L-3 7L-6 4L-6 -2Z")[0];
const ordinary = parsePathNodes("M0 0L4 0L8 0L8 12L4 12L0 12Z")[0];
const mixed = { groups: [[ordinary, sparse], [arc], [sparse]], tolerance: 0.01, hybrid: true };
const baseline = await optimizeSelection(binary, mixed);
const strict = await optimizeSelection(binary, { ...mixed, circles: true });
assert.equal(strict.circleCount, 0);
assert.deepEqual(strict.groups, baseline.groups);
const relaxed = await optimizeSelection(binary, { ...mixed, circles: true, circleTolerance: 1.5 });
assert.equal(relaxed.circleCount, 2);
assert.ok(withinDeviation(sparse, relaxed.groups[0][1], 1.5));
assert.equal(relaxed.shapes[0], null);
assert.equal(relaxed.shapes[2]?.type, "ellipse");
assert.deepEqual(relaxed.groups[0][0], baseline.groups[0][0]);
assert.deepEqual(relaxed.groups[1], baseline.groups[1], "the circle setting cannot change curve fitting");
assert.equal(recognizeCircle(ring(12), 10), null, "preserve a regular polygon");
const oval = { ...traced, pts: traced.pts.map(p => ({ x: p.x, y: p.y * 0.8 })) };
assert.equal(recognizeCircle(oval, 5), null, "keep sampled ellipses too");
console.log("Node Optimizer: PiLight, adaptive contours and circle recognition passed.");
