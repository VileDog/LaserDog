import { t } from "../lib/i18n";
import { useMemo, useState } from "react";
import { DEFAULT_BOX, fingerCount, layoutPanels, makeBox, oddFingerCount, type BoxParams } from "../lib/boxMaker";
import { DEFAULT_HEX, makeHexBox, type HexParams } from "../lib/hexBox";
import { commit, cutLayerFor, getState, newId, setState, toast, useStore } from "../lib/store";
import type { Item, Path } from "../lib/types";
import { Num, Segmented, useLengthUnit } from "./fields";
import { fmtDimsU, fmtSizeU } from "../lib/units";
import { CompartmentRow, TopView } from "./Compartments";

type BoxMode = "box" | "hex";

let remembered: BoxParams = DEFAULT_BOX;
let rememberedHex: HexParams = DEFAULT_HEX;
let rememberedMode: BoxMode = "box";

export function BoxMaker() {
  const open = useStore((s) => s.boxMakerOpen);
  const machine = useStore((s) => s.machine);
  const units = useLengthUnit("box.size");
  const [mode, setModeState] = useState<BoxMode>(rememberedMode);
  const setMode = (m: BoxMode) => { rememberedMode = m; setModeState(m); };
  const [p, setP] = useState<BoxParams>(remembered);
  const up = (patch: Partial<BoxParams>) => setP((o) => (remembered = { ...o, ...patch }));
  const [hp, setHp] = useState<HexParams>(rememberedHex);
  const uhp = (patch: Partial<HexParams>) => setHp((o) => (rememberedHex = { ...o, ...patch }));
  const box = useMemo(() => makeBox(p), [p]);
  const hex = useMemo(() => makeHexBox(hp), [hp]);
  const panels = mode === "box" ? box.panels : hex.panels;
  const warnings = mode === "box" ? box.warnings : hex.warnings;
  const kerf = mode === "box" ? p.kerf : hp.kerf;
  const spacing = mode === "box" ? p.spacing : hp.spacing;
  const bedW = machine?.bedW ?? 400, bedH = machine?.bedH ?? 400;
  const origins = useMemo(() => layoutPanels(panels, bedW - 20, spacing), [panels, bedW, spacing]);
  const boxManual = p.fingerCountW != null || p.fingerCountD != null || p.fingerCountH != null;
  const hexManual = hp.fingerCountSide != null || hp.fingerCountH != null;
  if (!open) return null;

  const extentW = Math.max(...panels.map((pn, i) => origins[i].x + pn.w));
  const extentH = Math.max(...panels.map((pn, i) => origins[i].y + pn.h));
  const fits = extentW <= bedW - 10 && extentH <= bedH - 10;

  const create = () => {
    try {
      // drawn at their real size: the layer's Kerf offset (half the kerf) makes the fit
      const { id: layerId, layers } = cutLayerFor(kerf / 2, "Box");
      const gid = newId("g");
      const items: Item[] = [];
      for (let i = 0; i < panels.length; i++) {
        const pn = panels[i];
        const o = origins[i];
        const paths: Path[] = pn.paths.map((path) => ({ ...path, pts: path.pts.map((q) => ({ x: q.x + o.x + 10, y: q.y + o.y + 10 })) }));
        items.push({ kind: "vector", id: newId(), layerId, name: `Box – ${pn.name}`, paths, groupId: gid });
      }
      const doc = getState().doc;
      commit({ ...doc, layers, items: [...doc.items, ...items] }, { activeLayerId: layerId, selection: items.map((i) => i.id), boxMakerOpen: false, tool: "select", view: "design" });
      const dims = mode === "box"
        ? fmtDimsU([box.outer.w, box.outer.d, box.outer.h], units)
        : fmtDimsU([hex.outer.across, hex.outer.height], units);
      toast(t("Added {length} box panels ({v} outside).{v2}", { length: String(items.length), v: dims, v2: String(fits ? "" : (" " + t("They extend past the work area — move or nest them before cutting."))) }));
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
          <span className="muted-text">
            {mode === "box"
              ? t("Finger-jointed box · tab-and-slot dividers · kerf compensated")
              : t("Hexagonal box · finger joints · kerf compensated")}
          </span>
          <button className="icon-btn" onClick={() => setState({ boxMakerOpen: false })}>✕</button>
        </header>
        <div className="box-body">
          <div className="box-form">
            <Segmented<BoxMode>
              value={mode}
              options={[["box", t("Rectangular")], ["hex", t("Hexagonal")]]}
              onChange={setMode}
            />
            {mode === "box" ? (
              <>
                <Segmented<"outside" | "inside">
                  value={p.inside ? "inside" : "outside"}
                  options={[["outside", t("Outside size")], ["inside", t("Inside size")]]}
                  onChange={(v) => up({ inside: v === "inside" })}
                />
                <div className="grid3">
                  <Num label={t("Length")} unit="mm" pick="box.size" value={p.width} min={10} step={1} onChange={(width) => up({ width })} />
                  <Num label={t("Width")} unit="mm" pick="box.size" value={p.depth} min={10} step={1} onChange={(depth) => up({ depth })} />
                  <Num label={t("Height")} unit="mm" pick="box.size" value={p.height} min={10} step={1} onChange={(height) => up({ height })} />
                </div>
                <div className="grid3">
                  <Num label={t("Thickness")} unit="mm" pick="box.thickness" value={p.thickness} min={0.5} step={0.5} onChange={(thickness) => up({ thickness })} hint={t("Measure your sheet with calipers — it is rarely the nominal size")} />
                  <Num label={t("Finger width")} unit="mm" pick="box.finger" value={p.finger} min={2} step={1} onChange={(finger) => up({ finger })} disabled={boxManual} hint={t("Target width; adjusted so every edge has an odd number of fingers")} />
                  <Num label={t("Kerf")} unit="mm" pick="box.kerf" value={p.kerf} min={0} step={0.01} onChange={(kerf) => up({ kerf })} hint={t("Width of material the beam removes. Half of it is set as the Kerf offset of the box's Cut layer, so tabs are cut bigger and slots smaller, for a snug press fit")} />
                </div>
                <div className="lid-pick">
                  <span className="field-label">{t("Finger count")}</span>
                  <Segmented<"auto" | "manual">
                    value={boxManual ? "manual" : "auto"}
                    options={[["auto", t("By finger width")], ["manual", t("Set finger count")]]}
                    onChange={(v) => v === "manual"
                      ? up({
                          fingerCountW: fingerCount(box.outer.w, p.finger, p.thickness),
                          fingerCountD: fingerCount(box.outer.d, p.finger, p.thickness),
                          fingerCountH: fingerCount(box.outer.h, p.finger, p.thickness),
                        })
                      : up({ fingerCountW: undefined, fingerCountD: undefined, fingerCountH: undefined })}
                  />
                </div>
                {boxManual && (
                  <div className="grid3">
                    <Num label={t("Fingers along length")} value={p.fingerCountW ?? 3} min={3} max={99} step={2} onChange={(v) => up({ fingerCountW: oddFingerCount(v) })} hint={t("Odd counts, evenly spaced along the edge. Even counts round up.")} />
                    <Num label={t("Fingers along width")} value={p.fingerCountD ?? 3} min={3} max={99} step={2} onChange={(v) => up({ fingerCountD: oddFingerCount(v) })} />
                    <Num label={t("Fingers along height")} value={p.fingerCountH ?? 3} min={3} max={99} step={2} onChange={(v) => up({ fingerCountH: oddFingerCount(v) })} />
                  </div>
                )}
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
                  <Num label={t("Part spacing")} unit="mm" pick="box.spacing" value={p.spacing} min={0} step={1} onChange={(spacing) => up({ spacing })} />
                  <div className="lid-pick">
                    <span className="field-label">{t("Lid")}</span>
                    <Segmented<"none" | "fitted" | "sliding">
                      value={p.slidingLid ? "sliding" : p.closedTop ? "fitted" : "none"}
                      options={[["none", t("None||lid")], ["fitted", t("Fitted")], ["sliding", t("Sliding")]]}
                      onChange={(v) => up({ closedTop: v === "fitted", slidingLid: v === "sliding" })}
                    />
                  </div>
                  <Num label={t("Lid hole Ø")} unit="mm" pick="box.hole" value={p.lidHole} min={0} max={300} step={1} disabled={!p.closedTop && !p.slidingLid} onChange={(lidHole) => up({ lidHole })} hint={t("Central hole in the lid for a screw or handle, mm (0 = none)")} />
                </div>
                <div className="box-facts">
                  <div><em>{t("Outside")}</em>{fmtDimsU([box.outer.w, box.outer.d, box.outer.h], units)}</div>
                  <div><em>{t("Inside")}</em>{fmtDimsU([box.outer.w - 2 * p.thickness, box.outer.d - 2 * p.thickness, box.outer.h - p.thickness - (p.slidingLid ? Math.max(p.thickness, 4) + p.thickness + 0.4 : p.closedTop ? p.thickness : 0)], units)}{p.slidingLid ? (" " + t("under the lid")) : ""}</div>
                  <div><em>{t("Parts")}</em>{box.panels.length}{" "}{t("panels · sheet")}{" "}{fmtSizeU(extentW, extentH, units)}</div>
                </div>
              </>
            ) : (
              <>
                <Segmented<"outside" | "inside">
                  value={hp.inside ? "inside" : "outside"}
                  options={[["outside", t("Outside size")], ["inside", t("Inside size")]]}
                  onChange={(v) => uhp({ inside: v === "inside" })}
                />
                <div className="grid3">
                  <Num label={t("Across flats")} unit="mm" pick="box.size" value={hp.across} min={10} step={1} onChange={(across) => uhp({ across })} hint={t("Distance between opposite walls — the hexagon's width across the flats")} />
                  <Num label={t("Height")} unit="mm" pick="box.size" value={hp.height} min={10} step={1} onChange={(height) => uhp({ height })} />
                </div>
                <div className="grid3">
                  <Num label={t("Thickness")} unit="mm" pick="box.thickness" value={hp.thickness} min={0.5} step={0.5} onChange={(thickness) => uhp({ thickness })} hint={t("Measure your sheet with calipers — it is rarely the nominal size")} />
                  <Num label={t("Finger width")} unit="mm" pick="box.finger" value={hp.finger} min={2} step={1} onChange={(finger) => uhp({ finger })} disabled={hexManual} hint={t("Target width; adjusted so every edge has an odd number of fingers")} />
                  <Num label={t("Kerf")} unit="mm" pick="box.kerf" value={hp.kerf} min={0} step={0.01} onChange={(kerf) => uhp({ kerf })} hint={t("Width of material the beam removes. Half of it is set as the Kerf offset of the box's Cut layer, so tabs are cut bigger and slots smaller, for a snug press fit")} />
                </div>
                <div className="lid-pick">
                  <span className="field-label">{t("Finger count")}</span>
                  <Segmented<"auto" | "manual">
                    value={hexManual ? "manual" : "auto"}
                    options={[["auto", t("By finger width")], ["manual", t("Set finger count")]]}
                    onChange={(v) => v === "manual"
                      ? uhp({
                          fingerCountSide: fingerCount(hex.outer.corners / 2, hp.finger, hp.thickness),
                          fingerCountH: fingerCount(hex.outer.height, hp.finger, hp.thickness),
                        })
                      : uhp({ fingerCountSide: undefined, fingerCountH: undefined })}
                  />
                </div>
                {hexManual && (
                  <div className="grid3">
                    <Num label={t("Fingers along side")} value={hp.fingerCountSide ?? 3} min={3} max={99} step={2} onChange={(v) => uhp({ fingerCountSide: oddFingerCount(v) })} hint={t("Odd counts, evenly spaced along the edge. Even counts round up.")} />
                    <Num label={t("Fingers along height")} value={hp.fingerCountH ?? 3} min={3} max={99} step={2} onChange={(v) => uhp({ fingerCountH: oddFingerCount(v) })} />
                  </div>
                )}
                <div className="grid3">
                  <Num label={t("Part spacing")} unit="mm" pick="box.spacing" value={hp.spacing} min={0} step={1} onChange={(spacing) => uhp({ spacing })} />
                  <div className="lid-pick">
                    <span className="field-label">{t("Lid")}</span>
                    <Segmented<"none" | "fitted">
                      value={hp.closedTop ? "fitted" : "none"}
                      options={[["none", t("None||lid")], ["fitted", t("Fitted")]]}
                      onChange={(v) => uhp({ closedTop: v === "fitted" })}
                    />
                  </div>
                  <Num label={t("Lid hole Ø")} unit="mm" pick="box.hole" value={hp.lidHole} min={0} max={300} step={1} disabled={!hp.closedTop} onChange={(lidHole) => uhp({ lidHole })} hint={t("Central hole in the lid for a screw or handle, mm (0 = none)")} />
                </div>
                <div className="box-facts">
                  <div><em>{t("Outside")}</em>{fmtDimsU([hex.outer.across, hex.outer.height], units)}</div>
                  <div><em>{t("Inside")}</em>{fmtDimsU([hex.inner.across, hex.inner.height], units)}</div>
                  <div><em>{t("Parts")}</em>{panels.length}{" "}{t("panels · sheet")}{" "}{fmtSizeU(extentW, extentH, units)}</div>
                </div>
              </>
            )}
            {warnings.map((w) => <div key={w} className="warning">⚠ {w}</div>)}
            {!fits && <div className="warning">{t("⚠ The parts don't fit this machine's")}{" "}{fmtSizeU(bedW, bedH, units)}{" "}{t("work area in one go.")}</div>}
          </div>
          <div className="box-preview">
            <svg width={PW} height={PH} viewBox={`0 0 ${PW} ${PH}`}>
              {panels.map((pn, i) => {
                const o = origins[i];
                const d = pn.paths
                  .map((path) => path.pts.map((q, j) => `${j ? "L" : "M"}${((q.x + o.x) * k + 4).toFixed(2)} ${((q.y + o.y) * k + 4).toFixed(2)}`).join("") + "Z")
                  .join("");
                const labelSize = Math.min(11, Math.max(6, ((pn.w * k) - 6) / (Math.max(pn.name.length, 1) * 0.58)));
                return (
                  <g key={i}>
                    <path d={d} style={{ fill: "color-mix(in srgb, var(--accent) 16%, transparent)", stroke: "var(--accent)" }} strokeWidth={1} fillRule="evenodd" />
                    <text x={(o.x + pn.w / 2) * k + 4} y={(o.y + pn.h / 2) * k + 8} textAnchor="middle" fontSize={labelSize} style={{ fill: "var(--muted)" }}>{pn.name}</text>
                  </g>
                );
              })}
            </svg>
          </div>
        </div>
        <footer>
          <button className="btn" onClick={() => {
            if (mode === "box") { setP(DEFAULT_BOX); remembered = DEFAULT_BOX; }
            else { setHp(DEFAULT_HEX); rememberedHex = DEFAULT_HEX; }
          }}>{t("Reset")}</button>
          <span className="spacer" />
          <button className="btn" onClick={() => setState({ boxMakerOpen: false })}>{t("Cancel")}</button>
          <button className="btn primary" onClick={create}>{t("Add {n} panels to the design", { n: panels.length })}</button>
        </footer>
      </div>
    </div>
  );
}
