// Outlines ready to draw. An object with a lot of detail (a traced picture: a thousand outlines, a hundred thousand
// points) took a quarter of a second to trace, three times for every step of a drag (PiLight#165). So its outline is made
// once, in mm, and drawn again at any zoom; a moved object uses the outline of where it came from, shifted.
import type { BBox, Path } from "./types";

/** The outline of `paths`, to draw shifted by dx, dy (mm). */
export interface Drawn { path: Path2D; dx: number; dy: number }

const made = new WeakMap<Path[], Path2D>();
const came = new WeakMap<Path[], { base: Path[]; dx: number; dy: number }>();

/** `now` is `was`, moved by dx, dy. */
export function movedFrom(now: Path[], was: Path[], dx: number, dy: number) {
  if (now === was) return;
  const b = came.get(was);
  came.set(now, b ? { base: b.base, dx: b.dx + dx, dy: b.dy + dy } : { base: was, dx, dy });
}

/** Where `paths` came from, and how far it was moved; itself if it wasn't. */
export const baseOf = (paths: Path[]): { base: Path[]; dx: number; dy: number } => came.get(paths) ?? { base: paths, dx: 0, dy: 0 };

export function drawnPath(paths: Path[]): Drawn {
  const { base, dx, dy } = baseOf(paths);
  let path = made.get(base);
  if (!path) made.set(base, (path = build(base)));
  return { path, dx, dy };
}

function one(p: Path): Path2D {
  const out = new Path2D();
  const nodes = p.nodes;
  if (nodes?.length) {
    out.moveTo(nodes[0].x, nodes[0].y);
    const count = p.closed ? nodes.length : nodes.length - 1;
    for (let i = 0; i < count; i++) {
      const a = nodes[i], b = nodes[(i + 1) % nodes.length];
      if (a.out || b.in) out.bezierCurveTo((a.out ?? a).x, (a.out ?? a).y, (b.in ?? b).x, (b.in ?? b).y, b.x, b.y);
      else out.lineTo(b.x, b.y);
    }
  } else p.pts.forEach((q, i) => (i ? out.lineTo(q.x, q.y) : out.moveTo(q.x, q.y)));
  if (p.closed) out.closePath();
  return out;
}

/** Each outline on its own first: closing one in a path that holds many takes Chrome and Edge longer the more it holds. */
function build(paths: Path[]): Path2D {
  if (paths.length === 1) return one(paths[0]);
  const all = new Path2D();
  for (const p of paths) all.addPath(one(p));
  return all;
}

/** Which objects are filled together, by id (an object that touches no other isn't in it). A layer's shapes engrave as one, so a
 *  letter's hole that is an object of its own stays empty: filled one by one, the hole came out darker than the letter
 *  (a LightBurn file of the user's, 2026-12-24). Boxes that only come near each other may land in one group; it looks the same. */
export function fillsTogether<T extends { id: string; layerId: string; paths: Path[] }>(items: T[], box: (it: T) => BBox): Map<string, T[]> {
  const out = new Map<string, T[]>();
  const layers = new Map<string, { it: T; b: BBox; n: number }[]>();
  items.forEach((it, n) => {
    // an open line isn't filled when it engraves: it mustn't turn what it crosses inside out
    if (!it.paths.length || it.paths.some((p) => !p.closed)) return;
    const l = layers.get(it.layerId);
    const x = { it, b: box(it), n };
    if (l) l.push(x); else layers.set(it.layerId, [x]);
  });
  for (const list of layers.values()) {
    if (list.length < 2) continue;
    // from left to right, joining what meets
    list.sort((a, b) => a.b.minX - b.b.minX);
    let open: { b: BBox; of: typeof list }[] = [];
    const done: typeof open = [];
    for (const x of list) {
      const g = { b: { ...x.b }, of: [x] };
      let rest: typeof open = [];
      for (let i = 0; i < open.length; i++) {
        const o = open[i];
        if (o.b.maxX < g.b.minX) done.push(o);
        else if (o.b.minY <= g.b.maxY && o.b.maxY >= g.b.minY) {
          // the bigger list takes the smaller in
          const [big, small] = o.of.length > g.of.length ? [o.of, g.of] : [g.of, o.of];
          for (const y of small) big.push(y);
          g.of = big;
          g.b = { minX: Math.min(g.b.minX, o.b.minX), minY: Math.min(g.b.minY, o.b.minY), maxX: Math.max(g.b.maxX, o.b.maxX), maxY: Math.max(g.b.maxY, o.b.maxY) };
          // it grew: it may meet one it didn't before
          open.push(...rest);
          rest = [];
        } else rest.push(o);
      }
      rest.push(g);
      open = rest;
    }
    for (const g of [...done, ...open]) {
      if (g.of.length < 2) continue;
      const of = g.of.sort((a, b) => a.n - b.n).map((y) => y.it);
      for (const it of of) out.set(it.id, of);
    }
  }
  return out;
}

const joined = new WeakMap<Path2D, { parts: Drawn[]; path: Path2D }>();

/** Several objects' outlines as one path, kept while they move together. */
export function drawnTogether(all: Path[][]): Drawn {
  const parts = all.map(drawnPath);
  const { path: key, dx, dy } = parts[0];
  const old = joined.get(key);
  const same = old && old.parts.length === parts.length && parts.every((p, i) => {
    const o = old.parts[i];
    return o.path === p.path && Math.abs(o.dx - old.parts[0].dx - p.dx + dx) < 1e-6 && Math.abs(o.dy - old.parts[0].dy - p.dy + dy) < 1e-6;
  });
  if (same) return { path: old.path, dx, dy };
  const path = new Path2D();
  for (const p of parts) path.addPath(p.path, new DOMMatrix([1, 0, 0, 1, p.dx - dx, p.dy - dy]));
  joined.set(key, { parts, path });
  return { path, dx, dy };
}
