import { anchorPoint } from "./anchor";
import { addPt, emptyBox, frameAngle, imageCorners, rotateAbout, scaleAbout, unionBox } from "./geom";
import type { BBox, Item, Pt } from "./types";

/** The box is in the selection's axes, in mm. Its center and resize anchor are in bed coordinates. */
export type SelectionFrame = { box: BBox; angle: number; center: Pt; resizeAnchor: Pt; nodeKeys?: string[] };

export function turnPoint(p: Pt, angle: number): Pt {
  if (!angle) return p;
  const r = angle * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return { x: c * p.x - s * p.y, y: s * p.x + c * p.y };
}

/** Unwrap the pointer continuously across ±180°. Otherwise a step that
 *  doesn't divide 360 would jump to a different sequence at the seam. */
export function continuousTurn(start: number, current: number, previous: number) {
  const deg = (current - start) * 180 / Math.PI;
  return deg + 360 * Math.round((previous - deg) / 360);
}

export function snapTurn(degrees: number, step: number) {
  const steps = Math.round(Math.abs(degrees) / step);
  return Math.sign(degrees) * Math.round(steps * step * 1000) / 1000;
}

export function selectionFrame(items: Item[]): SelectionFrame | null {
  if (!items.length) return null;
  // A mixed selection needs a stable reference too. Document order doesn't
  // change as the group turns, even when its parts have different headings.
  const angle = frameAngle(items[0]);
  const box = angle ? emptyBox() : unionBox(items);
  if (!box) return null;
  if (angle) {
    const r = -angle * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    const include = (p: Pt) => addPt(box, { x: c * p.x - s * p.y, y: s * p.x + c * p.y });
    for (const it of items) {
      if (it.kind === "image") imageCorners(it).forEach(include);
      else for (const p of it.paths) p.pts.forEach(include);
    }
    if (box.minX > box.maxX) return null;
  }
  return frameFromBox(items, box, angle);
}

export function frameFromBox(items: Item[], box: BBox, angle: number): SelectionFrame {
  const center = turnPoint({ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }, angle);
  return { angle, box, center, resizeAnchor: turnPoint(anchorPoint(items, box), angle) };
}

/** While turning, carry the initial frame with the pointer. No refit on mousemove. */
export function turnFrame(frame: SelectionFrame, deg: number): SelectionFrame {
  const { center, resizeAnchor, box } = frame;
  const offset = turnPoint({ x: resizeAnchor.x - center.x, y: resizeAnchor.y - center.y }, deg);
  const angle = frame.angle + deg;
  const a = turnPoint(center, -frame.angle), b = turnPoint(center, -angle);
  const dx = b.x - a.x, dy = b.y - a.y;
  return {
    ...frame, angle, center, resizeAnchor: { x: center.x + offset.x, y: center.y + offset.y },
    box: { minX: box.minX + dx, maxX: box.maxX + dx, minY: box.minY + dy, maxY: box.maxY + dy },
  };
}

export function insideFrame(f: SelectionFrame, p: Pt) {
  const q = turnPoint(p, -f.angle), b = f.box;
  return q.x >= b.minX && q.x <= b.maxX && q.y >= b.minY && q.y <= b.maxY;
}

/** Point transforms for editing anchors without transforming the whole item. */
export function rotatePoints(center: Pt, degrees: number) {
  const r = degrees * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return (p: Pt) => {
    const x = p.x - center.x, y = p.y - center.y;
    return { x: center.x + c * x - s * y, y: center.y + s * x + c * y };
  };
}

export function scalePoints(angle: number, ox: number, oy: number, sx: number, sy: number) {
  return (p: Pt) => {
    const local = turnPoint(p, -angle);
    return turnPoint({ x: ox + sx * (local.x - ox), y: oy + sy * (local.y - oy) }, angle);
  };
}

export function scaleInFrame(it: Item, angle: number, ox: number, oy: number, sx: number, sy: number) {
  if (!angle) return scaleAbout(it, ox, oy, sx, sy);
  const { x, y } = turnPoint({ x: ox, y: oy }, angle);
  if (sx === sy) return scaleAbout(it, x, y, sx, sy);
  const upright = rotateAbout(it, x, y, -angle);
  return rotateAbout(scaleAbout(upright, x, y, sx, sy), x, y, angle);
}

export const TURN = 8, MOVE_CENTER = 9;
export const handleSize = 7;

/** Canvas controls in frame-local CSS pixels, with the center at (0, 0). */
export function frameControls(frame: SelectionFrame, scale: number) {
  const b = frame.box;
  const w = (b.maxX - b.minX) * scale / 2, h = (b.maxY - b.minY) * scale / 2;
  const corners = [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }];
  // Leave the center target accessible even for lines and tiny objects.
  // Nodes at the extremes still need their own click targets.
  const gap = frame.nodeKeys ? 12 : handleSize / 2;
  const x = Math.max(13, w + gap), y = Math.max(13, h + gap);
  const resize = [
    { x: -x, y: -y }, { x: 0, y: -y }, { x, y: -y }, { x, y: 0 },
    { x, y }, { x: 0, y }, { x: -x, y }, { x: -x, y: 0 },
  ];
  const rotate = corners.map(p => ({ x: p.x * (x + 14), y: p.y * (y + 14) }));
  return { w, h, resize, rotate };
}

export function frameHit(frame: SelectionFrame, scale: number, offsetPx: Pt) {
  const p = turnPoint(offsetPx, -frame.angle);
  const { resize, rotate } = frameControls(frame, scale);
  if (Math.hypot(p.x, p.y) <= 7) return MOVE_CENTER;
  if (rotate.some(q => Math.hypot(q.x - p.x, q.y - p.y) <= 10)) return TURN;
  let hit = -1, nearest = handleSize;
  resize.forEach((q, i) => {
    const d = Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y));
    if (d <= nearest) { hit = i; nearest = d; }
  });
  return hit;
}
