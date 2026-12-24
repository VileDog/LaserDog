import { t } from "./i18n";
import { isSubKey, patchSub, splitKey, subKey, toSub } from "./subLayers";
import { useSyncExternalStore } from "react";
import type { ConsoleMsg, Doc, DriverInfo, Item, Layer, LaserStatus, Machine, Output, Progress, Pt, SubLayer } from "./types";
import { freeLayerColor, NEW_LAYER_ORDER, withUniqueColors } from "./layerColors";
import { modeChoice, modePatch } from "./layerMode";
import { settingsOf } from "./library";
import { getPrefs } from "./prefs";
import { DEFAULT_ANCHOR } from "./anchor";
import { stopManualFire } from "./manualFire";
import { api } from "./api";
import { isIn, levelOf, pathTo, putIn } from "./groups";

// The app was called SME-Burn: carry its saved preferences over to the new names, once.
try {
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith("smeburn.")) {
      const nk = "pilight." + k.slice("smeburn.".length);
      if (localStorage.getItem(nk) == null) localStorage.setItem(nk, localStorage.getItem(k)!);
    }
  }
} catch {
  /* no storage: nothing to carry over */
}

/** Node editing's tools: edit (move, select, handles), and a click to add or delete a node or cut a segment out. */
export type NodeTool = "node" | "nodeAdd" | "nodeDelete" | "nodeCut";
export const isNodeTool = (t: Tool): t is NodeTool => t === "node" || t === "nodeAdd" || t === "nodeDelete" || t === "nodeCut";
export type Tool = "select" | NodeTool | "eraser" | "freehand" | "pen" | "shape" | "rect" | "ellipse" | "polygon" | "star" | "line" | "text" | "pan" | "measure";
export type View = "design" | "sim" | "gcode";
/** usb-galvo: a galvo card on raw USB (BSL, EZCAD), found by PiLight — no port to pick */
export type ConnKind = "virtual" | "serial" | "tcp" | "xtool-wifi" | "xtool-v2" | "aliencell" | "ruida" | "usb-galvo" | "file";

/** A workspace page. The active page's design is `AppState.doc`; its `doc` here is only up to date for the other pages. */
export interface Page {
  id: string;
  name: string;
  doc: Doc;
}

/** The pages nesting would add, where the canvas draws them (mm, from this page's corner), and the room all take. */
export interface NestSheets {
  frames: { x: number; y: number; name: string; piece: import("./types").BBox | null }[];
  w: number;
  h: number;
}

export interface AppState {
  /** the laser tabs, in order (`tabs.ts`); this state is the front one's (`tabId`), the others are set aside */
  tabs: string[];
  tabId: string;
  /** bumped when a background tab changes (its laser said something): the tab bar redraws */
  tabsSeq: number;
  doc: Doc;
  /** every page in the project, in tab order */
  pages: Page[];
  /** the page being edited */
  pageId: string;
  selection: string[];
  /** the group being edited inside (lib/groups.ts); null: none */
  inGroup: string | null;
  activeLayerId: string;
  tool: Tool;
  view: View;
  machine: Machine | null;
  machines: Machine[];
  drivers: DriverInfo[];
  output: Output | null;
  outputFor: Doc | null;
  generating: boolean;
  genError: string | null;
  projectPath: string | null;
  /** a design with no project file yet: the name of the LightBurn project it was opened from (`designName`) */
  projectName: string | null;
  dirty: boolean;
  connected: boolean;
  connKind: ConnKind;
  address: string;
  status: LaserStatus | null;
  progress: Progress | null;
  /** the page whose job was last started (the head marker shows only on it, while the job runs) */
  jobPageId: string | null;
  console: ConsoleMsg[];
  simSpeed: number;
  /** run, frame and preview only what's selected (src/lib/runOnly.ts) */
  selectedOnly: boolean;
  /** the part of the design `output` is of (`runKey`) */
  outputKey: string;
  /** Frame traces the bounding box, or the outline round what burns */
  frameMode: "box" | "outline";
  /** a frame that loops until stopped is running (galvo lasers): the Frame button reads "Framing…" and stops it */
  framing: boolean;
  /** the galvo Red Dot button is holding its pointer on */
  dotOn: boolean;
  /** where the head was when the last job or frame was sent (Start From: Current position puts the job there): the
   *  canvas draws the head on the design while it runs (PiLight#86) */
  runFrom: Pt | null;
  /** the job is paused (asked for, or the laser reports Hold): the Pause button reads "Resume" */
  paused: boolean;
  /** this laser's connection number (`newSessionId`): laser commands go to it, and only its events count here
   *  (an older connection closing doesn't disconnect the UI); 0 = never connected */
  session: number;
  /** material height (mm) for lasers that set their own focus (xTool X1 …) */
  materialHeight: number;
  /** where the material height came from: the laser it's for, measured or typed, when (saved with it) */
  heightSet: { machineId: string; how: "measured" | "typed"; at: number } | null;
  /** the height was measured or typed since the last Start: Start doesn't ask about it */
  heightOk: boolean;
  /** a red-dot height measurement is running */
  measuring: boolean;
  /** the material-height target is shown on the canvas to be placed (Measure pressed) */
  heightPicking: boolean;
  /** the head (close-up) camera window: open, its latest photo (data URL), busy taking one, picking a spot */
  headCam: { open: boolean; src: string | null; busy: boolean; picking: boolean; at: string };
  /** where on the bed to measure the material height (design mm); null = middle of the bed */
  heightTarget: { x: number; y: number } | null;
  /** Print & Cut: the steps done so far on this tab */
  printCut: import("./printCut").PrintCutRun | null;
  /** Print & Cut: the mark that the next click on the photo shows (0: none) */
  markPicking: 0 | 1 | 2;
  /** the model the connected laser reports about itself ("P3"…), when it says; "" otherwise */
  laserModel: string;
  /** a job file on its way to the laser (lasers that take a whole file): preparing it, then sending
   * (size in KB); null when there's none. Shows "Sending the job…" and holds Start. */
  upload: { state: "preparing" | "sending"; kb?: number; since: number } | null;
  toast: { text: string; kind: "info" | "error" } | null;
  polygonSides: number;
  /** corner radius for new shapes, mm */
  cornerRadius: number;
  boxMakerOpen: boolean;
  barcodeOpen: boolean;
  /** the main menu's keys by command id, for the current shortcut style (App sets it after set_shortcut_style) */
  menuKeys: Record<string, string>;
  /** every command's keyboard shortcuts (the style's, then the user's own; lib/shortcuts `effectiveKeys`) */
  keyMap: Record<string, string[]>;
  /** the menus' items (id, label, the style's key) from menu.rs, for Customize Shortcuts */
  menuItems: [string, string, string][];
  /** Preferences ▸ Customize Shortcuts… window */
  shortcutsOpen: boolean;
  /** which help window is open */
  /** Connect didn't work: why, and for which laser (the dialog offers to simulate it) */
  connectFailed: { laser: string; why: string } | null;
  helpOpen: "start" | "assistant" | "feedback" | null;
  /** Preferences dialog */
  prefsOpen: boolean;
  /** About box */
  aboutOpen: boolean;
  /** Help ▸ Check for Updates (or a new version found at start-up) */
  updateOpen: boolean;
  /** Add Laser wizard */
  addLaserOpen: boolean;
  /** theme id open in the theme editor (null = closed) */
  themeEditor: string | null;
  /** Preferences ▸ Icons ▸ Customize icons… (IconsDialog.tsx) */
  iconsOpen: boolean;
  /** production runs: repeat settings and where the series is */
  seriesCfg: import("./series").SeriesSettings;
  series: import("./series").SeriesState;
  artLibraryOpen: boolean;
  /** image open in the Adjust Image dialog (null = closed) */
  imageAdjustId: string | null;
  /** text, shape or barcode open in the Edit… dialog (null = closed) */
  editItemId: string | null;
  nodeRadiusOpen: boolean;
  shapeOptimizeOpen: boolean;
  /** Transient geometry for the optimization dialog; never written to the document. */
  shapePreview: { doc: Doc; items: Map<string, import("./types").Path[]> } | null;
  /** text being typed into on the design (null = none) */
  textEditId: string | null;
  /** the Laser test wizard (null = closed): the laser, or none (one that isn't in PiLight can be recorded too);
   *  `runBy` skips the question what should run the laser */
  laserTest: { machine: Machine | null; runBy?: "pilight" } | null;
  materialTestOpen: boolean;
  /** Help ▸ Setup Checklist… (galvo-card lasers: in Device Settings ▸ Advanced) */
  setupOpen: boolean;
  /** Tools ▸ Offset Shapes… dialog */
  offsetOpen: boolean;
  /** Tools ▸ Tangent Circles: the circles on offer, drawn in red until one is clicked (null = not picking) */
  tangentPick: import("./tangent").Circle[] | null;
  /** which page of the Arrays & nesting panel a menu asked to open (null = none) */
  arrayAsk: "array" | "nest" | null;
  /** the machine being edited in Machine Settings (null = closed) */
  machineDraft: Machine | null;
  /** the Laser Device Editor on its own (Device Settings ▸ Edit Device…): what it starts from */
  deviceEditor: { start: { json: any; files: Record<string, unknown> } | null } | null; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** the Laser Devices window is open (nothing opens it since File ▸ Laser Devices… was removed, 2026-12-07) */
  deviceList: boolean;
  /** Look Online… (PiLight's online list of laser devices) is open */
  deviceOnline: boolean;
  /** a laser backup just opened: asks how to put it back (RestoreLaser.tsx) */
  restoreLaser: import("./laserBackup").LaserBackup | null;
  library: import("./library").Library;
  libraryOpen: boolean;
  /** camera calibrations, keyed by machine id */
  cameraCalibs: Record<string, import("./camera").CameraCalib>;
  cameraDevice: string;
  cameraOverlay: boolean;
  cameraOpacity: number;
  cameraLive: boolean;
  cameraAlignOpen: boolean;
  /** the Calibrate dialog (CalibrateDialog.tsx): laser offset and scale, galvo lens test, a camera over the bed */
  /** Tools ▸ Calibrate Laser…: open, or open at a tab */
  calibrateOpen: boolean | "position" | "ruler" | "lens" | "redDot" | "timing" | "camera" | "rotary" | "rotaryLine";
  /** bumps whenever a new overlay image is ready */
  cameraFrameSeq: number;
  /** preview outlines (e.g. array copies) drawn dashed on the canvas */
  ghosts: import("./types").Item[];
  /** the nest panel's result, shown in place of the parts until OK: `of` is the design it was worked out from (it only
   *  counts while that's still the design, `packedPreview`), `items` each part where it would go, by id */
  /** nesting is being worked out: the canvas says so (a number: which page is being filled) */
  packing: boolean | number;
  nestPreview: {
    of: import("./types").Item[];
    /** by id; parts going onto further pages lie where those are drawn (`sheets`) */
    items: Map<string, import("./types").Item>;
    piece?: import("./types").BBox | null;
    /** the pages it would add, drawn beside this one */
    sheets?: NestSheets | null;
    /** parts not packed yet (the pages are filled one after another): not drawn */
    waiting?: Set<string>;
  } | null;
  /** Weld / Subtract / Intersect / Exclude result shown while the pointer is on its button */
  /** `lines`: an offset, drawn as outlines; `keep`: its originals stay, so they don't fade */
  boolPreview: { ids: string[]; paths: import("./types").Path[]; lines?: boolean; keep?: boolean } | null;
  /** open the page picker for a multi-page PDF / AI file */
  pdfPicker: { path: string; name: string; count: number } | null;
  /** shape drawn by the Shapes tool */
  libShape: import("./shapeLibrary").LibType;
  /** selected nodes while editing nodes: "pathIndex:pointIndex" */
  nodeSel: string[];
  /** Temporary contour review position, cleared when changing pages. */
  contourReview: { index: number; blockingOnly: boolean } | null;
  snapGrid: boolean;
  /** display units (documents are always mm) */
  units: import("./units").Units;
  snapObjects: boolean;
}

/** A new laser connection's number: never reused while the app runs (nor after the window reloads), so every laser
 *  event can be told apart by the connection it's from (several lasers can be connected at once). */
let sessionSeq = Date.now();
export const newSessionId = () => ++sessionSeq;

/** Counts on from the time the app started, so an id is never one already in a project made earlier (or copied from
 *  another tab or the art library). */
let uid = Date.now();
export const newId = (p = "i") => `${p}${(uid++).toString(36)}`;

/** Objects of a page read from a file: one with an id that's already taken gets its own (ids could repeat in projects
 *  saved before 2026-12-12; two such objects moved and were deleted together). */
export function ownIds(items: Item[]): Item[] {
  const seen = new Set<string>();
  return items.map((it) => {
    const own = seen.has(it.id) ? { ...it, id: newId() } : it;
    seen.add(own.id);
    return own;
  });
}

/** "Layer 01", "Layer 02"… for the `i`th layer (counting from 0). */
export const layerName = (i: number) => `Layer ${String(i + 1).padStart(2, "0")}`;

export function makeLayer(i: number, over: Partial<Layer> = {}): Layer {
  return {
    id: newId("L"),
    name: layerName(i),
    color: NEW_LAYER_ORDER[i % NEW_LAYER_ORDER.length],
    mode: "line",
    speed: 10,
    powerMax: 80,
    powerMin: 0,
    passes: 1,
    interval: 0.1,
    scanAngle: 0,
    dither: "jarvis",
    bidir: true,
    overscan: 2.5,
    overscanPct: 2.5,
    overscanAuto: false,
    airAssist: true,
    airLevel: 100,
    enabled: true,
    frequencyKhz: 30,
    pulseNs: 200,
    wobble: false,
    wobbleSize: 0.3,
    wobbleStep: 0.1,
    tabs: false,
    tabCount: 4,
    tabSize: 0.5,
    tabsSkipInner: true,
    crosshatch: false,
    offsetFill: false,
    angleStep: 0,
    fillIndividually: false,
    zOffset: 0,
    zStep: 0,
    zEvery: 1,
    outline: false,
    outlineSpeed: 20,
    outlinePower: 40,
    ramp: false,
    rampLength: 1,
    rampMin: 0,
    dotWidth: 0,
    halftoneCell: 0.8,
    halftoneAngle: 45,
    kerfOffset: 0,
    overcut: 0,
    startAtCorners: false,
    cutDirection: "any",
    leadIn: 0,
    leadOut: true,
    perforate: false,
    perfCut: 2,
    perfSkip: 1,
    ...over,
  };
}

export function defaultDoc(): Doc {
  return {
    layers: [
      // one layer to start; the user renames it or adds more
      makeLayer(0),
    ],
    items: [],
  };
}

const initialDoc = defaultDoc();

let state: AppState = {
  tabs: ["tab1"],
  tabId: "tab1",
  tabsSeq: 0,
  doc: initialDoc,
  pages: [{ id: "page1", name: "Page 1", doc: initialDoc }],
  pageId: "page1",
  selection: [],
  inGroup: null,
  activeLayerId: initialDoc.layers[0].id,
  tool: "select",
  view: "design",
  machine: null,
  machines: [],
  drivers: [],
  output: null,
  outputFor: null,
  generating: false,
  genError: null,
  projectPath: null,
  projectName: null,
  dirty: false,
  connected: false,
  connKind: "virtual",
  address: "",
  status: null,
  progress: null,
  jobPageId: null,
  console: [],
  simSpeed: 10,
  selectedOnly: false,
  outputKey: "",
  frameMode: "box",
  framing: false,
  dotOn: false,
  runFrom: null,
  paused: false,
  session: 0,
  materialHeight: (() => {
    try {
      const v = Number(localStorage.getItem("pilight.materialHeight"));
      return Number.isFinite(v) && v >= 0 ? v : 0;
    } catch {
      return 0;
    }
  })(),
  heightSet: (() => {
    try {
      const v = JSON.parse(localStorage.getItem("pilight.materialHeightSet") ?? "null");
      return v && typeof v.machineId === "string" && typeof v.at === "number" ? v : null;
    } catch {
      return null;
    }
  })(),
  heightOk: false,
  measuring: false,
  heightPicking: false,
  headCam: { open: false, src: null, busy: false, picking: false, at: "" },
  heightTarget: null,
  printCut: null,
  markPicking: 0,
  laserModel: "",
  upload: null,
  toast: null,
  polygonSides: 6,
  cornerRadius: 0,
  boxMakerOpen: false,
  barcodeOpen: false,
  menuKeys: {},
  keyMap: {},
  menuItems: [],
  shortcutsOpen: false,
  connectFailed: null,
  helpOpen: null,
  seriesCfg: { count: 1, waitForUser: true, delayS: 5 },
  series: { kind: "idle" },
  artLibraryOpen: false,
  imageAdjustId: null,
  editItemId: null,
  nodeRadiusOpen: false,
  shapeOptimizeOpen: false,
  shapePreview: null,
  textEditId: null,
  laserTest: null,
  materialTestOpen: false,
  setupOpen: false,
  offsetOpen: false,
  tangentPick: null,
  arrayAsk: null,
  machineDraft: null,
  deviceEditor: null,
  deviceList: false,
  deviceOnline: false,
  restoreLaser: null,
  library: { version: 1, entries: [] },
  libraryOpen: false,
  cameraCalibs: {},
  cameraDevice: "",
  cameraOverlay: true,
  cameraOpacity: 0.85,
  cameraLive: false,
  cameraAlignOpen: false,
  calibrateOpen: false,
  cameraFrameSeq: 0,
  ghosts: [],
  boolPreview: null,
  packing: false,
  nestPreview: null,
  pdfPicker: null,
  libShape: "heart",
  nodeSel: [],
  contourReview: null,
  snapGrid: getPrefs().snapGridDefault,
  units: (() => {
    try {
      return localStorage.getItem("pilight.units") === "in" ? "in" : "mm";
    } catch {
      return "mm";
    }
  })(),
  snapObjects: getPrefs().snapObjectsDefault,
  prefsOpen: false,
  aboutOpen: false,
  updateOpen: false,
  addLaserOpen: false,
  themeEditor: null,
  iconsOpen: false,
};

const subs = new Set<() => void>();
/** while a background tab's state is briefly in place (`inTab`), nobody is told: they'd draw the wrong tab */
let quiet = 0;
export const getState = () => state;
export function setState(p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  const patch = typeof p === "function" ? p(state) : p;
  const before = state;
  state = { ...state, ...patch };
  // editing inside a group ends when something outside it is selected, or the group is gone: back to the group round it
  if (state.inGroup && (patch.doc || patch.selection || patch.inGroup)) {
    const path = pathTo(state.doc.items, state.inGroup);
    state.inGroup = levelOf(state.doc.items, state.selection, path.length ? path : pathTo(before.doc.items, state.inGroup));
  }
  if (!quiet) subs.forEach((f) => f());
}
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};
/** Run `f` after every state change (outside React); returns the unsubscribe. */
export const subscribeStore = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export function useStore<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state));
}

// ---------------------------------------------------------------- history

const undoStack: Doc[] = [];
const redoStack: Doc[] = [];

/** The document before a run of changes that should undo as one (a held spinner button), or null. */
let heldDoc: Doc | null = null;

/** Replace the document, recording undo history. */
export function commit(doc: Doc, extra: Partial<AppState> = {}) {
  doc = withUniqueColors(doc); // no two layers on a page share a color
  // what's made while editing inside a group goes into it
  const inside = state.inGroup;
  if (inside && doc.items !== state.doc.items) {
    const had = new Set(state.doc.items.map((i) => i.id));
    const path = pathTo(state.doc.items, inside);
    doc = { ...doc, items: doc.items.map((it) => (had.has(it.id) || isIn(it, inside) ? it : putIn(it, path))) };
  }
  if (!heldDoc) {
    undoStack.push(state.doc);
    if (undoStack.length > 200) undoStack.shift();
  }
  redoStack.length = 0;
  setState({ doc, dirty: true, ...extra });
}

/** Make every commit until the returned function is called one undo step (a spinner button held down). */
export function holdHistory(): () => void {
  if (heldDoc) return () => {};
  heldDoc = state.doc;
  return () => {
    const before = heldDoc;
    heldDoc = null;
    if (before && before !== state.doc) {
      undoStack.push(before);
      if (undoStack.length > 200) undoStack.shift();
    }
  };
}

/** Live update without a history entry (used while dragging). */
export function preview(doc: Doc) {
  setState({ doc });
}

/** Push the doc as it was before a live drag began. */
export function pushHistory(before: Doc) {
  undoStack.push(before);
  redoStack.length = 0;
  setState({ dirty: true });
}

export function undo() {
  const d = undoStack.pop();
  if (!d) return;
  redoStack.push(state.doc);
  const sp = spreads.get(state.doc);
  if (sp?.before === d) takeSpread(sp);
  setState({ doc: d, selection: state.selection.filter((id) => d.items.some((i) => i.id === id)) });
}

export function redo() {
  const d = redoStack.pop();
  if (!d) return;
  undoStack.push(state.doc);
  const sp = spreads.get(d);
  if (sp?.before === state.doc && sp.taken.length) {
    insertPages(sp.taken);
    sp.taken = [];
  }
  setState({ doc: d });
}

export function resetHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
  histories.clear();
}

// ---------------------------------------------------------------- pages
// Each page is a design of its own (shapes, layers and their settings, undo
// history). Only the page being edited is in `doc`; switching stores it back.

const histories = new Map<string, { u: Doc[]; r: Doc[] }>();
let pageSeq = 1;
export const newPageId = () => `page${Date.now().toString(36)}${(pageSeq++).toString(36)}`;

/** A held galvo Red Dot is a looping frame: always stop it before leaving its tab or closing the app. */
export function stopRedDotFrame() {
  if (!state.dotOn) return;
  const session = state.session;
  setState({ dotOn: false, framing: false });
  void api.stopJob(session).catch((e) => toast(String(e), "error"));
}

/** Every page with its current design (the active one taken from `doc`). */
export const allPages = (): Page[] => state.pages.map((p) => (p.id === state.pageId ? { ...p, doc: state.doc } : p));

export function switchPage(id: string) {
  const target = state.pages.find((p) => p.id === id);
  if (!target || id === state.pageId) return;
  void stopManualFire(state.session).catch(e => toast(String(e), "error"));
  stopRedDotFrame();
  histories.set(state.pageId, { u: [...undoStack], r: [...redoStack] });
  const h = histories.get(id) ?? { u: [], r: [] };
  undoStack.splice(0, undoStack.length, ...h.u);
  redoStack.splice(0, redoStack.length, ...h.r);
  setState({
    pages: allPages(), pageId: id, doc: target.doc,
    selection: [], inGroup: null, nodeSel: [], contourReview: null, ghosts: [], activeLayerId: target.doc.layers[0]?.id ?? "", output: null,
  });
}

/** Add a page after the current one and go to it. */
export function addPage(name: string, doc: Doc) {
  const id = newPageId();
  const pages = allPages();
  const at = pages.findIndex((p) => p.id === state.pageId) + 1;
  pages.splice(at, 0, { id, name, doc: withUniqueColors(doc) });
  setState({ pages, dirty: true });
  switchPage(id);
}

/** Put pages in after the current one, without going to them. */
function insertPages(added: Page[]) {
  const pages = allPages();
  pages.splice(pages.findIndex((p) => p.id === state.pageId) + 1, 0, ...added);
  setState({ pages, dirty: true });
}

/** A change to this page that also moved objects onto new pages (nesting), by the design it left here: undoing it takes
 *  those pages away again (their objects are back on this one), and redoing it brings them back as they were. */
interface Spread {
  before: Doc;
  added: Page[];
  taken: Page[];
}
const spreads = new WeakMap<Doc, Spread>();

/** Replace this page's design and add pages after it, as one undo step. */
export function commitWithPages(doc: Doc, pages: { name: string; doc: Doc }[], extra: Partial<AppState> = {}) {
  const before = state.doc;
  const added = pages.map((p) => ({ id: newPageId(), name: p.name, doc: withUniqueColors(p.doc) }));
  commit(doc, extra);
  insertPages(added);
  spreads.set(state.doc, { before, added, taken: [] });
}

function takeSpread(sp: Spread) {
  const mine = new Map(sp.added.map((p) => [p.id, p.doc]));
  sp.taken = state.pages.filter((p) => mine.has(p.id));
  if (!sp.taken.length) return;
  setState({ pages: state.pages.filter((p) => !mine.has(p.id)), dirty: true });
  if (sp.taken.some((p) => p.doc !== mine.get(p.id))) toast(t("Undo took away the pages nesting added, with your changes on them. Redo brings them back."));
}

/** Names for `n` more pages: "Page 3", "Page 4"…, none taken yet. */
export function nextPageNames(n: number): string[] {
  const taken = new Set(state.pages.map((p) => p.name));
  const out: string[] = [];
  for (let k = state.pages.length + 1; out.length < n; k++) if (!taken.has(`Page ${k}`)) out.push(`Page ${k}`);
  return out;
}

export function renamePage(id: string, name: string) {
  setState({ pages: state.pages.map((p) => (p.id === id ? { ...p, name } : p)), dirty: true });
}

/** Remove a page (never the last one); a neighbor becomes current if it was. */
export function removePage(id: string) {
  if (state.pages.length < 2) return;
  const i = state.pages.findIndex((p) => p.id === id);
  if (i < 0) return;
  if (id === state.pageId) switchPage(state.pages[i + 1]?.id ?? state.pages[i - 1].id);
  histories.delete(id);
  setState({ pages: state.pages.filter((p) => p.id !== id), dirty: true });
}

/** Replace all pages (a new or opened project). History is reset by the caller. */
export function setPages(pages: Page[], activeId: string) {
  pages = pages.map((p) => ({ ...p, doc: withUniqueColors(p.doc) }));
  const active = pages.find((p) => p.id === activeId) ?? pages[0];
  histories.clear();
  setState({ pages, pageId: active.id, doc: active.doc, selection: [], inGroup: null, nodeSel: [], contourReview: null, activeLayerId: active.doc.layers[0]?.id ?? "", output: null });
}

// ---------------------------------------------------------------- laser tabs
// Each tab has its own design, laser and job (CLAUDE.md "Connection numbers and several lasers at once"). The
// front tab's are in `state`, as before tabs; each other tab's are set aside here: its share of the state
// (`TAB_KEYS`) and of the state modules keep for themselves (`tabLocal`: undo history, the job log's current job…).
// A background tab's laser events are handled by putting its state in place for a moment (`inTab`).

/** What of the state belongs to a tab. Everything else (the laser list, dialogs, tools, preferences, toasts) is the
 *  app's, whichever tab is in front. */
export const TAB_KEYS = [
  "doc", "pages", "pageId", "selection", "inGroup", "activeLayerId", "tangentPick", "view", "machine", "output", "outputFor", "generating", "genError",
  "projectPath", "projectName", "dirty", "connected", "connKind", "address", "status", "progress", "jobPageId", "console", "simSpeed",
  "selectedOnly", "outputKey", "frameMode", "framing", "dotOn", "runFrom", "paused", "session", "materialHeight", "heightSet", "heightOk", "measuring", "heightPicking", "markPicking", "headCam",
  "heightTarget", "printCut", "laserModel", "upload", "seriesCfg", "series", "ghosts", "nodeSel", "textEditId", "imageAdjustId",
  "editItemId", "nodeRadiusOpen", "pdfPicker", "cameraDevice", "contourReview",
] as const satisfies readonly (keyof AppState)[];
export type TabKey = (typeof TAB_KEYS)[number];
export type TabState = Pick<AppState, TabKey>;
/** A tab's starting values: the state as the app starts (nothing has changed it yet when this module loads) */
const TAB_DEFAULTS: TabState = Object.fromEntries(TAB_KEYS.map((k) => [k, state[k]])) as TabState;

/** A module's own per-tab state: what to set aside when its tab goes to the back, and how to take it back (undefined:
 *  a new tab, start afresh). */
export interface TabLocal<T> {
  save(): T;
  load(v: T | undefined): void;
}
const locals: TabLocal<unknown>[] = [];
/** Keep this per tab (call once, when the module loads). */
export function tabLocal<T>(l: TabLocal<T>) {
  locals.push(l as TabLocal<unknown>);
}

/** A tab that isn't in front: its state and its modules' */
interface Parked {
  state: TabState;
  locals: unknown[];
}
const parked = new Map<string, Parked>();

const takeTab = (): TabState => Object.fromEntries(TAB_KEYS.map((k) => [k, state[k]])) as TabState;
const park = (): Parked => ({ state: takeTab(), locals: locals.map((l) => l.save()) });
function unpark(p: Parked | undefined, fresh: TabState) {
  state = { ...state, ...(p?.state ?? fresh) };
  locals.forEach((l, i) => l.load(p?.locals[i]));
}

/** A background tab's state, as it is now (the tab bar's labels); the front tab's is `getState()`. */
export const tabState = (id: string): TabState | undefined => (id === state.tabId ? takeTab() : parked.get(id)?.state);

/** The tab whose laser connection this is (0: none). */
export function tabOfSession(session: number): string | undefined {
  if (!session) return undefined;
  if (state.session === session) return state.tabId;
  for (const [id, p] of parked) if (p.state.session === session) return id;
  return undefined;
}

/** Run `f` on tab `id`'s state: in front, just run it; in the back, its state is put in place while `f` runs, quietly,
 *  then set aside again. Only for what finishes at once (`f` mustn't wait: after a wait, the front tab is back). What
 *  `f` does to the app's state (a toast) stays. */
export function inTab<T>(id: string, f: () => T): T | undefined {
  if (id === state.tabId) return f();
  const p = parked.get(id);
  if (!p) return undefined;
  const front = park();
  const frontId = state.tabId;
  quiet++;
  try {
    // `tabId` says which tab is in place meanwhile (code that comes back to its tab later keeps it)
    unpark(p, p.state);
    state = { ...state, tabId: id };
    return f();
  } finally {
    parked.set(id, park());
    unpark(front, front.state);
    state = { ...state, tabId: frontId };
    quiet--;
    state = { ...state, tabsSeq: state.tabsSeq + 1 };
    subs.forEach((g) => g());
  }
}

/**
 * Put in the result of something that took a while (Weld, Offset, nesting…), begun when the state was `start`: in the
 * tab and on the page it was begun in, and only if the objects it was worked out from (`used`) are still as they were.
 * Otherwise nothing changes, and a message says so. `f` starts from `getState().doc` as it is now, so edits made
 * meanwhile stay.
 */
export function finishEdit(start: AppState, used: Item[], f: () => void): boolean {
  const done = inTab(start.tabId, () => {
    const now = new Set(state.doc.items);
    if (state.pageId !== start.pageId || used.some((it) => !now.has(it))) return false;
    f();
    return true;
  });
  if (!done) toast(t("The design changed while PiLight was working on it, so nothing was done. Try again."), "error");
  return !!done;
}

/** A background tab's state is in place (`inTab`): what's said now is about a tab that isn't in front. */
export const inBackground = () => quiet > 0;

/** Jobs and frames being got ready hold their tab in front (they read the design, then send it to the tab's laser). */
let held = 0;
/** Run `f` with the tab held in front: switching tabs waits until it's done. */
export async function holdTab<T>(f: () => Promise<T>): Promise<T> {
  held++;
  try {
    return await f();
  } finally {
    held--;
  }
}
export const tabHeld = () => held > 0;

/** Bring tab `id` to the front (the one in front goes to the back). False if a job is being got ready. */
export function switchTab(id: string): boolean {
  if (id === state.tabId || !parked.has(id)) return id === state.tabId;
  if (held || quiet) return false;
  void stopManualFire(state.session).catch(e => toast(String(e), "error"));
  stopRedDotFrame();
  const p = parked.get(id)!;
  parked.delete(id);
  parked.set(state.tabId, park());
  unpark(p, p.state);
  // its laser as the list has it now (it may have been edited while the tab was in the back)
  const m = state.machine && state.machines.find((x) => x.id === state.machine!.id);
  setState({ tabId: id, ...(m && m !== state.machine ? { machine: m, output: null } : {}) });
  return true;
}

/** A new tab after the front one, with this state, brought to the front. */
export function addTab(fresh: TabState): string | null {
  if (held || quiet) return null;
  void stopManualFire(state.session).catch(e => toast(String(e), "error"));
  stopRedDotFrame();
  const id = `tab${Date.now().toString(36)}${(tabSeq++).toString(36)}`;
  parked.set(state.tabId, park());
  unpark(undefined, fresh);
  const tabs = [...state.tabs];
  tabs.splice(tabs.indexOf(state.tabId) + 1, 0, id);
  setState({ tabs, tabId: id });
  return id;
}
let tabSeq = 1;

/** Forget tab `id` (never the last one); its neighbor comes to the front if it was in front. The caller ends its
 *  connection and asks about unsaved work first. */
export function removeTab(id: string): boolean {
  if (state.tabs.length < 2 || !state.tabs.includes(id)) return false;
  if (id === state.tabId) {
    const i = state.tabs.indexOf(id);
    if (!switchTab(state.tabs[i + 1] ?? state.tabs[i - 1])) return false;
  }
  parked.delete(id);
  setState({ tabs: state.tabs.filter((t) => t !== id) });
  return true;
}

/** Move tab `id` to place `to` in the tab bar (dragging a tab); the order is what the next session restores. */
export function moveTab(id: string, to: number): boolean {
  const from = state.tabs.indexOf(id);
  const at = Math.max(0, Math.min(state.tabs.length - 1, to));
  if (from < 0 || from === at) return false;
  const tabs = [...state.tabs];
  tabs.splice(from, 1);
  tabs.splice(at, 0, id);
  setState({ tabs });
  return true;
}

/** A new tab's state: an empty design on one page, this laser, not connected. */
export function freshTab(machine: Machine | null, connKind: ConnKind, address: string): TabState {
  const doc = defaultDoc();
  const pageId = newPageId();
  return {
    ...TAB_DEFAULTS,
    doc,
    pages: [{ id: pageId, name: "Page 1", doc }],
    pageId,
    activeLayerId: doc.layers[0].id,
    machine,
    connKind,
    address,
    // the camera set up for this laser, if any
    cameraDevice: (machine && state.cameraCalibs[machine.id]?.source) || "",
    headCam: { open: false, src: null, busy: false, picking: false, at: "" },
    markPicking: 0,
    console: [],
    selection: [],
    inGroup: null,
    ghosts: [],
    nodeSel: [],
  };
}

// the undo history is the tab's
tabLocal({
  save: () => ({ u: [...undoStack], r: [...redoStack], h: new Map(histories) }),
  load: (v) => {
    undoStack.splice(0, undoStack.length, ...(v?.u ?? []));
    redoStack.splice(0, redoStack.length, ...(v?.r ?? []));
    histories.clear();
    v?.h.forEach((x, k) => histories.set(k, x));
  },
});

// ---------------------------------------------------------------- helpers

export function updateItems(ids: string[], f: (it: Item) => Item) {
  const set = new Set(ids);
  commit({ ...state.doc, items: state.doc.items.map((it) => (set.has(it.id) ? f(it) : it)) });
}

/** Change a layer, or a sub-layer by its key ("<layer>~<sub>", src/lib/subLayers.ts) */
export function updateLayer(id: string, patch: Partial<Layer> & Pick<SubLayer, "runLast" | "cleanEvery" | "cleanWhole">) {
  if (isSubKey(id)) {
    const { color: _c, hidden: _h, locked: _l, subs: _s, ...p } = patch;
    return commit({ ...state.doc, layers: patchSub(state.doc.layers, id, p) });
  }
  const { runLast: _r, cleanEvery: _e, cleanWhole: _w, ...p } = patch; // a sub-layer's only
  commit({ ...state.doc, layers: state.doc.layers.map((l) => (l.id === id ? { ...l, ...p } : l)) });
}

/** Add a sub-layer to a layer, and select it: a Line pass at the layer's own speed and power (the usual one: cut round
 *  what was just filled), or settings of its own (LightBurn import) */
export function addSubLayer(layerId: string, over: Partial<SubLayer> = {}) {
  const l = state.doc.layers.find((x) => x.id === layerId);
  if (!l) return;
  const n = (l.subs?.length ?? 0) + 1;
  const base = toSub({ ...l, mode: "line", cut: undefined, material: undefined, passes: 1 });
  const sub: SubLayer = { ...base, ...over, id: newId("S"), name: over.name || `Sub-layer ${n}` };
  commit({ ...state.doc, layers: state.doc.layers.map((x) => (x.id === layerId ? { ...x, subs: [...(x.subs ?? []), sub] } : x)) }, { activeLayerId: subKey(layerId, sub.id) });
}

/** Remove a sub-layer by its key. If it was the selected one, its layer becomes the selected one; otherwise the
 *  selection stays (a row's own remove button can take away a sub-layer that isn't selected). */
export function removeSubLayer(key: string) {
  const [lid, sid] = splitKey(key);
  commit(
    { ...state.doc, layers: state.doc.layers.map((l) => (l.id === lid && l.subs ? { ...l, subs: l.subs.filter((s) => s.id !== sid) } : l)) },
    state.activeLayerId === key ? { activeLayerId: lid } : {},
  );
}

export function addItems(items: Item[], layers = state.doc.layers) {
  // new items take the bottom-left anchor unless they bring their own (pasted copies, imported images)
  items = items.map((it) => (it.anchor ? it : { ...it, anchor: DEFAULT_ANCHOR }));
  commit({ ...state.doc, layers, items: [...state.doc.items, ...items] }, { selection: items.map((i) => i.id) });
}

/** Can this item be clicked, selected or moved? (not on a hidden or locked layer) */
export function pickable(it: Item, doc: Doc = state.doc): boolean {
  const l = doc.layers.find((x) => x.id === it.layerId);
  return !l?.hidden && !l?.locked;
}
/** The objects as they burn: the top layer of the list first, each layer's in the order they were made. Drawn this way,
 *  what burns last lies on top (the user, 2026-12-13). */
export function inBurnOrder(doc: Pick<Doc, "layers" | "items">): Item[] {
  const at = new Map(doc.layers.map((l, i) => [l.id, i]));
  const n = (it: Item) => at.get(it.layerId) ?? -1;
  return [...doc.items].sort((a, b) => n(a) - n(b)); // a stable sort: the order within a layer stays
}
/** The parts the nest panel shows packed (not yet in the design), by id; null when it shows none. */
export const packedPreview = (s: AppState = state) => (s.nestPreview?.of === s.doc.items ? s.nestPreview.items : null);
/** The piece of material the parts are shown packed into, while that's still the design. */
export const packedPiece = (s: AppState = state) => (s.nestPreview?.of === s.doc.items ? s.nestPreview.piece ?? null : null);

/** The pages nesting would add, while that's still the design. */
export const packedSheets = (s: AppState = state) => (s.nestPreview?.of === s.doc.items ? s.nestPreview.sheets ?? null : null);

/** Is this item drawn on the canvas? */
export function shown(it: Item, doc: Doc = state.doc): boolean {
  return !doc.layers.find((x) => x.id === it.layerId)?.hidden;
}

export function selectedItems(s = state): Item[] {
  const set = new Set(s.selection);
  return s.doc.items.filter((i) => set.has(i.id));
}

export function layerFor(mode: "line" | "fill" | "image"): string {
  // a sub-layer being edited: new objects go on its layer
  const active = state.doc.layers.find((l) => l.id === splitKey(state.activeLayerId)[0]);
  if (mode === "image") {
    if (active?.mode === "image") return active.id;
    const l = state.doc.layers.find((x) => x.mode === "image");
    if (l) return l.id;
    const nl = makeLayer(state.doc.layers.length, { name: "Image", mode: "image", speed: 150, powerMax: 50, color: freeLayerColor(state.doc.layers) });
    setState({ doc: { ...state.doc, layers: [...state.doc.layers, nl] } });
    return nl.id;
  }
  if (active && active.mode !== "image") return active.id;
  const l = state.doc.layers.find((x) => x.mode !== "image");
  if (l) return l.id;
  const nl = makeLayer(state.doc.layers.length, { color: freeLayerColor(state.doc.layers) });
  setState({ doc: { ...state.doc, layers: [...state.doc.layers, nl] } });
  return nl.id;
}

/** An image layer of its own for a new picture (Preferences ▸ Workspace, "Put each new image on its own layer", the user,
 *  2026-12-20, PiLight#106): an image layer with nothing on it yet, else a new one, "Image", "Image 2"… */
export function ownImageLayer(): string {
  const { layers, items } = state.doc;
  const empty = layers.find((l) => l.mode === "image" && !items.some((i) => i.layerId === l.id));
  if (empty) return empty.id;
  const taken = new Set(layers.map((l) => l.name));
  let name = "Image";
  for (let n = 2; taken.has(name); n++) name = `Image ${n}`;
  const nl = makeLayer(layers.length, { name, mode: "image", speed: 150, powerMax: 50, color: freeLayerColor(layers) });
  setState({ doc: { ...state.doc, layers: [...layers, nl] } });
  return nl.id;
}

/** A Cut layer with this kerf offset for new parts (the Box Maker), and the layers with it in: the current layer if it's a
 *  Cut with that offset or has nothing on it, else another Cut with that offset, else a new one with the current
 *  layer's settings. A layer with objects on it keeps its own, or they'd come out another size. */
export function cutLayerFor(kerfOffset: number, name: string): { id: string; layers: Layer[] } {
  const { layers, items } = state.doc;
  const fits = (l: Layer) => modeChoice(l) === "cut" && Math.abs((l.kerfOffset ?? 0) - kerfOffset) < 1e-9;
  const active = layers.find((l) => l.id === splitKey(state.activeLayerId)[0]);
  if (active && fits(active)) return { id: active.id, layers };
  if (active?.mode === "line" && !items.some((i) => i.layerId === active.id))
    return { id: active.id, layers: layers.map((l) => (l === active ? { ...l, ...modePatch("cut"), kerfOffset } : l)) };
  const other = layers.find(fits);
  if (other) return { id: other.id, layers };
  const nl = makeLayer(layers.length, { ...(active?.mode === "line" ? settingsOf(active) : {}), ...modePatch("cut"), kerfOffset, name, color: freeLayerColor(layers) });
  return { id: nl.id, layers: [...layers, nl] };
}

export function toast(text: string, kind: "info" | "error" = "info", ms = kind === "error" ? 6000 : 3000) {
  setState({ toast: { text, kind } });
  const t = state.toast;
  setTimeout(() => {
    if (state.toast === t) setState({ toast: null });
  }, ms);
}

export function log(m: ConsoleMsg) {
  setState((s) => ({ console: [...s.console.slice(-499), m] }));
}

export function clearConsole() {
  setState({ console: [] });
}
