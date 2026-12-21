// What a scroll over the design or the job preview does (the user, 2026-12-21: a mouse wheel zooms, as in every other
// design program). Pure, so scripts/test-edits.ts checks it.

/** Preferences ▸ Mouse wheel: "auto" zooms with a mouse wheel and pans with a trackpad; the others do one always. */
export type WheelMode = "auto" | "pan" | "zoom";

export interface WheelIn {
  deltaX: number;
  deltaY: number;
  /** 0 pixels, 1 lines (a mouse wheel in some browsers), 2 pages */
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  /** non-standard, but WebKit and Chromium set it: ±120 for each click of a mouse wheel */
  wheelDeltaY?: number;
}

/** A mouse wheel's clicks (not a trackpad's smooth scrolling): how many, or 0 for a trackpad. */
export function wheelClicks(e: WheelIn): number {
  if (e.deltaX !== 0 || e.deltaY === 0) return 0;
  if (e.deltaMode === 1) return Math.max(1, Math.round(Math.abs(e.deltaY) / 3));
  if (e.deltaMode === 2) return 1;
  const w = e.wheelDeltaY ?? 0;
  if (w !== 0 && w % 120 === 0) return Math.abs(w) / 120;
  return 0;
}

/** Zoom by `zoom` (above 1: in) about the pointer, or pan by `pan` screen pixels. */
export function wheelAction(e: WheelIn, mode: WheelMode, invert: boolean): { zoom: number } | { pan: [number, number] } {
  const clicks = wheelClicks(e);
  // Ctrl + a mouse wheel scrolls up and down (the user, 2026-12-21), as Shift + the wheel goes sideways
  if (e.ctrlKey && clicks > 0) return { pan: [e.deltaX, e.deltaY] };
  // a trackpad pinch comes as Ctrl + smooth scrolling: always a zoom, and never inverted
  const pinch = e.ctrlKey;
  const plainZooms = mode === "zoom" || (mode === "auto" && clicks > 0);
  if (pinch || (e.metaKey ? !plainZooms : plainZooms)) {
    const dir = invert && !pinch ? -1 : 1;
    // a click of the wheel is a steady step; smooth scrolling follows the fingers
    if (clicks > 0) return { zoom: Math.pow(1.2, clicks * Math.sign(-e.deltaY) * dir) };
    return { zoom: Math.exp(-e.deltaY * 0.01 * dir) };
  }
  return { pan: [e.deltaX, e.deltaY] };
}
