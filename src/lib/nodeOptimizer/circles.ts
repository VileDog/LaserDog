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
  // A deliberately drawn ellipse can also arrive as a sampled path. If
  // removing the principal-axis stretch makes it almost perfectly round,
  // keep its distinct axes. Uneven pixel traces still have local residuals.
  if (Math.hypot(xx - yy, 2 * xy) > 0.09 * (xx + yy)) {
    let lo = Infinity, hi = 0;
    for (let i = 0; i < n; i++) {
      const u = pts[i].x - x, v = pts[i].y - y;
      const d = yy * u * u - 2 * xy * u * v + xx * v * v;
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
    }
    if (hi < 1.15 * lo) return null;
  }
  const dx = (xz * yy - yz * xy) / (2 * det), dy = (yz * xx - xz * xy) / (2 * det);
  const r = Math.sqrt((xx + yy) / total + dx * dx + dy * dy);
  return { x: x + dx, y: y + dy, r };
}

// Traced circles often contain long chords and a few outlying pixels.
// Minimize the worst radial error, including the insides of straight edges.
// At each center the midpoint of the enclosing annulus is the minimax radius.
function refineCircle(pts: Pt[], initial: Pt & { r: number }) {
  function annulus(center: Pt) {
    let inner = Infinity, outer = 0;
    for (let i = 1; i < pts.length; i++) {
      inner = Math.min(inner, distSeg(center, pts[i - 1], pts[i]));
      outer = Math.max(outer, distance(center, pts[i]));
    }
    return { ...center, r: (inner + outer) / 2, error: (outer - inner) / 2 };
  }
  let best = annulus({ x: initial.x, y: initial.y });
  // A bounded local search keeps the fit close to the length-weighted seed.
  for (let step = initial.r / 8; step > initial.r * 1e-6; step /= 2) {
    const { x, y } = best;
    for (let i = 0; i < 8; i++) {
      const angle = i * Math.PI / 4;
      const trial = annulus({ x: x + step * Math.cos(angle), y: y + step * Math.sin(angle) });
      if (trial.error < best.error) best = trial;
    }
  }
  return best;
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
  if (ellipse) return null; // respect an explicitly drawn oval
  const linear = !pathHasCurves(original);
  if (linear && (original.nodes ?? original.pts).length < 9) return null;
  const pts = polyline(original, Math.min(0.005, tolerance / 10));
  if (!pts || pts.length < 9) return null;
  const seed = fitCircle(pts);
  if (!seed || !Number.isFinite(seed.r) || seed.r <= 1e-6) return null;
  let length = 0, twiceArea = 0, minRadius = Infinity, maxRadius = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const radius = distance(a, seed);
    minRadius = Math.min(minRadius, radius);
    maxRadius = Math.max(maxRadius, radius);
    length += distance(a, b);
    twiceArea += (a.x - seed.x) * (b.y - seed.y) - (a.y - seed.y) * (b.x - seed.x);
  }
  // Compactness is 1 for a circle and π/4 for a square. A small regular
  // polygon also has equal vertex radii, unlike a sparse pixel trace.
  const compactness = 2 * Math.PI * Math.abs(twiceArea) / (length * length);
  if (compactness < 0.82 || (linear && pts.length <= 16 && maxRadius - minRadius < seed.r * 0.01)) return null;
  // Preserve the original fit for clean circles. Only search when radial
  // noise is significant; cap the search cost on highly detailed artwork.
  const rough = maxRadius - minRadius > 0.03 * seed.r;
  if (rough && pts.length > 10_000) return null;
  const c = rough ? refineCircle(pts, seed) : seed;
  const limit = Math.min(tolerance, c.r * 0.2);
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
