// Tools ▸ Material Test…: choose what changes up the rows and across the columns, the ranges, and the cell
// layout; labels are engraved with the grid. A picture on the left shows roughly how it will come out. The test is
// on a page of its own while the window is open, so Frame and Start burn it and closing leaves nothing in the
// design (lib/actions/materialTest.ts); Add to Project keeps a copy, one layer per square.
import { t } from "../lib/i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { getState, setState, switchPage, toast, useStore } from "../lib/store";
import { patchMachine } from "../lib/machineSettings";
import { addTestToProject, closeTestPage, frameJob, openTestPage, showTest, startJob, stopLaser, type TestPageRef, type TestPlace } from "../lib/actions";
import { defaultAxis, defaultsKey, FIELD, leftParams, settingTexts, testParams, freshBase, freshCut, fromPreset, labelBase, labelWidth, PARAM_INFO, planTest, testName, testShades, axesFor, withAxis, withPreset, type Axis, type TestBase, type TestCut, type TestParam, type TestSpec } from "../lib/materialTest";
import { fmtTime } from "./LaserPanel";
import type { Layer, LayerMode } from "../lib/types";
import { Num, PopSelect, Segmented, Select, Toggle, useLengthUnit, useSpeedUnit } from "./fields";
import { fmtLen, fmtLenU, fmtSizeU, fmtSpeed } from "../lib/units";
import { workArea } from "../lib/workArea";
import { layerFieldsFor } from "../lib/pidev/layerFields";

// where the last test went (while PiLight is open)
let rememberedPlace: TestPlace = { at: "center" };
// the last test set up, one for galvo lasers and one for the rest (their speeds, sizes and labels differ)
const remembered: { galvo?: TestSpec; gantry?: TestSpec } = {};
// …and the laser it was on: another one starts from its own Cut and Engrave settings
const rememberedOn: { galvo?: string; gantry?: string } = {};

/** A new test's starting values for this kind of laser. */
function freshSpec(galvo: boolean, hasPower: boolean): TestSpec {
  return {
    name: "Material test",
    rows: defaultAxis("speed", galvo),
    cols: defaultAxis(hasPower ? "power" : "frequency", galvo),
    mode: "fill",
    base: freshBase("fill", galvo),
    cell: galvo ? 8 : 10,
    gap: galvo ? 3 : 4,
    x: 30,
    y: 30,
    labels: true,
    labelSize: galvo ? 2 : 3,
  };
}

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
  // (Down, the settings under the grid count: another line of them needs the room.)
  const lab = plan.labels.length > 0;
  const x0 = spec.x - (lab ? labelWidth("000.00", h) + h : 0), y0 = spec.y - (lab ? h * 1.8 : 0);
  const x1 = spec.x + plan.width + (lab ? Math.max(0, labelWidth("0000", h) - spec.cell) : 0), y1 = Math.max(spec.y + plan.height, ...plan.labels.map((l) => l.y + h));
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

/** A popup over the dialog, for the settings of one part of the test. */
function SettingsPopup({ title, note, onReset, onClose, children }: { title: string; note: string; onReset: () => void; onClose: () => void; children: ReactNode }) {
  // closes on a click, not on the press: a number being typed is taken when its field loses the focus, in between
  return (
    <div className="modal-back" style={{ zIndex: 60 }} onClick={(e) => e.target === e.currentTarget && onClose()} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <div className="modal test-settings" role="dialog" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t("Close")}>✕</button>
        </header>
        <div className="test-body">
          <div className="muted-text">{note}</div>
          {children}
        </div>
        <footer>
          <button className="btn" onClick={onReset}>{t("Reset to Defaults")}</button>
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>{t("Done")}</button>
        </footer>
      </div>
    </div>
  );
}

/** The outline round the test: its margin and layer settings. */
function OutlineFields({ cut, source, sources, onChange }: { cut: TestCut; source: string; sources: [string, string][] | null; onChange: (c: TestCut) => void }) {
  const machine = useStore((s) => s.machine);
  const { has, range } = layerFieldsFor(machine);
  const speed = range("speed"), power = range("power"), freq = range("frequency");
  const v = cut.set;
  // changed by hand, they're no longer the library's (a preset from when it could be picked here)
  const up = (p: Partial<Layer>) => onChange({ ...cut, set: { ...v, ...p, material: undefined } });
  return (
    <>
      {sources && (
        <div className="grid-row">
          <Select<string> label={t("Laser source")} value={sources.some(([k]) => k === v.laserSource) ? v.laserSource! : source} options={sources} onChange={(laserSource) => up({ laserSource })} hint={t("Which of the laser's two sources makes the outline")} />
        </div>
      )}
      <div className="grid2">
        <Num label={t("Margin")} unit="mm" pick="test.size" value={cut.margin} min={0.5} step={1} onChange={(margin) => onChange({ ...cut, margin })} hint={t("Space between the test and its outline")} />
        <Num label={t("Speed")} unit="mm/s" pick="layer.speed" value={v.speed ?? 10} min={Math.max(0.1, speed.min ?? 0)} max={speed.max} step={speed.step ?? 1} onChange={(x) => up({ speed: x })} />
        {has("power") && <Num label={t("Power")} unit="%" value={v.powerMax ?? 80} min={power.min ?? 0} max={power.max ?? 100} step={power.step ?? 1} onChange={(powerMax) => up({ powerMax })} />}
        <Num label={t("Passes")} value={v.passes ?? 1} min={1} max={100} step={1} onChange={(x) => up({ passes: Math.round(x) })} />
        {has("frequency") && <Num label={t("Frequency")} unit="kHz" value={v.frequencyKhz ?? 30} min={freq.min ?? 1} max={freq.max} step={freq.step ?? 5} onChange={(frequencyKhz) => up({ frequencyKhz })} />}
      </div>
      <Toggle label={t("Air assist")} value={v.airAssist !== false} onChange={(airAssist) => up({ airAssist })} />
    </>
  );
}

/** The settings of the squares or of the labels (the user, 2026-12-24). They're this laser's defaults from then on.
 *  `varied`: what the rows and columns set instead, which can be set here too, for tests that don't vary it. */
function BaseFields({ base, params, varied = [], onChange }: { base: TestBase; params: TestParam[]; varied?: TestParam[]; onChange: (p: Partial<TestBase>) => void }) {
  const machine = useStore((s) => s.machine);
  const { range } = layerFieldsFor(machine);
  const has = (p: TestParam) => params.includes(p);
  const speed = range("speed"), power = range("power"), khz = range("frequency"), ns = range("qPulse");
  const shown = varied.filter(has).map((p) => PARAM_INFO[p].label);
  return (
    <>
      <div className="grid2">
        <Num label={t("Speed")} unit="mm/s" pick="layer.speed" value={base.speed} min={Math.max(0.1, speed.min ?? 0)} max={speed.max} step={speed.step} onChange={(x) => onChange({ speed: x })} />
        {has("power") && <Num label={t("Power")} unit="%" value={base.power} min={power.min ?? 0} max={power.max ?? 100} onChange={(x) => onChange({ power: x })} />}
        <Num label={t("Passes")} value={base.passes} min={1} max={100} step={1} onChange={(x) => onChange({ passes: Math.round(x) })} />
        {has("interval") && <Num label={t("Line interval")} unit="mm" pick="layer.interval" value={base.interval} min={0.001} step={0.01} onChange={(x) => onChange({ interval: x })} />}
        {has("frequency") && <Num label={t("Frequency")} unit="kHz" value={base.frequency} min={khz.min ?? 1} max={khz.max} onChange={(x) => onChange({ frequency: x })} />}
        {has("pulse") && <Num label={t("Q-Pulse")} unit="ns" value={base.pulse ?? Math.min(200, ns.max ?? 200)} min={ns.min ?? 1} max={ns.max} onChange={(x) => onChange({ pulse: x })} />}
      </div>
      <Toggle label={t("Air assist")} value={base.air !== false} onChange={(air) => onChange({ air })} />
      {shown.length > 0 && <div className="muted-text">{t("In this test the rows and columns set these instead: {list}.", { list: shown.join(", ") })}</div>}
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
  const paramsFor = (source?: string) => testParams(fields, source);
  const khz = fields.range("frequency");
  const keyFor = (mode: LayerMode | "labels", source?: string) => defaultsKey(mode, sources && source !== sources[0][0] ? source : "");
  /** what this laser's squares get: PiLight's own settings, then what the user set for it */
  const baseFor = (mode: LayerMode, source?: string): TestBase => ({ ...freshBase(mode, galvo, !!sources && source === "ir", khz), ...machine?.testDefaults?.[keyFor(mode, source)] });
  const labelsFor = (source?: string): Partial<TestBase> | undefined => machine?.testDefaults?.[keyFor("labels", source)];
  const outline = (on: boolean): TestCut => ({ ...(machine?.testOutline ?? freshCut(galvo)), on });
  const last = (): TestSpec => {
    const r = remembered[kind];
    if (!r) return { ...freshSpec(galvo, hasPower), base: baseFor("fill"), label: labelsFor(), cut: outline(false) };
    return { ...r, ...(rememberedOn[kind] !== machine?.id ? { base: baseFor(r.mode, r.source), label: labelsFor(r.source), cut: outline(!!r.cut?.on) } : {}), ...axesFor(r, paramsFor(r.source), (p) => defaultAxis(p, galvo, r.source === "ir", takes(p))) };
  };
  const [spec, setSpec] = useState<TestSpec>(last);
  // the dialog stays mounted: start from the laser chosen when it opens (at launch no laser has loaded yet)
  useEffect(() => { if (open) setSpec(last()); }, [open, kind, hasPower, machine?.id]);
  // the infrared source of a blue / infrared laser needs its own starting speeds; frequencies stay within the laser's
  const ir = !!sources && spec.source === "ir";
  /** Changing the source: speed, power and frequency start again from what suits it (the rest of the test stays). */
  const forSource = (source: string): Partial<TestSpec> => {
    const toIr = source === "ir";
    const again = (a: Axis) => (a.param === "speed" || a.param === "frequency" ? { ...defaultAxis(a.param, galvo, toIr, khz), count: a.count } : a);
    return { source, rows: again(spec.rows), cols: again(spec.cols), base: baseFor(spec.mode, source), label: labelsFor(source) };
  };
  const presets = machine?.testPresets ?? [];
  const [confirmDelete, setConfirmDelete] = useState(false);
  // the settings popup that's open, with what has been changed in it
  const [editing, setEditing] = useState<{ of: "test" | "labels" | "outline"; changed: Partial<TestBase> } | null>(null);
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
  const set = (p: Partial<TestSpec>) => { rememberedOn[kind] = machine?.id; setSpec((o) => (remembered[kind] = { ...o, ...p })); };
  /** Done with a settings popup: this laser keeps the ones that were changed (not a loaded preset's others) */
  const keepSettings = () => {
    if (editing?.of === "outline") {
      if (spec.cut && machine) patchMachine({ testOutline: { ...spec.cut, on: false } });
    } else if (editing && Object.keys(editing.changed).length) {
      const key = keyFor(editing.of === "labels" ? "labels" : spec.mode, spec.source);
      patchMachine({ testDefaults: { ...machine?.testDefaults, [key]: { ...machine?.testDefaults?.[key], ...editing.changed } } });
    }
    setEditing(null);
  };
  /** the labels follow the test again */
  const resetLabels = () => {
    const { [keyFor("labels", spec.source)]: _, ...rest } = machine?.testDefaults ?? {};
    if (machine) patchMachine({ testDefaults: rest });
    setEditing({ of: "labels", changed: {} });
    set({ label: undefined });
  };
  const edited = (p: Partial<TestBase>) => {
    setEditing((e) => e && { ...e, changed: { ...e.changed, ...p } });
    set(editing?.of === "labels" ? { label: { ...spec.label, ...p } } : { base: { ...spec.base, ...p } });
  };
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
  const varied = new Set([spec.rows.param, spec.cols.param]);
  const params = paramsFor(spec.source), fresh = (p: TestParam) => defaultAxis(p, galvo, ir, takes(p));
  const left = leftParams(spec, params);
  const plan = planTest(spec, su, lu, settingTexts(spec.base, left, fields, su, lu));
  // what burns, labels included, has to fit (the squares alone can fit while the labels run off)
  const area = workArea(machine);
  const fitsArea = !machine || (plan.fullWidth <= area.w && plan.fullHeight <= area.h);
  // at a position, the test (labels included, up and right from its lower-left corner) must also stay on the work area
  const runsOff = !!machine && fitsArea && place.at === "position" && (place.x + plan.fullWidth > area.w + 1e-6 || place.y + plan.fullHeight > area.h + 1e-6);
  const fits = fitsArea && !runsOff;
  const pos = place.at === "position" ? place : { x: Math.max(0, (area.w - plan.fullWidth) / 2), y: Math.max(0, (area.h - plan.fullHeight) / 2) };
  const b = spec.base;
  const lab = labelBase(spec, galvo), cut = spec.cut ?? outline(false);
  const summary = (x: TestBase, list: TestParam[]) => settingTexts(x, list, fields, su, lu).join(" · ");
  const edit = (of: "test" | "labels" | "outline") => setEditing({ of, changed: {} });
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
                    if (p) set({ ...fromPreset(p, spec, galvo), label: p.label ?? labelsFor(p.source), cut: p.cut ?? outline(false) });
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
          {/* right below the name (the user, 2026-12-24) */}
          <div className="mini-title">{t("Test type")}</div>
          <Segmented<LayerMode> value={spec.mode} onChange={(mode) => mode !== spec.mode && set({ mode, base: baseFor(mode, spec.source) })} options={[["line", t("Cut||layer type"), t("Each square is an outline, cut with its own settings")], ["fill", t("Engrave||test type"), t("Each square is filled in, engraved with its own settings")]]} />
          {sources && (
            <div className="grid-row">
              <Select<string>
                label={t("Laser source")}
                value={spec.source && sources.some(([k]) => k === spec.source) ? spec.source : sources[0][0]}
                options={sources}
                onChange={(source) => set(source === "ir" || ir ? forSource(source) : { source, base: baseFor(spec.mode, source), label: labelsFor(source), ...axesFor(spec, paramsFor(source), fresh) })}
                hint={t("Which of the laser's two sources burns the test, labels included")}
              />
            </div>
          )}
          <div className="grid2">
            <AxisFields title={t("Vertical/Rows")} axis={spec.rows} params={params} fresh={fresh} takes={takes} onChange={(a) => set(withAxis(spec, "rows", a, params, fresh))} />
            <AxisFields title={t("Horizontal/Columns")} axis={spec.cols} params={params} fresh={fresh} takes={takes} onChange={(a) => set(withAxis(spec, "cols", a, params, fresh))} />
          </div>
          <div className="test-axis">
          <div className="mini-title">{t("Layout")}</div>
          <div className="grid3 even">
            <Num label={t("Square")} unit="mm" pick="test.size" value={spec.cell} min={1} step={1} onChange={(cell) => set({ cell })} />
            <Num label={t("Gap")} unit="mm" pick="test.size" value={spec.gap} min={0} step={1} onChange={(gap) => set({ gap })} />
            <Num label={t("Label height")} unit="mm" pick="test.size" value={spec.labelSize} min={1} step={0.5} onChange={(labelSize) => set({ labelSize })} />
          </div>
          </div>
          {/* the settings of the squares, the labels and the outline, each in a popup (the user, 2026-12-24) */}
          <div className="test-axis test-parts">
            <span />
            <button className="btn" onClick={() => edit("test")} title={t("What every square gets, except what the rows and columns set")}>{t("Test Settings…")}</button>
            <span className="muted-text">{summary(b, left)}</span>
            <Toggle label={t("Show labels")} value={spec.labels} onChange={(labels) => set({ labels })} hint={t("The row and column values, burned with the test")} />
            <button className="btn" disabled={!spec.labels} onClick={() => edit("labels")}>{t("Label Settings…")}</button>
            <span className="muted-text">{spec.labels && summary(lab, params)}</span>
            <Toggle label={t("Show outline")} value={cut.on} onChange={(on) => set({ cut: { ...cut, on } })} hint={t("Cut round the whole test when it's done, labels included, so you can keep it as a card")} />
            <button className="btn" disabled={!cut.on} onClick={() => edit("outline")}>{t("Outline Settings…")}</button>
            <span className="muted-text">{cut.on && [`${t("Margin")} ${fmtLen(cut.margin, units)}`, summary({ ...b, speed: cut.set.speed ?? 10, power: cut.set.powerMax ?? 80, passes: cut.set.passes ?? 1, frequency: cut.set.frequencyKhz ?? 30, air: cut.set.airAssist }, params.filter((p) => p !== "interval" && p !== "pulse"))].join(" · ")}</span>
          </div>
          {/* the same box either way, two lines tall, so the dialog (centered) doesn't move when the warning comes and goes */}
          <div className={`test-size ${fits ? "muted-text" : "warning"}`}>
            {spec.cut?.on
              ? <>{t("Test")}{" "}{fmtSizeU(plan.fullWidth, plan.fullHeight, units, units === "in" ? 2 : 0)}{" "}{t("with outline (squares")}{" "}{fmtSizeU(plan.width, plan.height, units, units === "in" ? 2 : 0)})</>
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
      {editing?.of === "test" && (
        <SettingsPopup title={t("Test Settings")} note={spec.mode === "line" ? t("What every square of a Cut test gets, kept for this laser.") : t("What every square of an Engrave test gets, kept for this laser.")} onReset={() => edited({ ...freshBase(spec.mode, galvo, ir, khz), pulse: undefined })} onClose={keepSettings}>
          <BaseFields base={b} params={spec.mode === "line" ? params.filter((p) => p !== "interval") : params} varied={[...varied]} onChange={edited} />
        </SettingsPopup>
      )}
      {editing?.of === "labels" && (
        <SettingsPopup title={t("Label Settings")} note={t("How the labels are engraved, kept for this laser.")} onReset={resetLabels} onClose={keepSettings}>
          <BaseFields base={lab} params={params} onChange={edited} />
        </SettingsPopup>
      )}
      {editing?.of === "outline" && (
        <SettingsPopup title={t("Outline Settings")} note={t("The line round the whole test, made last. Cut through to keep the test as a card. Kept for this laser.")} onReset={() => set({ cut: { ...freshCut(galvo), on: true } })} onClose={keepSettings}>
          <OutlineFields cut={cut} source={spec.source ?? sources?.[0][0] ?? ""} sources={sources} onChange={(c) => set({ cut: c })} />
        </SettingsPopup>
      )}
    </div>
  );
}
