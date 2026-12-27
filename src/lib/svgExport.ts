// Shapes as SVG, with their curves kept: Béziers stay Béziers, and a circle or ellipse is one again. What has no curve
// (or came in as points) is lines.
import { ellipseNodes, segment } from "./bezier";
import type { Path, Pt } from "./types";

/** mm, to 0.1 µm */
const n = (v: number) => String(+v.toFixed(4) || 0);

/** Path data, moved so that x0, y0 is the drawing's corner */
export function svgData(paths: Path[], x0 = 0, y0 = 0, digits = 4): string {
  const coord = (v: number) => String(+v.toFixed(digits) || 0);
  const at = (p: Pt) => `${coord(p.x - x0)} ${coord(p.y - y0)}`;
  return paths.map(({ pts, nodes, closed }) => {
    if (!nodes?.length) return pts.length ? `M${pts.map(at).join("L")}${closed ? "Z" : ""}` : "";
    let d = `M${at(nodes[0])}`;
    for (let i = 0; i < (closed ? nodes.length : nodes.length - 1); i++) {
      const c = segment(nodes, i);
      if (c) d += `C${at(c[1])} ${at(c[2])} ${at(c[3])}`;
      // the last straight side is what Z draws
      else if (i < nodes.length - 1) d += `L${at(nodes[i + 1])}`;
    }
    return d + (closed ? "Z" : "");
  }).join("");
}

/** The ellipse a shape is, if it's exactly one that isn't turned */
export function ellipseOf(paths: Path[], epsilon = 1e-4) {
  const q = paths.length === 1 && paths[0].closed ? paths[0].nodes : undefined;
  if (q?.length !== 4) return null;
  const xs = q.map((p) => p.x), ys = q.map((p) => p.y);
  const x = Math.min(...xs), y = Math.min(...ys), rx = (Math.max(...xs) - x) / 2, ry = (Math.max(...ys) - y) / 2;
  const near = (a?: Pt, b?: Pt) => !!a && !!b && Math.hypot(a.x - b.x, a.y - b.y) < epsilon;
  // whichever point it begins at, and either way round (a mirrored one)
  const want = ellipseNodes(x + rx, y + ry, rx, ry);
  // Match a single traversal. A path can visit all four anchors in a
  // different order (or reverse just one pair of handles) without being an ellipse.
  const fits = rx > 0 && ry > 0 && want.some((first, start) =>
    near(q[0], first) && [1, -1].some((dir) => q.every((p, i) => {
      const w = want[(start + dir * i + 4) % 4];
      return near(p, w) && near(p.in, dir === 1 ? w.in : w.out) && near(p.out, dir === 1 ? w.out : w.in);
    })));
  return fits ? { cx: x + rx, cy: y + ry, rx, ry } : null;
}

/** A shape's element with these attributes */
export function svgShape(paths: Path[], attrs: string, x0 = 0, y0 = 0): string {
  const e = ellipseOf(paths);
  if (!e) return `<path d="${svgData(paths, x0, y0)}" ${attrs}/>`;
  const c = `cx="${n(e.cx - x0)}" cy="${n(e.cy - y0)}"`;
  return Math.abs(e.rx - e.ry) < 5e-5 ? `<circle ${c} r="${n(e.rx)}" ${attrs}/>` : `<ellipse ${c} rx="${n(e.rx)}" ry="${n(e.ry)}" ${attrs}/>`;
}
