// The freehand pen: what's drawn between press and release, steadied, then fitted with curves (api.fitCurves).
import { nodesOf } from "./bezier";
import { fromNodes, reverseNodes } from "./actions/nodes";
import { unitOf } from "./groups";
import type { CurveNode, Item, Path, Pt } from "./types";

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

/** How near the mouse must be let go for the stroke to merge, in screen pixels. */
export const MERGE_PX = 14;

/** The end node of an open line: a stroke that starts or ends there becomes part of it. */
export interface FreeEnd { id: string; pi: number; last: boolean; at: Pt }

/** The free ends on a layer. (A group is one object, so its lines are left alone, unless it's being edited inside.) */
export function freeEnds(items: Item[], layerId: string): FreeEnd[] {
  return items.flatMap((i) => (i.kind !== "vector" || unitOf(i) || i.layerId !== layerId ? [] : i.paths.flatMap((p, pi): FreeEnd[] =>
    p.closed || p.pts.length < 2 ? [] : [{ id: i.id, pi, last: false, at: p.pts[0] }, { id: i.id, pi, last: true, at: p.pts[p.pts.length - 1] }])));
}

const nearest = (p: Pt, ends: FreeEnd[], r: number): FreeEnd | null => {
  let best: FreeEnd | null = null;
  for (const e of ends) if (dist(p, e.at) < r && (!best || dist(p, best.at) > dist(p, e.at))) best = e;
  return best;
};

/** Does the stroke end where it started? Small ones must come closer, so a little "c" stays open. */
export function endsAtStart(ink: Pt[], px: number): boolean {
  const far = ink.reduce((m, p) => Math.max(m, dist(p, ink[0])), 0);
  return far > 24 * px && dist(ink[0], ink[ink.length - 1]) < Math.min(MERGE_PX * px, far * 0.3);
}

/** What a stroke would merge with if it were let go now: at its start, and at its end (also its own start, "own"). */
export function mergesWith(ink: Pt[], ends: FreeEnd[], px: number): { start: FreeEnd | null; stop: FreeEnd | "own" | null } {
  const start = nearest(ink[0], ends, MERGE_PX * px);
  const last = ink[ink.length - 1];
  const far = ink.reduce((m, p) => Math.max(m, dist(p, ink[0])), 0);
  if (far < 24 * px) return { start, stop: null }; // hardly begun
  // an end takes one line only: not the one it started from
  const stop = nearest(last, ends.filter((e) => !start || e.id !== start.id || e.pi !== start.pi || e.last !== start.last), MERGE_PX * px);
  if (!start && endsAtStart(ink, px) && (!stop || dist(last, ink[0]) <= dist(last, stop.at))) return { start, stop: "own" };
  return { start, stop };
}

/** Bend the last stretch of a line so it ends exactly at `to`. */
function endAt(pts: Pt[], to: Pt, px: number): Pt[] {
  const last = pts[pts.length - 1], dx = to.x - last.x, dy = to.y - last.y;
  const reach = Math.max(4 * Math.hypot(dx, dy), 20 * px);
  const out = [...pts];
  let gone = 0;
  for (let i = pts.length - 1; i > 0 && gone < reach; i--) {
    const u = 1 - gone / reach, w = u * u * (3 - 2 * u);
    out[i] = { x: pts[i].x + dx * w, y: pts[i].y + dy * w };
    gone += dist(pts[i], pts[i - 1]);
  }
  out[out.length - 1] = { x: to.x, y: to.y };
  return out;
}

/** The stroke, starting and ending exactly on what it merges with. */
export function pullTo(ink: Pt[], start: FreeEnd | null, stop: FreeEnd | null, px: number): Pt[] {
  let pts = ink;
  if (stop) pts = endAt(pts, stop.at, px);
  if (start) pts = endAt([...pts].reverse(), start.at, px).reverse();
  return pts;
}

/** A line from the line or curve tool that starts or ends right on the end of another (as when it snapped there): that
 *  line with it, as `attach` gives it. Null when it touches none. */
export function attachDrawn(items: Item[], line: Path, ends: FreeEnd[]): { items: Item[]; id: string } | null {
  if (line.closed || line.pts.length < 2) return null;
  const on = (p: Pt, but?: FreeEnd | null) => nearest(p, ends.filter((e) => e !== but), 1e-3);
  const start = on(line.pts[0]);
  let stop = on(line.pts[line.pts.length - 1], start);
  if (start && stop && start.id === stop.id && start.pi === stop.pi) {
    // back and forth between the same two points isn't a shape
    const i = items.find((x) => x.id === start.id), p = i?.kind === "vector" ? i.paths[start.pi] : null;
    if (p && !p.nodes && !line.nodes && p.pts.length + line.pts.length < 5) stop = null;
  }
  return start || stop ? attach(items, line, start, stop) : null;
}

/** Make a fitted stroke part of the lines it starts and ends on; on both ends of one line that closes the shape. Gives
 *  the new objects and the id of the one it's in: the line it started from, else the one it ended on. */
export function attach(items: Item[], stroke: Path, start: FreeEnd | null, stop: FreeEnd | null): { items: Item[]; id: string } | null {
  const path = (e: FreeEnd) => {
    const i = items.find((x) => x.id === e.id);
    return i?.kind === "vector" ? i.paths[e.pi] : undefined;
  };
  const home = start ?? stop;
  if (!home || [start, stop].some((e) => e && (!path(e) || path(e)!.closed))) return null;
  const join = (a: CurveNode[], b: CurveNode[]): CurveNode[] => {
    const p = a[a.length - 1], q = b[0];
    const n: CurveNode = { x: p.x, y: p.y };
    if (p.in) n.in = p.in;
    if (q.out) n.out = q.out;
    if (n.in && n.out) {
      // it runs on in the same direction: a smooth node
      const turn = Math.atan2(n.out.y - n.y, n.out.x - n.x) - Math.atan2(n.y - n.in.y, n.x - n.in.x);
      if (Math.cos(turn) > 0.97) n.smooth = true;
    }
    return [...a.slice(0, -1), n, ...b.slice(1)];
  };
  let row = nodesOf(stroke);
  const same = !!start && !!stop && start.id === stop.id && start.pi === stop.pi;
  if (start) { const a = nodesOf(path(start)!); row = join(start.last ? a : reverseNodes(a), row); }
  if (stop && !same) { const b = nodesOf(path(stop)!); row = join(row, stop.last ? reverseNodes(b) : b); }
  if (same) { const round = join(row, row); row = [round[row.length - 1], ...row.slice(1, -1)]; }
  const gone = (e: FreeEnd | null, id: string, pi: number) => !!e && e.id === id && e.pi === pi;
  const out = items.flatMap((i): Item[] => {
    if (i.kind !== "vector" || !(i.id === start?.id || i.id === stop?.id)) return [i];
    const { shape: _s, text: _t, barcode: _b, ...rest } = i;
    const paths = i.paths.flatMap((p, pi) => (gone(home, i.id, pi) ? [fromNodes(row, same)] : gone(start, i.id, pi) || gone(stop, i.id, pi) ? [] : [p]));
    return paths.length ? [{ ...rest, paths }] : [];
  });
  return { items: out, id: home.id };
}

/** A stroke as drawn → an outline to fit curves to, or null for a mere click. `px` = one screen pixel in mm: the mouse
 *  moves in whole pixels, so points closer than that are only jitter. Ending near the start closes the shape
 *  (not for the eraser: `canClose`). */
export function strokePath(ink: Pt[], px: number, canClose = true): Path | null {
  if (!ink.length) return null;
  const far = ink.reduce((m, p) => Math.max(m, dist(p, ink[0])), 0);
  if (far < 3 * px) return null;
  const last = ink[ink.length - 1];
  const closed = canClose && endsAtStart(ink, px);
  if (closed) ink = endAt(ink, ink[0], px);
  let pts: Pt[] = [];
  for (const p of ink) if (!pts.length || dist(p, pts[pts.length - 1]) >= 2 * px) pts.push(p);
  if (closed) while (pts.length > 3 && dist(pts[pts.length - 1], pts[0]) < 4 * px) pts.pop();
  else if (dist(pts[pts.length - 1], last) > 0) {
    // it ends exactly where the mouse was let go
    if (pts.length > 1 && dist(pts[pts.length - 1], last) < 2 * px) pts.pop();
    pts.push(last);
  }
  const n = pts.length;
  for (let pass = 0; pass < 2; pass++) {
    const was = pts;
    pts = was.map((p, i) => {
      if (!closed && (i === 0 || i === n - 1)) return p;
      const a = was[(i + n - 1) % n], b = was[(i + 1) % n];
      return { x: (a.x + 2 * p.x + b.x) / 4, y: (a.y + 2 * p.y + b.y) / 4 };
    });
  }
  return { pts, closed };
}
