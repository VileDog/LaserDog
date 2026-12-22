import { useEffect, useState } from "react";
import { roundSelectedNodes } from "../lib/actions/nodes";
import { setState, useStore } from "../lib/store";
import { t } from "../lib/i18n";
import { Num } from "./fields";

export function NodeRadiusDialog() {
  const open = useStore((s) => s.nodeRadiusOpen);
  const [radius, setRadius] = useState(1);
  const close = () => setState({ nodeRadiusOpen: false });
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [open]);
  if (!open) return null;
  return <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
    <div className="modal edit-item-dialog">
      <header><h2>{t("Round selected nodes")}</h2><button className="icon-btn" onClick={close}>✕</button></header>
      <div className="edit-item-body">
        <Num label={t("Corner radius")} unit="mm" value={radius} min={0.01} step={0.5} onChange={setRadius} />
        <div className="row"><button className="btn" onClick={close}>{t("Cancel")}</button><span className="spacer" />
          <button className="btn primary" onClick={() => { roundSelectedNodes(radius); close(); }}>{t("Apply")}</button></div>
      </div>
    </div>
  </div>;
}
