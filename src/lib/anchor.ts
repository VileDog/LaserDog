// The Position & Size toolbar's anchor (its 3 × 3 grid): the point X / Y refer to, and that stays put when
// resizing (fields or handles) and turning (the Rotate field, the rotate handle, Rotate 90°; since 2026-12-08). Each item keeps its own (`Item.anchor`, saved in the
// project); the last one picked is the default for new items and for items saved before anchors were per item,
// kept per computer in localStorage.
import type { Item } from "./types";
export type Anchor = [number, number]; // 0 / 0.5 / 1 across, 0 / 0.5 / 1 down
const ANCHOR_KEY = "pilight.anchor";

export function loadAnchor(): Anchor {
  try {
    const a = JSON.parse(localStorage.getItem(ANCHOR_KEY) ?? "null");
    if (Array.isArray(a) && a.length === 2) return [a[0], a[1]];
  } catch {
    /* default */
  }
  return [0, 0];
}

const listeners = new Set<(a: Anchor) => void>();
/** Hear about the anchor changing elsewhere (e.g. set to the centre when an image is imported). */
export function onAnchor(f: (a: Anchor) => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

export function saveAnchor(a: Anchor) {
  try { localStorage.setItem(ANCHOR_KEY, JSON.stringify(a)); } catch { /* fine */ }
  listeners.forEach((f) => f(a));
}

// the lock between Width and Height: closed, the fields and the resize handles keep the proportions. Remembered per
// computer; it starts closed
const LOCK_KEY = "pilight.sizeLock";
export function loadSizeLock(): boolean {
  try { return localStorage.getItem(LOCK_KEY) !== "open"; } catch { return true; }
}
export function saveSizeLock(on: boolean) {
  try { localStorage.setItem(LOCK_KEY, on ? "closed" : "open"); } catch { /* fine */ }
}

/** The items' shared anchor, or null when they differ (or there are none). */
export function anchorOf(items: Item[], fallback: Anchor = loadAnchor()): Anchor | null {
  let a: Anchor | null = null;
  for (const it of items) {
    const b = it.anchor ?? fallback;
    if (a && (a[0] !== b[0] || a[1] !== b[1])) return null;
    a = b;
  }
  return a;
}

/** Along one axis, the coordinate that stays put while dragging a handle on the `lo` (left / top) or `hi`
 *  (right / bottom) side of a box from lo to hi: the anchor, unless the anchor sits on the side being dragged,
 *  then the opposite side (a top-left anchor still lets the top-left handle resize). */
export function fixedAlong(lo: number, hi: number, frac: number, dragging: "lo" | "hi"): number {
  if (dragging === "hi") return frac < 1 ? lo + (hi - lo) * frac : lo;
  return frac > 0 ? lo + (hi - lo) * frac : hi;
}

/** The anchor's point on box `b` for these items (their shared anchor, else the default): what rotation turns
 *  about (the user, 2026-12-08: not the middle). */
export function anchorPoint(items: Item[], b: { minX: number; minY: number; maxX: number; maxY: number }): { x: number; y: number } {
  const a = anchorOf(items) ?? loadAnchor();
  return { x: b.minX + (b.maxX - b.minX) * a[0], y: b.minY + (b.maxY - b.minY) * a[1] };
}

/**
 * Dragging resize handle `h` (0 tl, 1 t, 2 tr, 3 r, 4 br, 5 b, 6 bl, 7 l) of box `b` to `p`: how much to scale and
 * about which point. What stays put is the anchor, or the opposite side when the anchor is on the side being
 * dragged (`fixedAlong`). Without `keep` it stretches freely; `keep` (the toolbar's lock closed, or Shift held) keeps
 * the proportions: from a corner the larger change wins; from a side the other way scales
 * by as much, about its middle (or the anchor's line, if that's the center or the far side).
 */
export function resizeBy(b: { minX: number; minY: number; maxX: number; maxY: number }, h: number, anchor: [number, number], p: { x: number; y: number }, keep: boolean) {
  const left = [0, 6, 7].includes(h), right = [2, 3, 4].includes(h);
  const top = [0, 1, 2].includes(h), bottom = [4, 5, 6].includes(h);
  const ax = fixedAlong(b.minX, b.maxX, anchor[0], left ? "lo" : "hi");
  const ay = fixedAlong(b.minY, b.maxY, anchor[1], top ? "lo" : "hi");
  const hx = left ? b.minX : b.maxX, hy = top ? b.minY : b.maxY; // the dragged edges
  const rx = hx - ax || 1, ry = hy - ay || 1;
  let sx = left || right ? (p.x - ax) / rx : 1;
  let sy = top || bottom ? (p.y - ay) / ry : 1;
  let ox = ax, oy = ay;
  if (keep) {
    if (h % 2 === 0) { const k = Math.max(sx, sy); sx = k; sy = k; }
    else if (left || right) { sy = sx; oy = b.minY + (b.maxY - b.minY) * (anchor[1] || 0.5); }
    else { sx = sy; ox = b.minX + (b.maxX - b.minX) * (anchor[0] || 0.5); }
  }
  return { sx: Math.max(sx, 0.01), sy: Math.max(sy, 0.01), ox, oy };
}
