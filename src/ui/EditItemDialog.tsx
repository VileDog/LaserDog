// The Edit… dialog, opened from the right-click menu: the settings that belong to one
// shape or barcode (corner radius / sides, barcode content). A text's are on its badges (TextBadge.tsx).
// Position, size, rotation and the rest are on the toolbars.
import { useEffect } from "react";
import { BarcodeEditor } from "./BarcodeTool";
import { useStore } from "../lib/store";
import { updateShape, countRange } from "../lib/actions";
import { shapeFields } from "./ShapeBadge";
import { setState } from "../lib/store";
import type { Item, VectorItem } from "../lib/types";
import { Num } from "./fields";
import { t } from "../lib/i18n";


export function ShapeEditor({ item }: { item: VectorItem }) {
  const sh = item.shape!;
  // the same fields as the shape's edit badge on the canvas (ShapeBadge.tsx)
  const f = shapeFields(sh);
  if (!f) return null;
  return (
    <div className="sub-box">
      <div className="mini-title">{f.name}</div>
      <div className="grid2">
        {f.radius && <Num label={t("Corner radius")} unit="mm" pick="shape.radius" value={sh.radius} min={0} step={0.5} onChange={(radius) => updateShape(item.id, { radius })} />}
        {f.count && <Num label={f.count} value={sh.sides} {...countRange(sh.type)} step={1} onChange={(v) => updateShape(item.id, { sides: Math.round(v) })} />}
        {f.inner && (
          <Num label={f.inner} unit="%" value={Math.round(sh.inner * 100)} min={5} max={95} step={5} onChange={(v) => updateShape(item.id, { inner: v / 100 })} />
        )}
      </div>
    </div>
  );
}


/** What the Edit… dialog can change for this item, or null when there's nothing. */
export function editKind(it: Item | undefined): "shape" | "barcode" | null {
  if (!it || it.kind !== "vector") return null;
  if (it.text) return null;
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
  const title = kind === "barcode" ? t("QR Code / Barcode") : "Shape";
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal edit-item-dialog">
        <header>
          <h2>{title}</h2>
          <span className="muted-text">{t("Changes apply as you make them")}</span>
          <button className="icon-btn" onClick={close} title={t("Close (Esc)")}>✕</button>
        </header>
        <div className="edit-item-body">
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
