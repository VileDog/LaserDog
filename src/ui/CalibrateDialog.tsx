// Calibrate Laser… (Tools menu, Settings toolbar, the Job pane's Calibrate…; the user, 2026-12-08): one dialog, a tab
// for each thing a laser can be calibrated for:
//   • Position and scale (a gantry whose camera is true to the bed: field cameras, the X1): step by step on a page of
//     its own ("Calibration", removed on Done): take a photo, add the nine squares (their speed, power and DPI shown
//     to change), run them, measure them in a new photo, save the laser's Offset X / Y and Scale X / Y.
//   • Scale: a gantry with no camera burns one square to measure with a ruler (Scale X / Y); a galvo burns three, for
//     the two mirrors' Scale (Steve, 2026-12-18).
//   • Galvo lens: the 81-point lens test (GalvoCalibrate.tsx). Red dot (RedDotAlign.tsx) and Laser timing (DelayTest.tsx,
//     JCZ / BSL cards) beside it. Galvo tabs show only on galvo-card lasers. All of them save to the laser as they go;
//     Device Settings ▸ Advanced keeps the numbers and opens this dialog at a tab (and takes what it saved into its own
//     draft when it closes, so OK there doesn't undo it).
//   • Camera: a camera over the bed (CameraAlign.tsx) is lined up with the burn itself.
// A small picture of the bed (the photo, where the sheet goes, the squares and where they landed) follows the steps.
import { rotarySteps, rotaryStepsPatch } from "../lib/rotarySteps";
import { useEffect, useRef, useState } from "react";
import { addPage, allPages, commit, getState, removePage, setState, switchPage, toast, useStore } from "../lib/store";
import { capsFor, galvoCard, linkCaps } from "../lib/caps";
import { findSquares, laserCorrection, squareLayout } from "../lib/camSquares";
import { ROTARY_LAYER, RULER_LAYER, SQUARES_LAYER, rotaryCorrected, rotaryFix, rotaryLayer, rotarySide, rulerLayer, rulerScale, rulerSide, squaresLayer, withRotarySquare, scaleSides, withRulerSquare, withScaleSquares, withOnlySquares, withSquares } from "../lib/alignSquares";
import * as cam from "../lib/cameraRuntime";
import { saveMachine } from "../lib/machineSettings";
import { layerFieldsFor } from "../lib/pidev/layerFields";
import { frameJob, setFlatJobs, setJobsOnBed, startJob, stopLaser } from "../lib/actions";
import { api } from "../lib/api";
import { burnScales, flat, forgetBurn, lensResult, markScaled, rememberBurn, scaleResult, scalesOf, squaresRatio, type SquareRead } from "../lib/galvoCal";
import { fmtLenU } from "../lib/units";
import { t } from "../lib/i18n";
import { Num } from "./fields";
import { MenuIcon } from "./MenuIcon";
import { GalvoCalibrate } from "./GalvoCalibrate";
import { HeadDotAlign, RedDotAlign } from "./RedDotAlign";
import { DelayTest } from "./DelayTest";
import { CalSteps, type CalStep } from "./CalSteps";
import { DEFAULT_GALVO } from "./MachineDialog";
import type { GalvoSettings, Layer, Machine, Pt } from "../lib/types";

type Measured = NonNullable<ReturnType<typeof laserCorrection>>;
export type CalibrateTab = "position" | "ruler" | "lens" | "redDot" | "timing" | "camera" | "rotary" | "rotaryLine";
type Tab = CalibrateTab;

/** What kind of camera a laser has, for calibrating. */
function cameraKind(m: Machine, hasCalib: boolean): "field" | "x1" | "other" | "none" {
  const c = capsFor(m).camera;
  return c === "field" ? "field" : c === "head" ? "x1" : m.camera || hasCalib ? "other" : "none";
}

/** Which tabs a laser gets. */
export function tabsFor(m: Machine, hasCalib: boolean): Tab[] {
  const c = cameraKind(m, hasCalib);
  const tabs: Tab[] = [];
  if (m.motion === "gantry" && (c === "field" || c === "x1")) tabs.push("position");
  // a gantry with no camera that measures the burn: a square and a ruler (the user, 2026-12-08)
  else if (m.motion === "gantry") tabs.push("ruler");
  if (galvoCard(m)) tabs.push("lens", "redDot");
  // a gantry's red dot or crosshair on the head: how far from the beam it shines (the user, 2026-12-20)
  else if (m.motion === "gantry" && m.redDot?.on) tabs.push("redDot");
  // a laser-timing test needs a card PiLight sends delays to
  if (m.controller === "bjjcz" || m.controller === "bsl") tabs.push("timing");
  // the galvo's Scale comes last: the lens test sets the size too (the user, 2026-12-20)
  if (galvoCard(m)) tabs.push("ruler");
  if (c === "other") tabs.push("camera");
  // the rotary's scale round the object, while the rotary is on (galvos only where the driver turns one)
  if (m.rotary.enabled && rotaryFix(m) && (m.motion !== "galvo" || capsFor(m).galvoRotary)) tabs.push("rotary");
  // where to put the rotary: a galvo burns rotary jobs on the field's middle line (the user, 2026-12-11)
  if (m.rotary.enabled && m.motion === "galvo" && capsFor(m).galvoRotary) tabs.push("rotaryLine");
  return tabs;
}

/** Open Calibrate Laser… (at a tab): only while the laser is connected, since every test burns on it (so never a
 *  file-only laser such as the Bambu R1; the user, 2026-12-08). */
export function openCalibrate(tab: CalibrateTab | true = true) {
  if (!getState().connected) return toast(t("Connect to the laser first, then calibrate it."), "info");
  setState({ calibrateOpen: tab });
}


/** What each test does and what it gets you, shown left of Done (the user, 2026-12-08). */
const TAB_ABOUT: Record<Tab, () => string> = {
  position: () => t("Burns nine small squares and measures them with the camera, so designs burn exactly where they're drawn and at the right size (Offset X / Y and Scale X / Y)."),
  ruler: () => t("Burns one square for you to measure with a ruler, so designs burn at the right size (Scale X / Y)."),
  lens: () => t("Burns a grid of dots on a printed sheet and measures them, so the whole field burns true: the right size, square, and without bowing toward the edges."),
  redDot: () => t("Lines the red pointer up with the beam, so a frame shows exactly where the job will burn."),
  timing: () => t("Burns small squares at different delays, so lines start and stop cleanly and corners stay sharp."),
  camera: () => t("Lines a camera over the bed up with the laser, so its photos show exactly where things will burn."),
  rotary: () => t("Burns a square round the object for you to measure, so designs come out the right size around it (the rotary's steps per rotation)."),
  rotaryLine: () => t("Frames a red line where rotary jobs burn, so you can set the rotary under it: the object's axis right below the line."),
};

const TAB_LABEL: Record<Tab, () => string> = {
  position: () => t("Position and scale"),
  ruler: () => t("Scale"),
  lens: () => t("Galvo lens"),
  redDot: () => t("Red dot"),
  timing: () => t("Laser timing"),
  camera: () => t("Camera"),
  rotary: () => t("Rotary"),
  rotaryLine: () => t("Rotary position"),
};

export function CalibrateDialog() {
  const open = useStore((s) => s.calibrateOpen);
  const m = useStore((s) => s.machine);
  const calib = useStore((s) => (s.machine ? s.cameraCalibs[s.machine.id] : undefined));
  const [tab, setTab] = useState<Tab | null>(null);
  const running = useStore((s) => !!s.progress?.running);
  const page = useRef<{ mine: string; back: string } | null>(null);
  const tabs = m ? tabsFor(m, !!calib) : [];
  const cur = tab && tabs.includes(tab) ? tab : tabs[0];
  useEffect(() => { setTab(typeof open === "string" ? open : null); }, [open]);
  if (!open || !m) return null;

  const done = async () => {
    if (getState().progress?.running && !getState().framing) return toast(t("A job is running. Stop it first, then close."), "info");
    if (getState().framing) await stopLaser().catch(() => {});
    const p = page.current;
    page.current = null;
    if (p) {
      if (getState().pages.some((x) => x.id === p.back)) switchPage(p.back);
      removePage(p.mine);
    }
    setState({ calibrateOpen: false });
  };

  return (
    <div className="modal-back">
      <div className="modal calibrate-dialog">
        <header>
          <h2>{t("Calibrate {name}", { name: m.name })}</h2>
          <button className="icon-btn" onClick={done} disabled={running}>✕</button>
        </header>
        {tabs.length > 1 && (
          <nav className="prefs-tabs calibrate-tabs">
            {tabs.map((id) => (
              <button key={id} className={cur === id ? "on" : ""} disabled={running} onClick={() => setTab(id)}>{TAB_LABEL[id]()}</button>
            ))}
          </nav>
        )}
        <div className="calibrate-body">
          {!cur && <p className="muted-text">{t("There's nothing to calibrate on this laser: it has no camera and isn't a galvo.")}</p>}
          {cur === "position" && <PositionTab m={m} page={page} />}
          {cur === "ruler" && (galvoCard(m) ? <GalvoScaleTab m={m} page={page} /> : <RulerTab m={m} page={page} />)}
          {cur === "lens" && <LensTab m={m} />}
          {cur === "redDot" && (galvoCard(m) ? <RedDotAlign m={m} set={saveGalvo} /> : <HeadDotAlign m={m} />)}
          {cur === "timing" && <DelayTest m={m} set={saveGalvo} />}
          {cur === "camera" && <CameraTab m={m} page={page} hasCalib={!!calib} rms={calib?.rmsMm} />}
          {cur === "rotary" && <RotaryTab m={m} page={page} />}
          {cur === "rotaryLine" && <RotaryLineTab m={m} />}
        </div>
        <footer>
          <span className="calibrate-about">{!cur ? "" : cur === "ruler" && galvoCard(m)
            ? t("Burns three squares for you to measure with a ruler, so designs burn at the right size (each mirror's Scale).")
            : TAB_ABOUT[cur]()}</span>
          <button className="btn primary" onClick={done} disabled={running}>{t("Done")}</button>
        </footer>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- position and scale

type PageRef = React.MutableRefObject<{ mine: string; back: string } | null>;

/** The tab's page of its own ("Calibration"), made when the tab opens and removed by the dialog's Done. */
/** A flat-bed test: its jobs and frames go with the rotary off while the tab is open. */
function useFlatJobs() {
  useEffect(() => { setFlatJobs(true); return () => setFlatJobs(false); }, []);
}

function useCalibrationPage(page: PageRef, firstLayer: () => Layer) {
  useEffect(() => {
    if (page.current) {
      if (getState().pages.some((p) => p.id === page.current!.mine) && getState().pageId !== page.current.mine) switchPage(page.current.mine);
      return;
    }
    // one left over from a calibration PiLight was closed during (autosave brought it back): use it again
    const s0 = getState();
    const left = allPages().find((p) => p.name === t("Calibration") && p.doc.layers.every((l) => l.name === SQUARES_LAYER || l.name === RULER_LAYER || l.name === ROTARY_LAYER));
    const back = left && left.id === s0.pageId ? (s0.pages.find((p) => p.id !== left.id)?.id ?? s0.pageId) : s0.pageId;
    if (left) switchPage(left.id);
    else addPage(t("Calibration"), { layers: [firstLayer()], items: [] });
    page.current = { mine: getState().pageId, back };
  }, []);
}

function PositionTab({ m, page }: { m: Machine; page: PageRef }) {
  const calib = useStore((s) => s.cameraCalibs[m.id]);
  const tools = useStore((s) => s.connected && linkCaps(s).tools);
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => !!s.progress?.running);
  const units = useStore((s) => s.units);
  const frameSeq = useStore((s) => s.cameraFrameSeq);
  const layer = useStore((s) => (page.current && s.pageId === page.current.mine ? s.doc.layers.find((l) => l.name === SQUARES_LAYER) : undefined));
  const onPage = useStore((s) => !!page.current && s.pageId === page.current.mine);
  const [photo, setPhoto] = useState("");
  const [added, setAdded] = useState(false);
  const [ran, setRan] = useState(false);
  const [busy, setBusy] = useState<"" | "photo" | "measure">("");
  const [err, setErr] = useState("");
  const [res, setRes] = useState<(Measured & { landed: Pt[] }) | null>(null);
  const [saved, setSaved] = useState(false);
  const x1Ready = cameraKind(m, !!calib) !== "x1" || !!calib?.x1;
  const L = squareLayout(m.bedW, m.bedH);
  const d = units === "in" ? 4 : 2;
  const len = (mm: number) => fmtLenU(mm, units, d);

  // 1. the page of its own, made when the tab opens
  useCalibrationPage(page, () => squaresLayer(m));
  useFlatJobs();
  // the photo, as laid on the bed
  useEffect(() => {
    if (cam.overlay && photo) setPhoto(cam.overlay.toDataURL("image/jpeg", 0.75));
  }, [frameSeq]);
  // 5. the burn has finished
  const wasRunning = useRef(false);
  useEffect(() => {
    if (running) wasRunning.current = true;
    else if (wasRunning.current) { wasRunning.current = false; setRan(true); }
  }, [running]);

  const toMine = () => { if (page.current && getState().pageId !== page.current.mine) switchPage(page.current.mine); };
  const fail = (e: unknown) => setErr(String(e).replace(/^Error: /, ""));

  // 2. a photo
  const snap = async () => {
    setBusy("photo"); setErr("");
    try {
      await cam.takePhoto();
      if (cam.overlay) setPhoto(cam.overlay.toDataURL("image/jpeg", 0.75));
    } catch (e) { fail(e); } finally { setBusy(""); }
  };
  // 3. the squares
  const addSquares = () => {
    toMine();
    commit(withSquares(m), { selection: [] });
    setAdded(true); setRan(false); setRes(null); setSaved(false);
  };
  const setLayer = (patch: Partial<Layer>) => {
    toMine();
    const doc = getState().doc;
    commit({ ...doc, layers: doc.layers.map((l) => (l.name === SQUARES_LAYER ? { ...l, ...patch } : l)) });
  };
  // 4. run
  const run = async () => {
    toMine();
    setErr(""); setRan(false); setRes(null); setSaved(false);
    await startJob();
  };
  // 6. measure
  const measure = async () => {
    setBusy("measure"); setErr(""); setRes(null); setSaved(false);
    try {
      await cam.takePhoto();
      if (cam.overlay) setPhoto(cam.overlay.toDataURL("image/jpeg", 0.75));
      const pm = cam.photoMapping();
      if (!pm) throw new Error(t("No photo came from the camera."));
      const found = findSquares(pm.frame, L, pm.toPx);
      if ("error" in found) throw new Error(found.error);
      const landed = found.centres.map(pm.toBed);
      const r = laserCorrection(m, L.centres, landed);
      if (!r) throw new Error(t("The squares couldn't be measured. Take the photo again."));
      setRes({ ...r, landed });
    } catch (e) { fail(e); } finally { setBusy(""); }
  };
  // 7. save
  const save = () => {
    if (!res) return;
    const mm = getState().machine!;
    saveMachine({ ...mm, offsetX: res.offsetX, offsetY: res.offsetY, scaleXPct: res.scaleXPct, scaleYPct: res.scaleYPct });
    setSaved(true);
    toast(t("Calibration saved: the burn now lands where it's drawn (±{acc})", { acc: len(res.rmsMm) }));
  };

  const dpi = layer ? Math.round(25.4 / layer.interval) : 150;
  const steps: CalStep[] = [
    {
      done: !!photo,
      title: t("Lay a letter sheet of black scratch paper landscape in the middle of the bed, then take a photo"),
      body: (
        <button className="btn small" disabled={!!busy || !tools || running || !x1Ready} onClick={snap}>
          {busy === "photo" ? <><span className="spinner" />{t("Taking photo…")}</> : t("Take a Photo")}
        </button>
      ),
    },
    {
      done: added,
      title: t("Add the squares (change the settings if they don't suit your laser)"),
      body: (
        <>
          <button className="btn small" disabled={running} onClick={addSquares}>{added ? t("Add Them Again") : t("Add the Squares")}</button>
          {layer && (
            <div className="calibrate-settings">
              <BurnFields m={m} layer={layer} setLayer={setLayer} />
              <Num label={t("DPI")} value={dpi} min={25} max={1000} step={10} digits={0} onChange={(v) => setLayer({ interval: 25.4 / v })} />
            </div>
          )}
        </>
      ),
    },
    {
      done: ran,
      title: t("Engrave the squares"),
      body: running && onPage ? (
        <button className="btn small" onClick={() => stopLaser()}>{t("Stop")}</button>
      ) : (
        <button className="btn small go" disabled={!added || !connected || running} onClick={run}>{t("Run")}</button>
      ),
    },
    {
      done: !!res,
      title: t("Measure where they burned (a new photo)"),
      body: (
        <button className="btn small" disabled={!added || !!busy || !tools || running} onClick={measure}>
          {busy === "measure" ? <><span className="spinner" />{t("Measuring…")}</> : t("Measure")}
        </button>
      ),
    },
    {
      done: saved,
      title: t("Save the calibration"),
      body: res && (
        <div className="align-result">
          <table>
            <thead><tr><th /><th>{t("Now")}</th><th>{t("Measured")}</th></tr></thead>
            <tbody>
              <tr><td>{t("Offset X")}</td><td>{len(m.offsetX ?? 0)}</td><td><b>{len(res.offsetX)}</b></td></tr>
              <tr><td>{t("Offset Y")}</td><td>{len(m.offsetY ?? 0)}</td><td><b>{len(res.offsetY)}</b></td></tr>
              <tr><td>{t("Scale X")}</td><td>{(m.scaleXPct ?? 0).toFixed(2)} %</td><td><b>{res.scaleXPct.toFixed(2)} %</b></td></tr>
              <tr><td>{t("Scale Y")}</td><td>{(m.scaleYPct ?? 0).toFixed(2)} %</td><td><b>{res.scaleYPct.toFixed(2)} %</b></td></tr>
            </tbody>
          </table>
          <div className={res.maxMm < 0.5 ? "muted-text" : "warning"}>
            {t("The squares agree to ±{acc} (worst {worst}).", { acc: len(res.rmsMm), worst: len(res.maxMm) })}
            {res.maxMm >= 0.5 && " " + t("That's more than usual: check the sheet lay flat and the photo was sharp, then measure again.")}
          </div>
          {Math.abs(res.turnDeg) >= 0.2 && <div className="warning">{t("The burn is turned {deg}° from the camera's photo. LaserDog can't correct a turn: check the camera and the laser's axes are square.", { deg: res.turnDeg.toFixed(2) })}</div>}
          <button className="btn small primary" disabled={saved} onClick={save}>{saved ? t("Saved ✓") : t("Save Calibration")}</button>
        </div>
      ),
    },
  ];
  return (
    <div className="calibrate-position">
      <BedPicture m={m} photo={photo} squares={added} landed={res?.landed} />
      <CalSteps steps={steps}>
        {!x1Ready && (
          <div className="warning">
            {t("Line the camera up with the X1's own bed targets first (once, about 2 minutes, nothing burned).")}{" "}
            <button className="btn small" onClick={() => setState({ cameraAlignOpen: true })}>{t("Line up the camera…")}</button>
          </div>
        )}
        {!connected && <p className="muted-text">{t("Connect to the laser to take photos and burn the squares.")}</p>}
        {err && <div className="warning">⚠ {err}</div>}
      </CalSteps>
    </div>
  );
}

// ---------------------------------------------------------------- scale with a ruler (no camera)

/** Burn one outlined square, measure it with a ruler, save Scale X / Y. The offset isn't measured: a ruler has nothing
 *  on the bed to measure it from. */
function RulerTab({ m, page }: { m: Machine; page: PageRef }) {
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => !!s.progress?.running);
  const units = useStore((s) => s.units);
  const layer = useStore((s) => (page.current && s.pageId === page.current.mine ? s.doc.layers.find((l) => l.name === RULER_LAYER) : undefined));
  const onPage = useStore((s) => !!page.current && s.pageId === page.current.mine);
  const [ran, setRan] = useState(false);
  const [w, setW] = useState(0);
  const [h, setH] = useState(0);
  const [saved, setSaved] = useState(false);
  const side = rulerSide(m);
  const len = (mm: number) => fmtLenU(mm, units, units === "in" ? 3 : 1);
  useCalibrationPage(page, () => rulerLayer(m));
  useFlatJobs();
  // the square goes on the tab's page as it opens: the first step is only checking its settings (the user, 2026-12-09)
  useEffect(() => { toMine(); commit(withRulerSquare(m), { selection: [] }); }, []);
  const wasRunning = useRef(false);
  useEffect(() => {
    if (running) wasRunning.current = true;
    else if (wasRunning.current) { wasRunning.current = false; setRan(true); }
  }, [running]);
  const toMine = () => { if (page.current && getState().pageId !== page.current.mine) switchPage(page.current.mine); };
  const setLayer = (patch: Partial<Layer>) => {
    toMine();
    const doc = getState().doc;
    commit({ ...doc, layers: doc.layers.map((l) => (l.name === RULER_LAYER ? { ...l, ...patch } : l)) });
  };
  const run = async () => { toMine(); setRan(false); setSaved(false); await startJob(); };
  // a reading more than 10 % off the asked size is more likely a misread than the laser
  const off = (v: number) => v > 0 && Math.abs(v - side) > side * 0.1;
  const ok = w > 0 && h > 0 && !off(w) && !off(h);
  const sx = ok ? rulerScale(m.scaleXPct ?? 0, side, w) : 0;
  const sy = ok ? rulerScale(m.scaleYPct ?? 0, side, h) : 0;
  const save = () => {
    const mm = getState().machine!;
    saveMachine({ ...mm, scaleXPct: sx, scaleYPct: sy });
    setSaved(true);
    toast(t("Scale saved: Scale X {x} %, Scale Y {y} %.", { x: sx.toFixed(2), y: sy.toFixed(2) }));
  };

  const steps: CalStep[] = [
    {
      done: ran,
      title: t("Check the speed and power for a {size} square in the middle of the bed", { size: len(side) }),
      body: (
        <>
          {layer && (
            <div className="calibrate-settings">
              <BurnFields m={m} layer={layer} setLayer={setLayer} />
            </div>
          )}
        </>
      ),
    },
    {
      done: ran,
      title: t("Burn it on a flat piece of scrap"),
      body: running && onPage ? (
        <button className="btn small" onClick={() => stopLaser()}>{t("Stop")}</button>
      ) : (
        <button className="btn small go" disabled={!connected || running} onClick={run}>{t("Run")}</button>
      ),
    },
    {
      done: ok,
      title: t("Measure it with a ruler or calipers, from the middle of one line to the middle of the other"),
      body: (
        <div className="calibrate-settings">
          <Num label={t("Width (left to right)")} unit="mm" value={w} min={0} step={0.1} blank={0} placeholder={t("about {size}", { size: len(side) })} onChange={setW} />
          <Num label={t("Height (front to back)")} unit="mm" value={h} min={0} step={0.1} blank={0} placeholder={t("about {size}", { size: len(side) })} onChange={setH} />
        </div>
      ),
    },
    {
      done: saved,
      title: t("Save the calibration"),
      body: (off(w) || off(h)) ? (
        <div className="warning">{t("That's more than 10 % from {size}: measure again (the middle of the lines, in mm).", { size: len(side) })}</div>
      ) : ok && (
        <div className="align-result">
          <table>
            <thead><tr><th /><th>{t("Now")}</th><th>{t("Measured")}</th></tr></thead>
            <tbody>
              <tr><td>{t("Scale X")}</td><td>{(m.scaleXPct ?? 0).toFixed(2)} %</td><td><b>{sx.toFixed(2)} %</b></td></tr>
              <tr><td>{t("Scale Y")}</td><td>{(m.scaleYPct ?? 0).toFixed(2)} %</td><td><b>{sy.toFixed(2)} %</b></td></tr>
            </tbody>
          </table>
          <button className="btn small primary" disabled={saved} onClick={save}>{saved ? t("Saved ✓") : t("Save Calibration")}</button>
        </div>
      ),
    },
  ];
  return (
    <div className="calibrate-position">
      <RulerPicture m={m} side={side} added />
      <CalSteps steps={steps}>
        {!connected && <p className="muted-text">{t("Connect to the laser to burn the square.")}</p>}
        <p className="muted-text">{t("A ruler measures the laser's size, not where it burns on the bed: the offset needs a camera.")}</p>
      </CalSteps>
    </div>
  );
}

// ---------------------------------------------------------------- a galvo's scale with a ruler

/** Burn three squares one inside the other, measure them, save each mirror's Scale (Device Settings ▸ Advanced). They
 *  burn with everything else as set, a lens calibration too, so it can also check or trim one. */
function GalvoScaleTab({ m, page }: { m: Machine; page: PageRef }) {
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => !!s.progress?.running);
  const framing = useStore((s) => !!s.framing);
  const units = useStore((s) => s.units);
  const layer = useStore((s) => (page.current && s.pageId === page.current.mine ? s.doc.layers.find((l) => l.name === RULER_LAYER) : undefined));
  const [ran, setRan] = useState(false);
  const [saved, setSaved] = useState(false);
  const sides = scaleSides(m);
  const [reads, setReads] = useState<SquareRead[]>(() => sides.map((side) => ({ side, w: 0, h: 0 })));
  const len = (mm: number) => fmtLenU(mm, units, units === "in" ? 3 : 0);
  // the field shows the unit itself
  const about = (mm: number) => t("about {length}", { length: len(mm).replace(/ (mm|in)$/, "") });
  useCalibrationPage(page, () => rulerLayer(m));
  useFlatJobs();
  const toMine = () => { if (page.current && getState().pageId !== page.current.mine) switchPage(page.current.mine); };
  useEffect(() => { toMine(); commit(withScaleSquares(m), { selection: [] }); }, []);
  // a frame runs as a job does: only Run's counts
  const burning = useRef<"" | "asked" | "running">("");
  useEffect(() => {
    if (running && burning.current === "asked") burning.current = "running";
    else if (!running && burning.current === "running") { burning.current = ""; setRan(true); }
  }, [running]);
  const setLayer = (patch: Partial<Layer>) => {
    toMine();
    const doc = getState().doc;
    commit({ ...doc, layers: doc.layers.map((l) => (l.name === RULER_LAYER ? { ...l, ...patch } : l)) });
  };
  const g: GalvoSettings = { ...DEFAULT_GALVO, ...m.galvo };
  const run = async () => {
    toMine();
    setRan(false);
    setSaved(false);
    setReads(sides.map((side) => ({ side, w: 0, h: 0 })));
    rememberBurn("scale", m.id, scalesOf(g));
    burning.current = "asked";
    await startJob();
  };
  const frame = async () => {
    if (framing) return stopLaser();
    burning.current = "";
    toMine();
    await frameJob();
  };
  // leaving the tab stops a frame
  const framingRef = useRef(framing);
  framingRef.current = framing;
  useEffect(() => () => { if (framingRef.current) stopLaser(); }, []);

  const read = (side: number, p: Partial<SquareRead>) => { setSaved(false); setReads((o) => o.map((x) => (x.side === side ? { ...x, ...p } : x))); };
  const x = squaresRatio(reads, "w"), y = squaresRatio(reads, "h");
  const wild = [...x.wild, ...y.wild], odd = [...x.odd, ...y.odd];
  const ok = x.ratio > 0 && y.ratio > 0 && !wild.length;
  const burned = burnScales("scale", m.id, scalesOf(g));
  const next = ok ? scaleResult(m, g, burned, 1 / x.ratio, 1 / y.ratio) : g;
  const save = () => {
    const mm = getState().machine!;
    const galvo = scaleResult(mm, { ...DEFAULT_GALVO, ...mm.galvo }, burned, 1 / x.ratio, 1 / y.ratio);
    saveMachine({ ...mm, galvo });
    markScaled(mm.id, true);
    setSaved(true);
    toast(t("Scale saved: Galvo 1 {a} %, Galvo 2 {b} %.", { a: galvo.galvo1.scale.toFixed(2), b: galvo.galvo2.scale.toFixed(2) }));
  };
  const name = (n: 1 | 2) => ((n === 2) === g.galvo2IsX ? t("Galvo {n} (moves X)", { n }) : t("Galvo {n} (moves Y)", { n }));
  const biggest = sides[sides.length - 1];

  const steps: CalStep[] = [
    {
      done: ran,
      title: t("Lay a flat piece of scrap bigger than {size} under the lens and focus. Frame to see where the squares go.", { size: len(biggest) }),
      body: <button className="btn small" disabled={!connected || (running && !framing)} onClick={frame}>{framing ? t("Stop Frame") : t("Frame")}</button>,
    },
    {
      done: ran,
      title: t("Check the speed and power, then burn the squares"),
      body: (
        <>
          {layer && <div className="calibrate-settings"><BurnFields m={m} layer={layer} setLayer={setLayer} /></div>}
          {running && !framing ? (
            <button className="btn small" onClick={() => stopLaser()}>{t("Stop")}</button>
          ) : (
            <button className="btn small go" disabled={!connected || running} onClick={run}>{t("Run")}</button>
          )}
        </>
      ),
    },
    {
      done: ok,
      title: t("Measure the squares, from the middle of one line to the middle of the other. The biggest one counts most; leave out any you can't measure."),
      body: reads.map((q) => (
        <div className="calibrate-settings scale-row" key={q.side}>
          <span className="scale-side">{t("{size} square", { size: len(q.side) })}</span>
          <Num label={t("Width (left to right)")} unit="mm" value={q.w} min={0} step={0.1} blank={0} placeholder={about(q.side)} onChange={(w) => read(q.side, { w })} />
          <Num label={t("Height (front to back)")} unit="mm" value={q.h} min={0} step={0.1} blank={0} placeholder={about(q.side)} onChange={(h) => read(q.side, { h })} />
        </div>
      )),
    },
    {
      done: saved,
      title: t("Save the calibration"),
      body: wild.length ? (
        <div className="warning">{t("Less than half or more than twice {size} can't be right: measure that square again.", { size: len(wild[0]) })}</div>
      ) : ok && (
        <div className="align-result">
          {odd.length > 0 && (
            <div className="warning">{t("The squares don't agree: measure {sizes} again. If that's right, the field isn't even: do Galvo lens again, then this test.", { sizes: sides.filter((s) => odd.includes(s)).map(len).join(", ") })}</div>
          )}
          <table>
            <thead><tr><th>{t("Scale")}</th><th>{t("Burned with")}</th><th>{t("Measured")}</th></tr></thead>
            <tbody>
              <tr><td>{name(1)}</td><td>{burned[0].toFixed(2)} %</td><td><b>{next.galvo1.scale.toFixed(2)} %</b></td></tr>
              <tr><td>{name(2)}</td><td>{burned[1].toFixed(2)} %</td><td><b>{next.galvo2.scale.toFixed(2)} %</b></td></tr>
            </tbody>
          </table>
          <button className="btn small primary" disabled={saved} onClick={save}>{saved ? t("Saved ✓") : t("Save Calibration")}</button>
        </div>
      ),
    },
  ];
  return (
    <div className="calibrate-position">
      <ScalePicture m={m} sides={sides} />
      <CalSteps steps={steps}>
        {!connected && <p className="muted-text">{t("Connect to the laser to burn the squares.")}</p>}
        <p className="muted-text">{t("Do this last. It sets the size only; Galvo lens corrects bowed or uneven lines, but sets the size again.")}</p>
      </CalSteps>
    </div>
  );
}

/** The field with the Scale test's squares, and which way to measure them. */
function ScalePicture({ m, sides }: { m: Machine; sides: number[] }) {
  const big = sides[sides.length - 1], x = m.bedW / 2 - big / 2, y = m.bedH / 2 - big / 2;
  const a = Math.max(m.bedW, m.bedH) / 60;
  return (
    <svg className="calibrate-bed" viewBox={`0 0 ${m.bedW} ${m.bedH}`} preserveAspectRatio="xMidYMid meet">
      <rect x={0} y={0} width={m.bedW} height={m.bedH} className="bed" />
      {sides.map((s) => <rect key={s} x={m.bedW / 2 - s / 2} y={m.bedH / 2 - s / 2} width={s} height={s} className="target" />)}
      <g className="ruler-arrows">
        <line x1={x} y1={y - a * 1.5} x2={x + big} y2={y - a * 1.5} />
        <line x1={x - a * 1.5} y1={y} x2={x - a * 1.5} y2={y + big} />
      </g>
    </svg>
  );
}

// ---------------------------------------------------------------- rotary scale

/** Burn a square round the object on the rotary, measure it round the object, save the rotary's steps per rotation
 *  (its gearing; the roller and object sizes were measured). Moved here from the Rotary tab (the user, 2026-12-09). */
function RotaryTab({ m, page }: { m: Machine; page: PageRef }) {
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => !!s.progress?.running);
  const units = useStore((s) => s.units);
  const layer = useStore((s) => (page.current && s.pageId === page.current.mine ? s.doc.layers.find((l) => l.name === ROTARY_LAYER) : undefined));
  const onPage = useStore((s) => !!page.current && s.pageId === page.current.mine);
  const [ran, setRan] = useState(false);
  const [burned, setBurned] = useState(0);
  const [saved, setSaved] = useState("");
  const side = rotarySide(m);
  const fix = rotaryFix(m);
  const len = (mm: number) => fmtLenU(mm, units, units === "in" ? 3 : 1);
  useCalibrationPage(page, () => rotaryLayer(m));
  // the square goes on the tab's page as it opens: the first step is only checking its settings (the user, 2026-12-09)
  useEffect(() => { toMine(); commit(withRotarySquare(m), { selection: [] }); }, []);
  const wasRunning = useRef(false);
  useEffect(() => {
    if (running) wasRunning.current = true;
    else if (wasRunning.current) { wasRunning.current = false; setRan(true); }
  }, [running]);
  const toMine = () => { if (page.current && getState().pageId !== page.current.mine) switchPage(page.current.mine); };
  const setLayer = (patch: Partial<Layer>) => {
    toMine();
    const doc = getState().doc;
    commit({ ...doc, layers: doc.layers.map((l) => (l.name === ROTARY_LAYER ? { ...l, ...patch } : l)) });
  };
  const run = async () => { toMine(); setRan(false); setSaved(""); await startJob(); };
  // back to step 1 with a fresh square (the user, 2026-12-10): after saving, burn again to check the new value
  const restart = () => {
    toMine(); setRan(false); setBurned(0); setSaved("");
    commit(withRotarySquare(getState().machine ?? m), { selection: [] });
  };
  // more than four times off is more likely a misread than the rotary (a guessed steps per rotation can be twice
  // off: the Omni 1's rollers set to 68000 burned 20 mm as 41.5, the user 2026-12-10)
  const misread = burned > 0 && (burned < side / 4 || burned > side * 4);
  const ok = burned > 0 && !misread;
  const value = ok ? rotaryCorrected(m, side, burned) : 0;
  const now = fix === "roller" ? m.rotary.rollerDiameter : rotarySteps(m.rotary);
  const what = fix === "roller" ? t("Roller diameter") : m.rotary.kind === "chuck" ? t("Chuck steps per rotation") : t("Roller steps per rotation");
  const show = (v: number) => (fix === "roller" ? `${v} mm` : String(v));
  const save = () => {
    const mm = getState().machine!;
    const rotary = fix === "roller" ? { ...mm.rotary, rollerDiameter: value } : { ...mm.rotary, ...rotaryStepsPatch(mm.rotary, value) };
    saveMachine({ ...mm, rotary });
    const text = t("{what} {old} → {new}.", { what, old: show(now), new: show(value) });
    setSaved(text);
    toast(t("Rotary scale saved: {text}", { text }));
  };

  const steps: CalStep[] = [
    {
      done: ran,
      title: t("Check the speed and power for a {size} square", { size: len(side) }),
      body: (
        <>
          {layer && (
            <div className="calibrate-settings">
              <BurnFields m={m} layer={layer} setLayer={setLayer} />
            </div>
          )}
        </>
      ),
    },
    {
      done: ran,
      title: t("Put scrap on the rotary (masking tape round the object works), focus on it, and burn the square"),
      body: running && onPage ? (
        <button className="btn small" onClick={() => stopLaser()}>{t("Stop")}</button>
      ) : (
        <button className="btn small go" disabled={!connected || running} onClick={run}>{t("Run")}</button>
      ),
    },
    {
      done: ok,
      title: m.motion === "galvo" ? t("Measure the square round the object, from the middle of one line to the middle of the other, gaps included if it came out in pieces") : t("Measure the square round the object, from the middle of one line to the middle of the other"),
      body: (
        <div className="calibrate-settings">
          <Num label={t("Round the object")} unit="mm" value={burned} min={0} step={0.1} blank={0} placeholder={t("about {size}", { size: len(side) })} onChange={(v) => { setBurned(v); setSaved(""); }} />
        </div>
      ),
    },
    {
      done: !!saved,
      title: t("Save the calibration"),
      body: misread ? (
        <div className="warning">{t("That's more than four times off {size}: measure again (round the object, in mm).", { size: len(side) })}</div>
      ) : ok && (
        <div className="align-result">
          <table>
            <thead><tr><th /><th>{t("Now")}</th><th>{t("Measured")}</th></tr></thead>
            <tbody>
              <tr><td>{what}</td><td>{show(now)}</td><td><b>{show(value)}</b></td></tr>
            </tbody>
          </table>
          <button className="btn small primary" disabled={!!saved} onClick={save}>{saved ? t("Saved ✓") : t("Save Calibration")}</button>
        </div>
      ),
    },
  ];
  return (
    <div className="calibrate-position">
      <RotaryPicture side={side} frontToBack={!!m.rotary.frontToBack} added />
      <CalSteps steps={steps}>
        {!connected && <p className="muted-text">{t("Connect to the laser to burn the square.")}</p>}
        {(ran || burned > 0 || !!saved) && (
          <button className="btn small" disabled={running} onClick={restart}>{t("Start Over")}</button>
        )}
        <p className="muted-text">{t("Only the size round the object is measured: the size along it is the laser's own (Scale, or for a galvo, focus on the object).")}</p>
      </CalSteps>
    </div>
  );
}

// ---------------------------------------------------------------- rotary position

/** The line a galvo burns rotary jobs on: across the field's middle (front to back with the object lying that way),
 *  90 % of the field long. */
function rotaryLine(m: Machine): [number, number][] {
  const ftb = !!m.rotary.frontToBack;
  const len = (ftb ? m.bedH : m.bedW) * 0.9;
  const mid = (ftb ? m.bedW : m.bedH) / 2;
  const a = ((ftb ? m.bedH : m.bedW) - len) / 2;
  const at = (u: number): [number, number] => (ftb ? [mid, u] : [u, mid]);
  return [at(a), at(a + len), at(a)];
}

/** Frame a red line down the axis of rotation (the user, 2026-12-11: "All it really has to do is frame a red line
 *  down the axis of rotation"): rotary jobs burn on the field's middle line, so the rotary goes with the object's
 *  axis right under it. Laser off; the frame loops until stopped, like every galvo frame. */
function RotaryLineTab({ m }: { m: Machine }) {
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => !!s.progress?.running);
  const framing = useStore((s) => !!s.framing);
  const [seen, setSeen] = useState(false);
  const frame = async () => {
    if (framing) return stopLaser();
    try {
      await api.frameXtoolV2(getState().session, rotaryLine(m), flat(m), 0);
      setState({ framing: true });
      setSeen(true);
    } catch (e) {
      toast(String(e), "error");
    }
  };
  // closing the tab stops the frame
  const framingRef = useRef(framing);
  framingRef.current = framing;
  useEffect(() => () => { if (framingRef.current) stopLaser(); }, []);
  const ftb = !!m.rotary.frontToBack;
  const steps: CalStep[] = [
    {
      done: seen,
      title: t("Frame the red line: it's where rotary jobs burn"),
      body: (
        <button className="btn small" disabled={!connected || (running && !framing)} onClick={frame}>{framing ? t("Stop Frame") : t("Frame")}</button>
      ),
    },
    {
      done: false,
      title: ftb
        ? t("Move the rotary until the line runs front to back along the top of the object, right above its axis, the whole length")
        : t("Move the rotary until the line runs left to right along the top of the object, right above its axis, the whole length"),
      body: <p className="muted-text">{t("Turn the object a little: the line should stay on the same line of it. Then stop the frame.")}</p>,
    },
  ];
  const W = 100, H = 70;
  return (
    <div className="calibrate-position">
      <svg className="calibrate-bed" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet">
        <g transform={ftb ? `rotate(90 ${W / 2} ${H / 2})` : undefined}>
          <rect x={6} y={H / 2 - 19} width={W - 12} height={38} rx={4} className="bed" />
          <line x1={10} y1={H / 2} x2={W - 10} y2={H / 2} className="red-frame" />
        </g>
      </svg>
      <CalSteps steps={steps}>
        {!connected && <p className="muted-text">{t("Connect to the laser to frame the line.")}</p>}
      </CalSteps>
    </div>
  );
}

/** A calibration burn's laser settings, as the layer pane has them for this laser (the user, 2026-12-10): Speed,
 *  then Power, Frequency and Q-Pulse where the laser's layers have them (no Power on the Omni 1). */
export function BurnFields({ m, layer, setLayer }: { m: Machine; layer: Layer; setLayer: (p: Partial<Layer>) => void }) {
  const f = layerFieldsFor(m);
  const r = f.range;
  return (
    <>
      <Num label={t("Speed")} unit="mm/s" value={layer.speed} min={1} step={10} onChange={(speed) => setLayer({ speed })} />
      {f.has("power") && (
        <Num label={t("Power")} unit="%" value={layer.powerMax} min={r("power").min ?? 0} max={r("power").max ?? 100} step={1} onChange={(p) => setLayer({ powerMax: p, powerMin: p })} />
      )}
      {f.has("frequency") && (
        <Num label={t("Frequency")} unit="kHz" value={layer.frequencyKhz} min={r("frequency").min ?? 1} max={r("frequency").max} step={r("frequency").step ?? 5} onChange={(frequencyKhz) => setLayer({ frequencyKhz })} />
      )}
      {f.has("qPulse") && (
        <Num label={t("Q-Pulse")} unit="ns" value={layer.pulseNs} min={r("qPulse").min ?? 1} max={r("qPulse").max} step={r("qPulse").step ?? 1} onChange={(pulseNs) => setLayer({ pulseNs })} />
      )}
    </>
  );
}

/** An object on the rotary with the square on it, and the way round it to measure. */
function RotaryPicture({ side, frontToBack, added }: { side: number; frontToBack: boolean; added: boolean }) {
  // a tube lying left to right (or front to back), the square on its top, an arrow round it
  const W = 100, H = 70, s = 22;
  const x = W / 2 - s / 2, y = H / 2 - s / 2;
  return (
    <svg className="calibrate-bed" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet">
      <g transform={frontToBack ? `rotate(90 ${W / 2} ${H / 2})` : undefined}>
        <rect x={6} y={y - 8} width={W - 12} height={s + 16} rx={4} className="bed" />
        <rect x={x} y={y} width={s} height={s} className={added ? "target" : "sheet"} />
        <g className="ruler-arrows">
          <line x1={x - 4} y1={y} x2={x - 4} y2={y + s} />
        </g>
      </g>
      <text x={W / 2} y={H - 3} textAnchor="middle" className="rotary-size">{Math.round(side)} mm</text>
    </svg>
  );
}

/** The bed with the square in its middle, and which way to measure it. */
function RulerPicture({ m, side, added }: { m: Machine; side: number; added: boolean }) {
  const x = m.bedW / 2 - side / 2, y = m.bedH / 2 - side / 2;
  const a = Math.max(m.bedW, m.bedH) / 60;
  return (
    <svg className="calibrate-bed" viewBox={`0 0 ${m.bedW} ${m.bedH}`} preserveAspectRatio="xMidYMid meet">
      <rect x={0} y={0} width={m.bedW} height={m.bedH} className="bed" />
      <rect x={x} y={y} width={side} height={side} className={added ? "target" : "sheet"} />
      <g className="ruler-arrows">
        <line x1={x} y1={y - a * 1.5} x2={x + side} y2={y - a * 1.5} />
        <line x1={x - a * 1.5} y1={y} x2={x - a * 1.5} y2={y + side} />
      </g>
    </svg>
  );
}

/** The bed, small: the photo, where the sheet goes, the squares, and where they burned. The scroll wheel zooms about
 *  the middle, from the whole bed in to the dashed sheet; no panning (the user, 2026-12-08). */
function BedPicture({ m, photo, squares, landed }: { m: Machine; photo: string; squares: boolean; landed?: Pt[] }) {
  const L = squareLayout(m.bedW, m.bedH);
  const [view, setView] = useState({ x: 0, y: 0, w: m.bedW, h: m.bedH });
  const ref = useRef<SVGSVGElement>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  // a view of width w, centered on the sheet (kept inside the bed); zoomed all the way in the dashed sheet just fills
  // it (both ways), all the way out it's the whole bed, as it starts (the user, 2026-12-08)
  const fit = (want: number) => {
    const minW = Math.min(m.bedW, Math.max(L.sheet.w * 1.02, (L.sheet.h * 1.02 * m.bedW) / m.bedH));
    const w = Math.min(m.bedW, Math.max(minW, want));
    const h = (w * m.bedH) / m.bedW;
    const cx = L.sheet.x + L.sheet.w / 2, cy = L.sheet.y + L.sheet.h / 2;
    return { w, h, x: Math.min(m.bedW - w, Math.max(0, cx - w / 2)), y: Math.min(m.bedH - h, Math.max(0, cy - h / 2)) };
  };
  // React's wheel handler can't stop the dialog scrolling (it's passive), so this one is added by hand
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      // about the sheet's middle, never the pointer, so it closes in on the dashed outline (the user, 2026-12-08)
      const f = Math.exp(Math.max(-0.5, Math.min(0.5, e.deltaY * 0.004)));
      setView(fit(viewRef.current.w * f));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [m.bedW, m.bedH]);
  const r = view.w / 120;
  return (
    <svg
      ref={ref}
      className="calibrate-bed"
      viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      preserveAspectRatio="xMidYMid meet"
      onDoubleClick={() => setView({ x: 0, y: 0, w: m.bedW, h: m.bedH })}
    >
      <title>{t("Scroll to zoom in to the sheet; double-click to see the whole bed")}</title>
      <rect x={0} y={0} width={m.bedW} height={m.bedH} className="bed" />
      {photo && <image href={photo} x={0} y={0} width={m.bedW} height={m.bedH} preserveAspectRatio="none" />}
      <rect x={L.sheet.x} y={L.sheet.y} width={L.sheet.w} height={L.sheet.h} className="sheet" />
      {squares && [...L.centres.map((c) => ({ c, s: L.size })), { c: L.marker, s: L.markerSize }].map(({ c, s }, i) => (
        <rect key={i} x={c.x - s / 2} y={c.y - s / 2} width={s} height={s} className="square" />
      ))}
      {landed?.map((p, i) => (
        <g key={i} className="landed">
          <line x1={p.x - r * 2} y1={p.y} x2={p.x + r * 2} y2={p.y} />
          <line x1={p.x} y1={p.y - r * 2} x2={p.x} y2={p.y + r * 2} />
        </g>
      ))}
    </svg>
  );
}

// ---------------------------------------------------------------- galvo settings saved from the tabs

/** Red dot nudges and picked delays go straight onto the laser (the store's, so nudges add up). */
function saveGalvo(p: Partial<GalvoSettings>) {
  const mm = getState().machine;
  if (mm) saveMachine({ ...mm, galvo: { ...DEFAULT_GALVO, ...mm.galvo, ...p } });
}

// ---------------------------------------------------------------- galvo lens

function LensTab({ m }: { m: Machine }) {
  return (
    <GalvoCalibrate
      m={m}
      onSave={(correction) => {
        const mm = getState().machine!;
        const g: GalvoSettings = { ...DEFAULT_GALVO, ...mm.galvo };
        const burned = burnScales("lens", mm.id, scalesOf(g));
        rememberBurn("lens", mm.id, burned);
        // a Scale burn from before says nothing about the field as it is now
        forgetBurn("scale", mm.id);
        markScaled(mm.id, false);
        const galvo = lensResult(mm, g, correction, burned);
        saveMachine({ ...mm, galvo });
        toast(t("Lens calibration saved. Scale: Galvo 1 {a} %, Galvo 2 {b} %.", { a: galvo.galvo1.scale.toFixed(2), b: galvo.galvo2.scale.toFixed(2) }));
      }}
    />
  );
}

// ---------------------------------------------------------------- a camera over the bed

function CameraTab({ m, page, hasCalib, rms }: { m: Machine; page: PageRef; hasCalib: boolean; rms?: number }) {
  const units = useStore((s) => s.units);
  // the squares go on the dialog's own page, for Align camera's Run (issue 62: that window covers the Job pane's Start,
  // so there was no way to run them)
  useCalibrationPage(page, () => squaresLayer(m));
  useFlatJobs();
  useEffect(() => { setJobsOnBed(true); return () => setJobsOnBed(false); }, []);
  useEffect(() => { commit(withOnlySquares(m), { selection: [] }); }, []);
  return (
    <div className="calibrate-camera">
      <MenuIcon id="tools.calibrate" size={28} />
      <p className="muted-text">
        {hasCalib
          ? t("Aligned to ±{acc}. The camera is lined up with where the laser burns.", { acc: fmtLenU(rms ?? 0, units, units === "in" ? 4 : 2) })
          : t("Burn nine squares on a letter sheet of black scratch paper and LaserDog lines the camera (or a photo of the bed) up with them.")}
      </p>
      <p className="muted-text">{t("A camera over the bed is lined up with where the laser burns, so it can't measure the laser's own offset and scale. For those, burn a square, measure it with a ruler and set Scale X / Y in Device Settings.")}</p>
      <button className="btn" onClick={() => setState({ cameraAlignOpen: true })}>{hasCalib ? t("Align again…") : t("Align the camera…")}</button>
    </div>
  );
}
