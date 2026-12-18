// Where nesting puts the packed parts, and those that didn't fit: beside the work area, where nothing is sent to the laser (Rust
// `plan::in_work_area`). Pure, so test-edits can check it.
import type { BBox } from "./types";

/** Space kept between the work area and the parked parts, and at least this between them (mm) */
export const PARK_GAP = 10;

/**
 * How far to move each part (by its box) to line them up off the work area, in columns at its right, top to bottom. On a
 * rotary that's past the object's end, where the laser can't reach. `others` are the objects staying put: parts go past
 * those already there.
 */
export function parkParts(parts: BBox[], area: { w: number; h: number }, others: BBox[], spacing: number): { dx: number; dy: number }[] {
  const gap = Math.max(PARK_GAP / 2, spacing);
  let x = others.reduce((m, b) => Math.max(m, b.maxX), area.w) + PARK_GAP;
  let y = 0, wide = 0;
  return parts.map((b) => {
    const w = b.maxX - b.minX, h = b.maxY - b.minY;
    if (y > 0 && y + h > area.h) { x += wide + gap; y = 0; wide = 0; }
    const dx = x - b.minX, dy = y - b.minY;
    y += h + gap;
    wide = Math.max(wide, w);
    return { dx, dy };
  });
}

/** How far to move the packed rectangle so it sits where the parts were (middle on middle), kept inside the work area and at
 *  least `margin` from its edges (the page margin). */
export function placeBox(packed: BBox, before: BBox, area: { w: number; h: number }, margin = 0): { dx: number; dy: number } {
  const along = (p0: number, p1: number, b0: number, b1: number, room: number) =>
    Math.max(margin, Math.min(room - margin - (p1 - p0), (b0 + b1) / 2 - (p1 - p0) / 2)) - p0;
  return { dx: along(packed.minX, packed.maxX, before.minX, before.maxX, area.w), dy: along(packed.minY, packed.maxY, before.minY, before.maxY, area.h) };
}

/**
 * Where the canvas draws the `n` pages nesting would add: beside this one and below, in rows about as wide as the canvas
 * usually is, clear of what lies beside this page's work area (`right`: how far it goes). `w`, `h`: the room all take.
 */
export function sheetPlaces(n: number, area: { w: number; h: number }, right: number): { at: { x: number; y: number }[]; w: number; h: number } {
  const gap = Math.max(area.w, area.h) * 0.1;
  const cols = Math.max(2, Math.round(Math.sqrt(((n + 1) * 1.4 * area.h) / area.w)));
  const next = Math.max(area.w, right) + gap;
  const at = Array.from({ length: n }, (_, i) => {
    const c = (i + 1) % cols, r = Math.floor((i + 1) / cols);
    return { x: c ? next + (c - 1) * (area.w + gap) : 0, y: r * (area.h + gap) };
  });
  return { at, w: Math.max(...at.map((p) => p.x)) + area.w, h: Math.max(...at.map((p) => p.y)) + area.h };
}
