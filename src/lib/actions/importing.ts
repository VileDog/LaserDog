// Opening files: pictures (cached, turned gray) and vector imports placed on the work area.
import { t } from "../i18n";
import { workArea } from "../workArea";
import { fmtSizeU } from "../units";
import { getPrefs } from "../prefs";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { translate, unionBox } from "../geom";
import { parseSvg, type SvgElement } from "../svg";
import { addItems, getState, layerFor, newId, ownImageLayer, setState, toast } from "../store";
import type { ImageItem, VectorItem } from "../types";
import { importLightBurn } from "./lightburn";
import { openLaserBackup } from "./backup";

// ---------------------------------------------------------------- images

/** Display cache: imageId → data URL + decoded element. */
export const imageCache = new Map<string, { dataUrl: string; el: HTMLImageElement }>();

/** Load a picture for display. Color pictures are shown (and saved) in gray, the way they engrave,
 *  unless Preferences ▸ Workspace ▸ "Convert color images to grayscale" is off. */
export async function cacheImage(id: string, dataUrl: string) {
  const url = getPrefs().grayImports ? await toGray(dataUrl) : dataUrl;
  const el = new Image();
  el.src = url;
  imageCache.set(id, { dataUrl: url, el });
  el.onload = () => setState({}); // trigger redraw
}

/** The picture in gray, using the same brightness weights as the engraving (raster.rs decode_gray).
 *  Already-gray pictures, and ones the browser can't draw, come back unchanged. */
function toGray(dataUrl: string): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(dataUrl);
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, c.width, c.height);
        const d = data.data;
        let color = false;
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          if (r !== g || g !== b) {
            color = true;
            const y = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
            d[i] = d[i + 1] = d[i + 2] = y;
          }
        }
        if (!color) return resolve(dataUrl);
        ctx.putImageData(data, 0, 0);
        // photos stay JPEG (smaller projects); anything that may be transparent stays PNG
        resolve(/^data:image\/jpe?g/i.test(dataUrl) ? c.toDataURL("image/jpeg", 0.92) : c.toDataURL("image/png"));
      } catch {
        resolve(dataUrl);
      }
    };
    img.src = dataUrl;
  });
}

/** A picture file's type, by its name (undefined: not a picture PiLight reads). */
export const pictureType = (name: string): string | undefined => {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", bmp: "image/bmp", gif: "image/gif", tif: "image/tiff", tiff: "image/tiff", webp: "image/webp" } as Record<string, string>)[ext];
};

// ---------------------------------------------------------------- import

export async function importFile(path: string) {
  const name = path.split(/[\\/]/).pop() || path;
  const ext = name.split(".").pop()?.toLowerCase();
  try {
    if (ext === "lbrn" || ext === "lbrn2") return await importLightBurn(path);
    // a laser device file dropped on the window installs it, after checking it and showing what it adds
    if (ext === "pidev") return await import("../pidev/installed").then((d) => d.importLaserDevice(path));
    // a laser backup: shows what's in it and asks before changing anything
    if (ext === "pilaser") return await openLaserBackup(path);
    if (ext === "svg") {
      const text = await api.readText(path);
      const r = parseSvg(text);
      if (!r.paths.length) return toast(t("No drawable shapes found in that SVG."), "error");
      placeSvg(name, r.elements);
      if (r.skipped) toast(t("Imported {name}. {skipped} text/image element(s) skipped — convert text to paths first.", { name: String(name), skipped: String(r.skipped) }));
      else toast(r.elements.length > 1 ? t("Imported {name}: {n} shapes, grouped", { name, n: r.elements.length }) : t("Imported {name}", { name: String(name) }));
      return;
    }
    if (ext === "pdf" || ext === "ai") {
      const count = await api.pdfPageCount(path).catch(() => 1);
      if (count > 1) {
        setState({ pdfPicker: { path, name, count } });
        return;
      }
    }
    if (ext === "dxf" || ext === "pdf" || ext === "ai") {
      placeVector(name, [{ label: "", r: await api.importVector(path) }]);
      return;
    }
    const mime = pictureType(name);
    if (!mime) return toast(t("Can't import .{ext} files (supported: SVG, DXF, PDF, AI, LightBurn projects and bitmaps).", { ext: String(ext) }), "error");
    const { item, px } = await pictureItem(name, await api.readB64(path), mime);
    addItems([item]);
    toast(t("Imported {name} ({w}×{h} px)", { name: String(name), w: String(px.w), h: String(px.h) }));
  } catch (e) {
    toast(String(e), "error");
  }
}

/** A picture (base64 of its file) as an object in the middle of the work area, at its usual size; not in the design yet. */
export async function pictureItem(name: string, b64: string, mime: string, layerId?: string): Promise<{ item: ImageItem; px: { w: number; h: number } }> {
  const { w: bedW, h: bedH } = workArea(getState().machine);
  const info = await api.importImage(b64);
  await cacheImage(info.id, `data:${mime};base64,${b64}`);
  // sized at the Preferences resolution (254 dpi = 0.1 mm per pixel); optionally shrunk to fit 60 % of the bed
  const mmPerPx = 25.4 / getPrefs().imageDpi;
  let w = info.w * mmPerPx, h = info.h * mmPerPx;
  const k = getPrefs().fitImports ? Math.min(1, (bedW * 0.6) / w, (bedH * 0.6) / h) : 1;
  w *= k; h *= k;
  const item: ImageItem = {
    kind: "image", id: newId(), layerId: layerId ?? (getPrefs().imageOwnLayer ? ownImageLayer() : layerFor("image")), name, imageId: info.id,
    x: (bedW - w) / 2, y: (bedH - h) / 2, w, h, brightness: 0, contrast: 0, gamma: 1, invert: false,
    // Preferences ▸ Workspace ▸ Imported images: its own center anchor, else the current one (addItems)
    ...(getPrefs().centerAnchorOnImport ? { anchor: [0.5, 0.5] as [number, number] } : {}),
  };
  return { item, px: info };
}

/** Add an SVG's elements: an object each, all in one group (the user, 2026-12-18), so one Ungroup, or Enter Group, gets
 *  to them. The file's own groups aren't kept: they'd be in the way of that. */
export function placeSvg(name: string, elements: SvgElement[]) {
  const { w: bedW, h: bedH } = workArea(getState().machine);
  const layerId = layerFor("line");
  const group = elements.length > 1 ? { groupId: newId("g") } : {};
  const items = elements.map((e): VectorItem => ({ kind: "vector", id: newId(), layerId, name: elements.length > 1 && e.name ? `${name} · ${e.name}` : name, paths: e.paths, ...group }));
  const b = unionBox(items);
  if (!b) return;
  // keep SVG placement if it fits, otherwise center it
  const fits = b.minX >= 0 && b.minY >= 0 && b.maxX <= bedW && b.maxY <= bedH;
  addItems(fits ? items : items.map((it) => translate(it, bedW / 2 - (b.minX + b.maxX) / 2, bedH / 2 - (b.minY + b.maxY) / 2)));
}

export type VectorImport = Awaited<ReturnType<typeof api.importVector>>;

/**
 * Add imported vector artwork. Several parts (PDF pages) are laid out left to
 * right with a gap; the whole set is centered on the bed when it fits.
 */
export function placeVector(name: string, parts: { label: string; r: VectorImport }[]) {
  const m = getState().machine;
  const { w: bedW, h: bedH } = workArea(m);
  const gap = 10;
  const totalW = parts.reduce((w, p) => w + p.r.widthMm, 0) + gap * (parts.length - 1);
  const totalH = Math.max(...parts.map((p) => p.r.heightMm));
  let x = Math.max(0, (bedW - totalW) / 2);
  const y0 = Math.max(0, (bedH - totalH) / 2);
  const all: VectorItem[] = [];
  for (const { label, r } of parts) {
    const gid = r.groups.length > 1 || parts.length > 1 ? newId("g") : undefined;
    for (const [group, paths] of r.groups) {
      const parts2 = [name, label, r.groups.length > 1 ? group : ""].filter(Boolean);
      const it: VectorItem = { kind: "vector", id: newId(), layerId: layerFor("line"), name: parts2.join(" · "), paths, ...(gid ? { groupId: gid } : {}) };
      all.push(translate(it, x, y0) as VectorItem);
    }
    x += r.widthMm + gap;
  }
  addItems(all);
  const big = totalW > bedW || totalH > bedH;
  const warnings = [...new Set(parts.flatMap((p) => p.r.warnings).filter((w) => !w.startsWith("Imported page")))];
  const notes = [
    parts.length > 1 ? t("{length} pages side by side, each grouped", { length: String(parts.length) }) : fmtSizeU(totalW, totalH, getState().units, getState().units === "in" ? 2 : 1),
    parts.length === 1 && parts[0].r.groups.length > 1 ? t("{v} layers, grouped", { v: String(parts[0].r.groups.length) }) : "",
    ...warnings,
    big ? t("It's larger than the work area — scale it down or check the units.") : "",
  ].filter(Boolean);
  toast(t("Imported {name}: {v}", { name: String(name), v: String(notes.join(" · ")) }), big ? "error" : "info");
}

export async function importDialog() {
  const r = await open({
    multiple: true,
    filters: [
      { name: "Artwork", extensions: ["svg", "dxf", "pdf", "ai", "lbrn2", "lbrn", "png", "jpg", "jpeg", "bmp", "gif", "tif", "tiff", "webp"] },
      { name: "LightBurn Project", extensions: ["lbrn2", "lbrn"] },
    ],
  });
  if (!r) return;
  for (const p of Array.isArray(r) ? r : [r]) await importFile(p);
}

export async function importLightBurnDialog() {
  const paths = await open({ multiple: true, filters: [{ name: "LightBurn Project", extensions: ["lbrn2", "lbrn"] }] });
  if (!paths) return;
  for (const path of Array.isArray(paths) ? paths : [paths]) await importFile(path);
}
