import { useLayoutEffect, useMemo, useState } from "react";
import { roundedNodePaths, setPaths } from "../lib/actions/nodes";
import { getState, setState, useStore } from "../lib/store";
import { t } from "../lib/i18n";
import { Num, Toggle } from "./fields";

const close = () => setState({ nodeRadiusOpen: false, shapePreview: null });

export function NodeRadiusDialog() {
  const open = useStore((s) => s.nodeRadiusOpen);
  const [radius, setRadius] = useState(1);
  return open ? <RadiusPanel radius={radius} onChange={setRadius} /> : null;
}

function RadiusPanel({ radius, onChange }: { radius: number; onChange: (v: number) => void }) {
  const doc = useStore((s) => s.doc);
  const id = useStore((s) => s.selection[0]);
  const keys = useStore((s) => s.nodeSel);
  const [invert, setInvert] = useState(false);
  const [typing, setTyping] = useState<number | null>(null);
  const mm = typing ?? radius;
  const paths = useMemo(() => {
    const item = doc.items.find((i) => i.id === id);
    return item?.kind === "vector" ? roundedNodePaths(item, keys, mm, invert) : null;
  }, [doc, id, keys, mm, invert]);

  useLayoutEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); close(); }
    };
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      if (getState().shapePreview?.rounding) setState({ shapePreview: null });
    };
  }, []);
  useLayoutEffect(() => {
    setState({ shapePreview: paths ? { doc, items: new Map([[id, paths]]), rounding: true } : null });
  }, [doc, id, paths]);

  const apply = () => {
    if (!paths || getState().doc !== doc) return;
    setPaths(id, paths, { nodeSel: [], nodeRadiusOpen: false, shapePreview: null });
  };
  return <div className="modal-back node-radius-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
    <div className="modal node-radius-dialog" role="dialog" aria-modal="true" aria-label={t("Round selected nodes")}>
      <header><h2>{t("Round selected nodes")}</h2><button className="icon-btn" aria-label={t("Cancel")} onClick={close}>✕</button></header>
      <div className="edit-item-body" onBlurCapture={() => setTyping(null)}>
        <Num label={t("Corner radius")} unit="mm" value={radius} min={0.01} step={0.5}
          onTyping={setTyping} onChange={(v) => { setTyping(null); onChange(v); }} />
        <Toggle label={t("Invert")} value={invert} onChange={setInvert}
          hint={t("Cut a circular notch centered on each selected node.")} />
        {!paths && <small className="muted-text" role="status">{t("Select sharp nodes between two straight segments.")}</small>}
        <div className="row"><button className="btn" onClick={close}>{t("Cancel")}</button><span className="spacer" />
          <button className="btn primary" disabled={!paths} onClick={apply}>{t("Apply")}</button></div>
      </div>
    </div>
  </div>;
}
