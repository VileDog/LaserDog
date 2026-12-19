// Machine Settings: add, duplicate, edit and delete machines; fill the GRBL
// numbers straight from the controller's `$$` settings.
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
import type { FieldCorrection, GcodeBlocks, Controller, GalvoAxis, GalvoSettings, LaserKind, Machine } from "../lib/types";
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
    // Help ▸ Set Up My Laser… on a galvo-card laser: straight to Advanced, where its checklist is
    if (draft && getState().setupOpen) setTab("advanced");
  }, [draft]);
  // Calibrate Laser… saves to the laser straight away: when it closes, take what it may have changed into the
  // settings being edited, so OK here doesn't put the old values back
  const calibrating = useStore((s) => !!s.calibrateOpen);
  const wasCalibrating = useRef(false);
  useEffect(() => {
    if (wasCalibrating.current && !calibrating) setM((cur) => (cur ? withCalibration(cur) : cur));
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
          <h2>{isNew ? "New laser" : "Laser Settings"}</h2>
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
            <button className="btn" title="Undo your changes and go back to the built-in settings for this model" onClick={() => { const p = resetMachine(m.id); if (p) setM(p); toast("Back to the built-in settings."); }}>
              Reset to defaults
            </button>
          )}
          {!isNew && (
            <button className="btn" onClick={() => setM({ ...m, id: newMachineId(), name: `${m.name} (copy)` })} title="Start a new machine from these settings">
              Duplicate
            </button>
          )}
          {!isNew && !m.virtualLaser && (
            <button className="btn" title="Open the laser device file it was set up from in the Laser Device Editor (or make one from these settings)" onClick={() => void editDeviceOf(m)}>
              Edit Device…
            </button>
          )}
          {!isNew && !m.virtualLaser && (
            <button className="btn" onClick={() => void backUpLaser(m)} title="Save everything about this laser to a file: its settings, calibration, rotary, macros, name and connection, camera alignment and material settings. Keep it safe, or use it on another computer">
              Back Up This Laser…
            </button>
          )}
          {!m.virtualLaser && (
            <button className="btn" onClick={() => setSharing(true)} title="Send these settings to PiLight, so this laser can be added to the Manufacturer / Model list for everyone">
              Share This Laser…
            </button>
          )}
          {sharing && <ShareLaserDialog m={m} close={() => setSharing(false)} />}
          <span className="spacer" />
          <button className="btn" onClick={close}>Cancel</button>
          <button
            className="btn primary"
            disabled={!m.name.trim()}
            onClick={() => {
              saveMachine({ ...m, name: m.name.trim() });
              toast(isNew ? `Added “${m.name.trim()}”.` : "Laser settings saved.");
              close();
            }}
          >
            {isNew ? "Add machine" : "Save"}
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
      toast("Thanks! PiLight's developer has been told this laser works.");
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="verify-banner">
      <div>
        <b>Unverified laser.</b>{" "}
        {m.jobDone
          ? `Nobody has told PiLight yet that the ${m.maker} ${m.model} works with it. Did your jobs go well?`
          : `Nobody has told PiLight yet that the ${m.maker} ${m.model} works with it. Once you've tried it, say how it went here.`}
      </div>
      <div className="row">
        <button className="btn primary" disabled={busy || open} onClick={() => setOpen(true)} title="Tell PiLight's developer this laser works, with any comments">Test OK…</button>
        <button className="btn" onClick={() => { close(); openLaserTest(m); }} title="A step-by-step test that sends PiLight a report of what happened">Something's wrong…</button>
      </div>
      {open && (
        <div className="verify-form">
          <textarea rows={3} autoFocus value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Anything to add? What you made, settings that worked, anything odd (optional)" />
          <input type="email" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Your email, if you'd like a reply (optional)" />
          <div className="row">
            <span className="muted-text">The manufacturer and model are listed publicly as working. Your comments and email stay private.</span>
            <span className="spacer" />
            <button className="btn small" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
            <button className="btn small primary" disabled={busy} onClick={works}>{busy ? "Sending…" : "Send"}</button>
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
      <Toggle label="Return to finish position" value={f.on} onChange={(on) => set({ on })} hint="After a job or a frame with Start from set to Absolute, move the head to this place, measured from the origin. With Current position or User origin this isn't used: the head goes back to where it started" />
      {f.on && (
        <div className="grid2">
          <Num label="Finish X" unit="mm" value={f.x} min={x0} max={x0 + m.bedW} step={1} onChange={(x) => set({ x })} />
          <Num label="Finish Y" unit="mm" value={f.y} min={y0} max={y0 + m.bedH} step={1} onChange={(y) => set({ y })} />
        </div>
      )}
      {!!m.gcode?.end?.trim() && <div className="muted-text">This laser's own End of job G-code (G-code page) decides where the head goes after a job. Frames use this setting.</div>}
    </>
  );
}

function MachinePage({ m, up }: DeviceTabProps) {
  const su = useSpeedUnit();
  const prefs = usePrefs();
  return (
    <>
      <div className="prefs-col">
        <section>
          <h3>Machine</h3>
          <label className="field">
            <span className="field-label">Name</span>
            <input value={m.name} onChange={(e) => up({ name: e.target.value })} />
          </label>
          <div className="grid2">
            <Select<LaserKind> label="Laser" value={m.kind} onChange={(kind) => up({ kind })} options={[["diode", "Diode"], ["co2", "CO2"], ["fiber", "Fiber"], ["mopa", "MOPA fiber"], ["uv", "UV"]]} />
            <Select<Machine["motion"]> label="Motion" value={m.motion} onChange={(motion) => up({ motion })} options={[["gantry", "Gantry (XY)"], ["galvo", "Galvo (scan head)"]]} />
            <Select<Controller> label="Controller" value={m.controller} onChange={(controller) => up({ controller })} options={[["grbl", "GRBL / grblHAL"], ["xtool", "xTool"], ["ruida", "Ruida"], ["topwisdom", "TopWisdom"], ["trocen", "Trocen"], ["bjjcz", "BJJCZ / EZCAD"], ["bsl", "BSL galvo"]]} />
            <Num label="Laser power" unit="W" value={m.watts} min={0.1} step={1} onChange={(watts) => up({ watts })} hint="Optical output — used when simulating and for reference" />
          </div>
        </section>
        <section>
          <h3>Motion &amp; power</h3>
          <div className="grid2">
            <Num label="Max power value" value={m.sMax} min={1} step={1} onChange={(sMax) => up({ sMax: Math.round(sMax) })} hint="The S value that means 100 % — GRBL's $30 (often 1000, or 255)" />
            <Num label="Max speed" unit="mm/s" speedUnit={su} value={m.maxRate / 60} min={0.1} step={1} onChange={(v) => up({ maxRate: v * 60 })} hint="Used for travel moves and time estimates (GRBL's $110/$111)" />
            <Num label="Acceleration" value={m.accel} min={1} step={100} onChange={(accel) => up({ accel })} hint="mm/s² — for time estimates ($120/$121)" />
            <Num label="Beam spot" unit="mm" value={m.spot} min={0.01} step={0.01} onChange={(spot) => up({ spot })} hint="Burned line width, for simulating and default line intervals" />
          </div>
        </section>
      </div>
      <div className="prefs-col">
        <section>
          <h3>Work area</h3>
          <div className="grid2">
            <Num label="Width" unit="mm" value={m.bedW} min={1} step={10} onChange={(bedW) => up({ bedW })} />
            <Num label="Height" unit="mm" value={m.bedH} min={1} step={10} onChange={(bedH) => up({ bedH })} />
          </div>
          <div className="field">
            <span className="field-label">Origin (where X0 Y0 is)</span>
            <Segmented<Machine["origin"]> value={m.origin} onChange={(origin) => up({ origin })} options={[["rearLeft", "Rear left"], ["rearRight", "Rear right"], ["frontLeft", "Front left"], ["center", "Center"]]} />
          </div>
          {m.motion === "gantry" && (
            <div className="grid2">
              <Num label="Scale X" unit="%" value={m.scaleXPct ?? 0} step={0.1} min={-50} max={50} onChange={(scaleXPct) => up({ scaleXPct })} hint="If the laser burns sizes wrong, stretch everything it does: a 100 mm line that burns 98 mm long needs +2.04 %. 0 = as drawn" />
              <Num label="Scale Y" unit="%" value={m.scaleYPct ?? 0} step={0.1} min={-50} max={50} onChange={(scaleYPct) => up({ scaleYPct })} hint="The same front to back: drawn ÷ burned − 1, in %. Measured from the origin corner" />
            </div>
          )}
          {m.motion === "gantry" && (
            <div className="grid2">
              <Num label="Offset X" unit="mm" value={m.offsetX ?? 0} step={0.1} min={-50} max={50} onChange={(offsetX) => up({ offsetX })} hint="If the laser burns to one side of where you placed the design, move everything it does: a burn 1 mm too far right needs −1. Tools ▸ Calibrate Laser… measures it" />
              <Num label="Offset Y" unit="mm" value={m.offsetY ?? 0} step={0.1} min={-50} max={50} onChange={(offsetY) => up({ offsetY })} hint="The same front to back: + moves the burn towards the front" />
            </div>
          )}
          <FinishPosition m={m} up={up} />
        </section>
        <section>
          <h3>Z axis</h3>
          <div className="row">
            {capsFor(m).jobZ
              ? <Toggle label="Motorized Z (head or bed)" value={m.zAxis} onChange={(zAxis) => up({ zAxis })} hint={`Lets layers set a focus offset and step down each pass. Moves are relative to ${m.options?.jobZ === "focus" ? "where the laser focused when you last pressed Measure" : "wherever focus is when the job starts"}`} />
              : <div className="muted-text">PiLight can't move this laser's Z during a job yet.</div>}
            {m.zAxis && capsFor(m).jobZ && !capsFor(m).galvoCard && m.options?.jobZ !== "focus" && <Toggle label="Reverse Z" value={m.zReverse} onChange={(zReverse) => up({ zReverse })} hint="Turn on if going deeper into the material is +Z on this machine (the bed moves up), rather than −Z (the head moves down)" />}
          </div>
          {m.zAxis && m.galvo && capsFor(m).jobZ && capsFor(m).galvoCard && (
            <Num label="Z steps per mm" value={m.galvo.zStepsPerMm ?? 0} min={0} step={10} onChange={(zStepsPerMm) => up({ galvo: { ...m.galvo!, zStepsPerMm } })} hint="How many motor steps move the head 1 mm. 0 = not known: PiLight then won't run a job that steps Z. A wrong value moves the head the wrong distance, so try it with a small step, high above the material" />
          )}
          <Num label="Max height (optional)" unit="mm" value={m.maxHeight ?? 0} min={0} step={5} onChange={(maxHeight) => up({ maxHeight })} hint="Tallest object that fits under the head; 0 if it doesn't matter" />
        </section>
        {m.galvo && m.controller === "bsl" && (
          <section>
            <h3>Laser source</h3>
            <Num label="Source output" value={m.galvo.sourceOutput ?? -1} min={-1} max={31} step={1} onChange={(v) => up({ galvo: { ...m.galvo!, sourceOutput: Math.round(v) } })} hint="For lasers with two sources, such as blue and infrared: the card output, counted from 0, that picks which one fires. −1 = not used. A wrong number switches something else in the laser" />
            {(m.galvo.sourceOutput ?? -1) >= 0 && (
              <Select<string> label="Level for blue" value={m.galvo.sourceHigh ?? true ? "high" : "low"} onChange={(v) => up({ galvo: { ...m.galvo!, sourceHigh: v === "high" } })} options={[["high", "High"], ["low", "Low"]]} hint="The level that picks the blue source; infrared layers use the other one. On the Mecpow X1: High" />
            )}
            {(m.galvo.sourceOutput ?? -1) >= 0 && (
              <div className="grid2">
                <Num label="Infrared scale, galvo 1" unit="%" value={m.galvo.irScale1 ?? 0} min={0} step={0.01} onChange={(irScale1) => up({ galvo: { ...m.galvo!, irScale1 } })} hint="The infrared source's field differs a little from the blue one's. 0 = the same scale" />
                <Num label="Infrared scale, galvo 2" unit="%" value={m.galvo.irScale2 ?? 0} min={0} step={0.01} onChange={(irScale2) => up({ galvo: { ...m.galvo!, irScale2 } })} hint="The same for the other mirror" />
              </div>
            )}
            <Num label="Output on during jobs" value={m.galvo.jobOutput ?? -1} min={-1} max={31} step={1} onChange={(v) => up({ galvo: { ...m.galvo!, jobOutput: Math.round(v) } })} hint="A card output, counted from 0, switched on when a job starts and off when it ends or stops, such as the exhaust fan's. −1 = not used. On the Mecpow X1: 3" />
          </section>
        )}
        <ControllerSection m={m} up={up} />
        <DriverChoices m={m} up={up} />
      </div>
      <div className="prefs-col">
        <section>
          <h3>Features</h3>
          {/* only switches that change something on this laser */}
          {capsFor(m).autoFocusSetting ? (
            <Toggle label="Auto focus" value={!!m.autoFocus} onChange={(autoFocus) => up({ autoFocus })} hint="The laser can find its own focus: a Focus button appears next to Frame when it's connected over USB" />
          ) : capsFor(m).measure !== "none" ? (
            <div className="feature-note muted-text">Measures the material and focuses itself (Measure, in the Laser pane)</div>
          ) : null}
          {capsFor(m).camera !== "none" ? (
            <div className="feature-note muted-text">Camera: Internal</div>
          ) : (
            <Toggle label="Camera" value={!!m.camera} onChange={(camera) => up({ camera })} hint="It has a built-in or add-on camera (a webcam) for placing designs: turns on the camera buttons in the Job pane" />
          )}
          <Toggle label="Home when connected" value={!!m.homeOnConnect} onChange={(homeOnConnect) => up({ homeOnConnect, homeChosen: true })} hint="PiLight homes the head as soon as it connects (needs limit switches)" />
          <Toggle label="Laser automatically connects" value={prefs.autoConnect} onChange={(autoConnect) => setPrefs({ ...getPrefs(), autoConnect })} hint="When PiLight opens and when you switch lasers in the Laser pane. One setting for all your lasers" />
          {m.maker && !m.device && <div className="muted-text">{m.maker} {m.model}</div>}
        </section>
        <MakerValues m={m} up={up} />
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
      <h3>Manufacturer's settings</h3>
      <div className="muted-text">
        {m.maker} {m.model}, from its device file (version {m.device.version}).
        {changes.length ? " You've changed these; a newer device file leaves them as you set them:" : " Everything is as the manufacturer gives it; a newer device file brings its new values."}
      </div>
      {changes.map((c) => (
        <div key={c.path} className="row maker-value">
          <span title={`Yours: ${valueText(c.path, c.mine)}`}>
            <b>{c.label}</b>: {valueText(c.path, c.mine)} <span className="muted-text">(manufacturer's: {valueText(c.path, c.maker)})</span>
          </span>
          <span className="spacer" />
          <button className="btn small" onClick={() => up(withMakerValue(catalog(), m, c.path))}>Use manufacturer's</button>
        </div>
      ))}
      {changes.length > 1 && (
        <button className="btn" onClick={() => up(withMakerValue(catalog(), m))}>Use all the manufacturer's settings</button>
      )}
      {own && changes.length > 0 && (
        <div className="row">
          <span className="muted-text" style={{ flex: 1 }}>It's your own device: your settings can become its values, as its next version.</span>
          <button className="btn" onClick={async () => {
            const next = await saveToDevice(m).catch((e) => { toast(String(e instanceof Error ? e.message : e), "error"); return undefined; });
            if (next) { up(next); toast(`Saved to your ${m.maker} ${m.model} device (version ${next.device?.version}).`); }
          }}>Save to the Device</button>
        </div>
      )}
    </section>
  );
}

/** The driver's options the user may choose (a Ruida's: how Start works, the controller's key). */
function DriverChoices({ m, up }: DeviceTabProps) {
  const d = driverOf(m);
  const shown = Object.entries(d?.options ?? {}).filter(([, o]) => o.user);
  if (!d || !shown.length) return null;
  return (
    <section>
      <h3>{d.label} controller</h3>
      {shown.map(([k, o]) => (
        <Select<string> key={k} label={o.user!.label} hint={o.hint} value={m.options?.[k] ?? o.default} onChange={(v) => up({ options: { ...driverOptions(d, m.profile), ...m.options, [k]: v } })}
          options={o.values.map((v) => [v, o.user!.values[v] ?? v])} />
      ))}
    </section>
  );
}

/** The connection side of the controller, and reading GRBL's own settings into the fields. */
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
        setNotes(["The controller didn't report any settings. Is it a GRBL controller, and idle?"]);
      } else {
        up(r.patch);
        setNotes([`Read ${r.found.join(", ")}.`, ...r.warnings]);
      }
    } catch (e) {
      setNotes([`Couldn't read the settings: ${e}`]);
    } finally {
      setReading(false);
    }
  };
  return (
      <>
        {/* how the laser connects: set when it was added, changed here (the Laser pane only says which) */}
        <section>
          <h3>Connection</h3>
          {connected
            ? <div className="muted-text">Disconnect the laser to change how it connects.</div>
            : <ConnectStep m={m} up={up} onTested={() => {}} auto={false} />}
        </section>
        <section>
          <h3>Controller</h3>
          {!grbl && <div className="muted-text">This machine's driver handles its own connection settings.</div>}
          {grbl && (
            <>
              <div className="grid2">
                <Select<string> label="Baud rate" value={String(m.baud)} onChange={(b) => up({ baud: Number(b) })} options={[["115200", "115200"], ["250000", "250000"], ["57600", "57600"], ["9600", "9600"]]} />
                <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingTop: 14 }}>
                  <Toggle label="Dynamic power (M4)" value={m.dynamicPower} onChange={(dynamicPower) => up({ dynamicPower })} hint="Power follows speed through corners — best for engraving. Off = constant power (M3)" />
                  <Toggle label="Arcs as G2/G3" value={m.arcFitting} onChange={(arcFitting) => up({ arcFitting })} hint="Smaller files and smoother curves on controllers that handle arcs well" />
                </div>
              </div>
              <div className="row">
                <button className="btn small" disabled={!connected || sim || reading} onClick={readController} title="Send $$ and fill in the work area, max power, speed and acceleration">
                  {reading ? "Reading…" : "Read from controller ($$)"}
                </button>
                {(!connected || sim) && <span className="muted-text">Connect to the laser first.</span>}
              </div>
            </>
          )}
          {/* GRBL lasers and the virtual laser (a GRBL simulation) */}
          {(grbl || m.virtualLaser) && (
            // the checkbox with its power (% of full) right beside it, no label, greyed while off: it's never more than 5 (the user)
            <div className="frame-low">
              <Toggle label="Frame with the laser" value={!!m.frameLowPower} onChange={(frameLowPower) => up({ frameLowPower })} hint="Frame traces the outline with a faint beam you can see on the material, rather than with the laser off. It can mark some materials: keep the power as low as still shows" />
              <Num label="" unit="%" disabled={!m.frameLowPower} value={framePowerPct(m)} min={0.1} max={FRAME_POWER_MAX} step={0.1} onChange={(framePower) => up({ framePower })} hint={`Power while framing, ${FRAME_POWER_MAX} % at most. 1–2 % is usually enough to see`} />
            </div>
          )}
          {notes.map((n, i) => (
            <div key={i} className={i === 0 ? "muted-text" : "warning"}>{n}</div>
          ))}
        </section>
      </>
  );
}

/** A manufacturer's page described as data: sections of fields in two columns. */
function MakerPageView({ m, up, page }: DeviceTabProps & { page: MakerPage }) {
  const field = (given: MakerField) => {
    // a field that sends G-code says so in its tooltip
    const sends = given.send && (given.send.at === "start" || given.send.at === "end") ? `Sent to the laser at the ${given.send.at} of each job.` : "";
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
              <textarea className="mono gcode-block" rows={4} spellCheck={false} value={String(v)} placeholder="(none)" onChange={(e) => set(e.target.value)} />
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
registerDeviceTab({ id: "machine", label: "Machine & Work Area", order: 10, showFor: () => true, Page: MachinePage });
registerDeviceTab({ id: "gcode", label: "G-code", order: 30, showFor: (m) => capsFor(m).gcodeJobs, Page: GcodeTab });
registerDeviceTab({ id: "advanced", label: "Advanced", order: 40, showFor: galvoCard, Page: GalvoTab });

const NO_BLOCKS: GcodeBlocks = { header: "", start: "", end: "", fireCodes: true, airOn: "", airOff: "", afterRapid: "" };

/** Lasers whose jobs are G-code: G-code around each job (the manufacturer's or the user's own, anything goes), and how
 *  jobs go out (LightBurn's GCode page). Shown even when empty, so people can add their own. */
function GcodeTab({ m, up }: DeviceTabProps) {
  const g = { ...NO_BLOCKS, ...m.gcode };
  const set = (p: Partial<GcodeBlocks>) => up({ gcode: { ...g, ...p } });
  const area = (label: string, k: "header" | "start" | "end" | "afterRapid", hint: string, rows: number) => (
    <label className="field" title={hint}>
      <span className="field-label">{label}</span>
      <textarea className="mono gcode-block" rows={rows} spellCheck={false} value={g[k]} onChange={(e) => set({ [k]: e.target.value })} placeholder="(none)" />
    </label>
  );
  return (
    <>
      <div className="prefs-col">
        <section>
          <h3>Start and end of each job</h3>
          <div className="muted-text">Goes into every job as written: the manufacturer's setup, or your own G-code. Leave empty for PiLight's usual output.</div>
          {area("File header", "header", "Written at the very top of the file (some firmware reads its comments)", 2)}
          {area("Start of job", "start", "Machine setup, written before the job", 6)}
          {area("End of job", "end", "Written after the job, in place of PiLight's park and M2", 6)}
          {area("After each rapid move", "afterRapid", "Written after every rapid (G0) move, as some manufacturers' files do (WeCreat: M16)", 2)}
        </section>
      </div>
      <div className="prefs-col">
        <section>
          <h3>Air assist</h3>
          <div className="grid2">
            <label className="field" title="Air assist on (empty: M8)">
              <span className="field-label">Air on</span>
              <input className="mono" value={g.airOn} placeholder="M8" onChange={(e) => set({ airOn: e.target.value })} />
            </label>
            <label className="field" title="Air assist off (empty: M9)">
              <span className="field-label">Air off</span>
              <input className="mono" value={g.airOff} placeholder="M9" onChange={(e) => set({ airOff: e.target.value })} />
            </label>
          </div>
        </section>
        <section>
          <h3>Output</h3>
          <Toggle label="Laser on/off with M3/M4 and M5" value={g.fireCodes} onChange={(fireCodes) => set({ fireCodes })} hint="Off: the power is only the S value on each move, as some firmware expects" />
          <Toggle
            label="Jobs are saved as files"
            value={!!m.fileOnly}
            onChange={(fileOnly) => up({ fileOnly, connKind: fileOnly ? "file" : m.connKind === "file" ? undefined : m.connKind })}
            hint="For lasers that take a G-code file sent with the manufacturer's app or a card, rather than a live connection"
          />
        </section>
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
 * "Ports and Laser Settings" pages. A catalog entry or a LightBurn device file fills them in. */
/** What Calibrate Laser… saves (offset and scale, the galvo's mirror scales, lens correction, red dot and delays), from the saved
 *  laser onto `m`. */
function withCalibration(m: Machine): Machine {
  const saved = getState().machines.find((x) => x.id === m.id);
  if (!saved) return m;
  const out: Machine = { ...m, offsetX: saved.offsetX, offsetY: saved.offsetY, scaleXPct: saved.scaleXPct, scaleYPct: saved.scaleYPct };
  if (saved.galvo) {
    const sg = saved.galvo;
    out.galvo = {
      ...DEFAULT_GALVO, ...m.galvo,
      correction: sg.correction, redDotOffsetX: sg.redDotOffsetX, redDotOffsetY: sg.redDotOffsetY, redDotScaleX: sg.redDotScaleX,
      redDotScaleY: sg.redDotScaleY, laserOnDelay: sg.laserOnDelay, laserOffDelay: sg.laserOffDelay, polygonDelay: sg.polygonDelay,
      // the mirrors' Scale comes from the Scale and Galvo lens tests
      galvo1: { ...AXIS, ...m.galvo?.galvo1, scale: sg.galvo1?.scale ?? 100 }, galvo2: { ...AXIS, ...m.galvo?.galvo2, scale: sg.galvo2?.scale ?? 100 },
    };
  }
  return out;
}

/** Advanced tab: PiLight's own field calibration (made in Calibrate Laser…'s Galvo lens tab). */
function FieldCalibration({ m, up }: DeviceTabProps) {
  const units = useStore((s) => s.units);
  const c = m.galvo?.correction ?? null;
  const g = { ...DEFAULT_GALVO, ...m.galvo };
  const setC = (correction: FieldCorrection | null) => {
    const next = { ...m, galvo: { ...g, correction } };
    up({ galvo: next.galvo });
    // saved straight away (not on OK): it took a burn and a photo to make
    if (getState().machines.some((x) => x.id === m.id)) saveMachine(next);
  };
  const saveCor = async () => {
    const path = await saveFile({ defaultPath: `${m.name.replace(/[\\/:*?"<>|]/g, "")} field.cor`, filters: [{ name: "Lens correction", extensions: ["cor"] }] });
    if (!path) return;
    try {
      await api.jczSaveCor({ ...m, galvo: g }, path);
      toast(`Saved ${path.split(/[\\/]/).pop()}. In EZCAD or LightBurn, choose it as the lens correction file, with the same field settings as here, Scale included.`);
    } catch (e) {
      toast(String(e), "error");
    }
  };
  // made in Tools ▸ Calibrate Laser… ▸ Galvo lens; this section only shows one that's been made (the user, 2026-12-08)
  if (!c) return null;
  return (
    <section>
      <h3>Field calibration</h3>
      <>
          <Toggle label="Use the field calibration" value={c.on} onChange={(on) => setC({ ...c, on })} />
          <div className="muted-text">
            Calibrated {c.date}: the dots were up to {fmtLen(c.beforeMaxMm, units)} off; now within {fmtLen(Math.max(c.afterMaxMm, 0.05), units)}.
          </div>
          {calStale(m) && <div className="galvo-cal-warn">Settings on this page have changed since: calibrate again (Tools ▸ Calibrate Laser…).</div>}
          <div className="row">
            <button className="btn small" onClick={() => setC(null)}>Remove</button>
            {capsFor(m).corFile && c.on && (
              <button className="btn small" onClick={saveCor} title="For EZCAD or LightBurn on this laser: the calibration (and the lens corrections loaded here, if any) as one lens correction file">
                Save as .cor…
              </button>
            )}
          </div>
      </>
    </section>
  );
}

function GalvoTab({ m, up }: DeviceTabProps) {
  const su = useSpeedUnit();
  const g: GalvoSettings = { ...DEFAULT_GALVO, ...m.galvo };
  const set = (p: Partial<GalvoSettings>) => up({ galvo: { ...g, ...p } });
  const fiber = m.kind === "fiber" || m.kind === "mopa";
  // opened from Help ▸ Set Up My Laser…
  const [checks, setChecks] = useState(() => getState().setupOpen);
  useEffect(() => { if (getState().setupOpen) setState({ setupOpen: false }); }, []);
  const openTool = (id: CheckId) => openCalibrate(id === "field" ? "lens" : id === "scale" ? "ruler" : id === "redDot" || id === "timing" ? id : true);
  const axis = (k: "galvo1" | "galvo2", label: string) => {
    const a = { ...AXIS, ...g[k] };
    const setA = (p: Partial<GalvoAxis>) => set({ [k]: { ...a, ...p } });
    const isX = (k === "galvo2") === g.galvo2IsX;
    return (
      <section>
        <h3>{label} · moves {isX ? "X" : "Y"}</h3>
        <Toggle label="Reverse direction" value={a.reverse} onChange={(reverse) => setA({ reverse })} />
        <div className="grid2">
          <Num label="Scale" unit="%" value={a.scale} min={1} step={0.1} digits={3} onChange={(scale) => setA({ scale })} hint="Burns too big: lower it. Tools ▸ Calibrate Laser… sets it, from the Scale or the Galvo lens test" />
          <Num label="Bulge" value={a.bulge} min={0.5} max={1.5} step={0.001} digits={4} onChange={(bulge) => setA({ bulge })} hint="Barrel / pincushion correction (1 = none). Kept, not used: see below Galvo 2" />
          <Num label="Skew" value={a.skew} min={0.5} max={1.5} step={0.001} digits={4} onChange={(skew) => setA({ skew })} hint="1 = none. Kept, not used: see below Galvo 2" />
          <Num label="Trapezoid" value={a.trapezoid} min={0.5} max={1.5} step={0.001} digits={4} onChange={(trapezoid) => setA({ trapezoid })} hint="1 = none. Kept, not used: see below Galvo 2" />
        </div>
      </section>
    );
  };
  const jcz = capsFor(m).corFile;
  // JCZ (EZCAD) lasers: only the lens corrections are chosen here; the manufacturer's settings file is read
  // when the laser is added (Add Laser, own laser), or comes with a catalog model
  const loadCor = async () => {
    const next = await chooseCor(g);
    if (next) set({ cor: next.cor, fieldSize: next.fieldSize });
  };
  return (
    <>
      <div className="prefs-col">
        <div className="muted-text">
          Advanced settings for the scan head and laser source. PiLight fills them in when you add a known laser or import
          a LightBurn device file: most people never need to look here.
        </div>
        <div className="row">
          <span className="muted-text" style={{ flex: 1 }}>New laser? Set the scale, calibrate the field, align the red dot and test the timing, in that order (Tools ▸ Calibrate Laser…).</span>
          <button className="btn small" onClick={() => setChecks(true)}>Setup checklist…</button>
        </div>
        {checks && <ChecklistDialog m={m} open={openTool} onClose={() => setChecks(false)} />}
        <section>
          <h3>Field</h3>
          <div className="grid2">
            <Num label="Offset X" unit="mm" value={g.offsetX} step={0.1} onChange={(offsetX) => set({ offsetX })} />
            <Num label="Offset Y" unit="mm" value={g.offsetY} step={0.1} onChange={(offsetY) => set({ offsetY })} />
            <Num label="Rotation" unit="°" value={g.angle} step={0.1} onChange={(angle) => set({ angle })} />
          </div>
          <div className="field">
            <span className="field-label">Mirror that moves X</span>
            <Segmented<"1" | "2"> value={g.galvo2IsX ? "2" : "1"} onChange={(v) => set({ galvo2IsX: v === "2" })} options={[["1", "Galvo 1"], ["2", "Galvo 2"]]} />
          </div>
          {jcz && (
            <>
              <div className="field">
                <span className="field-label">Lens corrections</span>
                <div className="row">
                  <span className="muted-text" style={{ flex: 1 }}>{g.cor ? `Loaded (for a ${Math.round(65536 / g.cor.unitsPerMm)} mm field)` : "None"}</span>
                  <button className="btn small" onClick={loadCor} title="The .cor file from the laser's USB stick or the manufacturer's download">Choose…</button>
                  {g.cor && <button className="btn small" onClick={() => set({ cor: null })}>Remove</button>}
                </div>
              </div>
              {g.cor ? (
                <div className="field">
                  <span className="field-label">Lens field</span>
                  <span className="muted-text">{Math.round((65536 / g.cor.unitsPerMm) * 100) / 100} mm, set by the lens corrections file (as in LightBurn)</span>
                </div>
              ) : (
                <Num label="Lens field" unit="mm" value={g.fieldSize ?? 0} min={0} step={1} onChange={(fieldSize) => set({ fieldSize })} hint="The lens's full reach, which can be bigger than the work area (the Omni 1's 150 mm lens: 165). 0 = the work area's width" />
              )}
            </>
          )}
        </section>
        <FieldCalibration m={m} up={up} />
        {axis("galvo1", "Galvo 1")}
        {axis("galvo2", "Galvo 2")}
        <div className="muted-text">
          Bulge, Skew and Trapezoid are kept from the manufacturer's settings, but PiLight doesn't use them: the Galvo lens test
          measures the whole field and corrects those errors in the field calibration instead.
        </div>
      </div>
      <div className="prefs-col">
        <section>
          <h3>Speeds and jumps</h3>
          <div className="grid2">
            <Num label="Frame speed" unit="mm/s" speedUnit={su} value={g.frameSpeed} min={1} step={100} onChange={(frameSpeed) => set({ frameSpeed })} />
            <Num label="Max speed" unit="mm/s" speedUnit={su} value={g.maxSpeed} min={1} step={100} onChange={(maxSpeed) => set({ maxSpeed })} />
            <Num label="Jump speed" unit="mm/s" speedUnit={su} value={g.jumpSpeed} min={1} step={100} onChange={(jumpSpeed) => set({ jumpSpeed })} hint="Laser-off moves between shapes" />
            <Num label="Jump distance limit" unit="mm" value={g.jumpDistanceLimit} min={0} step={1} onChange={(jumpDistanceLimit) => set({ jumpDistanceLimit })} hint="Jumps shorter than this get the short delay, longer ones the long delay" />
            <Num label="Short jump delay" unit="µs" value={g.minJumpDelay} min={0} step={10} onChange={(minJumpDelay) => set({ minJumpDelay })} />
            <Num label="Long jump delay" unit="µs" value={g.maxJumpDelay} min={0} step={10} onChange={(maxJumpDelay) => set({ maxJumpDelay })} />
          </div>
        </section>
        <section>
          <h3>Laser timing</h3>
          <div className="grid2">
            <Num label="Laser on delay" unit="µs" value={g.laserOnDelay} step={10} onChange={(laserOnDelay) => set({ laserOnDelay })} hint="Waits for the mirrors before firing" />
            <Num label="Laser off delay" unit="µs" value={g.laserOffDelay} step={10} onChange={(laserOffDelay) => set({ laserOffDelay })} />
            <Num label="End delay" unit="µs" value={g.endDelay} min={0} step={10} onChange={(endDelay) => set({ endDelay })} />
            <Num label="Corner delay" unit="µs" value={g.polygonDelay} min={0} step={10} onChange={(polygonDelay) => set({ polygonDelay })} hint="LightBurn's “Polygon TC”: a pause at sharp corners" />
          </div>
        </section>
        <section>
          <h3>Laser source</h3>
          <Toggle label="PWM frequency control" value={g.pwm} onChange={(pwm) => set({ pwm })} hint="CO2 RF tubes: layers set a frequency within this range" />
          {g.pwm && (
            <div className="grid2">
              <Num label="Lowest frequency" unit="kHz" value={g.minFreqKhz} min={0.1} step={1} onChange={(minFreqKhz) => set({ minFreqKhz })} />
              <Num label="Highest frequency" unit="kHz" value={g.maxFreqKhz} min={0.1} step={1} onChange={(maxFreqKhz) => set({ maxFreqKhz })} />
            </div>
          )}
          {fiber && (
            <>
              <label className="field">
                <span className="field-label">Fiber source make</span>
                <input value={g.fiberType} placeholder="e.g. Raycus, JPT, Max" onChange={(e) => set({ fiberType: e.target.value })} />
              </label>
              <Toggle label="Q-pulse width per layer" value={g.qPulse} onChange={(qPulse) => set({ qPulse })} hint="MOPA sources: layers set a pulse width" />
              <Toggle label="Tickle (standby pulses)" value={g.tickle} onChange={(tickle) => set({ tickle })} />
              {g.tickle && (
                <div className="grid2">
                  <Num label="Tickle pulse" unit="µs" value={g.ticklePulseUs} min={0} step={0.1} onChange={(ticklePulseUs) => set({ ticklePulseUs })} />
                  <Num label="Tickle frequency" unit="kHz" value={g.tickleKhz} min={0.1} step={1} onChange={(tickleKhz) => set({ tickleKhz })} />
                </div>
              )}
              <Toggle label="First pulse killer" value={g.fpk} onChange={(fpk) => set({ fpk })} hint="Softens the first, strongest pulse after the laser has been off" />
              {g.fpk && (
                <div className="grid2">
                  <Num label="Start power" unit="%" value={g.fpkStartPower} min={0} max={100} step={1} onChange={(fpkStartPower) => set({ fpkStartPower })} />
                  <Num label="Increase" unit="%" value={g.fpkIncrement} min={0} step={1} onChange={(fpkIncrement) => set({ fpkIncrement })} />
                </div>
              )}
            </>
          )}
        </section>
        <section>
          <h3>Red dot</h3>
          <div className="grid2">
            <Num label="Offset X" unit="mm" value={g.redDotOffsetX} step={0.1} onChange={(redDotOffsetX) => set({ redDotOffsetX })} />
            <Num label="Offset Y" unit="mm" value={g.redDotOffsetY} step={0.1} onChange={(redDotOffsetY) => set({ redDotOffsetY })} />
            <Num label="Scale X" value={g.redDotScaleX} min={0.5} max={1.5} step={0.001} digits={4} onChange={(redDotScaleX) => set({ redDotScaleX })} />
            <Num label="Scale Y" value={g.redDotScaleY} min={0.5} max={1.5} step={0.001} digits={4} onChange={(redDotScaleY) => set({ redDotScaleY })} />
          </div>
        </section>
      </div>
    </>
  );
}
