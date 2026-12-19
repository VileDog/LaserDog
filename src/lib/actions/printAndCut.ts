// Print & Cut: registration marks, aligning to a print, exporting the artwork.
import { t as tr } from "../i18n";
import { fmtLen } from "../units";
import { save } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { itemBox, mapItem, translate, unionBox } from "../geom";
import { commit, getState, makeLayer, newId, selectedItems, toast } from "../store";
import { apply as applySim, fitTwoPoints, lengthError, markPaths } from "../printCut";
import type { Item, Path, Pt, VectorItem } from "../types";
import { imageCache } from "./importing";

// ---------------------------------------------------------------- Print & Cut

const MARK_LAYER = "Registration marks";
const centreOf = (it: Item) => { const b = itemBox(it); return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }; };

/** Add two registration marks diagonally round the selection (or everything), on a layer that isn't burned. */
export function addRegistrationMarks() {
  const st = getState();
  const pool = st.selection.length ? selectedItems() : st.doc.items;
  const b = unionBox(pool);
  if (!b) return toast(tr("Add the artwork first, then the marks go round it."), "error");
  const gap = 8;
  const p1 = { x: b.minX - gap, y: b.minY - gap }, p2 = { x: b.maxX + gap, y: b.maxY + gap };
  let doc = st.doc;
  let layer = doc.layers.find((l) => l.name === MARK_LAYER);
  if (!layer) {
    layer = makeLayer(doc.layers.length, { name: MARK_LAYER, color: "#9aa3ad", mode: "line", enabled: false });
    doc = { ...doc, layers: [...doc.layers, layer] };
  }
  const gid = newId("g");
  const marks: VectorItem[] = [p1, p2].map((p, i) => ({ kind: "vector", id: newId(), layerId: layer!.id, name: `Registration mark ${i + 1}`, paths: markPaths(p.x, p.y), groupId: gid }));
  commit({ ...doc, items: [...doc.items.filter((i) => !(i.kind === "vector" && i.name.startsWith("Registration mark"))), ...marks], regMarks: { p1, p2 } });
  toast(tr("Added two registration marks (on a layer that isn't burned). Export the artwork as SVG to print it with the marks."));
}

/** Use the two selected items (e.g. marks in imported artwork) as the registration marks, by their centers. */
export function useSelectedAsMarks() {
  const sel = selectedItems();
  if (sel.length !== 2) return toast(tr("Select exactly the two printed marks."), "error");
  // mark 1 is the top-left one
  const [a, b] = sel.map(centreOf).sort((p, q) => p.x + p.y - (q.x + q.y));
  commit({ ...getState().doc, regMarks: { p1: a, p2: b } });
  toast(tr("Those two are now the registration marks."));
}

/**
 * Move the artwork onto the print: the design's marks go where the laser found
 * them (m1, m2). Everything moves, marks included, so the canvas shows the
 * print where it really is.
 */
export function alignToPrint(m1: Pt, m2: Pt, allowScale: boolean) {
  const doc = getState().doc;
  if (!doc.regMarks) return toast(tr("Set up the registration marks first."), "error");
  const t = fitTwoPoints(doc.regMarks.p1, doc.regMarks.p2, m1, m2, allowScale);
  const f = (p: Pt) => applySim(t, p);
  commit({ ...doc, items: doc.items.map((it) => mapItem(it, f)), regMarks: { p1: f(doc.regMarks.p1), p2: f(doc.regMarks.p2) } });
  const err = lengthError(doc.regMarks.p1, doc.regMarks.p2, m1, m2);
  toast(
    tr("Aligned: turned {v}°", { v: String(((t.angle * 180) / Math.PI).toFixed(2)) }) +
      (allowScale ? tr(", scaled {v} %", { v: String(((t.scale - 1) * 100).toFixed(2)) }) : Math.abs(err) > 0.3 ? (" " + tr("— the marks measured {err} {v} than designed; turn on \"Allow scale\" if your printer shrinks prints", { err: String(fmtLen(err, getState().units)), v: String(err > 0 ? tr("further apart") : "closer") })) : "") +
      tr(". Frame to check, then cut."),
  );
}

/** Artwork as an SVG at true size (mm), for printing: images embedded, fills black, lines and marks as hairlines. */
export async function exportArtworkSvg() {
  const doc = getState().doc;
  const b = unionBox(doc.items);
  if (!b) return toast(tr("Nothing to export."), "error");
  const pad = 5;
  const x0 = b.minX - pad, y0 = b.minY - pad, w = b.maxX - b.minX + 2 * pad, h = b.maxY - b.minY + 2 * pad;
  const mode = (it: Item) => doc.layers.find((l) => l.id === it.layerId)?.mode ?? "line";
  const d = (ps: Path[]) => ps.map((p) => `M${p.pts.map((q) => `${(q.x - x0).toFixed(3)} ${(q.y - y0).toFixed(3)}`).join("L")}${p.closed ? "Z" : ""}`).join("");
  const body = doc.items
    .map((it) => {
      if (it.kind === "image") {
        const src = imageCache.get(it.imageId)?.dataUrl;
        if (!src) return "";
        const cx = it.x + it.w / 2 - x0, cy = it.y + it.h / 2 - y0;
        const tf = `rotate(${it.rotation ?? 0} ${cx} ${cy}) translate(${cx} ${cy}) scale(${it.flipX ? -1 : 1} ${it.flipY ? -1 : 1}) translate(${-cx} ${-cy})`;
        return `<image href="${src}" x="${it.x - x0}" y="${it.y - y0}" width="${it.w}" height="${it.h}" preserveAspectRatio="none" transform="${tf}"/>`;
      }
      return mode(it) === "line"
        ? `<path d="${d(it.paths)}" fill="none" stroke="#000" stroke-width="0.2"/>`
        : `<path d="${d(it.paths)}" fill="#000" fill-rule="evenodd"/>`;
    })
    .join("\n");
  const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(3)}mm" height="${h.toFixed(3)}mm" viewBox="0 0 ${w.toFixed(3)} ${h.toFixed(3)}">\n${body}\n</svg>\n`;
  const path = await save({ filters: [{ name: "SVG", extensions: ["svg"] }], defaultPath: "artwork.svg" });
  if (!path) return;
  await api.writeText(path, svg);
  toast(tr("Exported {v} — print it at 100 % (actual size).", { v: String(path.split(/[\\/]/).pop()) }));
}
