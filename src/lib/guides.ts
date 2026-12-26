// Guidelines on the design (PiLight#186): lines dragged out of the rulers to line things up with. They're saved with the
// page, what's drawn or moved snaps to them, and they never reach the laser (the planner doesn't know about them).
import type { Doc, Guideline } from "./types";

export const guidesOf = (doc: Pick<Doc, "guides">): Guideline[] => doc.guides ?? [];

/** The page with its guideline `i` moved to `at`, or a new one there (`i` null); `at` null takes it away. The same page
 *  when nothing changes, so there's no empty undo step. */
export function placeGuide(doc: Doc, axis: Guideline["axis"], i: number | null, at: number | null): Doc {
  const had = guidesOf(doc);
  if (i == null ? at == null || had.some((g) => g.axis === axis && Math.abs(g.at - at) < 1e-6) : had[i]?.at === at) return doc;
  const guides = i == null ? [...had, { axis, at: at! }] : had.flatMap((g, k) => (k !== i ? [g] : at == null ? [] : [{ axis, at }]));
  return { ...doc, guides: guides.length ? guides : undefined };
}

/** The nearest guideline within `tol` mm of a point (its place in the list), or null. */
export function guideNear(doc: Pick<Doc, "guides">, p: { x: number; y: number }, tol: number): number | null {
  let best: { i: number; d: number } | null = null;
  guidesOf(doc).forEach((g, i) => {
    const d = Math.abs(p[g.axis] - g.at);
    if (d <= tol && (!best || d < best.d)) best = { i, d };
  });
  return (best as { i: number } | null)?.i ?? null;
}

/** Which ruler a screen point is on: the numbers left of the work area give an upright guideline ("x"), the ones under it
 *  a level one ("y"). `a`, `z`: the work area's top-left and bottom-right corners on screen. */
export function rulerAt(px: { x: number; y: number }, a: { x: number; y: number }, z: { x: number; y: number }): Guideline["axis"] | null {
  if (px.x >= a.x - 30 && px.x <= a.x - 3 && px.y >= a.y && px.y <= z.y) return "x";
  if (px.y >= z.y + 3 && px.y <= z.y + 18 && px.x >= a.x && px.x <= z.x) return "y";
  return null;
}
