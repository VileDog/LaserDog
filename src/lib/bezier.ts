// Cubic Bézier paths. A path's `nodes` are the true geometry; `pts` is the
// flattened polyline kept alongside for drawing and hit-testing. The Rust
// planner re-flattens nodes at output precision.
import type { CurveNode, Path, Pt } from "./types";

export const UI_TOL = 0.02; // mm

const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

export type Cubic = [Pt, Pt, Pt, Pt];

export const hasHandles = (n: CurveNode) => !!(n.in || n.out);
export const pathHasCurves = (p: Path) => !!p.nodes?.some(hasHandles);

/** Control points of segment i → i+1, or null if it is straight. */
export function segment(nodes: CurveNode[], i: number): Cubic | null {
  const a = nodes[i], b = nodes[(i + 1) % nodes.length];
  if (!a.out && !b.in) return null;
  return [{ x: a.x, y: a.y }, a.out ?? { x: a.x, y: a.y }, b.in ?? { x: b.x, y: b.y }, { x: b.x, y: b.y }];
}

function subdivide(c: Cubic, tol: number, depth: number, out: Pt[]) {
  const [p0, p1, p2, p3] = c;
  const dx = p3.x - p0.x, dy = p3.y - p0.y;
  const len = Math.max(Math.hypot(dx, dy), 1e-12);
  const d1 = Math.abs((p1.x - p0.x) * dy - (p1.y - p0.y) * dx) / len;
  const d2 = Math.abs((p2.x - p0.x) * dy - (p2.y - p0.y) * dx) / len;
  const short = Math.hypot(p1.x - p0.x, p1.y - p0.y) + Math.hypot(p2.x - p1.x, p2.y - p1.y) + Math.hypot(p3.x - p2.x, p3.y - p2.y) < tol;
  if (depth >= 14 || short || Math.max(d1, d2) <= tol) {
    out.push(p3);
    return;
  }
  const [l, r] = splitCubic(c, 0.5);
  subdivide(l, tol, depth + 1, out);
  subdivide(r, tol, depth + 1, out);
}

export function flattenNodes(nodes: CurveNode[], closed: boolean, tol = UI_TOL): Pt[] {
  if (!nodes.length) return [];
  const out: Pt[] = [{ x: nodes[0].x, y: nodes[0].y }];
  const segs = closed ? nodes.length : nodes.length - 1;
  for (let i = 0; i < segs; i++) {
    const c = segment(nodes, i);
    const b = nodes[(i + 1) % nodes.length];
    if (!c) out.push({ x: b.x, y: b.y });
    else subdivide(c, tol, 0, out);
  }
  if (closed && out.length > 1) out.pop();
  return out;
}

/** de Casteljau split at t. */
export function splitCubic(c: Cubic, t: number): [Cubic, Cubic] {
  const [p0, p1, p2, p3] = c;
  const p01 = lerp(p0, p1, t), p12 = lerp(p1, p2, t), p23 = lerp(p2, p3, t);
  const p012 = lerp(p01, p12, t), p123 = lerp(p12, p23, t);
  const m = lerp(p012, p123, t);
  return [[p0, p01, p012, m], [m, p123, p23, p3]];
}

export function cubicAt(c: Cubic, t: number): Pt {
  return splitCubic(c, t)[0][3];
}

/** Closest parameter t on segment i to point p (sampled, then refined). */
export function closestOnSegment(nodes: CurveNode[], i: number, p: Pt): { t: number; pt: Pt; d: number } {
  const a = nodes[i], b = nodes[(i + 1) % nodes.length];
  const c = segment(nodes, i);
  const at = (t: number): Pt => (c ? cubicAt(c, t) : lerp(a, b, t));
  let best = { t: 0, pt: at(0), d: Infinity };
  const N = c ? 48 : 1;
  if (!c) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    const pt = at(t);
    return { t, pt, d: Math.hypot(pt.x - p.x, pt.y - p.y) };
  }
  for (let k = 0; k <= N; k++) {
    const t = k / N, pt = at(t), d = Math.hypot(pt.x - p.x, pt.y - p.y);
    if (d < best.d) best = { t, pt, d };
  }
  let lo = Math.max(0, best.t - 1 / N), hi = Math.min(1, best.t + 1 / N);
  for (let it = 0; it < 20; it++) {
    const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
    const d1 = Math.hypot(at(m1).x - p.x, at(m1).y - p.y), d2 = Math.hypot(at(m2).x - p.x, at(m2).y - p.y);
    if (d1 < d2) hi = m2; else lo = m1;
  }
  const t = (lo + hi) / 2, pt = at(t);
  return { t, pt, d: Math.hypot(pt.x - p.x, pt.y - p.y) };
}

/** Insert a node at parameter t on segment i, keeping the curve shape exactly. */
export function insertAt(nodes: CurveNode[], i: number, t: number): CurveNode[] {
  const n = nodes.length;
  const j = (i + 1) % n;
  const c = segment(nodes, i);
  const out = nodes.map((x) => ({ ...x }));
  if (!c) {
    const p = lerp(nodes[i], nodes[j], t);
    out.splice(i + 1, 0, { x: p.x, y: p.y });
    return out;
  }
  const [l, r] = splitCubic(c, t);
  out[i] = { ...out[i], out: nodes[i].out ? l[1] : undefined };
  out[j] = { ...out[j], in: nodes[j].in ? r[2] : undefined };
  const m: CurveNode = { x: l[3].x, y: l[3].y, in: l[2], out: r[1], smooth: true };
  out.splice(i + 1, 0, m);
  return out;
}

/** Path from nodes, with its flattened points. */
export function withNodes(nodes: CurveNode[], closed: boolean): Path {
  return { closed, nodes, pts: flattenNodes(nodes, closed) };
}

/** Editable nodes for any path (plain polylines become corner nodes). */
export function nodesOf(p: Path): CurveNode[] {
  return p.nodes ? p.nodes.map((n) => ({ ...n })) : p.pts.map((q) => ({ x: q.x, y: q.y }));
}

export function mapNode(n: CurveNode, f: (p: Pt) => Pt): CurveNode {
  const a = f(n);
  return { ...n, x: a.x, y: a.y, in: n.in && f(n.in), out: n.out && f(n.out) };
}

/** Give a node smooth handles derived from its neighbors (Catmull-Rom style). */
export function autoSmooth(nodes: CurveNode[], i: number, closed: boolean): CurveNode {
  const n = nodes.length;
  const p = nodes[i];
  const prev = i > 0 ? nodes[i - 1] : closed ? nodes[n - 1] : null;
  const next = i < n - 1 ? nodes[i + 1] : closed ? nodes[0] : null;
  if (!prev && !next) return p;
  const a = prev ?? p, b = next ?? p;
  let tx = b.x - a.x, ty = b.y - a.y;
  const tl = Math.hypot(tx, ty) || 1;
  tx /= tl; ty /= tl;
  const lin = prev ? Math.hypot(p.x - prev.x, p.y - prev.y) / 3 : 0;
  const lout = next ? Math.hypot(next.x - p.x, next.y - p.y) / 3 : 0;
  return {
    ...p,
    smooth: true,
    sym: undefined,
    in: prev ? { x: p.x - tx * lin, y: p.y - ty * lin } : undefined,
    out: next ? { x: p.x + tx * lout, y: p.y + ty * lout } : undefined,
  };
}

/** Move a handle; smooth nodes keep the opposite handle collinear (its length is kept). */
export function moveHandle(n: CurveNode, which: "in" | "out", to: Pt, breakSmooth: boolean): CurveNode {
  const other = which === "in" ? "out" : "in";
  const res: CurveNode = { ...n, [which]: to };
  if (breakSmooth) return { ...res, smooth: false, sym: undefined };
  if (n.smooth && n[other]) {
    const o = n[other]!;
    const dx = n.x - to.x, dy = n.y - to.y;
    const ol = n.sym ? Math.hypot(dx, dy) : Math.hypot(o.x - n.x, o.y - n.y);
    const dl = Math.hypot(dx, dy) || 1;
    res[other] = { x: n.x + (dx / dl) * ol, y: n.y + (dy / dl) * ol };
  }
  return res;
}

/** Like autoSmooth, with both handles the same length (an end node has only one). */
export function autoSymmetric(nodes: CurveNode[], i: number, closed: boolean): CurveNode {
  const n = autoSmooth(nodes, i, closed);
  if (!n.in || !n.out) return n;
  const a = Math.hypot(n.in.x - n.x, n.in.y - n.y), b = Math.hypot(n.out.x - n.x, n.out.y - n.y), len = (a + b) / 2;
  const at = (h: Pt, l: number) => (l ? { x: n.x + ((h.x - n.x) / l) * len, y: n.y + ((h.y - n.y) / l) * len } : h);
  return { ...n, in: at(n.in, a), out: at(n.out, b), sym: true };
}

/** Drag segment i so its point at t moves by d: both handles give by the least that does it. Near a node the pull is
 *  as if a little farther in, or the handles would shoot off. A straight segment becomes a curve. */
export function bendSegment(nodes: CurveNode[], i: number, t: number, d: Pt): CurveNode[] {
  const j = (i + 1) % nodes.length, a = nodes[i], b = nodes[j];
  const c = segment(nodes, i) ?? [a, lerp(a, b, 1 / 3), lerp(a, b, 2 / 3), b];
  const u = Math.max(0.15, Math.min(0.85, t));
  const wa = 3 * u * (1 - u) ** 2, wb = 3 * u * u * (1 - u), sq = wa * wa + wb * wb;
  const out = [...nodes];
  out[i] = moveHandle(out[i], "out", { x: c[1].x + (d.x * wa) / sq, y: c[1].y + (d.y * wa) / sq }, false);
  out[j] = moveHandle(out[j], "in", { x: c[2].x + (d.x * wb) / sq, y: c[2].y + (d.y * wb) / sq }, false);
  return out;
}

/** Circle/ellipse as 4 Bézier nodes. */
export function ellipseNodes(cx: number, cy: number, rx: number, ry: number): CurveNode[] {
  const k = 0.5522847498;
  return [
    { x: cx + rx, y: cy, in: { x: cx + rx, y: cy - ry * k }, out: { x: cx + rx, y: cy + ry * k }, smooth: true },
    { x: cx, y: cy + ry, in: { x: cx + rx * k, y: cy + ry }, out: { x: cx - rx * k, y: cy + ry }, smooth: true },
    { x: cx - rx, y: cy, in: { x: cx - rx, y: cy + ry * k }, out: { x: cx - rx, y: cy - ry * k }, smooth: true },
    { x: cx, y: cy - ry, in: { x: cx - rx * k, y: cy - ry }, out: { x: cx + rx * k, y: cy - ry }, smooth: true },
  ];
}

/** A corner between two straight lines: where it is, the directions along both, and how far along them its arc begins. */
export interface CornerCut { ux: number; uy: number; vx: number; vy: number; la: number; lb: number; tanHalf: number; t: number }

/**
 * The corners of an outline and how far each is cut back for its radius: `r` for all, `radii` for single corners (by
 * point). Null where there's no corner. With `r` a corner takes at most half of each line; a corner with a radius of its
 * own may take what its neighbors leave.
 */
export function cornerCuts(pts: Pt[], closed: boolean, r: number, radii: Record<number, number> = {}): (CornerCut | null)[] {
  const n = pts.length;
  const cuts = pts.map((P, i): CornerCut | null => {
    if (n < 3 || (!closed && (i === 0 || i === n - 1))) return null;
    const A = pts[(i + n - 1) % n], B = pts[(i + 1) % n];
    const la = Math.hypot(A.x - P.x, A.y - P.y), lb = Math.hypot(B.x - P.x, B.y - P.y);
    if (la < 1e-9 || lb < 1e-9) return null;
    const ux = (A.x - P.x) / la, uy = (A.y - P.y) / la;
    const vx = (B.x - P.x) / lb, vy = (B.y - P.y) / lb;
    const theta = Math.acos(Math.max(-1, Math.min(1, ux * vx + uy * vy)));
    if (theta > Math.PI - 0.02 || theta < 1e-3) return null;
    const tanHalf = Math.tan(theta / 2);
    const own = radii[i];
    const t = own === undefined ? Math.min(Math.max(0, r) / tanHalf, la / 2, lb / 2) : Math.max(0, own) / tanHalf;
    return { ux, uy, vx, vy, la, lb, tanHalf, t };
  });
  const asked = cuts.map((c) => c?.t ?? 0);
  cuts.forEach((c, i) => {
    if (!c || radii[i] === undefined) return;
    for (const [j, len] of [[(i + n - 1) % n, c.la], [(i + 1) % n, c.lb]]) {
      const room = radii[j] === undefined ? len - asked[j] : asked[i] + asked[j] > len ? (len * asked[i]) / (asked[i] + asked[j]) : len;
      c.t = Math.min(c.t, room);
    }
  });
  return cuts;
}

/** The two nodes of a corner's true circular arc (as a Bézier), cut back by `t` along both lines. */
export function cornerArc(P: Pt, c: Pick<CornerCut, "ux" | "uy" | "vx" | "vy" | "tanHalf">, t: number): [CurveNode, CurveNode] {
  const h = (4 / 3) * Math.tan((Math.PI - 2 * Math.atan(c.tanHalf)) / 4) * t * c.tanHalf;
  const T1 = { x: P.x + c.ux * t, y: P.y + c.uy * t }, T2 = { x: P.x + c.vx * t, y: P.y + c.vy * t };
  return [{ ...T1, out: { x: T1.x - c.ux * h, y: T1.y - c.uy * h } }, { ...T2, in: { x: T2.x - c.vx * h, y: T2.y - c.vy * h } }];
}

/** A circular cutout centered at the node, rather than a fillet tangent to the two lines.
 *  At a reentrant corner the part of the circle inside the material is the long arc. */
export function invertedCornerArc(p: Pt, c: CornerCut, radius: number, reflex: boolean): CurveNode[] {
  const a = { x: p.x + c.ux * radius, y: p.y + c.uy * radius };
  const b = { x: p.x + c.vx * radius, y: p.y + c.vy * radius };
  const clockwise = c.ux * c.vy - c.uy * c.vx > 0;
  const nodes: CurveNode[] = [a];
  const sweep = clockwise !== reflex ? 1 : 0;
  for (const [out, incoming, end] of arcToCubics(a.x, a.y, radius, radius, 0, reflex ? 1 : 0, sweep, b.x, b.y)) {
    nodes[nodes.length - 1].out = out;
    nodes.push({ ...end, in: incoming, smooth: true });
  }
  // The arc meets the two straight segments at sharp corners.
  delete nodes[nodes.length - 1].smooth;
  return nodes;
}

/** Round the corners of a straight-edged outline (see cornerCuts for how the radii are limited). */
export function filletNodes(pts: Pt[], r: number, radii?: Record<number, number>, closed = true): CurveNode[] {
  if (pts.length < 3 || (r <= 0 && !radii)) return pts.map((p) => ({ x: p.x, y: p.y }));
  return cornerCuts(pts, closed, r, radii).flatMap((c, i): CurveNode[] =>
    !c || c.t * c.tanHalf < 0.01 ? [{ x: pts[i].x, y: pts[i].y }] : cornerArc(pts[i], c, c.t));
}

/** An outline with its corners rounded: all of them by `r` (closed outlines only), or single ones by `radii`. */
export function roundPath(p: Path, r: number, radii?: Record<number, number>): Path {
  const all = p.closed ? r : 0;
  return all > 0 || radii ? withNodes(filletNodes(p.pts, all, radii, p.closed), p.closed) : p;
}

/** SVG arc (endpoint form) → cubic segments, each ≤ 90°. Returns [c1, c2, end] triples. */
export function arcToCubics(
  x1: number, y1: number, rx: number, ry: number, phiDeg: number, large: number, sweep: number, x2: number, y2: number,
): [Pt, Pt, Pt][] {
  if (rx === 0 || ry === 0) return [[{ x: x1, y: y1 }, { x: x2, y: y2 }, { x: x2, y: y2 }]];
  rx = Math.abs(rx); ry = Math.abs(ry);
  const phi = (phiDeg * Math.PI) / 180, cp = Math.cos(phi), sp = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cp * dx + sp * dy, y1p = -sp * dx + cp * dy;
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  let c = Math.sqrt(Math.max(0, num / (rx * rx * y1p * y1p + ry * ry * x1p * x1p)));
  if (large === sweep) c = -c;
  const cxp = (c * rx * y1p) / ry, cyp = (-c * ry * x1p) / rx;
  const cx = cp * cxp - sp * cyp + (x1 + x2) / 2, cy = sp * cxp + cp * cyp + (y1 + y2) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9));
  const d = dt / n;
  const k = (4 / 3) * Math.tan(d / 4);
  const pt = (a: number) => ({ x: cx + rx * Math.cos(a) * cp - ry * Math.sin(a) * sp, y: cy + rx * Math.cos(a) * sp + ry * Math.sin(a) * cp });
  const deriv = (a: number) => ({ x: -rx * Math.sin(a) * cp - ry * Math.cos(a) * sp, y: -rx * Math.sin(a) * sp + ry * Math.cos(a) * cp });
  const out: [Pt, Pt, Pt][] = [];
  for (let i = 0; i < n; i++) {
    const a0 = t1 + i * d, a1 = a0 + d;
    const p0 = pt(a0), p1 = i === n - 1 ? { x: x2, y: y2 } : pt(a1);
    const d0 = deriv(a0), d1 = deriv(a1);
    out.push([{ x: p0.x + k * d0.x, y: p0.y + k * d0.y }, { x: p1.x - k * d1.x, y: p1.y - k * d1.y }, p1]);
  }
  return out;
}

export { mid };
