// Shape clean-up: break apart, combine, convert to path or to a picture, image masks, join / dedupe, nesting.
import { t } from "../i18n";
import { workArea } from "../workArea";
import { parkParts, placeBox } from "../parkParts";
import { zoomBus } from "./menu";
import { fmtLen } from "../units";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type NestOptions, type NestPlacement } from "../api";
import { breakApartGroups, imageCorners, itemBox, rotateAbout, translate, unionBox } from "../geom";
import { commit, finishEdit, getState, layerFor, newId, pickable, selectedItems, setState, toast, updateItems } from "../store";
import { getPrefs } from "../prefs";
import { cacheImage } from "./importing";
import type { BBox, ImageItem, Item, Path, VectorItem } from "../types";
import { autoGroupId, openAutoGroup, pushGroup } from "../groups";
import { withGroups } from "./arrange";

// ---------------------------------------------------------------- break apart / combine / convert

/** A vector item as plain paths: text, barcode and shape settings dropped. */
export const plain = (it: VectorItem): VectorItem => {
  const { shape: _s, text: _t, barcode: _b, ...rest } = it;
  return rest;
};

/** Split each selected object into one object per outline (holes stay with their outline). */
export function breakApart() {
  const st = getState();
  const sel = new Set(st.selection);
  const made: VectorItem[] = [];
  let split = 0;
  const items = st.doc.items.flatMap((it) => {
    if (!sel.has(it.id) || it.kind !== "vector") return [it];
    const groups = breakApartGroups(it.paths);
    if (groups.length < 2) return [it];
    split++;
    const parts = groups.map((paths, k) => ({ ...plain(it), id: newId(), name: `${it.name} ${k + 1}`, paths, groupId: undefined, innerGroups: undefined }));
    made.push(...parts);
    return parts;
  });
  if (!split) return toast(t("Nothing to break apart — each selected object is a single outline."));
  commit({ ...st.doc, items }, { selection: made.map((m) => m.id) });
  toast(t("Broke {split} object{s} into {length} pieces.", { split: String(split), s: String(split === 1 ? "" : "s"), length: String(made.length) }));
}

/** Merge the selected vector objects into one (on the first one's layer), so inner shapes act as holes. */
export function combineSelection() {
  const st = getState();
  const chosen = st.doc.items.filter((i): i is VectorItem => st.selection.includes(i.id) && i.kind === "vector");
  if (chosen.length < 2) return toast(t("Select two or more vector objects to combine."));
  const first = chosen[0];
  const combined: VectorItem = { ...plain(first), id: newId(), name: `${first.name} + ${chosen.length - 1}`, paths: chosen.flatMap((c) => c.paths), groupId: undefined, innerGroups: undefined };
  const ids = new Set(chosen.map((c) => c.id));
  // the combined object takes the first one's place in the stacking order
  const items = st.doc.items.flatMap((it) => (it.id === first.id ? [combined] : ids.has(it.id) ? [] : [it]));
  commit({ ...st.doc, items }, { selection: [combined.id] });
  toast(t("Combined {length} objects.", { length: String(chosen.length) }));
}

/** Text, barcodes and editable shapes become plain outlines (node-editable). */
export function convertToPath() {
  const st = getState();
  const sel = new Set(st.selection);
  let n = 0;
  const items = st.doc.items.map((it) => {
    if (!sel.has(it.id) || it.kind !== "vector" || !(it.shape || it.text || it.barcode)) return it;
    n++;
    return plain(it);
  });
  if (!n) return toast(t("The selection is already plain paths."));
  commit({ ...st.doc, items });
  toast(t("Converted {n} object{s} to paths — they can be node-edited now, but no longer edited as text / shapes.", { n: String(n), s: String(n === 1 ? "" : "s") }));
}

/**
 * Convert to Bitmap: the selected shapes and text become one picture, in the same place, on an Image
 * layer, drawn at the Preferences picture resolution. Shapes on line layers come out as outlines (one
 * beam wide), everything else filled.
 */
export async function convertToBitmap() {
  const st = getState();
  const vecs = selectedItems().filter((i): i is VectorItem => i.kind === "vector");
  if (!vecs.length) return toast(t("Select shapes or text to turn into a picture."), "error");
  const b = unionBox(vecs);
  if (!b || ![b.minX, b.minY, b.maxX, b.maxY].every(isFinite)) return;
  const pad = 0.5; // mm of white round the edge, so outlines aren't cut off
  let pxPerMm = getPrefs().imageDpi / 25.4;
  const wMm = b.maxX - b.minX + 2 * pad, hMm = b.maxY - b.minY + 2 * pad;
  pxPerMm = Math.min(pxPerMm, 8000 / wMm, 8000 / hMm); // keep the picture a sensible size
  const W = Math.max(1, Math.round(wMm * pxPerMm)), H = Math.max(1, Math.round(hMm * pxPerMm));
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d");
  if (!g) return;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, W, H);
  g.fillStyle = g.strokeStyle = "#000";
  g.lineJoin = g.lineCap = "round";
  g.lineWidth = Math.max(1, (st.machine?.spot ?? 0.1) * pxPerMm);
  const px = (x: number, y: number): [number, number] => [(x - b.minX + pad) * pxPerMm, (y - b.minY + pad) * pxPerMm];
  for (const it of vecs) {
    const outline = st.doc.layers.find((l) => l.id === it.layerId)?.mode === "line";
    const shapes = new Path2D();
    for (const p of it.paths) {
      if (p.pts.length < 2) continue;
      const one = new Path2D();
      p.pts.forEach((q, i) => (i ? one.lineTo(...px(q.x, q.y)) : one.moveTo(...px(q.x, q.y))));
      if (p.closed) one.closePath();
      if (p.closed && !outline) shapes.addPath(one);
      else g.stroke(one);
    }
    g.fill(shapes, "evenodd");
  }
  const dataUrl = c.toDataURL("image/png");
  try {
    const info = await api.importImage(dataUrl.slice(dataUrl.indexOf(",") + 1));
    await cacheImage(info.id, dataUrl);
    finishEdit(st, vecs, () => {
      const img: ImageItem = {
        kind: "image", id: newId(), layerId: layerFor("image"), name: vecs.length === 1 ? `${vecs[0].name} (picture)` : "Picture",
        imageId: info.id, x: b.minX - pad, y: b.minY - pad, w: W / pxPerMm, h: H / pxPerMm,
        brightness: 0, contrast: 0, gamma: 1, invert: false,
      };
      const gone = new Set(vecs.map((v) => v.id));
      const doc = getState().doc;
      const at = doc.items.findIndex((i) => gone.has(i.id));
      const items = doc.items.filter((i) => !gone.has(i.id));
      items.splice(Math.max(0, Math.min(at, items.length)), 0, img);
      commit({ ...doc, items }, { selection: [img.id] });
    });
  } catch (e) {
    toast(String(e), "error");
  }
}

// ---------------------------------------------------------------- image masks

/** The selected image and the closed shape(s) to mask it with, if that's what's selected. */
export function maskPair(items: Item[] = selectedItems()) {
  const imgs = items.filter((i): i is ImageItem => i.kind === "image");
  const shapes = items.filter((i): i is VectorItem => i.kind === "vector" && i.paths.some((p) => p.closed));
  if (imgs.length !== 1 || !shapes.length || imgs.length + shapes.length !== items.length) return null;
  return { image: imgs[0], shapes };
}

/** Engrave the selected photo only inside the selected shape. The shape stays — handy for cutting the piece out round the photo. */
export function maskImage() {
  const pair = maskPair();
  if (!pair) return toast(t("Select one image and the closed shape to mask it with."), "error");
  const mask = pair.shapes.flatMap((s) => s.paths.filter((p) => p.closed).map((p) => ({ closed: true, pts: p.pts.map((q) => ({ ...q })) })));
  updateItems([pair.image.id], (it) => ({ ...(it as ImageItem), mask }));
  setState({ selection: [pair.image.id] });
  toast(t("Masked — only the part inside the shape will engrave. The shape is still there if you want to cut it out."));
}

export function removeMask(id: string) {
  updateItems([id], (it) => {
    const { mask: _m, ...rest } = it as ImageItem;
    return rest as ImageItem;
  });
}

// ---------------------------------------------------------------- clean-up

/**
 * Auto-join / delete duplicates on the selected vector shapes (everything, if
 * nothing is selected, except on locked and hidden layers). Shapes are combined per layer, so lines from
 * different objects can be joined or de-duplicated against each other.
 */
export async function cleanUp(op: "join" | "dedupe", tolerance = op === "join" ? 0.1 : 0.05) {
  const st = getState();
  const ids = st.selection.length ? withGroups(st.selection, st.doc.items) : st.doc.items.filter((i) => pickable(i, st.doc)).map((i) => i.id);
  const vectors = st.doc.items.filter((i): i is VectorItem => ids.includes(i.id) && i.kind === "vector" && !i.barcode);
  if (!vectors.length) return toast(t("Select the vector shapes to clean up."), "error");
  const byLayer = new Map<string, VectorItem[]>();
  for (const v of vectors) byLayer.set(v.layerId, [...(byLayer.get(v.layerId) ?? []), v]);
  let before = 0, after = 0, openBefore = 0, openAfter = 0, dups = 0, overlap = 0;
  const replace = new Map<string, VectorItem | null>();
  try {
    for (const [layerId, items] of byLayer) {
      const [paths, r] = await api.cleanPaths(items.flatMap((i) => i.paths), op, tolerance);
      before += r.pathsBefore; after += r.pathsAfter; openBefore += r.openBefore; openAfter += r.openAfter;
      dups += r.duplicatesRemoved; overlap += r.overlapMm;
      const unchanged = op === "dedupe" && r.duplicatesRemoved === 0 && r.overlapMm === 0;
      if (unchanged || (op === "join" && r.pathsAfter === r.pathsBefore && r.openAfter === r.openBefore)) continue;
      // one shape per layer from here on (editable text / shape settings no longer apply)
      const first = items[0];
      const { shape: _s, text: _t, ...rest } = first;
      replace.set(first.id, { ...rest, layerId, paths, name: items.length > 1 ? `${first.name} (cleaned)` : first.name });
      for (const it of items.slice(1)) replace.set(it.id, null);
    }
  } catch (e) {
    return toast(t("Clean-up failed: {e}", { e: String(e) }), "error");
  }
  if (replace.size) {
    const done = finishEdit(st, vectors.filter((v) => replace.has(v.id)), () => {
      const doc = getState().doc;
      const items = doc.items.flatMap((it) => (replace.has(it.id) ? (replace.get(it.id) ? [replace.get(it.id)!] : []) : [it]));
      commit({ ...doc, items }, { selection: [...replace.entries()].filter(([, v]) => v).map(([k]) => k) });
    });
    if (!done) return;
  }
  if (op === "join") {
    toast(replace.size ? t("Joined {before} paths into {after} · open ends {openBefore} → {openAfter}{v}.", { before: String(before), after: String(after), openBefore: String(openBefore), openAfter: String(openAfter), v: String(openAfter ? (" " + t("(some don't meet within") + " ") + fmtLen(tolerance, getState().units) + ")" : "") }) : (t("Nothing to join — the ends don't meet within") + " ") + fmtLen(tolerance, getState().units) + ".");
  } else {
    toast(replace.size ? t("Removed {dups} duplicate path{s} and {overlap} of overlapping line.", { dups: String(dups), s: String(dups === 1 ? "" : "s"), overlap: String(fmtLen(overlap, getState().units)) }) : t("No duplicates or overlapping lines found."));
  }
}

// ---------------------------------------------------------------- nesting

/** Only these (the user, 2026-12-14: choices of sheet, margin and turning were "too complex"). */
export interface NestSettings {
  /** how parts may turn to make the smallest rectangle: any angle, 90° steps, or not at all */
  style: "any" | "right" | "keep";
  /** gap between parts, mm */
  margin: number;
  /** put the nested parts in one group */
  group: boolean;
  /** pack into the whole work area, or a piece of material this size (the user, 2026-12-15) */
  into: "area" | "piece";
  /** the piece of material, mm */
  pieceW: number;
  pieceH: number;
}

const NEST_KEY = "pilight.nesting";
export function nestSettings(): NestSettings {
  const d: NestSettings = { style: "any", margin: 2, group: true, into: "area", pieceW: 300, pieceH: 300 };
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(NEST_KEY) ?? "{}") };
  } catch {
    return d;
  }
}
export function saveNestSettings(s: NestSettings) {
  try {
    localStorage.setItem(NEST_KEY, JSON.stringify(s));
  } catch {
    /* settings just won't be remembered */
  }
}

/**
 * Pack the selected parts (everything, if nothing is selected, except on locked and hidden layers) into the smallest rectangle, which stays about
 * where they were, inside the work area.
 * A group nests as one part, but a group an array or nesting made is opened first. Parts that don't fit are lined up beside the
 * work area, where they aren't burned (the user, 2026-12-14); when nothing fits at all, nothing moves.
 */
export async function nestSelection(s: NestSettings = nestSettings()) {
  // what the panel is showing already
  const ready = shownPack && packKey(s) === shownPack.key && getState().doc === shownPack.start.doc && getState().selection === shownPack.start.selection ? shownPack : null;
  shownPack = null;
  const done = ready ? null : packingShown();
  try {
    const r = ready ?? (await packOnce(s));
    if (!r) return toast(t("Nothing to nest — add some parts first."), "error");
    const { moved } = r;
    if (s.group && r.placed.size > 1) {
      const gid = autoGroupId();
      for (const id of [...r.placed.values()].flat()) moved.set(id, pushGroup(moved.get(id)!, gid));
    }
    const put = () => commit({ ...getState().doc, items: getState().doc.items.map((it) => moved.get(it.id) ?? it) });
    if (moved.size && !finishEdit(r.start, r.used, put)) return;
    const placed = r.placed.size, missed = r.total - placed;
    // leftovers out of sight would look lost: zoom out to them
    if (moved.size && missed && getState().tabId === r.start.tabId) zoomBus.forEach((f) => f("parked"));
    toast(!placed ? t("None of the parts fit, so nothing was moved.") : missed ? t("Nested {placed} of {total} parts. {missed} didn't fit: {v} to the right of the work area and won't be burned.", { placed: String(placed), total: String(r.total), missed: String(missed), v: String(missed === 1 ? "it's" : "they're") }) : t("Nested {placed} part{s}.", { placed: String(placed), s: String(placed === 1 ? "" : "s") }), missed ? "error" : "info");
  } catch (e) {
    toast(t("Nesting failed: {e}", { e: String(e) }), "error");
  } finally {
    done?.();
  }
}

/** A packing worked out, not yet in the design. */
interface Pack {
  start: ReturnType<typeof getState>;
  /** the objects it was worked out from, as they are in the design */
  used: Item[];
  /** where each goes, by id (empty when nothing fits) */
  moved: Map<string, Item>;
  /** the parts that fit: their objects' ids */
  placed: Map<number, string[]>;
  total: number;
  /** the piece of material they were packed into, where it lies on the work area */
  piece: BBox | null;
  /** the rectangle the parts that fit take up, mm² */
  size: number;
  /** what the packer was given, to look for something better from */
  asked: { parts: Path[][]; options: NestOptions };
  /** the packer's answer */
  res: (NestPlacement | null)[];
  /** the size and the parts that fit at first, before any improving */
  quick: { size: number; placed: number };
  /** the same for another answer from the packer */
  as: (res: (NestPlacement | null)[]) => Pack;
}
/** What the panel shows now: OK puts in exactly that. */
let shownPack: (Pack & { key: string }) | null = null;
let packSeq = 0;
const packKey = (s: NestSettings) => JSON.stringify([s.style, s.margin, workArea(getState().machine), s.into, s.pieceW, s.pieceH]);

/** Where the parts are packed: the work area, or the piece of material (no bigger than the work area). */
function nestRegion(s: NestSettings, area: { w: number; h: number }) {
  return s.into === "piece" ? { w: Math.min(Math.max(0, s.pieceW), area.w), h: Math.min(Math.max(0, s.pieceH), area.h) } : area;
}

/** Show "Packing the parts…" on the canvas until the returned function is called (any number at once). */
const packings = new Set<object>();
function packingShown() {
  const one = {};
  packings.add(one);
  setState({ packing: true });
  return () => {
    if (packings.delete(one) && !packings.size) setState({ packing: false });
  };
}
/** The panel's, so closing it ends it. */
let previewing: (() => void) | null = null;

/** The packing being worked out: OK pressed meanwhile waits for it rather than starting over. */
let running: { key: string; doc: unknown; selection: unknown; r: Promise<Pack | null> } | null = null;
function packOnce(s: NestSettings): Promise<Pack | null> {
  const { doc, selection } = getState(), key = packKey(s);
  if (running?.key === key && running.doc === doc && running.selection === selection) return running.r;
  const mine = { key, doc, selection, r: pack(s) };
  running = mine;
  const over = () => { if (running === mine) running = null; };
  mine.r.then(over, over);
  return mine.r;
}

/** Show on the design how the parts would pack, while the nest panel is open. Returns how many fit, or null if a newer
 *  one was asked for meanwhile. */
export async function previewNest(s: NestSettings): Promise<{ placed: number; total: number } | null> {
  stopImproving();
  const seq = ++packSeq;
  const key = packKey(s);
  previewing?.();
  const done = (previewing = packingShown());
  const r = await packOnce(s).catch(() => null);
  done();
  if (seq !== packSeq) return null;
  const st = getState();
  const now = r && st.doc === r.start.doc && st.selection === r.start.selection;
  showPack(now ? { ...r, key } : null);
  return now ? { placed: r.placed.size, total: r.total } : { placed: 0, total: 0 };
}

function showPack(p: (Pack & { key: string }) | null) {
  shownPack = p;
  setState({ nestPreview: p && (p.moved.size || p.piece) ? { of: p.start.doc.items, items: p.moved, piece: p.piece } : null });
}

/** How an ongoing search for a tighter layout is doing, against the quick one. */
export interface NestGain {
  going: boolean;
  /** how much smaller the rectangle is, % */
  smaller: number;
  /** how many more parts fit */
  more: number;
  placed: number;
  total: number;
}
let improving: number | null = null;
/** It ends by itself after this long without anything better, ms. */
const NEST_PATIENCE = 60_000;

/**
 * Look for a tighter layout than the one the panel shows, and show each better one, until stopped (PiLight#32). OK puts
 * in the one shown.
 */
export async function improveNest(onGain: (g: NestGain) => void) {
  const first = shownPack;
  if (!first || improving) return;
  const run = (improving = Date.now());
  const { quick } = first;
  const gainOf = (p: Pack, going: boolean): NestGain => ({ going, smaller: Math.max(0, (1 - p.size / quick.size) * 100), more: p.placed.size - quick.placed, placed: p.placed.size, total: p.total });
  let gain = gainOf(first, true);
  onGain(gain);
  let timer = 0;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => improving === run && stopImproving(), NEST_PATIENCE) as unknown as number;
  };
  wait();
  try {
    await api.nestImprove(first.asked.parts, first.asked.options, first.res, run, (res) => {
      const st = getState();
      if (improving !== run || st.doc !== first.start.doc || st.selection !== first.start.selection) return;
      const p = { ...first.as(res), quick };
      showPack({ ...p, key: first.key });
      gain = gainOf(p, true);
      onGain(gain);
      wait();
    });
  } catch (e) {
    toast(t("Nesting failed: {e}", { e: String(e) }), "error");
  } finally {
    clearTimeout(timer);
    if (improving === run) improving = null;
    onGain({ ...gain, going: false });
  }
}

export function stopImproving() {
  if (improving) api.nestStop(improving).catch(() => {});
  improving = null;
}

export function clearNestPreview() {
  stopImproving();
  packSeq++;
  shownPack = null;
  previewing?.();
  if (getState().nestPreview) setState({ nestPreview: null });
}

async function pack(s: NestSettings): Promise<Pack | null> {
  const st = getState();
  const m = st.machine;
  const all = st.selection.length === 0;
  const chosen = new Set(all ? st.doc.items.map((i) => i.id) : withGroups(st.selection, st.doc.items));
  const before = new Map(st.doc.items.map((i) => [i.id, i]));
  let items = st.doc.items.filter((i) => chosen.has(i.id)).map(openAutoGroup);
  if (all) {
    // what's locked or hidden stays put, and so does a group with such an object in it: it isn't pulled apart
    const fixed = new Set(items.filter((i) => !pickable(i, st.doc)).map((i) => i.groupId ?? `#${i.id}`));
    items = items.filter((i) => !fixed.has(i.groupId ?? `#${i.id}`));
  }
  if (!items.length) return null;
  // one part per group, one per loose item
  const parts = new Map<string, Item[]>();
  for (const it of items) {
    const k = it.groupId ?? `#${it.id}`;
    parts.set(k, [...(parts.get(k) ?? []), it]);
  }
  const list = [...parts.values()];
  const outline = (it: Item): Path[] => (it.kind === "image" ? [{ closed: true, pts: imageCorners(it) }] : it.paths);
  const area = workArea(m);
  const region = nestRegion(s, area);
  // the part margin is kept from the edges too (the work area's, or the piece's): the packer gets the area inside it
  const edge = Math.max(0, s.margin);
  const asked = { parts: list.map((p) => p.flatMap(outline)), options: { areaW: region.w - 2 * edge, areaH: region.h - 2 * edge, margin: s.margin, style: s.style } };
  const used = items.map((it) => before.get(it.id)!);
  const as = (res: (NestPlacement | null)[]): Pack => {
    const moved = new Map<string, Item>();
    const placed = new Map<number, string[]>();
    const missedParts: Item[][] = [];
    list.forEach((part, i) => {
      const pl = res[i];
      if (!pl) {
        missedParts.push(part);
        return;
      }
      placed.set(i, part.map((it) => it.id));
      const b = unionBox(part)!;
      const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
      for (const it of part) {
        const r = pl.rotation ? rotateAbout(it, cx, cy, pl.rotation) : it;
        moved.set(it.id, translate(r, pl.dx, pl.dy));
      }
    });
    // a piece of material lies where the parts were, on the work area; the parts go in its top-left corner, so what's
    // left of it stays in one piece
    let piece: BBox | null = null;
    if (s.into === "piece") {
      const at = placeBox({ minX: 0, minY: 0, maxX: region.w, maxY: region.h }, unionBox(items)!, area);
      piece = { minX: at.dx, minY: at.dy, maxX: at.dx + region.w, maxY: at.dy + region.h };
    }
    let size = 0;
    if (moved.size) {
      const packed = unionBox([...moved.values()])!;
      size = (packed.maxX - packed.minX) * (packed.maxY - packed.minY);
      const to = piece ? { dx: piece.minX + edge - packed.minX, dy: piece.minY + edge - packed.minY } : placeBox(packed, unionBox(items)!, area, edge);
      for (const [id, it] of moved) moved.set(id, translate(it, to.dx, to.dy));
    }
    if (moved.size && missedParts.length) {
      const gone = new Set(list.flat().map((i) => i.id));
      // past what stays put, and past the nested parts
      const rest = [...st.doc.items.filter((i) => !gone.has(i.id)), ...moved.values()].map(itemBox);
      const to = parkParts(missedParts.map((p) => unionBox(p)!), area, rest, s.margin);
      missedParts.forEach((p, i) => p.forEach((it) => moved.set(it.id, translate(it, to[i].dx, to[i].dy))));
    }
    return { start: st, used, moved, placed, total: list.length, piece, size, quick: { size, placed: placed.size }, asked, res, as };
  };
  return as(await api.nestParts(asked.parts, asked.options));
}
