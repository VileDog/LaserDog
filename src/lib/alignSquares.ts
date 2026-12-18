// The Align / Calibrate burn: nine filled squares and the small marker (camSquares.ts) on a layer of their own, with a
// first setting for black scratch paper; on the Calibrate dialog's own page, removed again when it closes.
import { workArea } from "./workArea";
import { rotarySteps } from "./rotarySteps";
import { commit, getState, makeLayer, newId } from "./store";
import { squareBurn, squareLayout, squarePaths } from "./camSquares";
import type { Doc, Item, Layer, Machine } from "./types";

export const SQUARES_LAYER = "Alignment squares";

/** The squares' layer, with the first burn settings for this laser. */
export const squaresLayer = (m: Machine, at = 0): Layer =>
  makeLayer(at, { name: SQUARES_LAYER, color: "#ff00aa", passes: 1, ...squareBurn(m) });

/** The nine squares and the marker for this laser's bed, on `layerId`. */
export function squareItems(m: Machine, layerId: string): Item[] {
  return squarePaths(squareLayout(m.bedW, m.bedH)).map((pts, i) => ({
    kind: "vector",
    id: newId(),
    layerId,
    name: i < 9 ? `Alignment square ${i + 1}` : "Alignment square marker",
    paths: [{ closed: true, pts }],
  }));
}

/** The current page with the squares put in (replacing any there), its other shapes left as they are. */
export function withSquares(m: Machine): Doc {
  const doc = getState().doc;
  const layer = doc.layers.find((l) => l.name === SQUARES_LAYER) ?? squaresLayer(m, doc.layers.length);
  const layers = doc.layers.some((l) => l.id === layer.id) ? doc.layers : [...doc.layers, layer];
  return { ...doc, layers, items: [...doc.items.filter((i) => i.layerId !== layer.id), ...squareItems(m, layer.id)] };
}

/** Put the squares in the current design (CameraAlign: a camera over the bed) and make their layer current. */
export function addAlignSquares(m: Machine) {
  const doc = withSquares(m);
  commit(doc, { activeLayerId: doc.layers.find((l) => l.name === SQUARES_LAYER)!.id });
}

/** Take the squares out of the design again. */
export function removeAlignSquares() {
  const doc = getState().doc;
  const gone = new Set(doc.layers.filter((l) => l.name === SQUARES_LAYER || OLD_LAYERS.includes(l.name)).map((l) => l.id));
  if (gone.size) commit({ ...doc, layers: doc.layers.filter((l) => !gone.has(l.id)), items: doc.items.filter((i) => !gone.has(i.layerId)) });
}

const OLD_LAYERS = ["Camera alignment targets", "Camera alignment marks"];

// ---- the ruler test (gantries without a camera that can measure the burn; the user, 2026-12-08): one outlined square
// in the bed's middle, measured with a ruler, gives Scale X / Y

export const RULER_LAYER = "Ruler square";

/** The square's side: 100 mm, less on a small bed (60 % of its shorter side, in 10 mm steps, at least 20). */
export const rulerSide = (m: Pick<Machine, "bedW" | "bedH">) => Math.max(20, Math.min(100, Math.floor((0.6 * Math.min(m.bedW, m.bedH)) / 10) * 10));

/** The square's layer: the squares' first settings, burned as a line. */
export const rulerLayer = (m: Machine, at = 0): Layer =>
  makeLayer(at, { name: RULER_LAYER, color: "#ff00aa", passes: 1, ...squareBurn(m), mode: "line", fillIndividually: false });

/** The calibration page with just the ruler square: an outline, burned as a line. */
export function withRulerSquare(m: Machine): Doc {
  const doc = getState().doc;
  const layer = doc.layers.find((l) => l.name === RULER_LAYER) ?? rulerLayer(m, doc.layers.length);
  const s = rulerSide(m), x = m.bedW / 2 - s / 2, y = m.bedH / 2 - s / 2;
  const square: Item = {
    kind: "vector", id: newId(), layerId: layer.id, name: "Ruler square",
    paths: [{ closed: true, pts: [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }] }],
  };
  // the dialog's own page: the square and nothing else (a leftover page may still hold the camera's squares)
  return { ...doc, layers: [layer], items: [square] };
}

/** Scale X or Y (%) after a square asked `asked` mm measured `measured` mm, from the scale it was burned with. */
export const rulerScale = (pct: number, asked: number, measured: number) => Math.round(((1 + pct / 100) * (asked / measured) - 1) * 100 * 1000) / 1000;

// ---- the galvo Scale test (Steve, 2026-12-18): squares of known sizes, one inside the other, measured with a ruler

/** The squares' sides, smallest first: a quarter, half and three quarters of the field's shorter side, in 5 mm steps. */
export const scaleSides = (m: Pick<Machine, "bedW" | "bedH">): number[] =>
  [...new Set([0.25, 0.5, 0.75].map((k) => Math.max(5, Math.floor((k * Math.min(m.bedW, m.bedH)) / 5) * 5)))];

/** The calibration page with just the Scale test's squares, in the field's middle. */
export function withScaleSquares(m: Machine): Doc {
  const doc = getState().doc;
  const layer = doc.layers.find((l) => l.name === RULER_LAYER) ?? rulerLayer(m, doc.layers.length);
  const items: Item[] = scaleSides(m).map((s) => {
    const x = m.bedW / 2 - s / 2, y = m.bedH / 2 - s / 2;
    return {
      kind: "vector", id: newId(), layerId: layer.id, name: `Scale square ${s} mm`,
      paths: [{ closed: true, pts: [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }] }],
    };
  });
  return { ...doc, layers: [layer], items };
}

// ---- rotary scale (Calibrate Laser… ▸ Rotary, the user, 2026-12-09)

export const ROTARY_LAYER = "Rotary square";

/** The rotary square's side: 20 mm, less on a thin object (a third of the way round it), at least 5. */
export const rotarySide = (m: Pick<Machine, "rotary">) =>
  Math.max(5, Math.min(20, Math.floor((Math.PI * m.rotary.objectDiameter) / 3)));

export const rotaryLayer = (m: Machine, at = 0): Layer =>
  makeLayer(at, { name: ROTARY_LAYER, color: "#ff00aa", passes: 1, ...squareBurn(m), mode: "line", fillIndividually: false });

/** The calibration page with just the rotary square, in the middle of the work area (where a galvo burns its
 *  splits, and where a gantry's rotary starts). */
export function withRotarySquare(m: Machine): Doc {
  const doc = getState().doc;
  const layer = doc.layers.find((l) => l.name === ROTARY_LAYER) ?? rotaryLayer(m, doc.layers.length);
  const s = rotarySide(m), x = workArea(m).w / 2 - s / 2, y = workArea(m).h / 2 - s / 2;
  const square: Item = {
    kind: "vector", id: newId(), layerId: layer.id, name: "Rotary square",
    paths: [{ closed: true, pts: [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }] }],
  };
  return { ...doc, layers: [layer], items: [square] };
}

/** What a rotary's scale is corrected with: the rotary's steps per turn (its gearing: the roller and the object were
 *  measured), or on a gantry's A axis, which has no steps here, a roller's diameter; nothing for a chuck there. */
export function rotaryFix(m: Machine): "steps" | "roller" | null {
  const r = m.rotary;
  if (m.motion === "galvo" || r.axis === "y") return "steps";
  return r.kind === "roller" ? "roller" : null;
}

/** The corrected value after a square `asked` mm round the object burned `burned` mm. */
export function rotaryCorrected(m: Machine, asked: number, burned: number): number {
  const r = m.rotary;
  if (rotaryFix(m) === "roller") return Math.round(r.rollerDiameter * (burned / asked) * 100) / 100;
  // a galvo burns the square in strips of the split size, the right size each, and turns between them: only the
  // turns are off, so the strips spread apart (gaps) or overlap. Measured from the first strip's edge to the last
  // one's, gaps included: burned = (n − 1) × turn + last strip (the Omni 1, 2026-12-10: a 20 mm box came out chopped)
  if (m.motion === "galvo") {
    const w = Math.max(0.5, r.stripWidth && r.stripWidth > 0 ? r.stripWidth : 5);
    const n = Math.max(1, Math.ceil(asked / w - 1e-9));
    if (n > 1) {
      const last = asked - (n - 1) * w;
      const turn = Math.max(0.1 * w, (burned - last) / (n - 1));
      return Math.round(rotarySteps(r) * (w / turn));
    }
  }
  return Math.round(rotarySteps(r) * (asked / burned));
}
