// Finger-jointed box generator with optional tab-and-slot dividers.
//
// Each panel is a rectangle whose edges are one of:
//   F  fingers that start and end with a tab (the panel owns the corners)
//   f  the complement: starts and ends with a gap
//   E  flat (e.g. the top edge of an open box)
// Mating edges are always F against f with the same (odd) finger count, so
// every tab meets a gap. At each 3-way corner exactly one panel (the bottom
// or lid) owns the t×t×t corner cube.
import { t as tr } from "./i18n";
import type { Path, Pt } from "./types";

export interface BoxParams {
  /** box size along X, Y (depth) and Z (height), mm */
  width: number;
  depth: number;
  height: number;
  /** true: sizes are inside dimensions; false: outside */
  inside: boolean;
  /** material thickness, mm */
  thickness: number;
  /** target finger width, mm (actual width is adjusted so each edge fits an odd count) */
  finger: number;
  /** laser kerf, mm (applied later as an outline offset of kerf/2) */
  kerf: number;
  closedTop: boolean;
  /** sliding lid in grooves cut into the side walls (overrides closedTop) */
  slidingLid?: boolean;
  /** dividers running front→back (parallel to the sides), splitting the width */
  dividersX: number;
  /** dividers running left→right (parallel to the front), splitting the depth */
  dividersY: number;
  /** inside width of each column, left→right (dividersX + 1 entries); null = auto */
  colWidths?: (number | null)[];
  /** inside depth of each row, front→back (dividersY + 1 entries); null = auto */
  rowDepths?: (number | null)[];
  /** gap between laid-out panels, mm */
  spacing: number;
  /** explicit odd finger counts; undefined = auto from `finger` width */
  fingerCountW?: number;
  fingerCountD?: number;
  fingerCountH?: number;
  /** central hole diameter in the lid, mm (0 = none) */
  lidHole: number;
}

export const DEFAULT_BOX: BoxParams = {
  width: 120, depth: 80, height: 60, inside: false, thickness: 3, finger: 10, kerf: 0.15, closedTop: false, dividersX: 0, dividersY: 0, spacing: 6, lidHole: 0,
};

export type EdgeType = "F" | "f" | "E";

export interface Panel {
  name: string;
  w: number;
  h: number;
  /** outline first, then slot holes; local coords, origin top-left, y down */
  paths: Path[];
}

/** The nearest odd finger count >= 3 (even counts are rounded up). */
export const oddFingerCount = (wanted: number): number => {
  const n = Math.max(3, Math.round(wanted));
  return n % 2 === 0 ? n + 1 : n;
};

/** Odd finger count for an edge of length L: auto from `finger`, or an explicit count. */
export function fingerCount(L: number, finger: number, t: number, wanted?: number | null): number {
  if (wanted != null && isFinite(wanted)) return oddFingerCount(wanted);
  let n = Math.max(3, Math.round(L / Math.max(finger, t * 1.5)));
  if (n % 2 === 0) n += n * finger < L ? 1 : -1;
  return Math.max(3, n);
}

/** A closed circular path (a hole) centered at cx, cy. */
export const circlePath = (cx: number, cy: number, r: number, segments = 48): Path => ({
  closed: true,
  pts: Array.from({ length: segments }, (_, i) => {
    const a = (i / segments) * 2 * Math.PI;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  }),
});

export interface EdgeCounts {
  /** finger count on edges parallel to the panel width (or along the hex side) */
  w?: number | null;
  /** finger count on edges parallel to the panel height */
  h?: number | null;
}

/**
 * Outline of a w×h panel walked clockwise (screen coords). `edges` are
 * [top, right, bottom, left]; `t` is the joint depth.
 */
export function fingerPanel(w: number, h: number, edges: [EdgeType, EdgeType, EdgeType, EdgeType], t: number, finger: number, counts?: EdgeCounts): Pt[] {
  const corners = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  const dirs = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }];
  const normals = [{ x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }, { x: 1, y: 0 }]; // inward
  const lens = [w, h, w, h];
  const offsets = edges.map((e, i) => {
    if (e === "E") return [0];
    const n = fingerCount(lens[i], finger, t, i % 2 === 0 ? counts?.w : counts?.h);
    return Array.from({ length: n }, (_, k) => ((k % 2 === 0) === (e === "F") ? 0 : t));
  });
  const pts: Pt[] = [];
  const push = (p: Pt) => {
    const l = pts[pts.length - 1];
    if (!l || Math.hypot(l.x - p.x, l.y - p.y) > 1e-9) pts.push(p);
  };
  for (let e = 0; e < 4; e++) {
    const A = corners[e], d = dirs[e], nv = normals[e], L = lens[e];
    const o = offsets[e];
    const prevOff = offsets[(e + 3) % 4];
    const nextOff = offsets[(e + 1) % 4];
    const startS = prevOff[prevOff.length - 1];
    const endS = L - nextOff[0];
    const n = o.length;
    const at = (s: number, off: number): Pt => ({ x: A.x + d.x * s + nv.x * off, y: A.y + d.y * s + nv.y * off });
    for (let k = 0; k < n; k++) {
      const s0 = k === 0 ? startS : (L * k) / n;
      const s1 = k === n - 1 ? endS : (L * (k + 1)) / n;
      push(at(s0, o[k]));
      push(at(s1, o[k]));
    }
  }
  // drop a duplicated closing point
  if (pts.length > 1 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-9) pts.pop();
  return pts;
}

/** Finger offsets for an edge: 0 = tab (outer line), t = recessed. */
function fingerOffsets(type: EdgeType, L: number, t: number, finger: number, wanted?: number | null): number[] {
  if (type === "E") return [0];
  const n = fingerCount(L, finger, t, wanted);
  return Array.from({ length: n }, (_, k) => ((k % 2 === 0) === (type === "F") ? 0 : t));
}

/** Append one fingered edge (same rules as fingerPanel) to `pts`. */
function runEdge(pts: Pt[], A: Pt, d: Pt, nv: Pt, L: number, o: number[], startS: number, endS: number) {
  const at = (s: number, off: number): Pt => ({ x: A.x + d.x * s + nv.x * off, y: A.y + d.y * s + nv.y * off });
  const n = o.length;
  for (let k = 0; k < n; k++) {
    const s0 = k === 0 ? startS : (L * k) / n;
    const s1 = k === n - 1 ? endS : (L * (k + 1)) / n;
    for (const p of [at(s0, o[k]), at(s1, o[k])]) {
      const l = pts[pts.length - 1];
      if (!l || Math.hypot(l.x - p.x, l.y - p.y) > 1e-9) pts.push(p);
    }
  }
}

/**
 * Side wall for a sliding lid, front edge at x = 0. The groove (height
 * `slotH`, `rail` below the top) runs in from the front edge and stops 2t
 * short of the back so the rail above it stays attached. Fingers on the front
 * edge only cover the lower `hf` (the height of the shortened front wall).
 */
function slidingSideWall(D: number, H: number, hf: number, rail: number, slotH: number, t: number, finger: number, counts?: EdgeCounts): Pt[] {
  const back = fingerOffsets("f", H, t, finger, counts?.h);
  const bottom = fingerOffsets("f", D, t, finger, counts?.w);
  const front = fingerOffsets("f", hf, t, finger, counts?.h);
  const pts: Pt[] = [{ x: 0, y: 0 }, { x: D - back[0], y: 0 }];
  runEdge(pts, { x: D, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, H, back, 0, H - bottom[0]);
  runEdge(pts, { x: D, y: H }, { x: -1, y: 0 }, { x: 0, y: -1 }, D, bottom, back[back.length - 1], D - front[0]);
  runEdge(pts, { x: 0, y: H }, { x: 0, y: -1 }, { x: 1, y: 0 }, hf, front, bottom[bottom.length - 1], hf);
  // groove: along its floor to the stop, up, and back out to the front edge
  const yb = H - hf;
  pts.push({ x: D - 2 * t, y: yb }, { x: D - 2 * t, y: rail }, { x: 0, y: rail });
  return pts;
}

/** Sliding lid with a thumb notch on the front edge. */
function slidingLid(w: number, l: number): Pt[] {
  const r = Math.min(10, w / 6, l / 4);
  const cx = w / 2;
  const pts: Pt[] = [{ x: 0, y: 0 }];
  const steps = 24;
  for (let i = 0; i <= steps; i++) {
    const a = Math.PI - (i / steps) * Math.PI; // left → right, dipping into the lid
    pts.push({ x: cx + r * Math.cos(a), y: r * Math.sin(a) });
  }
  pts.push({ x: w, y: 0 }, { x: w, y: l }, { x: 0, y: l });
  return pts;
}

const rect = (x: number, y: number, w: number, h: number): Path => ({
  closed: true,
  pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
});

/**
 * Divider body `len` × `h` (inside the walls), with:
 *  - tabs sticking out by t at `tabs` (centers along the length) on the bottom
 *    edge, and on the top edge too when `topTabs` (closed lid)
 *  - one tab at each end into the walls, centered vertically
 *  - half-height crossing notches at `notches`, cut from the top or bottom
 */
function dividerPanel(len: number, h: number, t: number, tabs: number[], tabW: number, endTabH: number, topTabs: boolean, notches: number[], notchFromTop: boolean): Pt[] {
  const pts: Pt[] = [];
  const half = h / 2;
  type Feat = { at: number; kind: "tab" | "notch" };
  const topF: Feat[] = [...(topTabs ? tabs.map((at) => ({ at, kind: "tab" as const })) : []), ...(notchFromTop ? notches.map((at) => ({ at, kind: "notch" as const })) : [])].sort((a, b) => a.at - b.at);
  const botF: Feat[] = [...tabs.map((at) => ({ at, kind: "tab" as const })), ...(!notchFromTop ? notches.map((at) => ({ at, kind: "notch" as const })) : [])].sort((a, b) => b.at - a.at);
  // top edge, left → right
  pts.push({ x: 0, y: 0 });
  for (const f of topF) {
    const w = f.kind === "tab" ? tabW : t;
    const y = f.kind === "tab" ? -t : half;
    pts.push({ x: f.at - w / 2, y: 0 }, { x: f.at - w / 2, y }, { x: f.at + w / 2, y }, { x: f.at + w / 2, y: 0 });
  }
  pts.push({ x: len, y: 0 });
  // right end tab
  const yc = h / 2;
  pts.push({ x: len, y: yc - endTabH / 2 }, { x: len + t, y: yc - endTabH / 2 }, { x: len + t, y: yc + endTabH / 2 }, { x: len, y: yc + endTabH / 2 });
  pts.push({ x: len, y: h });
  // bottom edge, right → left
  for (const f of botF) {
    const w = f.kind === "tab" ? tabW : t;
    const y = f.kind === "tab" ? h + t : half;
    pts.push({ x: f.at + w / 2, y: h }, { x: f.at + w / 2, y }, { x: f.at - w / 2, y }, { x: f.at - w / 2, y: h });
  }
  pts.push({ x: 0, y: h });
  // left end tab
  pts.push({ x: 0, y: yc + endTabH / 2 }, { x: -t, y: yc + endTabH / 2 }, { x: -t, y: yc - endTabH / 2 }, { x: 0, y: yc - endTabH / 2 });
  return pts;
}

/** Tab centers: the middle of each cell between crossings (inner coords 0..len). */
function cellCentres(len: number, crossings: number[]): { centers: number[]; minCell: number } {
  const cuts = [0, ...crossings, len];
  const centers: number[] = [];
  let minCell = Infinity;
  for (let i = 0; i + 1 < cuts.length; i++) {
    centers.push((cuts[i] + cuts[i + 1]) / 2);
    minCell = Math.min(minCell, cuts[i + 1] - cuts[i]);
  }
  // long cells with no crossings get two tabs for stability
  if (crossings.length === 0) return { centers: [len * 0.25, len * 0.75], minCell: len / 2 };
  return { centers, minCell };
}

export interface BoxResult {
  panels: Panel[];
  outer: { w: number; d: number; h: number };
  warnings: string[];
  /** resolved compartment sizes (inside mm) and divider center lines (outer mm) */
  cols: number[];
  rows: number[];
  xs: number[];
  ys: number[];
}

// Horizontal parts sit at z. Upright parts start at (x,y) and run along
// angle in the floor plane, with their drawing's Y axis pointing down.
type Placement = { z: number; x?: number; lid?: boolean } | { x: number; y: number; angle: number };
export interface RectBoxResult extends BoxResult {
  panels: (Panel & { placement: Placement })[];
}

export function makeBox(p: BoxParams): RectBoxResult {
  const t = p.thickness;
  const warnings: string[] = [];
  const W = p.inside ? p.width + 2 * t : p.width;
  const D = p.inside ? p.depth + 2 * t : p.depth;
  const sliding = !!p.slidingLid;
  const fitted = p.closedTop && !sliding;
  const rail = Math.max(t, 4); // material above the groove
  const clear = 0.4; // sliding clearance (kerf compensation keeps it)
  const slotH = t + clear;
  const lidZone = rail + slotH; // height used by rail + groove at the top of the walls
  const H = p.inside ? p.height + t + (fitted ? t : sliding ? lidZone : 0) : p.height;
  if (Math.min(W, D, H) < 4 * t) warnings.push(tr("The box is very small for this material thickness."));
  const manual = [p.fingerCountW, p.fingerCountD, p.fingerCountH].filter((v): v is number => v != null && isFinite(v));
  let fragile = false;
  if (manual.length) {
    if (manual.some((v) => oddFingerCount(v) !== Math.max(3, Math.round(v)))) warnings.push(tr("Finger counts must be odd — rounded to the next odd number."));
    const widths: number[] = [];
    if (p.fingerCountW != null) widths.push(W / fingerCount(W, p.finger, t, p.fingerCountW));
    if (p.fingerCountD != null) widths.push(D / fingerCount(D, p.finger, t, p.fingerCountD));
    if (p.fingerCountH != null) widths.push(H / fingerCount(H, p.finger, t, p.fingerCountH));
    if (widths.length && Math.min(...widths) < 2 * t) fragile = true;
  } else fragile = p.finger < 2 * t;
  if (fragile) warnings.push(tr("Fingers narrower than twice the thickness are fragile."));

  const lidEdge: EdgeType = fitted ? "f" : "E";
  const hf = H - lidZone; // sliding: the front wall stops below the groove so the lid passes over it
  const panels: RectBoxResult["panels"] = [];
  const add = (placement: Placement, name: string, w: number, h: number, outline: Pt[], holes: Path[] = []) =>
    panels.push({ placement, name, w, h, paths: [{ closed: true, pts: outline }, ...holes] });
  const front = { x: 0, y: 0, angle: 0 };
  const leftFace = { x: 0, y: D, angle: -Math.PI / 2 };
  const rightFace = { x: W, y: 0, angle: Math.PI / 2 };

  const lidW = W - 2 * clear, lidL = D - 2 * t - clear; // sliding lid's size
  // central hole in the lid (fitted or sliding)
  const holeR = p.lidHole > 0 ? p.lidHole / 2 : 0;
  const lidHoles: Path[] = [];
  if (holeR > 0 && (fitted || sliding)) {
    const holeMax = Math.min(fitted ? W : lidW, fitted ? D : lidL) / 2 - t;
    if (holeR > holeMax) warnings.push(tr("The lid hole is too big for the lid — choose a smaller diameter."));
    else lidHoles.push(circlePath(fitted ? W / 2 : lidW / 2, fitted ? D / 2 : lidL / 2, holeR));
  }

  // divider geometry: tab-and-slot into floor / walls / lid, egg-crate where they cross
  const nX = Math.max(0, Math.round(p.dividersX));
  const nY = Math.max(0, Math.round(p.dividersY));
  const lidT = fitted ? t : sliding ? lidZone : 0; // dividers stop below the lid
  const Hd = H - t - lidT; // divider height (floor to lid)
  const endTabH = Math.min(Hd / 3, 16);
  const colC = compartments(W - 2 * t, nX, t, p.colWidths);
  const rowC = compartments(D - 2 * t, nY, t, p.rowDepths);
  const xs = colC.centers; // outer coords
  const ys = rowC.centers;
  if (colC.squeezed) warnings.push(tr("The column widths don't add up to the inside width — they were scaled to fit."));
  if (rowC.squeezed) warnings.push(tr("The row depths don't add up to the inside depth — they were scaled to fit."));
  if ([...colC.sizes.slice(0, nX + 1), ...rowC.sizes.slice(0, nY + 1)].some((v) => v < 2 * t) && (nX || nY))
    warnings.push(tr("Some compartments are narrower than twice the material thickness."));
  // front→back dividers: length along Y between the front and back walls
  const lenX = D - 2 * t;
  const cx = cellCentres(lenX, ys.map((y) => y - t));
  const tabWX = Math.min(20, cx.minCell * 0.4);
  // left→right dividers: length along X between the side walls
  const lenY = W - 2 * t;
  const cy = cellCentres(lenY, xs.map((x) => x - t));
  const tabWY = Math.min(20, cy.minCell * 0.4);
  if ((nX || nY) && Math.min(tabWX, tabWY) < 2 * t) warnings.push(tr("Divider cells are small — tabs will be very short."));

  // floor (and lid) slots: x = width axis, y = depth axis
  const floorSlots = (): Path[] => [
    ...xs.flatMap((x) => cx.centers.map((c) => rect(x - t / 2, t + c - tabWX / 2, t, tabWX))),
    ...ys.flatMap((y) => cy.centers.map((c) => rect(t + c - tabWY / 2, y - t / 2, tabWY, t))),
  ];
  // divider end-tab slots, centered on the divider height, for a wall of height panelH
  const slotRow = (positions: number[], panelH = H): Path[] =>
    positions.map((pos) => rect(pos - t / 2, panelH - t - Hd / 2 - endTabH / 2, t, endTabH));

  const cW = { w: p.fingerCountW, h: p.fingerCountD }; // panels whose sides are W x D
  const cWH = { w: p.fingerCountW, h: p.fingerCountH }; // panels whose sides are W x H
  const cDH = { w: p.fingerCountD, h: p.fingerCountH }; // panels whose sides are D x H
  add({ z: 0 }, tr("Bottom||box panel"), W, D, fingerPanel(W, D, ["F", "F", "F", "F"], t, p.finger, cW), floorSlots());
  if (fitted) add({ z: H - t, lid: true }, tr("Lid"), W, D, fingerPanel(W, D, ["F", "F", "F", "F"], t, p.finger, cW), [...floorSlots(), ...lidHoles]);
  if (sliding) {
    if (hf < 3 * t) warnings.push(tr("The box is too shallow for a sliding lid at this thickness."));
    add(front, tr("Front||box panel"), W, hf, fingerPanel(W, hf, ["E", "F", "f", "F"], t, p.finger, cWH), slotRow(xs, hf));
  } else add(front, tr("Front||box panel"), W, H, fingerPanel(W, H, [lidEdge, "F", "f", "F"], t, p.finger, cWH), slotRow(xs));
  // Walls are drawn as seen from outside the box, so every part is cut with
  // its outside face up: the back and left side see the slots mirrored.
  add({ x: W, y: D, angle: Math.PI }, tr("Back||box panel"), W, H, fingerPanel(W, H, [lidEdge, "F", "f", "F"], t, p.finger, cWH), slotRow(xs.map((x) => W - x)));
  if (sliding) {
    // right side has the front at x = 0; the left side is its mirror image
    const right = slidingSideWall(D, H, hf, rail, slotH, t, p.finger, cDH);
    const left = right.map((q) => ({ x: D - q.x, y: q.y })).reverse();
    add(leftFace, tr("Left side"), D, H, left, slotRow(ys.map((y) => D - y)));
    add(rightFace, tr("Right side"), D, H, right, slotRow(ys));
    add({ x: (W - lidW) / 2, z: hf, lid: true }, tr("Sliding lid"), lidW, lidL, slidingLid(lidW, lidL), lidHoles);
  } else {
    add(leftFace, tr("Left side"), D, H, fingerPanel(D, H, [lidEdge, "f", "f", "f"], t, p.finger, cDH), slotRow(ys.map((y) => D - y)));
    add(rightFace, tr("Right side"), D, H, fingerPanel(D, H, [lidEdge, "f", "f", "f"], t, p.finger, cDH), slotRow(ys));
  }
  const shift = (pts: Pt[]) => pts.map((q) => ({ x: q.x + t, y: q.y + (fitted ? t : 0) }));
  const divH = Hd + t + (fitted ? t : 0);
  for (let i = 0; i < nX; i++) {
    // notched from the top where the left→right dividers cross
    const outline = dividerPanel(lenX, Hd, t, cx.centers, tabWX, endTabH, fitted, ys.map((y) => y - t), true);
    add({ x: xs[i] + t / 2, y: 0, angle: Math.PI / 2 }, `Divider F→B ${i + 1}`, lenX + 2 * t, divH, shift(outline));
  }
  for (let j = 0; j < nY; j++) {
    // notched from the bottom, so it drops over the front→back dividers
    const outline = dividerPanel(lenY, Hd, t, cy.centers, tabWY, endTabH, fitted, xs.map((x) => x - t), false);
    add({ x: 0, y: ys[j] - t / 2, angle: 0 }, `Divider L→R ${j + 1}`, lenY + 2 * t, divH, shift(outline));
  }
  return { panels, outer: { w: W, d: D, h: H }, warnings, cols: colC.sizes, rows: rowC.sizes, xs, ys };
}

export interface Compartments {
  /** resolved size of every compartment, mm */
  sizes: number[];
  /** divider center lines in outer box coordinates */
  centers: number[];
  /** true when the fixed sizes did not fit and were scaled down */
  squeezed: boolean;
}

/**
 * Split `inner` mm (wall to wall) into n + 1 compartments separated by n
 * dividers of thickness t. Fixed sizes are kept; blanks share what is left.
 */
export function compartments(inner: number, n: number, t: number, wanted: (number | null)[] = []): Compartments {
  const count = n + 1;
  const req = Array.from({ length: count }, (_, i) => {
    const v = wanted[i];
    return v != null && isFinite(v) && v > 0 ? v : null;
  });
  const free = inner - n * t;
  const fixed = req.reduce<number>((a, v) => a + (v ?? 0), 0);
  const autos = req.filter((v) => v == null).length;
  let sizes: number[];
  let squeezed = false;
  if (fixed > free || (autos === 0 && Math.abs(fixed - free) > 1e-6)) {
    // over-full (or all fixed but not adding up): scale the fixed sizes to fit
    squeezed = fixed > free + 1e-6 || autos === 0;
    const k = (autos ? free * 0.9 : free) / fixed;
    sizes = req.map((v) => (v == null ? (free * 0.1) / autos : v * k));
  } else {
    const each = autos ? (free - fixed) / autos : 0;
    sizes = req.map((v) => v ?? each);
  }
  const centers: number[] = [];
  let x = t; // inner face of the first wall, outer coords
  for (let i = 0; i < n; i++) {
    x += sizes[i];
    centers.push(x + t / 2);
    x += t;
  }
  return { sizes, centers, squeezed };
}

/** Shelf-pack panels left-to-right, wrapping at maxW. Returns panel origins. */
export function layoutPanels(panels: Panel[], maxW: number, gap: number): Pt[] {
  const out: Pt[] = [];
  let x = 0, y = 0, rowH = 0;
  for (const p of panels) {
    if (x > 0 && x + p.w > maxW) { x = 0; y += rowH + gap; rowH = 0; }
    out.push({ x, y });
    x += p.w + gap;
    rowH = Math.max(rowH, p.h);
  }
  return out;
}
