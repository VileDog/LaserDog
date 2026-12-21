// Galvo field calibration, UI side: the card to burn as a design, and whether a saved calibration
// still matches the laser's settings. The fitting and photo reading are in Rust
// (`crates/core/src/galvo_cal.rs`); the dialog is `src/ui/GalvoCalibrate.tsx`.
import type { Doc, FieldCorrection, GalvoSettings, Layer, Machine, Path, VectorItem } from "./types";

export interface CalLayout { n: number; hx: number; hy: number; cx: number; cy: number }
export interface CalCard { layout: CalLayout; paths: Path[]; outline: [number, number][]; short: boolean; ring: number }
/** a ruler's six lengths between the burned crosses, mm (down: top-left to bottom-right; up: bottom-left to top-right) */
export interface RulerLengths { top: number; right: number; bottom: number; left: number; down: number; up: number }
export interface PhotoDot { i: number; j: number; x: number; y: number; sx: number; sy: number }
export interface PhotoRead {
  width: number;
  height: number;
  /** straightened by the printed sheet (false: by the burned crosses, less exact; needs the left edge) */
  sheet: boolean;
  printed: [number, number][];
  cameraRmsMm: number;
  corners: [number, number][];
  dots: PhotoDot[];
  missing: [number, number][];
  /** a flatbed scan: true to size, no ruler reading */
  scan?: boolean;
}
/** `paper`: the paper size the printed sheet was found on, when it isn't the one chosen (the photo was read with it) */
export interface CalPhoto { read: PhotoRead; preview: string; previewW: number; previewH: number; paper?: Paper | null; dpi?: number | null }
export interface CalPoint { i: number; j: number; asked: [number, number]; landed: [number, number] }
export interface CalFit { correction: FieldCorrection; points: CalPoint[] }

/** Paper sizes PiLight's calibration sheet comes in. */
export type Paper = "a4" | "letter" | "a3" | "tabloid";
export const PAPERS: [Paper, string][] = [["a4", "A4"], ["letter", "Letter"], ["a3", "A3"], ["tabloid", "Tabloid"]];
/** Letter where it's the usual paper (US, Canada, Mexico, Philippines…), else A4. */
export function defaultPaper(): Paper {
  const lang = (typeof navigator !== "undefined" && navigator.language) || "";
  return /-(US|CA|MX|PH|CL|CO|VE)$/i.test(lang) ? "letter" : "a4";
}

/** The settings a calibration depends on: changing any of them means calibrating again. */
export function calBasis(m: Machine): string {
  const g = m.galvo;
  if (!g) return "";
  const r = (v: number) => Math.round(v * 1000) / 1000;
  const ax = (a: { reverse: boolean; scale: number; bulge: number; skew: number; trapezoid: number }) =>
    [a.reverse ? 1 : 0, r(a.scale), r(a.bulge), r(a.skew), r(a.trapezoid)].join(",");
  const parts = [r(m.bedW), r(m.bedH), r(g.offsetX), r(g.offsetY), r(g.angle), g.galvo2IsX ? 1 : 0, ax(g.galvo1), ax(g.galvo2)];
  // JCZ lasers: the lens field and the manufacturer's lens corrections change where everything lands too (added
  // only when set, so calibrations made before keep matching)
  // "cor2": the table read as LightBurn does (2026-12-04); calibrations made over the earlier reading need redoing
  if (g.fieldSize || g.cor) parts.push(`field ${r(g.fieldSize ?? 0)}`, `cor2 ${g.cor ? r(g.cor.unitsPerMm) + ":" + g.cor.dx.length : "none"}`);
  return parts.join("|");
}

/** A saved calibration made with other settings than the laser has now. */
export const calStale = (m: Machine) => !!m.galvo?.correction && m.galvo.correction.basis !== calBasis(m);

/** The laser as it burns with no calibration (for burning a new card). */
/** The laser with its rotary off: calibration burns on the flat bed must never be split into rotary strips (the
 *  Omni 1's lens test, rotary still on, burned all nine rows on one line; the user, 2026-12-10). */
export const flat = (m: Machine): Machine => (m.rotary?.enabled ? { ...m, rotary: { ...m.rotary, enabled: false } } : m);
export const uncalibrated = (m: Machine): Machine => flat(m.galvo ? { ...m, galvo: { ...m.galvo, correction: null } } : m);

/** The card as a one-layer design (line layer at the given power %, speed mm/s). */
export function calDoc(card: CalCard, layer: Layer): Doc {
  const item: VectorItem = { kind: "vector", id: "galvo-cal", layerId: layer.id, name: "Calibration card", paths: card.paths };
  return { layers: [layer], items: [item] };
}

// ---- the mirrors' Scale (Device Settings ▸ Advanced ▸ Galvo 1 / 2), set by the Scale and Galvo lens tests (Steve, 2026-12-18)

/** Galvo 1's and galvo 2's Scale, %. */
export type Scales = [number, number];
export const scalesOf = (g: GalvoSettings): Scales => [g.galvo1.scale, g.galvo2.scale];
const round3 = (v: number) => Math.round(v * 1000) / 1000;

const withScales = (g: GalvoSettings, [a, b]: Scales): GalvoSettings =>
  ({ ...g, galvo1: { ...g.galvo1, scale: round3(a) }, galvo2: { ...g.galvo2, scale: round3(b) } });

/** A test's result goes by the Scale its burn was made with, not the laser's now (saving changes it, and a reading can be
 *  corrected and saved again, even the next day): kept per laser and test from the burn on. */
const burnKey = (test: "lens" | "scale", id: string) => `pilight.burnScales.${test}.${id}`;
export function rememberBurn(test: "lens" | "scale", id: string, s: Scales) {
  try { localStorage.setItem(burnKey(test, id), JSON.stringify(s)); } catch { /* kept for this burn only */ }
}
export function burnScales(test: "lens" | "scale", id: string, now: Scales): Scales {
  try {
    const s = JSON.parse(localStorage.getItem(burnKey(test, id)) ?? "null");
    if (Array.isArray(s) && s.length === 2 && s.every((v) => typeof v === "number" && v > 0)) return s as Scales;
  } catch { /* none kept */ }
  return now;
}
export function forgetBurn(test: "lens" | "scale", id: string) {
  try { localStorage.removeItem(burnKey(test, id)); } catch { /* nothing kept */ }
}

/** Whether the Scale test has been saved since the last lens calibration (the setup checklist's tick). */
const scaledKey = (id: string) => `pilight.scaled.${id}`;
export function markScaled(id: string, on: boolean) {
  try { if (on) localStorage.setItem(scaledKey(id), "1"); else localStorage.removeItem(scaledKey(id)); } catch { /* the user can tick it */ }
}
export function wasScaled(id: string): boolean {
  try { return localStorage.getItem(scaledKey(id)) === "1"; } catch { return false; }
}

/** The galvo settings with a lens test's result in them: its overall size goes into the two mirrors' Scale, where it can
 *  be seen, and the correction keeps the rest (bowing, squareness, unevenness). Together they aim exactly where the
 *  whole correction did at the burn's Scale (`Field::units_f` in bsl.rs: correction, offset, turn, then each mirror's scale). */
export function lensResult(m: Machine, g0: GalvoSettings, c: FieldCorrection, burned: Scales): GalvoSettings {
  const g = withScales(g0, burned);
  const a = Math.cos((g.angle * Math.PI) / 180), s = Math.sin((g.angle * Math.PI) / 180);
  // how much further each mirror turns over the calibrated area, all in all (best fit through the middle)
  let uu = 0, au = 0, ww = 0, aw = 0;
  const N = 8;
  for (let j = 0; j <= N; j++)
    for (let i = 0; i <= N; i++) {
      const u = (2 * i) / N - 1, v = (2 * j) / N - 1;
      const [x, y] = aim(c, u, v);
      const px = u * c.hx, py = -v * c.hy;
      const [pu, pw, qu, qw] = [px * a - py * s, px * s + py * a, x * a + y * s, x * s - y * a];
      uu += pu * pu; au += pu * qu; ww += pw * pw; aw += pw * qw;
    }
  const k1 = g.galvo2IsX ? aw / ww : au / uu, k2 = g.galvo2IsX ? au / uu : aw / ww;
  const out = withScales(g, [burned[0] * k1, burned[1] * k2]);
  // what each mirror's new Scale already does, taken out of the correction (rounded as saved)
  const f1 = out.galvo1.scale / g.galvo1.scale, f2 = out.galvo2.scale / g.galvo2.scale;
  const [iu, iw] = g.galvo2IsX ? [1 / f2, 1 / f1] : [1 / f1, 1 / f2];
  const m00 = a * a * iu + s * s * iw, m01 = a * s * (iw - iu), m11 = s * s * iu + a * a * iw;
  const mix = (xs: number[], ys: number[]): [number[], number[]] =>
    [xs.map((x, i) => m00 * x - m01 * ys[i]), xs.map((x, i) => m11 * ys[i] - m01 * x)];
  const [px, py] = mix(c.px, c.py), [gx, gy] = mix(c.gx, c.gy);
  // the field offset is scaled by the mirrors too
  px[0] += m00 * g.offsetX + m01 * g.offsetY - g.offsetX;
  py[0] += g.offsetY - m01 * g.offsetX - m11 * g.offsetY;
  out.correction = { ...c, px, py, gx, gy, basis: "" };
  out.correction.basis = calBasis({ ...m, galvo: out });
  return out;
}

/** Where the correction sends a point of the calibrated area (u, v in −1…1), mm: `FieldCorrection::apply`. */
function aim(c: FieldCorrection, u: number, v: number): [number, number] {
  const t = [1, u, v, u * u, u * v, v * v, u * u * u, u * u * v, u * v * v, v * v * v];
  const sum = (p: number[]) => t.reduce((q, x, i) => q + x * p[i], 0);
  const n = c.n;
  if (n < 2 || c.gx.length !== n * n || c.gy.length !== n * n) return [sum(c.px), sum(c.py)];
  const at = (w: number) => Math.min(n - 1, Math.max(0, ((w + 1) / 2) * (n - 1)));
  const fx = at(u), fy = at(v), i = Math.min(n - 2, Math.floor(fx)), j = Math.min(n - 2, Math.floor(fy)), tx = fx - i, ty = fy - j;
  const grid = (q: number[]) =>
    (q[j * n + i] * (1 - tx) + q[j * n + i + 1] * tx) * (1 - ty) + (q[(j + 1) * n + i] * (1 - tx) + q[(j + 1) * n + i + 1] * tx) * ty;
  return [sum(c.px) + grid(c.gx), sum(c.py) + grid(c.gy)];
}

/** The galvo settings after a Scale test: what's drawn has to come out `fx` times as wide and `fy` times as high as it was
 *  burned. A lens calibration made with the settings as they are goes on holding. */
export function scaleResult(m: Machine, g: GalvoSettings, burned: Scales, fx: number, fy: number): GalvoSettings {
  // the field turned a quarter: the mirror called X moves what's drawn front to back
  const c2 = Math.cos((g.angle * Math.PI) / 180) ** 2;
  const fu = c2 * fx + (1 - c2) * fy, fw = c2 * fy + (1 - c2) * fx;
  const out = withScales(g, g.galvo2IsX ? [burned[0] * fw, burned[1] * fu] : [burned[0] * fu, burned[1] * fw]);
  if (g.correction && !calStale({ ...m, galvo: g })) out.correction = { ...g.correction, basis: calBasis({ ...m, galvo: out }) };
  return out;
}

/** One square of the Scale test as measured, mm (0: not measured). */
export interface SquareRead { side: number; w: number; h: number }

/** How much bigger than drawn the squares came out one way (1 = true; 0 = none measured): a ruler is off by the same
 *  fraction of a millimeter on each, so the bigger squares count for more. `odd`: sides that don't agree with the rest
 *  (a misread, or a field that isn't even). `wild`: sides no laser gets that wrong. */
export function squaresRatio(reads: SquareRead[], way: "w" | "h"): { ratio: number; odd: number[]; wild: number[] } {
  const r = reads.filter((x) => x[way] > 0);
  if (!r.length) return { ratio: 0, odd: [], wild: [] };
  const ratio = r.reduce((s, x) => s + x.side * x[way], 0) / r.reduce((s, x) => s + x.side * x.side, 0);
  // against the middle one, so one misread among three is the one named; two that differ are both
  const each = r.map((x) => x[way] / x.side).sort((a, b) => a - b);
  const apart = (x: SquareRead, k: number) => Math.abs(x[way] - k * x.side) > Math.max(0.75, 0.02 * x.side);
  const odd = r.length === 2 ? (apart(r[0], r[1][way] / r[1].side) ? r : []) : r.filter((x) => apart(x, each[Math.floor(r.length / 2)]));
  return {
    ratio,
    odd: odd.map((x) => x.side),
    wild: r.filter((x) => x[way] < x.side / 2 || x[way] > x.side * 2).map((x) => x.side),
  };
}
