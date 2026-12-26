// AI assistants working in PiLight (Preferences ▸ Assistant): the tools listed in mcpTools.json,
// carried out here on the open design. Rust (src-tauri/src/mcp.rs) runs the MCP server and
// forwards each tool call as an `mcp-call` event; the answer goes back with `mcp_reply`.
// Every change is a normal edit: on the canvas straight away, and undoable.
// Assistants never start the laser: there's no tool for it, and Rust refuses anything that
// could fire the beam while a tool runs (moving the head only if the user allows it).
import { withoutShownPaths } from "./pathText";
import { simulating } from "./connKinds";
import { workArea } from "./workArea";
import { canClean, findLayer as findLayerOrSub, fullName, isSubKey, splitKey, subKey } from "./subLayers";
import { listen } from "@tauri-apps/api/event";
import { api, inTauri } from "./api";
import TOOLS from "./mcpTools.json";
import { getPrefs } from "./prefs";
import { tabLabels } from "./tabs";
import { speedUnitFor } from "./units";
import { runsSelected } from "./runOnly";
import { addItems, addSubLayer, commit, getState, holdTab, layerFor, makeLayer, newId, redo, removeSubLayer, setState, toast, undo, updateItems, updateLayer } from "./store";
import { itemBox, rotateAbout, scaleAbout, shapePaths, translate, unionBox } from "./geom";
import { parseSvg } from "./svg";
import { freeLayerColor } from "./layerColors";
import { entryLabel, summary, typeAndName } from "./library";
import { modeChoice, modePatch, type ModeChoice } from "./layerMode";
import { applyEntry } from "./libraryActions";
import { systemFonts } from "../ui/FontPicker";
import {
  booleanSelection, editText, fitsLayer, frameJob, generateNow, gridArray, imageCache, nestSelection, nestSettings,
  offsetSelection, pictureItem, pictureType, rotaryLine, rotaryTest, saveProject, textToPaths, withGroups,
} from "./actions";
import { popGroup, pushGroup } from "./groups";
import type { BBox, Item, Layer, ShapeSpec, SubLayer, TextSpec, VectorItem } from "./types";

type Args = Record<string, any>;
type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Result = string | object | { content: Content[] };

// ------------------------------------------------------------------ set-up

/** What to paste into Claude Desktop's config, and the Claude Code command, for this copy of PiLight. */
export function mcpSetup(exe: string) {
  return {
    desktop: JSON.stringify({ mcpServers: { pilight: { command: exe, args: ["--mcp"] } } }, null, 2),
    code: `claude mcp add --scope user pilight -- "${exe}" --mcp`,
  };
}

/** Switch the server on or off as Preferences say; returns what Rust reports (port, program path, error). */
export function applyMcpPrefs() {
  if (!inTauri) return Promise.resolve(null);
  const p = getPrefs();
  return api.mcpConfig(p.mcpEnabled, p.mcpAllowMotion).catch(() => null);
}

/** Start answering tool calls (once, at start-up). */
export function initMcp() {
  if (!inTauri) return () => {};
  applyMcpPrefs().then((info) => info?.error && getPrefs().mcpEnabled && toast(`Assistant connection: ${info.error}`, "error"));
  const un = listen<{ id: number; params: { name?: string; arguments?: Args } }>("mcp-call", async (e) => {
    const { id, params } = e.payload;
    try {
      if (!getPrefs().mcpEnabled) throw new Error("Assistants are switched off in LaserDog ▸ Preferences ▸ Assistant.");
      // the tool works on the laser tab in front, which stays in front until it's done (laser tabs)
      const r = await holdTab(() => runTool(params.name ?? "", params.arguments ?? {}));
      await api.mcpReply(id, wrap(r), null);
    } catch (err) {
      await api.mcpReply(id, null, err instanceof Error ? err.message : String(err)).catch(() => {});
    }
  });
  return () => { un.then((f) => f()); };
}

function wrap(r: Result): { content: Content[] } {
  if (typeof r === "string") return { content: [{ type: "text", text: r }] };
  if ("content" in r) return r as { content: Content[] };
  return { content: [{ type: "text", text: JSON.stringify(r, null, 1) }] };
}

const KNOWN = new Set((TOOLS as { name: string }[]).map((t) => t.name));
const READ_ONLY = new Set((TOOLS as { name: string; annotations?: { readOnlyHint?: boolean } }[]).filter((t) => t.annotations?.readOnlyHint).map((t) => t.name));
const TITLES = new Map((TOOLS as { name: string; title?: string }[]).map((t) => [t.name, t.title ?? t.name]));

/** Carry out one tool call (exported for scripts/test-text.ts). */
export async function runTool(name: string, a: Args): Promise<Result> {
  const f = HANDLERS[name];
  if (!f || !KNOWN.has(name)) throw new Error(`LaserDog has no tool called ${name}.`);
  // show the user something is happening (the action's own message, if any, follows)
  if (!READ_ONLY.has(name)) toast(`Assistant: ${TITLES.get(name)}`);
  return f(a);
}

// ------------------------------------------------------------------ helpers

const r2 = (v: number) => Math.round(v * 100) / 100;
const boxOut = (b: BBox) => ({ x: r2(b.minX), y: r2(b.minY), width: r2(b.maxX - b.minX), height: r2(b.maxY - b.minY) });
const num = (v: unknown, what: string) => {
  if (typeof v !== "number" || !isFinite(v)) throw new Error(`${what} must be a number.`);
  return v;
};

function findItems(ids: unknown): Item[] {
  if (!Array.isArray(ids) || !ids.length) throw new Error("Give the ids of the objects (list_items has them).");
  const doc = getState().doc;
  return ids.map((id) => {
    const it = doc.items.find((i) => i.id === id);
    if (!it) throw new Error(`There's no object ${id}.`);
    return it;
  });
}

function findLayer(id: unknown): Layer {
  const l = getState().doc.layers.find((x) => x.id === id);
  if (!l) throw new Error(`There's no layer ${id} (get_overview lists them).`);
  return l;
}

/** A layer or a sub-layer (by its "<layer id>~<sub-layer id>"), for the tools that change settings */
function findSettings(id: unknown): Layer {
  const l = typeof id === "string" ? findLayerOrSub(getState().doc.layers, id) : undefined;
  if (!l) throw new Error(`There's no layer or sub-layer ${id} (get_overview lists them).`);
  return l;
}

/** A sub-layer has no color, hidden or locked of its own: it follows its layer */
function noOwnLook(a: Args) {
  if (a.hidden !== undefined || a.locked !== undefined) throw new Error("A sub-layer is shown, hidden and locked with its layer: change the layer instead.");
}

/** The layer for new artwork: the one asked for, or PiLight's usual choice. */
function layerForNew(id: unknown, mode: "line" | "fill"): string {
  if (id == null) return layerFor(mode);
  const l = findLayer(id);
  if (l.mode === "image") throw new Error(`Layer ${l.name} is for pictures; pick a line or engrave layer.`);
  return l.id;
}

/** A picture from an assistant: a file on this computer, or the file's contents as base64. */
async function readPicture(a: Args): Promise<{ name: string; b64: string; mime: string }> {
  const types = "PNG, JPG, BMP, GIF, TIFF or WebP";
  if ((a.path == null) === (a.data == null)) throw new Error("Give either path or data.");
  if (a.data != null) {
    const b64 = String(a.data).replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
    const start = b64.slice(0, 16);
    const mime = start.startsWith("iVBOR") ? "image/png" : start.startsWith("/9j/") ? "image/jpeg" : start.startsWith("R0lG") ? "image/gif"
      : start.startsWith("UklG") ? "image/webp" : start.startsWith("Qk") ? "image/bmp" : /^(SUkq|TU0A)/.test(start) ? "image/tiff" : null;
    if (!mime) throw new Error(`data must be a ${types} file as base64.`);
    return { name: "Picture", b64, mime };
  }
  const path = String(a.path);
  // a network path could make Windows sign in to someone else's server
  if (/^[\\/]{2}/.test(path)) throw new Error("Pictures on a network path can't be added: copy the file to this computer first.");
  if (!/^(\/|[A-Za-z]:[\\/])/.test(path)) throw new Error("Give the picture's full path.");
  const name = path.split(/[\\/]/).pop()!;
  const mime = pictureType(name);
  if (!mime) throw new Error(`That isn't a picture LaserDog can read (${types}).`);
  return { name, b64: await api.readB64(path), mime };
}

/** Moves so the box's top-left (or center) is at x, y; a missing coordinate stays. */
function placeDelta(b: BBox, a: Args): [number, number] {
  const c = a.anchor === "center";
  const dx = typeof a.x === "number" ? a.x - (c ? (b.minX + b.maxX) / 2 : b.minX) : 0;
  const dy = typeof a.y === "number" ? a.y - (c ? (b.minY + b.maxY) / 2 : b.minY) : 0;
  return [dx, dy];
}

const kindOf = (it: Item) =>
  it.kind === "image" ? "image" : it.text ? "text" : it.barcode ? "barcode" : it.shape ? `shape (${it.shape.type})` : "vector";

function itemSummary(it: Item) {
  return {
    id: it.id, name: it.name, kind: kindOf(it), layer_id: it.layerId,
    ...(it.groupId ? { group: it.groupId } : {}),
    ...(it.kind === "vector" && it.text ? { text: it.text.content } : {}),
    box: boxOut(itemBox(it)),
  };
}

function svgPathData(it: VectorItem, limit = 40000) {
  let d = "";
  for (const p of it.paths) {
    if (!p.pts.length) continue;
    d += p.pts.map((q, i) => `${i ? "L" : "M"}${r2(q.x)} ${r2(q.y)}`).join("") + (p.closed ? "Z" : "") + " ";
    if (d.length > limit) return d.slice(0, limit) + " … (cut short)";
  }
  return d.trim();
}

/** Run one of PiLight's selection actions on these objects; it fails if the design didn't change. */
async function onSelection(ids: string[], f: () => unknown): Promise<string> {
  const before = getState().doc;
  const t0 = getState().toast;
  setState({ selection: ids });
  await f();
  const s = getState();
  if (s.doc === before) throw new Error(s.toast && s.toast !== t0 ? s.toast.text : "Nothing changed.");
  return `Done. Selected now: ${s.selection.join(", ") || "nothing"}.`;
}

const LAYER_KEYS: Record<string, keyof Layer> = {
  name: "name", speed: "speed", power_max: "powerMax", power_min: "powerMin", passes: "passes",
  interval: "interval", scan_angle: "scanAngle", crosshatch: "crosshatch", bidirectional: "bidir", dither: "dither",
  air_assist: "airAssist", offset_pattern: "offsetFill", offset_from_inside: "offsetFromInside", kerf_offset: "kerfOffset", enabled: "enabled", hidden: "hidden", locked: "locked",
};

/** The layer types as the assistant names them (cut, line, engrave, image), the app's (fill), and the old score. */
const TYPES: Record<string, ModeChoice> = { cut: "cut", line: "line", engrave: "fill", image: "image", fill: "fill", score: "line" };
const typeName = (l: Pick<Layer, "mode" | "cut">) => Object.keys(TYPES).find((k) => TYPES[k] === modeChoice(l)) ?? l.mode;

function layerPatch(a: Args): Partial<Layer> {
  const p: Record<string, unknown> = {};
  for (const [k, key] of Object.entries(LAYER_KEYS)) if (a[k] !== undefined) p[key] = a[k];
  const t = a.type ?? a.mode;
  if (t !== undefined) {
    const c = TYPES[String(t)];
    if (!c) throw new Error("type must be cut, line, engrave or image.");
    Object.assign(p, modePatch(c));
  }
  if (p.speed !== undefined && !(num(p.speed, "speed") > 0)) throw new Error("speed must be above 0 mm/s.");
  for (const k of ["powerMax", "powerMin"]) if (p[k] !== undefined) p[k] = Math.max(0, Math.min(100, num(p[k], k)));
  if (p.kerfOffset !== undefined) p.kerfOffset = num(p.kerfOffset, "kerf_offset");
  if (p.passes !== undefined) p.passes = Math.max(1, Math.round(num(p.passes, "passes")));
  if (p.interval !== undefined && !(num(p.interval, "interval") > 0)) throw new Error("interval must be above 0 mm.");
  return p as Partial<Layer>;
}

/** What only a sub-layer has */
const subOnly = (a: Args): Pick<SubLayer, "runLast" | "cleanEvery" | "cleanWhole"> => ({
  ...(a.run_last === undefined ? {} : { runLast: !!a.run_last }),
  ...(a.clean_every === undefined ? {} : { cleanEvery: Math.max(0, Math.round(num(a.clean_every, "clean_every"))) }),
  ...(a.clean_whole === undefined ? {} : { cleanWhole: !!a.clean_whole }),
});

/** A sub-layer as the assistant sees it; its id is the key the other tools take */
function subOut(l: Layer, sl: SubLayer) {
  return {
    id: subKey(l.id, sl.id), name: sl.name, type: typeName(sl), speed_mm_s: sl.speed, power_max: sl.powerMax, power_min: sl.powerMin,
    passes: sl.passes, ...(modeChoice(sl) === "cut" ? { kerf_offset: sl.kerfOffset ?? 0 } : {}), ...(sl.mode !== "line" ? { interval: sl.interval, scan_angle: sl.scanAngle } : {}),
    ...(sl.mode === "fill" ? { offset_pattern: !!sl.offsetFill, ...(sl.offsetFill ? { offset_from_inside: !!sl.offsetFromInside } : {}) } : {}),
    ...(sl.runLast ? { run_last: true } : sl.cleanEvery && canClean(l, sl) ? { clean_every: sl.cleanEvery, clean_whole: !!sl.cleanWhole } : {}), output: sl.enabled, ...(l.enabled ? {} : { off_with_its_layer: true }),
  };
}

function layerOut(l: Layer, count: number) {
  return {
    id: l.id, name: l.name, color: l.color, type: typeName(l), speed_mm_s: l.speed, power_max: l.powerMax, power_min: l.powerMin,
    passes: l.passes, ...(modeChoice(l) === "cut" ? { kerf_offset: l.kerfOffset ?? 0 } : {}), ...(l.mode !== "line" ? { interval: l.interval, scan_angle: l.scanAngle } : {}), ...(l.mode === "fill" ? { offset_pattern: !!l.offsetFill, ...(l.offsetFill ? { offset_from_inside: !!l.offsetFromInside } : {}) } : {}),
    output: l.enabled, ...(l.hidden ? { hidden: true } : {}), ...(l.locked ? { locked: true } : {}),
    ...(l.material ? { material: l.material.label } : {}), objects: count,
    // sub-layers: more passes over this layer's objects, run right after it, in this order (run_last: after every layer)
    ...(l.subs?.length ? { sub_layers: l.subs.map((sl) => subOut(l, sl)) } : {}),
  };
}

/** Moving the laser: only when connected, and only if the user allows assistants to. */
function canMove() {
  const s = getState();
  if (!getPrefs().mcpAllowMotion) throw new Error("Moving the laser is switched off for assistants (LaserDog ▸ Preferences ▸ Assistant).");
  if (!s.connected || !s.machine) throw new Error("LaserDog isn't connected to a laser.");
  if (s.progress?.running || s.upload || s.framing) throw new Error("The laser is busy with a job or a frame. Wait until it's idle.");
  return s.machine;
}

// ------------------------------------------------------------------ picture of the design

async function renderDesign(a: Args): Promise<Result> {
  const s = getState();
  const { w: bedW, h: bedH } = workArea(s.machine);
  let W = Math.round(Math.max(200, Math.min(1600, a.width_px ?? 900)));
  let k = W / bedW;
  if (bedH * k > 1600) { k = 1600 / bedH; W = Math.round(bedW * k); }
  const H = Math.round(bedH * k);
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const g = cv.getContext("2d")!;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, W, H);
  // 10 mm grid, darker every 50 mm
  for (let v = 0; v <= Math.max(bedW, bedH); v += 10) {
    g.strokeStyle = v % 50 === 0 ? "#c8ccd2" : "#eceef1";
    g.lineWidth = 1;
    if (v <= bedW) { g.beginPath(); g.moveTo(v * k + 0.5, 0); g.lineTo(v * k + 0.5, H); g.stroke(); }
    if (v <= bedH) { g.beginPath(); g.moveTo(0, v * k + 0.5); g.lineTo(W, v * k + 0.5); g.stroke(); }
  }
  g.strokeStyle = "#8a9099";
  g.strokeRect(0.5, 0.5, W - 1, H - 1);
  const sel = new Set(s.selection);
  const { items } = withoutShownPaths(s.doc);
  for (const l of s.doc.layers) {
    if (l.hidden) continue;
    for (const it of items) {
      if (it.layerId !== l.id || (a.selected_only && !sel.has(it.id))) continue;
      if (it.kind === "image") {
        g.save();
        g.translate((it.x + it.w / 2) * k, (it.y + it.h / 2) * k);
        g.rotate(((it.rotation ?? 0) * Math.PI) / 180);
        g.scale(it.flipX ? -1 : 1, it.flipY ? -1 : 1);
        const el = imageCache.get(it.imageId)?.el;
        if (el) { g.globalAlpha = 0.85; g.drawImage(el, (-it.w / 2) * k, (-it.h / 2) * k, it.w * k, it.h * k); g.globalAlpha = 1; }
        g.strokeStyle = l.color;
        g.strokeRect((-it.w / 2) * k, (-it.h / 2) * k, it.w * k, it.h * k);
        g.restore();
        continue;
      }
      g.beginPath();
      for (const p of it.paths) {
        p.pts.forEach((q, i) => (i ? g.lineTo(q.x * k, q.y * k) : g.moveTo(q.x * k, q.y * k)));
        if (p.closed) g.closePath();
      }
      if (l.mode === "fill") {
        g.globalAlpha = 0.35;
        g.fillStyle = l.color;
        g.fill("evenodd");
        g.globalAlpha = 1;
      }
      g.strokeStyle = l.color;
      g.lineWidth = 1.5;
      g.stroke();
    }
  }
  const data = cv.toDataURL("image/png").split(",")[1];
  return {
    content: [
      { type: "image", data, mimeType: "image/png" },
      { type: "text", text: `Work area ${bedW}×${bedH} mm drawn at ${W}×${H} px (${r2(k)} px per mm); grid lines every 10 mm, darker every 50 mm.` },
    ],
  };
}

// ------------------------------------------------------------------ the tools

const HANDLERS: Record<string, (a: Args) => Result | Promise<Result>> = {
  get_overview: () => {
    const s = getState();
    const m = s.machine;
    const counts = new Map<string, number>();
    for (const it of s.doc.items) counts.set(it.layerId, (counts.get(it.layerId) ?? 0) + 1);
    return {
      project: s.projectPath?.split(/[\\/]/).pop() ?? "Untitled (not saved yet)",
      unsaved_changes: s.dirty,
      page: s.pages.find((p) => p.id === s.pageId)?.name, pages: s.pages.length,
      units_note: `All values are mm (the user sees ${s.units === "in" ? "inches" : "mm"}).`,
      work_area: m ? { width: r2(workArea(m).w), height: r2(workArea(m).h) } : null,
      laser: m ? {
        name: m.name, type: m.kind, watts: m.watts, motion: m.motion,
        ...(m.rotary?.enabled ? { rotary: { kind: m.rotary.kind, object_diameter: m.rotary.objectDiameter, note: "the work area is the object's surface: across (x) is along the object, down (y) is once round it" } } : {}),
        connected: s.connected, state: s.status?.state ?? null,
      } : null,
      layers: s.doc.layers.map((l) => layerOut(l, counts.get(l.id) ?? 0)),
      active_layer_id: s.activeLayerId,
      objects: s.doc.items.length,
      selection: s.selection,
      assistant_may_move_laser: getPrefs().mcpAllowMotion,
      ...(s.tabs.length > 1 ? {
        laser_tabs: {
          this_tab: s.tabs.indexOf(s.tabId) + 1, of: s.tabs.length,
          note: "LaserDog has a tab per laser and design; these tools work on the tab in front. To work on another, ask the user to bring it to the front.",
          others: tabLabels().filter((l) => l.id !== s.tabId).map((l) => ({ project: l.file, laser: l.laser, connected: l.connected, running: l.running })),
        },
      } : {}),
    };
  },

  list_items: (a) => {
    const s = getState();
    const sel = new Set(s.selection);
    const items = s.doc.items.filter((it) => (!a.layer_id || it.layerId === a.layer_id) && (!a.selected_only || sel.has(it.id)));
    const shown = items.slice(0, 300).map(itemSummary);
    return { count: items.length, ...(items.length > shown.length ? { note: `showing the first ${shown.length}` } : {}), items: shown };
  },

  get_item: (a) => {
    const [it] = findItems([a.id]);
    if (it.kind === "image") {
      const { kind, id, name, layerId, x, y, w, h, rotation, brightness, contrast, gamma, invert } = it;
      return { kind, id, name, layer_id: layerId, x, y, width: w, height: h, rotation: rotation ?? 0, brightness, contrast, gamma, invert };
    }
    return {
      ...itemSummary(it),
      ...(it.text ? { text_settings: it.text } : {}), ...(it.shape ? { shape: { ...it.shape, base: undefined } } : {}),
      ...(it.barcode ? { barcode: it.barcode } : {}),
      outlines: it.paths.length, svg_path_data_mm: svgPathData(it),
    };
  },

  render_design: renderDesign,

  list_fonts: async (a) => {
    const all = await systemFonts();
    const q = String(a.search ?? "").toLowerCase();
    const list = all.filter((f) => !q || f.toLowerCase().includes(q));
    return { count: list.length, fonts: list.slice(0, 300) };
  },

  list_materials: (a) => {
    const q = String(a.search ?? "").toLowerCase();
    const u = getState().units;
    const list = getState().library.entries.filter((e) => !q || `${e.material} ${typeAndName(e)}`.toLowerCase().includes(q));
    return {
      count: list.length,
      entries: list.slice(0, 200).map((e) => ({
        id: e.id, label: entryLabel(e), machine: e.machineName || "any",
        type: typeName({ mode: e.settings.mode, cut: e.cut }), speed_mm_s: e.settings.speed, power_max: e.settings.powerMax, passes: e.settings.passes,
        summary: summary(e.settings, u, speedUnitFor(u, getPrefs())),
      })),
    };
  },

  get_laser_status: () => {
    const s = getState();
    return {
      laser: s.machine?.name ?? null, connected: s.connected, connection: s.connKind, simulated: simulating(s) || undefined, model: s.laserModel || undefined,
      state: s.status?.state ?? null, head: s.status?.hasPos ? { x: r2(s.status.x), y: r2(s.status.y) } : null,
      job: s.progress ? { running: s.progress.running, sent: s.progress.sent, done: s.progress.acked, total: s.progress.total } : null,
      upload: s.upload?.state ?? null,
    };
  },

  add_svg: (a) => {
    const r = parseSvg(String(a.svg ?? ""));
    if (!r.paths.length) throw new Error("No drawable shapes in that SVG (text must be converted to outlines).");
    let it: Item = { kind: "vector", id: newId(), layerId: layerForNew(a.layer_id, "line"), name: a.name || "Artwork", paths: r.paths };
    let b = itemBox(it);
    const bw = b.maxX - b.minX, bh = b.maxY - b.minY;
    const sx = a.width ? a.width / bw : a.height ? a.height / bh : 1;
    const sy = a.height ? a.height / bh : sx;
    if (sx !== 1 || sy !== 1) it = scaleAbout(it, b.minX, b.minY, sx, sy);
    b = itemBox(it);
    const [dx, dy] = placeDelta(b, a);
    if (dx || dy) it = translate(it, dx, dy);
    addItems([it]);
    return { id: it.id, box: boxOut(itemBox(it)), ...(r.skipped ? { skipped: `${r.skipped} text/image element(s) skipped` } : {}) };
  },

  add_picture: async (a) => {
    const layer = a.layer_id == null ? undefined : findLayer(a.layer_id);
    if (layer && layer.mode !== "image") throw new Error(`Layer ${layer.name} isn't for pictures; pick an image layer, or leave layer_id out.`);
    for (const k of ["width", "height"]) if (a[k] != null && num(a[k], k) <= 0) throw new Error(`${k} must be above 0.`);
    const p = await readPicture(a);
    const { item, px } = await pictureItem(a.name || p.name, p.b64, p.mime, layer?.id);
    const w = a.width ?? (a.height ? (item.w * a.height) / item.h : item.w);
    const h = a.height ?? (item.h * w) / item.w;
    // resized about its middle, so it stays centered when no place is asked for
    let it: Item = { ...item, x: item.x + (item.w - w) / 2, y: item.y + (item.h - h) / 2, w, h };
    const [dx, dy] = placeDelta(itemBox(it), a);
    if (dx || dy) it = translate(it, dx, dy);
    addItems([it]);
    return { id: it.id, layer_id: it.layerId, pixels: px.w + " × " + px.h, box: boxOut(itemBox(it)) };
  },

  add_shape: (a) => {
    const w = num(a.width, "width"), h = num(a.height, "height");
    if (w <= 0 || h <= 0) throw new Error("width and height must be above 0.");
    const c = a.anchor === "center";
    const type = a.type as ShapeSpec["type"];
    if (!["rect", "ellipse", "polygon", "star"].includes(type)) throw new Error("type is rect, ellipse, polygon or star.");
    const spec: ShapeSpec = {
      type, x: num(a.x, "x") - (c ? w / 2 : 0), y: num(a.y, "y") - (c ? h / 2 : 0), w, h,
      radius: Math.max(0, a.corner_radius ?? 0), sides: Math.max(3, Math.min(type === "polygon" ? 10 : 64, Math.round(a.sides ?? (type === "star" ? 5 : 6)))),
      inner: Math.max(0.1, Math.min(0.95, a.inner ?? 0.45)),
    };
    const names: Record<string, string> = { rect: "Rectangle", ellipse: "Ellipse", polygon: "Polygon", star: "Star" };
    const it: VectorItem = { kind: "vector", id: newId(), layerId: layerForNew(a.layer_id, "line"), name: a.name || names[type], paths: shapePaths(spec), shape: spec };
    addItems([it]);
    return { id: it.id, box: boxOut(itemBox(it)) };
  },

  add_text: async (a) => {
    const pf = getPrefs();
    const content = String(a.text ?? "");
    if (!content.trim()) throw new Error("text is empty.");
    const spec: TextSpec = {
      content, font: a.font || pf.textFont, size: a.size ?? pf.textSize, bold: a.bold ?? pf.textBold, italic: a.italic ?? pf.textItalic,
      ...(a.align ? { align: a.align } : {}),
      ...(a.orientation === "vertical" ? { orientation: "vertical" as const } : {}),
    };
    const paths = await textToPaths(spec, 0, 0);
    let it: Item = { kind: "vector", id: newId(), layerId: layerForNew(a.layer_id, "fill"), name: `Text “${content.slice(0, 16)}”`, paths, text: spec };
    const [dx, dy] = placeDelta(itemBox(it), { x: num(a.x, "x"), y: num(a.y, "y"), anchor: a.anchor });
    it = translate(it, dx, dy);
    addItems([it]);
    return { id: it.id, box: boxOut(itemBox(it)) };
  },

  edit_text: async (a) => {
    const [it] = findItems([a.id]);
    if (it.kind !== "vector" || !it.text) throw new Error(`${a.id} isn't a text object.`);
    const patch: Partial<TextSpec> = {};
    if (a.text !== undefined) patch.content = String(a.text);
    for (const k of ["size", "font", "bold", "italic", "align"] as const) if (a[k] !== undefined) (patch as Args)[k] = a[k];
    if (a.orientation !== undefined) patch.orientation = a.orientation === "vertical" ? "vertical" : undefined;
    await editText(it.id, { ...it.text, ...patch });
    const now = getState().doc.items.find((i) => i.id === it.id);
    return { id: it.id, box: now ? boxOut(itemBox(now)) : null };
  },

  update_items: (a) => {
    const items = findItems(a.ids);
    const ids = new Set(items.map((i) => i.id));
    let list = items;
    const b0 = unionBox(list)!;
    if (a.width !== undefined || a.height !== undefined) {
      const bw = b0.maxX - b0.minX, bh = b0.maxY - b0.minY;
      const sx = a.width ? num(a.width, "width") / bw : a.height ? num(a.height, "height") / bh : 1;
      const sy = a.height ? num(a.height, "height") / bh : sx;
      if (!(sx > 0 && sy > 0)) throw new Error("width and height must be above 0.");
      list = list.map((it) => scaleAbout(it, b0.minX, b0.minY, sx, sy));
    }
    if (a.rotate) {
      const b = unionBox(list)!;
      list = list.map((it) => rotateAbout(it, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, num(a.rotate, "rotate")));
    }
    const [px, py] = placeDelta(unionBox(list)!, a);
    const dx = px + (a.dx ?? 0), dy = py + (a.dy ?? 0);
    if (dx || dy) list = list.map((it) => translate(it, dx, dy));
    if (a.layer_id) {
      const l = findLayer(a.layer_id);
      const bad = list.find((it) => !fitsLayer(it, l));
      if (bad) throw new Error(`${bad.name} can't go on layer ${l.name} (pictures go on image layers, outlines on line or engrave layers).`);
      list = list.map((it) => ({ ...it, layerId: l.id }));
    }
    if (a.name !== undefined) {
      if (list.length !== 1) throw new Error("Rename one object at a time.");
      list = [{ ...list[0], name: String(a.name) }];
    }
    const byId = new Map(list.map((it) => [it.id, it]));
    const doc = getState().doc;
    commit({ ...doc, items: doc.items.map((it) => (ids.has(it.id) ? byId.get(it.id)! : it)) });
    return { items: list.map(itemSummary) };
  },

  delete_items: (a) => {
    const ids = new Set(findItems(a.ids).map((i) => i.id));
    const s = getState();
    commit({ ...s.doc, items: s.doc.items.filter((i) => !ids.has(i.id)) }, { selection: s.selection.filter((id) => !ids.has(id)) });
    return `Deleted ${ids.size} object${ids.size === 1 ? "" : "s"}.`;
  },

  select_items: (a) => {
    const ids = Array.isArray(a.ids) && a.ids.length ? findItems(a.ids).map((i) => i.id) : [];
    setState({ selection: ids });
    return ids.length ? `Selected ${ids.length}.` : "Selection cleared.";
  },

  group_items: (a) => {
    const items = findItems(a.ids);
    if (a.ungroup) {
      updateItems(withGroups(items.map((i) => i.id)), (it) => popGroup(it));
      return "Ungrouped.";
    }
    if (items.length < 2) throw new Error("Group two or more objects.");
    const gid = newId("g");
    updateItems(withGroups(items.map((i) => i.id)), (it) => pushGroup(it, gid));
    return { group: gid };
  },

  combine_shapes: (a) => onSelection(findItems(a.ids).map((i) => i.id), () => booleanSelection(a.op)),

  offset_shapes: (a) =>
    onSelection(findItems(a.ids).map((i) => i.id), () => {
      const d = num(a.distance, "distance");
      if (!d) throw new Error("distance can't be 0.");
      return offsetSelection({
        distance: Math.abs(d), direction: a.both ? "both" : d < 0 ? "in" : "out",
        corners: a.corners ?? (a.round === false ? "sharp" : "round"), outerOnly: !!a.outer_only, keep: a.keep_original ?? true,
      });
    }),

  grid_array: (a) => {
    const cols = Math.max(1, Math.round(num(a.columns, "columns"))), rows = Math.max(1, Math.round(num(a.rows, "rows")));
    if (cols * rows > 2000) throw new Error("That's too many copies (2000 at most).");
    return onSelection(findItems(a.ids).map((i) => i.id), () => gridArray(cols, rows, a.gap_x ?? 5, a.gap_y ?? 5));
  },

  nest: (a) => {
    const ids = a.ids ? findItems(a.ids).map((i) => i.id) : [];
    const ns = { ...nestSettings() };
    if (a.margin !== undefined) ns.margin = Math.max(0, num(a.margin, "margin"));
    if (a.page_margin !== undefined) ns.pageMargin = Math.max(0, num(a.page_margin, "page_margin"));
    if (a.style !== undefined) {
      if (!["any", "right", "keep"].includes(a.style)) throw new Error("style must be any, right or keep.");
      ns.style = a.style;
    }
    // a piece of material: both sizes given; neither: the work area
    if (a.piece_width !== undefined || a.piece_height !== undefined) {
      ns.into = "piece";
      ns.pieceW = num(a.piece_width, "piece_width");
      ns.pieceH = num(a.piece_height, "piece_height");
    } else ns.into = "area";
    if (a.more_pages !== undefined) ns.pages = !!a.more_pages;
    const had = getState().pages.length;
    return onSelection(ids, () => nestSelection(ns)).then((r) => {
      const { pages, pageId } = getState(), n = pages.length - had, at = pages.findIndex((p) => p.id === pageId);
      return n > 0 ? `${r} What didn't fit was nested on ${n} new page${n === 1 ? "" : "s"} after this one: ${pages.slice(at + 1, at + 1 + n).map((p) => p.name).join(", ")}.` : r;
    });
  },

  add_layer: (a) => {
    const doc = getState().doc;
    const l = makeLayer(doc.layers.length, { color: freeLayerColor(doc.layers), ...layerPatch(a) });
    commit({ ...doc, layers: [...doc.layers, l] });
    return layerOut(l, 0);
  },

  update_layer: (a) => {
    if (typeof a.id === "string" && isSubKey(a.id)) {
      findSettings(a.id);
      noOwnLook(a);
      updateLayer(a.id, { ...layerPatch(a), ...subOnly(a) });
      const [lid, sid] = splitKey(a.id);
      const now = getState().doc.layers.find((x) => x.id === lid)!;
      return subOut(now, now.subs!.find((x) => x.id === sid)!);
    }
    const l = findLayer(a.id);
    if (a.run_last !== undefined) throw new Error("run_last is for sub-layers; a layer runs where it is in the list.");
    if (a.clean_every !== undefined || a.clean_whole !== undefined) throw new Error("clean_every and clean_whole are for engrave sub-layers of a 3D slices layer.");
    const patch = layerPatch(a);
    if (patch.mode && (patch.mode === "image") !== (l.mode === "image") && getState().doc.items.some((i) => i.layerId === l.id)) {
      throw new Error("A layer with objects on it can't switch between pictures and outlines.");
    }
    updateLayer(l.id, patch);
    const now = getState().doc.layers.find((x) => x.id === l.id)!;
    return layerOut(now, getState().doc.items.filter((i) => i.layerId === l.id).length);
  },

  add_sub_layer: (a) => {
    const l = findLayer(a.layer_id);
    if (l.mode === "tool") throw new Error(`${l.name} is a tool layer: it isn't engraved, so it has no sub-layers.`);
    noOwnLook(a);
    const had = new Set((l.subs ?? []).map((x) => x.id));
    addSubLayer(l.id, { ...(layerPatch(a) as Partial<SubLayer>), ...subOnly(a) });
    const now = getState().doc.layers.find((x) => x.id === l.id)!;
    return subOut(now, now.subs!.find((x) => !had.has(x.id))!);
  },

  remove_sub_layer: (a) => {
    if (typeof a.id !== "string" || !isSubKey(a.id)) throw new Error(`${a.id} isn't a sub-layer (get_overview lists them under their layer).`);
    findSettings(a.id);
    const name = fullName(getState().doc.layers, a.id);
    removeSubLayer(a.id);
    return `Removed ${name}.`;
  },

  apply_material: (a) => {
    const l = findSettings(a.layer_id);
    const e = getState().library.entries.find((x) => x.id === a.material_id);
    if (!e) throw new Error(`There's no material ${a.material_id} (list_materials has them).`);
    applyEntry(l.id, e);
    return `Applied ${entryLabel(e)} to ${fullName(getState().doc.layers, l.id) ?? l.name}.`;
  },

  undo: (a) => {
    for (let i = 0; i < Math.max(1, Math.min(50, a.steps ?? 1)); i++) undo();
    return "Undone.";
  },

  redo: (a) => {
    for (let i = 0; i < Math.max(1, Math.min(50, a.steps ?? 1)); i++) redo();
    return "Redone.";
  },

  save_project: async () => {
    await saveProject();
    const s = getState();
    if (s.dirty) throw new Error("Not saved (the user canceled, or it couldn't be written).");
    return `Saved ${s.projectPath}.`;
  },

  prepare_job: async () => {
    const s = getState();
    if (!s.machine) throw new Error("There's no laser set up in LaserDog.");
    const out = await generateNow();
    if (!out) throw new Error(getState().genError ?? "The job couldn't be worked out.");
    const st = out.stats;
    const fin = (v: number) => typeof v === "number" && isFinite(v);
    const box = fin(st.bbox.minX) && st.moves ? boxOut(st.bbox) : null;
    const m = s.machine;
    // the job's box is on the laser's own bed (a rotary's design turned to suit it): on a rotary only along the object
    const fb = m.motion === "galvo" && !!m.rotary?.frontToBack, rot = !!m.rotary?.enabled;
    const inX = !!box && box.x >= -0.01 && box.x + box.width <= m.bedW + 0.01, inY = !!box && box.y >= -0.01 && box.y + box.height <= m.bedH + 0.01;
    const fits = !!box && (rot ? (fb ? inY : inX) : inX && inY);
    if (box) toast("The assistant prepared the job. Check it, then press Start when you're ready.");
    return {
      empty: !box,
      estimated_time: `${Math.floor(st.timeS / 60)} min ${Math.round(st.timeS % 60)} s`,
      cut_mm: Math.round(st.cutMm), travel_mm: Math.round(st.travelMm), box,
      ...(box && !fits && !m.rotary?.enabled ? { warning: "Parts of the job are outside the work area." } : {}),
      warnings: out.warnings,
      ...(runsSelected(s) ? { selected_only: "The user has Selected only on in the Job pane: the job is only the selected objects." } : {}),
      layers_in_job: out.layerIds.map((id) => fullName(s.doc.layers, id) ?? id),
      next: "Only the user can start the laser: ask them to check the job and press Start in LaserDog.",
    };
  },

  home: async () => {
    const m = canMove();
    if (m.motion === "galvo") throw new Error("Galvo lasers have no head to home.");
    await api.sendLine(getState().session, "$H");
    return "Homing.";
  },

  jog: async (a) => {
    const m = canMove();
    if (m.motion === "galvo") throw new Error("Galvo lasers have no head to move.");
    const dx = a.dx ?? 0, dy = a.dy ?? 0;
    if (Math.abs(dx) > m.bedW || Math.abs(dy) > m.bedH) throw new Error("That's further than the work area.");
    const ySign = m.origin === "rearLeft" || m.origin === "rearRight" ? 1 : -1;
    const xSign = m.origin === "rearRight" ? -1 : 1;
    await api.sendLine(getState().session, `$J=G91 G21 X${(num(dx, "dx") * xSign).toFixed(3)} Y${(num(dy, "dy") * ySign).toFixed(3)} F${Math.min(m.maxRate, 3000)}`);
    return "Moving.";
  },

  frame: async () => {
    canMove();
    const t0 = getState().toast;
    // an assistant's frame is always laser-off, even where the user frames with a low beam
    await frameJob({ laserOff: true });
    const t = getState().toast;
    if (t && t !== t0 && t.kind === "error") throw new Error(t.text);
    return "Framing. (On some lasers it's started with the laser's button, or keeps going until the user presses Stop.)";
  },

  rotary_turn: async (a) => {
    const m = canMove();
    if (!m.rotary?.enabled) throw new Error("The rotary is switched off in LaserDog.");
    const mm = num(a.mm, "mm");
    if (Math.abs(mm) > 2000) throw new Error("That's a very long way round; turn it in smaller steps.");
    await api.sendLine(getState().session, rotaryLine(mm, Math.min(m.maxRate, 3000)));
    return "Turning.";
  },

  rotary_test: () => {
    const m = canMove();
    if (!m.rotary?.enabled) throw new Error("The rotary is switched off in LaserDog.");
    rotaryTest();
    return "Turning the object once round and back.";
  },
};
