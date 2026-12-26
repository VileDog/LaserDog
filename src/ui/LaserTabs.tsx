// The laser tabs (CLAUDE.md "Connection numbers and several lasers at once"): one tab per laser and its design,
// above the work area and the right-hand panels; the toolbars and the tool rail stay outside and act on the tab in
// front. Each tab says its file, its laser, how it is (a dot: not connected, ready, running with %, alarm) and
// whether it has unsaved changes. Drag a tab left or right to put it elsewhere in the bar.
import { useLayoutEffect, useRef, useState } from "react";
import { t } from "../lib/i18n";
import { getState, moveTab, useStore } from "../lib/store";
import { closeTabAsking, goToTab, newLaserTab, tabLabels, type TabLabel } from "../lib/tabs";

/** The dot's look and what it says */
function dotOf(l: TabLabel): { cls: string; tip: string } {
  if (l.alarm) return { cls: "alarm", tip: t("The laser reports an alarm") };
  if (l.running) return { cls: "running", tip: t("Running: {pct} % done", { pct: l.pct }) };
  if (l.simulated) return { cls: "ready", tip: t("Simulated: nothing burns") };
  if (l.connected) return { cls: "ready", tip: t("Connected") };
  return { cls: "off", tip: t("Not connected") };
}

export function LaserTabs() {
  // the labels change with the front tab's state and when a background tab's laser says something (tabsSeq)
  const key = useStore(() => JSON.stringify(tabLabels()));
  const front = useStore((s) => s.tabId);
  const labels = JSON.parse(key) as TabLabel[];
  const many = labels.length > 1;
  const bar = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  useLayoutEffect(() => {
    const strip = bar.current;
    if (!strip || dragging) return;
    const reveal = () => {
      const active = strip.querySelector<HTMLElement>(".laser-tab.on");
      if (!active) return;
      const tab = active.getBoundingClientRect(), bounds = strip.getBoundingClientRect();
      if (tab.right > bounds.right) strip.scrollLeft += tab.right - bounds.right;
      else if (tab.left < bounds.left) strip.scrollLeft -= bounds.left - tab.left;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    const active = strip.querySelector(".laser-tab.on");
    if (active) observer.observe(active);
    return () => observer.disconnect();
  }, [front, labels.length, dragging]);
  /** Pressing a tab brings it to the front; moving the mouse past 4 px drags it: it takes the place of each tab whose
   *  middle the pointer crosses. */
  const press = (e: React.MouseEvent, id: string) => {
    if (e.button !== 0) return;
    goToTab(id);
    if (!many) return;
    const x0 = e.clientX;
    let moved = false;
    const move = (ev: MouseEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < 4) return;
      if (!moved) { moved = true; setDragging(id); }
      const tabs = [...(bar.current?.querySelectorAll<HTMLElement>(".laser-tab") ?? [])];
      const order = getState().tabs;
      const from = order.indexOf(id);
      // the place for the pointer: past the middle of each tab before it (the dragged tab itself not counted)
      let to = 0;
      tabs.forEach((el, i) => {
        if (order[i] === id) return;
        const r = el.getBoundingClientRect();
        if (ev.clientX > r.left + r.width / 2) to++;
      });
      if (to !== from) moveTab(id, to);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setDragging(null);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  return (
    <div className={`laser-tabs${dragging ? " dragging" : ""}`} role="tablist" ref={bar}
      onWheel={(e) => { if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY; }}>
      {labels.map((l) => {
        const dot = dotOf(l);
        const name = l.laser ? `${l.file} — ${l.laser}` : l.file;
        return (
          <div
            key={l.id}
            role="tab"
            aria-selected={l.id === front}
            className={`laser-tab${l.id === front ? " on" : ""}${l.id === dragging ? " drag" : ""}`}
            title={`${name}${l.dirty ? ` (${t("unsaved changes")})` : ""} · ${dot.tip}`}
            onMouseDown={(e) => press(e, l.id)}
            onAuxClick={(e) => { if (e.button === 1 && many) void closeTabAsking(l.id); }}
          >
            <span className={`tab-dot ${dot.cls}`} />
            <span className="tab-file">{l.file}</span>
            {l.laser && <span className="tab-laser">{l.laser}</span>}
            {l.simulated && <span className="sim-tag">{t("Simulated")}</span>}
            {l.running && <span className="tab-pct">{l.pct} %</span>}
            {l.dirty && <span className="tab-dirty" aria-label={t("unsaved changes")}>•</span>}
            {many && (
              <button
                className="tab-close"
                title={t("Close Tab")}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => void closeTabAsking(l.id)}
              >
                ×
              </button>
            )}
          </div>
        );
      })}
      <button className="laser-tab-new" title={t("New Tab (another laser and design)")} onClick={() => newLaserTab()}>
        +
      </button>
    </div>
  );
}
