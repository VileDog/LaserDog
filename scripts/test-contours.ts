import assert from "node:assert/strict";
import { checkContours, reviewLocations } from "../src/lib/contourCheck";
import type { Doc, Path } from "../src/lib/types";

const triangle: Path = { closed: true, pts: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 2 }] };
const coincident: Path = { closed: false, pts: [...triangle.pts, triangle.pts[0]] };
const flat: Path = { closed: true, pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }] };
const point: Path = { closed: false, pts: [{ x: 1, y: 1 }, { x: 1, y: 1 }] };
const line: Path = { closed: false, pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }] };
const doc = {
  layers: [{ id: "fill", mode: "fill", enabled: true }, { id: "line", mode: "line", enabled: true }, { id: "off", mode: "fill", enabled: false }],
  items: [
    { id: "a", kind: "vector", layerId: "fill", name: "A", paths: [triangle, coincident, flat, point] },
    { id: "b", kind: "vector", layerId: "line", name: "B", paths: [line] },
    { id: "c", kind: "vector", layerId: "off", name: "C", paths: [coincident] },
  ],
} as unknown as Doc;
assert.deepEqual(checkContours(doc).map(({ itemId, pathIndex, reason, blocking }) => [itemId, pathIndex, reason, blocking]), [
  ["a", 1, "open", true], ["a", 2, "noArea", true], ["a", 3, "empty", true], ["b", 0, "open", false],
]);
assert.deepEqual(reviewLocations(doc, true).map(({ itemId, pathIndex, point }) => [itemId, pathIndex, point]), [
  ["a", 1, { x: 0, y: 0 }], // coincident ends share one marker
  ["a", 2, { x: 0, y: 0 }],
  ["a", 3, { x: 1, y: 1 }],
]);
assert.deepEqual(reviewLocations(doc, false).slice(-2).map((p) => p.point), [{ x: 0, y: 0 }, { x: 1, y: 0 }]);
console.log("Contour checks passed.");
