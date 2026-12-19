import { t } from "../lib/i18n";
import { useMemo, useState } from "react";
import { DEFAULT_BOX, layoutPanels, makeBox, type BoxParams } from "../lib/boxMaker";
import { commit, cutLayerFor, getState, newId, setState, toast, useStore } from "../lib/store";
import type { Item, Path } from "../lib/types";
import { Num, Segmented } from "./fields";
import { fmtDimsU, fmtSizeU } from "../lib/units";
import { CompartmentRow, TopView } from "./Compartments";

let remembered: BoxParams = DEFAULT_BOX;

export function BoxMaker() {
  const open = useStore((s) => s.boxMakerOpen);
  const machine = useStore((s) => s.machine);
  const units = useStore((s) => s.units);
  const [p, setP] = useState<BoxParams>(remembered);
  const up = (patch: Partial<BoxParams>) => setP((o) => (remembered = { ...o, ...patch }));
  const box = useMemo(() => makeBox(p), [p]);
  const bedW = machine?.bedW ?? 400, bedH = machine?.bedH ?? 400;
  const origins = useMemo(() => layoutPanels(box.panels, bedW - 20, p.spacing), [box, bedW, p.spacing]);
  if (!open) return null;

  const extentW = Math.max(...box.panels.map((pn, i) => origins[i].x + pn.w));
  const extentH = Math.max(...box.panels.map((pn, i) => origins[i].y + pn.h));
  const fits = extentW <= bedW - 10 && extentH <= bedH - 10;

  const create = () => {
    try {
      // drawn at their real size: the layer's Kerf offset (half the kerf) makes the fit
      const { id: layerId, layers } = cutLayerFor(p.kerf / 2, "Box");
      const gid = newId("g");
      const items: Item[] = [];
      for (let i = 0; i < box.panels.length; i++) {
        const pn = box.panels[i];
        const o = origins[i];
        const paths: Path[] = pn.paths.map((path) => ({ ...path, pts: path.pts.map((q) => ({ x: q.x + o.x + 10, y: q.y + o.y + 10 })) }));
        items.push({ kind: "vector", id: newId(), layerId, name: `Box – ${pn.name}`, paths, groupId: gid });
      }
      const doc = getState().doc;
      commit({ ...doc, layers, items: [...doc.items, ...items] }, { activeLayerId: layerId, selection: items.map((i) => i.id), boxMakerOpen: false, tool: "select", view: "design" });
      toast(t("Added {length} box panels ({v} outside).{v2}", { length: String(items.length), v: String(fmtDimsU([box.outer.w, box.outer.d, box.outer.h], units)), v2: String(fits ? "" : (" " + t("They extend past the work area — move or nest them before cutting."))) }));
    } catch (e) {
      toast(String(e), "error");
    }
  };

  // preview scale
  const PW = 460, PH = 300;
  const k = Math.min(PW / Math.max(extentW, 1), PH / Math.max(extentH, 1)) * 0.95;

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && setState({ boxMakerOpen: false })}>
      <div className="modal box-maker">
        <header>
          <h2>{t("Box Maker")}</h2>
          <span className="muted-text">{t("Finger-jointed box · tab-and-slot dividers · kerf compensated")}</span>
          <button className="icon-btn" onClick={() => setState({ boxMakerOpen: false })}>✕</button>
        </header>
        <div className="box-body">
          <div className="box-form">
            <Segmented<"outside" | "inside">
              value={p.inside ? "inside" : "outside"}
              options={[["outside", t("Outside size")], ["inside", t("Inside size")]]}
              onChange={(v) => up({ inside: v === "inside" })}
            />
            <div className="grid3">
              <Num label={t("Length")} unit="mm" value={p.width} min={10} step={1} onChange={(width) => up({ width })} />
              <Num label={t("Width")} unit="mm" value={p.depth} min={10} step={1} onChange={(depth) => up({ depth })} />
              <Num label={t("Height")} unit="mm" value={p.height} min={10} step={1} onChange={(height) => up({ height })} />
            </div>
            <div className="grid3">
              <Num label={t("Thickness")} unit="mm" value={p.thickness} min={0.5} step={0.5} onChange={(thickness) => up({ thickness })} hint={t("Measure your sheet with calipers — it is rarely the nominal size")} />
              <Num label={t("Finger width")} unit="mm" value={p.finger} min={2} step={1} onChange={(finger) => up({ finger })} hint={t("Target width; adjusted so every edge has an odd number of fingers")} />
              <Num label={t("Kerf")} unit="mm" value={p.kerf} min={0} step={0.01} onChange={(kerf) => up({ kerf })} hint={t("Width of material the beam removes. Half of it is set as the Kerf offset of the box's Cut layer, so tabs are cut bigger and slots smaller, for a snug press fit")} />
            </div>
            <div className="grid3">
              <Num label={t("Dividers front→back")} value={p.dividersX} min={0} max={12} step={1} onChange={(v) => up({ dividersX: Math.round(v), colWidths: undefined })} hint={t("Walls running front to back — they split the length into columns. Tabs go into the floor and the front/back walls")} />
              <Num label={t("Dividers left→right")} value={p.dividersY} min={0} max={12} step={1} onChange={(v) => up({ dividersY: Math.round(v), rowDepths: undefined })} hint={t("Walls running side to side — they split the width into rows. Tabs go into the floor and the side walls. Where the two sets cross they slot together egg-crate style")} />
              <div className="cells-fact"><em>{t("Compartments")}</em><b>{(p.dividersX + 1) * (p.dividersY + 1)}</b></div>
            </div>
            {(p.dividersX > 0 || p.dividersY > 0) && (
              <>
                <TopView box={box} t={p.thickness} onCols={(colWidths) => up({ colWidths })} onRows={(rowDepths) => up({ rowDepths })} />
                {p.dividersX > 0 && (
                  <CompartmentRow label={t("Column widths, left → right ({units}, blank = auto)", { units: String(units) })} sizes={box.cols} wanted={p.colWidths} onChange={(colWidths) => up({ colWidths })} />
                )}
                {p.dividersY > 0 && (
                  <CompartmentRow label={t("Row depths, front → back ({units}, blank = auto)", { units: String(units) })} sizes={box.rows} wanted={p.rowDepths} onChange={(rowDepths) => up({ rowDepths })} />
                )}
              </>
            )}
            <div className="grid3">
              <Num label={t("Part spacing")} unit="mm" value={p.spacing} min={0} step={1} onChange={(spacing) => up({ spacing })} />
              <div className="lid-pick">
                <span className="field-label">{t("Lid")}</span>
                <Segmented<"none" | "fitted" | "sliding">
                  value={p.slidingLid ? "sliding" : p.closedTop ? "fitted" : "none"}
                  options={[["none", t("None||lid")], ["fitted", t("Fitted")], ["sliding", t("Sliding")]]}
                  onChange={(v) => up({ closedTop: v === "fitted", slidingLid: v === "sliding" })}
                />
              </div>
            </div>
            <div className="box-facts">
              <div><em>{t("Outside")}</em>{fmtDimsU([box.outer.w, box.outer.d, box.outer.h], units)}</div>
              <div><em>{t("Inside")}</em>{fmtDimsU([box.outer.w - 2 * p.thickness, box.outer.d - 2 * p.thickness, box.outer.h - p.thickness - (p.slidingLid ? Math.max(p.thickness, 4) + p.thickness + 0.4 : p.closedTop ? p.thickness : 0)], units)}{p.slidingLid ? (" " + t("under the lid")) : ""}</div>
              <div><em>{t("Parts")}</em>{box.panels.length}{" "}{t("panels · sheet")}{" "}{fmtSizeU(extentW, extentH, units)}</div>
            </div>
            {box.warnings.map((w) => <div key={w} className="warning">⚠ {w}</div>)}
            {!fits && <div className="warning">{t("⚠ The parts don't fit this machine's")}{" "}{fmtSizeU(bedW, bedH, units)}{" "}{t("work area in one go.")}</div>}
          </div>
          <div className="box-preview">
            <svg width={PW} height={PH} viewBox={`0 0 ${PW} ${PH}`}>
              {box.panels.map((pn, i) => {
                const o = origins[i];
                const d = pn.paths
                  .map((path) => path.pts.map((q, j) => `${j ? "L" : "M"}${((q.x + o.x) * k + 4).toFixed(2)} ${((q.y + o.y) * k + 4).toFixed(2)}`).join("") + "Z")
                  .join("");
                return (
                  <g key={pn.name}>
                    <path d={d} style={{ fill: "color-mix(in srgb, var(--accent) 16%, transparent)", stroke: "var(--accent)" }} strokeWidth={1} fillRule="evenodd" />
                    <text x={(o.x + pn.w / 2) * k + 4} y={(o.y + pn.h / 2) * k + 8} textAnchor="middle" fontSize={11} style={{ fill: "var(--muted)" }}>{pn.name}</text>
                  </g>
                );
              })}
            </svg>
          </div>
        </div>
        <footer>
          <button className="btn" onClick={() => { setP(DEFAULT_BOX); remembered = DEFAULT_BOX; }}>{t("Reset")}</button>
          <span className="spacer" />
          <button className="btn" onClick={() => setState({ boxMakerOpen: false })}>{t("Cancel")}</button>
          <button className="btn primary" onClick={create}>{t("Add {n} panels to the design", { n: box.panels.length })}</button>
        </footer>
      </div>
    </div>
  );
}
