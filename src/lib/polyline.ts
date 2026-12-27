import type { Pt } from "./types";

export function distSeg(p: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Ramer–Douglas–Peucker simplification (closed paths keep their first point). */
export function simplifyPts(pts: Pt[], tol: number, closed: boolean): Pt[] {
  if (pts.length < 3) return pts;
  const src = closed ? [...pts, pts[0]] : pts;
  const keep = new Uint8Array(src.length);
  keep[0] = keep[src.length - 1] = 1;
  const stack: [number, number][] = [[0, src.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let best = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = distSeg(src[i], src[a], src[b]);
      if (d > best) { best = d; idx = i; }
    }
    if (best > tol && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const out = src.filter((_, i) => keep[i]);
  if (closed) out.pop();
  return closed && out.length < 3 ? pts : out;
}
