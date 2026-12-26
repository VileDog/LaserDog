// Setup checklist: the things to do once with a new laser, in order, each with what to look for, a button that opens
// the tool, a tick (dated) and a note.
// - Galvo-card lasers (JCZ, BSL): field calibration, red dot, laser timing, then scale. It lives in Device Settings ▸ Advanced
//   ("Setup Checklist…"); its buttons open Calibrate Laser… at the matching tab (hiding the list meanwhile).
// - Every other laser: the laser test, focus, a material test, the camera. Help ▸ Setup Checklist… for the laser
//   picked in the Laser panel; it's drawn in the window (not a portal) before the tools' own dialogs, so they open over it.
// Help ▸ Setup Checklist… on a galvo-card laser opens Device Settings at Advanced with its checklist open (`setupOpen`).
// Ticks and notes are kept per laser id in setup-checks.json in the app data folder (not in the laser's settings:
// they're the user's own record, and sharing a laser doesn't carry them).
import { t } from "../lib/i18n";
import { openCalibrate } from "./CalibrateDialog";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import type { Machine } from "../lib/types";
import { capsFor, galvoCard } from "../lib/caps";
import { wasScaled } from "../lib/galvoCal";
import { setState, useStore } from "../lib/store";
import { focusLaser, materialTest, openLaserTest } from "../lib/actions";

export type CheckId = "scale" | "field" | "redDot" | "timing" | "test" | "focus" | "material" | "camera";
/** `set`: the user clicked the box, so `done` is theirs; otherwise a tick from 0.10.1 (`done` true) or PiLight's own
 *  reading (`seenDone`) decides */
interface Check { done?: boolean; set?: boolean; note: string; date?: string }
type Saved = Record<string, Partial<Record<CheckId, Check>>>;

const FILE = "setup-checks.json";
let saved: Saved | null = null;
async function load(): Promise<Saved> {
  if (saved) return saved;
  try {
    const raw = await invoke<string>("appdata_load", { name: FILE });
    saved = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    saved = {};
  }
  return saved!;
}
const persist = () => invoke("appdata_save", { name: FILE, json: JSON.stringify(saved, null, 2) }).catch(() => {});

export interface Step { id: CheckId; title: string; how: string; look: string; button?: string }


export function checklistSteps(m: Machine): Step[] {
  if (galvoCard(m)) {
    const s: Step[] = [
      {
        id: "field", title: t("Field calibration"), button: t("Calibrate…"),
        how: t("Print the sheet at 100 % (not “fit to page”), burn the dots on it, measure and add a photo, a scan or ruler lengths."),
        look: t("The dots land near the circles; after saving, a square burned at the edge of the field measures right."),
      },
      {
        id: "redDot", title: t("Red dot"), button: t("Align…"),
        how: t("Burn the target, press Frame and nudge the red square onto the burned one."),
        look: t("↑ moves the red frame up and → moves it right; the frame starts again after each nudge; Stop Frame stops it."),
      },
    ];
    if (m.controller === "bjjcz" || m.controller === "bsl")
      s.push({
        id: "timing", title: t("Laser timing"), button: t("Test…"),
        how: t("Burn the grid of squares, then click the cleanest square in each row and press Use These."),
        look: t("The short line marks the top-left square; the squares in a row look different from each other."),
      });
    // last: the field calibration sets the size too (the user, 2026-12-20)
    s.push({
      id: "scale", title: t("Scale"), button: t("Measure…"),
      how: t("Burn three squares of known size and measure them with a ruler or calipers."),
      look: t("Burned again, the squares measure what they should."),
    });
    return s;
  }
  const c = capsFor(m);
  const autoFocus = !!m.autoFocus && c.autoFocusSetting;
  const s: Step[] = [
    {
      id: "test", title: t("Connect and a first burn"), button: t("Test My Laser…"),
      how: t("LaserDog walks you through connecting, then framing, running, pausing and stopping a 20 mm square."),
      look: t("The frame and the burn sit where they are on the screen."),
    },
    {
      id: "focus", title: t("Focus"), button: autoFocus ? t("Focus") : undefined,
      how: autoFocus
        ? t("Put the material under the head and press Focus (connected): the laser finds the height itself.")
        : t("Set the height with the laser's focus gauge or as its manual says, on the material you're about to burn."),
      look: t("A small, sharp dot; a short line burns thin and clean."),
    },
    {
      id: "material", title: t("Material test"), button: t("Material Test…"),
      how: t("Burn a grid of powers and speeds on scrap of a material you use, then save the best square in the Material Library."),
      look: t("The square that's dark and clean without burning through (or that just cuts through, for cutting)."),
    },
  ];
  if (c.camera !== "none" || m.camera)
    s.push({
      id: "camera", title: t("Camera"), button: t("Align…"),
      how: t("Line the camera's picture up with the bed and the laser with the picture (offset and scale), so a design burns on the material where you see it."),
      look: t("A burned shape lands on its outline in the camera picture."),
    });
  return s;
}

/** What PiLight can tell is already done for a laser, and how it knows. The user can still untick it. */
export function seenDone(m: Machine, s: { library: { entries: { machineId: string; tested: boolean; source: string }[] }; cameraCalibs: Record<string, unknown> }): Partial<Record<CheckId, string>> {
  const out: Partial<Record<CheckId, string>> = {};
  const g = m.galvo;
  if (g && galvoCard(m) && (g.correction ? wasScaled(m.id) : g.galvo1?.scale !== 100 || g.galvo2?.scale !== 100)) out.scale = "scale set";
  if (g?.correction) out.field = `calibrated ${g.correction.date}`;
  if (g && (g.redDotOffsetX || g.redDotOffsetY || (g.redDotScaleX && g.redDotScaleX !== 1) || (g.redDotScaleY && g.redDotScaleY !== 1))) out.redDot = t("offset or scale set");
  if (m.worksSent) out.test = t("you said it works");
  else if (m.jobDone) out.test = t("a job has run on it");
  const mats = s.library.entries.filter((e) => e.machineId === m.id && (e.tested || e.source === "user")).length;
  if (mats) out.material = t("{mats} material{s} saved for it", { mats: String(mats), s: String(mats === 1 ? "" : "s") });
  if (s.cameraCalibs[m.id]) out.camera = "aligned";
  return out;
}

/** The list itself. `portal`: over everything (inside Device Settings); otherwise drawn where it's placed. */
export function ChecklistDialog({ m, open, onClose, portal = true }: { m: Machine; open: (id: CheckId) => void; onClose: () => void; portal?: boolean }) {
  const [mine, setMine] = useState<Partial<Record<CheckId, Check>>>({});
  useEffect(() => { load().then((s) => setMine(s[m.id] ?? {})); }, [m.id]);
  const steps = checklistSteps(m);
  const library = useStore((s) => s.library);
  const cameraCalibs = useStore((s) => s.cameraCalibs);
  // over everything, so it steps aside while Calibrate Laser… (opened from it) is up, and comes back after
  const calibrating = useStore((s) => !!s.calibrateOpen);
  const seen = seenDone(m, { library, cameraCalibs });
  const isDone = (id: CheckId) => (mine[id]?.set ? !!mine[id]!.done : !!mine[id]?.done || !!seen[id]);
  /** done by PiLight's reading alone (shows how it knows) */
  const bySeen = (id: CheckId) => !mine[id]?.set && !mine[id]?.done && seen[id];
  const put = (id: CheckId, p: Partial<Check>) => {
    const next = { ...mine, [id]: { note: "", ...mine[id], ...p } };
    if (p.done) next[id]!.date = new Date().toISOString().slice(0, 10);
    setMine(next);
    saved = { ...(saved ?? {}), [m.id]: next };
    persist();
  };
  const left = steps.filter((s) => !isDone(s.id)).length;
  const galvo = galvoCard(m);

  if (portal && calibrating) return null;
  const body = (
    <div className="modal-back" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="modal setup-checks">
        <header>
          <h2>{t("Setup Checklist")}{": "}{m.name}</h2>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </header>
        <div className="galvo-cal-text red-dot-body">
          <p>
            {galvo
              ? t("Do these once, in this order, with scrap under the lens and the laser focused.")
              : t("Do these once with a new laser, in this order, with scrap to burn on.")}{" "}{t("Tick each when it's done; a note says what you saw.")}{" "}{left ? t("{left} to go.", { left: String(left) }) : t("All done.")}
          </p>
          <ul className="setup-checks-list">
            {steps.map((s, i) => {
              const c = mine[s.id];
              return (
                <li key={s.id} className={isDone(s.id) ? "done" : ""}>
                  <div className="row">
                    <label className="toggle" style={{ flex: 1 }}>
                      <input type="checkbox" checked={isDone(s.id)} onChange={(e) => put(s.id, { done: e.target.checked, set: true })} />
                      <b>{i + 1}. {s.title}</b>
                      {c?.done && c.date ? <span className="muted-text"> · {c.date}</span> : bySeen(s.id) && <span className="muted-text"> · {seen[s.id]}</span>}
                    </label>
                    {s.button && <button className="btn small" onClick={() => open(s.id)}>{s.button}</button>}
                  </div>
                  <div className="muted-text">{s.how}</div>
                  <div className="muted-text">{t("Look for:")}{" "}{s.look}</div>
                  <input
                    className="setup-checks-note"
                    placeholder={t("Note (what you saw)")}
                    defaultValue={c?.note ?? ""}
                    key={`${m.id}-${s.id}-${c ? 1 : 0}`}
                    onBlur={(e) => e.target.value !== (c?.note ?? "") && put(s.id, { note: e.target.value })}
                  />
                </li>
              );
            })}
          </ul>
          {galvo && <p className="muted-text">{t("Each button opens Tools ▸ Calibrate Laser…, which saves to the laser as you go.")}</p>}
        </div>
        <footer>
          <span style={{ flex: 1 }} />
          <button className="btn primary" onClick={onClose}>{t("Done")}</button>
        </footer>
      </div>
    </div>
  );
  return portal ? createPortal(body, document.body) : body;
}

/** The window's own checklist (lasers that aren't galvo cards); placed in App before the tools' dialogs. */
export function SetupChecklist() {
  const on = useStore((s) => s.setupOpen && !s.machineDraft);
  const m = useStore((s) => s.machine);
  if (!on || !m || galvoCard(m)) return null;
  const open = (id: CheckId) => {
    if (id === "test") openLaserTest(undefined, "pilight");
    else if (id === "focus") focusLaser();
    else if (id === "material") materialTest();
    else if (id === "camera") openCalibrate();
  };
  return <ChecklistDialog m={m} open={open} onClose={() => setState({ setupOpen: false })} portal={false} />;
}
