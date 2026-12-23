import type { Doc, Path, Pt } from "./types";
import { expandSubLayers } from "./subLayers";

export type ContourIssue = { itemId: string; name: string; pathIndex: number; reason: "open" | "empty" | "noArea"; blocking: boolean };
export type ContourLocation = { itemId: string; pathIndex: number; point: Pt; reason: ContourIssue["reason"] };

export function reviewLocations(doc: Pick<Doc, "items" | "layers">, blockingOnly: boolean): ContourLocation[] {
  return contourLocations(doc, checkContours(doc).filter((i) => !blockingOnly || i.blocking));
}

/** Locations use the editable nodes, so arrows point at anchors rather than flattened curve samples. */
export function contourLocations(doc: Pick<Doc, "items">, issues: ContourIssue[]): ContourLocation[] {
  const items = new Map(doc.items.map((i) => [i.id, i]));
  const out: ContourLocation[] = [];
  const seen = new Set<string>();
  for (const issue of issues) {
    const item = items.get(issue.itemId);
    const path = item?.kind === "vector" ? item.paths[issue.pathIndex] : undefined;
    if (!path) continue;
    const key = `${issue.itemId}:${issue.pathIndex}:${issue.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const nodes = path.nodes?.length ? path.nodes : path.pts;
    const ends = issue.reason === "open" && nodes.length > 1 ? [nodes[0], nodes[nodes.length - 1]] : [nodes[0]];
    let previous: Pt | undefined;
    for (const p of ends) {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || (previous && distance(previous, p) <= EPS)) continue;
      out.push({ itemId: issue.itemId, pathIndex: issue.pathIndex, point: { x: p.x, y: p.y }, reason: issue.reason });
      previous = p;
    }
  }
  return out;
}

// Numerical tolerance in document millimetres. This does not join or modify paths.
const EPS = 1e-7;
const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

function pathProblem(path: Path, fill: boolean): ContourIssue["reason"] | null {
  const pts = path.pts;
  if (!pts.length || pts.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return "empty";
  const a = pts[0];
  let b = a, span = 0;
  for (const p of pts) {
    const d = distance(a, p);
    if (d > span) { span = d; b = p; }
  }
  if (span <= EPS) return "empty";
  if (!path.closed) return "open";
  if (!fill) return null;
  // Test for non-collinearity rather than signed area, which can cancel for crossing paths.
  const dx = b.x - a.x, dy = b.y - a.y;
  return pts.some((p) => Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) / span > EPS) ? null : "noArea";
}

/** Inspect enabled output layers, including sub-layers. Open lines are valid and informational. */
export function checkContours(doc: Pick<Doc, "layers" | "items">): ContourIssue[] {
  const expanded = expandSubLayers(doc);
  const layers = new Map(expanded.layers.map((l) => [l.id, l]));
  const originals = new Set(doc.items.map((i) => i.id));
  const issues: ContourIssue[] = [];
  for (const item of expanded.items) {
    const layer = layers.get(item.layerId);
    if (!layer?.enabled || (layer.mode !== "fill" && layer.mode !== "line") || item.kind !== "vector") continue;
    const itemId = originals.has(item.id) ? item.id : item.id.slice(0, item.id.lastIndexOf("~"));
    item.paths.forEach((path, pathIndex) => {
      const reason = pathProblem(path, layer.mode === "fill");
      if (reason) issues.push({ itemId, name: item.name, pathIndex, reason, blocking: reason !== "open" || layer.mode === "fill" });
    });
  }
  return issues;
}
