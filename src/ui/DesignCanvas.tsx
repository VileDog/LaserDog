import { pixelRatio } from "../lib/uiScale";
import { CROSS_CURSOR, SCISSORS_CURSOR } from "./cursors";
import { useEffect, useMemo, useRef, useState } from "react";
import { onPanelsPage, panelsWin } from "../lib/panelsWindow";
import { fmtLen, fmtLenU, fmtSizeU, rulerSteps, snapPitch, type Units } from "../lib/units";
import { isMac, LB_ALT_ARROWS, accelFromEvent, commandForKey } from "../lib/shortcuts";
import { upY } from "../lib/coords";
import { rotaryArea, workArea } from "../lib/workArea";
import { continuousTurn, snapTurn, frameControls, frameHit, handleSize, insideFrame, MOVE_CENTER, rotatePoints, scalePoints, scaleInFrame, selectionFrame, TURN, turnFrame, turnPoint, type SelectionFrame } from "../lib/selectionFrame";
import { anchorOf, DEFAULT_ANCHOR, loadSizeLock, resizeBy } from "../lib/anchor";
import { getPrefs, usePrefs, useGridPreview } from "../lib/prefs";

/** Does a selection box from `a` to `b` pick what it touches (else what's wholly inside)? Preferences ▸ Workspace. */
const boxTouches = (a: Pt, b: Pt) => { const m = getPrefs().boxSelect; return m === "touch" || (m === "direction" && b.x < a.x); };

const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
import { useThemeSeq } from "../lib/themes";
import { nearestEdge, closesAt, snapDragAxis, nearestSpot, snapPoint, spotsOf, type SnapLines, type Snapped } from "../lib/snap";
import { showCanvasMenu, showGuideMenu, showNodeMenu } from "./contextMenu";
import { guideNear, guidesOf, placeGuide, rulerAt } from "../lib/guides";
import { TextInPlace } from "./TextInPlace";
import { PathBadge, TextBadge } from "./TextBadge";
import { ShapeBadge } from "./ShapeBadge";
import { ImageBadge } from "./ImageBadge";
import { t } from "../lib/i18n";
import { reviewLocations } from "../lib/contourCheck";
import { goToContour } from "../lib/actions/contours";

/** "42.30 mm · Δx 30.00 Δy 29.83 · 44.8°" (or inches). Angles are counterclockwise from →, as on paper. */
export function measureText(a: Pt, b: Pt, u: Units) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const f = (v: number) => (u === "in" ? (v / 25.4).toFixed(3) : v.toFixed(2));
  const deg = (Math.atan2(-dy, dx) * 180) / Math.PI;
  return `${f(Math.hypot(dx, dy))} ${u} · Δx ${f(Math.abs(dx))} Δy ${f(Math.abs(dy))} · ${deg.toFixed(1)}°`;
}
import { addItems, commit, getState, inBurnOrder, packedPiece, packedPreview, packedSheets, pickable, shown, isNodeTool, layerFor, newId, preview, pushHistory, setState, toast as toastMsg, useStore } from "../lib/store";
import { headOnDesign, jobOrigin } from "../lib/frame";
import { placeOf, useDock } from "../lib/dock";
import { marksOf, runFor } from "../lib/printCut";
import { wheelAction } from "../lib/wheel";
import { shownPaths, withoutShownPaths } from "../lib/pathText";
import { frameAngle, closestOnSeg, distSeg, hitDist, imageCorners, itemBox, touchesBox, pathSpec, rotateAbout, shapePath, shapePaths, translate, unionBox } from "../lib/geom";
import { addTangentCircle, canMeasureHeight, markClicked, measureMaterial, stopTangentCircles, tangentAt } from "../lib/actions";
import { drawnPath, drawnTogether, fillsTogether, movedFrom, type Drawn } from "../lib/drawPath";
import { imageLook, pruneLooks, seeThrough } from "../lib/imageLook";
import { groupedIds, isIn, levelOf, pathTo, unitOf } from "../lib/groups";
import { useLengthUnit } from "./fields";
import { addText, handleMenu, runCommand, cutSegmentAt, deleteNodeAt, deleteNodes, deleteSelection, enterGroup, exitGroup, selectedGroup, setUnits, fromNodes, imageCache, insertNodeAt, nodeFrame, transformNodes, nodeKey, nudgeNodes, parseKey, withGroups, zoomBus } from "../lib/actions";
import { api } from "../lib/api";
import { bendSegment, closestOnSegment, flattenNodes, insertAt, moveHandle, nodesOf } from "../lib/bezier";
import { cornersOf, handleOf, radiusAt, roundCorner, type Corner } from "../lib/corners";
import { attach, attachDrawn, freeEnds, mergesWith, pullTo, strokePath } from "../lib/freehand";
import { eraseAlong, erasedItems, resizeEraser } from "../lib/actions/erase";
import { libInfo } from "../lib/shapeLibrary";
import * as cam from "../lib/cameraRuntime";
import { PagesBar } from "./Toolbars";
import type { BBox, CurveNode, Doc, Item, Layer, Machine, Path, Pt, ShapeSpec, ShapeType, VectorItem } from "../lib/types";

type Drag =
  | { kind: "pan"; sx: number; sy: number; ox: number; oy: number }
  /** `pick`: what a click, not a drag, selects: the object clicked out of several selected */
  | { kind: "move"; start: Pt; before: Doc; ids: string[]; moved: boolean; center?: Pt; nodeKeys?: string[]; pick?: string[] }
  | { kind: "scale"; handle: number; start: Pt; moved: boolean; before: Doc; frame: SelectionFrame; ids: string[]; anchor: [number, number] }
  | { kind: "marquee"; start: Pt; cur: Pt; add: boolean }
  | { kind: "create"; start: Pt; cur: Pt; square: boolean }
  | { kind: "rotate"; frame: SelectionFrame; center: Pt; a0: number; rawDeg: number; before: Doc; ids: string[]; deg: number }
  | { kind: "nodeMove"; start: Pt; before: Doc; id: string; keys: string[]; moved: boolean; anchor: Pt }
  | { kind: "bend"; start: Pt; before: Doc; id: string; pi: number; seg: number; t: number; moved: boolean }
  | { kind: "pen"; idx: number }
  | { kind: "ink"; pts: Pt[] }
  | { kind: "erase"; pts: Pt[] }
  | { kind: "handleMove"; before: Doc; id: string; pi: number; ki: number; which: "in" | "out"; moved: boolean }
  | { kind: "nodeMarquee"; start: Pt; cur: Pt; add: boolean; other?: string }
  | { kind: "guide"; axis: "x" | "y"; i: number | null; at: number | null; sx: number; sy: number; moved: boolean }
  | { kind: "measure" }
  | { kind: "corner"; before: Doc; it: VectorItem; corner: Corner; at: Pt; last: Pt; r: number; moved: boolean }

type Guide = { axis: "x" | "y"; at: number };

/** how far inside a sharp corner its radius handle is, screen pixels */
const CORNER_GAP = 15;
/** what Delete nodes and Scissors would take away, under the mouse */
const CUT_RED = "#ff3b30";
export function DesignCanvas() {
  usePrefs(); // redraw when the grid preference changes
  const gridPreview = useGridPreview();
  useThemeSeq(); // …and when the theme changes
  const ref = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const doc = useStore((s) => s.doc);
  const shapePreview = useStore((s) => s.shapePreview);
  const contourReview = useStore((s) => s.contourReview);
  const locations = useMemo(() => contourReview ? reviewLocations(doc, contourReview.blockingOnly) : [], [doc, contourReview?.blockingOnly]);
  const reviewIndex = Math.min(contourReview?.index ?? 0, Math.max(0, locations.length - 1));
  const sel = useStore((s) => s.selection);
  const inGroup = useStore((s) => s.inGroup);
  const picked = useMemo(() => new Set(sel), [sel]);
  const tool = useStore((s) => s.tool);
  const tangentPick = useStore((s) => s.tangentPick);
  const machine = useStore((s) => s.machine);
  const status = useStore((s) => s.status);
  const connected = useStore((s) => s.connected);
  // the head marker shows whenever the laser says where its head is (the user, 2026-12-17; only during a job before
  // that), but while a job runs only on the page it was started from
  const headHere = useStore((s) => !s.progress?.running || s.jobPageId === s.pageId);
  const origin = useMemo(() => (machine ? jobOrigin(withoutShownPaths(doc), machine) : null), [doc, machine]);
  // Print & Cut's two marks are numbered while its pane is open
  const printCut = placeOf(useDock(), "printcut") != null;
  const ownFocus = useStore((s) => canMeasureHeight(s));
  const heightTarget = useStore((s) => s.heightTarget);
  const measuring = useStore((s) => s.measuring);
  // after Measure: the material-height target follows the mouse; a click measures there
  const picking = useStore((s) => s.heightPicking);
  // head camera: after "Look at a spot" a target follows the mouse; a click sends the head there
  const looking = useStore((s) => s.headCam.picking);
  // Print & Cut: the next click shows a printed mark in the photo; and where the marks were found
  const markPicking = useStore((s) => s.markPicking);
  const printRun = useStore((s) => s.printCut);
  const materialHeight = useStore((s) => s.materialHeight);
  const sides = useStore((s) => s.polygonSides);
  const [view, setViewRaw] = useState({ scale: 2, ox: 40, oy: 40 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [cursor, setCursor] = useState<Pt | null>(null);
  const drag = useRef<Drag | null>(null);
  const [, force] = useState(0);
  const polyline = useRef<Pt[]>([]);
  // the last measurement stays on screen until Esc, another measurement, or another tool
  const measure = useRef<{ a: Pt; b: Pt } | null>(null);
  useEffect(() => { if (tool !== "measure") measure.current = null; }, [tool]);
  // picking a tool stops offering tangent circles
  useEffect(() => { stopTangentCircles(); }, [tool]);
  const pen = useRef<CurveNode[]>([]);
  // swipes of the eraser let go of, still being worked out
  const rubbed = useRef<Pt[][]>([]);
  // the design as it is after the swipe so far (its first `n` points), shown while swiping
  const wiped = useRef<{ pts: Pt[]; n: number; items: Item[] } | null>(null);
  const wiping = useRef(false);
  // freehand strokes let go of, shown as drawn until their curves are fitted (a moment)
  const inkDone = useRef<Pt[][]>([]);
  const eraserPx = usePrefs().eraserSize;
  const spaceDown = useRef(false);
  // a trackpad pinch arrives as a scroll with Ctrl: this tells the real key from it
  const ctrlDown = useRef(false);
  // Alt doesn't snap, Shift draws square or straight: what's shown before a click follows them
  const altDown = useRef(false);
  const shiftDown = useRef(false);
  useEffect(() => {
    const mods = (alt: boolean, shift: boolean) => {
      if (altDown.current === alt && shiftDown.current === shift) return;
      altDown.current = alt;
      shiftDown.current = shift;
      force((n) => n + 1);
    };
    const key = (e: KeyboardEvent) => { ctrlDown.current = e.ctrlKey; mods(e.altKey, e.shiftKey); };
    const off = () => { ctrlDown.current = false; mods(false, false); };
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    window.addEventListener("blur", off);
    return () => { window.removeEventListener("keydown", key, true); window.removeEventListener("keyup", key, true); window.removeEventListener("blur", off); };
  }, []);
  const userZoomed = useRef(false);
  const bedSeen = useRef("");
  const guides = useRef<Guide[]>([]);
  const units = useStore((s) => s.units);
  const radiusUnits = useLengthUnit("shape.radius"); // the radius shown at a corner being dragged
  const nodeSel = useStore((s) => s.nodeSel);
  const ghosts = useStore((s) => s.ghosts);
  const boolPreview = useStore((s) => s.boolPreview);
  // the nest panel's live result: its parts are drawn and picked where they'd go, until OK puts them in the design
  const packed = useStore((s) => packedPreview(s));
  const piece = useStore((s) => packedPiece(s));
  const sheets = useStore((s) => packedSheets(s));
  const waiting = useStore((s) => (packedPreview(s) ? s.nestPreview?.waiting : undefined));
  const packing = useStore((s) => s.packing);
  const swipes = [...rubbed.current, ...(drag.current?.kind === "erase" ? [drag.current.pts] : [])];
  // (a swipe is known by its first point: Shift makes a new line from it at every step)
  const wipe = wiped.current && swipes.some((s) => s[0] === wiped.current!.pts[0]) ? wiped.current : null;
  const liveShapePaths = shapePreview?.doc === doc ? shapePreview.items : null;
  const drawn = wipe ? { ...doc, items: wipe.items } : packed ? { ...doc, items: doc.items.filter((i) => !waiting?.has(i.id)).map((i) => packed.get(i.id) ?? i) }
    : liveShapePaths ? { ...doc, items: doc.items.map((i) => i.kind === "vector" && liveShapePaths.has(i.id) ? { ...i, paths: liveShapePaths.get(i.id)! } : i) } : doc;
  const camShow = useStore((s) => s.cameraOverlay);
  const camOpacity = useStore((s) => s.cameraOpacity);
  useStore((s) => s.cameraFrameSeq);
  // a group is one object (the user, 2026-12-11): its pieces' nodes and text can't be edited until it's ungrouped
  const rounding = useStore((s) => s.nodeRadiusOpen);
  const nodeTool = rounding || isNodeTool(tool);
  const editItem = nodeTool && (rounding || !liveShapePaths) ? (doc.items.find((i) => i.id === sel[0] && i.kind === "vector" && !unitOf(i, inGroup)) as VectorItem | undefined) : undefined;
  const turningFrame = drag.current?.kind === "rotate" ? drag.current : null;
  const selectionBox = useMemo(() => {
    if (!picked.size) return null;
    if (nodeTool && (tool !== "node" || rounding || !editItem || packed)) return null;
    if (turningFrame) return turnFrame(turningFrame.frame, turningFrame.deg);
    if (editItem) return nodeFrame(editItem, nodeSel);
    return selectionFrame(drawn.items.filter(i => picked.has(i.id)));
  }, [drawn, picked, nodeTool, tool, rounding, editItem, nodeSel, packed, turningFrame, turningFrame?.deg]);
  const groupHint = useMemo(() => (tool === "select" || nodeTool) && sel.length > 0 && !!selectedGroup(),
    [tool, nodeTool, sel, doc.items, inGroup]);
  const editNodes = editItem ? editItem.paths.map(nodesOf) : [];
  /** Handles are shown for selected nodes and their neighbors. */
  const visibleHandles = (): { pi: number; ki: number; which: "in" | "out"; at: Pt }[] => {
    const out: { pi: number; ki: number; which: "in" | "out"; at: Pt }[] = [];
    const show = new Set<string>();
    for (const k of nodeSel) {
      const [pi, ki] = parseKey(k);
      const n = editNodes[pi]?.length ?? 0;
      if (!n) continue;
      show.add(nodeKey(pi, ki));
      show.add(nodeKey(pi, (ki + 1) % n));
      show.add(nodeKey(pi, (ki + n - 1) % n));
    }
    editNodes.forEach((ns, pi) => ns.forEach((nd, ki) => {
      if (!show.has(nodeKey(pi, ki))) return;
      if (nd.in) out.push({ pi, ki, which: "in", at: nd.in });
      if (nd.out) out.push({ pi, ki, which: "out", at: nd.out });
    }));
    return out;
  };
  // another shape or tool: no nodes selected, unless a right-click just picked some on that shape
  const keepNodes = useRef(false);
  useEffect(() => {
    if (!keepNodes.current && getState().nodeSel.length) setState({ nodeSel: [] });
    keepNodes.current = false;
  }, [sel[0], tool]);

  // the bed, or on a rotary the object's surface (lib/workArea)
  const { w: bedW, h: bedH } = workArea(machine);
  const onRotary = rotaryArea(machine);
  const PAD = 46;
  // room under the work area when it's fitted: its ruler, above the bar with the pages and the position
  const FOOT = 66;

  // allW, allH: the work area, with the pages nesting would add drawn beside it
  const all = { allW: Math.max(bedW, sheets?.w ?? 0), allH: Math.max(bedH, sheets?.h ?? 0) };
  const geo = useRef({ w: 0, h: 0, bedW, bedH, ...all });
  geo.current = { w: size.w, h: size.h, bedW, bedH, ...all };
  const fitScale = () => {
    const g = geo.current;
    return Math.max(0.05, Math.min((g.w - PAD * 2) / g.bedW, (g.h - PAD - FOOT) / g.bedH));
  };
  const allScale = () => {
    const g = geo.current;
    return Math.max(0.01, Math.min((g.w - PAD * 2) / g.allW, (g.h - PAD * 2) / g.allH));
  };
  const clampScale = (s: number) => Math.max(Math.min(fitScale() * 0.5, allScale()), Math.min(200, s));
  // Only the zoom is limited. Panning is free, as shapes are often kept or imported well outside the work area (issue
  // 34; the user, 2026-12-19); Fit brings the work area back.
  const clampView = (v: { scale: number; ox: number; oy: number }) => ({ ...v, scale: clampScale(v.scale) });
  /** zoom by k about a point on the panel, keeping that point still (k limited to the zoom range) */
  const zoomAbout = (k: number, mx: number, my: number) =>
    setView((v) => {
      const kk = clampScale(v.scale * k) / v.scale;
      return { scale: v.scale * kk, ox: mx - (mx - v.ox) * kk, oy: my - (my - v.oy) * kk };
    });
  const setView = (f: (v: { scale: number; ox: number; oy: number }) => { scale: number; ox: number; oy: number }) =>
    setViewRaw((v) => clampView(f(v)));
  // Focus the current marker when review starts or the user moves to another location.
  useEffect(() => {
    if (!contourReview || !locations[reviewIndex]) return;
    const p = locations[reviewIndex].point, g = geo.current;
    if (!g.w || !g.h) return;
    userZoomed.current = true;
    setViewRaw((v) => {
      const scale = clampScale(Math.max(v.scale, 12));
      return { scale, ox: g.w / 2 - p.x * scale, oy: g.h / 2 - p.y * scale };
    });
  }, [contourReview]);
  const fit = () => {
    userZoomed.current = false;
    const s = fitScale();
    const g = geo.current;
    setView(() => ({ scale: s, ox: (g.w - g.bedW * s) / 2, oy: (g.h + PAD - FOOT - g.bedH * s) / 2 }));
  };

  useEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Fit on start, on machine change, and on resize until the user zooms.
  useEffect(() => {
    if (!size.w || !size.h) return;
    // another work area, and the view is nowhere near it (panned off, or it's much smaller): show it
    const b = `${bedW}x${bedH}`, other = bedSeen.current !== b;
    bedSeen.current = b;
    const gone = view.ox > size.w || view.oy > size.h || view.ox + bedW * view.scale < 0 || view.oy + bedH * view.scale < 0;
    if (!userZoomed.current || (other && gone)) fit();
    else setView((v) => v);
  }, [bedW, bedH, size.w, size.h]);

  // The pages nesting would add: zoom out to show them all as they're filled, unless the user zooms or pans meanwhile,
  // and back to how it was when they're gone (the user, 2026-12-18).
  const unspread = useRef<{ view: typeof view; zoomed: boolean; shown: typeof view | null } | null>(null);
  useEffect(() => {
    const u = unspread.current;
    if (!sheets) {
      unspread.current = null;
      if (!u) return;
      userZoomed.current = u.zoomed;
      if (u.zoomed) setView(() => u.view);
      else fit();
      return;
    }
    if (u && u.shown !== view) return;
    const g = geo.current, s = allScale();
    const to = clampView({ scale: s, ox: (g.w - g.allW * s) / 2, oy: (g.h - g.allH * s) / 2 });
    unspread.current = { view: u?.view ?? view, zoomed: u?.zoomed ?? userZoomed.current, shown: to };
    userZoomed.current = true;
    setViewRaw(to);
  }, [sheets?.w, sheets?.h]);

  /** Zoom to the selection (nothing selected: every shown design; none: the work area), with the margin. */
  const zoomToSel = () => {
    const st = getState();
    const ids = new Set(st.selection);
    const its = st.doc.items.filter((i) => (ids.size ? ids.has(i.id) : shown(i, st.doc)));
    const b = its.length ? unionBox(its) : null;
    if (!b) return fit();
    userZoomed.current = true;
    const g = geo.current;
    // a line or a dot still gets a sensible size: at least 2 mm across
    const bw = Math.max(b.maxX - b.minX, 2), bh = Math.max(b.maxY - b.minY, 2);
    const s = clampScale(Math.min((g.w - PAD * 2) / bw, (g.h - PAD * 2) / bh));
    const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    setView(() => ({ scale: s, ox: g.w / 2 - cx * s, oy: g.h / 2 - cy * s }));
  };

  /** After nesting: if any of the design is out of sight (parts parked beside the work area), zoom out to show it all
   *  with the work area, as far as zooming out goes. */
  const showParked = () => {
    const st = getState();
    const b = unionBox(st.doc.items.filter((i) => shown(i, st.doc)));
    if (!b) return;
    const g = geo.current;
    const x0 = Math.min(0, b.minX), y0 = Math.min(0, b.minY), x1 = Math.max(g.bedW, b.maxX), y1 = Math.max(g.bedH, b.maxY);
    const inSight = (o: number, k: number, a: number, z: number, panel: number) => o + a * k >= 0 && o + z * k <= panel;
    const v = unspread.current?.view ?? view; // the pages shown while nesting are about to go: the view goes back to this
    if (inSight(v.ox, v.scale, b.minX, b.maxX, g.w) && inSight(v.oy, v.scale, b.minY, b.maxY, g.h)) return;
    unspread.current = null;
    userZoomed.current = true;
    const s = clampScale(Math.min((g.w - PAD * 2) / (x1 - x0), (g.h - PAD * 2) / (y1 - y0)));
    setView(() => ({ scale: s, ox: PAD - x0 * s, oy: PAD - y0 * s }));
  };

  useEffect(() => {
    const f = (c: "in" | "out" | "fit" | "sel" | "parked") => {
      if (c === "parked") return showParked();
      if (c === "fit") return fit();
      if (c === "sel") return zoomToSel();
      userZoomed.current = true;
      const k = c === "in" ? 1.25 : 0.8;
      zoomAbout(k, size.w / 2, size.h / 2);
    };
    zoomBus.add(f);
    return () => void zoomBus.delete(f);
  });

  const toMm = (e: { clientX: number; clientY: number }): Pt => {
    const r = ref.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left - view.ox) / view.scale, y: (e.clientY - r.top - view.oy) / view.scale };
  };
  /** what's outside the group being edited: drawn faint, and a selection box leaves it alone */
  const outside = new Set(inGroup ? doc.items.filter((i) => !isIn(i, inGroup)).map((i) => i.id) : []);
  // zooming or panning under a mouse that stays put: it's over another place now
  const mouse = useRef<{ clientX: number; clientY: number } | null>(null);
  useEffect(() => { if (mouse.current) setCursor(toMm(mouse.current)); }, [view]);
  const toPx = (p: Pt) => ({ x: p.x * view.scale + view.ox, y: p.y * view.scale + view.oy });

  // What a click picks: an object only when the pointer is within PICK_PX
  // screen pixels of one of its lines (inside a picture, or inside a shape on
  // a Fill / Image layer, counts as on it). The nearest wins; the topmost on a tie.
  const PICK_PX = 10;
  const pickAt = (p: Pt, filter: (it: Item) => boolean = () => true): Item | null => {
    const tol = PICK_PX / view.scale;
    const modes = new Map(doc.layers.map((l) => [l.id, l.mode]));
    let best: { it: Item; d: number } | null = null;
    for (const it of inBurnOrder(drawn).reverse()) { // the one drawn on top first
      if (!pickable(it, doc) || !filter(it)) continue;
      const m = modes.get(it.layerId);
      const d = hitDist(it, p, tol, m === "fill" || m === "image");
      if (d != null && (!best || d < best.d - 1e-9)) best = { it, d };
    }
    return best?.it ?? null;
  };

  // ------------------------------------------------------------ render
  useEffect(() => {
    const c = ref.current!;
    const dpr = pixelRatio();
    const ctx = c.getContext("2d")!;
    // a new size makes a new, blank canvas, which can show for a moment: only when it did change (PiLight#165)
    const cw = Math.floor(size.w * dpr), ch = Math.floor(size.h * dpr);
    if (c.width !== cw || c.height !== ch || !ctx.reset) {
      c.width = cw;
      c.height = ch;
    } else ctx.reset();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(document.documentElement);
    const col = (n: string) => css.getPropertyValue(n).trim();
    ctx.fillStyle = col("--canvas-bg");
    ctx.fillRect(0, 0, size.w, size.h);

    // bed
    const s = view.scale;
    ctx.fillStyle = col("--bed");
    ctx.fillRect(view.ox, view.oy, bedW * s, bedH * s);
    // camera view of the material, under the grid and the design
    if (camShow && !onRotary && cam.overlay && machine && cam.currentCalib()) {
      ctx.save();
      ctx.globalAlpha = camOpacity;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(cam.overlay, view.ox, view.oy, bedW * s, bedH * s);
      ctx.restore();
    }
    // grid and rulers on round numbers of the display unit
    const units = getState().units;
    const rs = rulerSteps(s, units);
    const gridPrefs = getPrefs();
    const gridColor = gridPreview === undefined ? (gridPrefs.gridCustomColor ? gridPrefs.gridColor : null) : gridPreview;
    const majorStep = units === "in" ? rs.major : Math.max(10, Math.ceil(8 / s / 10) * 10);
    const minor = units === "in" ? Math.max(rs.minor, 25.4 / 8) : s >= 2 ? 1 : majorStep;
    for (let i = 0, mm = 0; gridPrefs.showGrid && mm <= Math.max(bedW, bedH) + 1e-6; i++, mm = i * minor) {
      const major = Math.abs(mm / majorStep - Math.round(mm / majorStep)) < 1e-6;
      ctx.strokeStyle = gridColor || (major ? col("--grid-major") : col("--grid"));
      ctx.globalAlpha = gridColor && !major ? 0.35 : 1;
      ctx.lineWidth = 1;
      if (mm <= bedW) {
        const x = Math.round(view.ox + mm * s) + 0.5;
        ctx.beginPath(); ctx.moveTo(x, view.oy); ctx.lineTo(x, view.oy + bedH * s); ctx.stroke();
      }
      if (mm <= bedH) {
        // measured up from the lower-left origin
        const y = Math.round(view.oy + (bedH - mm) * s) + 0.5;
        ctx.beginPath(); ctx.moveTo(view.ox, y); ctx.lineTo(view.ox + bedW * s, y); ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    // rulers
    ctx.fillStyle = col("--on-canvas-muted");
    ctx.font = "10px ui-sans-serif, system-ui";
    const step = Math.max(rs.label, units === "in" ? 25.4 : 50);
    const lab = (mm: number) => String(Math.round(mm * rs.scale * 1000) / 1000) + (units === "in" && mm === 0 ? '"' : "");
    // X along the bottom edge, from the 0,0 corner at the lower left
    for (let i = 0, mm = 0; mm <= bedW + 1e-6; i++, mm = i * step) ctx.fillText(lab(mm), view.ox + mm * s + 2, view.oy + bedH * s + 13);
    for (let i = 1, mm = step; mm <= bedH + 1e-6; i++, mm = i * step) ctx.fillText(lab(mm), view.ox - 26, view.oy + (bedH - mm) * s + 3);
    ctx.strokeStyle = gridColor || col("--grid-major");
    ctx.strokeRect(view.ox + 0.5, view.oy + 0.5, bedW * s, bedH * s);

    // the pages nesting would add
    if (sheets) {
      ctx.save();
      ctx.font = "600 12px ui-sans-serif, system-ui";
      ctx.textBaseline = "bottom";
      const here = getState();
      const name = (text: string, x: number, y: number) => { ctx.fillStyle = col("--on-canvas-muted"); ctx.fillText(text, x, y - 5, bedW * s); };
      name(here.pages.find((p) => p.id === here.pageId)?.name ?? "", view.ox, view.oy);
      for (const f of sheets.frames) {
        const a = toPx(f);
        ctx.fillStyle = col("--bed");
        ctx.fillRect(a.x, a.y, bedW * s, bedH * s);
        ctx.strokeStyle = col("--grid-major");
        ctx.strokeRect(a.x + 0.5, a.y + 0.5, bedW * s, bedH * s);
        name(f.name, a.x, a.y);
        if (f.piece) {
          const b = toPx({ x: f.x + f.piece.minX, y: f.y + f.piece.minY });
          ctx.strokeStyle = col("--accent");
          ctx.setLineDash([6, 4]);
          ctx.strokeRect(b.x, b.y, (f.piece.maxX - f.piece.minX) * s, (f.piece.maxY - f.piece.minY) * s);
          ctx.setLineDash([]);
        }
      }
      ctx.restore();
    }

    // origin marker (the bed's: not on a rotary's surface)
    if (machine && !onRotary) {
      const o = machine.origin === "frontLeft" ? { x: 0, y: bedH } : machine.origin === "center" ? { x: bedW / 2, y: bedH / 2 } : machine.origin === "rearRight" ? { x: bedW, y: 0 } : { x: 0, y: 0 };
      const p = toPx(o);
      ctx.fillStyle = col("--accent-2");
      ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, Math.PI * 2); ctx.fill();
    }

    // rotary: the work area is the object's surface unrolled flat, the way round it down (lib/workArea). The bottom
    // edge is dotted: where the surface comes round to the start. Left of the ruler, inside PAD, an arrow with "Rotation"
    // points the way the design runs round the object (the user, 2026-12-14).
    if (onRotary) {
      const a = toPx({ x: 0, y: 0 }), z = toPx({ x: bedW, y: bedH });
      const x0 = Math.min(a.x, z.x), y0 = Math.min(a.y, z.y), w = Math.abs(z.x - a.x), h = Math.abs(z.y - a.y);
      const accent = col("--accent");
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 2.5;
      ctx.setLineDash([2, 4]);
      ctx.beginPath(); ctx.moveTo(x0, y0 + h); ctx.lineTo(x0 + w, y0 + h); ctx.stroke();
      ctx.setLineDash([]);
      const word = t("Rotation");
      ctx.font = "600 12px ui-sans-serif, system-ui";
      const tw = ctx.measureText(word).width;
      const half = (h * 0.7) / 2, gap = tw + 16, ax = x0 - 37, cy = y0 + h / 2;
      const showWord = h * 0.7 > gap + 40;
      ctx.globalAlpha = 0.95;
      ctx.lineCap = "round";
      ctx.beginPath();
      if (showWord) { ctx.moveTo(ax, cy - half); ctx.lineTo(ax, cy - gap / 2); ctx.moveTo(ax, cy + gap / 2); ctx.lineTo(ax, cy + half - 8); }
      else { ctx.moveTo(ax, cy - half); ctx.lineTo(ax, cy + half - 8); }
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(ax, cy + half + 2); ctx.lineTo(ax - 7, cy + half - 12); ctx.lineTo(ax + 7, cy + half - 12); ctx.closePath();
      ctx.fill();
      if (showWord) {
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.translate(ax, cy);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(word, 0, 0.5);
      }
      ctx.restore();
    }

    // items (the ones a Weld / Subtract / … preview replaces fade back)
    const bp = boolPreview && boolPreview.ids.every((id) => sel.includes(id)) ? boolPreview : null;
    const fading = new Set(bp && !bp.keep ? bp.ids : []);
    const layers = new Map(doc.layers.map((l) => [l.id, l]));
    pruneLooks(new Set(doc.items.map((i) => i.id)));
    const textPaths = shownPaths(doc);
    /** draw with the object's outline (in mm): widths and dashes in `f` are divided by `s` to come out in pixels */
    const inMm = (d: Drawn, f: (p: Path2D) => void) => {
      ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (view.ox + d.dx * s), dpr * (view.oy + d.dy * s));
      f(d.path);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.setLineDash([]);
      ctx.lineWidth = 1.25;
    };
    const drawPath = (p: Path) => {
      const ns = p.nodes;
      if (ns?.length) {
        const first = toPx(ns[0]);
        ctx.moveTo(first.x, first.y);
        const count = p.closed ? ns.length : ns.length - 1;
        for (let i = 0; i < count; i++) {
          const a = ns[i], b = ns[(i + 1) % ns.length], end = toPx(b);
          if (a.out || b.in) {
            const c1 = toPx(a.out ?? a), c2 = toPx(b.in ?? b);
            ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, end.x, end.y);
          } else ctx.lineTo(end.x, end.y);
        }
      } else p.pts.forEach((q, i) => { const v = toPx(q); if (i === 0) ctx.moveTo(v.x, v.y); else ctx.lineTo(v.x, v.y); });
      if (p.closed) ctx.closePath();
    };
    const trace = (it: VectorItem) => {
      ctx.beginPath();
      for (const p of it.paths) drawPath(p);
    };
    const outline = (l: Layer | undefined, it: VectorItem) => inMm(drawnPath(it.paths), (p) => {
      ctx.strokeStyle = l?.color ?? "#888";
      ctx.lineWidth = 1.25 / s;
      // what never runs draws dashed, so it reads as a guide: tool layers, and a text's path being edited
      if (l?.mode === "tool" || textPaths.has(it.id)) ctx.setLineDash([5 / s, 4 / s]);
      ctx.stroke(p);
    });
    const ordered = inBurnOrder(drawn);
    const overlaps = (a: BBox, b: BBox) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
    // a picture gets a box only while it's selected (round every picture it's a distraction: the user, 2026-12-22), and
    // not as part of a group, where it looked selected on its own (the user, 2026-12-23): the group's frame has it
    const grouped = groupedIds(sel.length ? doc.items : [], inGroup);
    const boxed = new Set(sel.filter((id) => !grouped.has(id)));
    // a picture hides what's under it: outlines that burn before one are drawn again over it
    const lastImage = ordered.map((it) => it.kind === "image" && !layers.get(it.layerId)?.hidden).lastIndexOf(true);
    const fills = (it: Item): it is VectorItem => {
      const l = layers.get(it.layerId);
      return it.kind === "vector" && !l?.hidden && (l?.mode === "fill" || l?.mode === "image") && !textPaths.has(it.id);
    };
    const faint = (it: Item) => fading.has(it.id) || outside.has(it.id);
    // a layer's shapes fill as one, as they engrave: with the first of them, so every outline is on top
    const together = fillsTogether(ordered.filter(fills), itemBox);
    const filled = new Set<string>();
    for (const it of ordered) {
      const l = layers.get(it.layerId);
      if (l?.hidden) continue;
      const color = l?.color ?? "#888";
      const off = l && !l.enabled;
      ctx.globalAlpha = (off ? 0.3 : 1) * (faint(it) ? 0.25 : 1);
      if (it.kind === "image") {
        const img = imageCache.get(it.imageId)?.el;
        const c = toPx({ x: it.x + it.w / 2, y: it.y + it.h / 2 });
        const w = it.w * s, h = it.h * s;
        ctx.save();
        // masked: show only what will be engraved (the mask is in design space, so clip before turning)
        const mask = it.mask?.filter((p) => p.closed && p.pts.length >= 3) ?? [];
        if (mask.length) {
          ctx.beginPath();
          for (const p of mask) {
            p.pts.forEach((q, i) => { const v = toPx(q); if (i === 0) ctx.moveTo(v.x, v.y); else ctx.lineTo(v.x, v.y); });
            ctx.closePath();
          }
          ctx.clip("evenodd");
        }
        ctx.translate(c.x, c.y);
        ctx.rotate(((it.rotation ?? 0) * Math.PI) / 180);
        ctx.scale(it.flipX ? -1 : 1, it.flipY ? -1 : 1);
        // as imported (the default), or as it will engrave if Preferences ▸ Workspace ▸ "Show images
        // with adjustments" is on (the plain picture until that's ready)
        const effects = getPrefs().showImageAdjustments;
        const look = effects ? imageLook(it, l) : null;
        if (look) {
          // dots stay crisp once each covers more than a screen pixel
          const dpr = pixelRatio();
          ctx.imageSmoothingEnabled = w * dpr < look.canvas.width || h * dpr < look.canvas.height;
          ctx.drawImage(seeThrough(look, img, it.invert), -w / 2, -h / 2, w, h);
          ctx.imageSmoothingEnabled = true;
        } else if (img?.complete) {
          // as imported: the picture itself (in color if Preferences keeps color)
          ctx.filter = !effects ? "none" : it.invert ? "invert(1) grayscale(1)" : "grayscale(1)";
          ctx.drawImage(img, -w / 2, -h / 2, w, h);
          ctx.filter = "none";
        } else {
          ctx.fillStyle = "#666"; ctx.fillRect(-w / 2, -h / 2, w, h);
        }
        if (boxed.has(it.id)) {
          ctx.strokeStyle = color; ctx.lineWidth = 1;
          ctx.strokeRect(-w / 2, -h / 2, w, h);
        }
        ctx.restore();
      } else {
        if (fills(it) && !filled.has(it.id)) {
          const group = together.get(it.id)?.filter((x) => faint(x) === faint(it)) ?? [it];
          for (const x of group) filled.add(x.id);
          inMm(group.length > 1 ? drawnTogether(group.map((x) => x.paths)) : drawnPath(it.paths), (p) => {
            ctx.fillStyle = color + "55";
            ctx.fill(p, "evenodd");
          });
        }
        outline(l, it);
      }
    }
    for (let i = 0; i < lastImage; i++) {
      const it = ordered[i];
      const l = layers.get(it.layerId);
      if (it.kind !== "vector" || l?.hidden) continue;
      const b = itemBox(it);
      if (!ordered.some((o, j) => j > i && o.kind === "image" && !layers.get(o.layerId)?.hidden && overlaps(itemBox(o), b))) continue;
      ctx.globalAlpha = (l && !l.enabled ? 0.3 : 1) * (fading.has(it.id) || outside.has(it.id) ? 0.25 : 1);
      outline(l, it);
    }
    ctx.globalAlpha = 1;

    // the group being edited, framed
    const frame = inGroup ? unionBox(drawn.items.filter((i) => !outside.has(i.id))) : null;
    if (frame) {
      const a = toPx({ x: frame.minX, y: frame.minY }), z = toPx({ x: frame.maxX, y: frame.maxY });
      ctx.save();
      ctx.strokeStyle = col("--on-canvas-muted");
      ctx.setLineDash([2, 3]);
      ctx.strokeRect(a.x - 8.5, a.y - 8.5, z.x - a.x + 17, z.y - a.y + 17);
      ctx.restore();
    }

    // each selected object gets a soft accent glow along its outline (its own outline redrawn on top), so it's clear
    // which of several overlapping objects are selected: a small shape inside a selected big one isn't (the user,
    // 2026-12-15). Node editing shows its own handles instead.
    if (sel.length && !nodeTool) {
      const chosen = new Set(sel);
      const accent = col("--accent");
      ctx.save();
      ctx.lineJoin = "round";
      for (const it of ordered) {
        const l = layers.get(it.layerId);
        if (!chosen.has(it.id) || l?.hidden) continue;
        ctx.strokeStyle = accent;
        ctx.globalAlpha = 0.4;
        if (it.kind === "image") {
          if (!boxed.has(it.id)) continue;
          ctx.lineWidth = 5;
          ctx.beginPath();
          imageCorners(it).map(toPx).forEach((v, i) => (i ? ctx.lineTo(v.x, v.y) : ctx.moveTo(v.x, v.y)));
          ctx.closePath();
          ctx.stroke();
        } else inMm(drawnPath(it.paths), (p) => { ctx.lineWidth = 5 / s; ctx.stroke(p); });
        ctx.globalAlpha = l && !l.enabled ? 0.3 : 1;
        if (it.kind === "vector") outline(l, it);
      }
      ctx.restore();
    }

    // Weld / Subtract / Intersect / Exclude result, while the pointer is on its button; Offset's while its form is open
    if (bp) {
      ctx.save();
      ctx.beginPath();
      for (const p of bp.paths) {
        p.pts.forEach((q, i) => { const v = toPx(q); if (i === 0) ctx.moveTo(v.x, v.y); else ctx.lineTo(v.x, v.y); });
        if (p.closed) ctx.closePath();
      }
      ctx.fillStyle = col("--accent");
      ctx.globalAlpha = 0.25;
      if (!bp.lines) ctx.fill("evenodd");
      ctx.globalAlpha = 1;
      ctx.strokeStyle = col("--accent");
      ctx.lineWidth = 1.5;
      ctx.stroke();
      if (!bp.paths.length) {
        const b0 = unionBox(doc.items.filter((i) => fading.has(i.id)));
        if (b0) {
          const m = toPx({ x: (b0.minX + b0.maxX) / 2, y: (b0.minY + b0.maxY) / 2 });
          ctx.font = "12px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.fillStyle = col("--text");
          ctx.fillText(t("Nothing left: the shapes don't overlap that way"), m.x, m.y);
        }
      }
      ctx.restore();
    }

    // the piece of material being nested into, dashed, with its size
    if (piece) {
      const a = toPx({ x: piece.minX, y: piece.minY }), z = toPx({ x: piece.maxX, y: piece.maxY });
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = ctx.fillStyle = col("--accent");
      ctx.strokeRect(a.x, a.y, z.x - a.x, z.y - a.y);
      ctx.font = "11px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(t("Material {size}", { size: fmtSizeU(piece.maxX - piece.minX, piece.maxY - piece.minY, units) }), a.x, a.y - 3);
      ctx.restore();
    }

    // previews (e.g. array copies), dashed
    if (ghosts.length) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = col("--accent");
      ctx.globalAlpha = 0.85;
      for (const g of ghosts) {
        ctx.beginPath();
        if (g.kind === "image") {
          imageCorners(g).forEach((q, i) => { const v = toPx(q); if (i === 0) ctx.moveTo(v.x, v.y); else ctx.lineTo(v.x, v.y); });
          ctx.closePath();
        } else {
          for (const p of g.paths) {
            p.pts.forEach((q, i) => { const v = toPx(q); if (i === 0) ctx.moveTo(v.x, v.y); else ctx.lineTo(v.x, v.y); });
            if (p.closed) ctx.closePath();
          }
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // selection
    const selItems = drawn.items.filter((i) => picked.has(i.id));
    // the hidden path of a selected text (pathText.ts)
    const along = selItems.length === 1 && selItems[0].kind === "vector" ? selItems[0].text?.onPath : undefined;
    if (along && along.guide.pts.length > 1) {
      ctx.strokeStyle = col("--accent");
      ctx.globalAlpha = 0.6;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      along.guide.pts.forEach((q, i) => { const v = toPx(q); if (i === 0) ctx.moveTo(v.x, v.y); else ctx.lineTo(v.x, v.y); });
      if (along.guide.closed) ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
    if (selectionBox && !nodeTool) {
      drawFrame(ctx, selectionBox, toPx(selectionBox.center), view.scale, col("--accent"), col("--panel"), !packed);
    }
    // a dot inside each corner, to drag for that corner's radius
    const turning = drag.current?.kind === "corner" ? drag.current : null;
    const over = turning ? null : cursor && cornerAt(cursor);
    for (const c of turning ? [turning.corner] : roundable()) {
      const v = toPx(handleOf(c, CORNER_GAP / view.scale, turning?.r));
      const on = !!turning || c === over;
      ctx.beginPath(); ctx.arc(v.x, v.y, on ? 5 : 4, 0, Math.PI * 2);
      ctx.fillStyle = on ? col("--accent") : col("--panel");
      ctx.strokeStyle = col("--accent");
      ctx.lineWidth = 1.5;
      ctx.fill(); ctx.stroke();
      ctx.lineWidth = 1;
      if (turning) {
        const label = `R ${fmtLenU(turning.r, radiusUnits, radiusUnits === "in" ? 3 : 2)}`;
        ctx.font = "12px system-ui, sans-serif";
        const w = ctx.measureText(label).width;
        ctx.fillStyle = col("--panel");
        ctx.fillRect(v.x + 10, v.y - 10, w + 10, 20);
        ctx.strokeRect(v.x + 10.5, v.y - 9.5, w + 9, 19);
        ctx.fillStyle = col("--text");
        ctx.textBaseline = "middle";
        ctx.fillText(label, v.x + 15, v.y + 0.5);
        ctx.textBaseline = "alphabetic";
      }
    }
    // node editing overlay
    if (editItem) {
      const selSet = new Set(nodeSel);
      ctx.strokeStyle = col("--accent");
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (const p of liveShapePaths?.get(editItem.id) ?? editItem.paths) {
        p.pts.forEach((q, i) => { const v = toPx(q); if (i === 0) ctx.moveTo(v.x, v.y); else ctx.lineTo(v.x, v.y); });
        if (p.closed) ctx.closePath();
      }
      ctx.stroke();
      // handles
      ctx.lineWidth = 1;
      for (const h of rounding ? [] : visibleHandles()) {
        const a = toPx(editNodes[h.pi][h.ki]), b = toPx(h.at);
        ctx.strokeStyle = "#ff9b54";
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.fillStyle = "#ff9b54";
        ctx.beginPath(); ctx.arc(b.x, b.y, 3.5, 0, Math.PI * 2); ctx.fill();
      }
      const N = 6;
      editNodes.forEach((ns, pi) =>
        ns.forEach((q, ki) => {
          const v = toPx(q);
          const on = selSet.has(nodeKey(pi, ki));
          const end = !editItem.paths[pi].closed && (ki === 0 || ki === ns.length - 1);
          ctx.fillStyle = on ? col("--accent") : col("--panel");
          ctx.strokeStyle = on ? col("--canvas-ink") : col("--accent");
          if (q.smooth || end) {
            ctx.beginPath(); ctx.arc(v.x, v.y, N / 2 + 0.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          } else {
            ctx.fillRect(v.x - N / 2, v.y - N / 2, N, N); ctx.strokeRect(v.x - N / 2 + 0.5, v.y - N / 2 + 0.5, N - 1, N - 1);
          }
        }),
      );
    }
    if (selectionBox?.nodeKeys) {
      drawFrame(ctx, selectionBox, toPx(selectionBox.center), view.scale, col("--accent"), col("--panel"), true);
    }
    // Show the actual preview anchors, including when optimization only removes collinear nodes.
    if (liveShapePaths && !shapePreview?.rounding) {
      ctx.save();
      for (const it of doc.items) {
        const paths = liveShapePaths.get(it.id);
        if (!paths || it.kind !== "vector" || layers.get(it.layerId)?.hidden) continue;
        ctx.globalAlpha = 0.55;
        ctx.strokeStyle = "#ff9b54"; ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]);
        trace(it); ctx.stroke(); ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = "#00b9d1"; ctx.lineWidth = 2;
        ctx.beginPath();
        for (const path of paths) drawPath(path);
        ctx.stroke();
        for (const path of paths) for (const node of nodesOf(path)) {
          const p = toPx(node);
          if (p.x < -5 || p.y < -5 || p.x > size.w + 5 || p.y > size.h + 5) continue;
          ctx.fillStyle = "#00b9d1"; ctx.strokeStyle = "#202020"; ctx.lineWidth = 1;
          ctx.fillRect(p.x - 3, p.y - 3, 6, 6); ctx.strokeRect(p.x - 3, p.y - 3, 6, 6);
        }
      }
      ctx.restore();
    }
    // Add, Delete and Scissors show what a click would do
    if (editItem && cursor && !drag.current) {
      const k = nodeAt(cursor);
      const sg = segmentAt(cursor);
      if (tool === "nodeAdd" && sg && !k && !handleHit(cursor)) {
        const v = toPx(insertAt(editNodes[sg.pi], sg.seg, sg.t)[sg.seg + 1]);
        ctx.fillStyle = col("--accent"); ctx.strokeStyle = col("--canvas-ink"); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(v.x, v.y, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      if (tool === "nodeDelete" && k) {
        const [pi, ki] = parseKey(k);
        const v = toPx(editNodes[pi][ki]);
        ctx.strokeStyle = CUT_RED; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(v.x, v.y, 8, 0, Math.PI * 2);
        ctx.moveTo(v.x - 3.5, v.y - 3.5); ctx.lineTo(v.x + 3.5, v.y + 3.5); ctx.moveTo(v.x + 3.5, v.y - 3.5); ctx.lineTo(v.x - 3.5, v.y + 3.5);
        ctx.stroke();
      }
      if (tool === "nodeCut" && sg) {
        const ns = editNodes[sg.pi];
        ctx.strokeStyle = CUT_RED; ctx.lineWidth = 4;
        ctx.beginPath();
        flattenNodes([ns[sg.seg], ns[(sg.seg + 1) % ns.length]], false).forEach((q, i) => { const v = toPx(q); if (i === 0) ctx.moveTo(v.x, v.y); else ctx.lineTo(v.x, v.y); });
        ctx.stroke();
        ctx.lineWidth = 1;
      }
    }
    if (drag.current?.kind === "nodeMarquee") {
      const dm = drag.current;
      const a = toPx(dm.start), z = toPx(dm.cur);
      // a faint fill: globalAlpha, as the themes' colors can be hsl(), where a hex alpha can't be appended
      ctx.strokeStyle = ctx.fillStyle = col("--accent");
      ctx.globalAlpha = 0.13; ctx.fillRect(a.x, a.y, z.x - a.x, z.y - a.y); ctx.globalAlpha = 1;
      ctx.strokeRect(a.x + 0.5, a.y + 0.5, z.x - a.x, z.y - a.y);
    }

    // the page's own guidelines, the one being dragged where it is now
    const dg = drag.current?.kind === "guide" ? drag.current : null;
    const lines = guidesOf(doc).filter((_, i) => i !== dg?.i);
    if (dg?.at != null) lines.push({ axis: dg.axis, at: dg.at });
    ctx.strokeStyle = ctx.fillStyle = col("--accent-2");
    ctx.lineWidth = 1;
    for (const g of lines) {
      const at = Math.round(toPx({ x: g.at, y: g.at })[g.axis]) + 0.5;
      ctx.beginPath();
      if (g.axis === "x") { ctx.moveTo(at, 0); ctx.lineTo(at, size.h); } else { ctx.moveTo(0, at); ctx.lineTo(size.w, at); }
      ctx.stroke();
    }
    if (dg?.at != null && dg.moved && cursor) {
      const p = toPx(cursor);
      ctx.font = "600 12px ui-sans-serif, system-ui";
      ctx.fillText(`${dg.axis.toUpperCase()} ${fmtLen(dg.axis === "x" ? dg.at : upY(dg.at), units)}`, p.x + 12, p.y - 10);
    }

    // smart guides
    ctx.strokeStyle = "#ff4fd8";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    for (const g of [...guides.current, ...(aim && !drag.current ? linesOf(aim) : [])]) {
      ctx.beginPath();
      if (g.axis === "x") { const x = Math.round(toPx({ x: g.at, y: 0 }).x) + 0.5; ctx.moveTo(x, 0); ctx.lineTo(x, size.h); }
      else { const y = Math.round(toPx({ x: 0, y: g.at }).y) + 0.5; ctx.moveTo(0, y); ctx.lineTo(size.w, y); }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    if (drag.current?.kind === "rotate") {
      const c = toPx(drag.current.center);
      ctx.fillStyle = "#ff4fd8";
      ctx.font = "11px ui-monospace, Menlo, monospace";
      ctx.fillText(`${Number(drag.current.deg.toFixed(3))}°`, c.x + 10, c.y - 10);
    }

    // in-progress drags
    const d = drag.current;
    if (d?.kind === "marquee") {
      const a = toPx(d.start), z = toPx(d.cur);
      // a faint fill: globalAlpha, as the themes' colors can be hsl(), where a hex alpha can't be appended
      // a box that selects what it touches is drawn dashed, like most drawing apps
      const touch = boxTouches(d.start, d.cur);
      ctx.strokeStyle = ctx.fillStyle = col("--accent");
      ctx.globalAlpha = touch ? 0.07 : 0.13; ctx.fillRect(a.x, a.y, z.x - a.x, z.y - a.y); ctx.globalAlpha = 1;
      if (touch) ctx.setLineDash([5, 3]);
      ctx.strokeRect(a.x + 0.5, a.y + 0.5, z.x - a.x, z.y - a.y);
      ctx.setLineDash([]);
    }
    if (d?.kind === "create") {
      const spec = specFor(tool, d.start, d.cur, sides, d.square);
      const path = spec && shapePath(spec);
      if (path) {
        ctx.strokeStyle = col("--accent");
        ctx.beginPath();
        path.pts.forEach((q, i) => { const v = toPx(q); if (i === 0) ctx.moveTo(v.x, v.y); else ctx.lineTo(v.x, v.y); });
        ctx.closePath(); ctx.stroke();
      }
    }
    if (tool === "line" && polyline.current.length) {
      ctx.strokeStyle = col("--accent");
      ctx.beginPath();
      [...polyline.current, ...(aim ? [aim.at] : cursor ? [cursor] : [])].forEach((q, i) => { const v = toPx(q); if (i === 0) ctx.moveTo(v.x, v.y); else ctx.lineTo(v.x, v.y); });
      ctx.stroke();
    }

    // measurement
    if (measure.current) {
      const { a, b } = measure.current;
      const pa = toPx(a), pb = toPx(b);
      ctx.save();
      ctx.strokeStyle = col("--accent-2");
      ctx.fillStyle = col("--accent-2");
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
      // end ticks, square to the line
      const L = Math.hypot(pb.x - pa.x, pb.y - pa.y) || 1, nx = -(pb.y - pa.y) / L * 6, ny = (pb.x - pa.x) / L * 6;
      for (const q of [pa, pb]) { ctx.beginPath(); ctx.moveTo(q.x - nx, q.y - ny); ctx.lineTo(q.x + nx, q.y + ny); ctx.stroke(); }
      const label = measureText(a, b, getState().units);
      ctx.font = "12px ui-sans-serif, system-ui";
      const w = ctx.measureText(label).width + 12;
      const mx = (pa.x + pb.x) / 2, my = (pa.y + pb.y) / 2 - 16;
      ctx.fillStyle = col("--panel");
      ctx.globalAlpha = 0.92;
      ctx.fillRect(mx - w / 2, my - 11, w, 20);
      ctx.globalAlpha = 1;
      ctx.strokeRect(mx - w / 2 + 0.5, my - 10.5, w - 1, 19);
      ctx.fillStyle = col("--text");
      ctx.textAlign = "center";
      ctx.fillText(label, mx, my + 4);
      ctx.restore();
    }

    // Tools ▸ Tangent Circles: the circles on offer in light red, the one under the mouse stronger
    if (tangentPick) {
      const hot = cursor ? tangentAt(cursor, 8 / view.scale) : null;
      ctx.save();
      for (const c of tangentPick) {
        const q = toPx(c);
        ctx.strokeStyle = "#e5484d";
        ctx.globalAlpha = c === hot ? 1 : 0.45;
        ctx.lineWidth = c === hot ? 2.5 : 1.25;
        ctx.setLineDash(c === hot ? [] : [6, 4]);
        ctx.beginPath();
        ctx.arc(q.x, q.y, c.r * view.scale, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // the eraser: what it has passed over since the last look at the result is blanked, and a ring shows its size
    if (swipes.length || (tool === "eraser" && cursor)) {
      ctx.save();
      ctx.lineJoin = ctx.lineCap = "round";
      ctx.strokeStyle = col("--bed");
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = eraserPx;
      for (const all of swipes) {
        const s = wipe?.pts[0] !== all[0] ? all : wipe.pts === all ? all.slice(wipe.n) : [];
        if (!s.length) continue;
        ctx.beginPath();
        s.forEach((q, i) => { const v = toPx(q); if (i === 0) { ctx.moveTo(v.x, v.y); ctx.lineTo(v.x + 0.01, v.y); } else ctx.lineTo(v.x, v.y); });
        ctx.stroke();
      }
      if (tool === "eraser" && cursor) {
        const v = toPx(cursor);
        ctx.globalAlpha = 1;
        ctx.beginPath(); ctx.arc(v.x, v.y, eraserPx / 2, 0, Math.PI * 2);
        ctx.strokeStyle = col("--bed"); ctx.lineWidth = 3; ctx.stroke();
        ctx.strokeStyle = col("--text"); ctx.lineWidth = 1.25; ctx.stroke();
      }
      ctx.restore();
    }

    // freehand strokes
    for (const ink of [...inkDone.current, ...(drag.current?.kind === "ink" ? [drag.current.pts] : [])]) {
      ctx.save();
      ctx.strokeStyle = col("--accent");
      ctx.lineWidth = 1.5;
      ctx.lineJoin = ctx.lineCap = "round";
      ctx.beginPath();
      ink.forEach((q, i) => { const v = toPx(q); if (i === 0) ctx.moveTo(v.x, v.y); else ctx.lineTo(v.x, v.y); });
      ctx.stroke();
      ctx.restore();
    }

    // freehand: a ring on the node the stroke would merge with, at the mouse
    if (tool === "freehand" && cursor) {
      const ink = drag.current?.kind === "ink" ? drag.current.pts : null;
      const m = mergesWith(ink ?? [cursor], inkEnds(), 1 / view.scale);
      const at = ink ? (m.stop === "own" ? ink[0] : m.stop?.at) : m.start?.at;
      if (at) {
        const v = toPx(at);
        ctx.save();
        ctx.strokeStyle = ctx.fillStyle = col("--accent");
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(v.x, v.y, 8, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(v.x, v.y, 2.5, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
    }

    // pen preview
    if (tool === "pen" && pen.current.length) {
      const ns = pen.current;
      const live: CurveNode[] = drag.current?.kind === "pen" || !cursor ? ns : [...ns, { ...(aim?.at ?? cursor) }];
      const pts = flattenNodes(live, false);
      ctx.strokeStyle = col("--accent");
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      pts.forEach((q, i) => { const v = toPx(q); if (i === 0) ctx.moveTo(v.x, v.y); else ctx.lineTo(v.x, v.y); });
      ctx.stroke();
      ctx.lineWidth = 1;
      for (const n of ns) {
        const v = toPx(n);
        for (const h of [n.in, n.out]) {
          if (!h) continue;
          const hv = toPx(h);
          ctx.strokeStyle = "#ff9b54"; ctx.fillStyle = "#ff9b54";
          ctx.beginPath(); ctx.moveTo(v.x, v.y); ctx.lineTo(hv.x, hv.y); ctx.stroke();
          ctx.beginPath(); ctx.arc(hv.x, hv.y, 3, 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = n === ns[0] ? col("--accent") : col("--panel");
        ctx.strokeStyle = col("--accent");
        ctx.fillRect(v.x - 3, v.y - 3, 6, 6); ctx.strokeRect(v.x - 2.5, v.y - 2.5, 5, 5);
      }
    }

    // material-height target (lasers that measure with a red dot): follows the mouse after Measure
    if (ownFocus && picking) {
      const tp = toPx(targetPt());
      const c = "#d81b60";
      ctx.strokeStyle = c; ctx.fillStyle = c; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(tp.x, tp.y, 9, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(tp.x, tp.y, 2.5, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(tp.x + dx * 6, tp.y + dy * 6); ctx.lineTo(tp.x + dx * 14, tp.y + dy * 14); }
      ctx.stroke();
      ctx.font = "11px -apple-system, system-ui, sans-serif";
      ctx.fillText(t("Click to measure here"), tp.x + 13, tp.y - 11);
    }

    // where a click would put the point, and what it's lined up with
    if (aim && (aim.close || aim.x || aim.y || aim.grid)) {
      const v = toPx(aim.at);
      ctx.save();
      ctx.strokeStyle = ctx.fillStyle = col("--accent");
      ctx.lineWidth = 2;
      if (aim.close) {
        ctx.beginPath(); ctx.arc(v.x, v.y, 8, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(v.x, v.y, 2.5, 0, Math.PI * 2); ctx.fill();
      } else ctx.strokeRect(v.x - 4, v.y - 4, 8, 8);
      const label = aimLabel(aim);
      if (label) {
        ctx.font = "11px ui-sans-serif, system-ui";
        const w = ctx.measureText(label).width + 12;
        // beside the point, on its other side at the canvas's edge
        const x = v.x + 14 + w > size.w ? v.x - 14 - w : v.x + 14, y = v.y + 32 > size.h ? v.y - 32 : v.y + 12;
        ctx.fillStyle = col("--panel"); ctx.globalAlpha = 0.92; ctx.fillRect(x, y, w, 20);
        ctx.globalAlpha = 1; ctx.lineWidth = 1; ctx.strokeStyle = col("--line"); ctx.strokeRect(x + 0.5, y + 0.5, w - 1, 19);
        ctx.fillStyle = col("--text"); ctx.fillText(label, x + 6, y + 14);
      }
      ctx.restore();
    }

    // Print & Cut: which mark is 1 and which is 2
    const marks = printCut ? marksOf(doc) : null;
    if (marks)
      [marks.p1, marks.p2].forEach((m, i) => {
        const p = toPx(m);
        ctx.fillStyle = "#1f6fd6"; ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(p.x + 16, p.y - 16, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = "#ffffff"; ctx.font = "bold 11px -apple-system, system-ui, sans-serif"; ctx.textAlign = "center";
        ctx.fillText(String(i + 1), p.x + 16, p.y - 12);
        ctx.textAlign = "left";
      });

    // …and where they were found on the bed, until the design is lined up with them
    const run = printCut ? runFor(doc, printRun) : null;
    if (run && !run.aligned)
      [run.m1, run.m2].forEach((m, i) => {
        if (!m) return;
        const p = toPx(m), r = Math.max(9, 4.5 * view.scale);
        ctx.strokeStyle = "#1fa34a"; ctx.fillStyle = "#1fa34a"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(p.x, p.y, 1.5, 0, Math.PI * 2); ctx.fill();
        ctx.font = "bold 13px -apple-system, system-ui, sans-serif";
        ctx.fillText(String(i + 1), p.x + r * 0.75 + 3, p.y + r * 0.75 + 11);
      });
    if (markPicking && cursor) {
      const tp = toPx(cursor);
      ctx.fillStyle = "#1fa34a"; ctx.font = "11px -apple-system, system-ui, sans-serif";
      ctx.fillText(markPicking === 1 ? t("Click mark 1") : t("Click mark 2"), tp.x + 14, tp.y - 12);
    }

    // head-camera spot (follows the mouse after "Look at a spot")
    if (looking && cursor) {
      const tp = toPx(cursor);
      ctx.strokeStyle = "#00a0c8"; ctx.fillStyle = "#00a0c8"; ctx.lineWidth = 1.5;
      ctx.strokeRect(tp.x - 10, tp.y - 10, 20, 20);
      ctx.beginPath(); ctx.arc(tp.x, tp.y, 2.5, 0, Math.PI * 2); ctx.fill();
      ctx.font = "11px -apple-system, system-ui, sans-serif";
      ctx.fillText(t("Click to look here"), tp.x + 14, tp.y - 12);
    }

    // job origin: the point of the design that lands on the head or the user origin (Start From)
    if (origin) {
      const p = toPx(origin);
      ctx.fillStyle = "#1fa34a"; ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.5;
      ctx.fillRect(p.x - 5, p.y - 5, 10, 10);
      ctx.strokeRect(p.x - 5, p.y - 5, 10, 10);
    }

    // laser head (bed positions: not on a rotary's surface)
    if (connected && headHere && !onRotary && status?.hasPos) {
      const p = toPx(headOnDesign(status, origin, machine, getState()));
      ctx.strokeStyle = "#ff3d1a"; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(p.x - 12, p.y); ctx.lineTo(p.x + 12, p.y); ctx.moveTo(p.x, p.y - 12); ctx.lineTo(p.x, p.y + 12); ctx.stroke();
    }
    if (contourReview) {
      const mark = (i: number, active: boolean) => {
        const p = toPx(locations[i].point);
        if (p.x < -32 || p.y < -32 || p.x > size.w + 32 || p.y > size.h + 32) return;
        ctx.save();
        ctx.beginPath(); ctx.arc(p.x, p.y, active ? 7 : 4, 0, Math.PI * 2);
        ctx.strokeStyle = "#202020"; ctx.lineWidth = 4; ctx.stroke();
        ctx.strokeStyle = active ? "#ff5b29" : "#ffb52e"; ctx.lineWidth = 2; ctx.stroke();
        if (active) {
          ctx.beginPath(); ctx.moveTo(p.x + 25, p.y - 25); ctx.lineTo(p.x + 8, p.y - 8);
          ctx.moveTo(p.x + 9, p.y - 17); ctx.lineTo(p.x + 8, p.y - 8); ctx.lineTo(p.x + 17, p.y - 9);
          ctx.lineJoin = "round"; ctx.lineCap = "round";
          ctx.strokeStyle = "#202020"; ctx.lineWidth = 5; ctx.stroke();
          ctx.strokeStyle = "#ff5b29"; ctx.lineWidth = 2.5; ctx.stroke();
        }
        ctx.restore();
      };
      locations.forEach((_, i) => { if (i !== reviewIndex) mark(i, false); });
      if (locations[reviewIndex]) mark(reviewIndex, true);
    }
  });

  // ------------------------------------------------------------ events
  /** the material-height target, design mm (middle of the bed until moved) */
  const targetPt = (): Pt => heightTarget ?? { x: bedW / 2, y: bedH / 2 };
  /** The corners of the selected shape with room on screen for a handle (one shape; a group is one object). */
  const roundable = (): Corner[] => {
    if (tool !== "select" || packed || sel.length !== 1 || getState().textEditId) return [];
    const it = doc.items.find((i) => i.id === sel[0]);
    if (it?.kind !== "vector" || unitOf(it, inGroup) || !pickable(it)) return [];
    const roomy = (c: Corner) => (c.max / c.tanHalf) * view.scale >= 24;
    // being moved: the corners it had before, shifted, instead of finding them again at every step
    const d = drag.current, was = d?.kind === "move" ? d.before.items.find((i) => i.id === it.id) : undefined;
    if (was?.kind === "vector" && was !== it) {
      const a = itemBox(was), b = itemBox(it), dx = b.minX - a.minX, dy = b.minY - a.minY;
      return cornersOf(was).filter(roomy).map((c) => ({ ...c, at: { x: c.at.x + dx, y: c.at.y + dy } }));
    }
    return cornersOf(it).filter(roomy);
  };
  const cornerAt = (p: Pt): Corner | null => {
    let best: Corner | null = null, near = 8 / view.scale;
    for (const c of roundable()) {
      const h = handleOf(c, CORNER_GAP / view.scale), d = Math.hypot(h.x - p.x, h.y - p.y);
      if (d < near) { best = c; near = d; }
    }
    return best;
  };
  const handleAt = (px: Pt): number => {
    if (packed || !selectionBox) return -1;
    const c = toPx(selectionBox.center);
    return frameHit(selectionBox, view.scale, { x: px.x - c.x, y: px.y - c.y });
  };

  // ---- snapping
  // grid snap: whole mm, or sixteenths of an inch
  const snapTo = (v: number) => {
    const pitch = getPrefs().snapStep || snapPitch(getState().units);
    return Math.round(v / pitch) * pitch;
  };
  const snapTargets = (exclude: Set<string>, centerGrip = false) => {
    const area = (w: number): SnapLines["x"] => [{ at: 0, what: "area" }, { at: w / 2, what: "area" }, { at: w, what: "area" }];
    const xs = area(bedW), ys = area(bedH);
    // the page's guidelines (one being dragged doesn't stick to the others)
    if (drag.current?.kind !== "guide") for (const g of guidesOf(getState().doc)) (g.axis === "x" ? xs : ys).push({ at: g.at, what: "guide" });
    if (getState().snapObjects)
      for (const it of getState().doc.items) {
        if (exclude.has(it.id) || !shown(it)) continue;
        const b = itemBox(it);
        const center = centerGrip && it.kind === "vector" && frameAngle(it) ? selectionFrame([it])?.center : null;
        xs.push({ at: b.minX, what: "edge" }, { at: center?.x ?? (b.minX + b.maxX) / 2, what: "center" }, { at: b.maxX, what: "edge" });
        ys.push({ at: b.minY, what: "edge" }, { at: center?.y ?? (b.minY + b.maxY) / 2, what: "center" }, { at: b.maxY, what: "edge" });
      }
    return { xs, ys };
  };
  /** Free dragging offers the three extents of the box. Dragging the center
   *  grip offers only its own coordinate, including for grid snapping. */
  const snapBox = (b: BBox | Pt, dx: number, dy: number, exclude: Set<string>, off: boolean, lock: "x" | "y" | null) => {
    guides.current = [];
    if (off) return { dx: lock === "x" ? 0 : dx, dy: lock === "y" ? 0 : dy };
    const { xs, ys } = snapTargets(exclude, "x" in b);
    const adjust = (axis: "x" | "y", delta: number, lines: SnapLines["x"]) => {
      if (axis === lock) return 0;
      const snapped = snapDragAxis(b, axis, delta, lines, 7 / view.scale, getState().snapGrid ? snapTo : null);
      if (snapped.line) guides.current.push({ axis, at: snapped.line.at });
      return snapped.delta;
    };
    return { dx: adjust("x", dx, xs), dy: adjust("y", dy, ys) };
  };
  const snapped = (p: Pt, off: boolean, exclude: Set<string> = new Set(), moving?: { paths: Path[]; keys: Set<string> }): Snapped => {
    if (off) return { at: p, x: null, y: null, grid: false };
    const { xs, ys } = snapTargets(exclude);
    const tol = 7 / view.scale;
    // the outlines' own end points and midpoints, of the objects the point is on or beside
    const near = !getState().snapObjects ? [] : getState().doc.items.flatMap((it) => {
      if (it.kind !== "vector" || exclude.has(it.id) || !shown(it)) return [];
      const b = itemBox(it);
      return p.x > b.minX - tol && p.x < b.maxX + tol && p.y > b.minY - tol && p.y < b.maxY + tol ? [it.paths] : [];
    });
    const point = nearestSpot(p, near.map(spotsOf), tol);
    let edge: ReturnType<typeof nearestEdge> = null;
    if (!point && (moving || tool === "line" || tool === "pen")) {
      let best = tol;
      const consider = (paths: Path[], skip?: (pi: number, ni: number) => boolean) => {
        const hit = nearestEdge(p, paths, best, skip);
        if (hit) {
          edge = hit;
          best = Math.hypot(hit.x - p.x, hit.y - p.y);
        }
      };
      for (const paths of near) consider(paths);
      if (moving && getState().snapObjects) consider(moving.paths, (pi, ni) => moving.keys.has(nodeKey(pi, ni)));
    }
    return snapPoint(p, { x: xs, y: ys }, tol, getState().snapGrid ? snapTo : null, point ?? edge);
  };
  /** The dashed lines that show what a point is lined up with */
  const linesOf = (s: Snapped): Guide[] => [...(s.x ? [{ axis: "x" as const, at: s.x.at }] : []), ...(s.y ? [{ axis: "y" as const, at: s.y.at }] : [])];
  const snapPt = (p: Pt, off: boolean, exclude?: Set<string>, moving?: Parameters<typeof snapped>[3]): Pt => {
    const s = snapped(p, off, exclude, moving);
    guides.current = linesOf(s);
    return s.at;
  };
  /** With a drawing tool: where a click at the mouse would put a point (while dragging, where the shape's corner is),
   *  and whether it would close the outline. Shown before the click, worked out as the click does (PiLight#204). */
  const aimAt = (): (Snapped & { close: boolean }) | null => {
    const k = drag.current?.kind;
    if (!cursor || spaceDown.current || tangentPick || looking || markPicking || (ownFocus && picking)) return null;
    if (!["line", "pen", "measure", "shape", "rect", "ellipse", "polygon", "star"].includes(tool)) return null;
    // (Shift while dragging makes a square or a straight line: its corner isn't at the mouse)
    if (k && ((k !== "create" && k !== "measure") || shiftDown.current)) return null;
    const first = tool === "line" ? closesAt(polyline.current, cursor, 8 / view.scale) : tool === "pen" ? closesAt(pen.current, cursor, 8 / view.scale) : null;
    if (first) return { at: { x: first.x, y: first.y }, x: null, y: null, grid: false, close: true };
    return { ...snapped(cursor, altDown.current), close: false };
  };

  /** The guideline under the mouse, or the ruler to drag a new one from. Objects, and a selection's box, come first. */
  const guideAt = (p: Pt): { axis: "x" | "y"; i: number | null } | null => {
    if (tool !== "select" || packed || getState().tangentPick || looking || markPicking || (ownFocus && picking)) return null;
    const i = guideNear(doc, p, 4 / view.scale);
    const ruler = i == null ? rulerAt(toPx(p), toPx({ x: 0, y: 0 }), toPx({ x: bedW, y: bedH })) : null;
    if (i == null && !ruler) return null;
    if (handleAt(toPx(p)) >= 0 || pickAt(p)) return null;
    if (selectionBox && insideFrame(selectionBox, p)) return null;
    return i != null ? { axis: guidesOf(doc)[i].axis, i } : { axis: ruler!, i: null };
  };

  // nodes and lines under the mouse: of the shape being edited, or of another one (right-click)
  const nodesIn = (it: VectorItem | undefined) => (it === editItem ? editNodes : it ? it.paths.map(nodesOf) : []);
  const nodeAt = (p: Pt, of = editItem): string | null => {
    const tol = 7 / view.scale;
    let best: { k: string; d: number } | null = null;
    nodesIn(of).forEach((ns, pi) =>
      ns.forEach((q, ki) => {
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d < tol && (!best || d < best.d)) best = { k: nodeKey(pi, ki), d };
      }),
    );
    return (best as { k: string } | null)?.k ?? null;
  };
  const handleHit = (p: Pt) => {
    const tol = 6 / view.scale;
    return visibleHandles().find((h) => Math.hypot(h.at.x - p.x, h.at.y - p.y) < tol) ?? null;
  };
  const segmentAt = (p: Pt, of = editItem): { pi: number; seg: number; t: number } | null => {
    if (!of) return null;
    const tol = 6 / view.scale;
    let best: { pi: number; seg: number; t: number; d: number } | null = null;
    nodesIn(of).forEach((ns, pi) => {
      const segs = of.paths[pi].closed ? ns.length : ns.length - 1;
      for (let i = 0; i < segs; i++) {
        const r = closestOnSegment(ns, i, p);
        if (r.d < tol && (!best || r.d < best.d)) best = { pi, seg: i, t: r.t, d: r.d };
      }
    });
    return best;
  };

  /** Right-click while editing nodes: the node or line under the mouse is selected and gets the menu. Another shape
   *  becomes the one being edited. False: nothing here to edit. */
  const nodeMenuAt = (p: Pt): boolean => {
    const own = editItem && (nodeAt(p) || segmentAt(p) || pickAt(p, (it) => it.id === editItem.id));
    const hit = own ? editItem : pickAt(p);
    if (hit && hit.kind !== "vector") return false;
    if (hit && unitOf(hit, inGroup)) return false; // a group: its own menu, with Enter Group
    const it = (hit as VectorItem | undefined) ?? editItem;
    if (!it) return false;
    const moved = it.id !== editItem?.id;
    const had = moved ? [] : nodeSel;
    const k = nodeAt(p, it);
    const sg = k ? null : segmentAt(p, it);
    const under = k ? [k] : sg ? [nodeKey(sg.pi, sg.seg), nodeKey(sg.pi, (sg.seg + 1) % nodesOf(it.paths[sg.pi]).length)] : [];
    // what's already selected stays so when the click is on part of it
    const keys = under.every((x) => had.includes(x)) ? had : under;
    if (moved) keepNodes.current = true;
    setState({ selection: [it.id], nodeSel: keys });
    showNodeMenu(sg).catch(() => {});
    return true;
  };

  const onNodeDown = (e: React.PointerEvent, p: Pt) => {
    if (rounding && !nodeAt(p) && !segmentAt(p)) {
      const hit = pickAt(p, it => it.kind === "vector" && !unitOf(it, inGroup));
      if (hit?.kind === "vector" && hit.id !== editItem?.id) {
        const key = nodeAt(p, hit);
        keepNodes.current = true;
        setState({ selection: [hit.id], nodeSel: key ? [key] : [] });
        return;
      }
    }
    // A group has no editable nodes at this level. Pick it as a unit so
    // the footer and context menu can show how to get to its members.
    if (!editItem) {
      const hit = pickAt(p, (it) => it.kind === "vector");
      setState({ selection: hit ? withGroups([hit.id]) : [], nodeSel: [] });
      return;
    }
    // Delete nodes and Scissors: one click each; a click on another shape moves on to that one
    if (!rounding && (tool === "nodeDelete" || tool === "nodeCut")) {
      const k = tool === "nodeDelete" ? nodeAt(p) : null;
      const sg = tool === "nodeCut" ? segmentAt(p) : null;
      if (k) return deleteNodeAt(k);
      if (sg) return cutSegmentAt(sg.pi, sg.seg);
      const other = pickAt(p, (it) => it.kind === "vector" && it.id !== editItem.id);
      if (other) setState({ selection: withGroups([other.id]), nodeSel: [] });
      return;
    }
    const h = rounding ? null : handleHit(p);
    if (h) {
      drag.current = { kind: "handleMove", before: doc, id: editItem.id, pi: h.pi, ki: h.ki, which: h.which, moved: false };
      return;
    }
    const k = nodeAt(p);
    if (k) {
      let keys = nodeSel;
      if (e.shiftKey) keys = nodeSel.includes(k) ? nodeSel.filter((x) => x !== k) : [...nodeSel, k];
      else if (rounding || !nodeSel.includes(k)) keys = [k];
      setState({ nodeSel: keys });
      if (rounding) return;
      const [pi, ki] = parseKey(k);
      drag.current = { kind: "nodeMove", start: p, before: doc, id: editItem.id, keys, moved: false, anchor: editNodes[pi][ki] };
      return;
    }
    const onLine = segmentAt(p);
    // Add nodes: a click on a line adds one; nodes and handles can still be dragged, to place it
    if (!rounding && tool === "nodeAdd" && onLine) return insertNodeAt(onLine.pi, onLine.seg, onLine.t);
    // a click on a line selects its two nodes; dragging it bends it
    if (onLine) {
      const ends = [nodeKey(onLine.pi, onLine.seg), nodeKey(onLine.pi, (onLine.seg + 1) % editNodes[onLine.pi].length)];
      setState({ nodeSel: e.shiftKey ? [...new Set([...nodeSel, ...ends])] : ends });
      if (rounding) return;
      drag.current = { kind: "bend", start: p, before: doc, id: editItem.id, ...onLine, moved: false };
      return;
    }
    const other = pickAt(p, (it) => it.kind === "vector" && it.id !== editItem.id);
    // a click there moves on to that shape; a drag picks this one's nodes, inside a filled shape too (PiLight#205)
    drag.current = { kind: "nodeMarquee", start: p, cur: p, add: e.shiftKey, other: other?.id };
  };

  /** Rebuild one item's paths from edited nodes during a live drag. */
  const previewNodes = (before: Doc, id: string, edit: (pi: number, ns: ReturnType<typeof nodesOf>) => ReturnType<typeof nodesOf>) => {
    preview({
      ...before,
      items: before.items.map((it) => {
        if (it.id !== id || it.kind !== "vector") return it;
        const { shape: _s, text: _t, ...rest } = it;
        return { ...rest, paths: it.paths.map((path, pi) => fromNodes(edit(pi, nodesOf(path)), path.closed)) };
      }),
    });
  };

  const previewTransform = (before: Doc, id: string, keys: string[], map: (q: Pt) => Pt, turn = 0) => {
    preview({
      ...before,
      items: before.items.map(it => it.id === id && it.kind === "vector" ? transformNodes(it, keys, map, turn) : it),
    });
  };

  const startFrameDrag = (p: Pt) => {
    if (!selectionBox) return false;
    const h = handleAt(toPx(p));
    if (h < 0) return false;
    const { center, nodeKeys } = selectionBox;
    const ids = nodeKeys ? [sel[0]] : sel;
    if (h === MOVE_CENTER) {
      drag.current = { kind: "move", start: p, before: doc, ids, moved: false, center, nodeKeys };
    } else if (h === TURN) {
      drag.current = { kind: "rotate", frame: selectionBox, center, rawDeg: 0, a0: Math.atan2(p.y - center.y, p.x - center.x), before: doc, ids, deg: 0 };
    } else {
      const its = nodeKeys && editItem ? [editItem] : doc.items.filter(i => picked.has(i.id));
      drag.current = { kind: "scale", handle: h, start: p, moved: false, before: doc, frame: selectionBox, ids, anchor: anchorOf(its) ?? DEFAULT_ANCHOR };
    }
    return true;
  };

  const onDown = (e: React.PointerEvent) => {
    if (e.button === 2) return; // right button: the context menu handles it
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const p = toMm(e);
    if (e.button === 1 || tool === "pan" || spaceDown.current) {
      drag.current = { kind: "pan", sx: e.clientX, sy: e.clientY, ox: view.ox, oy: view.oy };
      return;
    }
    if (rounding) return onNodeDown(e, p);
    // head camera: a click sends the head there for a close-up
    if (looking) {
      setState((s) => ({ headCam: { ...s.headCam, picking: false } }));
      cam.headCamLookAt({ x: Math.max(0, Math.min(bedW, p.x)), y: Math.max(0, Math.min(bedH, p.y)) }).catch((err: unknown) => toastMsg(String(err), "error"));
      return;
    }
    // Print & Cut: a click on a printed mark in the photo
    if (markPicking) return markClicked(p);
    // measuring: a click measures where the target is (under the mouse), then the target goes away
    if (ownFocus && picking) {
      setState({ heightTarget: { x: Math.max(0, Math.min(bedW, p.x)), y: Math.max(0, Math.min(bedH, p.y)) }, heightPicking: false });
      measureMaterial();
      return;
    }
    // Tools ▸ Tangent Circles: a click on an offered circle adds it (Shift keeps the rest on offer); a click
    // elsewhere leaves the offers up
    if (getState().tangentPick) {
      const c = tangentAt(p, 8 / view.scale);
      if (c) addTangentCircle(c, e.shiftKey);
      force((n) => n + 1);
      return;
    }
    if (tool === "measure") {
      const a = snapPt(p, e.altKey);
      measure.current = { a, b: a };
      drag.current = { kind: "measure" };
      force((n) => n + 1);
      return;
    }
    if (tool === "line") {
      const pts = polyline.current;
      if (closesAt(pts, p, 8 / view.scale)) return finishLine(true);
      pts.push(snapPt(p, e.altKey));
      force((n) => n + 1);
      return;
    }
    if (nodeTool) {
      // Shift-click must still toggle a node directly under the center target.
      if (selectionBox?.nodeKeys && !(e.shiftKey && nodeAt(p)) && !(e.altKey && handleHit(p)) && startFrameDrag(p)) return;
      return onNodeDown(e, p);
    }
    if (tool === "eraser") {
      drag.current = { kind: "erase", pts: [p] };
      showWipe();
      force((n) => n + 1);
      return;
    }
    if (tool === "freehand") {
      drag.current = { kind: "ink", pts: [p] };
      return;
    }
    if (tool === "pen") {
      const ns = pen.current;
      if (closesAt(ns, p, 8 / view.scale)) return finishPen(true);
      const sp = snapPt(p, e.altKey);
      ns.push({ x: sp.x, y: sp.y });
      drag.current = { kind: "pen", idx: ns.length - 1 };
      force((n) => n + 1);
      return;
    }
    if (tool === "text") {
      // place it, then type straight into it
      setState({ tool: "select" });
      addText(p.x, p.y).then((id) => id && setState({ selection: [id], textEditId: id }));
      return;
    }
    if (tool !== "select") {
      const sp = snapPt(p, e.altKey);
      drag.current = { kind: "create", start: sp, cur: sp, square: e.shiftKey };
      return;
    }
    if (startFrameDrag(p)) return;
    const corner = e.shiftKey ? null : cornerAt(p);
    if (corner) {
      const at = handleOf(corner, CORNER_GAP / view.scale);
      drag.current = { kind: "corner", before: doc, it: doc.items.find((i) => i.id === sel[0]) as VectorItem, corner, at, last: p, r: corner.r, moved: false };
      force((n) => n + 1);
      return;
    }
    const line = e.shiftKey ? null : guideAt(p); // (Shift adds to the selection: a box can start anywhere)
    if (line) {
      drag.current = { kind: "guide", ...line, at: line.i == null ? null : guidesOf(doc)[line.i].at, sx: e.clientX, sy: e.clientY, moved: false };
      return;
    }
    const hit = pickAt(p);
    if (hit) {
      let ids = sel;
      // a click outside the group being edited leaves it (for the group round it, if that's where the click was)
      const path = pathTo(doc.items, inGroup);
      const level = levelOf(doc.items, e.shiftKey ? [...sel, hit.id] : [hit.id], path);
      const unit = withGroups([hit.id], doc.items, level);
      if (e.shiftKey) ids = sel.includes(hit.id) ? sel.filter((i) => !unit.includes(i)) : [...new Set([...withGroups(sel, doc.items, level), ...unit])];
      else if (!sel.includes(hit.id)) ids = unit;
      setState({ inGroup: level, selection: ids, activeLayerId: hit.layerId });
      if (packed) return;
      // several selected, as after Ungroup: dragging moves them all, a plain click picks the one clicked (issue 85)
      const pick = !e.shiftKey && sel.includes(hit.id) && unit.length < sel.length ? unit : undefined;
      drag.current = { kind: "move", start: p, before: doc, ids, moved: false, pick };
    } else {
      // nothing near: inside the current selection's box still drags the selection
      if (!e.shiftKey && !packed && selectionBox && insideFrame(selectionBox, p)) {
        drag.current = { kind: "move", start: p, before: doc, ids: sel, moved: false };
        return;
      }
      drag.current = { kind: "marquee", start: p, cur: p, add: e.shiftKey };
      if (!e.shiftKey) setState({ selection: [] });
    }
  };

  const onMove = (e: React.PointerEvent) => {
    const p = toMm(e);
    setCursor(p);
    mouse.current = { clientX: e.clientX, clientY: e.clientY };
    altDown.current = e.altKey;
    shiftDown.current = e.shiftKey;
    if (ownFocus && getState().heightPicking) {
      setState({ heightTarget: { x: Math.max(0, Math.min(bedW, p.x)), y: Math.max(0, Math.min(bedH, p.y)) } });
    }
    const d = drag.current;
    if (!d) return;
    if (d.kind === "pan") {
      userZoomed.current = true; // a resize of the panel leaves it where it was moved to
      setView((v) => ({ ...v, ox: d.ox + e.clientX - d.sx, oy: d.oy + e.clientY - d.sy }));
    } else if (d.kind === "guide") {
      if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4) return; // a click, not a drag
      d.moved = true;
      // off the work area it goes away
      const max = d.axis === "x" ? bedW : bedH, on = p[d.axis] >= 0 && p[d.axis] <= max;
      d.at = on ? Math.max(0, Math.min(max, snapPt(p, e.altKey)[d.axis])) : null;
      guides.current = guides.current.filter((g) => g.axis === d.axis);
      force((n) => n + 1);
    } else if (d.kind === "measure" && measure.current) {
      let b = snapPt(p, e.altKey);
      // Shift: straight across, up or at 45°
      if (e.shiftKey) {
        const a = measure.current.a, dx = b.x - a.x, dy = b.y - a.y;
        const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), r = Math.hypot(dx, dy);
        b = { x: a.x + r * Math.cos(ang), y: a.y + r * Math.sin(ang) };
      }
      measure.current = { ...measure.current, b };
    } else if (d.kind === "move") {
      let dx = p.x - d.start.x, dy = p.y - d.start.y;
      if ((d.pick || d.center) && !d.moved && Math.hypot(dx, dy) * view.scale < 4) return; // a click, not a drag
      const locked = e.shiftKey ? (Math.abs(dx) > Math.abs(dy) ? "y" : "x") : null;
      d.moved = true;
      const ids = new Set(d.ids);
      const b0 = d.center ?? unionBox(d.before.items.filter(it => ids.has(it.id)));
      if (b0) ({ dx, dy } = snapBox(b0, dx, dy, ids, e.altKey, locked));
      if (d.nodeKeys) {
        previewTransform(d.before, d.ids[0], d.nodeKeys, q => ({ x: q.x + dx, y: q.y + dy }));
        return;
      }
      preview({ ...d.before, items: d.before.items.map((it) => {
        if (!ids.has(it.id)) return it;
        const to = translate(it, dx, dy);
        if (it.kind === "vector" && to.kind === "vector") movedFrom(to.paths, it.paths, dx, dy);
        return to;
      }) });
    } else if (d.kind === "corner") {
      // in whole tenths of a mm (hundredths of an inch), finer with Alt
      const step = (radiusUnits === "in" ? 0.254 : 0.1) / (e.altKey ? 10 : 1);
      // on a wide corner a little movement is a lot of radius: Alt also slows the handle down
      const slow = e.altKey ? 0.1 : 1;
      d.at = { x: d.at.x + (p.x - d.last.x) * slow, y: d.at.y + (p.y - d.last.y) * slow };
      d.last = p;
      const r = radiusAt(d.corner, d.at, CORNER_GAP / view.scale);
      d.r = r >= d.corner.max ? r : Math.min(d.corner.max, Math.round(r / step) * step);
      d.moved ||= Math.abs(d.r - d.corner.r) > 1e-6;
      if (d.moved) preview({ ...d.before, items: d.before.items.map((it) => (it.id === d.it.id ? roundCorner(d.it, d.corner, d.r) : it)) });
      force((n) => n + 1);
    } else if (d.kind === "scale") {
      // the toolbar's closed lock keeps the proportions, and so does Shift with it open (resizeBy, anchor.ts)
      const { sx, sy, ox, oy } = resizeBy(d.frame.box, d.handle, d.anchor,
        turnPoint(p, -d.frame.angle), e.shiftKey || loadSizeLock(), turnPoint(d.start, -d.frame.angle));
      if (sx === 1 && sy === 1) {
        if (d.moved) preview(d.before);
        d.moved = false;
        return;
      }
      d.moved = true;
      if (d.frame.nodeKeys) {
        previewTransform(d.before, d.ids[0], d.frame.nodeKeys, scalePoints(d.frame.angle, ox, oy, sx, sy));
        return;
      }
      const ids = new Set(d.ids);
      preview({ ...d.before, items: d.before.items.map((it) => (ids.has(it.id) ? scaleInFrame(it, d.frame.angle, ox, oy, sx, sy) : it)) });
    } else if (d.kind === "erase") {
      const all = e.nativeEvent.getCoalescedEvents?.() ?? [];
      // Shift: straight from where it started
      if (e.shiftKey) d.pts = [d.pts[0], p];
      else for (const ev of all.length ? all : [e.nativeEvent]) d.pts.push(toMm(ev));
      showWipe();
      force((k) => k + 1);
    } else if (d.kind === "ink") {
      // every position the mouse went through, not just the last one before this frame
      const all = e.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const ev of all.length ? all : [e.nativeEvent]) d.pts.push(toMm(ev));
      force((k) => k + 1);
    } else if (d.kind === "pen") {
      // dragging pulls out symmetric handles → a smooth curve node
      const n = pen.current[d.idx];
      if (n && Math.hypot(p.x - n.x, p.y - n.y) * view.scale > 3) {
        n.out = { x: p.x, y: p.y };
        n.in = { x: 2 * n.x - p.x, y: 2 * n.y - p.y };
        n.smooth = true;
      }
      force((k) => k + 1);
    } else if (d.kind === "nodeMove") {
      d.moved = true;
      // snap the grabbed node; the rest of the selection (and all handles) follow
      const keys = new Set(d.keys);
      const original = d.before.items.find((it) => it.id === d.id);
      const moving = original?.kind === "vector" ? { paths: original.paths, keys } : undefined;
      const target = snapPt({ x: d.anchor.x + p.x - d.start.x, y: d.anchor.y + p.y - d.start.y }, e.altKey, new Set([d.id]), moving);
      const dx = target.x - d.anchor.x, dy = target.y - d.anchor.y;
      previewTransform(d.before, d.id, d.keys, q => ({ x: q.x + dx, y: q.y + dy }));
    } else if (d.kind === "bend") {
      const by = { x: p.x - d.start.x, y: p.y - d.start.y };
      if (!d.moved && Math.hypot(by.x, by.y) * view.scale < 4) return; // a click, not a drag
      d.moved = true;
      previewNodes(d.before, d.id, (pi, ns) => (pi === d.pi ? bendSegment(ns, d.seg, d.t, by) : ns));
    } else if (d.kind === "handleMove") {
      d.moved = true;
      const to = p;
      previewNodes(d.before, d.id, (pi, ns) => (pi === d.pi ? ns.map((n, ki) => (ki === d.ki ? moveHandle(n, d.which, to, e.altKey) : n)) : ns));
    } else if (d.kind === "nodeMarquee") {
      d.cur = p;
      force((n) => n + 1);
    } else if (d.kind === "rotate") {
      d.rawDeg = continuousTurn(d.a0, Math.atan2(p.y - d.center.y, p.x - d.center.x), d.rawDeg);
      const deg = e.shiftKey ? snapTurn(d.rawDeg, getPrefs().rotationStep) : d.rawDeg;
      d.deg = deg;
      if (deg === 0) { preview(d.before); return; }
      if (d.frame.nodeKeys) {
        previewTransform(d.before, d.ids[0], d.frame.nodeKeys, rotatePoints(d.center, deg), deg);
        return;
      }
      const ids = new Set(d.ids);
      preview({ ...d.before, items: d.before.items.map((it) => (ids.has(it.id) ? rotateAbout(it, d.center.x, d.center.y, deg) : it)) });
    } else if (d.kind === "marquee" || d.kind === "create") {
      d.cur = d.kind === "create" ? snapPt(p, e.altKey) : p;
      if (d.kind === "create") d.square = e.shiftKey;
      force((n) => n + 1);
    }
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    guides.current = [];
    if (!d) return;
    if ((d.kind === "move" && d.moved) || (d.kind === "scale" && d.moved) || (d.kind === "rotate" && d.deg !== 0) || ((d.kind === "nodeMove" || d.kind === "handleMove" || d.kind === "bend" || d.kind === "corner") && d.moved)) pushHistory(d.before);
    if (d.kind === "move" && !d.moved && d.pick) setState({ selection: d.pick });
    if (d.kind === "corner" || d.kind === "rotate" || (d.kind === "move" && d.center)) force((n) => n + 1);
    if (d.kind === "ink") finishInk(d.pts);
    if (d.kind === "erase") finishErase(d.pts);
    if (d.kind === "nodeMarquee" && d.other && Math.hypot(d.cur.x - d.start.x, d.cur.y - d.start.y) * view.scale < 4) {
      setState({ selection: withGroups([d.other]), nodeSel: [] });
    } else if (d.kind === "nodeMarquee" && editItem) {
      const x0 = Math.min(d.start.x, d.cur.x), x1 = Math.max(d.start.x, d.cur.x);
      const y0 = Math.min(d.start.y, d.cur.y), y1 = Math.max(d.start.y, d.cur.y);
      const keys: string[] = [];
      editNodes.forEach((ns, pi) => ns.forEach((q, ki) => { if (q.x >= x0 && q.x <= x1 && q.y >= y0 && q.y <= y1) keys.push(nodeKey(pi, ki)); }));
      setState({ nodeSel: d.add ? [...new Set([...nodeSel, ...keys])] : keys });
      force((n) => n + 1);
    }
    if (d.kind === "marquee") {
      const x0 = Math.min(d.start.x, d.cur.x), x1 = Math.max(d.start.x, d.cur.x);
      const y0 = Math.min(d.start.y, d.cur.y), y1 = Math.max(d.start.y, d.cur.y);
      if (x1 - x0 > 0.5 || y1 - y0 > 0.5) {
        // Preferences ▸ Workspace ▸ Box selection: what's wholly inside the box, or everything it touches
        const touch = boxTouches(d.start, d.cur);
        const modes = new Map(doc.layers.map((l) => [l.id, l.mode]));
        const box = { minX: x0, minY: y0, maxX: x1, maxY: y1 };
        const inside = drawn.items.filter((it) => {
          if (!pickable(it, doc) || outside.has(it.id)) return false;
          if (touch) { const m = modes.get(it.layerId); return touchesBox(it, box, m === "fill" || m === "image"); }
          const b = itemBox(it); return b.minX >= x0 && b.maxX <= x1 && b.minY >= y0 && b.maxY <= y1;
        }).map((i) => i.id);
        const grouped = withGroups(inside);
        setState({ selection: d.add ? [...new Set([...sel, ...grouped])] : grouped });
      }
      force((n) => n + 1);
    }
    if (d.kind === "create") {
      const spec = specFor(tool, d.start, d.cur, sides, d.square);
      if (spec && spec.w > 0.2 && spec.h > 0.2) {
        const names: Record<string, string> = { rect: "Rectangle", ellipse: "Ellipse", polygon: "Polygon", star: "Star" };
        addItems([{ kind: "vector", id: newId(), layerId: layerFor("line"), name: libInfo(spec.type)?.name ?? names[tool] ?? "Shape", paths: shapePaths(spec), shape: spec }]);
        if (getPrefs().selectAfterDraw) setState({ tool: "select" });
      }
      force((n) => n + 1);
    }
  };

  const finishErase = async (pts: Pt[]) => {
    const px = 1 / view.scale;
    rubbed.current.push(pts);
    await eraseAlong(strokePath(pts, px, false)?.pts ?? [pts[0]], eraserPx * px);
    rubbed.current = rubbed.current.filter((x) => x !== pts);
    if (wiped.current?.pts[0] === pts[0]) wiped.current = null;
    force((n) => n + 1);
    showWipe();
  };

  /** What the swipe so far does, as it goes (the user, 2026-12-16): one look at a time, the next as soon as it's there. */
  const showWipe = async () => {
    const d = drag.current;
    // an earlier swipe comes first: this one starts from what it leaves
    if (wiping.current || d?.kind !== "erase" || rubbed.current.length) return;
    wiping.current = true;
    const { pts } = d, n = pts.length, now = getState().doc, px = 1 / view.scale;
    try {
      const r = await erasedItems(now, strokePath(pts.slice(), px, false)?.pts ?? [pts[0]], eraserPx * px);
      if (getState().doc === now) wiped.current = { pts, n, items: r?.items ?? now.items };
    } catch { /* it says so when the mouse is let go */ }
    wiping.current = false;
    force((k) => k + 1);
    if (drag.current === d && (d.pts !== pts || d.pts.length > n)) showWipe();
  };

  /** The line ends a freehand stroke can merge with: on the layer it goes to. */
  const inkEnds = () => {
    const now = getState().doc;
    if (!now.layers.some((l) => l.mode !== "image")) return []; // (its layer isn't made until there's a stroke)
    const layerId = layerFor("line");
    return freeEnds(now.items.filter((i) => pickable(i, now)), layerId);
  };

  /** A freehand stroke → a smooth outline with few nodes. */
  const finishInk = async (ink: Pt[]) => {
    const px = 1 / view.scale;
    // let go near the end of another line (or started there): it becomes part of that line (the user, 2026-12-16)
    const m = mergesWith(ink, inkEnds(), px);
    const stop = m.stop === "own" ? null : m.stop;
    const path = strokePath(pullTo(ink, m.start, stop, px), px, !m.start && !stop);
    if (path) {
      inkDone.current.push(ink);
      const paths = await api.fitCurves([path], 1.5 * px, 60).catch(() => [path]);
      inkDone.current = inkDone.current.filter((x) => x !== ink);
      const doc = getState().doc;
      const joined = m.start || stop ? attach(doc.items, paths?.[0] ?? path, m.start, stop) : null;
      if (joined) commit({ ...doc, items: joined.items }, { selection: [joined.id] });
      else addItems([{ kind: "vector", id: newId(), layerId: layerFor("line"), name: "Freehand", paths: paths?.length ? paths : [path] }]);
      if (getPrefs().selectAfterDraw) setState({ tool: "select" });
    }
    force((n) => n + 1);
  };

  const addLine = (it: VectorItem) => {
    const doc = getState().doc;
    const joined = attachDrawn(doc.items, it.paths[0], inkEnds());
    if (joined) commit({ ...doc, items: joined.items }, { selection: [joined.id] });
    else addItems([it]);
  };

  const finishPen = (closed: boolean) => {
    const ns: CurveNode[] = [];
    for (const n of pen.current) {
      const prev = ns[ns.length - 1];
      if (prev && Math.hypot(prev.x - n.x, prev.y - n.y) < 0.01) { if (n.out) prev.out = n.out; continue; } // double-click duplicates
      ns.push(n);
    }
    pen.current = [];
    if (ns.length >= 2) {
      const path = fromNodes(ns, closed && ns.length >= 3);
      addLine({ kind: "vector", id: newId(), layerId: layerFor("line"), name: closed ? "Curve shape" : "Curve", paths: [path] });
      if (getPrefs().selectAfterDraw) setState({ tool: "select" });
    }
    force((n) => n + 1);
  };

  const finishLine = (closed: boolean) => {
    const pts = polyline.current.filter((p, i, a) => !i || Math.hypot(p.x - a[i - 1].x, p.y - a[i - 1].y) >= 0.01);
    polyline.current = [];
    if (pts.length >= 2) {
      const paths = [{ pts: [...pts], closed }];
      const r = getState().cornerRadius;
      const spec = closed ? pathSpec(paths, r) : null;
      const it: VectorItem = { kind: "vector", id: newId(), layerId: layerFor("line"), name: closed ? "Polygon" : "Line", paths: spec ? shapePaths(spec) : paths, ...(spec ? { shape: spec } : {}) };
      addLine(it);
      if (getPrefs().selectAfterDraw) setState({ tool: "select" });
    }
    force((n) => n + 1);
  };

  const onWheel = (e: React.WheelEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    // Preferences decide whether a plain scroll zooms or pans (the other needs ⌘ / Ctrl);
    // a trackpad pinch always zooms
    const pf = getPrefs();
    // with the eraser in hand, ⌘ / Ctrl + scroll is its size (the user, 2026-12-16); pinching still zooms
    if (tool === "eraser" && (isMac ? e.metaKey : ctrlDown.current && e.ctrlKey)) {
      resizeEraser(Math.exp(-e.deltaY * 0.005 * (pf.invertWheelZoom ? -1 : 1)));
      return;
    }
    const act = wheelAction({ ...e, wheelDeltaY: (e.nativeEvent as { wheelDeltaY?: number }).wheelDeltaY }, pf.wheelMode, pf.invertWheelZoom, e.timeStamp);
    userZoomed.current = true; // a resize of the panel leaves it where it was moved to
    if ("zoom" in act) zoomAbout(act.zoom, mx, my);
    else setView((v) => ({ ...v, ox: v.ox - act.pan[0], oy: v.oy - act.pan[1] }));
  };

  // keyboard
  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT") return;
      if (getState().view !== "design") return;
      // nothing acts on the design behind a dialog (a key meant for one of its fields that missed it)
      if (document.querySelector(".modal-back") || panelsWin()?.document.querySelector(".modal-back")) return;
      if (e.key === " ") { spaceDown.current = true; e.preventDefault(); return; }
      const lb = getPrefs().lightburnKeys;
      // ⌘ / Ctrl keys are the menus' or the app's (App.tsx, lib/shortcuts commandForKey)
      if (e.metaKey || e.ctrlKey) return;
      // LightBurn: Alt + arrow aligns the selected shapes (nodes still nudge); fixed, not in Customize Shortcuts
      const lbAlt = lb && e.altKey && !e.shiftKey && !isNodeTool(getState().tool) && getState().selection.length ? LB_ALT_ARROWS[e.key] : undefined;
      if (lbAlt) { e.preventDefault(); handleMenu(lbAlt.id); return; }
      // single keys and Shift + key: the drawing tools, Center on Work Area, and whatever the user gave one
      // (Preferences ▸ Customize Shortcuts)
      const accel = accelFromEvent(e);
      const st0 = getState();
      const cmdId = accel ? commandForKey(st0.keyMap, new Set(st0.menuItems.map(([i]) => i)), accel, false) : null;
      if (cmdId) { e.preventDefault(); runCommand(cmdId); return; }
      if (getState().tool === "eraser" && (e.key === "[" || e.key === "]")) { e.preventDefault(); resizeEraser(e.key === "]" ? 1.15 : 1 / 1.15); return; }
      const nodeMode = isNodeTool(getState().tool);
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        if (nodeMode) { if (getState().nodeSel.length) deleteNodes(); }
        else deleteSelection();
      }
      if (e.key === "Escape") {
        // Esc finishes a path being drawn and keeps it (as in most drawing apps; the user, 2026-12-08); Undo takes it away
        if (polyline.current.length) { finishLine(false); return; }
        if (drag.current?.kind === "ink") { onUp(); return; }
        // nothing is erased until the mouse is let go
        if (drag.current?.kind === "erase") { drag.current = null; force((n) => n + 1); return; }
        if (pen.current.length) { finishPen(false); return; }
        if (getState().heightPicking && !getState().measuring) { setState({ heightPicking: false }); return; }
        if (getState().markPicking) { setState({ markPicking: 0 }); return; }
        if (getState().headCam.picking) { setState((s) => ({ headCam: { ...s.headCam, picking: false } })); return; }
        if (measure.current) { measure.current = null; force((n) => n + 1); return; }
        if (getState().tangentPick) { stopTangentCircles(); return; }
        if (getState().contourReview) { setState({ contourReview: null }); return; }
        if (nodeMode) setState({ tool: "select", nodeSel: [] });
        // editing inside a group: the first Esc deselects, the next leaves the group
        else if (getState().inGroup && getState().tool === "select" && !getState().selection.length) exitGroup();
        else setState({ selection: [], tool: "select" });
        force((n) => n + 1);
      }
      if (e.key === "Enter" && polyline.current.length) finishLine(false);
      if (e.key === "Enter" && pen.current.length) finishPen(false);
      const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (arrows[e.key] && nodeMode && getState().nodeSel.length) {
        e.preventDefault();
        const st = (getState().units === "in" ? 2.54 : 1) * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
        const [dx, dy] = arrows[e.key];
        nudgeNodes(dx * st, dy * st);
        return;
      }
      if (arrows[e.key] && getState().selection.length) {
        e.preventDefault();
        const st = (getState().units === "in" ? 2.54 : 1) * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
        const [dx, dy] = arrows[e.key];
        const ids = new Set(getState().selection);
        commit({ ...getState().doc, items: getState().doc.items.map((it: Item) => (ids.has(it.id) ? translate(it, dx * st, dy * st) : it)) });
      }
    };
    const ku = (e: KeyboardEvent) => { if (e.key === " ") spaceDown.current = false; };
    const on = (w: Window) => {
      w.addEventListener("keydown", kd);
      w.addEventListener("keyup", ku);
      return () => { w.removeEventListener("keydown", kd); w.removeEventListener("keyup", ku); };
    };
    // the panels' own window too: a key pressed after a click there does what it does here
    const off = [on(window), onPanelsPage(on)];
    return () => off.forEach((f) => f());
  }, []);

  const aim = aimAt();
  const movingCenter = drag.current?.kind === "move" && !!drag.current.center;
  const at = movingCenter ? selectionBox?.center : aim?.at ?? cursor; // the position shown is the one a click gives
  /** "Edge · Center": what the point snaps to. The grid's name only when its steps are far enough apart to see. */
  const aimLabel = (a: NonNullable<typeof aim>): string => {
    if (a.close) return t("Close the shape");
    const name = { edge: t("Object edge"), center: t("Object center"), guide: t("Guideline"), area: t("Work area"), end: t("End point"), mid: t("Midpoint") };
    const on = [...new Set([a.x, a.y].flatMap((l) => (l ? [name[l.what]] : [])))];
    if (a.grid && (getPrefs().snapStep || snapPitch(units)) * view.scale >= 10) on.push(t("Grid"));
    return on.join(" · ");
  };

  const editsPath = sel.length === 1 && shownPaths(doc).has(sel[0]);
  const hotGrip = (tool === "select" || selectionBox?.nodeKeys) && !drag.current && cursor && !spaceDown.current ? handleAt(toPx(cursor)) : -1;
  const showingCenter = movingCenter || hotGrip === MOVE_CENTER;
  const showingTurn = drag.current?.kind === "rotate" || hotGrip === TURN;
  const gripCursor = drag.current?.kind === "rotate" ? "grabbing" : drag.current?.kind === "move" && drag.current.center ? "move"
    : hotGrip === MOVE_CENTER ? "move" : hotGrip === TURN ? "grab"
    : hotGrip >= 0 && selectionBox ? scaleCursor(hotGrip, selectionBox.angle) : null;
  const onCorner = drag.current?.kind === "corner" || (tool === "select" && !gripCursor && !drag.current && !!cursor && !!cornerAt(cursor));
  const onGuide = drag.current?.kind === "guide" ? drag.current : !drag.current && !gripCursor && !onCorner && cursor ? guideAt(cursor) : null;
  const cursorStyle = gripCursor ?? (onGuide ? (onGuide.axis === "x" ? "col-resize" : "row-resize") : onCorner ? "pointer" : (ownFocus && picking) || looking || markPicking ? CROSS_CURSOR : tool === "pan" || spaceDown.current ? "grab" : tool === "select" ? "default" : tool === "eraser" ? "none" : tool === "nodeCut" ? SCISSORS_CURSOR : CROSS_CURSOR);

  return (
    <div className="canvas-wrap" ref={wrap}>
      <canvas
        ref={ref}
        style={{ width: size.w, height: size.h, cursor: cursorStyle }}
        onPointerDown={onDown}
        onContextMenu={(e) => {
          e.preventDefault();
          // while drawing (shapes, line, pen, text) a right-click does nothing
          if (tool !== "select" && !nodeTool && tool !== "measure") return;
          const p = toMm(e);
          if (nodeTool && nodeMenuAt(p)) return;
          const line = guideAt(p);
          if (line && line.i != null) return void showGuideMenu(line.i).catch(() => {});
          const hit = pickAt(p);
          const at = snapPt(p, false); // where Add Guideline puts one
          guides.current = [];
          showCanvasMenu(hit, at).catch(() => {});
        }}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerLeave={() => { mouse.current = null; setCursor(null); }}
        onDoubleClick={(e) => {
          if (rounding) return;
          if (tool === "line") return finishLine(false);
          if (tool === "pen") return finishPen(false);
          const p = toMm(e);
          if (tool === "nodeAdd" || tool === "nodeDelete" || tool === "nodeCut") return;
          if (tool === "node") {
            if (handleAt(toPx(p)) >= 0 || nodeAt(p)) return;
            const sg = segmentAt(p);
            if (sg) insertNodeAt(sg.pi, sg.seg, sg.t);
            return;
          }
          if (tool === "select") {
            // a group: edit inside it, as in Inkscape (the user, 2026-12-18); its middle counts once it's selected
            const on = pickAt(p), at = on && doc.items.find((i) => i.id === on.id);
            const gid = at && unitOf(at, inGroup);
            if (gid) return enterGroup(gid, at.id);
            const within = (its: Item[]) => { const b = unionBox(its); return !!b && p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY; };
            if (!on) {
              if (selectedGroup() && within(doc.items.filter((i) => picked.has(i.id)))) return enterGroup();
              // a double-click well away from the group leaves it
              if (inGroup && !within(doc.items.filter((i) => !outside.has(i.id)))) return exitGroup();
            }
            const hit = pickAt(p, (it) => it.kind === "vector" && !unitOf(it, inGroup));
            // text: type into it where it is; other shapes: edit their nodes
            if (hit?.kind === "vector" && hit.text) setState({ selection: [hit.id], textEditId: hit.id });
            else if (hit) setState({ tool: "node", selection: [hit.id] });
          }
        }}
        onWheel={onWheel}
      />
      {packing && <div className="canvas-busy" role="status"><span className="spinner" />{typeof packing === "number" ? t("Packing page {n}…", { n: packing }) : t("Packing the parts…")}</div>}
      {contourReview && <div className="contour-review" role="region" aria-label={t("Check contours")}>
        <strong>{t("Check contours")}</strong>
        <span>{locations.length ? t("Location {n} of {total}", { n: reviewIndex + 1, total: locations.length }) : t("No marked locations remain.")}</span>
        {locations[reviewIndex] && <small>{locations[reviewIndex].reason === "open" ? t("Open contour") : locations[reviewIndex].reason === "empty" ? t("Contour has no usable length") : t("Closed contour has no area")}</small>}
        <div className="contour-review-buttons">
          <button className="btn small" disabled={!locations.length} onClick={() => goToContour(reviewIndex - 1, contourReview.blockingOnly)}>{t("Previous")}</button>
          <button className="btn small" disabled={!locations.length} onClick={() => goToContour(reviewIndex + 1, contourReview.blockingOnly)}>{t("Next")}</button>
          <button className="btn small" onClick={() => setState({ contourReview: null })}>{t("Close")}</button>
        </div>
      </div>}
      <TextInPlace view={view} />
      {!packed && <TextBadge view={view} />}
      {!packed && <PathBadge view={view} />}
      {!packed && <ShapeBadge view={view} />}
      {!packed && <ImageBadge view={view} />}
      <div className="canvas-foot">
      <PagesBar />
      <button className="canvas-units" title={t("Switch mm / inches")} onClick={() => setUnits(units === "mm" ? "in" : "mm")}>{units}</button>
      <div className="canvas-hud">
        {at ? (units === "in" ? t("X {v}  Y {v2} in", { v: String((at.x / 25.4).toFixed(3)), v2: String((upY(at.y) / 25.4).toFixed(3)) }) : t("X {v}  Y {v2} mm", { v: String(at.x.toFixed(1)), v2: String(upY(at.y).toFixed(1)) })) : "—"}

        {tool === "eraser" && <span> · {t("swipe over shapes to erase them · {size} wide · {key} + scroll = bigger or smaller · Shift = straight · Esc to finish", { size: fmtLenU(eraserPx / view.scale, units), key: isMac ? "⌘" : "Ctrl" })}</span>}
        {groupHint && <strong className="canvas-group-hint" role="status"> · {t("Group selected. To edit nodes, right-click and choose Ungroup or Enter Group.")}</strong>}
        {!groupHint && inGroup && tool === "select" && !showingCenter && !showingTurn && !onCorner && <span> · {t("editing a group · Esc to leave")}</span>}
        {tool === "select" && !showingCenter && !showingTurn && !onCorner && editsPath && <span> · {t("editing a text's path, which isn't engraved · double-click for its nodes · Esc to finish")}</span>}
        {showingCenter && <span> · {t("Drag to align the center · Alt disables snapping")}</span>}
        {showingTurn && <span> · {t("Drag to rotate around the center · Shift = {step}° steps", { step: getPrefs().rotationStep })}</span>}
        {onCorner && <span> · {t("drag inward to round this corner · Alt = fine")}</span>}
        {tool === "freehand" && <span> · {t("press and draw · let go to finish · end on the ring to join or close")}</span>}
        {tool === "pen" && <span> · {t("click = corner · click-drag = smooth curve · click the first node to close · Esc, Enter or double-click to finish")}</span>}
        {tool === "line" && <span> · {t("click to add points · click the first point to close · Esc, Enter or double-click to finish")}</span>}
        {tool === "measure" && <span> · {measure.current ? measureText(measure.current.a, measure.current.b, units) : t("drag between two points")} · {t("snaps to objects and grid (Alt skips) · Shift = straight / 45° · Esc clears")}</span>}
        {!groupHint && nodeTool && tool !== "node" && !editItem && <span> · {t("click a shape to show its nodes")}</span>}
        {tool === "nodeAdd" && editItem && <span> · {t("click a line to add a node · drag nodes to move them · Esc to finish")}</span>}
        {tool === "nodeDelete" && editItem && <span> · {t("click a node to delete it · Esc to finish")}</span>}
        {tool === "nodeCut" && editItem && <span> · {t("click a line between two nodes to cut it out · Esc to finish")}</span>}
        {!groupHint && tool === "node" && !showingCenter && !showingTurn && <span> · {t("drag nodes, handles or lines (Alt = break the smooth pair) · Shift-click / box to select several · double-click a line to add a node · Delete removes · Esc to finish")}</span>}
      </div>
      </div>
      {!doc.items.length && (
        <div className="empty-hint">
          <b>{t("Start a design")}</b>
          <span>{t("Draw with the tools on the left, or File → Import Artwork (SVG, DXF, PDF, AI, PNG, JPG…). You can also drop files here.")}</span>
        </div>
      )}
    </div>
  );
}

function scaleCursor(index: number, angle: number) {
  const axis = (index + 1 + Math.round(angle / 45)) % 4;
  return ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"][(axis + 4) % 4];
}

function drawFrame(ctx: CanvasRenderingContext2D, frame: SelectionFrame, center: Pt, scale: number,
  accent: string, panel: string, interactive: boolean) {
  const { w, h, resize, rotate } = frameControls(frame, scale);
  ctx.save();
  ctx.translate(center.x, center.y);
  ctx.rotate(frame.angle * Math.PI / 180);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 4]);
  ctx.strokeRect(-w, -h, 2 * w, 2 * h);
  ctx.setLineDash([]);
  if (interactive) {
    ctx.fillStyle = panel;
    for (const p of resize) {
      const x = p.x - handleSize / 2, y = p.y - handleSize / 2;
      ctx.fillRect(x, y, handleSize, handleSize);
      ctx.strokeRect(x + 0.5, y + 0.5, handleSize - 1, handleSize - 1);
    }
    // Four double-ended curved arrows outside the scale squares. Screen size stays
    // constant at every zoom; a panel-colored outline separates dark art.
    ctx.lineJoin = ctx.lineCap = "round";
    for (const p of rotate) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(Math.atan2(Math.sign(p.y), Math.sign(p.x)) + Math.PI * 0.75);
      ctx.beginPath();
      ctx.moveTo(-10, 1); ctx.lineTo(-7, 5); ctx.lineTo(-4, 1);
      ctx.moveTo(-7, 5);
      ctx.quadraticCurveTo(-7, -7, 5, -7);
      ctx.moveTo(1, -10); ctx.lineTo(5, -7); ctx.lineTo(1, -4);
      ctx.lineWidth = 4; ctx.strokeStyle = panel; ctx.stroke();
      ctx.lineWidth = 1.8; ctx.strokeStyle = accent; ctx.stroke();
      ctx.restore();
    }
    // The target stays parallel to the bed axes when the object turns.
    ctx.rotate(-frame.angle * Math.PI / 180);
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(0, 0, 6, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-9, 0); ctx.lineTo(9, 0); ctx.moveTo(0, -9); ctx.lineTo(0, 9);
    ctx.stroke();
  }
  ctx.restore();
}

/** Shift-drag makes squares / circles / regular shapes. */
function specFor(tool: string, a: Pt, b: Pt, sides: number, square = false): ShapeSpec | null {
  if (tool === "shape") {
    const lib = libInfo(getState().libShape)!;
    let w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    if (square) w = h = Math.max(w, h);
    const x = b.x < a.x ? a.x - w : a.x, y = b.y < a.y ? a.y - h : a.y;
    return { type: lib.type, x, y, w, h, radius: lib.roundable ? getState().cornerRadius : 0, sides: lib.sides ?? 0, inner: lib.inner ?? 0.5 };
  }
  if (!["rect", "ellipse", "polygon", "star"].includes(tool)) return null;
  let w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
  if (square) w = h = Math.max(w, h);
  const x = b.x < a.x ? a.x - w : a.x, y = b.y < a.y ? a.y - h : a.y;
  const radius = tool === "ellipse" ? 0 : getState().cornerRadius;
  return { type: tool as ShapeType, x, y, w, h, radius, sides: tool === "star" ? Math.max(3, sides - 1) : sides, inner: 0.45 };
}
