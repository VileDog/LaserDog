// The toolbars under the title bar: commands (file, edit, zoom, arrange,
// shape tools), Position & Size, and Text. Each has a grip on its left: drag
// it to reorder, move it to another row, or start a new row. Right-click the
// toolbar area to show or hide toolbars.
import { workArea } from "../lib/workArea";
import { objectsOf } from "../lib/groups";
import { anchorOf, DEFAULT_ANCHOR, loadSizeLock, saveSizeLock, type Anchor } from "../lib/anchor";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Menu } from "@tauri-apps/api/menu";
import { addPage, getState, nextPageNames, removePage, type Page, renamePage, selectedItems, setState, switchPage, updateItems, useStore, type View } from "../lib/store";
import { ask } from "@tauri-apps/plugin-dialog";
import { translate } from "../lib/geom";
import { scaleInFrame, selectionFrame } from "../lib/selectionFrame";
import {
  booleanSelection, clearBooleanPreview, previewBoolean, breakApart, cleanUp, combineSelection, handleMenu, maskImage, maskPair, moveLaserToSelection,
  moveSelectionTo, moveSelectionToLaser, putTextOnPath, rotateSelection, smoothSelection, textAndGuide,
} from "../lib/actions";
import { isGrbl } from "../lib/macros";
import {
  TOOLBARS, TOOLBAR_IDS, getToolbars, isShown, placeToolbar, resetToolbars, setToolbars, toggleToolbar, useToolbars, type ToolbarId,
} from "../lib/toolbars";
import { inPopList, Num, Toggle } from "./fields";
import { MenuIcon } from "./MenuIcon";
import { useKeyTip } from "./keyTip";
import { usePrefs } from "../lib/prefs";
import { PageThumb } from "./PageThumb";
import { upY } from "../lib/coords";
import { fmtLen } from "../lib/units";
import { OffsetForm } from "./OffsetDialog";
import { t } from "../lib/i18n";

// ---------------------------------------------------------------- icons


type Cmd = { id: string; title: string; more?: string; needs?: "sel" | "two" | "three" | "vec2" | "laser" };
const CMDS: Partial<Record<ToolbarId, Cmd[]>> = {
  file: [
    { id: "file.new", title: t("New") },
    { id: "file.open", title: t("Open…") },
    { id: "file.save", title: t("Save") },
    { id: "file.import", title: t("Import artwork…") },
    { id: "file.export", title: t("Save machine code…") },
  ],
  edit: [
    { id: "edit.undo", title: t("Undo") },
    { id: "edit.redo", title: t("Redo") },
    { id: "edit.cut", title: t("Cut"), needs: "sel" },
    { id: "edit.copy", title: t("Copy"), needs: "sel" },
    { id: "edit.paste", title: t("Paste") },
    { id: "edit.delete", title: t("Delete"), needs: "sel" },
  ],
  settings: [
    { id: "app.prefs", title: t("Preferences…") },
    { id: "app.settings", title: t("Device Settings…"), more: t(": work area, origin, power and speed limits") },
    { id: "tools.calibrate", title: t("Calibrate Laser…: line the burn up with the camera, or correct a galvo's lens"), needs: "laser" },
    { id: "tools.materialTest", title: t("Material Test…: a grid of squares at different speeds and powers, to find the right settings") },
  ],
  view: [
    { id: "view.zoomIn", title: t("Zoom in") },
    { id: "view.zoomOut", title: t("Zoom out") },
    { id: "view.zoomFit", title: t("Zoom to the work area") },
    { id: "view.zoomSel", title: t("Zoom to the selection"), more: t("; nothing selected: to the whole design") },
  ],
  arrange: [
    { id: "arrange.group", title: t("Group"), needs: "two" },
    { id: "arrange.ungroup", title: t("Ungroup"), needs: "sel" },
    { id: "arrange.flipH", title: t("Flip horizontal"), needs: "sel" },
    { id: "arrange.flipV", title: t("Flip vertical"), needs: "sel" },
    { id: "arrange.rotate90", title: t("Rotate 90° clockwise"), needs: "sel" },
    { id: "arrange.alignCenter", title: t("Center on each other: both ways, on the first one you selected"), needs: "two" },
    { id: "arrange.alignLeft", title: t("Align left edges"), needs: "two" },
    { id: "arrange.alignHCenter", title: t("Align centers horizontally, on the first one you selected"), needs: "two" },
    { id: "arrange.alignRight", title: t("Align right edges"), needs: "two" },
    { id: "arrange.alignTop", title: t("Align top edges"), needs: "two" },
    { id: "arrange.alignVCenter", title: t("Align centers vertically, on the first one you selected"), needs: "two" },
    { id: "arrange.alignBottom", title: t("Align bottom edges"), needs: "two" },
    { id: "arrange.distH", title: t("Space evenly across"), needs: "three" },
    { id: "arrange.distV", title: t("Space evenly down"), needs: "three" },
  ],
};

/** n: selected items; objs: selected objects (a group is one, the user 2026-12-11) for Group, Align, Distribute */
function enabledFor(needs: Cmd["needs"], n: number, objs: number, vecs: number, connected: boolean) {
  if (!needs) return true;
  // a test burned on the laser (Calibrate…): only while it's connected, so never a file-only laser (the user, 2026-12-08)
  if (needs === "laser") return connected;
  if (needs === "sel") return n > 0;
  if (needs === "two") return objs > 1;
  if (needs === "three") return objs > 2;
  return vecs > 1;
}


function CommandBar({ id }: { id: ToolbarId }) {
  const tip = useKeyTip();
  const sel = useStore((s) => s.selection);
  const items = useStore((s) => s.doc.items);
  const ids = new Set(sel);
  const picked = items.filter((i) => ids.has(i.id));
  const vecs = picked.filter((i) => i.kind === "vector").length;
  const connected = useStore((s) => s.connected);
  return (
    <>
      {CMDS[id]!.map((c) => (
        <button key={c.id} className="tb-btn" title={tip(c.id, c.title, c.more)} disabled={!enabledFor(c.needs, picked.length, objectsOf(picked).length, vecs, connected)} onClick={() => handleMenu(c.id)}>
          <MenuIcon id={c.id} />
        </button>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- move selection (LightBurn's list, the user 2026-12-05)

/** A small box with a dot where the point is (red for the laser head). */
function PosGlyph({ fx, fy, laser }: { fx: number; fy: number; laser?: boolean }) {
  const x = 3 + fx * 10, y = 3 + fy * 10;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2">
      <path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3" opacity="0.55" />
      <circle cx={x} cy={y} r="1.9" fill={laser ? "var(--laser, #e5484d)" : "currentColor"} stroke="none" />
    </svg>
  );
}

const MOVES: [string, number | null, number | null][] = [
  [t("Center"), 0.5, 0.5], [t("Upper Left"), 0, 0], [t("Upper Right"), 1, 0], [t("Lower Left"), 0, 1], [t("Lower Right"), 1, 1],
  [t("Left Edge"), 0, null], [t("Right Edge"), 1, null], [t("Top Edge"), null, 0], [t("Bottom Edge"), null, 1],
];
const LASER_TO: [string, number, number][] = [
  [t("Center"), 0.5, 0.5], [t("Upper Left"), 0, 0], [t("Upper Right"), 1, 0], [t("Lower Left"), 0, 1], [t("Lower Right"), 1, 1],
  [t("Top"), 0.5, 0], [t("Bottom"), 0.5, 1], [t("Left"), 0, 0.5], [t("Right"), 1, 0.5],
];

/** Arrange toolbar ▾: move the selection to a spot on the work area or to the laser head, or move the head (beam
 *  off) to a spot on the selection. */
function MoveMenu() {
  const sel = useStore((s) => s.selection);
  const connected = useStore((s) => s.connected);
  const status = useStore((s) => s.status);
  const machine = useStore((s) => s.machine);
  const galvo = machine?.motion === "galvo";
  const headKnown = connected && !!status?.hasPos && !galvo;
  // moving the head: GRBL gantries (jogged like the Move pane); a galvo has no head, so it isn't offered there
  const headMoves = isGrbl(machine) && !galvo;
  const canMoveLaser = headKnown && headMoves;
  const row = (key: string, glyph: ReactNode, label: string, run: () => void, close: () => void, enabled = true) => (
    <button key={key} className="move-row" disabled={!enabled} onClick={() => { run(); close(); }}>{glyph}<span>{label}</span></button>
  );
  return (
    <PopButton title={headMoves ? t("Move the selection to a spot on the work area, or move the laser to a spot on the selection") : t("Move the selection to a spot on the work area")} disabled={!sel.length} icon={<PosGlyph fx={0.5} fy={0.5} />}>
      {(close) => (
        <div className="move-menu">
          <div className="move-head">{t("Move selection to the work area's…")}</div>
          {MOVES.map(([label, fx, fy]) => row(`m${label}`, <PosGlyph fx={fx ?? 0.5} fy={fy ?? 0.5} />, label, () => moveSelectionTo(fx, fy), close))}
          {!galvo && row("laser", <PosGlyph fx={0.5} fy={0.5} laser />, t("Laser Position"), moveSelectionToLaser, close, headKnown)}
          {headMoves && (
            <>
              <div className="move-sep" />
              <div className="move-head">{t("Move laser to the selection's…")}</div>
              {LASER_TO.map(([label, fx, fy]) => row(`l${label}`, <PosGlyph fx={fx} fy={fy} laser />, label, () => moveLaserToSelection(fx, fy), close, canMoveLaser))}
              {!canMoveLaser && <div className="move-note muted-text">{t("Connect to the laser to use these.")}</div>}
            </>
          )}
        </div>
      )}
    </PopButton>
  );
}

// ---------------------------------------------------------------- design / preview
// (the Virtual Laser has a window of its own, opened by simulating a laser: View ▸ Virtual Laser)

const MODES: [View, string, string][] = [
  ["design", t("Design"), t(": draw and arrange the job")],
  ["gcode", t("Preview & machine code"), t(": the planned moves, times and the code sent to the laser")],
];
function ModesBar() {
  const view = useStore((s) => s.view);
  const tip = useKeyTip();
  return (
    <>
      {MODES.map(([v, label, more]) => (
        <button key={v} className={`tb-btn ${view === v ? "on" : ""}`} title={tip(`view.${v}`, label, more)} onClick={() => setState({ view: v })}>
          <MenuIcon id={`view.${v}`} />
        </button>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- pages

/** Workspace pages: a pulldown of pages with thumbnails, then add / duplicate / remove.
 * Sits at the bottom of the design canvas, before the X/Y readout. */
export function PagesBar() {
  const pages = useStore((s) => s.pages);
  const pageId = useStore((s) => s.pageId);
  const [naming, setNaming] = useState<null | { mode: "add" | "duplicate" | "rename"; id: string; name: string }>(null);
  const current = pages.find((p) => p.id === pageId)!;
  const liveDoc = useStore((s) => s.doc);
  const machine = useStore((s) => s.machine);
  const { w: bedW, h: bedH } = workArea(machine);
  // the open page's design is the live one; the others are stored on their page
  const docOf = (p: Page) => (p.id === pageId ? liveDoc : p.doc);
  const [listOpen, setListOpen] = useState(false);
  const pickRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!listOpen) return;
    const close = (e: MouseEvent) => { if (!pickRef.current?.contains(e.target as Node)) setListOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setListOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [listOpen]);
  const unique = (base: string) => {
    if (!pages.some((p) => p.name === base)) return base;
    for (let n = 2; ; n++) if (!pages.some((p) => p.name === `${base} ${n}`)) return `${base} ${n}`;
  };
  const finish = () => {
    if (!naming) return;
    const name = naming.name.trim();
    if (!name) return;
    const doc = getState().doc;
    if (naming.mode === "add") addPage(name, { layers: structuredClone(doc.layers), items: [] }); // same layer settings, empty page
    else if (naming.mode === "duplicate") addPage(name, structuredClone(doc));
    else renamePage(naming.id, name);
    setNaming(null);
  };
  const remove = async () => {
    if (pages.length < 2) return;
    const empty = !getState().doc.items.length;
    if (!empty && !(await ask(t("Remove “{name}” and everything on it?", { name: current.name }), { title: t("Remove page"), kind: "warning" }))) return;
    removePage(pageId);
  };
  return (
    <div className="tb-pages">
      <div className="page-pick" ref={pickRef}>
        <button
          className={`page-current ${listOpen ? "on" : ""}`}
          title={t("Pages: click to pick a page · double-click to rename this one")}
          onClick={() => setListOpen(!listOpen)}
          onDoubleClick={() => { setListOpen(false); setNaming({ mode: "rename", id: current.id, name: current.name }); }}
        >
          <PageThumb doc={docOf(current)} bedW={bedW} bedH={bedH} size={26} />
          <span className="page-name">{current.name}</span>
          <span className="page-count">{pages.indexOf(current) + 1}/{pages.length}</span>
          <span className="caret">▾</span>
        </button>
        {listOpen && (
          <div className="page-list">
            {pages.map((p, i) => (
              <div
                key={p.id}
                role="button"
                className={`page-row ${p.id === pageId ? "on" : ""}`}
                title={t("Click to edit this page · double-click to rename")}
                onClick={() => { switchPage(p.id); setListOpen(false); }}
                onDoubleClick={() => { setListOpen(false); setNaming({ mode: "rename", id: p.id, name: p.name }); }}
              >
                <PageThumb doc={docOf(p)} bedW={bedW} bedH={bedH} size={44} />
                <span className="page-row-text">
                  <b>{p.name}</b>
                  <em>{docOf(p).items.length === 1 ? t("Page {n} · {count} object", { n: i + 1, count: 1 }) : t("Page {n} · {count} objects", { n: i + 1, count: docOf(p).items.length })}</em>
                </span>
                <button
                  className="page-rename"
                  title={t("Rename")}
                  onClick={(e) => { e.stopPropagation(); setListOpen(false); setNaming({ mode: "rename", id: p.id, name: p.name }); }}
                >
                  ✎
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      <span className="tb-sep" />
      <button className="tb-btn" title={t("Rename this page")} onClick={() => setNaming({ mode: "rename", id: current.id, name: current.name })}>
        <MenuIcon id="page.rename" />
      </button>
      <button className="tb-btn" title={t("Add a page (named; it starts with this page's layer settings)")} onClick={() => setNaming({ mode: "add", id: "", name: nextPageNames(1)[0] })}>
        <MenuIcon id="page.add" />
      </button>
      <button className="tb-btn" title={t("Duplicate this page")} onClick={() => setNaming({ mode: "duplicate", id: "", name: unique(`${current.name} copy`) })}>
        <MenuIcon id="page.duplicate" />
      </button>
      <button className="tb-btn" title={pages.length < 2 ? t("The last page can't be removed") : t("Remove this page")} disabled={pages.length < 2} onClick={remove}>
        <MenuIcon id="page.remove" />
      </button>
      {naming && (
        <div className="tb-pop tb-name" onKeyDown={(e) => { if (e.key === "Escape") setNaming(null); }}>
          <label className="field">
            <span className="field-label">{naming.mode === "rename" ? t("Rename page") : naming.mode === "duplicate" ? t("Name for the copy") : t("Name for the new page")}</span>
            <span className="field-input">
              <input autoFocus value={naming.name} onFocus={(e) => e.target.select()} onChange={(e) => setNaming({ ...naming, name: e.target.value })} onKeyDown={(e) => e.key === "Enter" && finish()} />
            </span>
          </label>
          <div className="row">
            <span className="spacer" />
            <button className="btn small" onClick={() => setNaming(null)}>{t("Cancel")}</button>
            <button className="btn small primary" disabled={!naming.name.trim()} onClick={finish}>{t("OK")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- shape tools

/** A toolbar button that opens a small panel of options underneath it. */
function PopButton({ title, icon, disabled, children }: { title: string; icon: ReactNode; disabled?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!inPopList(e.target) && !ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="tb-popwrap" ref={ref}>
      <button className={`tb-btn ${open ? "on" : ""}`} title={title} disabled={disabled} onClick={() => setOpen(!open)}>
        {icon}
        <span className="tb-more">▾</span>
      </button>
      {open && <div className="tb-pop">{children(() => setOpen(false))}</div>}
    </div>
  );
}

function ShapeBar() {
  const sel = useStore((s) => s.selection);
  const items = useStore((s) => s.doc.items);
  const ids = new Set(sel);
  const picked = items.filter((i) => ids.has(i.id));
  const vecs = picked.filter((i) => i.kind === "vector").length;
  const canMask = !!maskPair(picked);
  const canOnPath = !!textAndGuide(picked);
  const [tol, setTol] = useState(0.05);
  const tip = useKeyTip();
  /** a command's button: its icon, and its key (if it has one) in the tooltip after `label` */
  const btn = (id: string, label: string, more: string, onClick: () => void, enabled: boolean, hover?: () => void) => (
    <button className="tb-btn" title={tip(id, label, more)} disabled={!enabled} onClick={onClick}
      onMouseEnter={hover} onMouseLeave={hover && clearBooleanPreview}><MenuIcon id={id} /></button>
  );
  return (
    <>
      {btn("tools.union", t("Weld"), t(": merge into one outline"), () => booleanSelection("union"), vecs > 1, () => previewBoolean("union"))}
      {btn("tools.subtract", t("Subtract"), t(": cut later picks out of the first one you selected"), () => booleanSelection("subtract"), vecs > 1, () => previewBoolean("subtract"))}
      {btn("tools.intersect", t("Intersect"), t(": keep only the overlap"), () => booleanSelection("intersect"), vecs > 1, () => previewBoolean("intersect"))}
      {btn("tools.exclude", t("Exclude"), t(": keep everything except the overlap"), () => booleanSelection("exclude"), vecs > 1, () => previewBoolean("exclude"))}
      <span className="tb-sep" />
      {btn("arrange.breakApart", t("Break apart"), t(": one object per shape with its holes; a single shape comes apart from its holes"), breakApart, vecs > 0)}
      {btn("arrange.combine", t("Combine"), t(": one object, so inner shapes act as holes"), combineSelection, vecs > 1)}
      <span className="tb-sep" />
      {btn("tools.join", t("Auto-join"), t(": weld open lines whose ends touch (within {dist}) into continuous outlines — fixes broken DXF / SVG imports", { dist: fmtLen(0.1, getState().units) }), () => cleanUp("join"), vecs > 0)}
      {btn("tools.dedupe", t("Delete duplicates"), t(": remove shapes and lines lying on top of each other, so nothing is cut twice"), () => cleanUp("dedupe"), vecs > 0)}
      <span className="tb-sep" />
      <PopButton title={tip("tools.offset", t("Offset"), t(": draw a copy of the outline further out or in"))} disabled={vecs < 1} icon={<MenuIcon id="tools.offset" />}>
        {(close) => <OffsetForm done={close} />}
      </PopButton>
      <PopButton title={t("Smooth to curves: turn jagged outlines (traced images, offsets, polylines) into smooth curves; sharp corners stay sharp")} disabled={vecs < 1} icon={<MenuIcon id="tools.smooth" />}>
        {(close) => (
          <>
            <Num label={t("Tolerance")} unit="mm" pick="tolerance" value={tol} min={0.005} step={0.01} onChange={setTol} hint={t("How far the curve may stray from the current outline. Bigger = fewer nodes, smoother.")} />
            <button className="btn small primary" onClick={() => { smoothSelection(tol); close(); }}>{t("Smooth")}</button>
          </>
        )}
      </PopButton>
      <span className="tb-sep" />
      {btn("tools.mask", t("Mask image to shape"), t(": engrave the selected image only inside the selected shape"), maskImage, canMask)}
      {btn("tools.textOnPath", t("Put text on path"), t(": lay the text along the other selected shape"), putTextOnPath, canOnPath)}
    </>
  );
}

// ---------------------------------------------------------------- position & size

function PropsBar() {
  const sel = useStore((s) => s.selection);
  useStore((s) => s.doc);
  const [lock, setLock] = useState(loadSizeLock);
  const [rot, setRot] = useState("0");
  const items = selectedItems();
  // the selection's own anchor; when its items differ, none is lit and X / Y use the default
  const shared = items.length ? anchorOf(items) : DEFAULT_ANCHOR;
  /** Give the selected items this anchor (one undo step). New ones keep the default. */
  const setAnchor = (a: Anchor) => {
    if (sel.length) updateItems(sel, (it) => ({ ...it, anchor: a }));
  };
  const frame = selectionFrame(items);
  const b = frame?.box;
  const none = !b;
  const w = b ? b.maxX - b.minX : 0, h = b ? b.maxY - b.minY : 0;
  // the anchor is what X / Y report, and what stays put when resizing
  const ax = frame?.pivot.x ?? 0, ay = frame?.pivot.y ?? 0;
  const ids = sel;
  const scale = (sx: number, sy: number) => {
    if (!frame || !b) return;
    const a = shared ?? DEFAULT_ANCHOR;
    updateItems(ids, it => scaleInFrame(it, frame.angle, b.minX + w * a[0], b.minY + h * a[1], sx, sy));
  };
  const setW = (nw: number) => { const s = nw / (w || 1); scale(s, lock ? s : 1); };
  const setH = (nh: number) => { const s = nh / (h || 1); scale(lock ? s : 1, s); };
  return (
    <div className={`tb-fields ${none ? "off" : ""}`}>
      <div className="tb-col">
        <Num label="X" unit="mm" pick="size" value={ax} step={1} onChange={(x) => updateItems(ids, (it) => translate(it, x - ax, 0))} hint={t("Distance of the anchor point from the left edge (see the 3 × 3 grid)")} />
        <Num label="Y" unit="mm" pick="size" value={upY(ay)} step={1} onChange={(y) => updateItems(ids, (it) => translate(it, 0, upY(y) - ay))} hint={t("Height of the anchor point above the lower-left corner (see the 3 × 3 grid)")} />
      </div>
      <button className={`tb-lock ${lock ? "on" : ""}`} title={lock ? t("Proportions locked — width and height change together") : t("Proportions unlocked")} onClick={() => { saveSizeLock(!lock); setLock(!lock); }}>
        <MenuIcon id={lock ? "size.lock" : "size.unlock"} />
      </button>
      <div className="tb-col">
        <Num label={t("Width")} unit="mm" pick="size" value={w} min={0.01} step={1} onChange={setW} />
        <Num label={t("Height")} unit="mm" pick="size" value={h} min={0.01} step={1} onChange={setH} />
      </div>
      <div className="tb-anchor" title={t("Anchor: the point X / Y refer to, and that stays put when you resize. Each object keeps its own; none is lit when the selected ones differ")}>
        {[0, 0.5, 1].map((yy) =>
          [0, 0.5, 1].map((xx) => (
            <button key={`${xx}-${yy}`} className={shared && shared[0] === xx && shared[1] === yy ? "on" : ""} onClick={() => setAnchor([xx, yy])} />
          )),
        )}
      </div>
      <label className="field tb-rotate" title={t("Rotate the selection about its anchor point (the 3 × 3 grid) — positive turns counterclockwise. Press Enter")}>
        <span className="field-label">{t("Rotate")}</span>
        <span className="field-input">
          <input
            type="text"
            inputMode="decimal"
            value={rot}
            onChange={(e) => setRot(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              const v = parseFloat(rot);
              if (v) rotateSelection(-v); // stored y runs down, so negate for counterclockwise
              setRot("0");
            }}
          />
          <em>°</em>
        </span>
      </label>
    </div>
  );
}

const BODY: Record<ToolbarId, () => ReactNode> = {
  file: () => <CommandBar id="file" />,
  edit: () => <CommandBar id="edit" />,
  view: () => <CommandBar id="view" />,
  arrange: () => <><CommandBar id="arrange" /><MoveMenu /></>,
  shape: () => <ShapeBar />,
  modes: () => <ModesBar />,
  settings: () => <CommandBar id="settings" />,
  props: () => <PropsBar />,
};

// ---------------------------------------------------------------- layout & dragging

type Target = { row: number; index: number };

/** Row and slot under the pointer; below the last row means a new row. */
function targetAt(area: HTMLElement, x: number, y: number): Target | null {
  const a = area.getBoundingClientRect();
  if (x < a.left || x > a.right || y < a.top - 20 || y > a.bottom + 24) return null;
  const rows = [...area.querySelectorAll<HTMLElement>(".tb-row")];
  for (let r = 0; r < rows.length; r++) {
    const rr = rows[r].getBoundingClientRect();
    if (y > rr.bottom) continue;
    const bars = [...rows[r].querySelectorAll<HTMLElement>(":scope > .tb")];
    let index = bars.findIndex((b) => { const br = b.getBoundingClientRect(); return x < br.left + br.width / 2; });
    if (index < 0) index = bars.length;
    return { row: r, index };
  }
  return { row: rows.length, index: 0 };
}

async function areaMenu() {
  const shown = getToolbars();
  const menu = await Menu.new({
    items: [
      ...TOOLBAR_IDS.map((id) => ({ text: `${isShown(shown, id) ? "✓ " : "    "}${TOOLBARS[id]}`, action: () => toggleToolbar(id) })),
      { item: "Separator" as const },
      { text: t("Reset Toolbars"), action: resetToolbars },
    ],
  });
  await menu.popup();
}

// ---------------------------------------------------------------- overflow (» like LightBurn)

/** width of a toolbar's » button, px */
const MORE_W = 18;

/** The buttons / fields of a toolbar body (looking inside a single wrapping flex box). */
function itemsOf(body: HTMLElement): HTMLElement[] {
  let c = body;
  while (c.children.length === 1 && getComputedStyle(c.children[0]).display.includes("flex")) c = c.children[0] as HTMLElement;
  return ([...c.children] as HTMLElement[]).filter((el) => getComputedStyle(el).position !== "absolute");
}
const isSep = (el: HTMLElement | undefined) => !!el?.classList.contains("tb-sep");

/** How many items of each toolbar fit; toolbars at the end of a row give way first. */
function fitRows(area: HTMLElement): Record<string, number> {
  const fit: Record<string, number> = {};
  for (const row of area.querySelectorAll<HTMLElement>(":scope > .tb-row")) {
    const bars = [...row.querySelectorAll<HTMLElement>(":scope > .tb")];
    if (!bars.length) continue;
    // everything showing, to measure natural sizes
    const info = bars.map((tb) => {
      const body = tb.querySelector<HTMLElement>(":scope > .tb-body")!;
      const items = itemsOf(body);
      items.forEach((el) => (el.style.display = ""));
      return { tb, items };
    });
    const cs = getComputedStyle(row);
    const gap = parseFloat(cs.columnGap) || 0;
    let avail = row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    for (const el of row.querySelectorAll<HTMLElement>(":scope > .tb-lead, :scope > .tb-trail")) avail -= el.getBoundingClientRect().width + gap;
    const sizes = info.map(({ tb, items }) => {
      const r = tb.getBoundingClientRect();
      const padR = parseFloat(getComputedStyle(tb).paddingRight) || 0;
      // width with the first k items showing, plus a »
      const upTo = (k: number) => {
        const lastShown = items[k - 1];
        const right = lastShown ? lastShown.getBoundingClientRect().right : tb.querySelector(".tb-grip")!.getBoundingClientRect().right;
        return right - r.left + padR + MORE_W;
      };
      const n = info.find((x) => x.tb === tb)!.items.length;
      // smallest it gets: its first control and a » (LightBurn keeps the first one showing)
      const min = n > 1 ? Math.min(r.width, upTo(1)) : r.width;
      return { id: tb.dataset.id!, full: r.width, upTo, n, min };
    });
    let used = 0;
    sizes.forEach((sz, i) => {
      // leave room for the later toolbars at their smallest, so earlier ones give way for them
      const later = sizes.slice(i + 1).reduce((a, b) => a + b.min + gap, 0);
      const budget = avail - used - later;
      if (sz.full <= budget) {
        used += sz.full + gap;
        return;
      }
      let k = sz.n;
      while (k > 1 && sz.upTo(k) > budget) k--;
      const items = info[i].items;
      while (k > 1 && isSep(items[k - 1])) k--; // no separator just before the »
      if (k >= sz.n) {
        used += sz.full + gap;
        return;
      }
      fit[sz.id] = k;
      used += sz.upTo(k) + gap;
    });
    // hide what didn't fit
    info.forEach(({ tb, items }) => {
      const k = fit[tb.dataset.id!];
      if (k != null) items.forEach((el, j) => { if (j >= k) el.style.display = "none"; });
    });
  }
  return fit;
}

/** The hidden end of a toolbar, dropped down under its ». */
function Overflow({ id, from, onClose }: { id: ToolbarId; from: number; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!body.current) return;
    const items = itemsOf(body.current);
    let skipSeps = true;
    items.forEach((el, j) => {
      const hide = j < from || (skipSeps && isSep(el));
      if (j >= from && !isSep(el)) skipSeps = false;
      el.style.display = hide ? "none" : "";
    });
  });
  useEffect(() => {
    const close = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      if (!inPopList(el) && !ref.current?.contains(el) && !el.closest?.(".tb-overbtn")) onClose();
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [onClose]);
  return (
    <div className="tb-overflow" ref={ref}>
      <div className="tb-body" ref={body}>{BODY[id]()}</div>
    </div>
  );
}

export function Toolbars({ lead, trail }: { lead?: ReactNode; trail?: ReactNode }) {
  const layout = useToolbars();
  const area = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: ToolbarId; x: number; y: number; target: Target | null } | null>(null);
  useEffect(() => () => document.body.classList.remove("dock-dragging"), []);
  const gripDown = (e: React.MouseEvent, id: ToolbarId) => {
    if (e.button !== 0) return;
    e.preventDefault();
    document.body.classList.add("dock-dragging");
    const move = (ev: MouseEvent) => setDrag({ id, x: ev.clientX, y: ev.clientY, target: targetAt(area.current!, ev.clientX, ev.clientY) });
    const up = (ev: MouseEvent) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("dock-dragging");
      setDrag(null);
      const tg = targetAt(area.current!, ev.clientX, ev.clientY);
      if (tg) setToolbars(placeToolbar(getToolbars(), id, tg.row, tg.index));
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const tg = drag?.target;

  // toolbars that don't fit their row shrink from the end and show a »
  const [fit, setFit] = useState<Record<string, number>>({});
  const [over, setOver] = useState<ToolbarId | null>(null);
  const relayout = useRef<() => void>(() => {});
  relayout.current = () => {
    if (!area.current) return;
    const f = fitRows(area.current);
    setFit((old) => (JSON.stringify(old) === JSON.stringify(f) ? old : f));
  };
  useLayoutEffect(() => relayout.current());
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    let raf = 0;
    const later = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => relayout.current()); };
    const ro = new ResizeObserver(later);
    ro.observe(el);
    // buttons and fields that come and go (selection, pages, fonts)
    const mo = new MutationObserver((list) => { if (list.some((m) => !(m.target as HTMLElement).closest?.(".tb-overflow"))) later(); });
    mo.observe(el, { childList: true, subtree: true });
    return () => { cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); };
  }, []);
  useEffect(() => { if (over && fit[over] == null) setOver(null); }, [fit, over]);

  return (
    <div className="toolbars" ref={area} onContextMenu={(e) => { e.preventDefault(); areaMenu(); }}>
      {layout.rows.map((row, r) => (
        <div key={r} className="tb-row">
          {r === 0 && lead && <div className="tb-lead">{lead}</div>}
          {row.map((id, i) => (
            <Fragment key={id}>
              {tg && tg.row === r && tg.index === i && <span className="tb-caret" />}
              <div className={`tb ${drag?.id === id ? "dragging" : ""}`} data-id={id}>
                <span className="tb-grip" title={t("{name} — drag to move · right-click to show or hide toolbars", { name: TOOLBARS[id] })} onMouseDown={(e) => gripDown(e, id)} />
                <div className="tb-body">{BODY[id]()}</div>
                {fit[id] != null && (
                  <button
                    className={`tb-overbtn ${over === id ? "on" : ""}`}
                    title={t("More {name} tools", { name: TOOLBARS[id] })}
                    onClick={() => setOver(over === id ? null : id)}
                  >
                    »
                  </button>
                )}
                {over === id && fit[id] != null && <Overflow id={id} from={fit[id]} onClose={() => setOver(null)} />}
              </div>
            </Fragment>
          ))}
          {tg && tg.row === r && tg.index === row.length && <span className="tb-caret" />}
          {r === 0 && trail && <div className="tb-trail">{trail}</div>}
        </div>
      ))}
      {tg && tg.row === layout.rows.length && <div className="tb-newrow">{t("New row")}</div>}
      {!layout.rows.length && (
        <div className="tb-row tb-empty">
          {lead && <div className="tb-lead">{lead}</div>}
          {t("Right-click to show toolbars")}
          {trail && <div className="tb-trail">{trail}</div>}
        </div>
      )}
      {drag && <div className="dock-ghost" style={{ left: drag.x + 12, top: drag.y + 8 }}>{TOOLBARS[drag.id]}</div>}
    </div>
  );
}
