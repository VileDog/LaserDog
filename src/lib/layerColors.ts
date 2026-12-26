// Every layer on a page has a color of its own: the color is how a shape shows which layer it's
// on, so two layers sharing one can't be told apart. Pages are designs of their own, so the same
// color may be used again on another page.

import type { Doc, Layer } from "./types";

/** A color in one spelling (`#rrggbb`, lower case) so `#F00`, `#ff0000` and `#FF0000` match. */
export function normColor(c: string): string {
  let s = c.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(s)) s = `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return s;
}

/** PiLight's layer colors (the user, 2026-12-24: a hundred that contrast well). Each is as far as it can be, to the eye, from
 *  all those before it, so the fewer layers there are the more they differ; all show on a white and on a dark work area. */
export const LAYER_COLORS = [
  "#ff3d1a", "#0000ff", "#00dd00", "#005500", "#88aaff", "#880077", "#ff00ff", "#ffbb44", "#888844", "#226699",
  "#8844ee", "#ff88cc", "#993300", "#00ddcc", "#cc4499", "#5500bb", "#0077ff", "#bbaa99", "#2299aa", "#00aa11",
  "#8877bb", "#554444", "#aabb00", "#dd8800", "#cc77ff", "#227755", "#aa6666", "#ddbbff", "#cc0044", "#aa00bb",
  "#664499", "#22bb88", "#0044bb", "#004477", "#ff8877", "#ff5588", "#ffbbaa", "#11bbdd", "#99dd88", "#884466",
  "#bb00ff", "#ff22bb", "#880033", "#776600", "#8877ff", "#99ccee", "#bb88aa", "#008800", "#5533ff", "#3399ee",
  "#cc5500", "#667788", "#229966", "#ff66ee", "#aa55cc", "#5566cc", "#889999", "#005555", "#99aa66", "#bb0077",
  "#994499", "#99dd11", "#cc99ee", "#bb8866", "#bbccaa", "#663366", "#dd6666", "#ee0077", "#775544", "#00dd88",
  "#dd44dd", "#7700dd", "#dd66bb", "#7711aa", "#443388", "#77bbaa", "#0055ee", "#555511", "#5544cc", "#ccbb66",
  "#66bb11", "#555577", "#ccbbcc", "#aa6699", "#ddcc00", "#8899cc", "#779900", "#33ddff", "#ff9933", "#bb7700",
  "#bb55ff", "#dd99aa", "#aa0033", "#aa77dd", "#996633", "#dd2200", "#cc00aa", "#ffaacc", "#ff99ff", "#aa4444",
];

/** Where a color lies to the eye (OKLab: lightness, green to red, blue to yellow): distances match how different two look. */
export function eyeColor(c: string): [number, number, number] {
  const n = normColor(c);
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = (parseInt(n.slice(i, i + 2), 16) || 0) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
const EYE = LAYER_COLORS.map(eyeColor);
const apart = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The same colors for the picker, ten columns: nine from red round to pink, then the grayest; light at the top. */
export const PICKER_COLUMNS: string[][] = (() => {
  const all = LAYER_COLORS.map((c, i) => ({ c, l: EYE[i][0], chroma: Math.hypot(EYE[i][1], EYE[i][2]), hue: (Math.atan2(EYE[i][2], EYE[i][1]) + 2 * Math.PI) % (2 * Math.PI) }));
  const byChroma = [...all].sort((a, b) => b.chroma - a.chroma);
  const row = [...byChroma.slice(0, 90).sort((a, b) => a.hue - b.hue), ...byChroma.slice(90)];
  return Array.from({ length: 10 }, (_, k) => row.slice(k * 10, k * 10 + 10).sort((a, b) => b.l - a.l).map((x) => x.c));
})();

/** The layer (other than `exceptId`) that already has color `c`, if any. */
export function layerWithColor(layers: Layer[], c: string, exceptId?: string): Layer | undefined {
  const n = normColor(c);
  return layers.find((l) => l.id !== exceptId && normColor(l.color) === n);
}

function hslHex(h: number, s: number, l: number): string {
  const f = (k: number) => {
    const a = s * Math.min(l, 1 - l);
    const v = l - a * Math.max(-1, Math.min((k + h / 30) % 12 - 3, 9 - ((k + h / 30) % 12), 1));
    return Math.round(v * 255).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** A color no layer in `layers` has: `preferred` if it's free, else the one of PiLight's that looks least like any in use,
 * else (all hundred taken) a generated one. */
export function freeLayerColor(layers: Layer[], preferred?: string): string {
  const used = new Set(layers.map((l) => normColor(l.color)));
  if (preferred && !used.has(normColor(preferred))) return preferred;
  const eyes = [...used].map(eyeColor);
  let pick = "", best = -1;
  LAYER_COLORS.forEach((c, i) => {
    if (used.has(c)) return;
    const d = eyes.reduce((m, e) => Math.min(m, apart(e, EYE[i])), 9);
    // the earlier one, when it's as good
    if (d > best + 1e-9) { best = d; pick = c; }
  });
  if (pick) return pick;
  for (let i = 0; ; i++) {
    const c = hslHex((i * 137.508) % 360, 0.75, 0.35 + ((i * 7) % 4) * 0.1);
    if (!used.has(c)) return c;
  }
}

/** The layers with any repeated color changed to a free one (the first layer with a color keeps
 * it, so a layer just added is the one that changes). The same array back when nothing repeats. */
export function uniqueLayerColors(layers: Layer[]): Layer[] {
  const seen = new Set<string>();
  let dup = false;
  for (const l of layers) {
    const n = normColor(l.color);
    if (seen.has(n)) { dup = true; break; }
    seen.add(n);
  }
  if (!dup) return layers;
  const out: Layer[] = [];
  for (const l of layers) {
    out.push(layerWithColor(out, l.color) ? { ...l, color: freeLayerColor([...out, ...layers]) } : l);
  }
  return out;
}

/** The design with its layers' colors made unique (the same doc back when they already are). */
export function withUniqueColors(doc: Doc): Doc {
  const layers = uniqueLayerColors(doc.layers);
  return layers === doc.layers ? doc : { ...doc, layers };
}
