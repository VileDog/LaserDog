// An imported drawing's colors, matched to layers: every color gets a layer of that color, and shapes of one color
// share it (the user, 2026-12-22).
import { freeLayerColor, normColor } from "./layerColors";
import type { Layer } from "./types";

/** A CSS color as `#rrggbb`; null for none, see-through, or one that can't be read. */
export function cssHex(c: string): string | null {
  const s = c.trim().toLowerCase();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(s)) return normColor(s);
  const m = s.match(/^(rgba?|color)\(\s*(srgb\s+|display-p3\s+)?([^)]*)\)$/);
  if (!m || (m[1] === "color" && !m[2])) return null;
  const v = m[3].split(/[\s,/]+/).filter(Boolean).map((x) => (x.endsWith("%") ? parseFloat(x) / 100 : parseFloat(x)));
  if (v.length < 3 || v.slice(0, 3).some((x) => !Number.isFinite(x)) || v[3] === 0) return null;
  const k = m[1] === "color" ? 255 : 1;
  return "#" + v.slice(0, 3).map((x) => Math.round(Math.max(0, Math.min(255, x * k))).toString(16).padStart(2, "0")).join("");
}

const parts = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const apart = (a: string, b: string) => { const p = parts(a), q = parts(b); return Math.max(...p.map((v, i) => Math.abs(v - q[i]))); };
/** White, or so near it that it wouldn't show on the work area. */
export const nearWhite = (c: string) => parts(c).every((v) => v >= 245);

/** A shape's one color: its fill's, else its outline's (a white fill only counts when there's nothing else). Artwork often
 *  has the same black outline round everything, and it's the fills that tell its parts apart (the user, 2026-12-22). */
export const shapeColor = (stroke: string | null, fill: string | null): string | undefined =>
  (fill && !nearWhite(fill) ? fill : stroke ?? fill) ?? undefined;

/** Most layers one drawing gets: past it, the least used colors join the nearest one that has a layer. Short of it, every
 *  color gets its own, however close: a program that makes SVGs may number its parts that way (the user, 2026-12-22). */
export const MAX_LAYERS = 100;

/**
 * The layers for shapes of these colors (undefined: a shape with none), and which each color goes on. A layer that has
 * the color already is used; else the layer being worked on takes it if it has nothing on it, keeping its settings; else
 * a new one is made. White gets a color that shows. `merged` = how many colors had to join another's layer at the limit.
 */
export function layersForColors(
  layers: Layer[], colors: (string | undefined)[], activeId: string, isEmpty: (id: string) => boolean, make: (i: number, over: Partial<Layer>) => Layer,
): { layers: Layer[]; layerOf: (c: string) => string; merged: number } {
  const count = new Map<string, number>();
  for (const c of colors) if (c) count.set(normColor(c), (count.get(normColor(c)) ?? 0) + 1);
  // the most used, if there are too many; the layers follow the order in the file
  const kept = [...count].sort((a, b) => b[1] - a[1]).slice(0, MAX_LAYERS).map(([c]) => c);
  const stands = (c: string) => kept.reduce((a, b) => (apart(b, c) < apart(a, c) ? b : a));
  const merged = count.size - kept.length;
  const usable = (l: Layer) => (l.mode === "line" || l.mode === "fill") && !l.hidden && !l.locked;
  const on = new Map<string, string>();
  for (const c of kept) {
    const l = layers.find((x) => usable(x) && normColor(x.color) === c);
    if (l) on.set(c, l.id);
  }
  let out = layers;
  for (const c of [...new Set([...count.keys()].map(stands))]) {
    if (on.has(c)) continue;
    const color = freeLayerColor(out, nearWhite(c) ? undefined : c);
    const spare = colors.every(Boolean) ? out.find((l) => l.id === activeId && usable(l) && isEmpty(l.id) && ![...on.values()].includes(l.id)) : undefined;
    if (spare) {
      out = out.map((l) => (l === spare ? { ...l, color: nearWhite(c) ? l.color : color } : l));
      on.set(c, spare.id);
    } else {
      const l = make(out.length, { color });
      out = [...out, l];
      on.set(c, l.id);
    }
  }
  return { layers: out, merged, layerOf: (c) => on.get(stands(normColor(c)))! };
}
