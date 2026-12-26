// A small "A" badge at the top-right corner of a selected text. Click it for the text's settings
// (font, size, bold / italic, horizontal or vertical, alignment, letter and line spacing, variable text), in a pop-up over the design.
// It shows while typing in the text too (double-click a text to type in it).
// New text starts from Preferences ▸ New text, so nothing needs setting before typing.
import { MenuIcon } from "./MenuIcon";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { editTextPath, patchText, takeTextOffPath, tryFont } from "../lib/actions";
import { itemBox } from "../lib/geom";
import { isPathText, type PathText } from "../lib/pathText";
import { isNodeTool, setState, useStore } from "../lib/store";
import type { TextSpec, VectorItem } from "../lib/types";
import { inPopList, Num, Segmented, Toggle } from "./fields";
import { FontPicker } from "./FontPicker";
import { VariableTextBox } from "./VariableText";
import { t } from "../lib/i18n";

type View = { scale: number; ox: number; oy: number };

export function TextBadge({ view }: { view: View }) {
  const tool = useStore((s) => s.tool);
  const sel = useStore((s) => s.selection);
  const it = useStore((s) => (s.selection.length === 1 ? s.doc.items.find((i) => i.id === s.selection[0]) : undefined)) as VectorItem | undefined;
  const [open, setOpen] = useState(false);
  const badge = useRef<HTMLButtonElement>(null);
  // a different selection closes the pop-up
  useEffect(() => setOpen(false), [sel.join(",")]);
  if (tool !== "select" || !it || it.kind !== "vector" || !it.text) return null;
  const b = itemBox(it);
  if (![b.minX, b.minY, b.maxX, b.maxY].every(isFinite)) return null;
  // just outside the top-right corner, clear of the corner handle
  const left = b.maxX * view.scale + view.ox + 8;
  const top = b.minY * view.scale + view.oy - 26;
  return (
    <>
      <button
        ref={badge}
        className={`text-badge shape-badge ${open ? "on" : ""}`}
        style={{ left, top }}
        title={t("Text settings: font, size, style, spacing, variable text")}
        onPointerDown={(e) => e.stopPropagation()}
        // keep the cursor in the text being typed
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((o) => !o)}
      ><span style={{ fontSize: 13 }}>A</span></button>
      {open && <TextOptions it={it} anchor={badge} onClose={() => setOpen(false)} />}
    </>
  );
}

const ALIGN_ICON = { left: "text.alignLeft", center: "text.alignCenter", right: "text.alignRight" } as const;

/** A pop-up floating by its badge: below it when there's room, else above, else beside it, always all in the window
 *  (PiLight#198); a click elsewhere or Esc closes it.
 *  The text's settings use it, and so do a shape's (ShapeBadge.tsx). */
export function FloatPanel({ anchor, onClose, clearOf, className, children, onMouseDown }: {
  anchor: React.RefObject<HTMLButtonElement | null>;
  /** left out, it stays until it's taken away */
  onClose?: () => void;
  /** opens to the right of this, where there's room (pixels from the left of the window) */
  clearOf?: number;
  className: string;
  children: React.ReactNode;
  onMouseDown?: (e: React.MouseEvent) => void;
}) {
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<React.CSSProperties>({ visibility: "hidden" });

  useLayoutEffect(() => {
    const edge = 8;
    let at: { left: number; top: number } | null = null;
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      const el = pop.current;
      if (!r || !el) return;
      const gap = 6;
      const h = el.offsetHeight, w = el.offsetWidth;
      const below = window.innerHeight - r.bottom - gap - edge;
      const goDown = h <= below, goUp = !goDown && h <= r.top - gap - edge;
      const x = Math.max(goDown || goUp ? r.left : r.right + gap, clearOf ?? 0);
      at = { left: Math.max(edge, Math.min(x, window.innerWidth - w - edge)), top: goDown ? r.bottom + gap : goUp ? r.top - gap - h : Math.max(edge, window.innerHeight - edge - h) };
      setPos(at);
    };
    // a part of it opened, so it's taller: it stays where it is, only as far up as it takes to show it all
    const grown = () => {
      if (!at || !pop.current) return;
      const top = Math.max(edge, Math.min(at.top, window.innerHeight - edge - pop.current.offsetHeight));
      if (top !== at.top) setPos((at = { ...at, top }));
    };
    place();
    const size = new ResizeObserver(grown);
    if (pop.current) size.observe(pop.current);
    window.addEventListener("resize", place);
    return () => { size.disconnect(); window.removeEventListener("resize", place); };
  }, [anchor]);

  useEffect(() => {
    if (!onClose) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!inPopList(t) && !pop.current?.contains(t) && !anchor.current?.contains(t)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key);
    };
  }, [anchor, onClose]);

  return createPortal(
    <div ref={pop} className={className} style={pos} onKeyDown={(e) => e.stopPropagation()} onMouseDown={onMouseDown}>
      {children}
    </div>,
    document.body,
  );
}

/** Under the "A" of a text on a path: click it to show the path, to move, resize or reshape it, with how the text sits on
 *  it in a pop-up (the user, 2026-12-20). Both stay while the path is shown, node editing included; click it again to
 *  hide the path. */
export function PathBadge({ view }: { view: View }) {
  const tool = useStore((s) => s.tool);
  // the selected text, or the one whose path is
  const it = useStore((s) => (s.selection.length === 1 ? s.doc.items.find((i): i is PathText => isPathText(i) && (i.id === s.selection[0] || i.text.onPath.shown === s.selection[0])) : undefined));
  const path = useStore((s) => (it?.text.onPath.shown ? s.doc.items.find((i) => i.id === it.text.onPath.shown) : undefined));
  const badge = useRef<HTMLButtonElement>(null);
  if (!it || (tool !== "select" && !(path && isNodeTool(tool)))) return null;
  const b = itemBox(it);
  if (![b.minX, b.minY, b.maxX, b.maxY].every(isFinite)) return null;
  const o = it.text.onPath;
  const apply = (p: Partial<typeof o>) => patchText(it.id, { onPath: { ...o, ...p } });
  // hidden again when the text is selected
  const click = () => (path ? setState({ selection: [it.id], tool: "select", nodeSel: [] }) : editTextPath(it.id));
  // beside the path, not over it
  const clearOf = () => (badge.current?.parentElement?.getBoundingClientRect().left ?? 0) + itemBox(path!).maxX * view.scale + view.ox + 16;
  return (
    <>
      <button
        ref={badge}
        className={`text-badge shape-badge ${path ? "on" : ""}`}
        style={{ left: b.maxX * view.scale + view.ox + 8, top: b.minY * view.scale + view.oy - 2 }}
        title={t("Show the text's path, to move, resize or reshape it, and how the text sits on it")}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.preventDefault()}
        onClick={click}
      ><MenuIcon id="tools.textOnPath" size={14} /></button>
      {path && (
        <FloatPanel anchor={badge} clearOf={clearOf()} className="text-options">
          <div className="grid2">
            <Num label={t("Slide")} unit="mm" pick="text.path" value={o.offset} step={1} onChange={(offset) => apply({ offset })} hint={t("Move the text along the curve")} />
            <Num label={t("Offset")} unit="mm" pick="text.path" value={o.lift} step={0.5} onChange={(lift) => apply({ lift })} hint={t("Gap between the curve and the baseline")} />
            <Num label={t("Letter spacing")} unit="mm" pick="text.spacing" value={o.spacing} step={0.1} onChange={(spacing) => apply({ spacing })} hint={t("Extra space between letters (negative tightens)")} />
            <div style={{ paddingTop: 14 }}>
              <Toggle label={t("Flip to other side")} value={o.flip} onChange={(flip) => apply({ flip })} hint={t("On a circle: inside, along the bottom")} />
            </div>
          </div>
          <button className="btn" title={t("Make the text straight again. The path becomes a shape of its own.")} onClick={() => takeTextOffPath(it.id)}>{t("Remove Path")}</button>
        </FloatPanel>
      )}
    </>
  );
}

/** The text's settings, floating by the badge. */
function TextOptions({ it, anchor, onClose }: { it: VectorItem; anchor: React.RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  const spec = it.text!;
  const s: TextSpec = spec;
  const al = s.align ?? "left";
  const vert = s.orientation === "vertical";
  const apply = (p: Partial<TextSpec>) => patchText(it.id, p);
  // a variable-text token goes in at the cursor while typing in the text, else at the end
  const insert = (tok: string) => {
    const el = document.activeElement;
    if (el instanceof HTMLTextAreaElement && el.classList.contains("text-in-place")) document.execCommand("insertText", false, tok);
    else apply({ content: s.content + tok });
  };

  return (
    // buttons here keep the cursor in a text being typed (fields take it, which finishes the typing)
    <FloatPanel anchor={anchor} onClose={onClose} className="text-options" onMouseDown={(e) => { if ((e.target as HTMLElement).closest("button")) e.preventDefault(); }}>
      <div className="field">
        <span className="field-label">{t("Font")}</span>
        <FontPicker value={s.font} onChange={(font) => apply({ font })} onTry={(font) => void tryFont(it.id, font)} />
      </div>
      {!s.onPath && (
        <div className="field">
          <span className="field-label">{t("Orientation")}</span>
          <Segmented<"horizontal" | "vertical">
            value={vert ? "vertical" : "horizontal"}
            onChange={(o) => apply({ orientation: o === "vertical" ? "vertical" : undefined })}
            options={[["horizontal", t("Horizontal")], ["vertical", t("Vertical"), t("Letters one under the other; each line is a column")]]}
          />
        </div>
      )}
      <div className="grid2">
        <Num label={t("Size")} unit="mm" pick="text.size" value={s.size} min={1} step={1} onChange={(size) => apply({ size })} hint={t("Height of the text")} />
        <div className="field">
          <span className="field-label">{t("Style")}</span>
          <div className="row text-options-btns">
            <button className={`tb-btn tb-txt ${s.bold ? "on" : ""}`} title={t("Bold")} onClick={() => apply({ bold: !s.bold })}><b>B</b></button>
            <button className={`tb-btn tb-txt ${s.italic ? "on" : ""}`} title={t("Italic")} onClick={() => apply({ italic: !s.italic })}><i>I</i></button>
            {!s.onPath &&
              (["left", "center", "right"] as const).map((a) => (
                <button key={a} className={`tb-btn tb-txt ${al === a ? "on" : ""}`} title={vert ? (a === "center" ? t("Align columns to the middle") : a === "left" ? t("Align columns to the top") : t("Align columns to the bottom")) : a === "center" ? t("Align lines centered") : a === "left" ? t("Align lines left") : t("Align lines right")} onClick={() => apply({ align: a })}>
                  <span className={vert ? "text-align-vert" : undefined}><MenuIcon id={ALIGN_ICON[a]} size={16} /></span>
                </button>
              ))}
          </div>
        </div>
        {!s.onPath && <>
          <Num label={t("Letter spacing")} unit="mm" pick="text.spacing" value={s.letterSpacing ?? 0} step={0.1} onChange={(letterSpacing) => apply({ letterSpacing })} hint={t("Extra space between letters (negative tightens)")} />
          <Num label={vert ? t("Column spacing") : t("Line spacing")} value={s.lineSpacing ?? 1.2} min={0.5} max={5} step={0.1} onChange={(lineSpacing) => apply({ lineSpacing })} hint={vert ? t("Distance between columns, as a multiple of the text size") : t("Distance between lines, as a multiple of the text size")} />
        </>}
      </div>
      <Toggle label={t("Optimized")} value={s.optimized ?? false} onChange={(optimized) => apply({ optimized })} hint={t("Merge overlapping outlines and reduce nodes where possible")} />
      <VariableTextBox showHelp onInsert={insert} />
    </FloatPanel>
  );
}
