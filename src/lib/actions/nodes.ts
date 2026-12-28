import { curvedCorner, curveFillet, trimCurve } from "../curveFillet";
// Node editing: delete, break, join, simplify, smooth, corner radius.
import { fmtLen } from "../units";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { frameFromBox, turnPoint } from "../selectionFrame";
import { addPt, emptyBox, pointInPolygon, radiusCapable, shapePaths, simplifyPts } from "../geom";
import { libInfo } from "../shapeLibrary";
import { autoSmooth, autoSymmetric, cornerArc, invertedCornerArc, cornerCuts, hasHandles, insertAt, mapNode, nodesOf, pathHasCurves, segment, withNodes } from "../bezier";
import { commit, getState, selectedItems, setState, toast } from "../store";
import { t } from "../i18n";
import type { CurveNode, Item, Path, Pt, VectorItem } from "../types";

// ---------------------------------------------------------------- node editing
// Node ops work on Bézier nodes. Plain polylines are treated as corner nodes
// and stay plain polylines unless a handle is added.

export const nodeKey = (pi: number, ki: number) => `${pi}:${ki}`;
export const parseKey = (k: string) => k.split(":").map(Number) as [number, number];

/** Path from nodes: keeps curves when there are handles, else a plain polyline. */
export function fromNodes(nodes: CurveNode[], closed: boolean): Path {
  return nodes.some(hasHandles) ? withNodes(nodes, closed) : { closed, pts: nodes.map((n) => ({ x: n.x, y: n.y })) };
}

// The orientation belongs to this subset of anchors, not the entire shape.
// Keeping it with the path array also restores the axes on undo / redo.
const nodeAxes = new WeakMap<Path[], { keys: string[]; angle: number }>();

function nodeAngle(it: VectorItem, keys: string[]) {
  const axes = nodeAxes.get(it.paths);
  return axes && axes.keys.length === keys.length && axes.keys.every((k, i) => k === keys[i]) ? axes.angle : 0;
}

export function nodeFrame(it: VectorItem, keys: string[]) {
  if (keys.length < 2) return null;
  const angle = nodeAngle(it, keys);
  const box = emptyBox();
  let count = 0;
  for (const key of keys) {
    const [pi, ki] = parseKey(key);
    const path = it.paths[pi];
    const point = path && (path.nodes ?? path.pts)[ki];
    if (!point) continue;
    addPt(box, turnPoint(point, -angle));
    count++;
  }
  if (count < 2 || (box.maxX - box.minX < 1e-9 && box.maxY - box.minY < 1e-9)) return null;
  return { ...frameFromBox([it], box, angle), nodeKeys: keys };
}

/** Apply the same transform to each selected anchor and its two Bézier handles. */
export function transformNodes(it: VectorItem, keys: string[], transform: (p: Pt) => Pt, turn = 0): VectorItem {
  const byPath = keysByPath(keys);
  const paths = it.paths.map((path, pi) => {
    const indices = byPath.get(pi);
    if (!indices) return path;
    const nodes = nodesOf(path);
    for (const i of indices) {
      if (nodes[i]) nodes[i] = mapNode(nodes[i], transform);
    }
    return fromNodes(nodes, path.closed);
  });
  const angle = nodeAngle(it, keys) + turn;
  if (angle) nodeAxes.set(paths, { keys, angle });
  const { shape: _s, text: _t, ...rest } = it;
  return { ...rest, paths };
}

/** Replace an item's paths, turning editable shapes / text into plain paths. */
export function setPaths(id: string, paths: Path[], extra: Partial<import("../store").AppState> = {}) {
  const doc = getState().doc;
  commit(
    {
      ...doc,
      items: doc.items.map((it) => {
        if (it.id !== id || it.kind !== "vector") return it;
        const { shape: _s, text: _t, ...rest } = it;
        return { ...rest, paths };
      }),
    },
    extra,
  );
}

const editTarget = () => {
  const s = getState();
  const it = s.doc.items.find((i) => i.id === s.selection[0]);
  return it?.kind === "vector" ? it : null;
};

/** Group selected node keys by path index (sorted). */
function keysByPath(keys: string[]) {
  const m = new Map<number, number[]>();
  for (const k of keys) {
    const [pi, ki] = parseKey(k);
    const row = m.get(pi);
    if (row) row.push(ki);
    else m.set(pi, [ki]);
  }
  for (const row of m.values()) row.sort((a, b) => a - b);
  return m;
}

/** Apply fn to the nodes of every path that has selected nodes (or all paths). */
function editNodes(fn: (nodes: CurveNode[], sel: Set<number>, p: Path) => Path[] | Path | null, allIfNone = false, extra = {}) {
  const it = editTarget();
  if (!it) return;
  const by = keysByPath(getState().nodeSel);
  const out: Path[] = [];
  it.paths.forEach((p, pi) => {
    const ks = by.get(pi);
    if (!ks && !(allIfNone && by.size === 0)) return out.push(p);
    const r = fn(nodesOf(p), new Set(ks ?? []), p);
    if (r) Array.isArray(r) ? out.push(...r) : out.push(r);
  });
  const kept = out.filter((p) => (p.nodes ?? p.pts).length >= 2);
  if (!kept.length) {
    commit({ ...getState().doc, items: getState().doc.items.filter((i) => i.id !== it.id) }, { selection: [], nodeSel: [] });
    return;
  }
  setPaths(it.id, kept, extra);
}

/** Delete one node, selected or not. */
export function deleteNodeAt(key: string) {
  setState({ nodeSel: [key] });
  deleteNodes();
}

export function deleteNodes() {
  if (!getState().nodeSel.length) return;
  editNodes((nodes, sel, p) => {
    const left = nodes.filter((_, i) => !sel.has(i));
    return fromNodes(left, p.closed && left.length >= 3);
  }, false, { nodeSel: [] });
}

/** Open a closed path at the node, or split an open path in two there. */
export function breakAtNode() {
  if (!getState().nodeSel.length) return toast(t("Select a node to break the path at."));
  editNodes((nodes, sel, p) => {
    const k = Math.min(...sel);
    if (p.closed) {
      const first = { ...nodes[k], in: undefined };
      const last = { ...nodes[k], out: undefined };
      return fromNodes([first, ...nodes.slice(k + 1), ...nodes.slice(0, k), last], false);
    }
    if (k > 0 && k < nodes.length - 1)
      return [fromNodes([...nodes.slice(0, k), { ...nodes[k], out: undefined }], false), fromNodes([{ ...nodes[k], in: undefined }, ...nodes.slice(k + 1)], false)];
    return fromNodes(nodes, false);
  }, false, { nodeSel: [] });
}

/** Close open paths (or open closed ones) that contain a selected node — all paths if none selected. */
export function toggleClosed() {
  editNodes((nodes, _sel, p) => fromNodes(nodes, nodes.length >= 3 ? !p.closed : p.closed), true);
}

export const reverseNodes = (ns: CurveNode[]) => [...ns].reverse().map((n) => ({ ...n, in: n.out, out: n.in }));

/** Join the two selected end nodes of open paths: with a line between them, or into one node halfway. */
export function joinEnds(how: "line" | "node" = "line") {
  const it = editTarget();
  const keys = getState().nodeSel.map(parseKey);
  if (!it || keys.length !== 2) return toast(t("Select exactly two end nodes to join."));
  const [[pa, ka], [pb, kb]] = keys;
  const A = it.paths[pa], B = it.paths[pb];
  const na = nodesOf(A), nb = nodesOf(B);
  const isEnd = (p: Path, n: CurveNode[], k: number) => !p.closed && (k === 0 || k === n.length - 1);
  if (!isEnd(A, na, ka) || !isEnd(B, nb, kb)) return toast(t("Both nodes must be ends of open paths."));
  // the nodes in a row: `a` ends at one picked node and `b` starts at the other (one path: from its end round to its start)
  const same = pa === pb;
  const a = same ? na : ka === 0 ? reverseNodes(na) : na;
  const b = same ? [] : kb === 0 ? nb : reverseNodes(nb);
  const row = [...a, ...b];
  if (same && row.length < (how === "node" ? 4 : 3) && !A.nodes) return toast(t("This line is too short to close."));
  const i = a.length - 1, j = (i + 1) % row.length;
  const end = { ...row[i] }, start = { ...row[j] };
  delete end.out;
  delete start.in;
  row[i] = end;
  row[j] = start;
  if (how === "node") {
    const x = (end.x + start.x) / 2, y = (end.y + start.y) / 2;
    const mv = (h: Pt | undefined, n: CurveNode) => h && { x: h.x + x - n.x, y: h.y + y - n.y };
    row[i] = { x, y, in: mv(end.in, end), out: mv(start.out, start) };
    row.splice(j, 1);
  }
  setPaths(it.id, [...it.paths.filter((_, k) => k !== pa && k !== pb), fromNodes(row, same)], { nodeSel: [] });
}

/** Remove near-collinear nodes. Paths that already have curves are left alone. */
export function simplifyNodes(tol: number) {
  const it = editTarget();
  if (!it) return;
  let before = 0, after = 0, skipped = 0;
  const paths = it.paths.map((p) => {
    if (pathHasCurves(p)) { skipped++; return p; }
    before += p.pts.length;
    const pts = simplifyPts(p.pts, tol, p.closed);
    after += pts.length;
    return { closed: p.closed, pts };
  });
  setPaths(it.id, paths, { nodeSel: [] });
  toast(t("Simplified {v} → {v2} nodes{v3}", { v: String(before.toLocaleString()), v2: String(after.toLocaleString()), v3: String(skipped ? (" " + t("({skipped} curved path(s) left as is)", { skipped: String(skipped) })) : "") }));
}

export function insertNodeAt(pi: number, seg: number, t: number) {
  const it = editTarget();
  if (!it) return;
  const paths = it.paths.map((p, i) => (i === pi ? fromNodes(insertAt(nodesOf(p), seg, t), p.closed) : p));
  setPaths(it.id, paths, { nodeSel: [nodeKey(pi, seg + 1)] });
}

/** The segments (by their first node) with both ends in `sel`; every segment when nothing is selected. */
export function segmentsIn(p: Path, sel: Set<number>): number[] {
  const n = (p.nodes ?? p.pts).length, out: number[] = [];
  for (let i = 0; i < (p.closed ? n : n - 1); i++) if (!sel.size || (sel.has(i) && sel.has((i + 1) % n))) out.push(i);
  return out;
}

/** The path without some segments (each from its node to the next): a closed path opens, an open one gets shorter
 *  or comes apart. Nodes left on their own go. */
export function cutSegments(p: Path, segs: number[]): Path[] {
  if (!segs.length) return [p];
  const ns = nodesOf(p), cut = new Set(segs), n = ns.length;
  const from = p.closed ? segs[0] + 1 : 0;
  const parts: CurveNode[][] = [[]];
  for (let k = 0; k < n; k++) {
    const i = (from + k) % n;
    parts[parts.length - 1].push({ ...ns[i] });
    if (cut.has(i)) parts.push([]);
  }
  return parts.filter((x) => x.length >= 2).map((x) => {
    delete x[0].in;
    delete x[x.length - 1].out;
    return fromNodes(x, false);
  });
}

const openedToast = (it: VectorItem, was: Path[]) => {
  const fill = getState().doc.layers.find((l) => l.id === it.layerId)?.mode === "fill";
  if (fill && was.some((p) => p.closed)) toast(t("This outline is open now. Fill layers only engrave closed shapes."));
};

/** Scissors: cut one segment out of the shape being edited. Nothing left: the shape goes. */
export function cutSegmentAt(pi: number, seg: number) {
  const it = editTarget();
  if (!it?.paths[pi]) return;
  const doc = getState().doc;
  const paths = it.paths.flatMap((p, i) => (i === pi ? cutSegments(p, [seg]) : [p]));
  if (!paths.length) return commit({ ...doc, items: doc.items.filter((i) => i.id !== it.id) }, { selection: [], nodeSel: [] });
  setPaths(it.id, paths, { nodeSel: [] });
  openedToast(it, [it.paths[pi]]);
}

/** Which segments lie between selected nodes, over the shape's paths (the buttons that need some). */
export function segmentsSelected(it: VectorItem, keys: string[]): number {
  let n = 0;
  for (const [pi, ks] of keysByPath(keys)) if (it.paths[pi]) n += segmentsIn(it.paths[pi], new Set(ks)).length;
  return n;
}

/** Cut out every segment between two selected nodes. */
export function deleteSegments() {
  const it = editTarget(), keys = getState().nodeSel;
  if (!it || !segmentsSelected(it, keys)) return;
  const hit = [...keysByPath(keys)].filter(([pi, ks]) => segmentsIn(it.paths[pi], new Set(ks)).length).map(([pi]) => it.paths[pi]);
  editNodes((_ns, sel, p) => cutSegments(p, segmentsIn(p, sel)), false, { nodeSel: [] });
  openedToast(it, hit);
}

/** Make the segments between selected nodes (all, with none selected) straight lines, or curves to shape by their handles. */
export function setSegmentKind(kind: "line" | "curve") {
  editNodes((nodes, sel, p) => {
    const ns = nodes.map((n) => ({ ...n }));
    for (const i of segmentsIn(p, sel)) {
      const a = ns[i], b = ns[(i + 1) % ns.length];
      if (kind === "line") { delete a.out; delete b.in; }
      else if (!segment(ns, i)) {
        a.out = { x: a.x + (b.x - a.x) / 3, y: a.y + (b.y - a.y) / 3 };
        b.in = { x: b.x + (a.x - b.x) / 3, y: b.y + (a.y - b.y) / 3 };
        // the handles point along the line now, so a smooth node would kink the next time one is dragged
        for (const n of [a, b]) { delete n.smooth; delete n.sym; }
      }
    }
    return fromNodes(ns, p.closed);
  }, true);
}

export function nudgeNodes(dx: number, dy: number) {
  const keys = getState().nodeSel;
  const it = editTarget();
  if (!it || !keys.length) return;
  const moved = transformNodes(it, keys, q => ({ x: q.x + dx, y: q.y + dy }));
  setPaths(it.id, moved.paths);
}

/** Smooth: give selected nodes (or all) smooth handles; symmetric: of the same length. Corner: remove their handles. */
export function setNodeKind(kind: "smooth" | "symmetric" | "corner") {
  editNodes((nodes, sel, p) => {
    const all = sel.size === 0;
    const out = nodes.map((n, i) => {
      if (!all && !sel.has(i)) return n;
      if (kind === "corner") return { x: n.x, y: n.y };
      return kind === "symmetric" ? autoSymmetric(nodes, i, p.closed) : autoSmooth(nodes, i, p.closed);
    });
    return fromNodes(out, p.closed);
  }, true);
}

/** Compute a preview from the original geometry. No changes to the editor or undo history. */
export function roundedNodePaths(it: VectorItem, keys: string[], radius: number, invert = false): Path[] | null {
  if (it.text || it.barcode || !keys.length || !Number.isFinite(radius) || radius <= 0) return null;
  const byPath = keysByPath(keys);
  let changed = false;
  const paths = it.paths.map((p, pi) => {
    const selected = new Set(byPath.get(pi));
    if (!selected.size) return p;
    const ns = nodesOf(p), n = ns.length;
    const curves = new Map<number, NonNullable<ReturnType<typeof curvedCorner>>>();
    const cuts = cornerCuts(ns, p.closed, 0).map((c, i) => {
      if (!selected.has(i) || n < 3 || (!p.closed && (i === 0 || i === n - 1))) return null;
      if (!segment(ns, (i + n - 1) % n) && !segment(ns, i)) return c;
      const corner = curvedCorner(ns, i);
      if (!corner) return null;
      curves.set(i, corner);
      return corner.angle;
    });
    if (!cuts.some(Boolean)) return p;
    // A circular subtraction follows the material side, independent of winding.
    // Inside a hole this is the opposite of the ring's own interior.
    let winding = 0;
    if (invert && p.closed) {
      const points = p.pts;
      for (let j = 0; j < points.length; j++) {
        const a = points[j], b = points[(j + 1) % points.length];
        winding += a.x * b.y - a.y * b.x;
      }
      if (it.paths.length > 1) {
        const bounds = emptyBox();
        for (const q of points) addPt(bounds, q);
        for (const other of it.paths) {
          if (other === p || !other.closed) continue;
          const box = emptyBox();
          for (const q of other.pts) addPt(box, q);
          // Overlapping or touching outlines aren't holes in one another.
          if (box.minX < bounds.minX && box.minY < bounds.minY && box.maxX > bounds.maxX &&
              box.maxY > bounds.maxY && pointInPolygon(points[0], other.pts)) winding = -winding;
        }
      }
    }
    const groups = ns.map((node, i) => {
      const c = cuts[i], corner = curves.get(i);
      const original = { nodes: [{ ...node }], u: 0, v: 0 };
      if (!c) return original;
      const j = (i + n - 1) % n, k = (i + 1) % n;
      const prev = cuts[j], next = cuts[k];
      const reflex = winding * (c.ux * c.vy - c.uy * c.vx) > 0;
      // Split shared edges at most halfway when a nonlinear cut is involved.
      if (corner) {
        const cut = curveFillet(corner, radius, invert, reflex, prev ? 0.5 : 1, next ? 0.5 : 1);
        if (!cut) return original;
        changed = true;
        return cut;
      }
      const t = invert
        ? Math.min(radius, c.la / (prev ? 2 : 1), c.lb / (next ? 2 : 1))
        : Math.min(radius / c.tanHalf,
            c.la / (1 + (prev ? curves.has(j) ? 1 : c.tanHalf / prev.tanHalf : 0)),
            c.lb / (1 + (next ? curves.has(k) ? 1 : c.tanHalf / next.tanHalf : 0)));
      if ((invert ? t : t * c.tanHalf) < 0.01) return original;
      changed = true;
      const nodes = invert ? invertedCornerArc(node, c, t, reflex) : cornerArc(node, c, t);
      return { nodes, u: t / c.la, v: t / c.lb };
    });
    if (!groups.some(g => g.nodes.length > 1)) return p;
    for (let i = 0; i < (p.closed ? n : n - 1); i++) {
      const a = groups[i], b = groups[(i + 1) % n];
      if (!a.v && !b.u) continue;
      const curve = segment(ns, i);
      if (curve) trimCurve(curve, a.v, 1 - b.u, a.nodes[a.nodes.length - 1], b.nodes[0]);
    }
    const out = groups.flatMap(g => g.nodes);
    // Two limiting cuts can touch. Keep one node with both handles at
    // the contact rather than a zero-length straight cut between them.
    if (invert || curves.size) {
      for (let j = out.length - 1; j >= (p.closed ? 0 : 1); j--) {
        const a = out[j], k = (j + 1) % out.length, b = out[k];
        if (a.out || b.in || Math.hypot(a.x - b.x, a.y - b.y) > 1e-8) continue;
        out[k] = { ...b, in: a.in, smooth: false };
        out.splice(j, 1);
      }
    }
    return fromNodes(out, p.closed);
  });
  return changed ? paths : null;
}

/** Commit one edit, regardless of how many radius values were previewed. */
export function roundSelectedNodes(radius: number, invert = false) {
  const it = editTarget();
  if (!it) return;
  const paths = roundedNodePaths(it, getState().nodeSel, radius, invert);
  if (paths) setPaths(it.id, paths, { nodeSel: [] });
  else toast(t("Select a corner on a line or curve."));
}

/** Set an exact node position (moves its handles with it). */
export function moveNodeTo(pi: number, ki: number, x: number, y: number) {
  const it = editTarget();
  if (!it) return;
  const ns = nodesOf(it.paths[pi]);
  const n = ns[ki];
  const dx = x - n.x, dy = y - n.y;
  const mv = (q?: Pt) => q && { x: q.x + dx, y: q.y + dy };
  ns[ki] = { ...n, x, y, in: mv(n.in), out: mv(n.out) };
  setPaths(it.id, it.paths.map((p, i) => (i === pi ? fromNodes(ns, p.closed) : p)));
}

/** Can this item take a corner radius? (closed vector shapes, not ellipses or text) */
export function canRound(it: Item): boolean {
  if (it.kind !== "vector" || it.text) return false;
  if (it.shape) return radiusCapable(it.shape.type);
  // free-form curves keep their own shape; only straight-edged outlines get fillets
  return it.paths.some((p) => p.closed && p.pts.length >= 3) && !it.paths.some(pathHasCurves);
}

/** Shapes with a count: polygon sides, star points, and library shapes with one (gear teeth, scallops, spiral
 *  turns). A shape's edit badge sets it (ShapeBadge.tsx). */
export const hasCount = (type: string | undefined) => type === "polygon" || type === "star" || !!(type && libInfo(type)?.sidesLabel);
/** the count's range: spirals go down to 1 turn, everything else needs 3 */
export const countRange = (type: string) => (type === "spiral" ? { min: 1, max: 30 } : type === "polygon" ? { min: 3, max: 10 } : { min: 3, max: 64 });

/** Replace selected vector shapes' outlines with fitted smooth curves. */
export async function smoothSelection(tolerance: number, cornerAngle = 50) {
  const items = selectedItems().filter((i): i is VectorItem => i.kind === "vector");
  if (!items.length) return toast(t("Select vector shapes to smooth."));
  let before = 0, after = 0;
  const done = new Map<string, Path[]>();
  for (const it of items) {
    const fitted = await api.fitCurves(it.paths, tolerance, cornerAngle);
    before += it.paths.reduce((n, p) => n + (p.nodes?.length ?? p.pts.length), 0);
    after += fitted.reduce((n, p) => n + (p.nodes?.length ?? p.pts.length), 0);
    done.set(it.id, fitted);
  }
  const doc = getState().doc;
  commit({
    ...doc,
    items: doc.items.map((it) => {
      const p = done.get(it.id);
      if (!p || it.kind !== "vector") return it;
      const { shape: _s, ...rest } = it;
      return { ...rest, paths: p };
    }),
  });
  toast(t("Smoothed: {v} → {v2} nodes (within {tolerance}).", { v: String(before.toLocaleString()), v2: String(after.toLocaleString()), tolerance: String(fmtLen(tolerance, getState().units)) }));
}

export const shapePathsOf = (it: Item): Path[] => (it.kind === "vector" ? it.paths : []);
