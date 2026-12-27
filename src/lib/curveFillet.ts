import { arcToCubics, cornerCuts, cubicAt, segment, splitCubic, type Cubic } from "./bezier";
import type { CurveNode, Pt } from "./types";

// Both sides run away from the original node. Straight sides use a linear parameter.
type Side = { start: Pt; end: Pt; curve: Cubic | null };
const diff = (a: Pt, b: Pt) => ({ x: a.x - b.x, y: a.y - b.y });
const cross = (a: Pt, b: Pt) => a.x * b.y - a.y * b.x;
const length = (v: Pt) => Math.hypot(v.x, v.y);

function tangentPoint(side: Side) {
  const { start, curve, end } = side;
  return curve?.find(q => length(diff(q, start)) > 1e-9) ?? end;
}

export function curvedCorner(ns: CurveNode[], i: number) {
  const j = (i + ns.length - 1) % ns.length;
  const incoming = segment(ns, j);
  const a: Side = { start: ns[i], end: ns[j], curve: incoming && [incoming[3], incoming[2], incoming[1], incoming[0]] };
  const b: Side = { start: ns[i], end: ns[(i + 1) % ns.length], curve: segment(ns, i) };
  const angle = cornerCuts([tangentPoint(a), ns[i], tangentPoint(b)], false, 0)[1];
  return angle && { a, b, angle };
}

function at(side: Side, t: number) {
  const { start, end, curve } = side;
  if (curve) return cubicAt(curve, t);
  return { x: start.x + t * (end.x - start.x), y: start.y + t * (end.y - start.y) };
}

// First intersection with the circle around the vertex, even on a returning curve.
function atDistance(side: Side, distance: number, limit: number) {
  if (!side.curve) return distance / length(diff(side.end, side.start));
  const distanceAt = (t: number) => length(diff(at(side, t), side.start));
  let lo = 0, hi = limit;
  for (let k = 1; k <= 16; k++) {
    hi = limit * k / 16;
    if (distanceAt(hi) + 1e-10 >= distance) break;
    lo = hi;
  }
  if (lo === hi) return null;
  if (Math.abs(distanceAt(hi) - distance) < 1e-10) return hi;
  for (let k = 0; k < 32; k++) {
    const mid = (lo + hi) / 2;
    if (distanceAt(mid) < distance) lo = mid; else hi = mid;
  }
  return hi;
}

function offset(side: Side, t: number, r: number) {
  const p = at(side, t);
  const c = side.curve;
  const u = 1 - t;
  const d = c ? {
    x: u*u*(c[1].x-c[0].x) + 2*u*t*(c[2].x-c[1].x) + t*t*(c[3].x-c[2].x),
    y: u*u*(c[1].y-c[0].y) + 2*u*t*(c[2].y-c[1].y) + t*t*(c[3].y-c[2].y),
  } : diff(side.end, side.start);
  const scale = r / length(d);
  return { x: p.x - d.y * scale, y: p.y + d.x * scale };
}

// A tangent fillet's center lies on both offset curves. Newton steps solve
// their intersection in the two original Bézier parameters.
function tangentCuts(a: Side, b: Side, u: number, v: number, signedRadius: number) {
  const h = 1e-6;
  for (let k = 0; k < 14; k++) {
    const left = offset(a, u, signedRadius), right = offset(b, v, -signedRadius);
    const gap = diff(right, left);
    if (length(gap) < 1e-8) return { u, v };
    const du = diff(offset(a, u + h, signedRadius), left);
    const dv = diff(offset(b, v + h, -signedRadius), right);
    const det = cross(du, dv);
    if (!Number.isFinite(det) || Math.abs(det) < 1e-24) return null;
    u += h * cross(gap, dv) / det;
    v += h * cross(gap, du) / det;
    if (!(u > 0 && u < 1 && v > 0 && v < 1)) return null;
  }
  return null;
}

export function curveFillet(corner: NonNullable<ReturnType<typeof curvedCorner>>, radius: number,
  invert: boolean, reflex: boolean, limitA: number, limitB: number) {
  const { a, b, angle } = corner;
  const turn = Math.sign(angle.ux * angle.vy - angle.uy * angle.vx);
  const factor = invert ? 1 : angle.tanHalf;
  const fit = (r: number) => {
    const ta = atDistance(a, r / factor, limitA), tb = atDistance(b, r / factor, limitB);
    if (ta === null || tb === null) return null;
    const cut = invert ? { u: ta, v: tb } : tangentCuts(a, b, ta, tb, r * turn);
    if (!cut || cut.u > limitA || cut.v > limitB) return null;
    const from = at(a, cut.u), to = at(b, cut.v);
    if (length(diff(from, to)) < 1e-8) return null;
    const sweep = invert ? (turn > 0) !== reflex : turn < 0;
    const nodes: CurveNode[] = [{ x: from.x, y: from.y }];
    for (const [out, incoming, end] of arcToCubics(from.x, from.y, r, r, 0, Number(reflex), Number(sweep), to.x, to.y)) {
      nodes[nodes.length - 1].out = out;
      nodes.push({ ...end, in: incoming, smooth: true });
    }
    if (invert) delete nodes[nodes.length - 1].smooth;
    return { ...cut, nodes };
  };
  // When the requested radius doesn't fit, find the largest usable one.
  let lo = 0, hi = Math.min(radius, factor * Math.min(
    length(diff(at(a, limitA), a.start)), length(diff(at(b, limitB), b.start))));
  let best = null;
  for (let k = 0; k < 20 && hi >= 0.01; k++) {
    const r = k === 0 ? hi : (lo + hi) / 2;
    const result = fit(r);
    if (result && r >= 0.01) {
      if (!k) return result;
      best = result;
      lo = r;
    } else hi = r;
  }
  return best;
}

/** Preserve the original cubic between the two new contact points. */
export function trimCurve(c: Cubic, start: number, end: number, a: CurveNode, b: CurveNode) {
  if (end - start < 1e-9) {
    delete a.out;
    delete b.in;
    return;
  }
  const left = end === 1 ? c : splitCubic(c, end)[0];
  const kept = start === 0 ? left : splitCubic(left, start / end)[1];
  a.out = kept[1];
  b.in = kept[2];
}
