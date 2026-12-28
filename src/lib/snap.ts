// Where a point lands when it snaps: used for the click and, before it, to show on the design where the click will go
// (PiLight#204). Left and right, and up and down, snap each on their own: to a line something offers, else to the grid.
import { closestOnSegment, cubicAt, nodesOf, segment } from "./bezier";
import type { BBox, Path, Pt } from "./types";

export type SnapTo = "edge" | "center" | "guide" | "area" | "end" | "mid";
export interface SnapLine { at: number; what: SnapTo }
export interface SnapLines { x: SnapLine[]; y: SnapLine[] }

/** The line nearest to any of `vals`, closer than `tol`; `d`: how far to move to be on it. */
export function nearestLine(vals: number[], lines: SnapLine[], tol: number): (SnapLine & { d: number }) | null {
  let best: (SnapLine & { d: number }) | null = null;
  for (const v of vals) for (const l of lines) {
    const d = l.at - v;
    if (Math.abs(d) < tol && (!best || Math.abs(d) < Math.abs(best.d))) best = { ...l, d };
  }
  return best;
}

/** A center grip contributes a single coordinate. Ordinary movement also
 *  considers the two outside edges and uses the low edge for the grid. */
export function snapDragAxis(source: BBox | Pt, axis: "x" | "y", delta: number, lines: SnapLine[], tol: number,
  grid: ((v: number) => number) | null) {
  const [lo, hi] = "x" in source ? [source[axis], source[axis]]
    : axis === "x" ? [source.minX, source.maxX] : [source.minY, source.maxY];
  const values = lo === hi ? [lo + delta] : [lo + delta, (lo + hi) / 2 + delta, hi + delta];
  const line = nearestLine(values, lines, tol);
  return { delta: line ? delta + line.d : grid ? grid(lo + delta) - lo : delta, line };
}

export interface Snapped { at: Pt; x: SnapLine | null; y: SnapLine | null; /** on the grid, at least one way */ grid: boolean }

/** A point of an outline itself: where one of its lines or curves ends, or its middle (`len`: how long that one is). */
export interface SnapSpot extends Pt { what: "end" | "mid" | "edge"; len: number }

/** A turn sharper than this is a corner; less, and it's one of the many short lines a curve is made of. */
const CORNER = (20 * Math.PI) / 180;

const spots = new WeakMap<Path[], SnapSpot[]>();
/** An object's own points to snap to. Kept: an outline is never changed in place, a changed one is a new list. */
export function spotsOf(paths: Path[]): SnapSpot[] {
  let out = spots.get(paths);
  if (out) return out;
  out = [];
  for (const p of paths) {
    let ns = nodesOf(p);
    const same = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-6;
    if (p.closed && ns.length > 1 && same(ns[0], ns[ns.length - 1])) ns = ns.slice(0, -1);
    const n = ns.length, own = !!p.nodes;
    const isEnd = ns.map((b, i) => {
      if (own || (!p.closed && (i === 0 || i === n - 1))) return true;
      const a = ns[(i + n - 1) % n], c = ns[(i + 1) % n];
      const turn = Math.atan2((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x), (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y));
      return Math.abs(turn) > CORNER;
    });
    for (let i = 0; i < n; i++) {
      if (isEnd[i]) out.push({ x: ns[i].x, y: ns[i].y, what: "end", len: 0 });
      const j = (i + 1) % n;
      if ((!p.closed && i === n - 1) || n < 2 || !isEnd[i] || !isEnd[j]) continue;
      const c = segment(ns, i);
      const m = c ? cubicAt(c, 0.5) : { x: (ns[i].x + ns[j].x) / 2, y: (ns[i].y + ns[j].y) / 2 };
      out.push({ ...m, what: "mid", len: Math.hypot(ns[j].x - ns[i].x, ns[j].y - ns[i].y) });
    }
  }
  spots.set(paths, out);
  return out;
}

/** The one of them nearest to `p`, closer than `tol`. A short line's middle is left out: its ends are right beside it. */
export function nearestSpot(p: Pt, of: Iterable<SnapSpot[]>, tol: number): SnapSpot | null {
  let best: SnapSpot | null = null, least = tol;
  for (const list of of) for (const s of list) {
    const d = Math.hypot(s.x - p.x, s.y - p.y);
    if (d < least && (s.what === "end" || s.len > tol * 4)) { best = s; least = d; }
  }
  return best;
}

/** Project onto the real outline, including the closing edge. During a node drag the
 *  segments incident to moving nodes are not stationary snap targets. */
export function nearestEdge(p: Pt, paths: Path[], tol: number, moving?: (pi: number, ni: number) => boolean): SnapSpot | null {
  let best: SnapSpot | null = null;
  let least = tol;
  for (let pi = 0; pi < paths.length; pi++) {
    const path = paths[pi];
    const ns = path.nodes ?? path.pts;
    if (ns.length < 2) continue;
    const count = path.closed ? ns.length : ns.length - 1;
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % ns.length;
      if (moving && (moving(pi, i) || moving(pi, j))) continue;
      const a = ns[i], b = ns[j];
      // The control polygon bounds the entire cubic. Reject distant segments
      // before sampling a curve, particularly on traced artwork.
      const c = path.nodes && segment(path.nodes, i);
      const outside = (q: Pt, axis: "x" | "y", sign: number) => (q[axis] - p[axis]) * sign > least;
      const beyond = (axis: "x" | "y", sign: number) =>
        outside(a, axis, sign) && outside(b, axis, sign) && (!c || (outside(c[1], axis, sign) && outside(c[2], axis, sign)));
      if (beyond("x", 1) || beyond("x", -1) || beyond("y", 1) || beyond("y", -1)) continue;
      const hit = closestOnSegment(ns, i, p);
      if (hit.d < least) {
        least = hit.d;
        best = { x: hit.pt.x, y: hit.pt.y, what: "edge", len: 0 };
      }
    }
  }
  return best;
}

/** `grid`: puts a number on the grid (none: snapping to the grid is off). `spot`: an outline's own point there, which
 *  comes before the lines and the grid. */
export function snapPoint(p: Pt, lines: SnapLines, tol: number, grid: ((v: number) => number) | null, spot: SnapSpot | null = null): Snapped {
  if (spot) return { at: { x: spot.x, y: spot.y }, x: { at: spot.x, what: spot.what }, y: { at: spot.y, what: spot.what }, grid: false };
  const x = nearestLine([p.x], lines.x, tol), y = nearestLine([p.y], lines.y, tol);
  return { at: { x: x ? x.at : grid ? grid(p.x) : p.x, y: y ? y.at : grid ? grid(p.y) : p.y }, x, y, grid: !!grid && (!x || !y) };
}

/** The first point of an outline being drawn, when a click at `p` would close it: three points or more, and near it. */
export const closesAt = (pts: Pt[], p: Pt, tol: number): Pt | null =>
  pts.length > 2 && Math.hypot(pts[0].x - p.x, pts[0].y - p.y) < tol ? pts[0] : null;
