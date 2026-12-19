// Shape clean-up: break apart, combine, convert to path or to a picture, image masks, join / dedupe, nesting.
import { t } from "../i18n";
import { workArea } from "../workArea";
import { parkParts, placeBox, sheetPlaces } from "../parkParts";
import { zoomBus } from "./menu";
import { fmtLen } from "../units";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type NestOptions, type NestPlacement } from "../api";
import { breakApartGroups, imageCorners, itemBox, rotateAbout, translate, unionBox } from "../geom";
import { commit, commitWithPages, finishEdit, getState, layerFor, newId, nextPageNames, type NestSheets, pickable, selectedItems, setState, toast, updateItems } from "../store";
import { getPrefs } from "../prefs";
import { cacheImage } from "./importing";
import type { BBox, ImageItem, Item, Path, VectorItem } from "../types";
import { autoGroupId, isIn, openAutoGroup, pathTo, pushGroup, putIn, takeOut, unitOf } from "../groups";
import { ungroupSelection, withGroups } from "./arrange";

// ---------------------------------------------------------------- break apart / combine / convert

/** A vector item as plain paths: text, barcode and shape settings dropped. */
export const plain = (it: VectorItem): VectorItem => {
  const { shape: _s, text: _t, barcode: _b, ...rest } = it;
  return rest;
};

/** An object of several outlines that isn't text, a barcode or an editable shape: artwork Ungroup can take apart. */
export const isCompound = (it: Item): it is VectorItem => it.kind === "vector" && it.paths.length > 1 && !it.text && !it.barcode && !it.shape;

/**
 * Split each selected object into one object per shape (holes stay with the shape they're in). When that splits nothing,
 * the holes come off too, so artwork drawn as one shape full of holes can be taken apart as well (issue 85).
 */
export function breakApart() {
  const st = getState();
  const sel = new Set(st.selection);
  const chosen = st.doc.items.filter((i): i is VectorItem => sel.has(i.id) && i.kind === "vector");
  let pieces = new Map(chosen.map((it) => [it.id, breakApartGroups(it.paths)] as const));
  if (![...pieces.values()].some((g) => g.length > 1)) pieces = new Map(chosen.map((it) => [it.id, it.text ? [it.paths] : it.paths.map((p) => [p])] as const));
  const made: VectorItem[] = [];
  let split = 0;
  const items = st.doc.items.flatMap((it) => {
    const groups = pieces.get(it.id);
    if (!groups || groups.length < 2 || it.kind !== "vector") return [it];
    split++;
    const parts = groups.map((paths, k) => ({ ...plain(it), id: newId(), name: `${it.name} ${k + 1}`, paths, groupId: undefined, innerGroups: undefined }));
    made.push(...parts);
    return parts;
  });
  if (!split) return toast(t("Nothing to break apart — each selected object is a single outline."));
  commit({ ...st.doc, items }, { selection: made.map((m) => m.id) });
  toast(t("Broke {split} object{s} into {length} pieces.", { split: String(split), s: String(split === 1 ? "" : "s"), length: String(made.length) }));
}

/** Ungroup: one level at a time. Artwork that came in as one object, with no group to undo, is broken apart instead, as
 *  an imported drawing looks like a group to whoever opened it (issue 85). */
export function ungroupOrBreakApart() {
  const items = selectedItems();
  if (items.length && !items.some((i) => unitOf(i)) && items.some(isCompound)) return breakApart();
  ungroupSelection();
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
  const ids = st.selection.length ? withGroups(st.selection, st.doc.items) : st.doc.items.filter((i) => pickable(i, st.doc) && (!st.inGroup || isIn(i, st.inGroup))).map((i) => i.id);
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
  /** from the parts to the edges of the work area or the piece of material, mm (the user, 2026-12-18: a margin of its
   *  own; left out, the part margin) */
  pageMargin?: number;
  /** put the nested parts in one group */
  group: boolean;
  /** pack into the whole work area, or a piece of material this size (the user, 2026-12-15) */
  into: "area" | "piece";
  /** the piece of material, mm */
  pieceW: number;
  pieceH: number;
  /** parts that don't fit go onto new pages, as many as it takes (the user, 2026-12-18); off: beside the work area */
  pages?: boolean;
}

const NEST_KEY = "pilight.nesting";
export function nestSettings(): NestSettings {
  const d: NestSettings = { style: "any", margin: 2, group: true, into: "area", pieceW: 300, pieceH: 300, pages: false };
  try {
    const s: NestSettings = { ...d, ...JSON.parse(localStorage.getItem(NEST_KEY) ?? "{}") };
    return { ...s, pageMargin: s.pageMargin ?? s.margin };
  } catch {
    return { ...d, pageMargin: d.margin };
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
 * work area, where they aren't burned (the user, 2026-12-14), or with `pages` nested on new pages after this one; when
 * nothing fits at all, nothing moves.
 */
export async function nestSelection(s: NestSettings = nestSettings()) {
  // what the panel is showing already
  const ready = shownPack && packKey(s) === shownPack.key && getState().doc === shownPack.start.doc && getState().selection === shownPack.start.selection ? shownPack : null;
  shownPack = null;
  const done = ready ? null : packingShown();
  try {
    const r = ready ?? (await packOnce(s, true));
    if (!r) return toast(t("Nothing to nest — add some parts first."), "error");
    const { moved } = r;
    const on = new Map([...r.pages].flatMap((pg) => [...pg.items]));
    if (s.group) for (const ids of r.groups) {
      if (ids.length < 2) continue;
      const gid = autoGroupId();
      for (const id of ids.flat()) {
        const m = moved.has(id) ? moved : on;
        m.set(id, pushGroup(m.get(id)!, gid));
      }
    }
    // nested inside a group being edited: what stays on this page stays in that group
    const path = pathTo(r.start.doc.items, r.start.inGroup);
    for (const [id, it] of moved) moved.set(id, putIn(it, path));
    const put = () => {
      const st = getState(), doc = st.doc;
      const items = doc.items.filter((it) => !on.has(it.id)).map((it) => moved.get(it.id) ?? it);
      if (!r.pages.length) return commit({ ...doc, items });
      const names = nextPageNames(r.pages.length);
      // each new page has this one's layers and settings, and its objects in the order they had here
      const pages = r.pages.map((pg, i) => ({ name: names[i], doc: { layers: structuredClone(doc.layers), items: doc.items.flatMap((it) => (pg.items.has(it.id) ? [on.get(it.id)!] : [])) } }));
      commitWithPages({ ...doc, items }, pages, { selection: st.selection.filter((id) => !on.has(id)) });
    };
    if (moved.size && !finishEdit(r.start, r.used, put)) return;
    const placed = r.placed, missed = r.total - placed, pages = r.pages.length + 1;
    // leftovers out of sight would look lost: zoom out to them
    if (moved.size && missed && getState().tabId === r.start.tabId) zoomBus.forEach((f) => f("parked"));
    const theirs = { placed: String(placed), total: String(r.total), missed: String(missed), v: String(missed === 1 ? "it's" : "they're") };
    toast(!placed ? t("None of the parts fit, so nothing was moved.")
      : missed ? (pages > 1 ? t("Nested {placed} of {total} parts on {pages} pages. {missed} didn't fit: {v} to the right of the work area and won't be burned.", { ...theirs, pages }) : t("Nested {placed} of {total} parts. {missed} didn't fit: {v} to the right of the work area and won't be burned.", theirs))
        : pages > 2 ? t("Nested {placed} parts on {pages} pages: this one and {n} new ones after it.", { placed, pages, n: pages - 1 })
          : pages === 2 ? t("Nested {placed} parts on 2 pages: this one and a new one after it.", { placed })
            : t("Nested {placed} part{s}.", { placed: String(placed), s: String(placed === 1 ? "" : "s") }), missed ? "error" : "info");
  } catch (e) {
    toast(t("Nesting failed: {e}", { e: String(e) }), "error");
  } finally {
    done?.();
  }
}

/** One page's worth of a packing: the parts it was given (numbers in the list of parts) and the packer's answer. */
interface Sheet {
  which: number[];
  res: (NestPlacement | null)[];
}
/** The parts a sheet had no room for. */
const leftOver = (x: Sheet) => x.which.filter((_, i) => !x.res[i]);
/** More pages than this aren't added: what's left then goes beside the work area. */
const MAX_PAGES = 100;

/** A packing worked out, not yet in the design. */
interface Pack {
  start: ReturnType<typeof getState>;
  /** the objects it was worked out from, as they are in the design */
  used: Item[];
  /** where each goes on this page, by id (empty when nothing fits) */
  moved: Map<string, Item>;
  /** the pages to add: what goes on each, by id, and the piece of material there */
  pages: { items: Map<string, Item>; piece: BBox | null }[];
  /** the parts that fit on each page, this one first: their objects' ids */
  groups: string[][][];
  /** how many parts fit, and how many there are */
  placed: number;
  total: number;
  /** the piece of material they were packed into, where it lies on the work area */
  piece: BBox | null;
  /** the rectangle the parts on the last page take up, mm² */
  size: number;
  /** what the packer answered, page by page */
  sheets: Sheet[];
  /** what to ask the packer for these parts, to look for something better */
  ask: (which: number[]) => { parts: Path[][]; options: NestOptions };
  /** pack these parts onto as many further pages as they take (none, unless the settings say so) */
  fill: (which: number[], before: number) => Promise<Sheet[]>;
  /** the same for other answers from the packer */
  as: (sheets: Sheet[]) => Pack;
  /** before any improving */
  quick: { size: number; placed: number; pages: number };
}
/** What the panel shows now: OK puts in exactly that. */
let shownPack: (Pack & { key: string }) | null = null;
let packSeq = 0;
const packKey = (s: NestSettings) => JSON.stringify([s.style, s.margin, s.pageMargin ?? s.margin, workArea(getState().machine), s.into, s.pieceW, s.pieceH, !!s.pages]);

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

/** The packing being worked out: OK pressed meanwhile waits for it rather than starting over. `keep`: OK wants it, so it
 *  goes on when the panel closes; otherwise it ends at the next page once the panel asks for something else (`seq`). */
interface Running { key: string; doc: unknown; selection: unknown; seq: number; keep: boolean; r: Promise<Pack | null> }
let running: Running | null = null;
function packOnce(s: NestSettings, keep = false): Promise<Pack | null> {
  const { doc, selection } = getState(), key = packKey(s);
  if (running?.key === key && running.doc === doc && running.selection === selection) {
    running.seq = packSeq;
    running.keep ||= keep;
    return running.r;
  }
  const mine: Running = { key, doc, selection, seq: packSeq, keep, r: Promise.resolve(null) };
  let shown = Date.now();
  mine.r = pack(s, (p, page) => {
    if (!mine.keep && mine.seq !== packSeq) return false;
    if (getState().packing) setState({ packing: page });
    // slow ones show the pages filled so far (not the first alone in place of an older result: the view would jump)
    const st = getState();
    if (!mine.keep && st.doc === doc && st.selection === selection && Date.now() - shown > 250 && (page > 2 || !st.nestPreview)) {
      shown = Date.now();
      setState({ nestPreview: previewOf(p) });
    }
    return true;
  });
  running = mine;
  const over = () => { if (running === mine) running = null; };
  mine.r.then(over, over);
  return mine.r;
}

/** How many parts fit, on how many pages. */
export interface NestFit {
  placed: number;
  total: number;
  pages: number;
}

/** Show on the design how the parts would pack, while the nest panel is open. Returns how many fit, or null if a newer
 *  one was asked for meanwhile. */
export async function previewNest(s: NestSettings): Promise<NestFit | null> {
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
  return now ? { placed: r.placed, total: r.total, pages: r.sheets.length } : { placed: 0, total: 0, pages: 1 };
}

function showPack(p: (Pack & { key: string }) | null) {
  shownPack = p;
  setState({ nestPreview: p && (p.moved.size || p.piece) ? previewOf(p) : null });
}

/** What the canvas draws: this page, and the pages to add beside it. */
function previewOf(p: Pack): NonNullable<ReturnType<typeof getState>["nestPreview"]> {
  const of = p.start.doc.items;
  const seen = new Set(p.groups.flat(2));
  const waiting = new Set(p.placed ? p.used.filter((i) => !seen.has(i.id) && !p.moved.has(i.id)).map((i) => i.id) : []);
  if (!p.pages.length) return { of, items: p.moved, piece: p.piece, waiting };
  const area = workArea(p.start.machine);
  const items = new Map(p.moved);
  const on = new Set(p.pages.flatMap((pg) => [...pg.items.keys()]));
  // clear of what lies beside the work area on this page
  const here = unionBox(of.filter((i) => !on.has(i.id)).map((i) => p.moved.get(i.id) ?? i));
  const places = sheetPlaces(p.pages.length, area, here?.maxX ?? 0);
  const names = nextPageNames(p.pages.length);
  const frames: NestSheets["frames"] = p.pages.map((pg, i) => {
    const at = places.at[i];
    for (const [id, it] of pg.items) items.set(id, translate(it, at.x, at.y));
    return { ...at, name: names[i], piece: pg.piece };
  });
  return { of, items, piece: p.piece, sheets: { frames, w: places.w, h: places.h }, waiting };
}

/** How an ongoing search for a tighter layout is doing, against the quick one. */
export interface NestGain extends NestFit {
  going: boolean;
  /** how much smaller the rectangle is (on the last page, if there are more), % */
  smaller: number;
  /** how many more parts fit */
  more: number;
  /** how many fewer pages it takes */
  fewer: number;
}
/** The search going on, and the number of its present run (one per page). */
let improving: { run: number } | null = null;
let lastRun = 0;
/** It ends by itself after this long without anything better, ms; with more pages, it goes on to the next one sooner. */
const NEST_PATIENCE = 60_000, PAGE_PATIENCE = 20_000;

/** With a page fuller than it was and those after it packed anew: better, unless it costs a part or a page. Full early
 *  pages count for more than a small last one: the user may stop after any of them (the user, 2026-12-18). */
const keepsUp = (a: Pack, b: Pack) => a.placed >= b.placed && a.sheets.length <= b.sheets.length;

/**
 * Look for a tighter layout than the one the panel shows, and show each better one, until stopped (PiLight#32). OK puts
 * in the one shown. With more pages, each is searched in turn; when more fits on one, those after it are packed anew.
 */
export async function improveNest(onGain: (g: NestGain) => void) {
  const first = shownPack;
  if (!first || improving) return;
  const me = (improving = { run: 0 });
  const { quick } = first;
  const gainOf = (p: Pack, going: boolean): NestGain => ({
    going, smaller: p.sheets.length === quick.pages ? Math.max(0, (1 - p.size / quick.size) * 100) : 0, more: p.placed - quick.placed, fewer: quick.pages - p.sheets.length,
    placed: p.placed, total: p.total, pages: p.sheets.length,
  });
  let best: Pack = first;
  onGain(gainOf(best, true));
  const current = () => {
    const st = getState();
    return improving === me && st.doc === first.start.doc && st.selection === first.start.selection;
  };
  const show = (p: Pack) => {
    best = { ...p, quick };
    showPack({ ...best, key: first.key });
    onGain(gainOf(best, true));
  };
  let timer = 0;
  try {
    for (let k = 0; k < best.sheets.length && improving === me; k++) {
      const run = (me.run = lastRun = Math.max(lastRun + 1, Date.now()));
      const wait = () => {
        clearTimeout(timer);
        timer = setTimeout(() => api.nestStop(run).catch(() => {}), best.sheets.length > 1 ? PAGE_PATIENCE : NEST_PATIENCE) as unknown as number;
      };
      wait();
      const sheet = best.sheets[k];
      const { parts, options } = best.ask(sheet.which);
      // more parts on this page: the pages after it are packed anew, for the newest such layout only
      let next: Sheet | null = null;
      let repacking: Promise<void> | null = null;
      const repack = async () => {
        while (next && current()) {
          const x: Sheet = next;
          next = null;
          const p = best.as([...best.sheets.slice(0, k), x, ...(await best.fill(leftOver(x), k + 1))]);
          if (current() && keepsUp(p, best)) { show(p); wait(); }
        }
        repacking = null;
      };
      await api.nestImprove(parts, options, sheet.res, run, (res) => {
        if (!current() || me.run !== run) return;
        const x: Sheet = { which: sheet.which, res };
        const last = k === best.sheets.length - 1;
        if (String(leftOver(x)) === String(leftOver(best.sheets[k])) || (last && !leftOver(x).length)) {
          show(best.as(best.sheets.map((o, i) => (i === k ? x : o))));
          if (last) wait();
        } else {
          next = x;
          repacking ??= repack();
        }
      });
      await repacking;
    }
  } catch (e) {
    toast(t("Nesting failed: {e}", { e: String(e) }), "error");
  } finally {
    clearTimeout(timer);
    if (improving === me) improving = null;
    onGain(gainOf(best, false));
  }
}

export function stopImproving() {
  if (improving) api.nestStop(improving.run).catch(() => {});
  improving = null;
}

export function clearNestPreview() {
  stopImproving();
  packSeq++;
  shownPack = null;
  previewing?.();
  if (getState().nestPreview) setState({ nestPreview: null });
}

/** `go`: told before each further page (its number) how it stands; false ends it. */
async function pack(s: NestSettings, go: (p: Pack, page: number) => boolean): Promise<Pack | null> {
  const st = getState();
  const m = st.machine;
  const all = st.selection.length === 0;
  const chosen = new Set(all ? st.doc.items.filter((i) => !st.inGroup || isIn(i, st.inGroup)).map((i) => i.id) : withGroups(st.selection, st.doc.items));
  const before = new Map(st.doc.items.map((i) => [i.id, i]));
  let items = st.doc.items.filter((i) => chosen.has(i.id)).map((i) => openAutoGroup(takeOut(i, st.inGroup)));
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
  // the page margin is kept from the edges (the work area's, or the piece's): the packer gets the area inside it
  const edge = Math.max(0, s.pageMargin ?? s.margin);
  const outlines = list.map((p) => p.flatMap(outline));
  const options: NestOptions = { areaW: region.w - 2 * edge, areaH: region.h - 2 * edge, margin: s.margin, style: s.style, fill: !!s.pages };
  const ask = (which: number[]) => ({ parts: which.map((i) => outlines[i]), options });
  const used = items.map((it) => before.get(it.id)!);
  const was = unionBox(items)!;
  // a piece of material lies where the parts were, on the work area (at the same place on every page); the parts go in
  // its top-left corner, so what's left of it stays in one piece
  let piece: BBox | null = null;
  if (s.into === "piece") {
    const at = placeBox({ minX: 0, minY: 0, maxX: region.w, maxY: region.h }, was, area);
    piece = { minX: at.dx, minY: at.dy, maxX: at.dx + region.w, maxY: at.dy + region.h };
  }
  /** One page's parts where they go on it, and the size of the rectangle they take. */
  const lay = (sheet: Sheet) => {
    const moved = new Map<string, Item>();
    const ids: string[][] = [];
    sheet.which.forEach((n, i) => {
      const pl = sheet.res[i];
      if (!pl) return;
      const part = list[n];
      ids.push(part.map((it) => it.id));
      const b = unionBox(part)!;
      const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
      for (const it of part) {
        const r = pl.rotation ? rotateAbout(it, cx, cy, pl.rotation) : it;
        moved.set(it.id, translate(r, pl.dx, pl.dy));
      }
    });
    let size = 0;
    if (moved.size) {
      const packed = unionBox([...moved.values()])!;
      size = (packed.maxX - packed.minX) * (packed.maxY - packed.minY);
      const to = piece ? { dx: piece.minX + edge - packed.minX, dy: piece.minY + edge - packed.minY } : placeBox(packed, was, area, edge);
      for (const [id, it] of moved) moved.set(id, translate(it, to.dx, to.dy));
    }
    return { moved, ids, size };
  };
  const build = (sheets: Sheet[], park: boolean): Pack => {
    const laid = sheets.map(lay);
    const { moved } = laid[0];
    const missed = leftOver(sheets[sheets.length - 1]).map((n) => list[n]);
    if (park && moved.size && missed.length) {
      const gone = new Set(list.flat().map((i) => i.id));
      // past what stays put, and past the nested parts
      const rest = [...st.doc.items.filter((i) => !gone.has(i.id)), ...moved.values()].map(itemBox);
      const to = parkParts(missed.map((p) => unionBox(p)!), area, rest, s.margin);
      missed.forEach((p, i) => p.forEach((it) => moved.set(it.id, translate(it, to[i].dx, to[i].dy))));
    }
    const { size } = laid[laid.length - 1];
    const placed = laid.reduce((n, l) => n + l.ids.length, 0);
    return {
      start: st, used, moved, pages: laid.slice(1).map((l) => ({ items: l.moved, piece })), groups: laid.map((l) => l.ids), placed, total: list.length, piece, size,
      sheets, ask, fill, as: (x) => build(x, true), quick: { size, placed, pages: sheets.length },
    };
  };
  const fill = async (which: number[], n: number, each?: (sheets: Sheet[]) => boolean): Promise<Sheet[]> => {
    const out: Sheet[] = [];
    while (s.pages && which.length && n + out.length < MAX_PAGES) {
      if (each && !each(out)) break;
      const a = ask(which);
      const sheet: Sheet = { which, res: await api.nestParts(a.parts, a.options) };
      if (!sheet.res.some(Boolean)) break; // what's left is too big for any page
      out.push(sheet);
      which = leftOver(sheet);
    }
    return out;
  };
  const every = list.map((_, i) => i);
  const one: Sheet = { which: every, res: await api.nestParts(outlines, options) };
  if (!one.res.some(Boolean)) return build([one], true);
  let wanted = true;
  const more = await fill(leftOver(one), 1, (x) => (wanted = go(build([one, ...x], false), x.length + 2)));
  return wanted ? build([one, ...more], true) : null;
}
