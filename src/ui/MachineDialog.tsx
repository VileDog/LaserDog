// Machine Settings: add, duplicate, edit and delete machines; fill the GRBL
// numbers straight from the controller's `$$` settings.
import { isPlasma, plasmaPatch } from "../lib/plasma";
import { bladePatch, isBlade, isCutter } from "../lib/blade";
import { BladeMachineFields } from "./BladeFields";
import { PlasmaMachineFields } from "./PlasmaFields";
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../lib/i18n";
import { save as saveFile } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { ShareLaserDialog } from "./ShareLaser";
import { unverifiedModel } from "../lib/laserCatalog";
import { sendWorks } from "../lib/verifyLaser";
import { simulating } from "../lib/connKinds";
import { backUpLaser, openLaserTest, readDollars } from "../lib/actions";
import { FRAME_POWER_MAX, finishOf, framePowerPct } from "../lib/frame";
import { isGrbl } from "../lib/macros";
import { capsFor, galvoCard } from "../lib/caps";
import { driverOf, driverOptions } from "../lib/pidev/drivers";
import { chooseCor } from "../lib/jczFiles";
import { getState, setState, toast, useStore } from "../lib/store";
import { catalog, isCustom, newMachineId, resetMachine, saveMachine } from "../lib/machineSettings";
import { userChanges, withMakerValue } from "../lib/pidev/deviceUpdates";
import { editDeviceOf, saveToDevice } from "./LaserDeviceEditor";
import { machineFromDollars } from "../lib/grblSettings";
import type { GcodeBlocks, Controller, GalvoAxis, GalvoSettings, LaserKind, Machine } from "../lib/types";
import { Num, Segmented, Select, Toggle, useSpeedUnit } from "./fields";
import { getPrefs, setPrefs, usePrefs } from "../lib/prefs";
import { ConnectStep } from "./AddLaserWizard";
import { openCalibrate } from "./CalibrateDialog";
import { ChecklistDialog, type CheckId } from "./SetupChecklist";
import { withSaved } from "../lib/keptLaser";
import { calStale } from "../lib/galvoCal";
import { fmtLen } from "../lib/units";
import { deviceTabsFor, makerValue, registerDeviceTab, setMakerValue, type DeviceTab, type DeviceTabProps, type MakerField, type MakerPage } from "../lib/deviceTabs";


export function MachineDialog() {
  const draft = useStore((s) => s.machineDraft);
  const [m, setM] = useState<Machine | null>(draft);
  const [tab, setTab] = useState("machine");
  const [sharing, setSharing] = useState(false);
  useEffect(() => {
    setM(draft);
    // Help ▸ Setup Checklist… on a galvo-card laser: straight to Advanced, where its checklist is
    if (draft && getState().setupOpen) setTab("advanced");
  }, [draft]);
  // Calibrate Laser… saves to the laser straight away: when it closes, take what it may have changed into the
  // settings being edited, so OK here doesn't put the old values back
  const calibrating = useStore((s) => !!s.calibrateOpen);
  const wasCalibrating = useRef(false);
  const calBefore = useRef("null");
  useEffect(() => {
    const saved = JSON.stringify(getState().machines.find((x) => x.id === draft?.id)?.galvo?.correction ?? null);
    // the lens calibration only if a new one was made: one loaded or removed here, not saved yet, stays so
    const made = calBefore.current !== saved;
    if (wasCalibrating.current && !calibrating) setM((cur) => (cur ? withCalibration(cur, made) : cur));
    if (calibrating && !wasCalibrating.current) calBefore.current = saved;
    wasCalibrating.current = calibrating;
  }, [calibrating]);
  // Edit Device… opens over this dialog, which is there again when it closes (the user, 2026-12-13). Saving the device may
  // have updated the laser: take that in, except where it was changed here
  const editing = useStore((s) => !!s.deviceEditor);
  const before = useRef<Machine | null>(null);
  useEffect(() => {
    const now = getState().machines.find((x) => x.id === draft?.id) ?? null;
    if (!editing && before.current && now) {
      const was = before.current;
      setM((cur) => (cur && cur.id === now.id ? withSaved(cur, was, now) : cur));
    }
    before.current = editing ? now : null;
  }, [editing]);
  if (!draft || !m) return null;
  const close = () => setState({ machineDraft: null });
  const up = (p: Partial<Machine>) => setM({ ...m, ...p });
  const custom = isCustom(m.id);
  const isNew = !getState().machines.some((x) => x.id === m.id);
  const tabs = deviceTabsFor(m, makerTab);
  const cur = tabs.find((t) => t.id === tab) ?? tabs[0];

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal machine-dialog">
        <header>
          <h2>{isNew ? t("New device") : t("Device Settings")}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        {!isNew && unverifiedModel(m) && !m.worksSent && <VerifyBanner m={m} set={setM} close={close} />}
        <div className="prefs-panel">
          <nav className="prefs-tabs">
            {tabs.map((t) => (
              <button key={t.id} className={cur.id === t.id ? "on" : ""} onClick={() => setTab(t.id)}>{t.label}</button>
            ))}
          </nav>
          {/* every tab is drawn in the same spot, only the chosen one visible, so the dialog is as tall as its tallest tab
              and keeps its size when switching (the user, 2026-12-07) */}
          <div className="prefs-stack" key={draft.id}>
            {tabs.map((t) => (
              <div key={t.id} className={`prefs-body tab-${t.id}${t.id === cur.id ? "" : " hidden"}`} aria-hidden={t.id !== cur.id}>
                <t.Page m={m} up={up} />
              </div>
            ))}
          </div>
        </div>
        <footer>
          {!isNew && !custom && (
            <button className="btn" title={t("Undo your changes and go back to the built-in settings for this model")} onClick={() => { const p = resetMachine(m.id); if (p) setM(p); toast(t("Back to the built-in settings.")); }}>{t("Reset to defaults")}</button>
          )}
          {!isNew && (
            <button className="btn" onClick={() => setM({ ...m, id: newMachineId(), name: `${m.name} (copy)` })} title={t("Start a new machine from these settings")}>{t("Duplicate")}</button>
          )}
          {!isNew && !m.virtualLaser && !isCutter(m) && (
            <button className="btn" title={t("Open the laser device file it was set up from in the Laser Device Editor (or make one from these settings)")} onClick={() => void editDeviceOf(m)}>{t("Edit Device…")}</button>
          )}
          {!isNew && !m.virtualLaser && (
            <button className="btn" onClick={() => void backUpLaser(m)} title={isCutter(m) ? t("Save everything about this device to a file: its settings, macros, name and material settings. Keep it safe, or use it on another computer") : t("Save everything about this device to a file: its settings, calibration, rotary, macros, name and connection, camera alignment and material settings. Keep it safe, or use it on another computer")}>{t("Back Up This Device…")}</button>
          )}
          {!m.virtualLaser && !isCutter(m) && (
            <button className="btn" onClick={() => setSharing(true)} title={t("Send these settings to PiLight, so this device can be added to the Manufacturer / Model list for everyone")}>{t("Share This Device…")}</button>
          )}
          {sharing && <ShareLaserDialog m={m} close={() => setSharing(false)} />}
          <span className="spacer" />
          <button className="btn" onClick={close}>{t("Cancel")}</button>
          <button
            className="btn primary"
            disabled={!m.name.trim()}
            onClick={() => {
              saveMachine({ ...m, name: m.name.trim() });
              toast(isNew ? t("Added “{v}”.", { v: String(m.name.trim()) }) : t("Device settings saved."));
              close();
            }}
          >
            {isNew ? t("Add machine") : t("Save")}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** An unverified catalog laser: Test OK… (it works, with optional comments) or Something's wrong… */
function VerifyBanner({ m, set, close }: { m: Machine; set: (m: Machine) => void; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState("");
  const [contact, setContact] = useState("");
  const works = async () => {
    setBusy(true);
    try {
      set(await sendWorks(m, { comment, contact }));
      toast(t("Thanks! PiLight's developer has been told this device works."));
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="verify-banner">
      <div>
        <b>{t("Unverified device.")}</b>{" "}
        {m.jobDone
          ? t("Nobody has told PiLight yet that the {maker} {model} works with it. Did your jobs go well?", { maker: String(m.maker), model: String(m.model) })
          : t("Nobody has told PiLight yet that the {maker} {model} works with it. Once you've tried it, say how it went here.", { maker: String(m.maker), model: String(m.model) })}
      </div>
      <div className="row">
        <button className="btn primary" disabled={busy || open} onClick={() => setOpen(true)} title={t("Tell PiLight's developer this device works, with any comments")}>{t("Test OK…")}</button>
        <button className="btn" onClick={() => { close(); openLaserTest(m); }} title={t("A step-by-step test that sends PiLight a report of what happened")}>{t("Something's wrong…")}</button>
      </div>
      {open && (
        <div className="verify-form">
          <textarea rows={3} autoFocus value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t("Anything to add? What you made, settings that worked, anything odd (optional)")} />
          <input type="email" value={contact} onChange={(e) => setContact(e.target.value)} placeholder={t("Your email, if you'd like a reply (optional)")} />
          <div className="row">
            <span className="muted-text">{t("The manufacturer and model are listed publicly as working. Your comments and email stay private.")}</span>
            <span className="spacer" />
            <button className="btn small" disabled={busy} onClick={() => setOpen(false)}>{t("Cancel")}</button>
            <button className="btn small primary" disabled={busy} onClick={works}>{busy ? t("Sending…") : t("Send")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Edit the current machine. */
export function openMachineSettings() {
  const cur = getState().machine;
  if (cur) setState({ machineDraft: cur });
}

/** Start a new machine, based on the current one. */
export function openNewMachine() {
  setState({ addLaserOpen: true });
}

/** Where the head goes after a job or frame, on lasers whose jobs PiLight ends itself (G-code, and Ruida). */
function FinishPosition({ m, up }: DeviceTabProps) {
  if (!isGrbl(m) && m.controller !== "ruida") return null;
  const f = finishOf(m);
  const set = (p: Partial<typeof f>) => up({ finishAt: { ...f, ...p } });
  const [x0, y0] = m.origin === "center" ? [-m.bedW / 2, -m.bedH / 2] : [0, 0];
  return (
    <>
      <Toggle label={t("Return to finish position")} value={f.on} onChange={(on) => set({ on })} hint={t("After a job or a frame with Start from set to Absolute, move the head to this place, measured from the origin. With Current position or User origin this isn't used: the head goes back to where it started")} />
      {f.on && (
        <div className="grid2">
          <Num label={t("Finish X")} unit="mm" value={f.x} min={x0} max={x0 + m.bedW} step={1} onChange={(x) => set({ x })} />
          <Num label={t("Finish Y")} unit="mm" value={f.y} min={y0} max={y0 + m.bedH} step={1} onChange={(y) => set({ y })} />
        </div>
      )}
      {!!m.gcode?.end?.trim() && <div className="muted-text">{t("This device's own End of job G-code (G-code page) decides where the head goes after a job. Frames use this setting.")}</div>}
    </>
  );
}

/** What the laser is and how PiLight talks to it (the user, 2026-12-20). */
function MachinePage({ m, up }: DeviceTabProps) {
  const prefs = usePrefs();
  return (
    <>
      <div className="prefs-col">
        <section>
          <h3>{t("Machine")}</h3>
          <label className="field">
            <span className="field-label">{t("Name")}</span>
            <input value={m.name} onChange={(e) => up({ name: e.target.value })} />
          </label>
          <div className="grid2">
            <Select<LaserKind> label={t("Device type")} value={m.kind} onChange={(kind) => up(kind === "plasma" ? plasmaPatch(m) : kind === "blade" ? bladePatch(m) : isCutter(m) ? { kind, fileOnly: false, connKind: undefined } : { kind })} options={[["diode", t("Diode")], ["co2", t("CO2")], ["fiber", t("Fiber")], ["mopa", t("MOPA fiber")], ["uv", t("UV")], ["plasma", t("Plasma")], ["blade", t("Blade (vinyl)")]]} />
            <Select<Machine["motion"]> label={t(t("Motion"))} value={m.motion} onChange={(motion) => up({ motion })} options={[["gantry", t("Gantry (XY)")], ["galvo", t("Galvo (scan head)")]]} />
            <Select<Controller> label={t(t("Controller"))} value={m.controller} onChange={(controller) => up({ controller })} options={[["grbl", t("GRBL / grblHAL")], ["xtool", "xTool"], ["ruida", t("Ruida")], ["topwisdom", "TopWisdom"], ["trocen", "Trocen"], ["bjjcz", t("BJJCZ / EZCAD")], ["bsl", t("BSL galvo")]]} />
            {!isCutter(m) && <Num label={t("Laser power")} unit="W" value={m.watts} min={0.1} step={1} onChange={(watts) => up({ watts })} hint={t("Optical output — used when simulating and for reference")} />}
          </div>
        </section>
        <section>
          <h3>{t("Features")}</h3>
          {/* only switches that change something on this device */}
          {capsFor(m).autoFocusSetting ? (
            <Toggle label={t("Auto focus")} value={!!m.autoFocus} onChange={(autoFocus) => up({ autoFocus })} hint={t("The device can find its own focus: a Focus button appears next to Frame when it's connected over USB")} />
          ) : capsFor(m).measure !== "none" ? (
            <div className="feature-note muted-text">{t("Measures the material and focuses itself (Measure, in the Laser pane)")}</div>
          ) : null}
          {capsFor(m).camera !== "none" ? (
            <div className="feature-note muted-text">{t("Camera: Internal")}</div>
          ) : (
            <Toggle label={t("Camera")} value={!!m.camera} onChange={(camera) => up({ camera })} hint={t("It has a built-in or add-on camera (a webcam) for placing designs: turns on the camera buttons in the Job pane")} />
          )}
          {m.motion === "gantry" && (
            <Toggle label={t("Red dot or crosshair")} value={!!m.redDot?.on} onChange={(on) => up({ redDot: { x: 0, y: 0, frame: true, ...m.redDot, on } })} hint={t("The head has a red dot or crosshair pointer beside the beam. Tools ▸ Calibrate Laser… ▸ Red dot measures how far from the beam it shines")} />
          )}
          {m.motion === "gantry" && m.redDot?.on && (
            <>
              <div className="grid2">
                <Num label={t("Dot offset X")} unit="mm" value={m.redDot.x} step={0.1} min={-200} max={200} onChange={(x) => up({ redDot: { ...m.redDot!, x } })} hint={t("How far right of the beam the dot shines (left is −)")} />
                <Num label={t("Dot offset Y")} unit="mm" value={m.redDot.y} step={0.1} min={-200} max={200} onChange={(y) => up({ redDot: { ...m.redDot!, y } })} hint={t("How far towards the front of the beam the dot shines (towards the back is −)")} />
              </div>
              <Toggle label={t("Frame with the red dot")} value={m.redDot.frame} onChange={(frame) => up({ redDot: { ...m.redDot!, frame } })} hint={t("Frame moves the head so the dot traces the job, rather than where the beam would be. Leave the pointer on while framing")} />
            </>
          )}
          <Toggle label={t("Home when connected")} value={!!m.homeOnConnect} onChange={(homeOnConnect) => up({ homeOnConnect, homeChosen: true })} hint={t("LaserDog homes the head as soon as it connects (needs limit switches)")} />
          <Toggle label={t("Device automatically connects")} value={prefs.autoConnect} onChange={(autoConnect) => setPrefs({ ...getPrefs(), autoConnect })} hint={t("When LaserDog opens and when you switch to another device. One setting for all your devices")} />
          {m.maker && !m.device && <div className="muted-text">{m.maker} {m.model}</div>}
        </section>
      </div>
      <div className="prefs-col">
        <ConnectionSection m={m} up={up} />
      </div>
      <div className="prefs-col">
        <ControllerSection m={m} up={up} />
        <DriverChoices m={m} up={up} />
        <MakerValues m={m} up={up} />
      </div>
    </>
  );
}

/** Where it can go, and how it moves. */
function MotionPage({ m, up }: DeviceTabProps) {
  const su = useSpeedUnit();
  return (
    <>
      <div className="prefs-col">
        <section>
          <h3>{t("Work area")}</h3>
          <div className="grid2">
            <Num label={t("Width")} unit="mm" value={m.bedW} min={1} step={10} onChange={(bedW) => up({ bedW })} />
            <Num label={t("Height")} unit="mm" value={m.bedH} min={1} step={10} onChange={(bedH) => up({ bedH })} />
          </div>
          <div className="field">
            <span className="field-label">{t("Origin (where X0 Y0 is)")}</span>
            <Segmented<Machine["origin"]> value={m.origin} onChange={(origin) => up({ origin })} options={[["rearLeft", t("Rear left")], ["rearRight", t("Rear right")], ["frontLeft", t("Front left")], ["center", t("Center")]]} />
          </div>
          {m.motion === "gantry" && (
            <div className="grid2">
              <Num label={t("Scale X")} unit="%" value={m.scaleXPct ?? 0} step={0.1} min={-50} max={50} onChange={(scaleXPct) => up({ scaleXPct })} hint={t("If sizes come out wrong, stretch everything the device does: a 100 mm line that comes out 98 mm long needs +2.04 %. 0 = as drawn")} />
              <Num label={t("Scale Y")} unit="%" value={m.scaleYPct ?? 0} step={0.1} min={-50} max={50} onChange={(scaleYPct) => up({ scaleYPct })} hint={t("The same front to back: drawn ÷ burned − 1, in %. Measured from the origin corner")} />
            </div>
          )}
          {m.motion === "gantry" && (
            <div className="grid2">
              <Num label={t("Offset X")} unit="mm" value={m.offsetX ?? 0} step={0.1} min={-50} max={50} onChange={(offsetX) => up({ offsetX })} hint={t("If the job lands to one side of where you placed the design, move everything the device does: a job 1 mm too far right needs −1. Tools ▸ Calibrate Laser… measures it")} />
              <Num label={t("Offset Y")} unit="mm" value={m.offsetY ?? 0} step={0.1} min={-50} max={50} onChange={(offsetY) => up({ offsetY })} hint={t("The same front to back: + moves the burn towards the front")} />
            </div>
          )}
          <FinishPosition m={m} up={up} />
        </section>
      </div>
      <div className="prefs-col">
        <section>
          <h3>{t("Motion & power")}</h3>
          <div className="grid2">
            <Num label={t("Max power value")} value={m.sMax} min={1} step={1} onChange={(sMax) => up({ sMax: Math.round(sMax) })} hint={t("The S value that means 100 % — GRBL's $30 (often 1000, or 255)")} />
            <Num label={t("Max speed")} unit="mm/s" speedUnit={su} value={m.maxRate / 60} min={0.1} step={1} onChange={(v) => up({ maxRate: v * 60 })} hint={t("Used for travel moves and time estimates (GRBL's $110/$111)")} />
            <Num label={t("Acceleration")} value={m.accel} min={1} step={100} onChange={(accel) => up({ accel })} hint={t("mm/s² — for time estimates ($120/$121)")} />
            <Num label={t("Beam spot")} unit="mm" value={m.spot} min={0.01} step={0.01} onChange={(spot) => up({ spot })} hint={t("Burned line width, for simulating and default line intervals")} />
          </div>
        </section>
      </div>
      <div className="prefs-col">
        {isPlasma(m) && <PlasmaMachineFields m={m} up={up} />}
        {isBlade(m) && <BladeMachineFields m={m} up={up} />}
        {!isCutter(m) && <section>
          <h3>{t("Z axis")}</h3>
          <div className="row">
            {capsFor(m).jobZ
              ? <Toggle label={t("Motorized Z (head or bed)")} value={m.zAxis} onChange={(zAxis) => up({ zAxis })} hint={t("Lets layers set a focus offset and step down each pass. Moves are relative to {v}", { v: String(m.options?.jobZ === "focus" ? t("where the laser focused when you last pressed Measure") : t("wherever focus is when the job starts")) })} />
              : <div className="muted-text">{t("LaserDog can't move this device's Z during a job yet.")}</div>}
            {m.zAxis && capsFor(m).jobZ && !capsFor(m).galvoCard && m.options?.jobZ !== "focus" && <Toggle label={t("Reverse Z")} value={m.zReverse} onChange={(zReverse) => up({ zReverse })} hint={t("Turn on if going deeper into the material is +Z on this machine (the bed moves up), rather than −Z (the head moves down)")} />}
          </div>
          {m.zAxis && m.galvo && capsFor(m).jobZ && capsFor(m).galvoCard && (
            <Num label={t("Z steps per mm")} value={m.galvo.zStepsPerMm ?? 0} min={0} step={10} onChange={(zStepsPerMm) => up({ galvo: { ...m.galvo!, zStepsPerMm } })} hint={t("How many motor steps move the head 1 mm. 0 = not known: LaserDog then won't run a job that steps Z. A wrong value moves the head the wrong distance, so try it with a small step, high above the material")} />
          )}
          <Num label={t("Max height (optional)")} unit="mm" value={m.maxHeight ?? 0} min={0} step={5} onChange={(maxHeight) => up({ maxHeight })} hint={t("Tallest object that fits under the head; 0 if it doesn't matter")} />
        </section>}
        {m.galvo && m.controller === "bsl" && (
          <section>
            <h3>{t("Laser source")}</h3>
            <Num label={t("Source output")} value={m.galvo.sourceOutput ?? -1} min={-1} max={31} step={1} onChange={(v) => up({ galvo: { ...m.galvo!, sourceOutput: Math.round(v) } })} hint={t("For lasers with two sources, such as blue and infrared: the card output, counted from 0, that picks which one fires. −1 = not used. A wrong number switches something else in the laser")} />
            {(m.galvo.sourceOutput ?? -1) >= 0 && (
              <Select<string> label={t(t("Level for blue"))} value={m.galvo.sourceHigh ?? true ? "high" : "low"} onChange={(v) => up({ galvo: { ...m.galvo!, sourceHigh: v === "high" } })} options={[["high", t("High")], ["low", t("Low")]]} hint={t(t("The level that picks the blue source; infrared layers use the other one. On the Mecpow X1: High"))} />
            )}
            {(m.galvo.sourceOutput ?? -1) >= 0 && (
              <div className="grid2">
                <Num label={t("Infrared scale, galvo 1")} unit="%" value={m.galvo.irScale1 ?? 0} min={0} step={0.01} onChange={(irScale1) => up({ galvo: { ...m.galvo!, irScale1 } })} hint={t("The infrared source's field differs a little from the blue one's. 0 = the same scale")} />
                <Num label={t("Infrared scale, galvo 2")} unit="%" value={m.galvo.irScale2 ?? 0} min={0} step={0.01} onChange={(irScale2) => up({ galvo: { ...m.galvo!, irScale2 } })} hint={t("The same for the other mirror")} />
              </div>
            )}
            <Num label={t("Output on during jobs")} value={m.galvo.jobOutput ?? -1} min={-1} max={31} step={1} onChange={(v) => up({ galvo: { ...m.galvo!, jobOutput: Math.round(v) } })} hint={t("A card output, counted from 0, switched on when a job starts and off when it ends or stops, such as the exhaust fan's. −1 = not used. On the Mecpow X1: 3")} />
          </section>
        )}
      </div>
    </>
  );
}

const UNITS: Record<string, [number, string]> = {
  bedW: [1, "mm"], bedH: [1, "mm"], maxHeight: [1, "mm"], spot: [1, "mm"], maxRate: [1 / 60, "mm/s"], accel: [1, "mm/s²"],
  "galvo.fieldSize": [1, "mm"], "galvo.frameSpeed": [1, "mm/s"], "galvo.jumpSpeed": [1, "mm/s"], "galvo.maxSpeed": [1, "mm/s"],
  "galvo.minFreqKhz": [1, "kHz"], "galvo.maxFreqKhz": [1, "kHz"],
};
/** A setting's value in words, for the manufacturer's values list. */
function valueText(path: string, v: unknown): string {
  if (v === undefined || v === null || v === "") return "none";
  if (typeof v === "boolean") return v ? "On" : "Off";
  if (typeof v === "number") {
    const [k, unit] = UNITS[path] ?? [1, ""];
    return `${Math.round(v * k * 1000) / 1000}${unit ? ` ${unit}` : ""}`;
  }
  if (typeof v === "string") return v.length > 40 ? `${v.slice(0, 40)}…` : v;
  if (path.startsWith("macros#")) return "its G-code";
  return "set";
}

/** A laser set up from a device file: which of the manufacturer's settings the user changed, and the way back
 *  (docs/PIDEV.md §10). A newer device file brings new values for everything not listed. */
function MakerValues({ m, up }: DeviceTabProps) {
  const changes = useMemo(() => userChanges(catalog(), m), [m]);
  // a device the user made or installed (not one with variants): "Save to the Device" is offered
  const [own, setOwn] = useState(false);
  useEffect(() => {
    let live = true;
    if (m.device && !m.device.variant) import("../lib/pidev/installed").then((x) => x.isUsersDevice(m.device!.id)).then((v) => live && setOwn(v));
    else setOwn(false);
    return () => { live = false; };
  }, [m.device?.id, m.device?.variant, m.device?.version]);
  if (!m.device || !m.deviceBase) return null;
  return (
    <section>
      <h3>{t("Manufacturer's settings")}</h3>
      <div className="muted-text">
        {m.maker} {m.model}{t(", from its device file (version")}{" "}{m.device.version}).
        {changes.length ? (" " + t("You've changed these; a newer device file leaves them as you set them:")) : (" " + t("Everything is as the manufacturer gives it; a newer device file brings its new values."))}
      </div>
      {/* one line each, or a few changes make the tab scroll (the user, 2026-12-20): the button says what it puts back */}
      {changes.length > 0 && (
        <div className="maker-values">
          {changes.map((c) => (
            <div key={c.path} className="row maker-value">
              <span className="maker-mine" title={`${c.label}: ${valueText(c.path, c.mine)}`}><b>{c.label}</b>: {valueText(c.path, c.mine)}</span>
              <button className="btn small" title={t("Use manufacturer's: {v}", { v: valueText(c.path, c.maker) })} onClick={() => up(withMakerValue(catalog(), m, c.path))}>↺ {valueText(c.path, c.maker)}</button>
            </div>
          ))}
        </div>
      )}
      {changes.length > 1 && (
        <button className="btn" onClick={() => up(withMakerValue(catalog(), m))}>{t("Use all the manufacturer's settings")}</button>
      )}
      {own && changes.length > 0 && (
        <div className="row">
          <span className="muted-text" style={{ flex: 1 }}>{t("It's your own device: your settings can become its values, as its next version.")}</span>
          <button className="btn" onClick={async () => {
            const next = await saveToDevice(m).catch((e) => { toast(String(e instanceof Error ? e.message : e), "error"); return undefined; });
            if (next) { up(next); toast(t("Saved to your {maker} {model} device (version {version}).", { maker: String(m.maker), model: String(m.model), version: String(next.device?.version) })); }
          }}>{t("Save to the Device")}</button>
        </div>
      )}
    </section>
  );
}

const choicesOf = (m: Machine) => Object.entries(driverOf(m)?.options ?? {}).filter(([, o]) => o.user);

/** The driver's options the user may choose (a Ruida's: how Start works, the controller's key). */
function DriverChoices({ m, up }: DeviceTabProps) {
  const d = driverOf(m);
  const shown = choicesOf(m);
  if (!d || !shown.length) return null;
  return (
    <section>
      <h3>{d.label}{" "}{t("controller")}</h3>
      {shown.map(([k, o]) => (
        <Select<string> key={k} label={o.user!.label} hint={o.hint} value={m.options?.[k] ?? o.default} onChange={(v) => up({ options: { ...driverOptions(d, m.profile), ...m.options, [k]: v } })}
          options={o.values.map((v) => [v, o.user!.values[v] ?? v])} />
      ))}
    </section>
  );
}

/** How the laser connects: set when it was added, changed here (the Laser pane only says which). */
function ConnectionSection({ m, up }: DeviceTabProps) {
  const connected = useStore((s) => s.connected);
  return (
    <section>
      <h3>{t("Connection")}</h3>
      {connected
        ? <div className="muted-text">{t("Disconnect the device to change how it connects.")}</div>
        : <ConnectStep m={m} up={up} onTested={() => {}} auto={false} />}
    </section>
  );
}

/** The controller's own settings, and reading GRBL's into the fields. The USB speed is with the port, in Connection
 *  (the user, 2026-12-20: it was in both). */
function ControllerSection({ m, up }: DeviceTabProps) {
  const connected = useStore((s) => s.connected);
  const sim = useStore(simulating);
  const [reading, setReading] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const grbl = capsFor(m).grblCommands;
  const readController = async () => {
    setReading(true);
    try {
      const r = machineFromDollars(await readDollars());
      if (!r.found.length) {
        setNotes([t("The controller didn't report any settings. Is it a GRBL controller, and idle?")]);
      } else {
        up(r.patch);
        setNotes([`Read ${r.found.join(", ")}.`, ...r.warnings]);
      }
    } catch (e) {
      setNotes([t("Couldn't read the settings: {e}", { e: String(e) })]);
    } finally {
      setReading(false);
    }
  };
  // nothing of its own to say, and the driver's choices are right below (a Ruida)
  if (!grbl && !m.virtualLaser && choicesOf(m).length) return null;
  return (
    <section>
      <h3>{t("Controller")}</h3>
      {!grbl && <div className="muted-text">{t("This machine's driver handles its own connection settings.")}</div>}
      {grbl && (
        <>
          <Toggle label={t("Dynamic power (M4)")} value={m.dynamicPower} onChange={(dynamicPower) => up({ dynamicPower })} hint={t("Power follows speed through corners — best for engraving. Off = constant power (M3)")} />
          <Toggle label={t("Arcs as G2/G3")} value={m.arcFitting} onChange={(arcFitting) => up({ arcFitting })} hint={t("Smaller files and smoother curves on controllers that handle arcs well")} />
          <div className="row">
            <button className="btn small" disabled={!connected || sim || reading} onClick={readController} title={t("Send $$ and fill in the work area, max power, speed and acceleration")}>
              {reading ? t("Reading…") : t("Read from controller ($$)")}
            </button>
            {(!connected || sim) && <span className="muted-text">{t("Connect to the device first.")}</span>}
          </div>
        </>
      )}
      {/* GRBL lasers and the virtual laser (a GRBL simulation) */}
      {(grbl || m.virtualLaser) && (
        // the checkbox with its power (% of full) right beside it, no label, greyed while off: it's never more than 5 (the user)
        <div className="frame-low">
          <Toggle label={t("Frame with the laser")} value={!!m.frameLowPower} onChange={(frameLowPower) => up({ frameLowPower })} hint={t("Frame traces the outline with a faint beam you can see on the material, rather than with the laser off. It can mark some materials: keep the power as low as still shows")} />
          <Num label="" unit="%" disabled={!m.frameLowPower} value={framePowerPct(m)} min={0.1} max={FRAME_POWER_MAX} step={0.1} onChange={(framePower) => up({ framePower })} hint={t("Power while framing, {FRAME_POWER_MAX} % at most. 1–2 % is usually enough to see", { FRAME_POWER_MAX: String(FRAME_POWER_MAX) })} />
        </div>
      )}
      {notes.map((n, i) => (
        <div key={i} className={i === 0 ? "muted-text" : "warning"}>{n}</div>
      ))}
    </section>
  );
}

/** A manufacturer's page described as data: sections of fields in two columns. */
function MakerPageView({ m, up, page }: DeviceTabProps & { page: MakerPage }) {
  const field = (given: MakerField) => {
    // a field that sends G-code says so in its tooltip
    const sends = given.send && (given.send.at === "start" || given.send.at === "end") ? t("Sent to the laser at the {at} of each job.", { at: String(given.send.at) }) : "";
    const f = sends ? { ...given, hint: given.hint ? `${given.hint} ${sends}` : sends } : given;
    const v = makerValue(m, page.id, f);
    const set = (x: number | string | boolean) => up(setMakerValue(m, page.id, f.key, x));
    switch (f.kind) {
      case "number":
        return <Num key={f.key} label={f.label} unit={f.unit} hint={f.hint} value={Number(v) || 0} min={f.min} max={f.max} step={f.step} onChange={set} />;
      case "toggle":
        return <Toggle key={f.key} label={f.label} hint={f.hint} value={!!v} onChange={set} />;
      case "choice":
        return <Select<string> key={f.key} label={f.label} hint={f.hint} value={String(v)} options={f.options ?? []} onChange={set} />;
      default:
        return (
          <label key={f.key} className="field" title={f.hint}>
            <span className="field-label">{f.label}</span>
            {f.kind === "gcode" ? (
              <textarea className="mono gcode-block" rows={4} spellCheck={false} value={String(v)} placeholder={t("(none)")} onChange={(e) => set(e.target.value)} />
            ) : (
              <input value={String(v)} onChange={(e) => set(e.target.value)} />
            )}
          </label>
        );
    }
  };
  const col = (n: 1 | 2) => (
    <div className="prefs-col">
      {page.sections.filter((s) => (s.column ?? 1) === n).map((s, i) => (
        <section key={i}>
          <h3>{s.title}</h3>
          {s.note && <div className="muted-text">{s.note}</div>}
          {s.fields.map(field)}
        </section>
      ))}
    </div>
  );
  return <>{col(1)}{col(2)}</>;
}

const makerTab = (page: MakerPage, order: number): DeviceTab => ({
  id: `maker-${page.id}`,
  label: page.label,
  order,
  showFor: () => true,
  Page: (p) => <MakerPageView {...p} page={page} />,
});

// PiLight's own tabs
registerDeviceTab({ id: "machine", label: t("Machine"), order: 10, showFor: () => true, Page: MachinePage });
registerDeviceTab({ id: "motion", label: t("Work Area & Motion"), order: 20, showFor: () => true, Page: MotionPage });
registerDeviceTab({ id: "gcode", label: t("G-code"), order: 30, showFor: (m) => capsFor(m).gcodeJobs, Page: GcodeTab });
registerDeviceTab({ id: "advanced", label: t("Advanced"), order: 40, showFor: galvoCard, Page: GalvoTab });

const NO_BLOCKS: GcodeBlocks = { header: "", start: "", end: "", fireCodes: true, airOn: "", airOff: "", afterRapid: "" };

/** Lasers whose jobs are G-code: G-code around each job (the manufacturer's or the user's own, anything goes), and how
 *  jobs go out (LightBurn's GCode page). Shown even when empty, so people can add their own. */
function GcodeTab({ m, up }: DeviceTabProps) {
  const g = { ...NO_BLOCKS, ...m.gcode };
  const set = (p: Partial<GcodeBlocks>) => up({ gcode: { ...g, ...p } });
  const area = (label: string, k: "header" | "start" | "end" | "afterRapid", hint: string, rows: number) => (
    <label className="field" title={hint}>
      <span className="field-label">{label}</span>
      <textarea className="mono gcode-block" rows={rows} spellCheck={false} value={g[k]} onChange={(e) => set({ [k]: e.target.value })} placeholder={t("(none)")} />
    </label>
  );
  return (
    <>
      <div className="prefs-col">
        <section>
          <h3>{t("Start and end of each job")}</h3>
          <div className="muted-text">{t("Goes into every job as written: the manufacturer's setup, or your own G-code. Leave empty for LaserDog's usual output.")}</div>
          {area(t("File header"), "header", t("Written at the very top of the file (some firmware reads its comments)"), 2)}
          {area(t("Start of job"), "start", t("Machine setup, written before the job"), 6)}
          {area(t("End of job"), "end", t("Written after the job, in place of LaserDog's park and M2"), 6)}
          {!isCutter(m) && area(t("After each rapid move"), "afterRapid", t("Written after every rapid (G0) move, as some manufacturers' files do (WeCreat: M16)"), 2)}
        </section>
      </div>
      <div className="prefs-col">
        {!isCutter(m) && <section>
          <h3>{t("Air assist")}</h3>
          <div className="grid2">
            <label className="field" title={t("Air assist on (empty: M8)")}>
              <span className="field-label">{t("Air on")}</span>
              <input className="mono" value={g.airOn} placeholder="M8" onChange={(e) => set({ airOn: e.target.value })} />
            </label>
            <label className="field" title={t("Air assist off (empty: M9)")}>
              <span className="field-label">{t("Air off")}</span>
              <input className="mono" value={g.airOff} placeholder="M9" onChange={(e) => set({ airOff: e.target.value })} />
            </label>
          </div>
        </section>}
        {!isCutter(m) && <section>
          <h3>{t("Output")}</h3>
          <Toggle label={t("Laser on/off with M3/M4 and M5")} value={g.fireCodes} onChange={(fireCodes) => set({ fireCodes })} hint={t("Off: the power is only the S value on each move, as some firmware expects")} />
          <Toggle
            label={t("Jobs are saved as files")}
            value={!!m.fileOnly}
            onChange={(fileOnly) => up({ fileOnly, connKind: fileOnly ? "file" : m.connKind === "file" ? undefined : m.connKind })}
            hint={t("For devices that take a G-code file sent with the manufacturer's app or a card, rather than a live connection")}
          />
        </section>}
      </div>
    </>
  );
}

const AXIS: GalvoAxis = { reverse: false, scale: 100, bulge: 1, skew: 1, trapezoid: 1 };

/** LightBurn's defaults for a new galvo device (same as `GalvoSettings::default` in machine.rs). */
export const DEFAULT_GALVO: GalvoSettings = {
  offsetX: 0, offsetY: 0, angle: 0, galvo2IsX: false, galvo1: AXIS, galvo2: AXIS, corFile: "", fieldSize: 0, cor: null,
  frameSpeed: 4000, maxSpeed: 7000, jumpSpeed: 4000, minJumpDelay: 200, maxJumpDelay: 400, jumpDistanceLimit: 10,
  laserOnDelay: 0, laserOffDelay: 100, endDelay: 50, polygonDelay: 80,
  pwm: false, minFreqKhz: 5, maxFreqKhz: 30, fiberType: "", qPulse: false, tickle: false, ticklePulseUs: 1, tickleKhz: 5,
  fpk: false, fpkStartPower: 10, fpkIncrement: 10, redDotOffsetX: 0, redDotOffsetY: 0, redDotScaleX: 1, redDotScaleY: 1,
};

/** Galvo lasers: the scan head and the laser source, as LightBurn's "Galvo and Basic Settings" and
 * "Ports and Device Settings" pages. A catalog entry or a LightBurn device file fills them in. */
/** What Calibrate Laser… saves (offset and scale, the galvo's mirror scales, lens correction, red dot and delays), from the saved
 *  laser onto `m`. */
function withCalibration(m: Machine, newLens: boolean): Machine {
  const saved = getState().machines.find((x) => x.id === m.id);
  if (!saved) return m;
  const out: Machine = { ...m, offsetX: saved.offsetX, offsetY: saved.offsetY, scaleXPct: saved.scaleXPct, scaleYPct: saved.scaleYPct };
  if (saved.galvo) {
    const sg = saved.galvo;
    out.galvo = {
      ...DEFAULT_GALVO, ...m.galvo,
      correction: newLens ? sg.correction : m.galvo?.correction, redDotOffsetX: sg.redDotOffsetX, redDotOffsetY: sg.redDotOffsetY, redDotScaleX: sg.redDotScaleX,
      redDotScaleY: sg.redDotScaleY, laserOnDelay: sg.laserOnDelay, laserOffDelay: sg.laserOffDelay, polygonDelay: sg.polygonDelay,
      // the mirrors' Scale comes from the Scale and Galvo lens tests
      galvo1: { ...AXIS, ...m.galvo?.galvo1, scale: sg.galvo1?.scale ?? 100 }, galvo2: { ...AXIS, ...m.galvo?.galvo2, scale: sg.galvo2?.scale ?? 100 },
    };
  }
  return out;
}

/** Advanced tab: everything that straightens the lens, in one place (the user, 2026-12-20): a correction file (.cor, JCZ
 *  cards) and PiLight's own calibration (Calibrate Laser… ▸ Galvo lens), which is always used when there is one. A saved file
 *  holds both, so loading one replaces both: kept under it, the calibration would be applied twice. */
function LensCalibration({ m, up }: DeviceTabProps) {
  const units = useStore((s) => s.units);
  const g: GalvoSettings = { ...DEFAULT_GALVO, ...m.galvo };
  const c = g.correction ?? null;
  const files = capsFor(m).corFile;
  if (!files && !c) return null;
  const load = async () => {
    const next = await chooseCor(g);
    if (next) up({ galvo: { ...g, cor: next.cor, fieldSize: next.fieldSize, correction: null } });
  };
  const save = async () => {
    const path = await saveFile({ defaultPath: `${m.name.replace(/[\\/:*?"<>|]/g, "")} field.cor`, filters: [{ name: "Lens correction", extensions: ["cor"] }] });
    if (!path) return;
    try {
      await api.jczSaveCor({ ...m, galvo: g }, path);
      toast(t("Saved {v}. In EZCAD or LightBurn, choose it as the lens correction file, with the same field settings as here, Scale included.", { v: String(path.split(/[\\/]/).pop()) }));
    } catch (e) {
      toast(String(e), "error");
    }
  };
  return (
    <section>
      <h3>{t("Lens calibration")}</h3>
      {g.cor && <div className="muted-text">{t("Correction file loaded (for a {v} mm field).", { v: String(Math.round(65536 / g.cor.unitsPerMm)) })}</div>}
      {c && (
        <div className="muted-text">{t("Calibrated")}{" "}{c.date}{t(": the dots were up to")}{" "}{fmtLen(c.beforeMaxMm, units)}{" "}{t("off; now within")}{" "}{fmtLen(Math.max(c.afterMaxMm, 0.05), units)}.</div>
      )}
      {!g.cor && !c && <div className="muted-text">{t("None")}</div>}
      {calStale(m) && <div className="galvo-cal-warn">{t("Settings on this page have changed since: calibrate again (Tools ▸ Calibrate Laser…).")}</div>}
      <div className="row">
        {files && <button className="btn small" onClick={load} title={t("A .cor file: from the device's USB stick, the manufacturer's download, or saved here. It replaces the calibration this device has now")}>{t("Load…")}</button>}
        {files && <button className="btn small" disabled={!g.cor && !c} onClick={save} title={t("Everything here as one .cor file, to load again later, or for EZCAD or LightBurn on this device")}>{t("Save…")}</button>}
        <button className="btn small" disabled={!g.cor && !c} onClick={() => up({ galvo: { ...g, cor: null, correction: null } })} title={t("Clears the correction file and the calibration. Each mirror's Scale stays")}>{t("Remove")}</button>
      </div>
    </section>
  );
}

function GalvoTab({ m, up }: DeviceTabProps) {
  const su = useSpeedUnit();
  const g: GalvoSettings = { ...DEFAULT_GALVO, ...m.galvo };
  const set = (p: Partial<GalvoSettings>) => up({ galvo: { ...g, ...p } });
  const fiber = m.kind === "fiber" || m.kind === "mopa";
  // opened from Help ▸ Setup Checklist…
  const [checks, setChecks] = useState(() => getState().setupOpen);
  useEffect(() => { if (getState().setupOpen) setState({ setupOpen: false }); }, []);
  const openTool = (id: CheckId) => openCalibrate(id === "field" ? "lens" : id === "scale" ? "ruler" : id === "redDot" || id === "timing" ? id : true);
  const axis = (k: "galvo1" | "galvo2", label: string) => {
    const a = { ...AXIS, ...g[k] };
    const setA = (p: Partial<GalvoAxis>) => set({ [k]: { ...a, ...p } });
    const isX = (k === "galvo2") === g.galvo2IsX;
    return (
      <div className="galvo-axis">
        <h4>{label}{" "}{t("· moves")}{" "}{isX ? "X" : "Y"}</h4>
        <div className="grid2">
          <Num label={t(t("Scale"))} unit="%" value={a.scale} min={1} step={0.1} digits={3} onChange={(scale) => setA({ scale })} hint={t("Burns too big: lower it. Tools ▸ Calibrate Laser… sets it, from the Scale or the Galvo lens test")} />
          <div className="galvo-reverse"><Toggle label={t("Reverse direction")} value={a.reverse} onChange={(reverse) => setA({ reverse })} /></div>
        </div>
      </div>
    );
  };
  const jcz = capsFor(m).corFile;
  const rotation = <Num label={t("Rotation")} unit="°" value={g.angle} step={0.1} onChange={(angle) => set({ angle })} />;
  return (
    <>
      <div className="prefs-col">
        {checks && <ChecklistDialog m={m} open={openTool} onClose={() => setChecks(false)} />}
        <section>
          <div className="row">
            <h3 style={{ flex: 1 }}>{t("Field")}</h3>
            <button className="btn small" onClick={() => setChecks(true)} title={t("New laser? Calibrate the field, align the red dot, test the timing, then set the scale, in that order (Tools ▸ Calibrate Laser…).")}>{t("Setup Checklist…")}</button>
          </div>
          <div className="grid2">
            {/* first: the lens decides everything else here (the user, 2026-12-20). A correction file is made for one lens */}
            {jcz && (g.cor ? (
              <div className="field" title={t("Set by the correction file (as in LightBurn)")}>
                <span className="field-label">{t("Field lens")}</span>
                <span className="field-lens">{Math.round((65536 / g.cor.unitsPerMm) * 100) / 100} mm</span>
              </div>
            ) : (
              <Num label={t("Field lens")} unit="mm" value={g.fieldSize ?? 0} min={0} step={1} onChange={(fieldSize) => set({ fieldSize })} hint={t("The lens's full reach, which can be bigger than the work area (the Omni 1's 150 mm lens: 165). 0 = the work area's width")} />
            ))}
            {jcz && rotation}
            <Num label={t("Offset X")} unit="mm" value={g.offsetX} step={0.1} onChange={(offsetX) => set({ offsetX })} />
            <Num label={t("Offset Y")} unit="mm" value={g.offsetY} step={0.1} onChange={(offsetY) => set({ offsetY })} />
            {!jcz && rotation}
          </div>
        </section>
        <LensCalibration m={m} up={up} />
        <section>
          <h3>{t("Red dot")}</h3>
          <div className="grid2">
            <Num label={t("Offset X")} unit="mm" value={g.redDotOffsetX} step={0.1} onChange={(redDotOffsetX) => set({ redDotOffsetX })} />
            <Num label={t("Offset Y")} unit="mm" value={g.redDotOffsetY} step={0.1} onChange={(redDotOffsetY) => set({ redDotOffsetY })} />
            <Num label={t("Scale X")} value={g.redDotScaleX} min={0.5} max={1.5} step={0.001} digits={4} onChange={(redDotScaleX) => set({ redDotScaleX })} />
            <Num label={t("Scale Y")} value={g.redDotScaleY} min={0.5} max={1.5} step={0.001} digits={4} onChange={(redDotScaleY) => set({ redDotScaleY })} />
          </div>
        </section>
      </div>
      <div className="prefs-col">
        {/* which mirror moves X and both mirrors' own settings, in one panel (the user, 2026-12-20) */}
        <section>
          <h3>{t("Galvo mirrors")}</h3>
          <div className="field">
            <span className="field-label">{t("Mirror that moves X")}</span>
            <Segmented<"1" | "2"> value={g.galvo2IsX ? "2" : "1"} onChange={(v) => set({ galvo2IsX: v === "2" })} options={[["1", t("Galvo 1")], ["2", t("Galvo 2")]]} />
          </div>
          {axis("galvo1", t("Galvo 1"))}
          {axis("galvo2", t("Galvo 2"))}
        </section>
        <section>
          <h3>{t("Laser source")}</h3>
          <Toggle label={t("PWM frequency control")} value={g.pwm} onChange={(pwm) => set({ pwm })} hint={t("CO2 RF tubes: layers set a frequency within this range")} />
          {g.pwm && (
            <div className="grid2">
              <Num label={t("Lowest frequency")} unit="kHz" value={g.minFreqKhz} min={0.1} step={1} onChange={(minFreqKhz) => set({ minFreqKhz })} />
              <Num label={t("Highest frequency")} unit="kHz" value={g.maxFreqKhz} min={0.1} step={1} onChange={(maxFreqKhz) => set({ maxFreqKhz })} />
            </div>
          )}
          {fiber && (
            <>
              <label className="field">
                <span className="field-label">{t("Fiber source make")}</span>
                <input value={g.fiberType} placeholder={t("e.g. Raycus, JPT, Max")} onChange={(e) => set({ fiberType: e.target.value })} />
              </label>
              <Toggle label={t("Q-pulse width per layer")} value={g.qPulse} onChange={(qPulse) => set({ qPulse })} hint={t("MOPA sources: layers set a pulse width")} />
              <Toggle label={t("Tickle (standby pulses)")} value={g.tickle} onChange={(tickle) => set({ tickle })} />
              {g.tickle && (
                <div className="grid2">
                  <Num label={t("Tickle pulse")} unit="µs" value={g.ticklePulseUs} min={0} step={0.1} onChange={(ticklePulseUs) => set({ ticklePulseUs })} />
                  <Num label={t("Tickle frequency")} unit="kHz" value={g.tickleKhz} min={0.1} step={1} onChange={(tickleKhz) => set({ tickleKhz })} />
                </div>
              )}
              <Toggle label={t("First pulse killer")} value={g.fpk} onChange={(fpk) => set({ fpk })} hint={t("Softens the first, strongest pulse after the laser has been off")} />
              {g.fpk && (
                <div className="grid2">
                  <Num label={t("Start power")} unit="%" value={g.fpkStartPower} min={0} max={100} step={1} onChange={(fpkStartPower) => set({ fpkStartPower })} />
                  <Num label={t("Increase")} unit="%" value={g.fpkIncrement} min={0} step={1} onChange={(fpkIncrement) => set({ fpkIncrement })} />
                </div>
              )}
            </>
          )}
        </section>
      </div>
      <div className="prefs-col">
        <section>
          <h3>{t("Speeds and jumps")}</h3>
          <div className="grid2">
            <Num label={t("Frame speed")} unit="mm/s" speedUnit={su} value={g.frameSpeed} min={1} step={100} onChange={(frameSpeed) => set({ frameSpeed })} />
            <Num label={t("Max speed")} unit="mm/s" speedUnit={su} value={g.maxSpeed} min={1} step={100} onChange={(maxSpeed) => set({ maxSpeed })} />
            <Num label={t("Jump speed")} unit="mm/s" speedUnit={su} value={g.jumpSpeed} min={1} step={100} onChange={(jumpSpeed) => set({ jumpSpeed })} hint={t("Laser-off moves between shapes")} />
            <Num label={t("Jump distance limit")} unit="mm" value={g.jumpDistanceLimit} min={0} step={1} onChange={(jumpDistanceLimit) => set({ jumpDistanceLimit })} hint={t("Jumps shorter than this get the short delay, longer ones the long delay")} />
            <Num label={t("Short jump delay")} unit="µs" value={g.minJumpDelay} min={0} step={10} onChange={(minJumpDelay) => set({ minJumpDelay })} />
            <Num label={t("Long jump delay")} unit="µs" value={g.maxJumpDelay} min={0} step={10} onChange={(maxJumpDelay) => set({ maxJumpDelay })} />
          </div>
        </section>
        <section>
          <h3>{t("Laser timing")}</h3>
          <div className="grid2">
            <Num label={t("Laser on delay")} unit="µs" value={g.laserOnDelay} step={10} onChange={(laserOnDelay) => set({ laserOnDelay })} hint={t("Waits for the mirrors before firing")} />
            <Num label={t("Laser off delay")} unit="µs" value={g.laserOffDelay} step={10} onChange={(laserOffDelay) => set({ laserOffDelay })} />
            <Num label={t("End delay")} unit="µs" value={g.endDelay} min={0} step={10} onChange={(endDelay) => set({ endDelay })} />
            <Num label={t("Corner delay")} unit="µs" value={g.polygonDelay} min={0} step={10} onChange={(polygonDelay) => set({ polygonDelay })} hint={t("LightBurn's “Polygon TC”: a pause at sharp corners")} />
          </div>
        </section>
      </div>
    </>
  );
}
