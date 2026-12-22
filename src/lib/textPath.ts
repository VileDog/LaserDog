// Text on a path: place glyphs one by one along a guide curve.
//
// Each glyph comes in its own frame: pen at (0, 0), baseline along y = 0,
// y growing downward (design space), so the letter sits at y < 0. A glyph is
// placed rigidly: its advance-center goes on the guide and it is turned to the
// guide's direction there. "Above" the guide is the left-hand side when you
// walk along it — for a clockwise circle (as drawn on screen) that's outside.
// Pure functions only, so they can be tested in node.
import type { Path, Pt, VectorItem } from "./types";
import { mapNode } from "./bezier";

export interface OnPath {
  /** the guide curve, design mm (kept with the text so it can be re-laid) */
  guide: Path;
  /** mm to slide the text's center along the guide from its anchor */
  offset: number;
  /** extra mm between letters */
  spacing: number;
  /** mm between the guide and the baseline (positive = away from the letters' feet) */
  lift: number;
  /** run the other way along the guide: on a circle, text on the inside at the bottom */
  flip: boolean;
  /** the shape the guide came from, hidden here (src/lib/pathText.ts) */
  shape?: VectorItem;
  /** the shape is in the design just now, as the object with this id, to be edited */
  shown?: string;
}

export interface Glyph {
  paths: Path[];
  advance: number;
}

export interface Sampler {
  length: number;
  closed: boolean;
  /** the guide's own points with their distance along it */
  verts: { s: number; p: Pt }[];
  /** point and direction (radians) at distance s along the guide */
  at(s: number): { p: Pt; angle: number };
}

export function sampler(guide: Path, reverse = false): Sampler {
  let pts = guide.pts.slice();
  if (guide.closed && pts.length > 1) {
    const a = pts[0], z = pts[pts.length - 1];
    if (Math.hypot(a.x - z.x, a.y - z.y) > 1e-9) pts.push(a);
  }
  if (reverse) pts = pts.reverse();
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const length = cum[cum.length - 1] ?? 0;
  const closed = guide.closed;
  return {
    length,
    closed,
    verts: pts.map((p, i) => ({ s: cum[i], p })),
    at(s: number) {
      if (pts.length < 2 || length <= 0) return { p: pts[0] ?? { x: 0, y: 0 }, angle: 0 };
      if (closed) s = ((s % length) + length) % length;
      // off the ends of an open guide: carry on in a straight line
      const clampLo = s < 0, clampHi = s > length;
      const ss = Math.min(Math.max(s, 0), length);
      let lo = 0, hi = cum.length - 1;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (cum[m] <= ss) lo = m;
        else hi = m;
      }
      // skip zero-length pieces
      while (lo > 0 && cum[lo + 1] - cum[lo] < 1e-12) lo--;
      const a = pts[lo], b = pts[lo + 1];
      const seg = cum[lo + 1] - cum[lo] || 1;
      const t = (ss - cum[lo]) / seg;
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      let p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      if (clampLo) p = { x: p.x + Math.cos(angle) * s, y: p.y + Math.sin(angle) * s };
      if (clampHi) p = { x: p.x + Math.cos(angle) * (s - length), y: p.y + Math.sin(angle) * (s - length) };
      return { p, angle };
    },
  };
}

/** Where the text is centered before `offset`: the top of a closed guide (bottom when flipped), the middle of an open one. */
export function anchorS(sm: Sampler, flip: boolean): number {
  if (!sm.closed) return sm.length / 2;
  // the guide's highest point (lowest when flipped); ties → the middle of the flat run
  let bestY = flip ? -Infinity : Infinity;
  for (const v of sm.verts) bestY = flip ? Math.max(bestY, v.p.y) : Math.min(bestY, v.p.y);
  const tops = sm.verts.filter((v) => Math.abs(v.p.y - bestY) < 1e-6 && v.s < sm.length - 1e-9);
  if (!tops.length) return 0;
  // a flat top that runs through the guide's start: count the far end as negative
  let ss = tops.map((v) => v.s);
  if (ss[0] < 1e-9 && ss.some((x) => x > sm.length / 2)) ss = ss.map((x) => (x > sm.length / 2 ? x - sm.length : x)).sort((a, b) => a - b);
  const mid = (ss[0] + ss[ss.length - 1]) / 2;
  return mid < 0 ? mid + sm.length : mid;
}

export function layoutOnPath(glyphs: Glyph[], o: OnPath): Path[] {
  const sm = sampler(o.guide, o.flip);
  if (sm.length <= 0 || !glyphs.length) return [];
  const total = glyphs.reduce((t, g) => t + g.advance, 0) + o.spacing * Math.max(0, glyphs.length - 1);
  let s = anchorS(sm, o.flip) + o.offset - total / 2;
  const out: Path[] = [];
  for (const g of glyphs) {
    const mid = s + g.advance / 2;
    const { p, angle } = sm.at(mid);
    const c = Math.cos(angle), sn = Math.sin(angle);
    // local (u along, v down) → world; the baseline sits `lift` above the guide
    const place = (q: Pt): Pt => {
      const u = q.x - g.advance / 2, v = q.y - o.lift;
      return { x: p.x + u * c - v * sn, y: p.y + u * sn + v * c };
    };
    for (const path of g.paths) out.push({ closed: path.closed, pts: path.pts.map(place), ...(path.nodes ? { nodes: path.nodes.map((n) => mapNode(n, place)) } : {}) });
    s += g.advance + o.spacing;
  }
  return out;
}

export interface AlongPath {
  /** copies to place */
  count: number;
  /** turn each copy to follow the path (0° = the original's orientation along +x) */
  rotate: boolean;
  /** mm to slide the first copy along the path */
  offset: number;
}

/**
 * Where copies go along a guide: evenly spaced, the ends included on an open
 * path, all the way round (no doubled seam) on a closed one.
 */
export function alongPathPlacements(guide: Path, o: AlongPath): { x: number; y: number; deg: number }[] {
  const sm = sampler(guide);
  const n = Math.max(1, Math.round(o.count));
  if (sm.length <= 0) return [];
  const step = sm.closed ? sm.length / n : n > 1 ? sm.length / (n - 1) : 0;
  const out: { x: number; y: number; deg: number }[] = [];
  for (let i = 0; i < n; i++) {
    const s = o.offset + (n === 1 && !sm.closed ? sm.length / 2 : i * step);
    const { p, angle } = sm.at(s);
    out.push({ x: p.x, y: p.y, deg: o.rotate ? (angle * 180) / Math.PI : 0 });
  }
  return out;
}

export interface TextLayout {
  align: "left" | "center" | "right";
  /** line pitch as a multiple of the font size */
  lineSpacing: number;
  /** extra space after each character, in the same units as `measure` */
  letterSpacing: number;
}

/**
 * Where each character of a block of text goes. `measure(s)` is the width of
 * a string as typeset (kerning included); positions come from measuring each
 * line's prefixes, so kerning survives while letter spacing is added.
 * Returns per-line character positions and the block width.
 */
export function layoutText(text: string, measure: (s: string) => number, size: number, o: TextLayout) {
  const lines = text.split("\n");
  const placed = lines.map((line) => {
    const chars = Array.from(line);
    let prefix = "";
    const xs = chars.map((ch, i) => {
      const x = measure(prefix) + i * o.letterSpacing;
      prefix += ch;
      return x;
    });
    const width = chars.length ? measure(line) + (chars.length - 1) * o.letterSpacing : 0;
    return { chars, xs, width };
  });
  const block = Math.max(0, ...placed.map((l) => l.width));
  return {
    width: block,
    lines: placed.map((l, i) => {
      const shift = o.align === "center" ? (block - l.width) / 2 : o.align === "right" ? block - l.width : 0;
      return { chars: l.chars, xs: l.xs.map((x) => x + shift), y: i * size * o.lineSpacing, width: l.width };
    }),
  };
}
