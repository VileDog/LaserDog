// The right-hand dock: two tab groups (top and bottom) plus panes floating
// over the window. Every pane lives in exactly one place, or is hidden.
// The layout is remembered between runs.
import { useSyncExternalStore } from "react";
import { t } from "./i18n";

export type PaneId = "layers" | "laser" | "console" | "move" | "job" | "history" | "printcut" | "rotary";
export type Where = "top" | "bottom";

export const PANES: Record<PaneId, { title: string; hint: string }> = {
  layers: { title: t("Layers"), hint: t("Layers and their cut / engrave settings") },
  laser: { title: t("Laser"), hint: t("Machine and connection") },
  console: { title: t("Console"), hint: t("Machine messages, commands and macros") },
  move: { title: t("Move"), hint: t("Jog and home the head") },
  job: { title: t("Job"), hint: t("Frame, start, pause and stop") },
  history: { title: t("History"), hint: t("Jobs you've run and how long they took") },
  printcut: { title: t("Print & Cut"), hint: t("Line up cuts with printed artwork") },
  rotary: { title: t("Rotary"), hint: t("Rotary attachment for cylinders") },
};
export const PANE_IDS = Object.keys(PANES) as PaneId[];

/** A pane's title for the machine on the open tab: a plasma cutter's Laser pane is its Cutter pane (the user, 2026-12-21). */
export const paneTitle = (id: PaneId, kind?: string): string => (id === "laser" && (kind === "plasma" || kind === "blade") ? t("Cutter") : PANES[id].title);

export type Group = { tabs: PaneId[]; active: PaneId | null };
export type Float = { id: PaneId; x: number; y: number; w: number; h: number };
export type DockLayout = { top: Group; bottom: Group; floating: Float[]; split: number; width: number; /** the whole dock is in a window of its own */ detached: boolean };
/** A pane being dragged, and the dock group (and tab slot) under the pointer. */
export type Drag = {
  /** "all": the whole dock, on its way to a window of its own */
  id: PaneId | "all"; x: number; y: number; over: Where | null; index: number | null;
  /** the drag began in the panels' own window (x and y are on its page) */
  own?: boolean;
};

/** The layout on a first start (and after Reset Panel Layout): the user's own, 2026-12-05, sizes 2026-12-15
 *  (opening on Layers and Laser rather than the tabs they last had in front). */
/** Panes that are always somewhere: the Layers panel can be moved but not closed (the user, 2026-12-20). */
export const ALWAYS: readonly PaneId[] = ["layers"];

export const DEFAULT_LAYOUT: DockLayout = {
  top: { tabs: ["layers", "console"], active: "layers" },
  bottom: { tabs: ["laser", "job", "move", "rotary", "history"], active: "laser" },
  floating: [],
  split: 0.82, // the top group gets about four fifths
  width: 380,
  detached: false,
};

const NARROWEST = 260, WIDEST = 560;
/** The narrowest the dock can be with every tab showing (measured in Dock.tsx: it depends on the tabs open and the
 *  language). With more tabs than fit the widest dock, they scroll. */
let tabsWidth = NARROWEST;
export const setTabsWidth = (w: number) => (tabsWidth = Math.min(WIDEST, Math.max(NARROWEST, Math.ceil(w))));
/** How wide the dock is: as the user left it, but never clipping its tabs. */
export const dockWidth = (d: DockLayout) => Math.max(d.width, tabsWidth);

const KEY = "pilight.dock";
const clone = (d: DockLayout): DockLayout => JSON.parse(JSON.stringify(d));

/** Read a saved layout, dropping anything unknown or duplicated. */
export function sanitize(raw: unknown): DockLayout {
  const d = clone(DEFAULT_LAYOUT);
  if (!raw || typeof raw !== "object") return d;
  const r = raw as Partial<DockLayout>;
  const seen = new Set<PaneId>();
  const ok = (id: unknown): id is PaneId => typeof id === "string" && id in PANES && !seen.has(id as PaneId) && !!seen.add(id as PaneId);
  for (const w of ["top", "bottom"] as const) {
    const g = r[w];
    const tabs = Array.isArray(g?.tabs) ? g!.tabs.filter(ok) : [];
    d[w] = { tabs, active: g?.active && tabs.includes(g.active) ? g.active : tabs[0] ?? null };
  }
  d.floating = Array.isArray(r.floating)
    ? r.floating.filter((f) => f && ok(f.id)).map((f) => ({ id: f.id, x: +f.x || 80, y: +f.y || 80, w: Math.max(220, +f.w || 320), h: Math.max(160, +f.h || 360) }))
    : [];
  if (typeof r.split === "number") d.split = Math.min(0.85, Math.max(0.15, r.split));
  if (typeof r.width === "number") d.width = Math.min(WIDEST, Math.max(NARROWEST, r.width));
  d.detached = r.detached === true;
  // one closed before it had to stay (0.32 and earlier) comes back at the top
  for (const id of ALWAYS) if (!seen.has(id)) { d.top.tabs.unshift(id); d.top.active ??= id; }
  return d;
}

function load(): DockLayout {
  try {
    const s = localStorage.getItem(KEY);
    if (!s) return clone(DEFAULT_LAYOUT);
    const d = sanitize(JSON.parse(s));
    // exactly half was the old default, never dragged: move it to the new one
    if (d.split === 0.5) d.split = DEFAULT_LAYOUT.split;
    return d;
  } catch {
    return clone(DEFAULT_LAYOUT);
  }
}

let layout = load();
let drag: Drag | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};
export const getLayout = () => layout;
export const useDock = () => useSyncExternalStore(subscribe, () => layout);
export const useDrag = () => useSyncExternalStore(subscribe, () => drag);
export function setDrag(d: Drag | null) {
  drag = d;
  emit();
}

function set(next: DockLayout, persist = true) {
  layout = next;
  if (persist) {
    try {
      localStorage.setItem(KEY, JSON.stringify(layout));
    } catch {
      /* no storage: the layout just won't be remembered */
    }
  }
  emit();
}
/** Apply a change to a copy of the layout. `persist` false while dragging a splitter. */
function update(f: (d: DockLayout) => void, persist = true) {
  const d = clone(layout);
  f(d);
  set(d, persist);
}
export const saveLayout = () => set(layout);

// ---------------------------------------------------------------- pure operations (tested)

/** Panes that are open (docked as a tab or floating), for the View menu ticks. */
export const openPanes = (d: DockLayout): PaneId[] => PANE_IDS.filter((id) => placeOf(d, id) != null);

/** Where a pane is now. */
export function placeOf(d: DockLayout, id: PaneId): Where | "float" | null {
  if (d.top.tabs.includes(id)) return "top";
  if (d.bottom.tabs.includes(id)) return "bottom";
  return d.floating.some((f) => f.id === id) ? "float" : null;
}

/** Take a pane out of wherever it is; returns its old floating box, if any. */
export function detach(d: DockLayout, id: PaneId): Float | undefined {
  for (const w of ["top", "bottom"] as const) {
    const g = d[w];
    const i = g.tabs.indexOf(id);
    if (i < 0) continue;
    g.tabs.splice(i, 1);
    if (g.active === id) g.active = g.tabs[Math.min(i, g.tabs.length - 1)] ?? null;
  }
  const f = d.floating.find((x) => x.id === id);
  d.floating = d.floating.filter((x) => x.id !== id);
  return f;
}

export function dockIn(d: DockLayout, id: PaneId, where: Where, index?: number | null) {
  detach(d, id);
  const g = d[where];
  const at = index == null ? g.tabs.length : Math.max(0, Math.min(index, g.tabs.length));
  g.tabs.splice(at, 0, id);
  g.active = id;
}

export function floatAt(d: DockLayout, id: PaneId, x: number, y: number, w = 320, h = 380) {
  const old = detach(d, id);
  d.floating.push({ id, x, y, w: old?.w ?? w, h: old?.h ?? h });
}

// ---------------------------------------------------------------- actions

export const dockPane = (id: PaneId, where: Where, index?: number | null) => update((d) => dockIn(d, id, where, index));
export const floatPane = (id: PaneId, x: number, y: number) => update((d) => floatAt(d, id, x, y));
export const closePane = (id: PaneId) => { if (!ALWAYS.includes(id)) update((d) => void detach(d, id)); };
export const activate = (where: Where, id: PaneId) => update((d) => void (d[where].active = id));
/** Move the whole dock to a window of its own, or put it back. */
export const setDetached = (on: boolean) => { if (layout.detached !== on) update((d) => void (d.detached = on)); };
export const resetLayout = () => set(clone(DEFAULT_LAYOUT));
export const setSplit = (split: number, persist = false) => update((d) => void (d.split = Math.min(0.85, Math.max(0.15, split))), persist);
export const setWidth = (width: number, persist = false) => update((d) => void (d.width = Math.min(WIDEST, Math.max(tabsWidth, width))), persist);
export const moveFloat = (id: PaneId, patch: Partial<Float>, persist = false) =>
  update((d) => {
    const f = d.floating.find((x) => x.id === id);
    if (f) Object.assign(f, patch);
  }, persist);
export const raiseFloat = (id: PaneId) => {
  const i = layout.floating.findIndex((f) => f.id === id);
  if (i < 0 || i === layout.floating.length - 1) return;
  update((d) => {
    const [f] = d.floating.splice(i, 1);
    d.floating.push(f);
  });
};

/** Where a pane sits in the starting layout: the Console and Layers at the top, the laser's panels below (the user, 2026-12-20).
 *  Print & Cut, closed to begin with, opens at the top, where its steps have room (the user, 2026-12-22). */
const homeOf = (id: PaneId): Where => (id === "printcut" || DEFAULT_LAYOUT.top.tabs.includes(id) ? "top" : "bottom");

/** Show a pane: bring it forward where it is, or put a hidden one in `where`. */
export function showPane(id: PaneId, where: Where = homeOf(id)) {
  const p = placeOf(layout, id);
  if (p === "float") return raiseFloat(id);
  if (p) return activate(p, id);
  dockPane(id, where);
}
