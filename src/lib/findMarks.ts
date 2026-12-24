// Print & Cut: finding the printed marks in a photo of the bed (the user, 2026-12-23: the xTool P3's head can't be moved
// from PiLight, but its camera sees the print). The photo is already laid on the bed (`bedPicture` in cameraRuntime.ts).
// A mark is looked for by its own shape, dark on light, at any turn, and the two together by how far apart they were
// drawn: the artwork, or the honeycomb under it, has much that looks like one mark, but hardly two at that distance.
import type { Path, Pt } from "./types";

/** A picture of the bed from above: `ppm` pixels per mm, its corner on the bed's back left, brightness 0–255. */
export interface BedPicture { data: Float32Array; w: number; h: number; ppm: number }

/** One mark as drawn: its outlines about its center (mm), and whether it's printed filled. */
export interface MarkShape { paths: Path[]; filled: boolean }

/** a match this good is the mark: on drawn photos the marks reach 0.85 to 0.9, artwork and honeycomb 0.45 */
const SURE = 0.6;
/** where the user clicked, less will do: they've seen it */
const SURE_AT_CLICK = 0.5;
/** another pair nearly as good as the best: which one is it? */
const CLEAR_BY = 0.06;

/** RGBA to brightness. */
export function brightness(p: { data: Uint8ClampedArray; width: number; height: number }, ppm: number): BedPicture {
  const n = p.width * p.height, data = new Float32Array(n), d = p.data;
  // where the camera sees nothing it's neither dark nor light
  for (let i = 0, o = 0; i < n; i++, o += 4) data[i] = d[o + 3] ? d[o] * 0.3 + d[o + 1] * 0.59 + d[o + 2] * 0.11 : 128;
  return { data, w: p.width, h: p.height, ppm };
}

/** 3 × 3 mean. */
function soft(p: BedPicture): BedPicture {
  const { w, h, data: s } = p, a = new Float32Array(s.length), b = new Float32Array(s.length);
  for (let y = 0; y < h; y++) for (let x = 0, i = y * w; x < w; x++, i++) a[i] = (s[x ? i - 1 : i] + s[i] + s[x < w - 1 ? i + 1 : i]) / 3;
  for (let y = 0; y < h; y++) for (let x = 0, i = y * w; x < w; x++, i++) b[i] = (a[y ? i - w : i] + a[i] + a[y < h - 1 ? i + w : i]) / 3;
  return { ...p, data: b };
}

/** Half the size, each pixel the mean of four. */
function half(p: BedPicture): BedPicture {
  const w = p.w >> 1, h = p.h >> 1, data = new Float32Array(w * h), s = p.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = 2 * y * p.w + 2 * x; data[y * w + x] = (s[i] + s[i + 1] + s[i + p.w] + s[i + p.w + 1]) / 4; }
  return { data, w, h, ppm: p.ppm / 2 };
}

/** How dark the mark is printed round its center, as a picture `ppm` pixels per mm would show it. */
interface Template { r: number; at: (x: number, y: number) => number; ring: (d: number) => number }

function template(m: MarkShape, ppm: number): Template {
  const segs: [number, number, number, number][] = [];
  let far = 0;
  for (const p of m.paths) {
    p.pts.forEach((q, i) => {
      far = Math.max(far, Math.hypot(q.x, q.y));
      const n = p.pts[i + 1] ?? (p.closed ? p.pts[0] : null);
      if (n) segs.push([q.x, q.y, n.x, n.y]);
    });
  }
  const blur = 1.2 / ppm, line = 0.15;
  const dark = (x: number, y: number) => {
    let near = Infinity, inside = false;
    for (const [ax, ay, bx, by] of segs) {
      const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
      const t = l > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
      near = Math.min(near, Math.hypot(x - ax - t * dx, y - ay - t * dy));
      if (m.filled && ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * dx) inside = !inside;
    }
    // filled (even-odd): a soft step at the edge; an outline: a soft line
    return m.filled ? Math.max(0, Math.min(1, 0.5 + (inside ? near : -near) / (2 * blur))) : Math.max(0, 1 - Math.max(0, near - line) / blur);
  };
  // the bare paper round it belongs to the mark: without it, crossings in a honeycomb bed and artwork look much the same
  const r = far * 1.6 + blur, step = Math.max(r / 60, 0.25 / ppm), n = 2 * Math.ceil(r / step) + 1, mid = (n - 1) / 2;
  const cells = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) cells[j * n + i] = dark((i - mid) * step, (j - mid) * step);
  const at = (x: number, y: number) => {
    const i = Math.round(x / step + mid), j = Math.round(y / step + mid);
    return i < 0 || j < 0 || i >= n || j >= n ? 0 : cells[j * n + i];
  };
  // the mark turned all the way round: its mean at each distance from the center
  const rings = Array.from({ length: Math.ceil(r / step) + 2 }, (_, k) => {
    let s = 0;
    for (let a = 0; a < 72; a++) s += at(k * step * Math.cos((a * Math.PI) / 36), k * step * Math.sin((a * Math.PI) / 36));
    return s / 72;
  });
  return { r, at, ring: (d) => rings[Math.min(rings.length - 1, Math.round(d / step))] };
}

/** The places a match compares, in pixels from the mark's center, with how dark each should be: mean 0, length 1. */
interface Probe { dx: Float32Array; dy: Float32Array; v: Float32Array }

function probe(t: Template, ppm: number, dark: (x: number, y: number) => number): Probe {
  const R = Math.ceil(t.r * ppm), dx: number[] = [], dy: number[] = [], v: number[] = [];
  for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) if (Math.hypot(x, y) <= t.r * ppm) { dx.push(x); dy.push(y); v.push(dark(x / ppm, y / ppm)); }
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const len = Math.hypot(...v.map((q) => q - mean)) || 1;
  return { dx: Float32Array.from(dx), dy: Float32Array.from(dy), v: Float32Array.from(v, (q) => (q - mean) / len) };
}
const turned = (t: Template, ppm: number, a: number): Probe => {
  const c = Math.cos(a), s = Math.sin(a);
  return probe(t, ppm, (x, y) => t.at(x * c + y * s, -x * s + y * c));
};

/** How well the picture matches there, −1 to 1 (1: exactly the mark, however strong its print is). `x`, `y`: pixel
 *  indexes, between pixels too. */
function match(p: BedPicture, q: Probe, x: number, y: number): number {
  const n = q.v.length, { w, h, data } = p;
  let s = 0, s2 = 0, sv = 0;
  const whole = Number.isInteger(x) && Number.isInteger(y);
  for (let i = 0; i < n; i++) {
    const px = x + q.dx[i], py = y + q.dy[i];
    if (px < 0 || py < 0 || px > w - 1 || py > h - 1) return -1;
    let g: number;
    if (whole) g = data[py * w + px];
    else {
      const x0 = Math.min(w - 2, px | 0), y0 = Math.min(h - 2, py | 0), fx = px - x0, fy = py - y0, k = y0 * w + x0;
      g = (data[k] * (1 - fx) + data[k + 1] * fx) * (1 - fy) + (data[k + w] * (1 - fx) + data[k + w + 1] * fx) * fy;
    }
    s += g; s2 += g * g; sv += g * q.v[i];
  }
  const vary = s2 - (s * s) / n;
  // flat paper: only noise there
  return vary < 2 * n ? 0 : -sv / Math.sqrt(vary);
}

interface Spot { x: number; y: number; score: number }

/** Climb to the best match near (x, y), down to a tenth of a pixel. */
function settle(p: BedPicture, q: Probe, x: number, y: number): Spot {
  let best = { x, y, score: match(p, q, x, y) };
  for (const step of [1, 0.5, 0.25, 0.1])
    for (let moved = true, n = 0; moved && n < 8; n++) {
      moved = false;
      const from = best;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const score = match(p, q, from.x + dx * step, from.y + dy * step);
        if (score > best.score) { best = { x: from.x + dx * step, y: from.y + dy * step, score }; moved = true; }
      }
    }
  return best;
}

/** A picture no finer than the search needs: a mark about 12 to 24 pixels across. */
function forSearch(p: BedPicture, r: number): BedPicture {
  let q = p;
  while (q.ppm * 2 * r > 28 && q.w > 60 && q.h > 60) q = half(q);
  return soft(q);
}

/** Everywhere that could be the mark at some turn: the best places first. */
function places(p: BedPicture, t: Template, most: number): Spot[] {
  const q = probe(t, p.ppm, (x, y) => t.ring(Math.hypot(x, y)));
  // every other place, of a picture that's soft enough for that; then the ones that peak
  const W = Math.ceil(p.w / 2), H = Math.ceil(p.h / 2), s = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) s[y * W + x] = match(p, q, 2 * x, 2 * y);
  const out: Spot[] = [];
  for (let y = 1; y < H - 1; y++)
    for (let x = 1; x < W - 1; x++) {
      const v = s[y * W + x];
      if (v < 0.25) continue;
      let peak = true;
      for (let j = -1; j <= 1 && peak; j++) for (let i = -1; i <= 1; i++) if ((i || j) && s[(y + j) * W + x + i] > v) { peak = false; break; }
      if (peak) out.push({ x: 2 * x, y: 2 * y, score: v });
    }
  return out.sort((a, b) => b.score - a.score).slice(0, most);
}

const bed = (p: BedPicture, s: { x: number; y: number }): Pt => ({ x: (s.x + 0.5) / p.ppm, y: (s.y + 0.5) / p.ppm });

/** Both marks in the photo: where they are on the bed, or why not. `d1`, `d2`: where they are in the design. A print turned
 *  more than a quarter turn from the design isn't looked for: two marks that look the same can't tell which way round. */
export function findMarks(photo: BedPicture, a: MarkShape, b: MarkShape, d1: Pt, d2: Pt): { m1: Pt; m2: Pt } | { error: "none" | "several" } {
  const apart = Math.hypot(d2.x - d1.x, d2.y - d1.y), way = Math.atan2(d2.y - d1.y, d2.x - d1.x);
  if (apart < 1) return { error: "none" };
  const pic = forSearch(photo, Math.max(template(a, photo.ppm).r, template(b, photo.ppm).r));
  const ta = template(a, pic.ppm), tb = template(b, pic.ppm), same = JSON.stringify(a) === JSON.stringify(b);
  const as = places(pic, ta, 1500), bs = same ? as : places(pic, tb, 1500);
  // a printer's stretch, the camera's own error, and the two pixels the search steps by
  const slack = Math.max(2, apart * 0.02) + 2 / pic.ppm;
  // the marks turned with the print, in steps of 3°
  const probes = new Map<string, Probe>();
  const probeAt = (t: Template, k: string, turn: number) => {
    const n = Math.round(turn / (Math.PI / 60)), key = k + n;
    let q = probes.get(key);
    if (!q) probes.set(key, (q = turned(t, pic.ppm, (n * Math.PI) / 60)));
    return q;
  };
  const near = (q: Probe, s: Spot) => {
    let top = -1;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) top = Math.max(top, match(pic, q, s.x + i, s.y + j));
    return top;
  };
  const pairs: { p: Spot; q: Spot; turn: number; score: number }[] = [];
  for (const p of as)
    for (const q of bs) {
      if (p === q || Math.abs(Math.hypot(q.x - p.x, q.y - p.y) / pic.ppm - apart) > slack) continue;
      let turn = Math.atan2(q.y - p.y, q.x - p.x) - way;
      turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      if (Math.abs(turn) > Math.PI / 2 + 0.01) continue;
      const s1 = near(probeAt(ta, "a", turn), p);
      if (s1 < 0.35) continue;
      const s2 = near(probeAt(same ? ta : tb, same ? "a" : "b", turn), q);
      if (s2 >= 0.35) pairs.push({ p, q, turn, score: Math.min(s1, s2) });
    }
  pairs.sort((x, y) => y.score - x.score);
  // the best few, exactly, in the photo as it is
  const fine = pic.ppm < photo.ppm ? soft(photo) : pic, k = fine.ppm / pic.ppm;
  const fa = template(a, fine.ppm), fb = template(b, fine.ppm);
  const up = (s: Spot) => ({ x: (s.x + 0.5) * k - 0.5, y: (s.y + 0.5) * k - 0.5 });
  const found: { m1: Pt; m2: Pt; score: number }[] = [];
  const done: { p: Spot; q: Spot }[] = [];
  for (const c of pairs) {
    if (done.length >= 24) break;
    // the same two spots again, a pixel off
    if (done.some((o) => Math.hypot(o.p.x - c.p.x, o.p.y - c.p.y) < 4 && Math.hypot(o.q.x - c.q.x, o.q.y - c.q.y) < 4)) continue;
    done.push(c);
    let { x: x1, y: y1 } = up(c.p), { x: x2, y: y2 } = up(c.q), s1 = 0, s2 = 0;
    for (let pass = 0; pass < 2; pass++) {
      const turn = Math.atan2(y2 - y1, x2 - x1) - way;
      const u = settle(fine, turned(fa, fine.ppm, turn), x1, y1), v = settle(fine, turned(fb, fine.ppm, turn), x2, y2);
      ({ x: x1, y: y1, score: s1 } = u);
      ({ x: x2, y: y2, score: s2 } = v);
    }
    const m1 = bed(fine, { x: x1, y: y1 }), m2 = bed(fine, { x: x2, y: y2 });
    if (Math.abs(Math.hypot(m2.x - m1.x, m2.y - m1.y) - apart) <= Math.max(2, apart * 0.02)) found.push({ m1, m2, score: Math.min(s1, s2) });
  }
  found.sort((x, y) => y.score - x.score);
  const best = found[0];
  if (!best || best.score < SURE) return { error: "none" };
  const far = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y) > 1;
  const other = found.find((f) => far(f.m1, best.m1) || far(f.m2, best.m2));
  if (other && other.score > best.score - CLEAR_BY) return { error: "several" };
  return { m1: best.m1, m2: best.m2 };
}

/** The mark the user clicked on: its exact center, or null when nothing like it is there. */
export function findMarkNear(photo: BedPicture, m: MarkShape, at: Pt): Pt | null {
  const t0 = template(m, photo.ppm), reach = Math.max(4, t0.r);
  // only the picture round the click
  const x0 = Math.max(0, Math.floor((at.x - reach - t0.r - 1) * photo.ppm)), y0 = Math.max(0, Math.floor((at.y - reach - t0.r - 1) * photo.ppm));
  const x1 = Math.min(photo.w, Math.ceil((at.x + reach + t0.r + 1) * photo.ppm)), y1 = Math.min(photo.h, Math.ceil((at.y + reach + t0.r + 1) * photo.ppm));
  if (x1 - x0 < 8 || y1 - y0 < 8) return null;
  const cut = new Float32Array((x1 - x0) * (y1 - y0));
  for (let y = y0; y < y1; y++) cut.set(photo.data.subarray(y * photo.w + x0, y * photo.w + x1), (y - y0) * (x1 - x0));
  const part = { data: cut, w: x1 - x0, h: y1 - y0, ppm: photo.ppm }, pic = forSearch(part, t0.r), t = template(m, pic.ppm);
  const cx = at.x * pic.ppm - (x0 * pic.ppm) / photo.ppm - 0.5, cy = at.y * pic.ppm - (y0 * pic.ppm) / photo.ppm - 0.5, R = reach * pic.ppm;
  let best = { x: 0, y: 0, score: -1, turn: 0 };
  for (let k = 0; k < 60; k++) {
    const turn = (k * Math.PI) / 30, q = turned(t, pic.ppm, turn);
    for (let y = Math.max(0, Math.ceil(cy - R)); y <= Math.min(pic.h - 1, cy + R); y++)
      for (let x = Math.max(0, Math.ceil(cx - R)); x <= Math.min(pic.w - 1, cx + R); x++) {
        const score = match(pic, q, x, y);
        if (score > best.score) best = { x, y, score, turn };
      }
  }
  if (best.score < 0.35) return null;
  const fine = soft(part), k = fine.ppm / pic.ppm;
  const s = settle(fine, turned(template(m, fine.ppm), fine.ppm, best.turn), (best.x + 0.5) * k - 0.5, (best.y + 0.5) * k - 0.5);
  if (s.score < SURE_AT_CLICK) return null;
  return { x: (s.x + x0 + 0.5) / fine.ppm, y: (s.y + y0 + 0.5) / fine.ppm };
}
