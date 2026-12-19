// Editing text right on the design: double-click a text (or place one with the Text tool)
// and type over it. Enter starts a new line; Esc or clicking elsewhere finishes. The text is
// re-rendered once, when editing ends; emptying it deletes the text. Font, size and spacing
// are on the "Aa" badge by the selected text (TextBadge.tsx; they apply to the whole text).
import { t } from "../lib/i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { patchText, syncTextSize } from "../lib/actions";
import { columnsRightToLeft } from "../lib/actions/text";
import { itemBox, unionBox, uprightText } from "../lib/geom";
import { commit, getState, setState, useStore } from "../lib/store";
import type { VectorItem } from "../lib/types";

type View = { scale: number; ox: number; oy: number };

export function TextInPlace({ view }: { view: View }) {
  const id = useStore((s) => s.textEditId);
  const it = useStore((s) => s.doc.items.find((i) => i.id === id)) as VectorItem | undefined;
  if (!id || !it || it.kind !== "vector" || !it.text) return null;
  return <Editor key={id} it={it} view={view} />;
}

function Editor({ it, view }: { it: VectorItem; view: View }) {
  const spec = it.text!;
  const [text, setText] = useState(spec.content);
  const ta = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const latest = useRef(text);
  latest.current = text;
  const latestSpec = useRef(spec);
  latestSpec.current = spec;

  const finish = () => {
    if (done.current) return;
    done.current = true;
    const text = latest.current;
    if (getState().textEditId === it.id) setState({ textEditId: null });
    if (text === latestSpec.current.content) return;
    if (!text.trim()) {
      // nothing left: the text goes
      const d = getState().doc;
      commit({ ...d, items: d.items.filter((i) => i.id !== it.id) });
      setState({ selection: [] });
      return;
    }
    // only the words: font and spacing may have changed on the badge meanwhile
    patchText(it.id, { content: text });
  };

  // open with everything selected, so typing replaces it
  useLayoutEffect(() => {
    const el = ta.current;
    if (el) { el.focus(); el.select(); }
  }, []);
  // a text resized before its size setting followed: fix the setting first (the box then fits)
  useEffect(() => { syncTextSize(it.id); }, []);
  // finish if this text stops being edited some other way (undo, another tool…)
  useEffect(() => () => { if (!done.current) finish(); }, []);

  // a turned text: the box sits over the upright text and is turned the same way about the same point
  const up = uprightText(it);
  const b = unionBox([{ ...it, paths: up.paths }]) ?? itemBox(it);
  const fontPx = Math.max(6, spec.size * view.scale);
  const lines = text.split("\n");
  const css = `${spec.italic ? "italic " : ""}${spec.bold ? 700 : 400} ${fontPx}px "${spec.font}", sans-serif`;
  const spacing = (spec.letterSpacing ?? 0) * view.scale;
  const widest = Math.max(fontPx * 0.5, ...lines.map((l) => measure(l, css) + spacing * l.length));
  // fonts whose letters reach past their line (Chalkduster's descenders…): room above and below,
  // so nothing is cut off, with the lines themselves where they were
  const lh = spec.lineSpacing ?? 1.2;
  const { ascent, descent } = fontHeight(css, fontPx);
  const extra = Math.max(0, (ascent + descent - lh * fontPx) / 2) + 2;
  const boxLeft = (isFinite(b.minX) ? b.minX : 0) * view.scale + view.ox - 4;
  const boxTop = (isFinite(b.minY) ? b.minY : 0) * view.scale + view.oy - fontPx * 0.25 - 3 - extra;
  const boxW = isFinite(b.maxX) ? (b.maxX - b.minX) * view.scale : 0;
  const align = spec.onPath ? "left" : spec.align ?? "left";
  // vertical text types in a box of upright letters in columns, left to right (right to left for Chinese,
  // Japanese or Korean), as it is drawn
  const vert = !spec.onPath && spec.orientation === "vertical";
  const boxH = isFinite(b.maxY) ? (b.maxY - b.minY) * view.scale : 0;
  const tallest = Math.max(fontPx, ...lines.map((l) => Array.from(l).length * (fontPx + spacing)));
  const vertical: React.CSSProperties = vert
    ? {
        writingMode: columnsRightToLeft(text) ? "vertical-rl" : "vertical-lr",
        textOrientation: "upright",
        top: (isFinite(b.minY) ? b.minY : 0) * view.scale + view.oy - 4,
        left: boxLeft - (lh - 1) * fontPx * 0.5,
        paddingTop: 1,
        paddingBottom: 1,
        paddingLeft: 1,
        paddingRight: 1,
        width: lines.length * lh * fontPx + 6,
        height: Math.max(boxH, tallest) + 15,
        textAlign: align === "center" ? "center" : align === "right" ? "end" : "start",
      }
    : {};
  return (
    <textarea
      ref={ta}
      className="text-in-place"
      value={text}
      spellCheck={false}
      rows={lines.length}
      wrap="off"
      style={{
        left: boxLeft,
        top: boxTop,
        ...(up.deg ? { transform: `rotate(${up.deg}deg)`, transformOrigin: `${up.cx * view.scale + view.ox - boxLeft}px ${up.cy * view.scale + view.oy - boxTop}px` } : {}),
        paddingTop: 1 + extra,
        paddingBottom: 1 + extra,
        // the words' own width (plus the padding and border), or the text's box if that's wider
        width: Math.max(boxW, widest) + 15,
        fontFamily: `"${spec.font}", sans-serif`,
        fontSize: fontPx,
        lineHeight: lh,
        fontWeight: spec.bold ? 700 : 400,
        fontStyle: spec.italic ? "italic" : "normal",
        letterSpacing: (spec.letterSpacing ?? 0) * view.scale,
        textAlign: align,
        ...vertical,
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) { e.preventDefault(); finish(); }
      }}
      onPointerDown={(e) => e.stopPropagation()}
    />
  );
}

/** How wide a line of text is in this CSS font, in pixels (an offscreen canvas does the measuring). */
let measurer: CanvasRenderingContext2D | null = null;
function measure(line: string, font: string): number {
  measurer ??= document.createElement("canvas").getContext("2d");
  if (!measurer) return line.length * 10;
  measurer.font = font;
  return measurer.measureText(line).width;
}

/** How far this font's letters reach above and below the baseline, in pixels. */
function fontHeight(font: string, fontPx: number): { ascent: number; descent: number } {
  measure("", font);
  const m = measurer?.measureText("ÁÉgjpqy|");
  const ascent = m ? Math.max(m.fontBoundingBoxAscent || 0, m.actualBoundingBoxAscent || 0) : 0;
  const descent = m ? Math.max(m.fontBoundingBoxDescent || 0, m.actualBoundingBoxDescent || 0) : 0;
  return ascent + descent > 0 ? { ascent, descent } : { ascent: fontPx * 0.9, descent: fontPx * 0.3 };
}
