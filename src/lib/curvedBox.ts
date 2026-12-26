import { t as translate } from "./i18n";
import { fingerCount, type BoxResult, type Panel } from "./boxMaker";
import type { Path, Pt } from "./types";

export interface CurvedBoxParams {
  width: number; depth: number; height: number; inside: boolean;
  thickness: number; finger: number; kerf: number; spacing: number;
  radius: number; bends: 1 | 2 | 4; kerfPitch: number; verticalKerfSpacing: number; cutRows: number;
  cutType: CutType; cutWidth: number; closedTop: boolean;
}
export type CutType = "line" | "rectangle" | "wave";
export const DEFAULT_CURVED: CurvedBoxParams = {
  width: 120, depth: 80, height: 60, inside: false, thickness: 3,
  finger: 10, kerf: 0.15, spacing: 6, radius: 18, bends: 4, kerfPitch: 2, verticalKerfSpacing: 5, cutRows: 4, cutType: "line", cutWidth: 1, closedTop: false,
};

type Section = { kind: "line"; len: number; x: number; y: number; dx: number; dy: number; nx: number; ny: number } |
  { kind: "arc"; len: number; cx: number; cy: number; r: number; a0: number; a1: number };

function sections(w: number, d: number, rs: number[]): Section[] {
  const [tl, tr, br, bl] = rs;
  const line = (x: number, y: number, dx: number, dy: number, len: number): Section => ({ kind: "line", x, y, dx, dy, len, nx: dy, ny: -dx });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): Section => ({ kind: "arc", cx, cy, r, a0, a1, len: r * (a1 - a0) });
  return [
    line(tl, 0, 1, 0, w - tl - tr), arc(w - tr, tr, tr, -Math.PI / 2, 0),
    line(w, tr, 0, 1, d - tr - br), arc(w - br, d - br, br, 0, Math.PI / 2),
    line(w - br, d, -1, 0, w - br - bl), arc(bl, d - bl, bl, Math.PI / 2, Math.PI),
    line(0, d - bl, 0, -1, d - bl - tl), arc(tl, tl, tl, Math.PI, Math.PI * 1.5),
  ];
}

function at(s: Section, u: number): Pt {
  if (s.kind === "line") return { x: s.x + s.dx * u, y: s.y + s.dy * u };
  const a = s.a0 + (s.a1 - s.a0) * u / s.len;
  return { x: s.cx + s.r * Math.cos(a), y: s.cy + s.r * Math.sin(a) };
}

function edgeFingerCount(len: number, finger: number, thickness: number) {
  const n = Math.max(3, Math.round(len / Math.max(finger, thickness * 1.5)));
  return n % 2 ? n : n + 1;
}

export function curvedCenterline(p: CurvedBoxParams): Pt[] {
  const t = Math.max(0.1, p.thickness), w = p.inside ? p.width + 2 * t : p.width, d = p.inside ? p.depth + 2 * t : p.depth;
  const maxRadius = Math.max(t, Math.min(w, d) / 2 - t), radius = Math.min(Math.max(2 * t, p.radius), maxRadius);
  const large = p.bends === 4 ? [0, 1, 2, 3] : p.bends === 2 ? [0, 2] : [1];
  const rs = [0, 1, 2, 3].map((i) => large.includes(i) ? radius : Math.min(3 * t, maxRadius));
  const pts: Pt[] = [];
  for (const section of sections(w, d, rs)) {
    const n = Math.max(1, Math.ceil(section.len / 2));
    for (let i = 0; i < n; i++) pts.push(at(section, section.len * i / n));
  }
  return pts;
}

function footprint(parts: Section[], p: CurvedBoxParams, t: number): { pts: Pt[]; perimeter: number; intervals: { x0: number; x1: number; baseTab: boolean }[]; arcRanges: { x0: number; x1: number }[] } {
  const pts: Pt[] = [];
  const intervals: { x0: number; x1: number; baseTab: boolean }[] = [];
  const arcRanges: { x0: number; x1: number }[] = [];
  const push = (q: Pt) => { const last = pts.at(-1); if (!last || Math.hypot(last.x - q.x, last.y - q.y) > 1e-8) pts.push(q); };
  let x = 0;
  for (const section of parts) {
    if (section.kind === "line") {
      const n = edgeFingerCount(section.len, p.finger, t);
      for (let k = 0; k < n; k++) {
        const u0 = section.len * k / n, u1 = section.len * (k + 1) / n;
        const baseTab = k % 2 === 1;
        const off = baseTab ? t : 0;
        const p0 = at(section, u0), p1 = at(section, u1);
        push({ x: p0.x + section.nx * off, y: p0.y + section.ny * off });
        push({ x: p1.x + section.nx * off, y: p1.y + section.ny * off });
        if (k + 1 < n) push({ x: p1.x, y: p1.y });
        intervals.push({ x0: x + u0, x1: x + u1, baseTab });
      }
    } else {
      const x0 = x, steps = Math.max(8, Math.ceil(section.len / 1.5));
      for (let k = 0; k <= steps; k++) push(at(section, section.len * k / steps));
      arcRanges.push({ x0, x1: x0 + section.len });
    }
    x += section.len;
  }
  if (pts.length > 1 && Math.hypot(pts[0].x - pts.at(-1)!.x, pts[0].y - pts.at(-1)!.y) < 1e-8) pts.pop();
  return { pts, perimeter: x, intervals, arcRanges };
}

function wallOutline(perimeter: number, height: number, t: number, intervals: { x0: number; x1: number; baseTab: boolean }[], closedTop: boolean): Pt[] {
  const yTop = t, yBottom = t + height;
  const points: Pt[] = [{ x: 0, y: yTop }];
  for (const [n, i] of intervals.entries()) {
    const topTab = closedTop && !i.baseTab && n > 0 && n < intervals.length - 1;
    points.push({ x: i.x0, y: topTab ? 0 : yTop }, { x: i.x1, y: topTab ? 0 : yTop });
  }
  points.push({ x: perimeter, y: yTop }, { x: perimeter, y: yBottom });
  for (const [n, i] of [...intervals].reverse().entries()) {
    const bottomTab = !i.baseTab && n > 0 && n < intervals.length - 1;
    points.push({ x: i.x1, y: bottomTab ? yBottom + t : yBottom }, { x: i.x0, y: bottomTab ? yBottom + t : yBottom });
  }
  points.push({ x: 0, y: yBottom });
  return points;
}

function rotateRanges(ranges: { x0: number; x1: number; baseTab?: boolean }[], offset: number, perimeter: number) {
  const out: { x0: number; x1: number; baseTab?: boolean }[] = [];
  for (const range of ranges) {
    let a = (range.x0 - offset + perimeter) % perimeter;
    let b = (range.x1 - offset + perimeter) % perimeter;
    if (b <= a + 1e-8) b += perimeter;
    if (b <= perimeter) out.push({ x0: a, x1: b, baseTab: range.baseTab });
    else {
      out.push({ x0: a, x1: perimeter, baseTab: range.baseTab });
      out.push({ x0: 0, x1: b - perimeter, baseTab: range.baseTab });
    }
  }
  return out.sort((a, b) => a.x0 - b.x0);
}

function reliefCut(x: number, y0: number, y1: number, type: CutType, width: number, mirror = false, waveStart = y0, waveEnd = y1): Pt[] {
  const len = y1 - y0;
  if (type === "line") return [{ x, y: y0 }, { x, y: y1 }];
  if (type === "rectangle") {
    const half = Math.max(0.05, width / 2);
    return [{ x: x - half, y: y0 }, { x: x + half, y: y0 }, { x: x + half, y: y1 }, { x: x - half, y: y1 }];
  }
  const span = Math.max(waveEnd - waveStart, 1e-6);
  // Keep the original phase for partial arcs. Centre their visible extent
  // just like a full arc so mirrored columns land halfway between neighbours.
  const points = Array.from({ length: 13 }, (_, i) => {
    const y = y0 + len * i / 12;
    const dx = width * 0.55 * Math.sin(Math.PI * (y - waveStart) / span);
    return { x: dx, y };
  });
  const offsets = points.map((point) => point.x);
  const middle = (Math.min(...offsets) + Math.max(...offsets)) / 2;
  return points.map((point) => ({
    x: x + (mirror ? -1 : 1) * (point.x - middle),
    y: point.y,
  }));
}

export function makeCurvedBox(p: CurvedBoxParams): BoxResult {
  const t = Math.max(0.1, p.thickness);
  const w = p.inside ? p.width + 2 * t : p.width;
  const d = p.inside ? p.depth + 2 * t : p.depth;
  const h = p.inside ? p.height + t + (p.closedTop ? t : 0) : p.height;
  const warnings: string[] = [];
  const maxRadius = Math.max(t, Math.min(w, d) / 2 - t);
  const radius = Math.min(Math.max(2 * t, p.radius), maxRadius);
  if (radius !== p.radius) warnings.push(translate("The bend radius was adjusted to fit the box and material."));
  if (radius < 3 * t) warnings.push(translate("A tight bend can break the material. Test the kerf pattern on scrap first."));
  if (h <= 2 * t + 2) warnings.push(translate("The wall is too short to leave strong bridges at the kerf cuts."));
  const large = p.bends === 4 ? [0, 1, 2, 3] : p.bends === 2 ? [0, 2] : [1];
  const smallRadius = Math.min(3 * t, maxRadius);
  const radii = [0, 1, 2, 3].map((i) => large.includes(i) ? radius : smallRadius);
  const parts = sections(w, d, radii);
  const base = footprint(parts, p, t);
  // Put the wall seam in the middle of the first straight face, away from a
  // corner and away from the beginning of a bend.
  const seam = parts[0].len / 2;
  const wallIntervals = rotateRanges(base.intervals, seam, base.perimeter) as { x0: number; x1: number; baseTab: boolean }[];
  const wallArcs = rotateRanges(base.arcRanges, seam, base.perimeter);
  const kerfs: Path[] = [];
  const pitch = Math.max(p.kerfPitch, p.kerf * 2, 0.6);
  const wallH = h + 2 * t;
  // Alternate top-entry and bottom-entry cuts in user-controlled rows. Adjacent
  // columns are phase-shifted, so no continuous horizontal rail is left across
  // the bend pattern.
  for (const arc of wallArcs) {
    const count = Math.floor((arc.x1 - arc.x0) / pitch);
    for (let j = 0; j < count; j++) {
      const x = arc.x0 + pitch * (j + 0.5);
      const rows = Math.max(1, Math.min(20, Math.round(p.cutRows)));
      // Include the finger-joint extension at the lower edge. With an open
      // lid there is no upper extension, while a closed lid has teeth on both
      // edges of the wall.
      const edgeTop = p.closedTop ? 0 : t;
      const edgeBottom = wallH;
      const usable = edgeBottom - edgeTop;
      const gap = Math.max(0.1, p.verticalKerfSpacing);
      const cutLength = Math.max(0.1, (usable - gap * Math.max(rows - 1, 0)) / rows);
      const pitchY = cutLength + gap;
      // Even columns contain exactly N full cuts. Odd columns are shifted by
      // half a cut minus half the vertical gap. The first and last cuts are
      // clipped at the wall edges, producing the staggered pattern while
      // preserving the requested gap at every internal transition.
      const phase = j % 2 === 0 ? 0 : -((cutLength * 0.5) + (gap * 0.5));
      const width = Math.min(p.kerfPitch * 0.7, cutLength * 0.2);
      const rowCount = j % 2 === 0 ? rows : rows + 1;
      for (let row = 0; row < rowCount; row++) {
        const y0 = edgeTop + row * pitchY + phase;
        const y1 = Math.min(edgeBottom, y0 + cutLength);
        const clippedStart = Math.max(edgeTop, y0);
        if (y1 - clippedStart > 0.5) {
          kerfs.push({
            closed: p.cutType === "rectangle",
            pts: reliefCut(x, clippedStart, y1, p.cutType, p.cutType === "rectangle" ? p.cutWidth : width, j % 2 === 1, y0, y0 + cutLength),
          });
        }
      }
    }
  }
  const panels: Panel[] = [
    { name: translate("Bottom||box panel"), w, h: d, paths: [{ closed: true, pts: base.pts }] },
    { name: translate("Curved wrap wall"), w: base.perimeter, h: wallH,
      paths: [{ closed: true, pts: wallOutline(base.perimeter, h, t, wallIntervals, p.closedTop) }, ...kerfs] },
  ];
  if (p.closedTop) panels.push({ name: translate("Lid||box panel"), w, h: d, paths: [{ closed: true, pts: base.pts }] });
  return { panels, outer: { w, d, h }, warnings, cols: [], rows: [], xs: [], ys: [] };
}
