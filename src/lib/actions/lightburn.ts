// LightBurn projects (.lbrn2 / .lbrn): opened as a new design, or imported into the open one.
// Each LightBurn layer becomes a PiLight layer with its settings; shapes, text (as the outlines
// LightBurn saved with it) and pictures keep their place and groups.
import { t } from "../i18n";
import { workArea } from "../workArea";
import { toSub } from "../subLayers";
import { ask } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { isToolCut, lbColor, lbName, lbrnPlace, parseLbrn, type LbBarcode, type LbProject } from "../lbrn";
import { BAR_NAMES, defaultBarcode, is2dBarcode } from "./text";
import { commitWithPages, getState, makeLayer, newId, newPageId, resetHistory, setPages, setState, toast, type Page } from "../store";
import type { BarcodeSpec, ImageItem, Item, Layer, Pt, VectorItem } from "../types";
import { translate } from "../geom";
import { cacheImage } from "./importing";
import { clearAutosave } from "./project";
import { addRecent } from "../recent";
import { nameFrom } from "../projectName";
import { freeLayerColor } from "../layerColors";

export const isLightBurnFile = (path: string) => /\.lbrn2?$/i.test(path);

/** LightBurn's layers as PiLight layers (in LightBurn's order), keyed by LightBurn's layer number. */
function layersOf(p: LbProject, existing: Layer[]): Map<number, Layer> {
  const firstIndex = existing.length;
  const out = new Map<number, Layer>();
  // each layer gets a color no other layer on the page has (LightBurn's own when it's free)
  const free = (c?: string) => freeLayerColor([...existing, ...out.values()], c);
  const sorted = [...p.layers].sort((a, b) => a.priority - b.priority || a.index - b.index);
  for (const l of sorted)
    if (!out.has(l.index)) {
      const layer = makeLayer(firstIndex + out.size, { ...l.settings, color: free(l.settings.color) });
      // its sub-layers: LightBurn's own settings for each (what the file leaves out is LightBurn's default)
      if (l.subs.length) layer.subs = l.subs.map((s, i) => ({ ...toSub(makeLayer(0, s)), id: newId("S"), name: s.name || `Sub-layer ${i + 1}` }));
      out.set(l.index, layer);
    }
  // shapes on a layer the file has no settings for (LightBurn's defaults aren't saved)
  for (const it of p.items) {
    if (out.has(it.cut)) continue;
    const mode = isToolCut(it.cut) ? "tool" : it.kind === "image" ? "image" : it.kind === "barcode" ? "fill" : "line";
    out.set(it.cut, makeLayer(firstIndex + out.size, { name: lbName(it.cut), color: free(lbColor(it.cut)), mode }));
  }
  return out;
}

/** The file's shapes and pictures as PiLight items on those layers, placed on the bed. */
async function itemsOf(p: LbProject, layers: Map<number, Layer>, at: Pt): Promise<Item[]> {
  const groupIds = new Map<number, string>();
  const gid = (g: number | undefined) => {
    if (g === undefined) return {};
    if (!groupIds.has(g)) groupIds.set(g, newId("g"));
    return { groupId: groupIds.get(g)! };
  };
  const items: Item[] = [];
  for (const it of p.items) {
    const layerId = layers.get(it.cut)!.id;
    if (it.kind === "vector") {
      const v: VectorItem = { kind: "vector", id: newId(), layerId, name: it.name, paths: it.paths, ...gid(it.group) };
      items.push(translate(v, at.x, at.y) as VectorItem);
      continue;
    }
    if (it.kind === "barcode") {
      const b = await barcodeOf(it, at);
      if (b) items.push({ ...b, layerId, ...gid(it.group) });
      else p.warnings.push(t("{v} “{v2}” skipped: LaserDog can't make it from that content", { v: String(BAR_NAMES[it.barKind]), v2: String(it.data.slice(0, 20)) }));
      continue;
    }
    const info = await api.importImage(it.data);
    await cacheImage(info.id, `data:${it.mime};base64,${it.data}`);
    const im: ImageItem = {
      kind: "image", id: newId(), layerId, name: it.name, imageId: info.id,
      x: it.cx + at.x - it.w / 2, y: it.cy + at.y - it.h / 2, w: it.w, h: it.h,
      // LightBurn keeps brightness / contrast as −1…1, the same as PiLight
      brightness: Math.max(-1, Math.min(1, it.brightness)), contrast: Math.max(-1, Math.min(1, it.contrast)),
      gamma: it.gamma > 0 ? it.gamma : 1, invert: false,
      ...(it.rotation ? { rotation: it.rotation } : {}), ...(it.flipY ? { flipY: true } : {}), ...gid(it.group),
    };
    items.push(im);
  }
  return items;
}

/**
 * A LightBurn barcode made again by PiLight's encoder, the same size and place, so it stays editable. The
 * module size is worked out from LightBurn's width. Turned codes keep the turn as plain outlines.
 */
async function barcodeOf(it: LbBarcode, at: Pt): Promise<VectorItem | null> {
  const twoD = is2dBarcode(it.barKind);
  const base: BarcodeSpec = { ...defaultBarcode(), kind: it.barKind, data: it.data, ec: it.ec, module: 1, height: Math.max(1, it.h), x: 0, y: 0 };
  try {
    const unit = await api.barcodePaths(base);
    const xs = unit.flatMap((pa) => pa.pts.map((q) => q.x));
    const module = it.w / Math.max(1e-9, Math.max(...xs) - Math.min(...xs));
    const x = it.cx + at.x - it.w / 2, y = it.cy + at.y - (twoD ? it.w : it.h) / 2;
    const spec: BarcodeSpec = { ...base, module, x, y };
    let paths = await api.barcodePaths(spec);
    const name = `${BAR_NAMES[it.barKind]} “${it.data.slice(0, 20)}”`;
    if (!it.rotation) return { kind: "vector", id: newId(), layerId: "", name, paths, barcode: spec };
    const a = (it.rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    const cx = it.cx + at.x, cy = it.cy + at.y;
    paths = paths.map((pa) => ({ ...pa, pts: pa.pts.map((q) => ({ x: cx + (q.x - cx) * c - (q.y - cy) * s, y: cy + (q.x - cx) * s + (q.y - cy) * c })) }));
    return { kind: "vector", id: newId(), layerId: "", name, paths };
  } catch {
    return null;
  }
}

/** where the design goes on this laser's bed */
function placing(p: LbProject) {
  const m = getState().machine;
  const { w, h } = workArea(m);
  return lbrnPlace(p, w, h);
}

function summary(name: string, p: LbProject, layers: number, items: Item[], moved: boolean) {
  const notes = [
    `${layers} layer${layers === 1 ? "" : "s"}`,
    `${items.length} object${items.length === 1 ? "" : "s"}`,
    p.texts ? t("text came in as outlines") : "",
    moved ? t("it didn't fit the work area where it was, so it's centered") : "",
    ...p.warnings,
  ].filter(Boolean);
  return `${name}: ${notes.join(" · ")}`;
}

async function read(path: string) {
  const name = path.split(/[\\/]/).pop() || path;
  return { name, p: parseLbrn(await api.readText(path)) };
}

const onPage = (p: LbProject, page: number): LbProject => ({ ...p, items: p.items.filter((i) => (i.page ?? 0) === page) });

async function pagesFrom(p: LbProject, from: number, at: Pt): Promise<{ pages: Page[]; items: Item[] }> {
  const pages: Page[] = [], all: Item[] = [];
  for (let k = from; k < p.pages.length; k++) {
    const layers = layersOf(p, []);
    const items = await itemsOf(onPage(p, k), layers, at);
    all.push(...items);
    pages.push({ id: newPageId(), name: p.pages[k], doc: { layers: layers.size ? [...layers.values()] : [makeLayer(0, { name: "Cut" })], items } });
  }
  return { pages, items: all };
}

/** File ▸ Open: the LightBurn project becomes a new, unsaved design with just its layers. */
export async function openLightBurn(path: string) {
  try {
    if (getState().dirty && getState().doc.items.length && !(await ask(t("Discard unsaved changes?"), { title: t("Open LightBurn Project"), kind: "warning" }))) return;
    const { name, p } = await read(path);
    const at = placing(p);
    const { pages, items } = await pagesFrom(p, 0, at);
    if (pages.length === 1) pages[0].name = name.replace(/\.lbrn2?$/i, "");
    const layers = pages[0].doc.layers.length;
    resetHistory();
    clearAutosave();
    setPages(pages, pages[p.currentPage]?.id ?? pages[0].id);
    // not a PiLight file: Save asks where to keep it
    setState({ projectPath: null, projectName: nameFrom(path), dirty: true, series: { kind: "idle" } });
    addRecent(path);
    toast(summary(name, p, layers, items, at.centered));
  } catch (e) {
    toast(t("Could not open {v}: {v2}", { v: String(path.split(/[\\/]/).pop()), v2: String(e instanceof Error ? e.message : e) }), "error");
  }
}

/** File ▸ Import: the project's layers are added to the design's, its objects placed on them. */
export async function importLightBurn(path: string) {
  try {
    const { name, p } = await read(path);
    const doc = getState().doc;
    const layers = layersOf(p, doc.layers);
    const at = placing(p);
    const items = await itemsOf(onPage(p, 0), layers, at);
    const more = await pagesFrom(p, 1, at);
    if (!items.length && !more.items.length) return toast(t("{name} has nothing LaserDog can place. {v}", { name: String(name), v: String(p.warnings.join(" · ")) }), "error");
    // only the layers something is on
    const used = new Set(items.map((i) => i.layerId));
    const added = [...layers.values()].filter((l) => used.has(l.id));
    // one undo step for the lot
    commitWithPages({ ...doc, layers: [...doc.layers, ...added], items: [...doc.items, ...items] }, more.pages, { selection: items.map((i) => i.id) });
    toast(summary(name, p, added.length, [...items, ...more.items], at.centered));
  } catch (e) {
    toast(t("Could not import {v}: {v2}", { v: String(path.split(/[\\/]/).pop()), v2: String(e instanceof Error ? e.message : e) }), "error");
  }
}
