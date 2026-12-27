import { ellipseOf } from "../svgExport";
import { ellipseNodes, pathHasCurves, withNodes } from "../bezier";
import { distSeg } from "../polyline";
import type { Path, Pt, ShapeSpec } from "../types";
import { polyline, withinDeviation } from "./contours";

type Fit = { path: Path; shape: ShapeSpec };
const distance = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

/** Fit x² + y² = 2 cx x + 2 cy y + k in local coordinates. Each sample
 *  represents half of each incident edge, so dense tracing on one side
 *  doesn't pull the center toward it. The input repeats the first point. */
function fitCircle(pts: Pt[]) {
  const n = pts.length - 1;
  let x = 0, y = 0, total = 0;
  const weights: number[] = [];
  let previous = distance(pts[n - 1], pts[0]);
  for (let i = 0; i < n; i++) {
    const next = distance(pts[i], pts[i + 1]);
    const w = (previous + next) / 2;
    weights.push(w);
    total += w;
    x += w * pts[i].x;
    y += w * pts[i].y;
    previous = next;
  }
  if (!(total > 0)) return null;
  x /= total;
  y /= total;
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
  for (let i = 0; i < n; i++) {
    const u = pts[i].x - x, v = pts[i].y - y, w = weights[i], z = u * u + v * v;
    xx += w * u * u;
    xy += w * u * v;
    yy += w * v * v;
    xz += w * u * z;
    yz += w * v * z;
  }
  const det = xx * yy - xy * xy;
  if (!(det > 1e-10 * (xx + yy) ** 2)) return null;
  const dx = (xz * yy - yz * xy) / (2 * det), dy = (yz * xx - xz * xy) / (2 * det);
  const r = Math.sqrt((xx + yy) / total + dx * dx + dy * dy);
  return { x: x + dx, y: y + dy, r };
}

/** Recognize only a complete, single traversal. A large deviation setting
 *  must not turn small squares, slots or coarse polygons into round holes. */
export function recognizeCircle(original: Path, tolerance: number): Fit | null {
  if (!original.closed || !Number.isFinite(tolerance) || tolerance <= 0) return null;
  // Don't refit the four cubic arcs of a native circle: their very small
  // radial approximation error would accumulate on every Apply.
  const ellipse = ellipseOf([original], 1e-9);
  if (ellipse && Math.abs(ellipse.rx - ellipse.ry) < Math.min(tolerance, 1e-9)) {
    return { path: original, shape: circleShape(ellipse.cx, ellipse.cy, ellipse.rx) };
  }
  if (!pathHasCurves(original) && (original.nodes ?? original.pts).length < 16) return null;
  const pts = polyline(original, Math.min(0.005, tolerance / 10));
  if (!pts || pts.length < 9) return null;
  const c = fitCircle(pts);
  if (!c || !Number.isFinite(c.r) || c.r <= 1e-6) return null;
  // A relative cap complements the physical limit for small features.
  const limit = Math.min(tolerance, c.r * 0.03);
  let angle = 0, travel = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    // Test the insides of chords too: every vertex of a regular polygon
    // lies on a circle, but the sides can be far from it.
    if (distance(a, c) > c.r + limit || distSeg(c, a, b) < c.r - limit) return null;
    const ax = a.x - c.x, ay = a.y - c.y, bx = b.x - c.x, by = b.y - c.y;
    const delta = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
    angle += delta;
    travel += Math.abs(delta);
  }
  if (Math.abs(Math.abs(angle) - 2 * Math.PI) > 1e-5 || travel > 2.04 * Math.PI) return null;
  const nodes = ellipseNodes(c.x, c.y, c.r, c.r);
  // Keep the winding of counters and mirrored outlines.
  if (angle < 0) {
    nodes.reverse();
    for (const n of nodes) [n.in, n.out] = [n.out, n.in];
  }
  const path = withNodes(nodes, true);
  if (!withinDeviation(original, path, limit)) return null;
  return { path, shape: circleShape(c.x, c.y, c.r) };
}

function circleShape(x: number, y: number, r: number): ShapeSpec {
  return { type: "ellipse", x: x - r, y: y - r, w: 2 * r, h: 2 * r, radius: 0, sides: 0, inner: 0 };
}
