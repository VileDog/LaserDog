// Tools ▸ Material Test…: choose what changes down the rows and across the columns, the ranges, and the cell
// layout; labels are engraved with the grid. A picture on the left shows roughly how it will come out. The test is
// on a page of its own while the window is open, so Frame and Start burn it and closing leaves nothing in the
// design (lib/actions/materialTest.ts); Add to Project keeps a copy, one layer per square.
import { t } from "../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { getState, setState, switchPage, toast, useStore } from "../lib/store";
import { patchMachine } from "../lib/machineSettings";
import { addTestToProject, closeTestPage, frameJob, openTestPage, showTest, startJob, stopLaser, type TestPageRef, type TestPlace } from "../lib/actions";
import { defaultAxis, fixedBase, freshCut, fromPreset, labelWidth, PARAM_INFO, planTest, testName, testShades, axesFor, withAxis, withPreset, type Axis, type TestCut, type TestParam, type TestSpec } from "../lib/materialTest";
import { fmtTime } from "./LaserPanel";
import type { Layer, LayerMode } from "../lib/types";
import { entryLabel, libraryType, settingsToApply, suitsLaser } from "../lib/library";
import { Num, PopSelect, Segmented, Select, Toggle, useLengthUnit, useSpeedUnit } from "./fields";
import { fmtLenU, fmtSizeU } from "../lib/units";
import { workArea } from "../lib/workArea";
import { layerFieldsFor } from "../lib/pidev/layerFields";

// where the last test went (while PiLight is open)
let rememberedPlace: TestPlace = { at: "center" };
// the last test set up, one for galvo lasers and one for the rest (their speeds, sizes and labels differ)
const remembered: { galvo?: TestSpec; gantry?: TestSpec } = {};

/** A new test's starting values for this kind of laser. */
function freshSpec(galvo: boolean, hasPower: boolean): TestSpec {
  return {
    name: "Material test",
    rows: defaultAxis("speed", galvo),
    cols: defaultAxis(hasPower ? "power" : "frequency", galvo),
    mode: "fill",
    base: { speed: galvo ? 1000 : 100, power: 50, frequency: 30, ...fixedBase(galvo) },
    cell: galvo ? 8 : 10,
    gap: galvo ? 3 : 4,
    x: 30,
    y: 30,
    labels: true,
    labelSize: galvo ? 2 : 3,
  };
}

/** the settings a test can vary on this laser (no Power on a fixed-power laser, Frequency only where it has one) */
const FIELD: Record<TestParam, string> = { speed: "speed", power: "power", interval: "interval", passes: "passes", frequency: "frequency", pulse: "qPulse" };

function AxisFields({ title, axis, onChange, params, fresh, takes }: { title: string; axis: Axis; onChange: (a: Axis) => void; params: TestParam[]; fresh: (p: TestParam) => Axis; takes: (p: TestParam) => { min?: number; max?: number } }) {
  const info = PARAM_INFO[axis.param];
  const pick = axis.param === "speed" ? "layer.speed" : axis.param === "interval" ? "layer.interval" : undefined;
  const unit = info.unit === "mm" ? "mm" : info.unit === "mm/s" ? "mm/s" : undefined;
  // a frequency or pulse width the laser doesn't take would be burned at its limit, and the card would show the wrong number
  const isKhz = axis.param === "frequency", khz = takes(axis.param), lim = isKhz || axis.param === "pulse", lo = lim ? khz.min ?? 0 : 0, hi = lim ? khz.max : undefined;
  return (
    <div className="test-axis">
      <div className="mini-title">{title}</div>
      <Select<TestParam> label={t("Setting")} value={axis.param} onChange={(p) => p !== axis.param && onChange(fresh(p))} options={params.map((p) => [p, PARAM_INFO[p].label])} />
      <div className="grid3">
        <Num label={t("From")} unit={unit} pick={pick} value={axis.from} min={lo} step={info.integer ? 1 : undefined} max={hi} onChange={(from) => onChange({ ...axis, from })} />
        <Num label={t("To")} unit={unit} pick={pick} value={axis.to} min={lo} step={info.integer ? 1 : undefined} max={hi} onChange={(to) => onChange({ ...axis, to })} />
        <Num label={t("Count")} value={axis.count} min={1} max={20} step={1} onChange={(count) => onChange({ ...axis, count: Math.round(count) })} />
      </div>
      {isKhz && khz.min !== undefined && khz.max !== undefined && <div className="muted-text test-values">{t("This laser takes {min}–{max} kHz", { min: khz.min, max: khz.max })}</div>}
    </div>
  );
}

/** The test as it might come out: the squares shaded by how much each one's settings put in (`testShades`), on a
 *  light "material", with the labels that will be engraved. Cut tests show the squares' outlines. */
function TestPreview({ spec, plan }: { spec: TestSpec; plan: ReturnType<typeof planTest> }) {
  const shades = testShades(plan.cells, spec.mode);
  const h = spec.labelSize;
  // The frame comes from the grid alone (counts, square, gap, label height) with fixed room for the labels, never
  // from the labels' text: each value's label is a little wider or narrower, and holding a spinner made the picture
  // grow and shrink with it (the user, 2026-12-15). Labels longer than the room left for them just run into the margin.
  const lab = plan.labels.length > 0;
  const x0 = spec.x - (lab ? labelWidth("000.00", h) + h : 0), y0 = spec.y - (lab ? h * 3.8 : 0);
  const x1 = spec.x + plan.width + (lab ? Math.max(0, labelWidth("0000", h) - spec.cell) : 0), y1 = spec.y + plan.height;
  const cut = spec.cut?.on ? spec.cut.margin : null;
  const pad = Math.max(spec.gap, spec.cell * 0.4, 2) + (cut ?? 0);
  const grey = (d: number) => { const v = Math.round(246 - d * 222); return `rgb(${v},${v - 1},${v - 3})`; };
  const line = spec.mode === "line";
  return (
    <div className="test-preview">
      <svg overflow="visible" viewBox={`${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`} preserveAspectRatio="xMidYMid meet">
        {plan.cells.map((c, i) =>
          line
            ? <rect key={i} x={c.x + spec.cell * 0.04} y={c.y + spec.cell * 0.04} width={spec.cell * 0.92} height={spec.cell * 0.92} fill="none" stroke={grey(shades[i])} strokeWidth={spec.cell * 0.08} />
            : <rect key={i} x={c.x} y={c.y} width={spec.cell} height={spec.cell} rx={spec.cell * 0.03} fill={grey(shades[i])} />,
        )}
        {plan.labels.map((l, i) => (
          <text key={i} x={l.x} y={l.y + h * 0.82} fontSize={h} fontWeight={700} fontFamily="Helvetica, Arial, sans-serif" fill="#3a3a3a">{l.text}</text>
        ))}
        {cut !== null && <rect x={x0 - cut} y={y0 - cut} width={x1 - x0 + 2 * cut} height={y1 - y0 + 2 * cut} fill="none" stroke="#ff2d95" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
      </svg>
    </div>
  );
}

/** The cut round the test: its margin and layer settings, by hand or from a Cut in the material library. */
function CutOut({ cut, source, sources, onChange }: { cut: TestCut; source: string; sources: [string, string][] | null; onChange: (c: TestCut) => void }) {
  const machine = useStore((s) => s.machine);
  const units = useStore((s) => s.units);
  const entries = useStore((s) => s.library.entries);
  const { has, range } = layerFieldsFor(machine);
  const speed = range("speed"), power = range("power"), freq = range("frequency");
  const cuts = entries.filter((e) => libraryType(e) === "cut" && suitsLaser(e, machine));
  const v = cut.set;
  // changed by hand, they're no longer the library's
  const up = (p: Partial<Layer>) => onChange({ ...cut, set: { ...v, ...p, material: undefined } });
  return (
    <>
      {cuts.length > 0 && (
        <PopSelect
          label={t("Material")}
          value={cuts.some((e) => e.id === v.material?.entryId) ? v.material!.entryId : ""}
          placeholder={t("Choose from the Material Library…")}
          options={cuts.map((e) => ({ value: e.id, label: entryLabel(e, units) }))}
          onChange={(id) => {
            const e = cuts.find((x) => x.id === id);
            if (e) onChange({ ...cut, set: { ...settingsToApply(e.settings), kerfOffset: e.settings.kerfOffset ?? 0, material: { entryId: e.id, label: entryLabel(e) } } });
          }}
        />
      )}
      {sources && (
        <div className="grid-row">
          <Select<string> label={t("Laser source")} value={sources.some(([k]) => k === v.laserSource) ? v.laserSource! : source} options={sources} onChange={(laserSource) => up({ laserSource })} hint={t("Which of the laser's two sources cuts the test out")} />
        </div>
      )}
      <div className="grid3">
        <Num label={t("Margin")} unit="mm" pick="test.size" value={cut.margin} min={0.5} step={1} onChange={(margin) => onChange({ ...cut, margin })} hint={t("Space between the test and the cut")} />
        <Num label={t("Speed")} unit="mm/s" pick="layer.speed" value={v.speed ?? 10} min={Math.max(0.1, speed.min ?? 0)} max={speed.max} step={speed.step ?? 1} onChange={(x) => up({ speed: x })} />
        {has("power") && <Num label={t("Power")} unit="%" value={v.powerMax ?? 80} min={power.min ?? 0} max={power.max ?? 100} step={power.step ?? 1} onChange={(powerMax) => up({ powerMax })} />}
        <Num label={t("Passes")} value={v.passes ?? 1} min={1} max={100} step={1} onChange={(x) => up({ passes: Math.round(x) })} />
        {has("frequency") && <Num label={t("Frequency")} unit="kHz" value={v.frequencyKhz ?? 30} min={freq.min ?? 1} max={freq.max} step={freq.step ?? 5} onChange={(frequencyKhz) => up({ frequencyKhz })} />}
      </div>
      <Toggle label={t("Air assist")} value={v.airAssist !== false} onChange={(airAssist) => up({ airAssist })} hint={t("Air for the cut, whatever the test itself uses")} />
    </>
  );
}

export function MaterialTestDialog() {
  const open = useStore((s) => s.materialTestOpen);
  const su = useSpeedUnit("layer.speed"), lu = useLengthUnit("layer.interval");
  const units = useStore((s) => s.units);
  const machine = useStore((s) => s.machine);
  const galvo = machine?.motion === "galvo";
  const fields = layerFieldsFor(machine);
  const kind = galvo ? "galvo" : "gantry";
  const hasPower = fields.has("power");
  // lasers with two sources, as in the layer pane: a BSL card's blue / infrared, the xTool F2 Ultra's MOPA / diode
  const sources: [string, string][] | null = !fields.has("laserSource") ? null
    : machine?.controller === "bsl" ? [["blue", t("Blue")], ["ir", t("Infrared")]] : [["mopa", t("MOPA (fiber)")], ["diode", t("Diode (blue)")]];
  const takes = (p: TestParam) => fields.range(FIELD[p]);
  /** what the rows and columns can vary; an F2 Ultra's diode has no frequency or pulse width, as in the layer pane */
  const paramsFor = (source?: string) => (Object.keys(PARAM_INFO) as TestParam[]).filter((p) => fields.has(FIELD[p]) && !(sources && source === "diode" && (p === "frequency" || p === "pulse")));
  /** the last test on this kind of laser, without the settings this one doesn't have */
  const last = (): TestSpec => {
    const r = remembered[kind];
    return r ? { ...r, ...axesFor(r, paramsFor(r.source), (p) => defaultAxis(p, galvo, r.source === "ir", takes(p))) } : freshSpec(galvo, hasPower);
  };
  const [spec, setSpec] = useState<TestSpec>(last);
  // the dialog stays mounted: start from the laser chosen when it opens (at launch no laser has loaded yet)
  useEffect(() => { if (open) setSpec(last()); }, [open, kind, hasPower, machine?.id]);
  // the infrared source of a blue / infrared laser needs its own starting speeds; frequencies stay within the laser's
  const ir = !!sources && spec.source === "ir";
  const khz = fields.range("frequency");
  /** Changing the source: speed, power and frequency start again from what suits it (the rest of the test stays). */
  const forSource = (source: string): Partial<TestSpec> => {
    const toIr = source === "ir", fresh = freshSpec(galvo, hasPower).base;
    const again = (a: Axis) => (a.param === "speed" || a.param === "frequency" ? { ...defaultAxis(a.param, galvo, toIr, khz), count: a.count } : a);
    return { source, rows: again(spec.rows), cols: again(spec.cols), base: { ...spec.base, speed: toIr ? 50 : fresh.speed, power: toIr ? 100 : fresh.power } };
  };
  const presets = machine?.testPresets ?? [];
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [place, setPlaceState] = useState<TestPlace>(rememberedPlace);
  const setPlace = (p: TestPlace) => setPlaceState((rememberedPlace = p));
  const page = useRef<TestPageRef | null>(null);
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => !!s.progress?.running && !s.framing);
  const framing = useStore((s) => s.framing);
  const timeNow = useStore((s) => (page.current && s.pageId === page.current.mine && s.outputFor === s.doc ? s.output?.stats.timeS : undefined));
  // the last estimate stays (greyed) while the next is worked out, so it doesn't flick to "…" on every step
  const lastTime = useRef<number | undefined>(undefined);
  if (timeNow !== undefined) lastTime.current = timeNow;
  const timeS = timeNow ?? lastTime.current;
  // the page of its own, while the window is open
  useEffect(() => {
    if (!open) return;
    page.current = openTestPage();
    return () => { closeTestPage(page.current); page.current = null; };
  }, [open]);
  // the test on it, again whenever it changes (a moment after the last change)
  useEffect(() => {
    if (!open || !page.current) return;
    const ref = page.current;
    const tm = setTimeout(() => showTest(ref, spec, place), 120);
    return () => clearTimeout(tm);
  }, [open, spec, place, su, lu]);
  if (!open) return null;
  const set = (p: Partial<TestSpec>) => setSpec((o) => (remembered[kind] = { ...o, ...p }));
  const close = () => {
    if (getState().progress?.running && !getState().framing) return toast(t("The test is burning. Stop it first, then close."), "info");
    if (getState().framing) stopLaser().catch(() => {});
    setState({ materialTestOpen: false });
  };
  /** Frame and Start burn the page in front: make sure it's the test's */
  const onPage = () => { if (page.current && getState().pageId !== page.current.mine) switchPage(page.current.mine); };
  const addToProject = async () => {
    const ref = page.current;
    page.current = null; // the page goes here, not again when the window closes
    setState({ materialTestOpen: false });
    await addTestToProject(ref, spec, place);
  };
  const plan = planTest(spec, su, lu);
  const varied = new Set([spec.rows.param, spec.cols.param]);
  const params = paramsFor(spec.source), fresh = (p: TestParam) => defaultAxis(p, galvo, ir, takes(p));
  const left = (p: TestParam) => params.includes(p) && !varied.has(p);
  // what burns, labels included, has to fit (the squares alone can fit while the labels run off)
  const area = workArea(machine);
  const fitsArea = !machine || (plan.fullWidth <= area.w && plan.fullHeight <= area.h);
  // at a position, the test (labels included, up and right from its lower-left corner) must also stay on the work area
  const runsOff = !!machine && fitsArea && place.at === "position" && (place.x + plan.fullWidth > area.w + 1e-6 || place.y + plan.fullHeight > area.h + 1e-6);
  const fits = fitsArea && !runsOff;
  const pos = place.at === "position" ? place : { x: Math.max(0, (area.w - plan.fullWidth) / 2), y: Math.max(0, (area.h - plan.fullHeight) / 2) };
  const b = spec.base;
  const name = testName(spec);
  const current = presets.find((p) => testName(p).toLowerCase() === name.toLowerCase());
  const savePreset = () => {
    patchMachine({ testPresets: withPreset(presets, spec) });
    toast(t("{v} the preset “{name}” for {v2}.", { v: String(current ? t("Updated") : t("Saved")), name: String(name), v2: String(machine?.name ?? t("this laser")) }));
  };
  const deletePreset = () => {
    if (!confirmDelete) return setConfirmDelete(true);
    patchMachine({ testPresets: presets.filter((p) => p !== current) });
    setConfirmDelete(false);
    toast(t("Deleted the preset “{name}”.", { name: String(name) }));
  };
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal test-dialog">
        <header>
          <h2>{t("Material Test")}</h2>
          <span className="muted-text">{t("Burns straight from here: nothing is added to your design")}</span>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="test-split">
        <div className="test-side">
          <TestPreview spec={spec} plan={plan} />
          <div className="test-facts">
            <div><em>{t("Squares")}</em><b>{plan.cells.length}</b></div>
            <div><em>{t("Estimated time")}</em><b className={timeNow === undefined ? "stale" : undefined}>{timeS !== undefined ? fmtTime(timeS) : "…"}</b></div>
            <div><em>{t("Size")}</em><b>{fmtSizeU(plan.fullWidth, plan.fullHeight, units, units === "in" ? 2 : 0)}</b></div>
          </div>
          <div className="muted-text test-note">{t("Shading is a guide from each square's settings, darker for more energy. Your material decides the real result.")}</div>
          <div className="mini-title">{t("Place it")}</div>
          <Segmented<"center" | "position">
            value={place.at}
            onChange={(at) => setPlace(at === "center" ? { at } : { at, x: Math.round(pos.x), y: Math.round(pos.y) })}
            options={[["center", t("Middle of the work area")], ["position", t("At position"), t("Choose where the test's lower-left corner goes")]]}
          />
          {place.at === "position" && (
            <div className="grid2">
              <Num label="X" unit="mm" pick="test.place" value={place.x} min={0} max={area.w} step={1} onChange={(x) => setPlace({ ...place, x: Math.min(area.w, Math.max(0, x)) })} />
              <Num label="Y" unit="mm" pick="test.place" value={place.y} min={0} max={area.h} step={1} onChange={(y) => setPlace({ ...place, y: Math.min(area.h, Math.max(0, y)) })} />
            </div>
          )}
          {place.at === "position" && <div className="muted-text test-note">{t("The test's lower-left corner, from the lower-left corner of the work area, as on the rulers.")}</div>}
        </div>
        <div className="test-body">
          <div className="test-name-row">
            <label className="field test-name">
              <span className="field-label">{t("Name")}</span>
              <input value={spec.name ?? ""} placeholder={t("Material test")} onChange={(e) => { setConfirmDelete(false); set({ name: e.target.value }); }} />
            </label>
            {presets.length > 0 && (
              <div className="test-preset">
                <PopSelect
                  label={t("Preset")}
                  value={current ? testName(current) : ""}
                  placeholder={t("Choose a preset…")}
                  options={presets.map((p) => ({ value: testName(p), label: testName(p), detail: `${PARAM_INFO[p.rows.param].label.toLowerCase()} × ${PARAM_INFO[p.cols.param].label.toLowerCase()}` }))}
                  onChange={(v) => {
                    const p = presets.find((x) => testName(x) === v);
                    setConfirmDelete(false);
                    if (p) set(fromPreset(p, spec, galvo));
                  }}
                />
              </div>
            )}
            <button className="btn" disabled={!machine} onClick={savePreset} title={t("Keep these test settings under “{name}” for {v}", { name: String(name), v: String(machine?.name ?? t("this laser")) })}>
              {current ? t("Update Preset") : t("Save as Preset")}
            </button>
            {current && (
              <button className={`btn${confirmDelete ? " danger" : ""}`} onClick={deletePreset} onBlur={() => setConfirmDelete(false)} title={t("Remove this preset from this laser")}>
                {confirmDelete ? t("Really Delete?") : t("Delete Preset")}
              </button>
            )}
          </div>
          <div className="grid2">
            <AxisFields title={t("Vertical/Rows")} axis={spec.rows} params={params} fresh={fresh} takes={takes} onChange={(a) => set(withAxis(spec, "rows", a, params, fresh))} />
            <AxisFields title={t("Horizontal/Columns")} axis={spec.cols} params={params} fresh={fresh} takes={takes} onChange={(a) => set(withAxis(spec, "cols", a, params, fresh))} />
          </div>
          <div className="mini-title">{t("Test type")}</div>
          <Segmented<LayerMode> value={spec.mode} onChange={(mode) => set({ mode })} options={[["line", t("Cut||layer type"), t("Each square is an outline, cut with its own settings")], ["fill", t("Engrave||test type"), t("Each square is filled in, engraved with its own settings")]]} />
          {sources && (
            <div className="grid-row">
              <Select<string>
                label={t("Laser source")}
                value={spec.source && sources.some(([k]) => k === spec.source) ? spec.source : sources[0][0]}
                options={sources}
                onChange={(source) => set(source === "ir" || ir ? forSource(source) : { source, ...axesFor(spec, paramsFor(source), fresh) })}
                hint={t("Which of the laser's two sources burns the test, labels included")}
              />
            </div>
          )}
          {/* what the rows and columns leave over; nothing for speed by power on most lasers */}
          {(!varied.has("speed") || !varied.has("power") || left("frequency") || left("pulse")) && <div className="grid3">
            {!varied.has("speed") && <Num label={t("Speed")} unit="mm/s" pick="layer.speed" value={b.speed} min={0.1} onChange={(speed) => set({ base: { ...b, speed } })} />}
            {!varied.has("power") && <Num label={t("Power")} unit="%" value={b.power} min={0} max={100} onChange={(power) => set({ base: { ...b, power } })} />}
            {left("frequency") && <Num label={t("Frequency")} unit="kHz" value={b.frequency} min={khz.min ?? 1} max={khz.max} onChange={(frequency) => set({ base: { ...b, frequency } })} />}
            {left("pulse") && <Num label={t("Q-Pulse")} unit="ns" value={b.pulse ?? Math.min(200, takes("pulse").max ?? 200)} min={takes("pulse").min ?? 1} max={takes("pulse").max} onChange={(pulse) => set({ base: { ...b, pulse } })} />}
          </div>}
          <Toggle label={t("Air assist")} value={spec.air !== false} onChange={(air) => set({ air })} hint={t("Air for the whole test, labels included")} />
          <div className="mini-title">{t("Layout")}</div>
          <div className="grid3">
            <Num label={t("Square")} unit="mm" pick="test.size" value={spec.cell} min={1} step={1} onChange={(cell) => set({ cell })} />
            <Num label={t("Gap")} unit="mm" pick="test.size" value={spec.gap} min={0} step={1} onChange={(gap) => set({ gap })} />
            <Num label={t("Label height")} unit="mm" pick="test.size" value={spec.labelSize} min={1} step={0.5} onChange={(labelSize) => set({ labelSize })} />
          </div>
          <Toggle label={t("Engrave labels")} value={spec.labels} onChange={(labels) => set({ labels })} hint={t("The row and column values, burned with the test")} />
          <Toggle label={t("Cut it out")} value={!!spec.cut?.on} onChange={(on) => set({ cut: { ...(spec.cut ?? freshCut(galvo)), on } })} hint={t("Cut round the whole test when it's done, labels included, so you can keep it as a card")} />
          {spec.cut?.on && <CutOut cut={spec.cut} source={spec.source ?? sources?.[0][0] ?? ""} sources={sources} onChange={(cut) => set({ cut })} />}
          {/* the same box either way, two lines tall, so the dialog (centered) doesn't move when the warning comes and goes */}
          <div className={`test-size ${fits ? "muted-text" : "warning"}`}>
            {spec.cut?.on
              ? <>{t("Test")}{" "}{fmtSizeU(plan.fullWidth, plan.fullHeight, units, units === "in" ? 2 : 0)}{" "}{t("cut out (squares")}{" "}{fmtSizeU(plan.width, plan.height, units, units === "in" ? 2 : 0)})</>
              : spec.labels
              ? <>{t("Test")}{" "}{fmtSizeU(plan.fullWidth, plan.fullHeight, units, units === "in" ? 2 : 0)}{" "}{t("with labels (squares")}{" "}{fmtSizeU(plan.width, plan.height, units, units === "in" ? 2 : 0)})</>
              : <>{t("Test")}{" "}{fmtSizeU(plan.width, plan.height, units, units === "in" ? 2 : 0)}</>}
            {fits ? (place.at === "position" ? t(", its lower-left corner at X {x}, Y {y}", { x: String(fmtLenU(place.x, units, units === "in" ? 2 : 0)), y: String(fmtLenU(place.y, units, units === "in" ? 2 : 0)) }) : t(", in the middle of the work area")) : runsOff ? (" " + t("— at this position it runs off the work area ({w}); move it down or left", { w: String(fmtSizeU(area.w, area.h, units, units === "in" ? 2 : 0)) })) : machine ? (" " + t("— bigger than the work area ({w}); use fewer or smaller squares{v}", { w: String(fmtSizeU(area.w, area.h, units, units === "in" ? 2 : 0)), v: String(spec.labels ? (" " + t("or smaller labels")) : "") })) : ""}.
          </div>
        </div>
        </div>
        <footer>
          <button className="btn" disabled={!fits || running} onClick={addToProject} title={t("Put the test in your design instead, one layer per square, to move or change it before burning")}>{t("Add to Project")}</button>
          <span className="spacer" />
          <button className="btn" onClick={close} disabled={running}>{t("Close")}</button>
          <button className="btn" disabled={!fits || !connected || running} title={!connected ? t("Connect to the laser first") : t("Trace round the test, so you can see where it will burn")} onClick={() => { onPage(); frameJob(); }}>{framing ? t("Framing…") : t("Frame")}</button>
          {running
            ? <button className="btn danger" onClick={() => stopLaser()}>{t("Stop")}</button>
            : <button className="btn primary" disabled={!fits || !connected} title={!fits ? (runsOff ? t("The test runs off the work area at this position") : t("The test is bigger than the work area")) : !connected ? t("Connect to the laser first") : t("Burn the test now")} onClick={() => { onPage(); startJob(); }}>{t("Start")}</button>}
        </footer>
      </div>
    </div>
  );
}
