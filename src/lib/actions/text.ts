// Text: glyphs to paths, editing text, text on a path, QR codes and barcodes.
import { t as tr } from "../i18n";
import { workArea } from "../workArea";
import { getPrefs, setPrefs } from "../prefs";
import { defaultText, textStylePrefs } from "../textDefaults";
import { api } from "../api";
import { itemBox, turnPaths, unionBox, uprightText } from "../geom";
import { mapNode } from "../bezier";
import { addItems, commit, preview, getState, layerFor, newId, selectedItems, setState, subscribeStore, toast, updateItems } from "../store";
import { followPaths, guideOf, isPathText, keptShape, pathItem, type PathText } from "../pathText";
import { layoutOnPath, layoutText, type Glyph } from "../textPath";
import { advance, defaultVars, expand } from "../variableText";
import type { BarKind, BarcodeSpec, BBox, Doc, Item, Path, TextSpec, VectorItem } from "../types";
import { align, flip } from "./arrange";
import { plain } from "./shapes";

// ---------------------------------------------------------------- text

const glyphCache = new Map<string, Glyph>();
function rememberTextStyle(text: TextSpec) {
  const prefs = getPrefs();
  const style = textStylePrefs(text);
  if (JSON.stringify(textStylePrefs(defaultText(prefs))) !== JSON.stringify(style)) setPrefs({ ...prefs, ...style });
}

/** Translate both the editable Béziers and their flattened hit-test points. */
function movePaths(paths: Path[], dx: number, dy: number): Path[] {
  const move = (p: { x: number; y: number }) => ({ x: p.x + dx, y: p.y + dy });
  return paths.map((p) => ({ ...p, pts: p.pts.map(move), ...(p.nodes ? { nodes: p.nodes.map((n) => mapNode(n, move)) } : {}) }));
}

async function fontRun(spec: TextSpec, text: string) {
  return api.fontOutlineRun(spec.font, spec.bold, spec.italic, text, spec.size).catch(() => null);
}

async function nativeLines(spec: TextSpec, x: number, y: number): Promise<Path[] | null> {
  const runs = await Promise.all(spec.content.split("\n").map((line) => fontRun(spec, line)));
  if (runs.some((r) => !r)) return null;
  const lines = runs.map((r) => {
    const glyphs = r!.glyphs;
    const spacing = spec.letterSpacing ?? 0;
    return { run: r!, width: glyphs.reduce((sum, g) => sum + g.advance, 0) + Math.max(0, glyphs.length - 1) * spacing };
  });
  const width = Math.max(0, ...lines.map((l) => l.width));
  const out: Path[] = [];
  lines.forEach(({ run, width: w }, i) => {
    let pen = x + (spec.align === "center" ? (width - w) / 2 : spec.align === "right" ? width - w : 0);
    const baseline = y + run.ascent + i * spec.size * (spec.lineSpacing ?? 1.2);
    for (const g of run.glyphs) {
      out.push(...movePaths(g.paths, pen, baseline));
      pen += g.advance + (spec.letterSpacing ?? 0);
    }
  });
  return out;
}

async function nativeVertical(spec: TextSpec, x: number, y: number): Promise<Path[] | null> {
  const cols = spec.content.split("\n").map((line) => Array.from(line));
  const chars = [...new Set(cols.flat())];
  const runs = await Promise.all(chars.map((ch) => fontRun(spec, ch)));
  if (runs.some((r) => !r)) return null;
  const glyphs = new Map(chars.map((ch, i) => [ch, runs[i]!]));
  const step = Math.max(spec.size * 0.2, spec.size + (spec.letterSpacing ?? 0));
  const pitch = spec.size * (spec.lineSpacing ?? 1.2);
  const lens = cols.map((col) => col.length ? (col.length - 1) * step + spec.size : 0);
  const tall = Math.max(spec.size, ...lens);
  const rtl = columnsRightToLeft(spec.content);
  const out: Path[] = [];
  cols.forEach((col, k) => {
    const column = rtl ? cols.length - 1 - k : k;
    const shift = spec.align === "center" ? (tall - lens[k]) / 2 : spec.align === "right" ? tall - lens[k] : 0;
    col.forEach((ch, j) => {
      const run = glyphs.get(ch)!;
      const width = run.glyphs.reduce((sum, g) => sum + g.advance, 0);
      let pen = x + column * pitch + (spec.size - width) / 2;
      const baseline = y + shift + j * step + run.ascent;
      for (const g of run.glyphs) {
        out.push(...movePaths(g.paths, pen, baseline));
        pen += g.advance;
      }
    });
  });
  return out;
}

async function glyphsFor(spec: TextSpec): Promise<Glyph[]> {
  const run = await fontRun(spec, spec.content.replace(/\s*\n\s*/g, " "));
  return run?.glyphs ?? rasterGlyphsFor(spec);
}

/** One glyph per character, each in its own frame (pen at 0,0, baseline y = 0), with kerned advances. */
async function rasterGlyphsFor(spec: TextSpec): Promise<Glyph[]> {
  const pxPerMm = Math.max(8, Math.min(40, 1200 / spec.size));
  const fontPx = spec.size * pxPerMm;
  const font = `${spec.italic ? "italic " : ""}${spec.bold ? "bold " : ""}${fontPx}px "${spec.font}", sans-serif`;
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d")!;
  ctx.font = font;
  const text = spec.content.replace(/\s*\n\s*/g, " ");
  const chars = Array.from(text);
  const out: Glyph[] = [];
  let prefix = "";
  let prevW = 0;
  for (const ch of chars) {
    prefix += ch;
    const w = ctx.measureText(prefix).width;
    const advance = (w - prevW) / pxPerMm;
    prevW = w;
    if (!ch.trim()) {
      out.push({ advance, paths: [] });
      continue;
    }
    const key = `${font}|${ch}`;
    let g = glyphCache.get(key);
    if (!g) {
      const pad = Math.ceil(fontPx * 0.25);
      const above = Math.ceil(fontPx * 1.25), below = Math.ceil(fontPx * 0.45);
      const gw = ctx.measureText(ch).width;
      const gc = document.createElement("canvas");
      gc.width = Math.ceil(gw + pad * 2);
      gc.height = above + below + pad * 2;
      const gx = gc.getContext("2d")!;
      gx.fillStyle = "#fff";
      gx.fillRect(0, 0, gc.width, gc.height);
      gx.fillStyle = "#000";
      gx.font = font;
      gx.textBaseline = "alphabetic";
      gx.fillText(ch, pad, pad + above);
      const raw = await api.tracePng(gc.toDataURL("image/png"), -pad / pxPerMm, -(pad + above) / pxPerMm, gc.width / pxPerMm, gc.height / pxPerMm, 0.5);
      const paths = await api.fitCurves(raw, Math.max(0.01, 0.5 / pxPerMm), 45).catch(() => raw);
      g = { advance: 0, paths };
      glyphCache.set(key, g);
    }
    out.push({ advance, paths: g.paths });
  }
  return out;
}

export async function textToPaths(spec: TextSpec, x: number, y: number): Promise<Path[]> {
  const paths = await rawTextToPaths(spec, x, y);
  if (!spec.optimized) return paths;
  return api.optimizeTextPaths(paths, Math.max(0.0005, Math.min(0.01, spec.size * 0.0005))).catch(() => paths);
}

async function rawTextToPaths(spec: TextSpec, x: number, y: number) {
  // variable text renders with this job's values
  spec = { ...spec, content: expand(spec.content, getState().doc.vars ?? defaultVars()) };
  if (spec.onPath) return layoutOnPath(await glyphsFor(spec), spec.onPath);
  const native = spec.orientation === "vertical" ? await nativeVertical(spec, x, y) : await nativeLines(spec, x, y);
  if (native) return native;
  const pxPerMm = Math.max(8, Math.min(40, 1200 / spec.size));
  const fontPx = spec.size * pxPerMm;
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d")!;
  const font = `${spec.italic ? "italic " : ""}${spec.bold ? "bold " : ""}${fontPx}px "${spec.font}", sans-serif`;
  ctx.font = font;
  if (spec.orientation === "vertical") return verticalPaths(spec, x, y);
  const lay = layoutText(spec.content, (t) => ctx.measureText(t).width, fontPx, {
    align: spec.align ?? "left",
    lineSpacing: spec.lineSpacing ?? 1.2,
    letterSpacing: (spec.letterSpacing ?? 0) * pxPerMm,
  });
  const n = lay.lines.length;
  const pad = Math.ceil(fontPx * 0.25);
  c.width = Math.ceil(Math.max(lay.width, fontPx * 0.5) + pad * 2);
  c.height = Math.ceil((n - 1) * fontPx * (spec.lineSpacing ?? 1.2) + fontPx * 1.3 + pad * 2);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#000";
  ctx.font = font;
  ctx.textBaseline = "top";
  const plain = !spec.letterSpacing;
  for (const l of lay.lines) {
    if (!l.chars.length) continue;
    // whole lines keep the font's own kerning exactly; with letter spacing, place character by character
    if (plain) ctx.fillText(l.chars.join(""), pad + l.xs[0], pad + l.y);
    else l.chars.forEach((ch, i) => ctx.fillText(ch, pad + l.xs[i], pad + l.y));
  }
  const data = c.toDataURL("image/png");
  const wMm = c.width / pxPerMm, hMm = c.height / pxPerMm;
  const raw = await api.tracePng(data, x - pad / pxPerMm, y - pad / pxPerMm, wMm, hMm, 0.5);
  // smooth the pixel outline into real curves (half a render pixel of tolerance)
  return api.fitCurves(raw, Math.max(0.01, 0.5 / pxPerMm), 45).catch(() => raw);
}

/**
 * Vertical text: each character upright, one under the other (a step of the text size plus the letter
 * spacing), each line a column, columns left to right (a pitch of the size × line spacing), or right to left
 * when the text has Chinese, Japanese or Korean letters. Alignment
 * puts shorter columns at the top, middle or bottom.
 */
/** Chinese, Japanese or Korean letters: vertical text in those scripts runs its columns right to left. */
export const columnsRightToLeft = (content: string) => /[\u1100-\u11ff\u3040-\u30ff\u3100-\u312f\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/.test(content);

async function verticalPaths(spec: TextSpec, x: number, y: number) {
  const pxPerMm = Math.max(8, Math.min(40, 1200 / spec.size));
  const fontPx = spec.size * pxPerMm;
  const font = `${spec.italic ? "italic " : ""}${spec.bold ? "bold " : ""}${fontPx}px "${spec.font}", sans-serif`;
  const cols = spec.content.split("\n").map((l) => Array.from(l));
  const step = Math.max(fontPx * 0.2, fontPx + (spec.letterSpacing ?? 0) * pxPerMm);
  const pitch = fontPx * (spec.lineSpacing ?? 1.2);
  const lens = cols.map((c) => (c.length ? (c.length - 1) * step + fontPx : 0));
  const tall = Math.max(fontPx, ...lens);
  const pad = Math.ceil(fontPx * 0.5);
  const c = document.createElement("canvas");
  c.width = Math.ceil((cols.length - 1) * pitch + fontPx + pad * 2);
  c.height = Math.ceil(tall + fontPx * 0.4 + pad * 2);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#000";
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const align = spec.align ?? "left";
  const rtl = columnsRightToLeft(spec.content);
  cols.forEach((col, k) => {
    const i = rtl ? cols.length - 1 - k : k;
    const shift = align === "center" ? (tall - lens[k]) / 2 : align === "right" ? tall - lens[k] : 0;
    col.forEach((ch, j) => { if (ch.trim()) ctx.fillText(ch, pad + i * pitch + fontPx / 2, pad + shift + j * step); });
  });
  const raw = await api.tracePng(c.toDataURL("image/png"), x - pad / pxPerMm, y - pad / pxPerMm, c.width / pxPerMm, c.height / pxPerMm, 0.5);
  return api.fitCurves(raw, Math.max(0.01, 0.5 / pxPerMm), 45).catch(() => raw);
}

/** Add a text at (x, y); returns its id (null if it couldn't be drawn). */
export async function addText(x: number, y: number, spec?: TextSpec): Promise<string | null> {
  const s: TextSpec = spec ?? defaultText(getPrefs());
  try {
    const paths = await textToPaths(s, x, y);
    const it: VectorItem = { kind: "vector", id: newId(), layerId: layerFor("fill"), name: `Text “${s.content.slice(0, 16)}”`, paths, text: s };
    addItems([it]);
    return it.id;
  } catch (e) {
    toast(String(e), "error");
    return null;
  }
}

/**
 * Texts resized or turned before PiLight kept their settings in step (before 2026-12-03) have letters of
 * another size or angle than their settings say. A text's outlines come out the same every time, so a fresh
 * copy, matched point for point, gives the real size and angle: put them in its settings, so typing in it
 * keeps it as it looks. Stretched or mirrored texts don't match evenly and are left alone.
 */
export async function syncTextSize(id: string) {
  const it = getState().doc.items.find((i) => i.id === id);
  if (!it || it.kind !== "vector" || !it.text || it.text.onPath) return;
  const t = it.text;
  const F = (await textToPaths(t, 0, 0)).flatMap((p) => p.pts);
  const C = it.paths.flatMap((p) => p.pts);
  if (F.length < 2 || F.length !== C.length) return;
  // the point furthest from the first gives the steadiest angle and scale
  let j = 1, far = 0;
  F.forEach((q, i) => { const d = Math.hypot(q.x - F[0].x, q.y - F[0].y); if (d > far) { far = d; j = i; } });
  if (far < 1e-6) return;
  const k = Math.hypot(C[j].x - C[0].x, C[j].y - C[0].y) / far;
  const th = Math.atan2(C[j].y - C[0].y, C[j].x - C[0].x) - Math.atan2(F[j].y - F[0].y, F[j].x - F[0].x);
  const c = Math.cos(th) * k, sn = Math.sin(th) * k;
  const fits = F.every((q, i) => {
    const dx = q.x - F[0].x, dy = q.y - F[0].y;
    return Math.hypot(C[0].x + dx * c - dy * sn - C[i].x, C[0].y + dx * sn + dy * c - C[i].y) <= far * k * 0.01;
  });
  if (!fits || !(k > 0)) return;
  let deg = ((((th * 180) / Math.PI) % 360) + 540) % 360 - 180;
  if (Math.abs(deg) < 0.05) deg = 0;
  if (Math.abs(k - 1) < 0.005 && Math.abs(deg - (t.rotation ?? 0)) < 0.05) return;
  const { rotation: _r, ...rest } = t;
  const text: TextSpec = { ...rest, size: t.size * k, ...(t.letterSpacing ? { letterSpacing: t.letterSpacing * k } : {}), ...(deg ? { rotation: deg } : {}) };
  updateItems([id], (o) => ({ ...(o as VectorItem), text }));
}

/** The newest settings asked for each text, while its re-render is still under way. */
const wanted = new Map<string, TextSpec>();

/** Change some of a text's settings, on top of the newest ones (words just typed may still be re-rendering). */
export function patchText(id: string, patch: Partial<TextSpec>) {
  const it = getState().doc.items.find((i) => i.id === id);
  const cur = wanted.get(id) ?? (it?.kind === "vector" ? it.text : undefined);
  if (cur) {
    const next = { ...cur, ...patch };
    // Typing and editing a text's path should not change the style for new text.
    if (["font", "size", "bold", "italic", "optimized", "orientation", "align", "lineSpacing", "letterSpacing"].some((k) => Object.hasOwn(patch, k))) {
      rememberTextStyle(next);
    }
    return editText(id, next);
  }
}

export async function editText(id: string, spec: TextSpec) {
  wanted.set(id, spec);
  try {
    await renderText(id, spec);
  } finally {
    if (wanted.get(id) === spec) wanted.delete(id);
  }
}

async function renderText(id: string, spec: TextSpec) {
  const it = getState().doc.items.find((i) => i.id === id);
  if (!it || it.kind !== "vector") return;
  const now = await rendered(it, spec);
  updateItems([id], (o) => ({ ...(o as VectorItem), ...now }));
}

/** The text shown in a font that isn't picked yet: the text as it was, and as it's shown */
let trying: { id: string; was: VectorItem; shown: Item } | null = null;
let tryNo = 0;
/** Show a text in `font` while the font list is open, without changing it for good (no undo step); null puts it back.
 *  Nothing is put back over a change made meanwhile. */
export async function tryFont(id: string, font: string | null) {
  const no = ++tryNo;
  const swap = (from: Item, to: Item) => {
    const doc = getState().doc;
    if (!doc.items.includes(from)) return false;
    preview({ ...doc, items: doc.items.map((i) => (i === from ? to : i)) });
    return true;
  };
  if (trying && (font === null || trying.id !== id)) {
    swap(trying.shown, trying.was);
    trying = null;
  }
  if (font === null) return;
  const it = trying?.was ?? getState().doc.items.find((i) => i.id === id);
  if (it?.kind !== "vector" || !it.text) return;
  const now = await rendered(it, { ...it.text, font }).catch(() => null);
  // another font, or the list closed, meanwhile
  if (!now || no !== tryNo) return;
  const shown = { ...it, ...now };
  trying = swap(trying?.shown ?? it, shown) ? { id, was: it, shown } : null;
}

/** A text's outlines, settings and name with other settings */
async function rendered(it: VectorItem, spec: TextSpec): Promise<Pick<VectorItem, "paths" | "text" | "name">> {
  // a turned text is re-drawn upright and turned back about the same point, so it stays put
  const { rotation: _r, ...plainSpec } = spec;
  const up = uprightText(it);
  const turned = spec.onPath ? undefined : it.text?.rotation;
  const b = unionBox([{ ...it, paths: up.paths }]) ?? itemBox(it);
  const flat = keepAnchor(await textToPaths(plainSpec, b.minX, b.minY), b, plainSpec);
  const paths = turnPaths(flat, up.cx, up.cy, up.deg);
  const text: TextSpec = turned ? { ...plainSpec, rotation: turned } : plainSpec;
  return { paths, text, name: `Text “${spec.content.slice(0, 16)}”` };
}

/**
 * Re-rendered text stays where it was: the top edge holds, and the left edge,
 * center or right edge holds to match its alignment (text on a path follows its curve instead).
 */
export function keepAnchor(paths: Path[], before: BBox, spec: TextSpec): Path[] {
  if (spec.onPath || !isFinite(before.minX)) return paths;
  const nb = unionBox([{ kind: "vector", id: "", layerId: "", name: "", paths } as VectorItem]);
  if (!nb) return paths;
  const align = spec.align ?? "left";
  // vertical text: the left edge holds (the right one if its columns run right to left), and the top, middle or bottom to match its alignment
  const along = (lo: number, hi: number, nlo: number, nhi: number) => (align === "center" ? (lo + hi) / 2 - (nlo + nhi) / 2 : align === "right" ? hi - nhi : lo - nlo);
  const vert = spec.orientation === "vertical";
  // (columns right to left hold the right edge)
  const dx = vert ? (columnsRightToLeft(spec.content) ? before.maxX - nb.maxX : before.minX - nb.minX) : along(before.minX, before.maxX, nb.minX, nb.maxX);
  const dy = vert ? along(before.minY, before.maxY, nb.minY, nb.maxY) : before.minY - nb.minY;
  return paths.map((p) => ({ ...p, pts: p.pts.map((q) => ({ x: q.x + dx, y: q.y + dy })), ...(p.nodes ? { nodes: p.nodes.map((n) => mapNode(n, (q) => ({ x: q.x + dx, y: q.y + dy }))) } : {}) }));
}

// ---------------------------------------------------------------- QR codes / barcodes

export const BAR_NAMES: Record<BarKind, string> = {
  qr: "QR code", microqr: "Micro QR", datamatrix: "Data Matrix", code128: "Code 128", code39: "Code 39", code93: "Code 93",
  codabar: "Codabar", itf: "Interleaved 2 of 5", ean13: "EAN-13", ean8: "EAN-8", upca: "UPC-A",
};
/** the square codes (modules), as against bars */
export const is2dBarcode = (k: BarKind) => k === "qr" || k === "microqr" || k === "datamatrix";

/** Outline of a barcode with variable-text tokens filled in, top-left at (x, y). */
export function barcodePaths(spec: BarcodeSpec, x: number, y: number) {
  const data = expand(spec.data, getState().doc.vars ?? defaultVars());
  return api.barcodePaths({ ...spec, data, x, y });
}

export const defaultBarcode = (): BarcodeSpec => ({ kind: "qr", data: "https://", module: 1, height: 15, ec: "M", invert: false, quiet: true, x: 0, y: 0 });

export async function addBarcode(spec: BarcodeSpec) {
  const m = getState().machine;
  const x = m ? workArea(m).w / 2 - 15 : 20, y = m ? workArea(m).h / 2 - 15 : 20;
  try {
    const paths = await barcodePaths(spec, x, y);
    const it: VectorItem = { kind: "vector", id: newId(), layerId: layerFor("fill"), name: `${BAR_NAMES[spec.kind]} “${spec.data.slice(0, 20)}”`, paths, barcode: { ...spec, x, y } };
    addItems([it]);
  } catch (e) {
    toast(String(e), "error");
  }
}

export async function editBarcode(id: string, spec: BarcodeSpec) {
  const it = getState().doc.items.find((i) => i.id === id);
  if (!it || it.kind !== "vector") return;
  const b = itemBox(it);
  try {
    const paths = await barcodePaths(spec, b.minX, b.minY);
    updateItems([id], (o) => ({ ...(o as VectorItem), paths, barcode: { ...spec, x: b.minX, y: b.minY }, name: `${BAR_NAMES[spec.kind]} “${spec.data.slice(0, 20)}”` }));
  } catch (e) {
    toast(String(e), "error");
  }
}

// ---------------------------------------------------------------- text on a path

/** The selected text item and the shape it would follow, if the selection is exactly that pair. */
export function textAndGuide(items: Item[] = selectedItems()) {
  if (items.length !== 2) return null;
  const text = items.find((i): i is VectorItem => i.kind === "vector" && !!i.text);
  const shape = items.find((i) => i !== text);
  if (!text || !shape || shape.kind !== "vector" || !shape.paths.length) return null;
  return { text, shape };
}

/** Lay the selected text along the other selected shape, which goes along inside the text (pathText.ts). */
export async function putTextOnPath() {
  const pair = textAndGuide();
  if (!pair) return toast(tr("Select one text item and the shape it should follow."), "error");
  const { text, shape } = pair;
  const spec: TextSpec = { ...text.text!, onPath: { guide: guideOf(shape), offset: 0, spacing: 0, lift: 0, flip: false, shape: keptShape(shape) } };
  await swapText(text, spec, [shape.id], isPathText(text) ? oldShape(text) : []);
}

/** Back to straight text, at the top-left of where it was. Its path is an object of its own again, unless `keep` is off. */
export async function takeTextOffPath(id: string, keep = true) {
  const it = getState().doc.items.find((i) => i.id === id);
  if (!isPathText(it)) return;
  const { onPath, ...spec } = it.text;
  await swapText(it, spec, onPath.shown ? [onPath.shown] : [], keep ? oldShape(it) : []);
}

/** The shape a text hides, to go back in the design (none for a text put on a path before they were kept) */
const oldShape = (it: PathText) => (it.text.onPath.shape ? [pathItem(it, newId(), getState().doc)] : []);

/** Change a text's settings, and take objects out of the design or put some in before it, as one step to undo. */
async function swapText(it: VectorItem, spec: TextSpec, out: string[], add: VectorItem[]) {
  try {
    const now = await rendered(it, spec);
    const { doc } = getState();
    commit({ ...doc, items: doc.items.flatMap((o) => (o.id === it.id ? [...add, { ...(o as VectorItem), ...now }] : out.includes(o.id) ? [] : [o])) }, { selection: [it.id], tool: "select" });
  } catch (e) {
    toast(String(e), "error");
  }
}

/** Put a text's path in the design to be edited; the text follows it, and it's hidden again when something else is selected. */
export function editTextPath(id: string) {
  const { doc } = getState();
  const it = doc.items.find((i) => i.id === id);
  if (!isPathText(it) || it.text.onPath.shown) return;
  void lettersFor(it); // so the text follows as soon as it can
  const path = pathItem(it, newId(), doc);
  const text: VectorItem = { ...it, text: { ...it.text, onPath: { ...it.text.onPath, shape: path, shown: path.id } } };
  // not a step to undo: nothing has changed yet
  setState({ doc: { ...doc, items: doc.items.flatMap((i) => (i.id === id ? [text, path] : [i])) }, selection: [path.id], tool: "select" });
}

/** The letters of the texts whose paths are being edited, by what they depend on (null while they're being made) */
const letters = new Map<string, Glyph[] | null>();
const lettersKey = ({ text: s }: PathText) => JSON.stringify([expand(s.content, getState().doc.vars ?? defaultVars()), s.font, s.size, s.bold, s.italic]);
async function lettersFor(it: PathText) {
  const key = lettersKey(it);
  if (letters.has(key)) return;
  if (letters.size > 20) letters.clear();
  letters.set(key, null);
  letters.set(key, await glyphsFor({ ...it.text, content: expand(it.text.content, getState().doc.vars ?? defaultVars()) }).catch(() => []));
  seen = null;
  follow(); // what waited for them
}

// texts follow their paths, whatever changes them
let seen: [Doc, string[]] | null = null;
function follow() {
  const { doc, selection } = getState();
  if (seen?.[0] === doc && seen[1] === selection) return;
  seen = [doc, selection];
  const next = followPaths(doc, selection, (it) => {
    void lettersFor(it);
    return letters.get(lettersKey(it)) ?? null;
  });
  if (next !== doc) setState({ doc: next });
}
subscribeStore(follow);

// Picking an existing text to type in also makes its style the next default.
let editingText: string | null = null;
subscribeStore(() => {
  const id = getState().textEditId;
  if (id === editingText) return;
  editingText = id;
  const item = id ? getState().doc.items.find((i) => i.id === id) : undefined;
  if (item?.kind === "vector" && item.text) rememberTextStyle(item.text);
});
