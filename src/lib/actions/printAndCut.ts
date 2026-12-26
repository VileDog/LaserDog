// Print & Cut: registration marks, aligning to a print, exporting the artwork.
import { t as tr } from "../i18n";
import { fmtLen } from "../units";
import { save } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { imageToWorld, mapItem, unionBox } from "../geom";
import { freeLayerColor } from "../layerColors";
import { modePatch } from "../layerMode";
import { onJobEnd } from "../jobLog";
import { withoutShownPaths } from "../pathText";
import { commit, finishEdit, getState, makeLayer, newId, selectedItems, setState, toast } from "../store";
import { patchMachine } from "../machineSettings";
import {
  apply as applySim, cutAround, cutLayer, fitTwoPoints, lengthError, markPaths, marksOf, onlyCutLine, runFor, runsOnlyCutLine, twoMarks, withoutCutLine, type CutLineOptions, type PrintCutRun,
} from "../printCut";
import type { Doc, ImageItem, Item, Machine, MarkSpots, Path, Pt, VectorItem } from "../types";
import { simulating } from "../connKinds";
import { bedPicture, hasBedPhoto, isStill, photoIsOld, takePhoto } from "../cameraRuntime";
import { findMarkNear, findMarks, type MarkShape } from "../findMarks";
import { imageCache } from "./importing";
import { dotFrames, frameJob, jog, startJob } from "./laser";

// ---------------------------------------------------------------- Print & Cut

const MARK_LAYER = "Registration marks";

/** The layer marks go on, which isn't burned; made when there isn't one yet. */
function markLayer(doc: Doc): { doc: Doc; id: string } {
  const have = doc.layers.find((l) => l.name === MARK_LAYER);
  if (have) return { doc, id: have.id };
  const layer = makeLayer(doc.layers.length, { name: MARK_LAYER, color: "#9aa3ad", mode: "line", enabled: false });
  return { doc: { ...doc, layers: [...doc.layers, layer] }, id: layer.id };
}

/** The design with no marks: PiLight's own are taken off, picked ones go back to the layers they were on, and the marks'
 *  layer goes when nothing is left on it. */
function withoutMarks(doc: Doc): Doc {
  const from = doc.regMarks?.from ?? {};
  const there = new Set(doc.layers.map((l) => l.id));
  const items = doc.items
    .filter((i) => !(i.kind === "vector" && i.name.startsWith("Registration mark")))
    .map((i) => (there.has(from[i.id]) ? { ...i, layerId: from[i.id] } : i));
  const layers = doc.layers.filter((l) => l.name !== MARK_LAYER || items.some((i) => i.layerId === l.id));
  return { ...doc, layers: layers.length ? layers : doc.layers, items, regMarks: undefined };
}

/** Reset: forget the marks and take the cut line off, to start again. The artwork stays where it is. */
export function resetPrintAndCut() {
  commit(withoutMarks(withoutCutLine(getState().doc)), { printCut: null, ...stillActive() });
}

/** The layer that's active once the cut line's is gone. */
const stillActive = () => {
  const { doc, activeLayerId } = getState();
  return doc.cutLine && activeLayerId.split("~")[0] === doc.cutLine.layer ? { activeLayerId: doc.layers.find((l) => l.id !== doc.cutLine!.layer)?.id ?? "" } : {};
};

/** Add two registration marks diagonally round the selection (or everything), on a layer that isn't burned. */
export function addRegistrationMarks() {
  const st = getState();
  const pool = cutAround(st.doc, st.selection);
  const b = unionBox(pool);
  if (!b) return toast(tr("Add the artwork first, then the marks go round it."), "error");
  const gap = 8;
  const p1 = { x: b.minX - gap, y: b.minY - gap }, p2 = { x: b.maxX + gap, y: b.maxY + gap };
  const { doc, id: layerId } = markLayer(withoutMarks(st.doc));
  const gid = newId("g");
  const marks: VectorItem[] = [p1, p2].map((p, i) => ({ kind: "vector", id: newId(), layerId, name: `Registration mark ${i + 1}`, paths: markPaths(p.x, p.y), groupId: gid }));
  commit({ ...doc, items: [...doc.items, ...marks], regMarks: { p1, p2, ids: [[marks[0].id], [marks[1].id]] } });
  toast(tr("Added two registration marks (on a layer that isn't burned). Export the artwork as SVG to print it with the marks."));
}

/** Use the two selected marks (e.g. in imported artwork) as the registration marks, by their centers. They're printed
 *  already, so they go on the layer that isn't burned. */
export function useSelectedAsMarks() {
  const two = twoMarks(selectedItems());
  if (!two) return toast(tr("Select exactly the two printed marks."), "error");
  const ids: [string[], string[]] = [two[0].map((i) => i.id), two[1].map((i) => i.id)];
  const mine = new Set(ids.flat());
  // marks picked before go back to their layers; PiLight's own two, picked again, stay
  const old = getState().doc;
  const own = two.flat().some((i) => i.name.startsWith("Registration mark"));
  const { doc, id: layerId } = markLayer(own ? old : withoutMarks(old));
  const from = Object.fromEntries(doc.items.filter((i) => mine.has(i.id) && i.layerId !== layerId).map((i) => [i.id, i.layerId]));
  const items = doc.items.map((i) => (mine.has(i.id) && i.kind === "vector" ? { ...i, layerId } : i));
  const at = marksOf({ ...doc, items, regMarks: { p1: { x: 0, y: 0 }, p2: { x: 0, y: 0 }, ids } })!;
  commit({ ...doc, items, regMarks: { ...at, ids, from: { ...(own ? old.regMarks?.from : {}), ...from } } });
  toast(tr("Those two are now the registration marks."));
}

const setRun = (patch: Partial<PrintCutRun>) => setState((s) => ({ printCut: { ...runFor(s.doc, s.printCut), ...patch } }));

/** Printed already, or just exported: on to finding the marks. */
export const markPrinted = () => setRun({ printed: true });

/** The head is on a mark: note where that is on the bed. With a red dot beside the beam it's the dot that's on it. */
export function recordMark(which: 1 | 2) {
  const { status, connected, machine } = getState();
  if (!connected || !status?.hasPos || !machine) return toast(tr("The laser hasn't reported where the head is yet. Try again in a moment."), "error");
  const dot = dotFrames(machine) ? machine.redDot! : { x: 0, y: 0 };
  const at = { x: status.x + dot.x, y: status.y + dot.y };
  setRun({ ...(which === 1 ? { m1: at } : { m2: at }), printed: true, aligned: null });
}

// ---- finding the marks in a photo of the bed (the user, 2026-12-23: the xTool P3's head can't be moved from PiLight)

/** How a mark looks printed, about its center: as lines, or also filled for the user's own (PiLight doesn't know which
 *  they printed). None for a mark that's a picture. */
export function markLooks(doc: Doc, which: 1 | 2): MarkShape[] {
  const marks = marksOf(doc), ids = doc.regMarks?.ids?.[which - 1];
  if (!marks || !ids) return [];
  const c = which === 1 ? marks.p1 : marks.p2, its = doc.items.filter((i) => ids.includes(i.id));
  if (its.some((i) => i.kind !== "vector")) return [];
  const paths = its.flatMap((i) => (i as VectorItem).paths).map((p) => ({ closed: p.closed, pts: p.pts.map((q) => ({ x: q.x - c.x, y: q.y - c.y })) }));
  const own = its.every((i) => i.name.startsWith("Registration mark"));
  return [false, true].filter((filled) => !filled || (!own && paths.some((p) => p.closed))).map((filled) => ({ paths, filled }));
}

/** A photo that shows this print: taken now when there's none, or `anew`. False: none came, or the tab was left. */
async function photoOfPrint(anew = false): Promise<boolean> {
  const { tabId, cameraDevice } = getState();
  // a live camera shows what's there now; a still one only what was there then
  if (anew || !hasBedPhoto() || !isStill(cameraDevice)) await takePhoto();
  if (getState().tabId !== tabId) return false;
  setState({ cameraOverlay: true });
  // let the photo be drawn, and the button say it's looking
  await new Promise((r) => setTimeout(r, 40));
  return getState().tabId === tabId;
}
const failed = (e: unknown) => toast(String(e).replace(/^Error: /, ""), "error");

/** Look for both marks in the photo. When they can't be told for certain, the user clicks them. */
export async function findMarksInPhoto(anew = false) {
  try {
    if (!(await photoOfPrint(anew))) return;
    const { doc } = getState(), marks = marksOf(doc), pic = bedPicture();
    if (!marks || !pic) return;
    let why: "none" | "several" = "none";
    const one = markLooks(doc, 1), two = markLooks(doc, 2);
    for (const a of one)
      for (const b of two.filter((q) => q.filled === a.filled || one.length !== two.length)) {
        const f = findMarks(pic, a, b, marks.p1, marks.p2);
        if ("error" in f) { if (f.error === "several") why = "several"; continue; }
        setState({ markPicking: 0 });
        setRun({ m1: f.m1, m2: f.m2, printed: true, aligned: null });
        return toast(tr("Found both marks. Check that the green circles 1 and 2 are on them in the photo."), "info", 7000);
      }
    setState({ markPicking: 1, heightPicking: false });
    toast(why === "several"
      ? tr("More than one pair in the photo could be the marks. Click the middle of mark 1 in the photo, then mark 2.")
      : tr("LaserDog couldn't find the marks in the photo by itself. Click the middle of mark 1 in the photo, then mark 2."), "info", 9000);
  } catch (e) {
    failed(e);
  }
}

/** The next click on the canvas says where this mark is in the photo. */
export async function pickMarkInPhoto(which: 1 | 2) {
  try {
    if (await photoOfPrint()) setState({ markPicking: which, heightPicking: false });
  } catch (e) {
    failed(e);
  }
}

/** The user clicked a mark in the photo: its exact middle if PiLight can make it out, else where they clicked. */
export function markClicked(at: Pt) {
  const { doc, markPicking: which, machine } = getState();
  if (!which || !machine) return;
  setState({ markPicking: 0 });
  if (at.x < 0 || at.y < 0 || at.x > machine.bedW || at.y > machine.bedH) return toast(tr("That point is off the work area."), "error");
  const pic = bedPicture();
  let exact: Pt | null = null;
  if (pic) for (const look of markLooks(doc, which)) exact ??= findMarkNear(pic, look, at);
  setRun({ ...(which === 1 ? { m1: exact ?? at } : { m2: exact ?? at }), printed: true, aligned: null });
  if (which === 1 && !runFor(doc, getState().printCut).m2) setState({ markPicking: 2 });
  if (!exact) toast(tr("LaserDog used the exact spot you clicked. For a better cut, zoom in and pick the mark again."), "info", 6000);
}

/** From mark 1, move the head (beam off) about to where mark 2 should be; how far the print is turned isn't known yet. */
export function goNearMark2() {
  const s = getState(), marks = marksOf(s.doc), m1 = runFor(s.doc, s.printCut).m1;
  if (!marks || !m1 || !s.machine || !s.connected || !s.status?.hasPos) return;
  const dot = dotFrames(s.machine) ? s.machine.redDot! : { x: 0, y: 0 };
  const x = m1.x + marks.p2.x - marks.p1.x - dot.x, y = m1.y + marks.p2.y - marks.p1.y - dot.y;
  if (x < 0 || y < 0 || x > s.machine.bedW || y > s.machine.bedH) return toast(tr("That point is off the work area."), "error");
  jog(x - s.status.x, y - s.status.y, 1, Math.min(s.machine.maxRate || 3000, 3000));
}

const spotsKey = () => (simulating(getState()) ? "simLast" as const : "last" as const);
/** Where the marks were last found on this laser (on the virtual one, where they were there). */
export const lastSpots = (): MarkSpots | undefined => getState().machine?.printCut?.[spotsKey()];

/** The print is where the last one was (a jig, or it hasn't been moved): no need to find its marks again. */
export function useLastSpots() {
  const at = lastSpots();
  if (at) setRun({ m1: at.m1, m2: at.m2, printed: true, aligned: null });
}

/** Prints go in the same place every time: Next Print keeps the alignment. */
export const setJig = (jig: boolean) => patchMachine({ printCut: { ...getState().machine?.printCut, jig } });

/** Another copy of the same print: only the marks have to be found again. The cut line is put back as it was. */
export async function nextPrint() {
  photoIsOld();
  const { m1, m2, aligned, before } = runFor(getState().doc, getState().printCut);
  // in a jig it lies where the last one did: straight on to cutting (the user, 2026-12-22)
  if (getState().machine?.printCut?.jig) setRun({ cutDone: false, finished: false });
  else setRun({ printed: true, m1: null, m2: null, aligned: null, cutDone: false, finished: false, before: aligned ? { m1, m2, aligned } : before });
  const { doc, printCut } = getState(), last = printCut?.cut;
  if (last && !cutLayer(doc)) await makeCutLine(last, last.ids);
}

// ---- the cut line, on a layer of its own that's only there until it has been cut (the user, 2026-12-22)

/** each picture's outline, traced once */
const outlines = new WeakMap<ImageItem, Promise<Path[]>>();
/** What an object covers: a shape's own lines, or round what a picture shows (its frame, if that can't be told). */
function shapeOf(it: Item): Path[] | Promise<Path[]> {
  if (it.kind === "vector") return it.paths;
  let o = outlines.get(it);
  if (!o) {
    const box = (): Path[] => [{ closed: true, pts: [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => imageToWorld(it)({ x: it.x + x * it.w, y: it.y + y * it.h })) }];
    o = api.imageOutline(it).then((p) => (p.length ? p : box()), box);
    outlines.set(it, o);
  }
  return o;
}
const cutPaths = async (items: Item[], o: CutLineOptions) => api.cutLine(await Promise.all(items.map(shapeOf)), o.distance, o.corners, o.holes);

let previews = 0;
/** Show where the cut line would go, without adding it; whether there would be one (null: a newer preview overtook it). */
export async function previewCutLine(o: CutLineOptions): Promise<boolean | null> {
  const seq = ++previews, s = getState();
  const paths = await cutPaths(cutAround(withoutShownPaths(s.doc), s.selection), o).catch(() => []);
  if (seq !== previews || getState().tabId !== s.tabId) return null;
  setState({ boolPreview: paths.length ? { ids: [], paths, lines: true, keep: true } : null });
  return paths.length > 0;
}
export function clearCutPreview() {
  previews++;
  if (getState().boolPreview) setState({ boolPreview: null });
}

/** Put the cut line on its temporary layer, in place of the one there. The layer keeps its settings, also from the last
 *  print's. `ids`: go round these (none: the selection, or everything). */
export async function makeCutLine(o: CutLineOptions, ids = getState().selection) {
  clearCutPreview();
  const s = getState();
  const around = cutAround(withoutShownPaths(s.doc), ids);
  if (!around.length) return toast(tr("Add the artwork first, then the cut line goes round it."), "error");
  try {
    const paths = await cutPaths(around, o);
    if (!paths.length) return toast(o.distance < 0 ? tr("Nothing fits inside at this distance. Try a smaller one.") : tr("There are no closed shapes or pictures to cut round."), "error");
    finishEdit(s, around, () => {
      const doc = getState().doc, run = runFor(doc, getState().printCut);
      const have = cutLayer(doc);
      const layer = have ?? {
        ...(run.cut?.layer ?? makeLayer(doc.layers.length, { ...modePatch("cut"), name: tr("Cut line (temporary)") })),
        id: newId("L"), color: freeLayerColor(doc.layers, run.cut?.layer.color ?? "#ff2d95"), enabled: true,
      };
      const line: VectorItem = { kind: "vector", id: newId(), layerId: layer.id, name: "Cut line", paths };
      const all = around.length === cutAround(withoutShownPaths(doc), []).length;
      commit({
        ...doc,
        layers: [...doc.layers.filter((l) => l.id !== doc.cutLine?.layer || l.id === layer.id), ...(have ? [] : [layer])],
        items: [...doc.items.filter((i) => i.layerId !== doc.cutLine?.layer), line],
        cutLine: { ...doc.cutLine, layer: layer.id },
      }, { activeLayerId: layer.id, selection: [] });
      setRun({ cut: { distance: o.distance, corners: o.corners, holes: o.holes, ids: all ? [] : around.map((i) => i.id), layer }, cutDone: false, finished: false });
    });
  } catch (e) {
    toast(String(e), "error");
  }
}

/** The cut layer's settings are right: on to cutting. */
export const cutLineSet = () => setRun({ cutSet: true });

/** Turn off the output of everything but the cut line. False: there's no cut line. */
function cutOnly(): boolean {
  const { doc, selectedOnly } = getState();
  if (!cutLayer(doc)) { toast(tr("Add the cut line first."), "error"); return false; }
  const only = onlyCutLine(doc);
  if (only !== doc) commit(only);
  if (selectedOnly) setState({ selectedOnly: false }); // "Selected only" would leave the line out
  return true;
}
export const frameCutLine = () => { if (cutOnly()) return frameJob(); };
export const startCutLine = () => {
  if (!cutOnly()) return;
  setRun({ cutDone: false });
  return startJob();
};

/** The cut has run: say what's next. Everything stays set for cutting, for the next print, until Finished is pressed (the
 *  user, 2026-12-22). Call once at startup, after the series runner: a series cuts more than once. */
export function watchCutLine() {
  return onJobEnd((r) => {
    const s = getState();
    if (r !== "finished" || s.series.kind !== "idle" || (s.jobPageId && s.jobPageId !== s.pageId) || !runsOnlyCutLine(s.doc)) return;
    setRun({ cutDone: true });
  });
}

/** Finished with this print and its copies: the cut line's layer goes and the layers turned off for it are on again. The
 *  marks stay (they're never engraved), so Next Print still works later. */
export function finishPrintAndCut() {
  const { doc, selection } = getState(), layer = cutLayer(doc);
  if (!layer) return;
  const gone = new Set(doc.items.filter((i) => i.layerId === layer.id).map((i) => i.id));
  const run = runFor(doc, getState().printCut);
  commit(withoutCutLine(doc), { ...stillActive(), selection: selection.filter((id) => !gone.has(id)) });
  // Next Print pressed by mistake: the last print is where it ended (the user, 2026-12-22)
  setRun({ ...(run.aligned ? {} : run.before), finished: true, cutDone: false, ...(run.cut ? { cut: { ...run.cut, layer } } : {}) });
  toast(tr("Finished: the cut line is gone and your other layers are on again."));
}

/** Jobs start from the head or a saved origin, so an aligned cut would miss the print. */
export const startsElsewhere = (m: Machine | null) => !!m?.startFrom && m.startFrom.mode !== "absolute";

/**
 * Move the artwork onto the print: the design's marks go where the laser found
 * them (m1, m2). Everything moves, marks included, so the canvas shows the
 * print where it really is.
 */
export function alignToPrint(m1: Pt, m2: Pt, allowScale: boolean) {
  const doc = getState().doc;
  const marks = marksOf(doc);
  if (!marks) return toast(tr("Set up the registration marks first."), "error");
  const t = fitTwoPoints(marks.p1, marks.p2, m1, m2, allowScale);
  const f = (p: Pt) => applySim(t, p);
  commit({ ...doc, items: doc.items.map((it) => mapItem(it, f)), regMarks: { p1: f(marks.p1), p2: f(marks.p2), ids: doc.regMarks?.ids, from: doc.regMarks?.from } });
  const put = marksOf(getState().doc);
  setRun({ m1, m2, aligned: put && { p1: put.p1, p2: put.p2 } });
  // for the next print put in the same place, also another day or with other artwork
  if (getState().machine) patchMachine({ printCut: { ...getState().machine!.printCut, [spotsKey()]: { m1, m2 } } });
  // the cut goes where the marks were found on the bed: from the head or an origin it would land somewhere else
  // (the user, 2026-12-22)
  const moved = !!getState().machine && startsElsewhere(getState().machine);
  if (moved) patchMachine({ startFrom: { ...getState().machine!.startFrom, mode: "absolute" } });
  const err = lengthError(marks.p1, marks.p2, m1, m2);
  toast(
    tr("Aligned: turned {v}°", { v: String(((t.angle * 180) / Math.PI).toFixed(2)) }) +
      (allowScale ? tr(", scaled {v} %", { v: String(((t.scale - 1) * 100).toFixed(2)) }) : Math.abs(err) > 0.3 ? (" " + tr("— the marks measured {err} {v} than designed; turn on \"Allow scale\" if your printer shrinks prints", { err: String(fmtLen(Math.abs(err), getState().units)), v: String(err > 0 ? tr("further apart") : tr("closer")) })) : "") +
      "." + (moved ? " " + tr("Start from is now Absolute.") : ""),
    "info", 7000,
  );
}

/** Artwork as an SVG at true size (mm), for printing: images embedded, fills black, lines and marks as hairlines. */
export async function exportArtworkSvg() {
  const doc = withoutCutLine(getState().doc);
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
        // PiLight's own marks a little thicker, for the camera
        ? `<path d="${d(it.paths)}" fill="none" stroke="#000" stroke-width="${it.name.startsWith("Registration mark") ? 0.4 : 0.2}"/>`
        : `<path d="${d(it.paths)}" fill="#000" fill-rule="evenodd"/>`;
    })
    .join("\n");
  const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(3)}mm" height="${h.toFixed(3)}mm" viewBox="0 0 ${w.toFixed(3)} ${h.toFixed(3)}">\n${body}\n</svg>\n`;
  const path = await save({ filters: [{ name: "SVG", extensions: ["svg"] }], defaultPath: "artwork.svg" });
  if (!path) return;
  await api.writeText(path, svg);
  toast(tr("Exported {v} — print it at 100 % (actual size).", { v: String(path.split(/[\\/]/).pop()) }));
  if (marksOf(getState().doc)) markPrinted();
}
