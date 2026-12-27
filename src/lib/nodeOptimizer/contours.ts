import { distSeg } from "../polyline";
import { nodesOf, pathHasCurves, segment, splitCubic, withNodes, type Cubic } from "../bezier";
import type { Path, Pt } from "../types";

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const mix = (a: Pt, b: Pt, t = 0.5) => ({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
function turn(a: Pt, b: Pt, c: Pt) {
  const x = b.x - a.x, y = b.y - a.y, u = c.x - b.x, v = c.y - b.y;
  return Math.atan2(x * v - y * u, x * u + y * v);
}

// Sample by physical distance, not vertex index. A long run of pixels
// should have the same weight as a straight edge of the same length.
function along(path: Path, i: number, direction: number, distance: number) {
  const p = path.pts, n = p.length;
  for (let k = 1; k < n; k++) {
    const j = (i + direction + n) % n;
    if (!path.closed && Math.abs(i - j) !== 1) break;
    const d = dist(p[i], p[j]);
    if (d >= distance) return mix(p[i], p[j], distance / d);
    distance -= d;
    i = j;
  }
  return p[i];
}

/** Repeated, alternating short turns indicate pixel steps. Keep isolated
 *  corners and ends pinned. Only the fitting input is filtered. */
export function deStaircase(path: Path, tolerance: number): Path {
  const p = path.pts, n = p.length;
  if (n < 7 || pathHasCurves(path)) return path;
  const step = p.map((q, i) => {
    if (!path.closed && (!i || i === n - 1)) return 0;
    const a = p[(i + n - 1) % n], b = p[(i + 1) % n];
    const angle = turn(a, q, b);
    return Math.min(dist(a, q), dist(q, b)) <= 2 * tolerance && Math.abs(angle) > 0.32 ? Math.sign(angle) : 0;
  });
  const noisy = step.map((sign, i) => {
    const j = (i + 1) % n;
    return sign && step[j] === -sign && dist(p[i], p[j]) <= 2 * tolerance;
  });
  if (noisy.filter(Boolean).length < 2) return path;
  let changed = false;
  const pts = p.map((q, i) => {
    if (!noisy[i] && !noisy[(i + n - 1) % n]) return q;
    const l = along(path, i, -1, 3 * tolerance), r = along(path, i, 1, 3 * tolerance);
    if (Math.abs(turn(l, q, r)) > Math.PI / 3) return q;
    const center = mix(l, r);
    const delta = dist(q, center);
    if (delta < 1e-8) return q;
    changed = true;
    return mix(q, center, Math.min(0.8, 0.45 * tolerance / delta));
  });
  return changed ? { closed: path.closed, pts } : path;
}

// Use the finite chord for flatness so a handle beyond an endpoint
// cannot hide a backtracking curve. Reserve this error on both paths.
export function polyline(path: Path, eps: number) {
  const ns = nodesOf(path);
  if (ns.length < 2) return null;
  const pts: Pt[] = [ns[0]];
  function append(c: Cubic, depth: number): boolean {
    if (distSeg(c[1], c[0], c[3]) <= eps && distSeg(c[2], c[0], c[3]) <= eps) {
      pts.push(c[3]);
      return true;
    }
    if (depth >= 18 || pts.length > 50000) return false;
    const [l, r] = splitCubic(c, 0.5);
    return append(l, depth + 1) && append(r, depth + 1);
  }
  for (let i = 0; i < ns.length - Number(!path.closed); i++) {
    const c = segment(ns, i);
    if (c) { if (!append(c, 0)) return null; }
    else pts.push(ns[(i + 1) % ns.length]);
  }
  return pts;
}

// Distance to one segment is convex: if it covers both ends it also covers
// the interval. Otherwise bisect to check between anchors, in both directions.
function covered(src: Pt[], dst: Pt[], tol: number) {
  // Reuse the last matching edge. Most consecutive intervals lie near it.
  let budget = 2_000_000, cursor = 0;
  const n = dst.length - 1;
  function near(a: Pt, b: Pt, depth: number): boolean {
    const m = mix(a, b), half = dist(a, b) / 2;
    let nearest = Infinity, best = cursor;
    for (let k = 0; k < n; k++) {
      if (--budget < 0) return false;
      const j = (cursor + k) % n, p = dst[j], q = dst[j + 1];
      if (m.x < Math.min(p.x, q.x) - tol || m.x > Math.max(p.x, q.x) + tol ||
          m.y < Math.min(p.y, q.y) - tol || m.y > Math.max(p.y, q.y) + tol) continue;
      const d = distSeg(m, p, q);
      if (d < nearest) { nearest = d; best = j; }
      if (d <= tol && (d + half <= tol || (distSeg(a, p, q) <= tol && distSeg(b, p, q) <= tol))) {
        cursor = j;
        return true;
      }
    }
    cursor = best;
    return nearest <= tol && depth < 16 && near(a, m, depth + 1) && near(m, b, depth + 1);
  }
  for (let i = 1; i < src.length; i++) if (!near(src[i - 1], src[i], 0)) return false;
  return true;
}

function area(pts: Pt[]) {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) sum += pts[i - 1].x * pts[i].y - pts[i].x * pts[i - 1].y;
  return sum;
}

export function withinDeviation(original: Path, result: Path, tolerance: number) {
  if (original === result) return true;
  if (!Number.isFinite(tolerance) || tolerance <= 0) return false;
  if (original.closed !== result.closed || result.pts.length < (result.closed ? 3 : 2)) return false;
  const eps = tolerance / 40;
  const a = polyline(original, eps), b = polyline(result, eps);
  if (!a || !b) return false;
  if (original.closed) {
    if (area(a) * area(b) <= 0) return false;
  } else if (dist(a[0], b[0]) > 1e-6 || dist(a[a.length - 1], b[b.length - 1]) > 1e-6) return false;
  const remaining = tolerance - 2 * eps;
  return covered(a, b, remaining) && covered(b, a, remaining);
}

/** Align handles at shallow joins. Never displace an anchor or bend a line. */
export function alignTangents(path: Path, tolerance: number) {
  if (!path.nodes) return path;
  const ns = path.nodes;
  let changed = false;
  const out = ns.map((p, i) => {
    if ((!path.closed && (!i || i === ns.length - 1)) || (!p.in && !p.out)) return p;
    const a = p.in ?? ns[(i + ns.length - 1) % ns.length], b = p.out ?? ns[(i + 1) % ns.length];
    const l = dist(p, a), r = dist(p, b);
    if (!l || !r || Math.abs(turn(a, p, b)) > Math.PI / 7) return p;
    const left = mix(p, a, -1 / l), right = mix(p, b, 1 / r);
    const dir = !p.in ? left : !p.out ? right : mix(left, right);
    const scale = dist(p, dir);
    const incoming = p.in && mix(p, dir, -l / scale), outgoing = p.out && mix(p, dir, r / scale);
    const move = Math.max(incoming ? dist(incoming, a) : 0, outgoing ? dist(outgoing, b) : 0);
    if (move < 1e-8 || move > tolerance * 0.75) return p;
    changed = true;
    return { ...p, in: incoming, out: outgoing, smooth: true };
  });
  return changed ? withNodes(out, path.closed) : path;
}
