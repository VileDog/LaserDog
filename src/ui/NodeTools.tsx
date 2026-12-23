// The rail's node-editing button and its flyout (the user, 2026-12-16; what it offers follows Inkscape's node tool):
// the tools (edit, add, delete; Scissors is with Measure, the user, 2026-12-18), then what can be done to the selected nodes, then where the node is. It
// stays open for clicks on the design, so nodes can be picked while it's up. Right-click has the same (contextMenu.ts).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { breakAtNode, deleteNodes, deleteSegments, joinEnds, moveNodeTo, parseKey, segmentsSelected, setNodeKind, setSegmentKind } from "../lib/actions";
import { nodesOf } from "../lib/bezier";
import { upY } from "../lib/coords";
import { unitOf } from "../lib/groups";
import { t } from "../lib/i18n";
import { tipKey, toolKeyLabel } from "../lib/shortcuts";
import { isNodeTool, setState, useStore, type NodeTool, type Tool } from "../lib/store";
import type { VectorItem } from "../lib/types";
import { inPopList, Num } from "./fields";
import { MenuIcon } from "./MenuIcon";

type RailNodeTool = Exclude<NodeTool, "nodeCut">;
const isRailNodeTool = (x: Tool): x is RailNodeTool => isNodeTool(x) && x !== "nodeCut";

const TOOLS: { id: RailNodeTool; label: string }[] = [
  { id: "node", label: t("Edit nodes (or double-click a shape)") },
  { id: "nodeAdd", label: t("Add nodes: click a line of the selected shape") },
  { id: "nodeDelete", label: t("Delete nodes: click a node of the selected shape") },
];

export function NodeToolsButton() {
  const tool = useStore((s) => s.tool);
  const keyMap = useStore((s) => s.keyMap);
  const [open, setOpen] = useState(false);
  const [last, setLast] = useState<RailNodeTool>("node");
  const ref = useRef<HTMLDivElement>(null);
  const active = isRailNodeTool(tool);
  // the button follows the tool picked last (also by keyboard); another tool closes the flyout
  useEffect(() => {
    if (isRailNodeTool(tool)) setLast(tool);
    else setOpen(false);
  }, [tool]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      const at = e.target as Element;
      if (!inPopList(at) && !ref.current?.contains(at) && !at.closest?.(".canvas-wrap")) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [open]);
  const cur = TOOLS.find((x) => x.id === last)!;
  const tip = (x: (typeof TOOLS)[number]) => tipKey(x.label, toolKeyLabel(x.id, keyMap));
  const toggle = () => { if (!active) setState({ tool: last }); setOpen(!open); };
  return (
    <div className="shapes-btn" ref={ref}>
      <button
        className={active ? "on" : ""}
        title={active ? t("{name} — click for more", { name: tip(cur) }) : tip(cur)}
        onClick={() => (active ? setOpen(!open) : setState({ tool: last }))}
      >
        <MenuIcon id={`tools.${last}`} size={20} />
        <span className="corner-tick" onClick={(e) => { e.stopPropagation(); toggle(); }} />
      </button>
      {open && (
        <div className="shapes-pop node-pop">
          <div className="shapes-grid">
            {TOOLS.map((x) => (
              <button key={x.id} className={tool === x.id ? "on" : ""} title={tip(x)} onClick={() => setState({ tool: x.id })}>
                <MenuIcon id={`tools.${x.id}`} size={22} />
              </button>
            ))}
          </div>
          <div className="shapes-sep" />
          <NodeActions />
        </div>
      )}
    </div>
  );
}

function NodeActions() {
  const keys = useStore((s) => s.nodeSel);
  const it = useStore((s) => s.doc.items.find((i) => i.id === s.selection[0] && i.kind === "vector" && !unitOf(i, s.inGroup)) as VectorItem | undefined);
  const at = keys.map(parseKey);
  const count = (pi: number) => { const p = it?.paths[pi]; return p ? (p.nodes ?? p.pts).length : 0; };
  const some = !!it && keys.length > 0;
  const segs = it ? segmentsSelected(it, keys) : 0;
  const ends = keys.length === 2 && at.every(([pi, ki]) => it?.paths[pi] && !it.paths[pi].closed && (ki === 0 || ki === count(pi) - 1));
  const one = it && at.length === 1 && it.paths[at[0][0]] ? nodesOf(it.paths[at[0][0]])[at[0][1]] : undefined;
  const btn = (icon: string, title: string, on: boolean, run: () => void): ReactNode => (
    <button key={icon} disabled={!on} title={title} onClick={run}><MenuIcon id={`tools.${icon}`} size={22} /></button>
  );
  return (
    <>
      <div className="shapes-grid">
        {btn("nodeCorner", t("Corner: make the selected nodes sharp"), some, () => setNodeKind("corner"))}
        {btn("nodeSmooth", t("Smooth: the curve runs through the selected nodes without a corner"), some, () => setNodeKind("smooth"))}
        {btn("nodeSym", t("Symmetric: smooth, with both handles the same length"), some, () => setNodeKind("symmetric"))}
        {btn("nodeToLine", t("Make the lines between the selected nodes straight"), segs > 0, () => setSegmentKind("line"))}
        {btn("nodeToCurve", t("Make the lines between the selected nodes curves, with handles"), segs > 0, () => setSegmentKind("curve"))}
        {btn("nodeJoin", t("Join two selected end nodes into one"), ends, () => joinEnds("node"))}
        {btn("nodeJoinLine", t("Join two selected end nodes with a line"), ends, () => joinEnds())}
        {btn("nodeBreak", t("Break the path at the selected node"), some, () => breakAtNode())}
        {btn("nodeCutSeg", t("Delete the line between two selected nodes"), segs > 0, () => deleteSegments())}
        {btn("nodeDelete", t("Delete the selected nodes"), some, () => deleteNodes())}
      </div>
      <button className="btn" disabled={!some || !!it?.text || !!it?.barcode} onClick={() => setState({ nodeRadiusOpen: true })}>{t("Round selected nodes…")}</button>
      {one && (
        <div className="grid2">
          <Num label="X" unit="mm" pick="size" value={one.x} step={1} onChange={(x) => moveNodeTo(at[0][0], at[0][1], x, one.y)} />
          <Num label="Y" unit="mm" pick="size" value={upY(one.y)} step={1} onChange={(y) => moveNodeTo(at[0][0], at[0][1], one.x, upY(y))} />
        </div>
      )}
    </>
  );
}
