import { t } from "../lib/i18n";
import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { DEFAULT_BOX, fingerCount, layoutPanels, makeBox, oddFingerCount, type BoxParams } from "../lib/boxMaker";
import { DEFAULT_HEX, makeHexBox, type HexParams } from "../lib/hexBox";
import { DEFAULT_CURVED, makeCurvedBox, type CurvedBoxParams, type CutType } from "../lib/curvedBox";
import { commit, cutLayerFor, getState, newId, setState, toast, useStore } from "../lib/store";
import type { Item, Path } from "../lib/types";
import { Num, PopSelect, Segmented, useLengthUnit } from "./fields";
import { fmtDimsU, fmtSizeU } from "../lib/units";
import { CompartmentRow, TopView } from "./Compartments";

const CurvedBox3D = lazy(() => import("./CurvedBox3D"));
const Box3D = lazy(() => import("./Box3D"));

type BoxMode = "box" | "hex" | "curved";

let remembered: BoxParams = DEFAULT_BOX;
let rememberedHex: HexParams = DEFAULT_HEX;
let rememberedCurved: CurvedBoxParams = DEFAULT_CURVED;
let rememberedMode: BoxMode = "box";

export function BoxMaker() {
  const open = useStore((s) => s.boxMakerOpen);
  const machine = useStore((s) => s.machine);
  const units = useLengthUnit("box.size");
  const [mode, setModeState] = useState<BoxMode>(rememberedMode);
  const setMode = (m: BoxMode) => {
    rememberedMode = m;
    setModeState(m);
    setHideLid(false);
    resetView();
  };
  const [p, setP] = useState<BoxParams>(remembered);
  const up = (patch: Partial<BoxParams>) => setP((o) => (remembered = { ...o, ...patch }));
  const [hp, setHp] = useState<HexParams>(rememberedHex);
  const uhp = (patch: Partial<HexParams>) => setHp((o) => (rememberedHex = { ...o, ...patch }));
  const [cp, setCp] = useState<CurvedBoxParams>(rememberedCurved);
  const ucp = (patch: Partial<CurvedBoxParams>) => setCp((o) => (rememberedCurved = { ...o, ...patch }));
  const [show3D, setShow3D] = useState(false);
  const [hideLid, setHideLid] = useState(false);
  const box = useMemo(() => makeBox(p), [p]);
  const hex = useMemo(() => makeHexBox(hp), [hp]);
  const curved = useMemo(() => makeCurvedBox(cp), [cp]);
  const panels = mode === "box" ? box.panels : mode === "hex" ? hex.panels : curved.panels;
  const warnings = mode === "box" ? box.warnings : mode === "hex" ? hex.warnings : curved.warnings;
  const kerf = mode === "box" ? p.kerf : mode === "hex" ? hp.kerf : cp.kerf;
  const spacing = mode === "box" ? p.spacing : mode === "hex" ? hp.spacing : cp.spacing;
  const bedW = machine?.bedW ?? 400, bedH = machine?.bedH ?? 400;
  const origins = useMemo(() => {
    if (mode === "curved" && cp.closedTop) {
      const [bottom, wall, lid] = panels;
      const [basePos, lidPos, wallPos] = layoutPanels([bottom, lid, wall], Math.max(bedW - 20, bottom.w + spacing + lid.w), spacing);
      return [basePos, wallPos, lidPos];
    }
    return layoutPanels(panels, bedW - 20, spacing);
  }, [panels, bedW, spacing, mode, cp.closedTop]);
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const resetView = () => setView({ x: 0, y: 0, zoom: 1 });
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
        : mode === "hex" ? fmtDimsU([hex.outer.across, hex.outer.height], units)
        : fmtDimsU([curved.outer.w, curved.outer.d, curved.outer.h], units);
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
              : mode === "hex" ? t("Hexagonal box · finger joints · kerf compensated")
              : t("Curved box · kerf-bent wall · finger joints")}
          </span>
          <button className="icon-btn" onClick={() => setState({ boxMakerOpen: false })}>✕</button>
        </header>
        <div className="box-body">
          <div className="box-form">
            <Segmented<BoxMode>
              value={mode}
              options={[["box", t("Rectangular")], ["hex", t("Hexagonal")], ["curved", t("Curved")]]}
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
                      options={[["none", t("Open||box")], ["fitted", t("Closed||box")], ["sliding", t("Sliding")]]}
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
            ) : mode === "hex" ? (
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
                      options={[["none", t("Open||box")], ["fitted", t("Closed||box")]]}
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
            ) : (
              <>
                <Segmented<"outside" | "inside">
                  value={cp.inside ? "inside" : "outside"}
                  options={[["outside", t("Outside size")], ["inside", t("Inside size")]]}
                  onChange={(v) => ucp({ inside: v === "inside" })}
                />
                <div className="grid3">
                  <Num label={t("Length")} unit="mm" pick="box.size" value={cp.width} min={10} step={1} onChange={(width) => ucp({ width })} />
                  <Num label={t("Width")} unit="mm" pick="box.size" value={cp.depth} min={10} step={1} onChange={(depth) => ucp({ depth })} />
                  <Num label={t("Height")} unit="mm" pick="box.size" value={cp.height} min={10} step={1} onChange={(height) => ucp({ height })} />
                </div>
                <div className="grid3">
                  <Num label={t("Thickness")} unit="mm" pick="box.thickness" value={cp.thickness} min={0.5} step={0.5} onChange={(thickness) => ucp({ thickness })} hint={t("Measure your sheet with calipers — it is rarely the nominal size")} />
                  <Num label={t("Finger width")} unit="mm" pick="box.finger" value={cp.finger} min={2} step={1} onChange={(finger) => ucp({ finger })} hint={t("Target width; adjusted so each edge has an odd number of fingers")} />
                  <Num label={t("Bend radius")} unit="mm" pick="box.radius" value={cp.radius} min={1} step={1} onChange={(radius) => ucp({ radius })} hint={t("Radius of the rounded corners. Test a bend on scrap before cutting the whole box.")} />
                </div>
                <div className="grid3">
                  <div className="lid-pick">
                    <span className="field-label" title={t("Selected corners use the larger radius; the other corners use a tighter bend.")}>{t("Large-radius corners")}</span>
                    <Segmented<"1" | "2" | "4">
                      value={String(cp.bends) as "1" | "2" | "4"}
                      options={[["1", "1"], ["2", "2"], ["4", "4"]]}
                      onChange={(bends) => ucp({ bends: Number(bends) as 1 | 2 | 4 })}
                    />
                  </div>
                  <Num label={t("Horizontal kerf spacing")} unit="mm" pick="box.horizontalKerfSpacing" value={cp.kerfPitch} min={0.6} step={0.1} onChange={(kerfPitch) => ucp({ kerfPitch })} hint={t("Distance between relief-cut columns in each bend")} />
                  <Num label={t("Vertical kerf spacing")} unit="mm" pick="box.verticalKerfSpacing" value={cp.verticalKerfSpacing} min={0.1} step={0.1} onChange={(verticalKerfSpacing) => ucp({ verticalKerfSpacing })} hint={t("Distance between relief cuts along the wall height")} />
                  <Num label={t("Vertical cut rows")} pick="box.cutRows" value={cp.cutRows} min={1} max={20} step={1} onChange={(cutRows) => ucp({ cutRows: Math.round(cutRows) })} hint={t("Number of alternating cut rows along the wall height")} />
                </div>
                <div className="grid3">
                  <PopSelect label={t("Cut shape")} value={cp.cutType} onChange={(cutType) => ucp({ cutType: cutType as CutType })} options={([
                    ["line", t("Straight line")], ["rectangle", t("Rectangle")], ["wave", t("Arc")],
                  ] as [string, string][]).map(([value, label]) => ({ value, label }))} />
                  {cp.cutType === "rectangle" && <Num label={t("Cut width")} unit="mm" pick="box.cutWidth" value={cp.cutWidth} min={0.2} step={0.1} onChange={(cutWidth) => ucp({ cutWidth })} hint={t("Width of each rectangular relief cut")} />}
                  <Num label={t("Kerf")} unit="mm" pick="box.kerf" value={cp.kerf} min={0} step={0.01} onChange={(kerf) => ucp({ kerf })} hint={t("Width of material the beam removes. Half of it is set as the Kerf offset of the box's Cut layer.")} />
                </div>
                <div className="grid3">
                  <Num label={t("Part spacing")} unit="mm" pick="box.spacing" value={cp.spacing} min={0} step={1} onChange={(spacing) => ucp({ spacing })} />
                  <div className="lid-pick">
                    <span className="field-label">{t("Lid")}</span>
                    <Segmented<"open" | "closed">
                      value={cp.closedTop ? "closed" : "open"}
                      options={[["open", t("Open||box")], ["closed", t("Closed||box")]]}
                      onChange={(v) => ucp({ closedTop: v === "closed" })}
                    />
                  </div>
                  <div className="cells-fact"><em>{t("Parts")}</em><b>{panels.length}</b></div>
                  <div className="cells-fact"><em>{t("Bend cuts")}</em><b>{Math.max(0, (curved.panels[1]?.paths.length ?? 1) - 1)}</b></div>
                </div>
                <div className="box-facts">
                  <div><em>{t("Outside")}</em>{fmtDimsU([curved.outer.w, curved.outer.d, curved.outer.h], units)}</div>
                  <div className="muted-text">{t(cp.closedTop ? "Glue the wrap wall to the base and lid, then glue its end seam." : "Glue the wrap wall to the base and glue its end seam.")}</div>
                </div>
              </>
            )}
            {warnings.map((w) => <div key={w} className="warning">⚠ {w}</div>)}
            {!fits && <div className="warning">{t("⚠ The parts don't fit this machine's")}{" "}{fmtSizeU(bedW, bedH, units)}{" "}{t("work area in one go.")}</div>}
          </div>
          <div className="box-preview">
            <button className="btn small" onClick={() => setShow3D((shown) => !shown)}>{show3D ? t("Show cut layout") : t("Show 3D model")}</button>
            {show3D && mode === "box" && (p.closedTop || p.slidingLid) && (
              <button className="btn small" onClick={() => setHideLid((hidden) => !hidden)}>
                {hideLid ? t("Show lid") : t("Hide lid")}
              </button>
            )}
            {show3D ? (
              <Suspense fallback={<div className="curved-box-3d muted-text">{t("Loading 3D preview…")}</div>}>
                {mode === "curved" ? <CurvedBox3D params={cp} />
                  : mode === "box" ? <Box3D model={box} thickness={p.thickness} hideLid={hideLid} />
                  : <Box3D model={hex} thickness={hp.thickness} />}
              </Suspense>
            ) : <svg width={PW} height={PH} className="box-layout" viewBox={`0 0 ${PW} ${PH}`}
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = { id: e.pointerId, x: e.clientX - view.x, y: e.clientY - view.y };
              }}
              onPointerMove={(e) => {
                const start = drag.current;
                if (start?.id === e.pointerId) setView({ ...view, x: e.clientX - start.x, y: e.clientY - start.y });
              }}
              onLostPointerCapture={() => { drag.current = null; }}
              onDoubleClick={resetView}
              onWheel={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const x = e.clientX - rect.left, y = e.clientY - rect.top;
                setView((old) => {
                  const zoom = Math.max(1, Math.min(20, old.zoom * Math.exp(-e.deltaY * 0.0015)));
                  return { zoom, x: x - (x - old.x) * zoom / old.zoom, y: y - (y - old.y) * zoom / old.zoom };
                });
              }}>
              <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
                {panels.map((pn, i) => {
                  const o = origins[i];
                  const labelSize = Math.min(11, Math.max(6, ((pn.w * k) - 6) / (Math.max(pn.name.length, 1) * 0.58)));
                  return (
                    <g key={i}>
                      {pn.paths.map((path, j) => {
                        const d = path.pts.map((q, n) => `${n ? "L" : "M"}${((q.x + o.x) * k + 4).toFixed(2)} ${((q.y + o.y) * k + 4).toFixed(2)}`).join("") + (path.closed ? "Z" : "");
                        return <path key={j} d={d} style={{ fill: path.closed ? "color-mix(in srgb, var(--accent) 16%, transparent)" : "none", stroke: "var(--accent)" }} strokeWidth={1} vectorEffect="non-scaling-stroke" fillRule="evenodd" />;
                      })}
                      <text x={(o.x + pn.w / 2) * k + 4} y={(o.y + pn.h / 2) * k + 8} textAnchor="middle" fontSize={labelSize} style={{ fill: "var(--muted)" }}>{pn.name}</text>
                    </g>
                  );
                })}
              </g>
              </svg>}
          </div>
        </div>
        <footer>
          <button className="btn" onClick={() => {
            resetView();
            if (mode === "box") { setP(DEFAULT_BOX); remembered = DEFAULT_BOX; }
            else if (mode === "hex") { setHp(DEFAULT_HEX); rememberedHex = DEFAULT_HEX; }
            else { setCp(DEFAULT_CURVED); rememberedCurved = DEFAULT_CURVED; }
          }}>{t("Reset")}</button>
          <span className="spacer" />
          <button className="btn" onClick={() => setState({ boxMakerOpen: false })}>{t("Cancel")}</button>
          <button className="btn primary" onClick={create}>{t("Add {n} panels to the design", { n: panels.length })}</button>
        </footer>
      </div>
    </div>
  );
}
