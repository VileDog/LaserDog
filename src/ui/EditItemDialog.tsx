// The Edit… dialog, opened from the right-click menu: the settings that belong to one
// text, shape or barcode (the words and text-on-path, corner radius / sides, barcode content).
// Position, size, rotation and the rest are on the toolbars.
import { useEffect, useRef, useState } from "react";
import { VariableTextBox } from "./VariableText";
import { BarcodeEditor } from "./BarcodeTool";
import { FontPicker } from "./FontPicker";
import { useStore } from "../lib/store";
import { takeTextOffPath, editText, updateShape, countRange } from "../lib/actions";
import { shapeFields } from "./ShapeBadge";
import { setState } from "../lib/store";
import type { Item, TextSpec, VectorItem } from "../lib/types";
import { Num, Segmented, Toggle } from "./fields";
import { t } from "../lib/i18n";


export function TextEditor({ item }: { item: VectorItem }) {
  const [spec, setSpec] = useState<TextSpec>(item.text!);
  useEffect(() => setSpec(item.text!), [item.id, item.text]);
  const apply = (s: TextSpec) => { setSpec(s); editText(item.id, s); };
  const ta = useRef<HTMLTextAreaElement>(null);
  // put a token at the cursor (or the end) and apply it
  const insert = (tok: string) => {
    const el = ta.current;
    const at = el && document.activeElement === el ? el.selectionStart : spec.content.length;
    apply({ ...spec, content: spec.content.slice(0, at) + tok + spec.content.slice(at) });
  };
  return (
    <div className="sub-box">
      <div className="mini-title">{t("Text")}</div>
      <textarea ref={ta} value={spec.content} rows={2} onChange={(e) => setSpec({ ...spec, content: e.target.value })} onBlur={() => apply(spec)} />
      <div className="row">
        <FontPicker value={spec.font} onChange={(font) => apply({ ...spec, font })} />
      </div>
      <div className="row">
        <Num label={t("Size")} unit="mm" value={spec.size} min={1} onChange={(size) => apply({ ...spec, size })} />
        <Toggle label={t("Bold")} value={spec.bold} onChange={(bold) => apply({ ...spec, bold })} />
        <Toggle label={t("Italic")} value={spec.italic} onChange={(italic) => apply({ ...spec, italic })} />
      </div>
      {!spec.onPath && (
        <>
          <Segmented<"horizontal" | "vertical">
            value={spec.orientation === "vertical" ? "vertical" : "horizontal"}
            onChange={(o) => apply({ ...spec, orientation: o === "vertical" ? "vertical" : undefined })}
            options={[["horizontal", t("Horizontal")], ["vertical", t("Vertical"), t("Letters one under the other; each line is a column")]]}
          />
          {spec.content.includes("\n") && (
            <Segmented<"left" | "center" | "right">
              value={spec.align ?? "left"}
              onChange={(align) => apply({ ...spec, align })}
              options={[["left", "⇤ Left"], ["center", "↔ Center"], ["right", t("Right ⇥")]]}
            />
          )}
          <div className="grid2">
            <Num label={t("Letter spacing")} unit="mm" value={spec.letterSpacing ?? 0} step={0.1} onChange={(letterSpacing) => apply({ ...spec, letterSpacing })} hint={t("Extra space between letters (negative tightens)")} />
            {spec.content.includes("\n") && (
              <Num label={t("Line spacing")} value={spec.lineSpacing ?? 1.2} min={0.5} max={5} step={0.1} onChange={(lineSpacing) => apply({ ...spec, lineSpacing })} hint={t("Distance between lines, as a multiple of the text size")} />
            )}
          </div>
        </>
      )}
      {spec.onPath && (
        <div className="on-path">
          <div className="mini-title">{t("On path")}</div>
          <div className="grid2">
            <Num label={t("Slide")} unit="mm" value={spec.onPath.offset} step={1} onChange={(offset) => apply({ ...spec, onPath: { ...spec.onPath!, offset } })} hint={t("Move the text along the curve")} />
            <Num label={t("Letter spacing")} unit="mm" value={spec.onPath.spacing} step={0.1} onChange={(spacing) => apply({ ...spec, onPath: { ...spec.onPath!, spacing } })} />
            <Num label={t("Distance")} unit="mm" value={spec.onPath.lift} step={0.5} onChange={(lift) => apply({ ...spec, onPath: { ...spec.onPath!, lift } })} hint={t("Gap between the curve and the baseline")} />
            <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingTop: 14 }}>
              <Toggle label={t("Other side")} value={spec.onPath.flip} onChange={(flip) => apply({ ...spec, onPath: { ...spec.onPath!, flip } })} hint={t("On a circle: inside, along the bottom")} />
            </div>
          </div>
          <button className="link-btn" onClick={() => takeTextOffPath(item.id)}>{t("Straighten (take off the path)")}</button>
        </div>
      )}
      <VariableTextBox showHelp onInsert={insert} />
    </div>
  );
}

export function ShapeEditor({ item }: { item: VectorItem }) {
  const sh = item.shape!;
  // the same fields as the shape's edit badge on the canvas (ShapeBadge.tsx)
  const f = shapeFields(sh);
  if (!f) return null;
  return (
    <div className="sub-box">
      <div className="mini-title">{f.name}</div>
      <div className="grid2">
        {f.radius && <Num label={t("Corner radius")} unit="mm" value={sh.radius} min={0} step={0.5} onChange={(radius) => updateShape(item.id, { radius })} />}
        {f.count && <Num label={f.count} value={sh.sides} {...countRange(sh.type)} step={1} onChange={(v) => updateShape(item.id, { sides: Math.round(v) })} />}
        {f.inner && (
          <Num label={f.inner} unit="%" value={Math.round(sh.inner * 100)} min={5} max={95} step={5} onChange={(v) => updateShape(item.id, { inner: v / 100 })} />
        )}
      </div>
    </div>
  );
}


/** What the Edit… dialog can change for this item, or null when there's nothing. */
export function editKind(it: Item | undefined): "text" | "shape" | "barcode" | null {
  if (!it || it.kind !== "vector") return null;
  if (it.text) return "text";
  if (it.barcode) return "barcode";
  if (it.shape && shapeFields(it.shape)) return "shape";
  return null;
}

export function EditItemDialog() {
  const id = useStore((s) => s.editItemId);
  const it = useStore((s) => s.doc.items.find((i) => i.id === id));
  const kind = editKind(it);
  const close = () => setState({ editItemId: null });
  useEffect(() => {
    if (!id) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [id]);
  // closed, or the item was deleted / turned into a path meanwhile
  if (!id || !it || it.kind !== "vector" || !kind) return null;
  const title = kind === "text" ? (it.text!.onPath ? t("Text on Path") : "Text") : kind === "barcode" ? t("QR Code / Barcode") : "Shape";
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal edit-item-dialog">
        <header>
          <h2>{title}</h2>
          <span className="muted-text">{t("Changes apply as you make them")}</span>
          <button className="icon-btn" onClick={close} title={t("Close (Esc)")}>✕</button>
        </header>
        <div className="edit-item-body">
          {kind === "text" && <TextEditor item={it} />}
          {kind === "shape" && <ShapeEditor item={it} />}
          {kind === "barcode" && <BarcodeEditor item={it} />}
          <div className="row">
            <span className="spacer" />
            <button className="btn primary" onClick={close}>{t("Done")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
