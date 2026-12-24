// Outlines ready to draw. An object with a lot of detail (a traced picture: a thousand outlines, a hundred thousand
// points) took a quarter of a second to trace, three times for every step of a drag (PiLight#165). So its outline is made
// once, in mm, and drawn again at any zoom; a moved object uses the outline of where it came from, shifted.
import type { Path } from "./types";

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
