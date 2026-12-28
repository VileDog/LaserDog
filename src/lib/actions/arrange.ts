// Arranging and design tools: clipboard, align, flip, rotate, trace, groups, weld / offset, arrays, shapes.
import { t as tr } from "../i18n";
import { workArea } from "../workArea";
import { fmtLen } from "../units";
import { api } from "../api";
import { t } from "../i18n";
import { imageToWorld, itemBox, mapItem, rotateAbout, translate, unionBox, shapePaths } from "../geom";
import { selectionFrame } from "../selectionFrame";
import { addItems, commit, finishEdit, getState, layerFor, newId, selectedItems, setState, toast, updateItems } from "../store";
import { isPathText } from "../pathText";
import { takeTextOffPath } from "./text";
import { alongPathPlacements, type AlongPath } from "../textPath";
import type { ImageItem, Item, Layer, Path, ShapeSpec, VectorItem } from "../types";
import { autoGroupId, freshGroups, isIn, noGroups, objectsOf, pathTo, popGroup, pushGroup, takeOut, unitOf } from "../groups";
import { imageCache } from "./importing";

// ---------------------------------------------------------------- arrange

export function deleteSelection() {
  const sel = new Set(getState().selection);
  if (!sel.size) return;
  // the path of a text, put out to be edited: without it the text is straight again
  const onIt = getState().doc.items.find((i) => isPathText(i) && !!i.text.onPath.shown && sel.has(i.text.onPath.shown));
  if (onIt) return void takeTextOffPath(onIt.id, false);
  commit({ ...getState().doc, items: getState().doc.items.filter((i) => !sel.has(i.id)) }, { selection: [] });
}

function cloneWithNewGroups(items: Item[], dx: number, dy: number): Item[] {
  return freshGroups(items.map((it) => ({ ...translate(structuredClone(takeOut(it)), dx, dy), id: newId() }) as Item));
}

export function duplicateSelection() {
  const items = cloneWithNewGroups(selectedItems(), 5, 5);
  if (items.length) addItems(items);
}

let clipboard: Item[] = [];
/** Is there anything to paste? (for menus) */
export const pasteHasContent = () => clipboard.length > 0;

/** Put the selected objects on another layer. */
/** Pictures belong on Image layers; shapes and text on any other kind. */
export const fitsLayer = (it: Item, l: Layer) => (it.kind === "image") === (l.mode === "image");

/** Move the selected objects that suit the layer onto it (others stay put). */
export function moveSelectionToLayer(layerId: string) {
  const st = getState();
  const l = st.doc.layers.find((x) => x.id === layerId);
  if (!l) return;
  const ids = new Set(st.doc.items.filter((it) => st.selection.includes(it.id) && fitsLayer(it, l)).map((it) => it.id));
  if (!ids.size) return;
  commit({ ...st.doc, items: st.doc.items.map((it) => (ids.has(it.id) ? { ...it, layerId } : it)) }, { activeLayerId: layerId });
}
export function copySelection() {
  clipboard = selectedItems().map((i) => structuredClone(takeOut(i)));
}
export function cutSelection() {
  copySelection();
  deleteSelection();
}
export function pasteClipboard() {
  if (!clipboard.length) return;
  const items = cloneWithNewGroups(clipboard, 10, 10);
  clipboard = items.map((i) => structuredClone(i));
  addItems(items);
}

export function align(how: string) {
  const items = selectedItems();
  const m = getState().machine;
  if (!items.length) return;
  const all = unionBox(items)!;
  const objects = objectsOf(items);
  // centers line up on the first object selected, which stays where it is (PiLight#183); edges on the whole selection's
  const first = objects.find((o) => o.some((it) => it.id === getState().selection[0])) ?? objects[0];
  const target = how === "centerBed" && m ? { minX: 0, minY: 0, maxX: workArea(m).w, maxY: workArea(m).h }
    : how === "alignCenter" || how === "alignHCenter" || how === "alignVCenter" ? unionBox(first)! : all;
  // a group moves as one object, by its own outline: nothing inside it is aligned on its own
  const delta = new Map<string, [number, number]>();
  for (const obj of objects) {
    const b = how === "centerBed" ? all : unionBox(obj)!;
    let dx = 0, dy = 0;
    if (how === "alignLeft") dx = target.minX - b.minX;
    if (how === "alignRight") dx = target.maxX - b.maxX;
    if (how === "alignHCenter" || how === "alignCenter" || how === "centerBed") dx = (target.minX + target.maxX) / 2 - (b.minX + b.maxX) / 2;
    if (how === "alignTop") dy = target.minY - b.minY;
    if (how === "alignBottom") dy = target.maxY - b.maxY;
    if (how === "alignVCenter" || how === "alignCenter" || how === "centerBed") dy = (target.minY + target.maxY) / 2 - (b.minY + b.maxY) / 2;
    for (const it of obj) delta.set(it.id, [dx, dy]);
  }
  const moved = getState().doc.items.map((it) => {
    const d = delta.get(it.id);
    return d ? translate(it, d[0], d[1]) : it;
  });
  commit({ ...getState().doc, items: moved });
}

/** Move the selection (as one block) so its point at (fx, fy) — 0 / 0.5 / 1 across and down — lands on the
 *  same point of the work area; null keeps that axis where it is (Move to Left keeps the height). */
export function moveSelectionTo(fx: number | null, fy: number | null) {
  const items = selectedItems();
  const m = getState().machine;
  const b = unionBox(items);
  if (!b || !m) return;
  // Align edges to the bed's axes, and centers to the target on the frame.
  const center = fx === 0.5 || fy === 0.5 ? selectionFrame(items)?.center : null;
  const dx = fx === null ? 0 : fx * workArea(m).w - (fx === 0.5 && center ? center.x : b.minX + fx * (b.maxX - b.minX));
  const dy = fy === null ? 0 : fy * workArea(m).h - (fy === 0.5 && center ? center.y : b.minY + fy * (b.maxY - b.minY));
  updateItems(items.map((i) => i.id), (it) => translate(it, dx, dy));
}

/** Move the selection's center to where the laser head is (known once connected). */
export function moveSelectionToLaser() {
  const s = getState();
  const frame = selectionFrame(selectedItems());
  if (!frame) return;
  if (!s.connected || !s.status?.hasPos) return toast(tr("Connect to the laser first, so LaserDog knows where the head is."), "error");
  const dx = s.status.x - frame.center.x, dy = s.status.y - frame.center.y;
  updateItems(s.selection, (it) => translate(it, dx, dy));
}

export function flip(horizontal: boolean) {
  const items = selectedItems();
  const b = unionBox(items);
  if (!b) return;
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  updateItems(items.map((i) => i.id), (it) =>
    mapItem(it, (p) => (horizontal ? { x: 2 * cx - p.x, y: p.y } : { x: p.x, y: 2 * cy - p.y })),
  );
}

export function rotateSelection(deg: number) {
  const items = selectedItems();
  const frame = selectionFrame(items);
  if (!frame) return;
  const c = frame.center;
  updateItems(items.map((i) => i.id), (it) => rotateAbout(it, c.x, c.y, deg));
}

/** `simple`: smooth, with few nodes; else as exact as the picture tells. */
export async function traceSelection(simple = true, centerline = false) {
  const st = getState();
  const imgs = selectedItems().filter((i): i is ImageItem => i.kind === "image");
  if (!imgs.length) return toast(tr("Select a bitmap image to trace."), "error");
  const raws: Path[][] = [];
  for (const im of imgs) {
    // centerline: one line down the middle of each stroke (branches under 1 mm are dropped)
    let raw = centerline
      ? await api.traceCenterline(im.imageId, im.x, im.y, im.w, im.h, 0.5, 1)
      : await api.traceImage(im.imageId, im.x, im.y, im.w, im.h, !simple);
    if (centerline) {
      // tolerance ≈ one source pixel, so curves follow the picture but not its staircase
      const info = imageCache.get(im.imageId)?.el;
      const px = info?.naturalWidth ? im.w / info.naturalWidth : 0.1;
      raw = await api.fitCurves(raw, Math.min(0.25, Math.max(0.02, px)), 50);
    }
    raws.push(raw);
  }
  const made: Item[] = [];
  const trace = (im: ImageItem, raw: Path[]) => {
    // the tracer works in the unrotated picture; place outlines where the image actually is
    const toWorld = imageToWorld(im);
    const traced: Item = { kind: "vector", id: newId(), layerId: layerFor("line"), name: `${centerline ? "Centerline" : "Trace"} of ${im.name}`, paths: raw };
    made.push(im.rotation || im.flipX || im.flipY ? mapItem(traced, toWorld) : traced);
  };
  if (!finishEdit(st, imgs, () => { imgs.forEach((im, i) => trace(im, raws[i])); addItems(made); })) return;
  const n = made.reduce((t, m) => t + (m.kind === "vector" ? m.paths.length : 0), 0);
  toast(centerline ? tr("Traced {n} center lines — put them on a line layer to engrave each stroke once.", { n: String(n) }) : tr("Traced {n} outlines", { n: String(n) }));
}

// ---------------------------------------------------------------- design tools

/** Expand a set of ids to include every member of any group they belong to. */
export function withGroups(ids: string[], items = getState().doc.items, inside = getState().inGroup): string[] {
  const want = new Set(ids);
  const groups = new Set(items.filter((i) => want.has(i.id)).map((i) => unitOf(i, inside)));
  groups.delete(undefined);
  return items.filter((i) => want.has(i.id) || groups.has(unitOf(i, inside))).map((i) => i.id);
}

/** The one group that's selected, and nothing else; null otherwise. */
export function selectedGroup(): string | null {
  const objs = objectsOf(selectedItems());
  return (objs.length === 1 && unitOf(objs[0][0])) || null;
}

/** Edit inside a group: its parts are picked and changed one by one. `part`: what was double-clicked, to select. */
export function enterGroup(gid = selectedGroup(), part?: string) {
  if (!gid) return toast(t("Select one group to enter it."));
  setState({ inGroup: gid, selection: part ? withGroups([part], getState().doc.items, gid) : [], nodeSel: [], tool: "select", view: "design" });
}

/** Back out of the group being edited, one level, with that group selected. */
export function exitGroup() {
  const { inGroup: gid, doc } = getState();
  if (!gid) return toast(t("You aren't editing inside a group."));
  setState({ inGroup: pathTo(doc.items, gid).at(-2) ?? null, selection: doc.items.filter((i) => isIn(i, gid)).map((i) => i.id), nodeSel: [], tool: "select", textEditId: null });
}

export function groupSelection() {
  const sel = getState().selection;
  // a group counts as one object: grouping a lone group again would only wrap it
  if (objectsOf(selectedItems()).length < 2) return toast(tr("Select two or more objects to group."));
  const gid = newId("g");
  updateItems(sel, (it) => pushGroup(it, gid));
}

export function ungroupSelection() {
  const sel = getState().selection;
  // one level at a time: a group inside the group comes back as a group
  updateItems(sel, (it) => popGroup(it));
}

export function distribute(horizontal: boolean) {
  // a group is one object, spaced by its own outline
  const objs = objectsOf(selectedItems());
  if (objs.length < 3) return toast(tr("Select three or more objects to distribute."));
  const boxes = objs.map((obj) => ({ obj, b: unionBox(obj)! }));
  const key = (b: ReturnType<typeof itemBox>) => (horizontal ? (b.minX + b.maxX) / 2 : (b.minY + b.maxY) / 2);
  boxes.sort((a, c) => key(a.b) - key(c.b));
  const first = key(boxes[0].b), last = key(boxes[boxes.length - 1].b);
  const step = (last - first) / (boxes.length - 1);
  const moves = new Map(boxes.flatMap(({ obj, b }, i) => obj.map((it) => [it.id, first + i * step - key(b)] as const)));
  commit({
    ...getState().doc,
    items: getState().doc.items.map((it) => {
      const d = moves.get(it.id);
      return d == null ? it : translate(it, horizontal ? d : 0, horizontal ? 0 : d);
    }),
  });
}

const OP_NAMES = { union: "Weld", subtract: "Subtract", intersect: "Intersect", exclude: "Exclude" } as const;

let boolSeq = 0;
/** Work out a Weld / Subtract / Intersect / Exclude result for the selection and show it, without changing anything. */
export async function previewBoolean(op: keyof typeof OP_NAMES) {
  const seq = ++boolSeq;
  const s = getState();
  const items = s.selection.map((id) => s.doc.items.find((i) => i.id === id)).filter((i): i is VectorItem => i?.kind === "vector");
  if (items.length < 2) return setState({ boolPreview: null });
  try {
    const paths = await api.booleanOp(items.map((i) => i.paths), op);
    if (seq === boolSeq) setState({ boolPreview: { ids: items.map((i) => i.id), paths } });
  } catch {
    if (seq === boolSeq) setState({ boolPreview: null });
  }
}
export function clearBooleanPreview() {
  boolSeq++;
  if (getState().boolPreview) setState({ boolPreview: null });
}

export async function booleanSelection(op: keyof typeof OP_NAMES) {
  clearBooleanPreview();
  const s = getState();
  // keep click order so "subtract" removes later picks from the first one
  const items = s.selection.map((id) => s.doc.items.find((i) => i.id === id)).filter((i): i is VectorItem => i?.kind === "vector");
  if (items.length < 2) return toast(tr("{v} needs two or more closed vector shapes selected.", { v: String(OP_NAMES[op]) }));
  try {
    const paths = await api.booleanOp(items.map((i) => i.paths), op);
    if (!paths.length) return toast(tr("The result is empty — the shapes don't overlap that way."), "error");
    const it: VectorItem = { kind: "vector", id: newId(), layerId: items[0].layerId, name: `${OP_NAMES[op]} result`, paths };
    const remove = new Set(items.map((i) => i.id));
    finishEdit(s, items, () => {
      const doc = getState().doc;
      commit({ ...doc, items: [...doc.items.filter((i) => !remove.has(i.id)), it] }, { selection: [it.id] });
    });
  } catch (e) {
    toast(String(e), "error");
  }
}

/** What the Offset form asks for (OffsetDialog.tsx). */
export interface Offset {
  /** mm */
  distance: number;
  direction: "out" | "in" | "both";
  corners: "round" | "bevel" | "sharp";
  /** leave out holes and objects inside others */
  outerOnly: boolean;
  keep: boolean;
}

const runOffset = (items: VectorItem[], o: Offset) =>
  api.offsetItems(items.map((i) => i.paths), { distance: o.distance, outward: o.direction !== "in", inward: o.direction !== "out", corners: o.corners, outerOnly: o.outerOnly });

/** Show what Offset would make, without changing anything; says what came of it (null: overtaken by a newer one). */
export async function previewOffset(o: Offset): Promise<{ out: boolean; in: boolean; hasInner: boolean } | null> {
  const seq = ++boolSeq;
  const items = selectedItems().filter((i): i is VectorItem => i.kind === "vector");
  const r = items.length ? await runOffset(items, o).catch(() => null) : null;
  if (seq !== boolSeq) return null;
  const paths = r ? r.items.flatMap((i) => [...i.outward, ...i.inward]) : [];
  // the originals fade only where they'd go
  setState({ boolPreview: paths.length ? { ids: items.map((i) => i.id), paths, lines: true, keep: o.keep } : null });
  return r && { out: r.items.some((i) => i.outward.length), in: r.items.some((i) => i.inward.length), hasInner: r.hasInner };
}

export async function offsetSelection(o: Offset) {
  clearBooleanPreview();
  const s = getState();
  const items = selectedItems().filter((i): i is VectorItem => i.kind === "vector");
  if (!items.length) return toast(tr("Select closed vector shapes to offset."));
  try {
    const r = await runOffset(items, o);
    const by = fmtLen(o.distance, s.units);
    const made: VectorItem[] = items.flatMap((it, i) =>
      ([["outset", r.items[i].outward], ["inset", r.items[i].inward]] as const)
        .filter(([, paths]) => paths.length)
        .map(([what, paths]): VectorItem => ({ kind: "vector", id: newId(), layerId: it.layerId, name: `${it.name} ${what} ${by}`, paths })));
    if (!made.length) return toast(o.direction === "out" ? tr("Only closed shapes can be offset.") : tr("Nothing left — the inset is larger than the shape."), "error");
    const remove = o.keep ? new Set<string>() : new Set(items.map((i) => i.id));
    finishEdit(s, items, () => {
      const doc = getState().doc;
      commit({ ...doc, items: [...doc.items.filter((i) => !remove.has(i.id)), ...made] }, { selection: made.map((m) => m.id) });
    });
  } catch (e) {
    toast(String(e), "error");
  }
}

/** Give each copy of a multi-object selection its own group so copies move as units. */
function asCopy(items: Item[], f: (it: Item) => Item): Item[] {
  const copies = freshGroups(items.map((it) => ({ ...f(takeOut(it)), id: newId() }) as Item));
  // already one group (nested groups inside it are kept): leave it; several loose objects: group them
  const one = copies.length > 1 && copies.every((c) => c.groupId && c.groupId === copies[0].groupId);
  if (copies.length < 2 || one) return copies.length < 2 ? copies.map(noGroups) : copies;
  const gid = newId("g");
  return copies.map((c) => pushGroup(c, gid));
}

/** Copies for a grid array (the selection itself is the first cell). */
export function gridCopies(items: Item[], cols: number, rows: number, gapX: number, gapY: number): Item[] {
  const b = unionBox(items);
  if (!b) return [];
  const w = b.maxX - b.minX, h = b.maxY - b.minY;
  const out: Item[] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) if (r || c) out.push(...asCopy(items, (it) => translate(it, c * (w + gapX), r * (h + gapY))));
  return out;
}

export interface CircularOpts {
  count: number;
  /** center of the ring, mm */
  cx: number;
  cy: number;
  /** angle to fill, degrees: 360 = evenly round the full circle, less = an arc including both ends */
  span: number;
  clockwise: boolean;
  /** turn each copy to keep facing the center (spokes); otherwise copies keep their orientation */
  rotateCopies: boolean;
}

/** Default ring center: directly below the selection, so the original sits at 12 o'clock. */
export function defaultRingCentre(items: Item[], radius: number) {
  const b = unionBox(items)!;
  return { cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2 + radius };
}

/** Copies for a circular array (the selection itself is the first position). */
export function circularCopies(items: Item[], o: CircularOpts): Item[] {
  const b = unionBox(items);
  if (!b || o.count < 2) return [];
  const sx = (b.minX + b.maxX) / 2, sy = (b.minY + b.maxY) / 2;
  const full = o.span >= 360 - 1e-9;
  const step = (full ? 360 / o.count : o.span / (o.count - 1)) * (o.clockwise ? 1 : -1);
  const out: Item[] = [];
  for (let k = 1; k < o.count; k++) {
    const deg = step * k;
    if (o.rotateCopies) {
      out.push(...asCopy(items, (it) => rotateAbout(it, o.cx, o.cy, deg)));
    } else {
      const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      const nx = o.cx + (sx - o.cx) * c - (sy - o.cy) * s, ny = o.cy + (sx - o.cx) * s + (sy - o.cy) * c;
      out.push(...asCopy(items, (it) => translate(it, nx - sx, ny - sy)));
    }
  }
  return out;
}

/**
 * Copies along a path: the last item picked is the guide; the rest are copied
 * so their center sits on it, evenly spaced (and turned to follow it, if asked).
 */
export function pathGuide(items: Item[], selection: string[]): { guide: Path; objects: Item[] } | null {
  if (items.length < 2) return null;
  const lastId = [...selection].reverse().find((id) => items.some((i) => i.id === id));
  const g = items.find((i) => i.id === lastId);
  if (!g || g.kind !== "vector" || !g.paths.length) return null;
  const guide = g.paths.reduce((a, b) => (pathLen(b) > pathLen(a) ? b : a));
  return { guide, objects: items.filter((i) => i.id !== g.id && !(unitOf(g) && unitOf(i) === unitOf(g))) };
}
const pathLen = (p: Path) => p.pts.reduce((t, q, i) => (i ? t + Math.hypot(q.x - p.pts[i - 1].x, q.y - p.pts[i - 1].y) : 0), 0) + (p.closed && p.pts.length > 1 ? Math.hypot(p.pts[0].x - p.pts[p.pts.length - 1].x, p.pts[0].y - p.pts[p.pts.length - 1].y) : 0);

export function alongPathCopies(objects: Item[], guide: Path, o: AlongPath): Item[] {
  const b = unionBox(objects);
  if (!b) return [];
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  return alongPathPlacements(guide, o).flatMap((p) =>
    asCopy(objects, (it) => translate(p.deg ? rotateAbout(it, cx, cy, p.deg) : it, p.x - cx, p.y - cy)),
  );
}

/** Add array copies to the design and select the whole set. */
/** Add an array's copies. `group` puts them in one group (the user, 2026-12-12): "all" with the originals, which are
 *  the array's first place; "copies" without them (along a path the original stays off to the side). */
export function commitCopies(copies: Item[], group?: "all" | "copies", originals: Item[] = []) {
  if (!copies.length) return;
  const s = getState();
  let items = s.doc.items;
  const withOriginals = group === "all";
  if (group && objectsOf(withOriginals ? [...originals, ...copies] : copies).length > 1) {
    const gid = autoGroupId();
    if (withOriginals) {
      // several loose objects: one group inside, as each copy has, so Ungroup gives equal places
      const own = objectsOf(originals).length > 1 ? newId("g") : null;
      const ids = new Set(originals.map((i) => i.id));
      items = items.map((it) => (ids.has(it.id) ? pushGroup(own ? pushGroup(it, own) : it, gid) : it));
    }
    copies = copies.map((c) => pushGroup(c, gid));
  }
  commit({ ...s.doc, items: [...items, ...copies] }, { selection: [...s.selection, ...copies.map((m) => m.id)], ghosts: [] });
  toast(tr("Added {length} cop{v}.", { length: String(copies.length), v: String(copies.length === 1 ? "y" : "ies") }));
}

export function gridArray(cols: number, rows: number, gapX: number, gapY: number) {
  const items = selectedItems();
  if (!items.length) return toast(tr("Select something to array."));
  commitCopies(gridCopies(items, cols, rows, gapX, gapY));
}

export function updateShape(id: string, patch: Partial<ShapeSpec>) {
  updateItems([id], (it) => {
    if (it.kind !== "vector" || !it.shape) return it;
    const shape = { ...it.shape, ...patch };
    // one radius for all corners replaces the single ones; with another number of sides they'd be other corners
    if (patch.radius !== undefined || (patch.sides !== undefined && patch.sides !== it.shape.sides)) delete shape.radii;
    shape.radius = Math.max(0, shape.type === "rect" ? Math.min(shape.radius, shape.w / 2, shape.h / 2) : shape.radius);
    return { ...it, shape, paths: shapePaths(shape) };
  });
}
