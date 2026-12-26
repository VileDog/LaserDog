// The right-hand dock and the floating panes.
// - Top and bottom halves each hold tabs; click a tab to show that pane.
// - Drag a tab to the other half, or out over the design to float it.
// - Drag a floating pane's title bar onto either half to snap it back.
// - The button beside "+" (or dragging the strip off the window) moves it all to a window of its own, and back.
// - "+" adds a hidden pane to that half; the splitter and left edge resize.
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { Menu } from "@tauri-apps/api/menu";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask } from "@tauri-apps/plugin-dialog";
import { useThemeSeq } from "../lib/themes";
import { uiScale } from "../lib/uiScale";
import {
  ALWAYS, PANES, PANE_IDS, paneTitle, activate, closePane, dockPane, dockWidth, setTabsWidth, floatPane, getLayout, moveFloat, openPanes, placeOf, raiseFloat, resetLayout, saveLayout,
  setDetached, setDrag, setSplit, setWidth, useDock, useDrag, type Drag, type Float, type PaneId, type Where,
} from "../lib/dock";
import { WinContext, learnPlaces, onScreen, openPanels, panelsWin, placeIn, popupMenu, useWin, type PageWindow } from "../lib/panelsWindow";
import { api } from "../lib/api";
import { t } from "../lib/i18n";
import { getState, setState, toast, useStore } from "../lib/store";
import { LayersPanel } from "./LayersPanel";
import { ConsolePane, HistoryPane, JobPane, LaserPane, MovePane, RotaryPane } from "./LaserPanel";
import { PrintCutPane } from "./PrintCut";

const CONTENT: Record<PaneId, () => ReactNode> = {
  layers: () => <LayersPanel />,
  laser: () => <LaserPane />,
  console: () => <ConsolePane />,
  move: () => <MovePane />,
  job: () => <JobPane />,
  history: () => <HistoryPane />,
  printcut: () => <PrintCutPane />,
  rotary: () => <RotaryPane />,
};

/** The × on a panel: it asks first, as it's easily hit when going to a tab (PiLight#177). */
async function closeAsking(id: PaneId, title: string) {
  if (await ask(t("Close the {title} panel? You can bring it back with the + beside the tabs.", { title }), { title: t("Close panel"), okLabel: t("Close"), cancelLabel: t("Keep") })) closePane(id);
}

/** Which dock half (and tab slot) is under the pointer, ignoring floating panes and the drag ghost. */
function dropTarget(ev: MouseEvent): { over: Where | null; index: number | null } {
  // the panels' own window lies in front of this one
  const own = panelsWin();
  const w = own && placeIn(own, ev) ? own : window;
  const at = placeIn(w, ev);
  if (!at) return { over: null, index: null };
  const { x, y } = at;
  for (const el of w.document.elementsFromPoint(x, y)) {
    const g = (el as HTMLElement).closest?.("[data-dock]") as HTMLElement | null;
    if (!g) continue;
    const over = g.dataset.dock as Where;
    // drop before the tab under the pointer, or after the last one
    const tabs = [...g.querySelectorAll<HTMLElement>(".dock-tab")];
    const strip = g.querySelector(".dock-tabs")?.getBoundingClientRect();
    let index: number | null = null;
    if (strip && y >= strip.top && y <= strip.bottom) {
      index = tabs.findIndex((tab) => x < tab.getBoundingClientRect().left + tab.offsetWidth / 2);
      if (index < 0) index = tabs.length;
    }
    return { over, index };
  }
  return { over: null, index: null };
}

/** Follow the mouse until it's released. */
function track(e: React.MouseEvent, move: (ev: MouseEvent) => void, up: (ev: MouseEvent) => void) {
  e.preventDefault();
  const window = e.view as unknown as Window, { document } = window; // the one the drag is in
  const mm = (ev: MouseEvent) => move(ev);
  const mu = (ev: MouseEvent) => {
    window.removeEventListener("mousemove", mm);
    window.removeEventListener("mouseup", mu);
    document.body.classList.remove("dock-dragging");
    up(ev);
  };
  document.body.classList.add("dock-dragging");
  window.addEventListener("mousemove", mm);
  window.addEventListener("mouseup", mu);
}

/** Press on a tab: a click activates it; a drag moves it to a half or floats it. */
function tabDown(e: React.MouseEvent, id: PaneId, where: Where) {
  if (e.button !== 0) return;
  const sx = e.clientX, sy = e.clientY;
  void learnPlaces();
  let moved = false;
  track(
    e,
    (ev) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
      moved = true;
      setDrag({ id, x: ev.clientX, y: ev.clientY, own: ev.view !== window, ...dropTarget(ev) });
    },
    (ev) => {
      setDrag(null);
      if (!moved) return activate(where, id);
      const hit = dropTarget(ev);
      if (hit.over) return dockPane(id, hit.over, hit.index);
      // from the panels' own window it floats over the design only when it's dropped there
      // dropped outside the window, nothing happens: the tab stays where it was (the user, 2026-12-20; it floated out of sight)
      const at = placeIn(window, ev);
      if (at) floatPane(id, inside(at.x - 60, window.innerWidth - 220), inside(at.y - 14, window.innerHeight - 120));
    },
  );
}

/** A float's left or top edge, kept between 8 px and `most` (where enough of it still shows). */
const inside = (v: number, most: number) => Math.max(8, Math.min(Math.max(8, most), v));

/** Press on the empty part of a tab strip: dragged off the dock, the whole dock goes to a window of its own there. */
function stripDown(e: React.MouseEvent) {
  if (e.button !== 0 || getLayout().detached) return;
  const dock = (e.target as HTMLElement).closest(".dock")!.getBoundingClientRect();
  void learnPlaces();
  const grip = { x: e.clientX - dock.left, y: e.clientY - dock.top };
  const off = (ev: MouseEvent) => ev.clientX < dock.left - 30 || ev.clientX > dock.right + 30 || ev.clientY < dock.top - 60 || ev.clientY > dock.bottom + 30;
  track(
    e,
    (ev) => setDrag(off(ev) ? { id: "all", x: ev.clientX, y: ev.clientY, over: null, index: null } : null),
    (ev) => {
      setDrag(null);
      if (!off(ev)) return;
      const at = onScreen(ev);
      openAt = at && { x: at.x - grip.x * at.k, y: at.y - grip.y * at.k };
      setDetached(true);
    },
  );
}
/** Where a dock just dragged off goes, once (on the screen); otherwise its window opens where it was the last time. */
let openAt: { x: number; y: number } | null = null;

async function addMenu(where: Where) {
  const d = getLayout();
  const hidden = PANE_IDS.filter((id) => !placeOf(d, id));
  const menu = await Menu.new({
    items: [
      ...(hidden.length
        ? hidden.map((id) => ({ text: paneTitle(id, getState().machine?.kind), action: () => dockPane(id, where) }))
        : [{ text: t("All panes are showing"), enabled: false }]),
      { item: "Separator" as const },
      d.detached
        ? { text: t("Put the Panels Back"), action: () => setDetached(false) }
        : { text: t("Move Panels to Their Own Window"), action: () => setDetached(true) },
      { text: t("Reset Panel Layout"), action: resetLayout },
    ],
  });
  await popupMenu(menu);
}

function DockGroup({ where, grow, minHeight, first }: { where: Where; grow: number; minHeight?: number; first?: boolean }) {
  const kind = useStore((s) => s.machine?.kind);
  const d = useDock();
  const drag = useDrag();
  const g = d[where];
  const dropping = drag?.over === where;
  return (
    <section className={`dock-group ${dropping ? "drop" : ""} ${g.tabs.length ? "" : "empty"}`} data-dock={where} style={{ flexGrow: grow, minHeight }}>
      <div className="dock-tabs">
        {g.tabs.map((id, i) => (
          <Fragment key={id}>
            {dropping && drag?.index === i && <span className="dock-caret" />}
            <div
              className={`dock-tab ${g.active === id ? "on" : ""} ${drag?.id === id ? "dragging" : ""}`}
              title={`${PANES[id].hint}\n${t("Drag to move, or out over the design to float it")}`}
              onMouseDown={(e) => tabDown(e, id, where)}
            >
              <span>{paneTitle(id, kind)}</span>
              {!ALWAYS.includes(id) && (
                <button className="dock-x" title={t("Close {title} (bring it back with +)", { title: paneTitle(id, kind) })} onMouseDown={(e) => e.stopPropagation()} onClick={() => void closeAsking(id, paneTitle(id, kind))}>
                  ×
                </button>
              )}
            </div>
          </Fragment>
        ))}
        {dropping && drag?.index === g.tabs.length && <span className="dock-caret" />}
        <span className={`spacer${d.detached ? "" : " dock-grip"}`} title={d.detached ? undefined : t("Drag off to move the panels to their own window")} onMouseDown={stripDown} />
        {first && (
          <button
            className="dock-btn dock-window"
            title={d.detached ? t("Put the panels back in the main window") : t("Move the panels to their own window")}
            onClick={() => setDetached(!d.detached)}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
              {d.detached
                ? <><path d="M2 3h12v10H2zM10 3v10" /><path d="M4 8h4M6.2 6.2L8 8L6.2 9.8" /></>
                : <><path d="M8 3H2v10h10V8" /><path d="M10 2h4v4M14 2L8 8" /></>}
            </svg>
          </button>
        )}
        <button className="dock-btn" title={t("Show another pane here")} onClick={() => addMenu(where)}>＋</button>
      </div>
      {g.tabs.length ? (
        g.tabs.map((id) => (
          // inactive tabs stay mounted (hidden) so they keep their state
          // (in the bottom half they're laid out invisibly instead, so the half can be sized to the tallest)
          <div key={id} className={`dock-body${where === "bottom" && g.active !== id ? " offstage" : ""}`} hidden={where !== "bottom" && g.active !== id} data-pane={id}>
            {id === "move" && g.active !== id ? null : CONTENT[id]()}
          </div>
        ))
      ) : (
        <div className="dock-empty">{t("Drag a tab here, or use ＋")}</div>
      )}
    </section>
  );
}

/** Panes that should scroll instead of making the bottom half taller than the available space. */
const GROWS = new Set<PaneId>(["console", "history", "layers", "printcut"]);

/** The right-hand side of the window. */
export function DockSidebar() {
  const d = useDock();
  const win = useWin();
  // keep the View menu's panel checkmarks in step with what's open
  useEffect(() => {
    api.setOpenPanels([...openPanes(d), ...(d.detached ? ["window"] : [])]).catch(() => {});
  }, [d]);
  const ref = useRef<HTMLElement>(null);
  const topN = d.top.tabs.length, botN = d.bottom.tabs.length;
  // the bottom half never gets shorter than its tallest tab (lists that grow, like the
  // Console and History, scroll instead and don't count); a little of the top stays visible
  const [botMin, setBotMin] = useState(0);
  useLayoutEffect(() => {
    const aside = ref.current;
    const bottom = aside?.querySelector<HTMLElement>('[data-dock="bottom"]');
    if (!aside || !bottom || !topN || !botN) return setBotMin(0);
    const measure = () => {
      const tabs = bottom.querySelector<HTMLElement>(".dock-tabs")?.offsetHeight ?? 0;
      // a tab's content height: where its last element ends (not the body's own box, which for
      // the showing tab fills the half — measuring that made the minimum the current height)
      let tallest = 0;
      bottom.querySelectorAll<HTMLElement>(".dock-body").forEach((b) => {
        if (GROWS.has(b.dataset.pane as PaneId)) return;
        const top = b.getBoundingClientRect().top - b.scrollTop;
        let end = 0;
        for (const c of Array.from(b.children)) end = Math.max(end, c.getBoundingClientRect().bottom - top);
        const pad = parseFloat(win.getComputedStyle(b).paddingBottom) || 0;
        tallest = Math.max(tallest, end + pad);
      });
      setBotMin(Math.min(tabs + tallest, Math.max(0, aside.clientHeight - 140)));
    };
    measure();
    const ro = new win.ResizeObserver(measure);
    ro.observe(aside);
    bottom.querySelectorAll(".dock-body > *").forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [d, topN, botN, win]);
  // wide enough that no tab (or the buttons after them) is cut off: the empty part between them is all that gives
  const [tabsMin, setTabsMin] = useState(0);
  useThemeSeq();
  const scale = uiScale(); // the theme's size: the window needs its width in screen units: told again when the size changes
  useLayoutEffect(() => {
    const strips = [...(ref.current?.querySelectorAll<HTMLElement>(".dock-tabs") ?? [])];
    const measure = () => {
      const need = strips.map((s) => {
        const parts = ([...s.children] as HTMLElement[]).filter((c) => !c.classList.contains("dock-caret"));
        const gaps = parts.length - 1 + 4; // .dock-tabs: 1 px between them, 4 px at the end
        return parts.reduce((w, c) => w + (c.classList.contains("spacer") ? 12 : c.getBoundingClientRect().width), gaps);
      });
      setTabsMin(setTabsWidth(Math.max(0, ...need) + 1)); // + 1: the dock's own edge
    };
    measure();
    const ro = new win.ResizeObserver(measure); // the text's size can change (a font that loads, the theme)
    strips.forEach((s) => s.querySelectorAll(".dock-tab").forEach((x) => ro.observe(x)));
    return () => ro.disconnect();
  }, [d, win]);
  useEffect(() => {
    if (win !== window && tabsMin) void invoke("set_panels_min_width", { width: tabsMin }).catch(() => {});
  }, [tabsMin, win, scale]);
  // an empty half shrinks to its tab strip; the other takes the room
  const [gt, gb] = topN && botN ? [d.split, 1 - d.split] : topN ? [1, 0] : botN ? [0, 1] : [0.5, 0.5];
  const splitDown = (e: React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    track(e, (ev) => setSplit((ev.clientY - r.top) / r.height), saveLayout);
  };
  const widthDown = (e: React.MouseEvent) => {
    const right = ref.current!.getBoundingClientRect().right;
    track(e, (ev) => setWidth(right - ev.clientX), saveLayout);
  };
  return (
    <aside className={`sidebar dock${win === window ? "" : " own"}`} ref={ref} style={win === window ? { width: d.width, minWidth: tabsMin || undefined } : undefined}>
      {win === window && <div className="dock-resize" title={t("Drag to resize")} onMouseDown={widthDown} />}
      <DockGroup where="top" grow={gt} first />
      {topN > 0 && botN > 0 && <div className="dock-split" title={t("Drag to resize")} onMouseDown={splitDown} />}
      <DockGroup where="bottom" grow={gb} minHeight={botMin || undefined} />
    </aside>
  );
}

function FloatingPane({ f, z }: { f: Float; z: number }) {
  const kind = useStore((s) => s.machine?.kind);
  // one saved off the window (dropped past its edge before 0.33, or the window got smaller) is drawn inside it
  const left = inside(f.x, window.innerWidth - 60), top = inside(f.y, window.innerHeight - 30);
  const titleDown = (e: React.MouseEvent) => {
    void learnPlaces();
    if (e.button !== 0) return;
    raiseFloat(f.id);
    const ox = e.clientX - left, oy = e.clientY - top;
    track(
      e,
      (ev) => {
        const x = Math.min(window.innerWidth - 60, Math.max(0, ev.clientX - ox));
        const y = Math.min(window.innerHeight - 30, Math.max(0, ev.clientY - oy));
        moveFloat(f.id, { x, y });
        setDrag({ id: f.id, x: ev.clientX, y: ev.clientY, ...dropTarget(ev) });
      },
      (ev) => {
        setDrag(null);
        const hit = dropTarget(ev);
        if (hit.over) dockPane(f.id, hit.over, hit.index); // snap back into the dock
        else saveLayout();
      },
    );
  };
  const sizeDown = (e: React.MouseEvent) => {
    e.stopPropagation();
    const sx = e.clientX, sy = e.clientY, w = f.w, h = f.h;
    track(e, (ev) => moveFloat(f.id, { w: Math.max(220, w + ev.clientX - sx), h: Math.max(160, h + ev.clientY - sy) }), saveLayout);
  };
  return (
    <div className="float-pane" style={{ left, top, width: f.w, height: f.h, zIndex: 30 + z }} onMouseDown={() => raiseFloat(f.id)}>
      <header onMouseDown={titleDown} title={t("Drag onto the top or bottom of the right-hand panel to dock it")}>
        <b>{paneTitle(f.id, kind)}</b>
        <span className="spacer" />
        <button className="dock-btn" title={t("Dock at the top")} onMouseDown={(e) => e.stopPropagation()} onClick={() => dockPane(f.id, "top")}>⬒</button>
        <button className="dock-btn" title={t("Dock at the bottom")} onMouseDown={(e) => e.stopPropagation()} onClick={() => dockPane(f.id, "bottom")}>⬓</button>
        {!ALWAYS.includes(f.id) && <button className="dock-btn" title={t("Close (bring it back with + in the panel)")} onMouseDown={(e) => e.stopPropagation()} onClick={() => void closeAsking(f.id, paneTitle(f.id))}>×</button>}
      </header>
      <div className="dock-body">{CONTENT[f.id]()}</div>
      <div className="float-size" onMouseDown={sizeDown} />
    </div>
  );
}

/** Floating panes plus the label that follows a dragged tab. */
export function FloatingPanes() {
  const d = useDock();
  const drag = useDrag();
  const dragFloating = drag && d.floating.some((f) => f.id === drag.id);
  return (
    <>
      {d.floating.map((f, i) => <FloatingPane key={f.id} f={f} z={i} />)}
      {drag && !drag.own && !dragFloating && <Ghost drag={drag} />}
    </>
  );
}

function Ghost({ drag }: { drag: Drag }) {
  const kind = useStore((s) => s.machine?.kind);
  return (
    <div className="dock-ghost" style={{ left: drag.x + 12, top: drag.y + 8 }}>
      {drag.id === "all" ? t("Panels") : paneTitle(drag.id, kind)}
      <small>{drag.id === "all" ? t("Let go to open them in their own window") : drag.over === "top" ? t("Dock at the top") : drag.over ? t("Dock at the bottom") : t("Float over the design")}</small>
    </div>
  );
}

/** The right-hand side of the main window; empty while the panels are in a window of their own, so the design has the room. */
export const DockPlace = () => (useDock().detached ? null : <DockSidebar />);

/** The panels in a window of their own, while they're detached. */
export function PanelsWindow() {
  const { detached } = useDock();
  const drag = useDrag();
  const message = useStore((s) => s.toast);
  const [behind, setBehind] = useState(false); // a dialog is open in the main window
  const [page, setPage] = useState<{ root: HTMLElement; win: PageWindow } | null>(null);
  useEffect(() => {
    // its close button puts the panels back
    const un = listen("panels-closed", () => setDetached(false));
    return () => void un.then((f) => f());
  }, []);
  useEffect(() => {
    if (!detached) return;
    const h = document.querySelector(".tab-body")?.clientHeight ?? window.innerHeight;
    const close = openPanels({ w: dockWidth(getLayout()), h }, t("LaserDog Panels"), (root, win) => setPage(root && win ? { root, win } : null), () => {
      setDetached(false);
      toast("The panels couldn't be moved to their own window.", "error");
    }, () => setDetached(false));
    // all of it on a screen, also where it was the last time (that screen may be gone); once more when it has settled, as
    // another screen's scale can change its size
    void invoke("place_panels_window", openAt ?? {}).catch(() => {});
    const again = setTimeout(() => void invoke("place_panels_window", {}).catch(() => {}), 400);
    openAt = null;
    return () => {
      clearTimeout(again);
      close();
    };
  }, [detached]);
  useEffect(() => {
    if (!page) return;
    // a dialog opened from the panels (Device Settings…) is in the main window: that one takes the keyboard then, and
    // the panels can't be used behind it, as in the main window (Start least of all)
    let open = !!document.querySelector(".modal-back");
    setBehind(open);
    const watch = new MutationObserver(() => {
      const now = !!document.querySelector(".modal-back");
      if (now && !open && page.win.document.hasFocus()) void getCurrentWindow().setFocus().catch(() => {});
      if (now !== open) setBehind(now);
      open = now;
    });
    watch.observe(document.body, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [page]);
  if (!page || !detached) return null;
  return createPortal(
    <WinContext.Provider value={page.win}>
      <DockSidebar />
      {behind && <div className="panels-behind" onMouseDown={() => void getCurrentWindow().setFocus().catch(() => {})} />}
      {drag?.own && <Ghost drag={drag} />}
      {message && <div className={`toast ${message.kind}`} onClick={() => setState({ toast: null })}>{message.text}</div>}
    </WinContext.Provider>,
    page.root,
  );
}
