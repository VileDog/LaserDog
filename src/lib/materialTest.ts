// Material test grids: one setting changes up the rows, another across the
// columns; every cell gets its own layer so it burns with its own values.
// Pure functions only, so they can be tested in node.
import { t as tr } from "./i18n";
import { modePatch } from "./layerMode";
import type { Layer, LayerMode } from "./types";
import { fmtLen, fmtSpeed, type SpeedUnit, type Units } from "./units";

export type TestParam = "speed" | "power" | "interval" | "passes" | "frequency" | "pulse";

// `short` goes in front of the value in the test's layer names ("S100 · P50%"); passes read "2×" by themselves
export const PARAM_INFO: Record<TestParam, { label: string; short: string; unit: string; key: keyof Layer; integer?: boolean }> = {
  speed: { label: tr("Speed"), short: "S", unit: "mm/s", key: "speed" },
  power: { label: tr("Power"), short: "P", unit: "%", key: "powerMax" },
  interval: { label: tr("Line interval"), short: "I", unit: "mm", key: "interval" },
  passes: { label: tr("Passes"), short: "", unit: "×", key: "passes", integer: true },
  frequency: { label: tr("Frequency"), short: "F", unit: "kHz", key: "frequencyKhz" },
  pulse: { label: tr("Q-Pulse"), short: "Q", unit: "ns", key: "pulseNs" },
};

/** each setting's layer field, as `layerFieldsFor` names it */
export const FIELD: Record<TestParam, string> = { speed: "speed", power: "power", interval: "interval", passes: "passes", frequency: "frequency", pulse: "qPulse" };
type Fields = { has(key: string): boolean; range(key: string): { min?: number; max?: number } };

/** What the rows and columns can vary on a laser with these layer fields (no Power on a fixed-power laser, Frequency only
 *  where it has one); an F2 Ultra's diode has no frequency or pulse width, as in the layer pane. */
export const testParams = (f: Fields, source?: string) =>
  (Object.keys(PARAM_INFO) as TestParam[]).filter((p) => f.has(FIELD[p]) && !(f.has("laserSource") && source === "diode" && (p === "frequency" || p === "pulse")));

/** The settings the rows and columns leave to the squares (a Cut test has no line interval). */
export const leftParams = (s: Pick<TestSpec, "rows" | "cols" | "mode">, params: TestParam[]) =>
  params.filter((p) => p !== s.rows.param && p !== s.cols.param && !(p === "interval" && s.mode === "line"));

/** Settings in words, "Passes 1", "Frequency 30 kHz", air assist last: beside their buttons, and engraved under the test. */
export const settingTexts = (b: TestBase, list: TestParam[], f: Fields, su: SpeedUnit, lu: Units): string[] =>
  list.map((p) => {
    const v = p === "pulse" ? b.pulse ?? Math.min(200, f.range("qPulse").max ?? 200) : b[p];
    return `${PARAM_INFO[p].label} ${p === "speed" ? fmtSpeed(v, su) : p === "interval" ? fmtLen(v, lu) : p === "power" ? `${v}%` : p === "passes" ? v : `${v} ${PARAM_INFO[p].unit}`}`;
  }).concat(b.air !== false ? tr("Air assist on") : tr("Air assist off"));

export interface Axis {
  param: TestParam;
  from: number;
  to: number;
  count: number;
}

export interface TestSpec {
  /** what the test is called: its layers and labels layer carry it, and presets are saved under it */
  name?: string;
  rows: Axis;
  cols: Axis;
  /** the test type: "line" is Cut, "fill" is Engrave (the user, 2026-12-23) */
  mode: LayerMode;
  /** which source burns it, on lasers with two (as `Layer.laserSource`); none = the laser's first */
  source?: string;
  /** only in presets from before 2026-12-24, when air wasn't part of `base` yet */
  air?: boolean;
  /** settings for whatever isn't being varied */
  base: TestBase;
  /** what the user set for the labels (Label Settings…); the rest is `labelBase`'s */
  label?: Partial<TestBase>;
  cell: number;
  gap: number;
  /** top-left of the grid (labels sit above and to the left of it) */
  x: number;
  y: number;
  labels: boolean;
  /** label text height, mm */
  labelSize: number;
  /** a cut round the whole test, labels included, run last so the test comes out as a card (the user, 2026-12-23) */
  cut?: TestCut;
}

export interface TestBase { speed: number; power: number; interval: number; passes: number; frequency: number; /** left out: a new layer's */ pulse?: number; /** air assist; left out = on (PiLight#150) */ air?: boolean }

export interface TestCut {
  on: boolean;
  /** from the outermost square or label to the cut, mm */
  margin: number;
  /** the cut layer's settings, `material` too when they came from the material library */
  set: Partial<Layer>;
}

/** What cutting out starts with: a new Cut layer's settings, or on a galvo laser a faster cut in more passes. */
export const freshCut = (galvo: boolean): TestCut => ({ on: false, margin: galvo ? 3 : 5, set: galvo ? { speed: 200, powerMax: 80, passes: 10, airAssist: true } : { speed: 10, powerMax: 80, passes: 1, airAssist: true } });

/** The cut layer's settings, with the test's own laser source unless the cut has one. */
export const cutLayerSettings = (s: TestSpec): Partial<Layer> => ({ ...(s.source ? { laserSource: s.source } : {}), ...s.cut?.set, ...modePatch("cut") });

/** What every square of a test gets until the user sets it (Cut settings… / Engrave settings…); the rows and columns
 *  take over the settings they vary. One pass, always, unless changed (the user, 2026-12-23). `ir`: see `defaultAxis`. */
export const freshBase = (mode: LayerMode, galvo: boolean, ir = false, khz: { min?: number; max?: number } = {}): TestBase => {
  const [speed, power] = ir ? [50, 100] : mode === "line" ? [galvo ? 200 : 10, 80] : [galvo ? 1000 : 100, 50];
  return { speed, power, interval: galvo ? 0.03 : 0.1, passes: 1, frequency: Math.min(khz.max ?? 30, Math.max(khz.min ?? 0, 30)), air: true };
};

/** What the labels are engraved with: light and quick, with the test's own frequency, pulse width and air, until the user
 *  sets it. The infrared source of a blue / infrared laser is the weak one: at 30 % they may not show. */
export const labelBase = (s: Pick<TestSpec, "base" | "source" | "label">, galvo: boolean): TestBase => ({ ...s.base, speed: galvo ? 1000 : 100, power: s.source === "ir" ? 80 : 30, interval: galvo ? 0.03 : 0.1, passes: 1, ...s.label });

/** `b` as a layer's settings. */
export const baseSettingsOf = (b: TestBase): Partial<Layer> => ({
  speed: b.speed, powerMax: b.power, interval: b.interval, passes: b.passes, frequencyKhz: b.frequency,
  ...(b.pulse !== undefined ? { pulseNs: b.pulse } : {}),
  airAssist: b.air !== false,
});

/** Where a laser keeps its own (`Machine.testDefaults`): Cut, Engrave and the labels apart, and the second of two sources too. */
export const defaultsKey = (mode: LayerMode | "labels", source = "") => `${mode === "labels" ? mode : mode === "line" ? "cut" : "engrave"}${source ? `:${source}` : ""}`;

/** A saved test as the dialog's settings: what an older or plainer preset doesn't say goes back to its default,
 *  rather than staying as the last test had it. */
export const fromPreset = (p: TestSpec, at: { x: number; y: number }, galvo: boolean): TestSpec => ({ ...p, base: { ...freshBase(p.mode, galvo, p.source === "ir"), ...(p.air !== undefined ? { air: p.air } : {}), ...p.base }, air: undefined, label: p.label, source: p.source, cut: p.cut, x: at.x, y: at.y });

/** Evenly spaced values from `from` to `to`: whole numbers for everything but the line interval (the user,
 *  2026-12-15: "137.5 mm/s" was more than a test card needs), at least 1 for speed and passes. */
export function axisValues(a: Axis): number[] {
  const n = Math.max(1, Math.round(a.count));
  const vals = Array.from({ length: n }, (_, i) => (n === 1 ? a.from : a.from + ((a.to - a.from) * i) / (n - 1)));
  if (a.param === "interval") return vals.map((v) => Math.round(v * 1000) / 1000);
  const least = a.param === "speed" || a.param === "passes" ? 1 : 0;
  return vals.map((v) => Math.max(least, Math.round(v)));
}

/** A value as written on the test card; speeds in the speed unit shown (stored in mm/s), line intervals in `lu`. */
export const fmtValue = (p: TestParam, v: number, su: SpeedUnit = "mm/s", lu: Units = "mm") =>
  p === "speed" ? fmtSpeed(v, su).split(" ")[0]
  : p === "interval" && lu === "in" ? String(+(v / 25.4).toFixed(4))
  : p === "interval" ? v.toFixed(3) // always three places, "0.100" (the user, 2026-12-15)
  : `${v}${p === "power" ? "%" : p === "passes" ? "×" : ""}`;

export interface CellPlan {
  row: number;
  col: number;
  x: number;
  y: number;
  /** layer settings for this cell */
  settings: Partial<Layer>;
  name: string;
}

export interface LabelPlan {
  text: string;
  /** top-left of the text */
  x: number;
  y: number;
}

/** `notes`: what else to engrave under the grid with the labels, the settings every square has (`settingTexts`).
 *  `width` / `height`: the squares; `fullWidth` / `fullHeight`: everything that burns, labels included (their widths
 *  estimated a little over, so a test that "fits" does) and the cut round it. */
export function planTest(s: TestSpec, su: SpeedUnit = "mm/s", lu: Units = "mm", notes: string[] = []): { cells: CellPlan[]; labels: LabelPlan[]; width: number; height: number; fullWidth: number; fullHeight: number } {
  const rv = axisValues(s.rows), cv = axisValues(s.cols);
  const ri = PARAM_INFO[s.rows.param], ci = PARAM_INFO[s.cols.param];
  const baseSettings: Partial<Layer> = {
    // a Cut test's squares are Cut layers, so the best one saves to the library as a Cut
    ...(s.mode === "line" ? modePatch("cut") : { mode: s.mode }),
    ...baseSettingsOf(s.base),
    ...(s.source ? { laserSource: s.source } : {}),
  };
  const pitch = s.cell + s.gap;
  // the first row is at the bottom and they go up, as the work area's 0,0 is its lower-left corner (the user, 2026-12-24)
  const rowY = (i: number) => s.y + (rv.length - 1 - i) * pitch;
  const cells: CellPlan[] = [];
  rv.forEach((r, i) =>
    cv.forEach((c, j) => {
      const settings = { ...baseSettings, [ri.key]: r, [ci.key]: c } as Partial<Layer>;
      cells.push({
        row: i,
        col: j,
        x: s.x + j * pitch,
        y: rowY(i),
        settings,
        name: `${testName(s)}: ${ri.short}${fmtValue(s.rows.param, r, su, lu)} · ${ci.short}${fmtValue(s.cols.param, c, su, lu)}`,
      });
    }),
  );
  const labels: LabelPlan[] = [];
  if (s.labels) {
    const h = s.labelSize;
    const rowTexts = rv.map((r) => fmtValue(s.rows.param, r, su, lu));
    const rowTitle = `${ri.label} ↑`;
    // the row values' column is as wide as the longest of them, then a gap before the squares
    const left = s.x - Math.max(...rowTexts.map((t) => labelWidth(t, h))) - h;
    // row values to the left of each row, under their name; column values below the grid with theirs under them (the
    // user, 2026-12-24), so neither name runs into a value ("Speed ↑ 20%")
    const under = s.y + rv.length * pitch - s.gap;
    cv.forEach((c, j) => labels.push({ text: fmtValue(s.cols.param, c, su, lu), x: s.x + j * pitch, y: under + h * 0.8 }));
    rowTexts.forEach((t, i) => labels.push({ text: t, x: left, y: rowY(i) + (s.cell - h) / 2 }));
    labels.push({ text: rowTitle, x: left, y: s.y - h * 1.8 });
    labels.push({ text: `${ci.label} →`, x: s.x, y: under + h * 2.8 });
    // the other settings, so the card says how it was made (the user, 2026-12-24): as many to a line as fit the test
    const wide = s.x + cv.length * pitch - s.gap - left;
    const lines: string[] = [];
    for (const n of notes) {
      const with_ = lines.length ? `${lines[lines.length - 1]} · ${n}` : n;
      if (lines.length && labelWidth(with_, h) <= wide) lines[lines.length - 1] = with_;
      else lines.push(n);
    }
    lines.forEach((text, i) => labels.push({ text, x: left, y: under + h * (5.2 + i * 1.6) }));
  }
  const width = cv.length * pitch - s.gap, height = rv.length * pitch - s.gap;
  let x0 = s.x, y0 = s.y, x1 = s.x + width, y1 = s.y + height;
  for (const l of labels) {
    x0 = Math.min(x0, l.x); y0 = Math.min(y0, l.y);
    x1 = Math.max(x1, l.x + labelWidth(l.text, s.labelSize)); y1 = Math.max(y1, l.y + s.labelSize);
  }
  const m = s.cut?.on ? s.cut.margin : 0;
  return { cells, labels, width, height, fullWidth: x1 - x0 + 2 * m, fullHeight: y1 - y0 + 2 * m };
}

/** A label's width in mm, a little over Helvetica Bold's (about 0.6 of the height per character on average), so
 *  labels placed by it don't touch. */
export const labelWidth = (text: string, h: number) => [...text].length * h * 0.68;

/** The test's name, or "Material test" when it has none. */
export const testName = (s: { name?: string }) => s.name?.trim() || "Material test";

/** A laser's saved test presets with `spec` saved under its name (replacing one of the same name, any case). */
export function withPreset(list: TestSpec[], spec: TestSpec): TestSpec[] {
  const name = testName(spec);
  const i = list.findIndex((p) => testName(p).toLowerCase() === name.toLowerCase());
  const saved = { ...spec, name };
  return i < 0 ? [...list, saved].sort((a, b) => testName(a).localeCompare(testName(b), undefined, { numeric: true, sensitivity: "base" })) : list.map((p, j) => (j === i ? saved : p));
}

/** Sensible starting ranges for each setting. `ir`: the 2 W-class infrared source of a blue / infrared laser marks
 *  metal only slowly (Mecpow's own table for the X1: fills at 100 %, steel and brass 30 mm/s, iron 50, anodized
 *  aluminum 100). `takes`: the frequencies or pulse widths the laser takes. */
export function defaultAxis(p: TestParam, galvo: boolean, ir = false, takes: { min?: number; max?: number } = {}): Axis {
  if (ir && p === "speed") return { param: p, from: 20, to: 100, count: 5 };
  if (p === "frequency" || p === "pulse") {
    const top = p === "pulse" ? 200 : 100;
    const from = Math.max(20, takes.min ?? 0), to = Math.min(top, takes.max ?? top);
    return from < to ? { param: p, from, to, count: 5 } : { param: p, from: takes.min ?? to, to, count: 5 };
  }
  switch (p) {
    case "speed": return galvo ? { param: p, from: 250, to: 2000, count: 5 } : { param: p, from: 50, to: 400, count: 5 };
    case "power": return { param: p, from: 20, to: 100, count: 5 };
    case "interval": return galvo ? { param: p, from: 0.01, to: 0.05, count: 5 } : { param: p, from: 0.05, to: 0.25, count: 5 };
    case "passes": return { param: p, from: 1, to: 4, count: 4 };
  }
}

/** The rows or the columns changed to `axis`. Both can pick any of the laser's settings (`params`, in the pulldown's
 *  order); when that's what the other one has, the other moves to the first that isn't (the user, 2026-12-23). */
export function withAxis(s: Pick<TestSpec, "rows" | "cols">, which: "rows" | "cols", axis: Axis, params: TestParam[], fresh: (p: TestParam) => Axis): Pick<TestSpec, "rows" | "cols"> {
  const other = which === "rows" ? "cols" : "rows";
  const free = s[other].param === axis.param ? params.find((p) => p !== axis.param) : undefined;
  return { rows: s.rows, cols: s.cols, [which]: axis, ...(free ? { [other]: fresh(free) } : {}) };
}

/** Rows and columns the laser (or its chosen source) doesn't have moved to its first free setting. */
export function axesFor(s: Pick<TestSpec, "rows" | "cols">, params: TestParam[], fresh: (p: TestParam) => Axis): Pick<TestSpec, "rows" | "cols"> {
  let { rows, cols } = s;
  const free = (other: TestParam) => params.find((p) => p !== other);
  if (!params.includes(rows.param)) { const p = free(cols.param); if (p) rows = fresh(p); }
  if (!params.includes(cols.param)) { const p = free(rows.param); if (p) cols = fresh(p); }
  return { rows, cols };
}

/** Roughly how much a square's settings put into the material: power and passes, over speed, and over the line
 *  interval for a fill. Frequency isn't counted (its effect depends on the source). Only compared within a test. */
export function testEnergy(st: Partial<Layer>, mode: LayerMode): number {
  const p = Math.max(0, st.powerMax ?? 0) * Math.max(1, st.passes ?? 1);
  const v = Math.max(0.001, st.speed ?? 1);
  return mode === "fill" ? p / (v * Math.max(0.001, st.interval ?? 0.1)) : p / v;
}

/** How dark each square might come out, 0 (untouched) to 1 (black), for the dialog's picture: the middle square of
 *  the test is a mid grey, more energy darker and less lighter, 0 power blank. A guide, not a prediction. */
export function testShades(cells: { settings: Partial<Layer> }[], mode: LayerMode): number[] {
  const e = cells.map((c) => testEnergy(c.settings, mode));
  const sorted = e.filter((v) => v > 0).sort((a, b) => a - b);
  if (!sorted.length) return e.map(() => 0);
  const mid = sorted[Math.floor(sorted.length / 2)];
  return e.map((v) => (v <= 0 ? 0 : Math.min(0.94, Math.max(0.1, 1 - Math.exp((-Math.LN2 * v) / mid)))));
}
