// Print & Cut: two registration marks are printed with the artwork; on the
// laser you jog to each printed mark. The pair of (design, measured) points
// fixes a move + rotation (+ an optional uniform scale, for printers that
// shrink a little), which is then applied to the cut lines.
// Pure functions only, so they can be tested in node.
import { itemBox, unionBox } from "./geom";
import type { BBox, Doc, Item, Layer, Pt } from "./types";

export interface Similarity {
  /** p' = s·R(θ)·(p − a) + b */
  a: Pt;
  b: Pt;
  angle: number; // radians
  scale: number;
}

/**
 * The move / turn (/ scale) that takes design marks (d1, d2) to where they
 * were found on the bed (m1, m2). With `allowScale` false the scale is fixed
 * at 1 and the error is split evenly between the two marks.
 */
export function fitTwoPoints(d1: Pt, d2: Pt, m1: Pt, m2: Pt, allowScale = false): Similarity {
  const dv = { x: d2.x - d1.x, y: d2.y - d1.y };
  const mv = { x: m2.x - m1.x, y: m2.y - m1.y };
  const angle = Math.atan2(mv.y, mv.x) - Math.atan2(dv.y, dv.x);
  const ld = Math.hypot(dv.x, dv.y), lm = Math.hypot(mv.x, mv.y);
  const scale = allowScale && ld > 1e-9 ? lm / ld : 1;
  // pin the midpoints together so any length mismatch is shared by both marks
  const a = { x: (d1.x + d2.x) / 2, y: (d1.y + d2.y) / 2 };
  const b = { x: (m1.x + m2.x) / 2, y: (m1.y + m2.y) / 2 };
  return { a, b, angle, scale };
}

export function apply(t: Similarity, p: Pt): Pt {
  const c = Math.cos(t.angle) * t.scale, s = Math.sin(t.angle) * t.scale;
  const x = p.x - t.a.x, y = p.y - t.a.y;
  return { x: t.b.x + x * c - y * s, y: t.b.y + x * s + y * c };
}

/** How far apart the printed marks measured versus designed (mm; + = print is bigger). */
export function lengthError(d1: Pt, d2: Pt, m1: Pt, m2: Pt): number {
  return Math.hypot(m2.x - m1.x, m2.y - m1.y) - Math.hypot(d2.x - d1.x, d2.y - d1.y);
}

/** A registration mark: a cross in a circle, centered on (x, y). */
export function markPaths(x: number, y: number, size = 6) {
  const r = size / 2;
  const circle = Array.from({ length: 48 }, (_, i) => {
    const t = (i / 48) * Math.PI * 2;
    return { x: x + r * 0.7 * Math.cos(t), y: y + r * 0.7 * Math.sin(t) };
  });
  return [
    { closed: false, pts: [{ x: x - r, y }, { x: x + r, y }] },
    { closed: false, pts: [{ x, y: y - r }, { x, y: y + r }] },
    { closed: true, pts: circle },
  ];
}

const centerOf = (its: Item[]): Pt | null => { const b = unionBox(its); return b && { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }; };

/** Where the design's two marks are now: they follow their shapes when the artwork is moved. Null without marks, or
 *  once one of them has been deleted. */
export function marksOf(doc: Doc): { p1: Pt; p2: Pt } | null {
  const m = doc.regMarks;
  if (!m) return null;
  if (!m.ids) return m; // from a project saved before 0.35.0
  const [p1, p2] = m.ids.map((ids) => centerOf(doc.items.filter((i) => ids.includes(i.id))));
  return p1 && p2 ? { p1, p2 } : null;
}

/** The two marks in a selection, the top one first (the left one when they're level), or null when it isn't two marks.
 *  A mark can be several shapes (a cross in a circle): shapes that touch, or are grouped, are one mark. */
export function twoMarks(sel: Item[]): [Item[], Item[]] | null {
  if (sel.length < 2 || sel.length > 200) return null;
  const boxes = sel.map(itemBox);
  const touch = (a: BBox, b: BBox) => a.minX <= b.maxX + 0.05 && b.minX <= a.maxX + 0.05 && a.minY <= b.maxY + 0.05 && b.minY <= a.maxY + 0.05;
  const split = (joined: (i: number, j: number) => boolean) => {
    const left = new Set(sel.keys()), out: Item[][] = [];
    while (left.size) {
      const one = [left.values().next().value as number];
      left.delete(one[0]);
      for (const i of one) for (const j of [...left]) if (joined(i, j)) { left.delete(j); one.push(j); }
      out.push(one.map((i) => sel[i]));
    }
    return out;
  };
  const near = (i: number, j: number) => touch(boxes[i], boxes[j]);
  // touching alone first: PiLight's own two marks are in one group
  let marks = split(near);
  if (marks.length !== 2) marks = split((i, j) => near(i, j) || (!!sel[i].groupId && sel[i].groupId === sel[j].groupId));
  if (marks.length !== 2) return null;
  const [a, b] = marks.map((its) => centerOf(its)!);
  const second = Math.abs(a.y - b.y) > 1 ? a.y > b.y : a.x > b.x;
  return second ? [marks[1], marks[0]] : [marks[0], marks[1]];
}

/** What the cut line is made with. */
export interface CutLineOptions {
  /** mm outside the artwork's edge; negative: inside; 0: right on it */
  distance: number;
  corners: "round" | "bevel" | "sharp";
  /** cut out the holes inside as well */
  holes: boolean;
}

/** The objects a cut line goes round: what's selected, or else all the artwork. Never the marks, the cut line itself or
 *  what's hidden or a guide. */
export function cutAround(doc: Doc, selection: string[]): Item[] {
  const marks = new Set(doc.regMarks?.ids?.flat());
  const skip = new Set(doc.layers.filter((l) => l.id === doc.cutLine?.layer || l.hidden || l.mode === "tool").map((l) => l.id));
  const art = doc.items.filter((i) => !marks.has(i.id) && !i.name.startsWith("Registration mark") && !skip.has(i.layerId));
  const chosen = art.filter((i) => selection.includes(i.id));
  return chosen.length ? chosen : art;
}

/** The cut line's layer, while there's something on it. */
export const cutLayer = (doc: Doc): Layer | undefined => doc.layers.find((l) => l.id === doc.cutLine?.layer && doc.items.some((i) => i.layerId === l.id));

/** Only the cut line runs: every other layer's output is off, and which were on is kept for `withoutCutLine`. */
export function onlyCutLine(doc: Doc): Doc {
  const cut = cutLayer(doc);
  if (!cut) return doc;
  const on = doc.layers.filter((l) => l.enabled && l.id !== cut.id).map((l) => l.id);
  if (cut.enabled && !on.length && doc.cutLine!.off) return doc;
  return {
    ...doc,
    layers: doc.layers.map((l) => (l.enabled === (l.id === cut.id) ? l : { ...l, enabled: l.id === cut.id })),
    cutLine: { ...doc.cutLine!, off: [...new Set([...(doc.cutLine!.off ?? []), ...on])] },
  };
}

/** Whether the design is set to run just its cut line (`onlyCutLine`): a job that finishes now was the cut. */
export const runsOnlyCutLine = (doc: Doc): boolean => !!doc.cutLine?.off && !!cutLayer(doc) && doc.layers.every((l) => l.enabled === (l.id === doc.cutLine!.layer));

/** The design as it was before the cut line: its layer is gone and the layers turned off for the cut are on again. */
export function withoutCutLine(doc: Doc): Doc {
  if (!doc.cutLine) return doc;
  const { layer, off } = doc.cutLine, on = new Set(off);
  const layers = doc.layers.filter((l) => l.id !== layer).map((l) => (on.has(l.id) ? { ...l, enabled: true } : l));
  return { ...doc, layers: layers.length ? layers : doc.layers, items: doc.items.filter((i) => i.layerId !== layer), cutLine: undefined };
}

/** How far Print & Cut has got on a tab: what was done for one pair of marks. */
export interface PrintCutRun {
  /** the marks it's for (`marksKey`): with other marks everything starts again */
  marks: string;
  printed: boolean;
  /** where the head found each mark on the bed */
  m1: Pt | null;
  m2: Pt | null;
  /** where the marks were put by Align: undone, or moved by hand, the design isn't on the print any more */
  aligned: { p1: Pt; p2: Pt } | null;
  /** the last cut line: what it was made with, round what (none: everything), and its layer's settings, for the next print */
  cut?: CutLineOptions & { ids: string[]; layer: Layer };
  /** its layer's settings have been looked at (kept for the next prints) */
  cutSet?: boolean;
  /** the print before Next Print was pressed: Finished goes back to it when there was no next one after all */
  before?: { m1: Pt | null; m2: Pt | null; aligned: { p1: Pt; p2: Pt } | null };
  /** this print has been cut */
  cutDone?: boolean;
  /** Finished was pressed: the cut line's layer is gone again */
  finished?: boolean;
}

export const marksKey = (doc: Doc): string => (marksOf(doc) ? JSON.stringify(doc.regMarks!.ids ?? "old") : "");

/** The tab's progress, if it's for the marks the design has now. */
export function runFor(doc: Doc, run: PrintCutRun | null): PrintCutRun {
  const marks = marksKey(doc);
  return run && marks && run.marks === marks ? run : { marks, printed: false, m1: null, m2: null, aligned: null };
}

export const PRINT_CUT_STEPS = 7;
/** Which steps are done: marks, printed, both found, aligned, the cut line, its settings, and the cut itself. */
export function stepsDone(doc: Doc, run: PrintCutRun): boolean[] {
  const now = marksOf(doc);
  const near = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y) < 0.02;
  const found = !!now && !!run.m1 && !!run.m2;
  const aligned = found && !!run.aligned && near(now.p1, run.aligned.p1) && near(now.p2, run.aligned.p2);
  const finished = aligned && !!run.finished;
  const line = aligned && !!cutLayer(doc);
  return [!!now, !!now && (run.printed || !!run.m1), found, aligned, finished || line, finished || (line && !!run.cutSet), finished];
}
