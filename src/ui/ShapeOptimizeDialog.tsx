import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { t } from "../lib/i18n";
import { commit, getState, setState, useStore } from "../lib/store";
import type { CurveNode, Doc, Path, VectorItem } from "../lib/types";
import { Num, Toggle } from "./fields";

const count = (paths: Path[]) => paths.reduce((n, p) => n + (p.nodes?.length ?? p.pts.length), 0);
const sameGeometry = (a: Path[], b: Path[]) => {
  if (a.length !== b.length) return false;
  const coord = (p: { x: number; y: number } | undefined) => p ? `${p.x},${p.y}` : "";
  return a.every((p, i) => {
    const q = b[i];
    const x: CurveNode[] = p.nodes ?? p.pts, y: CurveNode[] = q.nodes ?? q.pts;
    return p.closed === q.closed && x.length === y.length && x.every((n, j) => {
      const m = y[j];
      return coord(n) === coord(m) && coord(n.in) === coord(m.in) && coord(n.out) === coord(m.out);
    });
  });
};
type Preview = { doc: Doc; items: Map<string, Path[]>; changed: Set<string>; before: number; after: number };

export function ShapeOptimizeDialog() {
  const open = useStore((s) => s.shapeOptimizeOpen);
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const [tolerance, setTolerance] = useState(0.01);
  const [angle, setAngle] = useState(15);
  const [curves, setCurves] = useState(true);
  const [smooth, setSmooth] = useState(false);
  const [strength, setStrength] = useState(50);
  const [smoothAngle, setSmoothAngle] = useState(50);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const vectors = useMemo(() => {
    const ids = new Set(selection);
    return doc.items.filter((i): i is VectorItem => ids.has(i.id) && i.kind === "vector" && !i.text && !i.barcode);
  }, [doc, selection]);
  const close = () => setState({ shapeOptimizeOpen: false, shapePreview: null });
  useEffect(() => {
    if (!open) setState({ shapePreview: null });
    return () => { if (getState().shapePreview) setState({ shapePreview: null }); };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPreview(null); setError("");
    if (!vectors.length) { setBusy(false); setState({ shapePreview: null }); return; }
    setBusy(true);
    const timer = window.setTimeout(async () => {
      try {
        const results = await Promise.all(vectors.map((v) => api.optimizeShapePaths(v.paths, tolerance, curves, angle, smooth ? strength / 100 : 0, smoothAngle)));
        if (cancelled) return;
        const items = new Map(vectors.map((v, i) => [v.id, results[i]]));
        const changed = new Set(vectors.filter((v, i) => !sameGeometry(v.paths, results[i])).map((v) => v.id));
        setPreview({ doc, items, changed, before: vectors.reduce((n, v) => n + count(v.paths), 0), after: results.reduce((n, p) => n + count(p), 0) });
        setState({ shapePreview: { doc, items } });
      } catch (e) { if (!cancelled) { setError(String(e)); setState({ shapePreview: null }); } }
      finally { if (!cancelled) setBusy(false); }
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [open, doc, vectors, tolerance, angle, curves, smooth, strength, smoothAngle]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [open]);
  if (!open) return null;
  const apply = () => {
    if (!preview || getState().doc !== preview.doc || !preview.changed.size) return;
    const items = doc.items.map((it) => {
      const paths = preview.items.get(it.id);
      if (!paths || !preview.changed.has(it.id) || it.kind !== "vector") return it;
      const { shape: _shape, ...rest } = it;
      return { ...rest, paths };
    });
    commit({ ...doc, items }, { shapeOptimizeOpen: false, shapePreview: null, nodeSel: [] });
  };
  return <div className="modal-back shape-optimize-back">
    <div className="modal edit-item-dialog" role="dialog" aria-label={t("Optimize Shapes")}>
      <header><h2>{t("Optimize Shapes")}</h2><button className="icon-btn" onClick={close}>✕</button></header>
      <div className="edit-item-body">
        <Num label={t("Maximum deviation")} unit="mm" value={tolerance} min={0.000001} max={10} step={0.001} digits={6} onChange={setTolerance} onTyping={setTolerance} />
        <Num label={t("Maximum turn for straight segments")} unit="°" value={angle} min={0} max={180} step={1} onChange={setAngle} onTyping={setAngle} />
        <Toggle label={t("Optimize Bézier curves")} value={curves} onChange={setCurves} />
        <Toggle label={t("Smooth contours")} value={smooth} onChange={setSmooth} />
        {smooth && <>
          <label className="field"><span className="field-label">{t("Smoothing strength")} · {strength}%</span>
            <input type="range" min={1} max={100} value={strength} onChange={(e) => setStrength(Number(e.target.value))} />
          </label>
          <Num label={t("Preserve corners above")} unit="°" value={smoothAngle} min={1} max={180} step={1} onChange={setSmoothAngle} onTyping={setSmoothAngle} />
          <small className="muted-text">{t("Smoothing runs after optimization. Its deviation is measured from the optimized contour. Paths that cannot be verified are left unchanged.")}</small>
        </>}
        <p className="muted-text">{t("Live preview: cyan shows the result and its nodes. Orange dashes show the original. Cancel restores the original shapes.")}</p>
        <p className="muted-text">{t("Only selected vector shapes are processed. Changed parametric shapes become editable paths. Text and barcodes are skipped.")}</p>
        <div role="status">{!vectors.length ? t("Select vector shapes to optimize first.") : busy ? t("Calculating…") : error ? error : preview ? t("Nodes {before} → {after}", { before: preview.before, after: preview.after }) : ""}</div>
        <div className="row"><button className="btn" onClick={close}>{t("Cancel")}</button><span className="spacer" />
          <button className="btn primary" disabled={busy || !preview?.changed.size} onClick={apply}>{t("Apply")}</button></div>
      </div>
    </div>
  </div>;
}
