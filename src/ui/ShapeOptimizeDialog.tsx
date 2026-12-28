import { useEffect, useMemo, useState } from "react";
import { t } from "../lib/i18n";
import { commit, getState, setState, useStore } from "../lib/store";
import type { CurveNode, Doc, Path, ShapeSpec, VectorItem } from "../lib/types";
import { Num, Toggle } from "./fields";
import type { OptimizationResult, Request as OptimizeRequest } from "../lib/nodeOptimizer/optimize";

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
type Preview = { doc: Doc; items: Map<string, Path[]>; changed: Set<string>; circles: Map<string, ShapeSpec>; circleCount: number; before: number; after: number };

export function ShapeOptimizeDialog() {
  const open = useStore((s) => s.shapeOptimizeOpen);
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const [nodeMode, setNodeMode] = useState(false);
  const [tolerance, setTolerance] = useState(0.01);
  const [detectCircles, setDetectCircles] = useState(false);
  // Follow the regular tolerance until a separate value is typed.
  const [circleTolerance, setCircleTolerance] = useState<number | null>(null);
  const [antiAlias, setAntiAlias] = useState(true);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const vectors = useMemo(() => {
    const ids = new Set(selection);
    return doc.items.filter((i): i is VectorItem => ids.has(i.id) && i.kind === "vector" && i.paths.length > 0 && !i.barcode);
  }, [doc, selection]);
  const close = () => setState({ shapeOptimizeOpen: false, shapePreview: null });
  useEffect(() => {
    if (!open) setState({ shapePreview: null });
    return () => { if (getState().shapePreview) setState({ shapePreview: null }); };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let worker: Worker | undefined;
    setState({ shapePreview: null });
    setPreview(null); setError("");
    if (!vectors.length) { setBusy(false); return; }
    setBusy(true);
    const timer = window.setTimeout(async () => {
      try {
        const { groups: results, shapes, circleCount } = await new Promise<OptimizationResult>((resolve, reject) => {
          worker = new Worker(new URL("../lib/nodeOptimizer/worker.ts", import.meta.url), { type: "module" });
          worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data);
          worker.onerror = (e) => reject(new Error(e.message || "Node Optimizer failed"));
          worker.postMessage({
            groups: vectors.map(v => v.paths), tolerance, hybrid: !nodeMode, antiAlias,
            circles: detectCircles, circleTolerance: circleTolerance ?? tolerance,
          } satisfies OptimizeRequest);
        });
        if (cancelled) return;
        const items = new Map(vectors.map((v, i) => [v.id, results[i]]));
        const circles = new Map<string, ShapeSpec>();
        shapes.forEach((shape, i) => { if (shape) circles.set(vectors[i].id, shape); });
        const changed = new Set(vectors.filter((v, i) => !sameGeometry(v.paths, results[i]) ||
          (circles.has(v.id) && v.shape?.type !== "ellipse")).map(v => v.id));
        setPreview({ doc, items, changed, circles, circleCount, before: vectors.reduce((n, v) => n + count(v.paths), 0), after: results.reduce((n, p) => n + count(p), 0) });
        setState({ shapePreview: { doc, items } });
      } catch (e) { if (!cancelled) { setError(String(e)); setState({ shapePreview: null }); } }
      finally { worker?.terminate(); if (!cancelled) setBusy(false); }
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); worker?.terminate(); };
  }, [open, doc, vectors, nodeMode, tolerance, antiAlias, detectCircles, circleTolerance]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [open]);
  if (!open) return null;
  const apply = () => {
    if (!preview || busy || getState().doc !== preview.doc || !preview.changed.size) return;
    const items = doc.items.map((it) => {
      const paths = preview.items.get(it.id);
      if (!paths || !preview.changed.has(it.id) || it.kind !== "vector") return it;
      const { shape: _shape, text: _text, ...rest } = it;
      const shape = preview.circles.get(it.id);
      return shape ? { ...rest, paths, shape } : { ...rest, paths };
    });
    commit({ ...doc, items }, { shapeOptimizeOpen: false, shapePreview: null, nodeSel: [] });
  };
  return <div className="modal-back shape-optimize-back">
    <div className="modal edit-item-dialog" role="dialog" aria-label={t("Optimize Shapes")}>
      <header><h2>{t("Optimize Shapes")}</h2><button className="icon-btn" onClick={close}>✕</button></header>
      <div className="edit-item-body">
        <label className="field">
          <span className="field-label">{t("Algorithm")}</span>
          <select value={nodeMode ? "nodes" : "shapes"} onChange={(e) => setNodeMode(e.target.value === "nodes")}>
            <option value="shapes">{t("LaserDog · Adaptive")}</option>
            <option value="nodes">{t("PiLight · Text and traced outlines")}</option>
          </select>
        </label>
        <Num label={t("Maximum deviation")} unit="mm" value={tolerance} min={0.000001} max={10} step={0.001} digits={6} onChange={setTolerance} onTyping={setTolerance} />
        {!nodeMode && <Toggle label={t("Anti-aliasing")} value={antiAlias} onChange={setAntiAlias}
          hint={t("Smooth repeated steps in traced edges before fitting curves. Maximum deviation is measured from the original outline.")} />}
        {!nodeMode && <Toggle label={t("Recognize circles")} value={detectCircles} onChange={setDetectCircles}
          hint={t("Replace nearly circular closed outlines within the maximum deviation. Standalone circles remain editable. Holes stay in their shapes.")} />}
        {!nodeMode && detectCircles && <Num label={t("Maximum circle deviation")} unit="mm" value={circleTolerance ?? tolerance}
          min={0.000001} max={10} step={0.01} digits={6} onChange={setCircleTolerance} onTyping={setCircleTolerance}
          hint={t("Measured from the original outline. This setting affects only circle recognition.")} />}
        <p className="muted-text">{t("Live preview: cyan shows the result and its nodes. Orange dashes show the original. Cancel restores the original shapes.")}</p>
        {vectors.some((v) => v.text && (!preview || preview.changed.has(v.id))) && <div className="warning" role="alert">{t("Apply converts changed text to curves. Undo restores editable text.")}</div>}
        <div role="status">{!vectors.length ? t("Select vector shapes to optimize first.") : busy ? t("Calculating…") : error ? error : preview ? t("Nodes {before} → {after}", { before: preview.before, after: preview.after }) : ""}</div>
        {!nodeMode && detectCircles && preview && <div role="status">{t("Circles detected: {count}", { count: preview.circleCount })}</div>}
        <div className="row"><button className="btn" onClick={close}>{t("Cancel")}</button><span className="spacer" />
          <button className="btn primary" disabled={busy || !!error || !preview?.changed.size} onClick={apply}>{t("Apply")}</button></div>
      </div>
    </div>
  </div>;
}
