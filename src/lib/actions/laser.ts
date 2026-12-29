// The laser: planning the output, connecting, jobs, framing, pause / stop, focus, material height and test grids.
import { isCutter, isBlade } from "../blade";
import { rotarySteps } from "../rotarySteps";
import { expandSubLayers, fullName } from "../subLayers";
import { pageSendsFor } from "../deviceTabs";
import { fmtLen } from "../units";
import { capsFor, holdsRedDot, linkCaps, measureHow, rotaryRefused } from "../caps";
import { openSimWindow } from "../simLink";
import { patchMachine } from "../machineSettings";
import { connectionOf, linkOf, realLink, simulating } from "../connKinds";
import { getPrefs } from "../prefs";
import { t } from "../i18n";
import { pickSerialPort } from "../serialPorts";
import { ask, message, save } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { unionBox } from "../geom";
import { getState, packedPreview, holdTab, inTab, newSessionId, setState, tabLocal, toast, log, type ConnKind } from "../store";
import { jobLost, jobStarted, jobStopping } from "../jobLog";
import { sound } from "../eventSounds";
import { onStart } from "../series";
import type { Machine } from "../types";
import { controllerChanges, parseDollars } from "../grblSettings";
import { frameEnd, frameMoves, galvoRotaryLoop, redDotFrame } from "../frame";
import { isGrbl } from "../macros";
import { manualFireActive, setManualFire, stopManualFire, waitForManualFire } from "../manualFire";
import { AHEAD_MS, chunkMm, nextChunks, type HoldPlan } from "../holdJog";
import { advanceVars, hasVariableText, refreshVariableText } from "./production";
import { heldToRanges } from "../pidev/layerFields";
import { runDoc, runKey, runsSelected } from "../runOnly";
import { allowContourOutput } from "./contours";

// ---------------------------------------------------------------- output

let genSeq = 0;
let outputMachine: unknown = null;
let outputHead = "";
// each laser tab has its own job preview
tabLocal({
  save: () => ({ genSeq, outputMachine, outputHead }),
  load: (v) => {
    genSeq = v?.genSeq ?? 0;
    outputMachine = v?.outputMachine ?? null;
    outputHead = v?.outputHead ?? "";
  },
});

/**
 * The machine as the job will run: in Current position mode the head's
 * position goes in; without one (not connected) the job stays where it is.
 */
/** While a flat-bed calibration (Calibrate Laser… ▸ Position and scale, Scale) is open, jobs and frames go with
 *  the rotary off, whatever the Rotary pane says (the user, 2026-12-10). */
let flatJobs = false;
export function setFlatJobs(on: boolean) { flatJobs = on; }
/** Test My Laser on a laser that doesn't home: its square goes where the head is (front-left corner), and the job ends
 *  there. Such a laser doesn't know where its head is, so a spot on the work area could be past a rail (the user's
 *  Ortur, 2026-12-16). The laser's own Start From stays as it is. */
let jobsHere = false;
export function setJobsHere(on: boolean) { jobsHere = on; }
/** Lining up a camera over the bed: its squares have to go exactly where they're drawn, whatever Start From says. */
let jobsOnBed = false;
export function setJobsOnBed(on: boolean) { jobsOnBed = on; }
const startMode = (m: Machine | null) => (jobsOnBed ? "absolute" : jobsHere ? "current" : m?.startFrom?.mode);
function placedMachine(given0: Machine): Machine {
  const given = flatJobs && given0.rotary?.enabled ? { ...given0, rotary: { ...given0.rotary, enabled: false } } : given0;
  // the manufacturer's pages' G-code, with this laser's values (docs/PIDEV.md §11.6)
  const sends = pageSendsFor(given);
  const m = sends.length ? { ...given, pageSends: sends } : given;
  const sf: Machine["startFrom"] = jobsOnBed ? { ...m.startFrom, mode: "absolute" } : jobsHere ? { ...m.startFrom, mode: "current", anchor: 6 } : m.startFrom;
  const st = getState().status;
  // a user origin doesn't move the job with the head, but the head goes back where it was afterwards
  if (sf?.mode === "user" && getState().connected && st?.hasPos) return { ...m, startFrom: { ...sf, headX: st.x, headY: st.y, headKnown: true } };
  if (sf?.mode !== "current") return sf === m.startFrom ? m : { ...m, startFrom: sf };
  if (!getState().connected || !st?.hasPos) return { ...m, startFrom: { ...sf, mode: "absolute" } };
  return { ...m, startFrom: { ...sf, headX: st.x, headY: st.y, headKnown: true } };
}
/** The document as it goes to the laser: sub-layers as layers of their own (src/lib/subLayers.ts), and every layer
 *  value held to its field's range on this laser (docs/PIDEV.md §5). PiLight changes values for no other reason. */
function withinRanges<D extends Pick<import("../types").Doc, "layers" | "items">>(d: D, m: Machine): D {
  const doc = expandSubLayers(d);
  const { layers } = heldToRanges(doc.layers, m);
  return layers === doc.layers || layers.every((l, i) => l === doc.layers[i]) ? doc : { ...doc, layers };
}

const headKey = (m: Machine) => (m.startFrom?.headKnown ? `${m.startFrom.mode}:${m.startFrom.headX.toFixed(2)},${m.startFrom.headY.toFixed(2)}` : "") + (flatJobs ? ":flat" : "") + (jobsOnBed ? ":bed" : "");

export async function generateNow() {
  const s = getState();
  if (!s.machine) return null;
  const placed = placedMachine(s.machine);
  const hk = headKey(placed);
  const key = runKey(s);
  if (s.output && s.outputFor === s.doc && s.outputKey === key && outputMachine === s.machine && outputHead === hk) return s.output;
  const seq = ++genSeq;
  const doc = withinRanges(runDoc(s.doc, s), s.machine);
  setState({ generating: true, genError: null });
  // the preview is its tab's, even if another tab is in front by the time it's ready
  const tab = s.tabId;
  try {
    const out = await api.generate(doc, placed);
    inTab(tab, () => {
      if (seq === genSeq) {
        outputMachine = s.machine;
        outputHead = hk;
        setState({ output: out, outputFor: s.doc, outputKey: key, generating: false });
      }
    });
    return out;
  } catch (e) {
    inTab(tab, () => { if (seq === genSeq) setState({ generating: false, genError: String(e) }); });
    toast(String(e), "error");
    return null;
  }
}

export async function exportMachineFile() {
  if (nestShowing() || noneSelected()) return;
  const s = getState();
  if (!(await allowContourOutput(runDoc(s.doc, s)))) return;
  const out = await generateNow();
  if (!out) return;
  const ext = s.drivers.find((d) => d.controller === s.machine?.controller && d.ready)?.ext ?? "gcode";
  // a laser whose jobs are its own binary files (a Ruida's .rd)
  if (ext !== "gcode" && s.machine) {
    const path = await save({ filters: [{ name: t("Laser job file"), extensions: [ext] }], defaultPath: `job.${ext}` });
    if (!path) return;
    try {
      await api.saveMachineFile(path, withinRanges(runDoc(s.doc, s), s.machine), placedMachine(s.machine));
      toast(t("Saved {file}.", { file: path.split(/[\\/]/).pop()! }));
    } catch (e) {
      toast(String(e), "error");
    }
    return;
  }
  // a vinyl cutter's HPGL (the user, 2026-12-21, PiLight#38)
  if (isBlade(s.machine) && s.machine!.blade?.format !== "gcode") {
    const path = await save({ filters: [{ name: t("HPGL cut file"), extensions: ["plt", "hpgl"] }], defaultPath: "job.plt" });
    if (!path) return;
    await api.writeText(path, out.gcode);
    return toast(t("Exported {v}", { v: String(path.split(/[\\/]/).pop()) }));
  }
  if (out.listedOnly) return toast(t("This job is too big to save as G-code. The laser gets it in its own format."), "error");
  const path = await save({ filters: [{ name: "G-code file", extensions: [ext, "nc", "gc"] }], defaultPath: `job.${ext}` });
  if (!path) return;
  await api.writeText(path, out.gcode);
  toast(t("Exported {v}", { v: String(path.split(/[\\/]/).pop()) }));
}

/** Tools ▸ Material Test…: open the generator. */
export function materialTest() {
  if (isCutter(getState().machine)) return toast(t("The Material Test is for lasers. A cutter only cuts lines."), "error");
  setState({ materialTestOpen: true });
}

// ---------------------------------------------------------------- laser

/** The USB port a serial laser is on: the one it used last if it's still there (under a new name too, when its
 *  driver changed), otherwise the first USB serial adapter plugged in (`pickSerialPort`). */
async function findSerialPort(saved: string): Promise<string> {
  const found = pickSerialPort(saved, await api.listPorts().catch(() => []));
  if (!found) {
    // Linux can say why a laser that's plugged in has no port
    const hint = await api.serialPortHint().catch(() => null);
    if (hint === "brltty")
      throw new Error(t("Linux's braille display service (brltty) has taken the laser's USB chip. Remove it with \"sudo apt remove brltty\", then unplug the laser and plug it in again."));
    if (hint === "dialout")
      throw new Error(t("This Linux account isn't allowed to use USB serial ports yet. Run \"sudo usermod -aG dialout $USER\", then log out and back in."));
    throw new Error(t("No laser found on USB. Check the cable and that the laser is switched on."));
  }
  const { port, renamed } = found;
  if (port.name !== saved)
    log({ dir: "info", text: renamed ? t("The laser's USB port is now {name} (its driver changed).", { name: port.name }) : t("Using USB port {name}{v}.", { name: String(port.name), v: String(port.desc ? ` (${port.desc})` : "") }) });
  return port.name;
}

/** Ask the connected GRBL controller for `$$` and collect the replies for a moment. */
export async function readDollars(): Promise<Record<number, number>> {
  const before = getState().console.length;
  await api.sendLine(getState().session, "$$");
  await new Promise((r) => setTimeout(r, 1200));
  const lines = getState().console.slice(before).filter((m) => m.dir === "rx").map((m) => m.text);
  return parseDollars(lines);
}

/** Right after connecting a GRBL laser: read its own settings and use them where the saved ones differ (work area,
 *  max speed, acceleration, max power), with a line in the Console (no pop-up: the user, 2026-12-05). Many boards restart when the port opens, so it waits a
 *  moment and asks twice if the first gets no answer. The virtual laser is skipped (it's set from PiLight). */
async function syncFromController(session: number) {
  const m0 = getState().machine;
  if (!m0 || !capsFor(m0).grblCommands || getState().connKind === "virtual") return;
  const fresh = () => { const s = getState(); return s.connected && s.session === session && !s.progress?.running && s.machine?.id === m0.id; };
  for (const wait of [1500, 2500]) {
    await new Promise((r) => setTimeout(r, wait));
    if (!fresh()) return;
    const d = await readDollars().catch(() => ({}) as Record<number, number>);
    if (!Object.keys(d).length) continue;
    const m = getState().machine;
    if (!m || m.id !== m0.id) return;
    const { patch, changed } = controllerChanges(m, d);
    if (changed.length) {
      patchMachine(patch);
      log({ dir: "info", text: t("Updated from the laser: {v}.", { v: String(changed.join(", ")) }) });
    }
    // GRBL lasers home here, once PiLight knows whether the laser has homing ($22) switched on
    if (getState().machine?.homeOnConnect && fresh()) homeOnConnection();
    return;
  }
  // the settings never came: go by what was saved
  if (m0.homeOnConnect && fresh()) homeOnConnection();
}

/** Connect as a new connection with its own number, ending this laser's last one. The number is set first, so
 *  what the laser says while connecting counts. */
async function openConnection(kind: ConnKind, address: string, m: Machine): Promise<number> {
  const old = getState().session;
  const session = newSessionId();
  setState({ session });
  try {
    await api.setSimSpeed(getState().simSpeed);
    await api.connect(session, old || null, kind, address, m);
  } catch (e) {
    // the last connection has gone too
    setState({ connected: false, status: null });
    throw e;
  }
  return session;
}

/** Connect to the laser itself; why it didn't work, or "" (connected, or nothing to connect to). */
async function tryConnect(): Promise<string> {
  const s = getState();
  if (!s.machine) return "";
  if (s.machine.virtualLaser) return void simulateLaser(), "";
  // never a simulation by mistake: the laser's own connection
  const link = realLink(s);
  if (link.connKind === "file") return void exportMachineFile(), "";
  // a network laser whose address was never set: nothing to try
  if (!link.address && linkOf({ ...s.machine, ...link }) !== "usb") return t("It has no network address yet. Set it in Device Settings ▸ Machine ▸ Connection.");
  try {
    let address = link.address;
    if (link.connKind === "serial") {
      address = await findSerialPort(link.address);
      if (address !== link.address) {
        setState({ address });
        patchMachine({ connKind: "serial", address });
      }
    }
    const session = await openConnection(link.connKind, address, s.machine);
    setState({ connected: true, connKind: link.connKind, status: null, progress: null });
    connectedNow(s.machine.name);
    void syncFromController(session);
    // lasers set to home when connected
    if (s.machine.homeOnConnect && !capsFor(s.machine).grblCommands) homeOnConnection(); // GRBL: in syncFromController
    return "";
  } catch (e) {
    return String(e).replace(/^Error: /, "");
  }
}

/** Say a laser connected, where it's seen (the user, 2026-12-21: he used to check the Console), and its sound. */
function connectedNow(name: string) {
  toast(t("Connected to {name}.", { name }));
  sound("connect");
}

/** Connect without offering a simulation: where PiLight does it by itself, and in the laser test. */
export async function connectLaser() {
  const why = await tryConnect();
  if (why) toast(why, "error");
}

/** The Connect button and menu item: if it doesn't work, a dialog says why and offers to simulate the laser or try again
 *  (`ConnectFailed`). The user chose the offer over simulating by itself (2026-12-12). Whether it connected, or there's
 *  nothing more to say. */
export const connectOrOffer = () => holdTab(async (): Promise<boolean> => {
  const why = await tryConnect();
  setState({ connectFailed: why ? { laser: getState().machine?.name ?? "", why } : null });
  return !why;
});

/** Simulate (any laser, the user, 2026-12-12): its jobs run on PiLight's own simulation and burn in the Virtual Laser
 *  window. Only when asked (the offer when Connect fails, or View ▸ Virtual Laser), never by itself: PiLight can't tell "no laser" from "switched off", and
 *  nobody should take a real job for a simulated one. The laser's own connection stays as it is. */
export const simulateLaser = () => holdTab(async () => {
  const s = getState();
  if (!s.machine || s.connected) return;
  // a torch has a height, which the virtual laser doesn't: its simulation is the Preview's
  if (isCutter(s.machine)) return void setState({ view: "gcode" });
  try {
    await openConnection("virtual", "", s.machine);
    // with `connected`, in one go: the Laser pane loads the laser's own connection while it's off
    setState({ connected: true, connKind: "virtual", address: "", status: null, progress: null });
    sound("connect");
  } catch (e) {
    return toast(String(e), "error");
  }
  // not waited for: the tab is held only until it's connected
  openSimWindow().catch((e) => toast(String(e), "error"));
});

/** Connect in Print & Cut: to the laser, or to the virtual one if the laser can't be reached (the user, 2026-12-22; only
 *  there: Connect in the Laser pane asks first). It says so, and the steps keep saying it's the virtual laser. */
export const connectOrSimulate = () => holdTab(async () => {
  const s = getState();
  if (!s.machine) return toast(t("Add a laser first."), "error");
  if (s.connected) return;
  const why = realLink(s).connKind === "file" ? t("LaserDog only saves job files for it.") : await tryConnect();
  if (!why) return;
  await simulateLaser();
  const laser = getState().machine?.name ?? "";
  if (simulating(getState())) toast(t("Couldn't connect to {laser}, so this is the virtual laser: nothing is really cut. ({why})", { laser, why }), "info", 9000);
  else toast(why, "error");
});

/** At launch: connect to the last-used laser the way it connected before.
 * Quiet when it can't be reached (a note in the console, no error pop-up). */
export async function autoConnect() {
  const s = getState();
  const m = s.machine;
  if (!m || s.connected || !getPrefs().autoConnect) return;
  // the same rule as picking it in the Laser pane: only a connection its driver offers, where it has connected before
  const c = connectionOf(m);
  if (!c.auto) return;
  if (m.virtualLaser) return void simulateLaser();
  const k = c.kind;
  setState({ connKind: k, address: c.address });
  try {
    const address = k === "serial" ? await findSerialPort(m.address ?? "") : m.address ?? "";
    if (address !== (m.address ?? "")) { setState({ address }); patchMachine({ address }); }
    const session = await openConnection(k, address, m);
    setState({ connected: true, status: null, progress: null });
    void syncFromController(session);
    log({ dir: "info", text: t("Connected to {name} automatically.", { name: String(m.name) }) });
    connectedNow(m.name);
    if (m.homeOnConnect && !capsFor(m).grblCommands) homeOnConnection(); // GRBL: in syncFromController
  } catch (e) {
    log({ dir: "info", text: t("Couldn't connect to {name} automatically ({e}). Press Connect when it's ready.", { name: String(m.name), e: String(e) }) });
  }
}

/** Goes up with every Stop, End series and Disconnect: a job or frame still being got ready checks it, and isn't sent
 *  once it has changed. */
let stops = 0;
export const cancelStart = () => void stops++;
/** a job is being got ready (one at a time: its tab is held in front) */
let starting = false;

const ROTARY_REFUSED = t("LaserDog can't turn a rotary on this connection yet, and the design would burn flat. Turn Rotary off first.");

/** What a series repeats: the same laser, connection and page (`SeriesState.key`). */
export const seriesKey = (s = getState()) => `${s.session}|${s.machine?.id ?? ""}|${s.pageId}`;

/** A connection closed, however it did: nothing here runs any more, so nothing may start from it by itself. */
export function connectionClosed() {
  const s = getState();
  // not after Disconnect (already off): the laser went away by itself
  if (s.connected) {
    toast(t("The connection to {name} was lost.", { name: s.machine?.name ?? t("the laser") }), "error");
    sound("error");
  }
  const running = !!s.progress?.running;
  // a laser that has the whole job carries on by itself; one PiLight was sending lines to stopped
  const own = linkCaps(s).upload;
  setState({
    connected: false, ...realLink(s), status: null, framing: false, dotOn: false, paused: false, measuring: false, heightPicking: false, laserModel: "", upload: null,
    ...(running ? { progress: { ...s.progress!, running: false } } : {}),
  });
  jobLost(own ? "unknown" : "stopped");
  if (getState().series.kind === "countdown") {
    setState({ series: { kind: "idle" } });
    toast(t("The laser disconnected, so the series ended."), "error");
  }
}

/** False if the user decided not to (a job PiLight is sending stops with the connection). */
export async function disconnectLaser(): Promise<boolean> {
  stopHoldJog();
  const s = getState();
  if (s.progress?.running && s.connKind !== "virtual" && !linkCaps(s).upload) {
    const go = await ask(t("A job is running on {laser}. Disconnecting stops it. Disconnect anyway?", { laser: s.machine?.name ?? "" }), {
      title: t("Job running"), kind: "warning", okLabel: t("Stop and disconnect"), cancelLabel: t("Keep it running"),
    });
    if (!go) return false;
  }
  cancelStart();
  try { await stopManualFire(s.session); } catch (e) { toast(String(e), "error"); }
  await api.disconnect(s.session);
  setState({ connected: false, ...realLink(s), status: null });
  return true;
}

/** Galvo cards whose power control PiLight hasn't learned for this source (the driver's `powerKnown`; mirrors Rust
 *  `Machine::power_unknown`). */
export function galvoPowerUnknown(m: Machine): boolean {
  const known = capsFor(m).powerKnown;
  return !!known && !known.includes(m.kind as never);
}

/** Start: the tab is held in front until the job has gone to its laser (it reads the design, then sends it). */
export const startJob = () => (nestShowing() ? Promise.resolve() : startNextRun());

/** The nest panel shows the parts packed, but the design isn't until OK: a job or frame now wouldn't be what's on screen. */
function nestShowing(): boolean {
  if (!packedPreview()) return false;
  toast(t("The nested parts are only a preview. Press OK in the nest panel first, or close it."), "error");
  return true;
}

/** "Selected only" with nothing selected: running nothing is no use, and running everything would be a surprise. */
function noneSelected(): boolean {
  const s = getState();
  if (!runsSelected(s) || s.selection.length) return false;
  toast(t("Selected only is on, but nothing is selected. Select what to run, or turn it off in the Job pane."), "error");
  return true;
}

/** A series' next run starts by itself, of the design as it is, whatever is being previewed. */
export const startNextRun = () => holdTab(async () => {
  // Start has a key (⌘↩) as well as its button: never twice, and never over a running job
  if (starting) return toast(t("The job is already on its way to the laser."), "info");
  starting = true;
  try {
    await stopManualFire(getState().session);
    await startJobNow();
  } catch (e) {
    toast(String(e), "error");
  } finally {
    starting = false;
  }
});

async function startJobNow() {
  stopHoldJog();
  const s = getState();
  const before = stops;
  /** Stop (or End series, Disconnect) was pressed since Start: the job isn't sent */
  const stopped = () => {
    if (stops === before) return false;
    toast(t("Stopped: the job wasn't sent."), "info");
    return true;
  };
  if (s.upload) return toast(t("The job is still on its way to the laser."), "info");
  if (s.connected && s.progress?.running && !s.framing) return toast(t("The laser is still running a job. Stop it or wait for it to finish."), "info");
  if (s.connKind === "file" && !s.connected) return exportMachineFile();
  if (noneSelected()) return;
  if (!s.connected) return toast(t("Press Connect in the Laser panel first. To try it without the laser, choose View ▸ Virtual Laser."), "error");
  if (s.machine && s.connKind !== "virtual" && galvoPowerUnknown(s.machine))
    return toast(t("LaserDog doesn't know how this laser's card sets the power of its {v} source yet, so it won't burn with it (framing works). It still has to be learned from the manufacturer's software.", { v: String(s.machine.kind === "mopa" ? t("MOPA") : s.machine.kind) }), "error");
  if (rotaryRefused(s)) return toast(ROTARY_REFUSED, "error");
  if (startMode(s.machine) === "current" && !s.status?.hasPos)
    return toast(t("Start From is set to Current position, but the laser hasn't reported where the head is yet."), "error");
  // a frame still running (galvos loop theirs until stopped) is stopped first, and the job waits for the laser to
  // stop (the user, 2026-12-11). Not through stopLaser: that also ends a series and logs a stopped job.
  if (s.framing) {
    if (!(await endFrame(s.session))) return toast(t("The laser is still framing. Press Stop, then Start again."), "error");
  }
  if (stopped()) return;
  if (!(await heightReady())) return;
  if (hasVariableText()) await refreshVariableText(); // dates / times are "now"
  // the selection may have changed while that was asked or drawn
  if (noneSelected()) return;
  const doc = runDoc(getState().doc, getState()); // the design as it burns, with that text
  if (!(await allowContourOutput(doc))) return;
  if (stopped()) return;
  const out = await generateNow();
  if (!out || stopped()) return;
  if (!out.stats.moves) return toast(t("Nothing to burn — add shapes and enable a layer."), "error");
  // values outside what this laser takes go at its limit: say which
  const held = s.machine ? heldToRanges(doc.layers, s.machine).held : [];
  if (held.length) {
    log({ dir: "info", text: t("Outside this laser's range, sent at its limit: {v}.", { v: String(held.join("; ")) }) });
    toast(t("{v} outside this laser's range and will be sent at its limit: {v2}{v3}", { v: String(held.length === 1 ? t("One setting is") : t("{length} settings are", { length: String(held.length) })), v2: String(held.slice(0, 3).join("; ")), v3: String(held.length > 3 ? "…" : "") }), "info");
  }
  // cut off at the edge of the work area, or running up past it: said, not stopped
  if (out.offBed) {
    log({ dir: "error", text: out.offBed });
    toast(out.offBed, "error");
  }
  let gcode = out.gcode;
  if (simulating(s)) {
    await openSimWindow(); // watch it burn, from the first move
    // what the simulation can play (the laser's own code stays in the preview)
    if (s.machine) gcode = await api.simulatedGcode(withinRanges(doc, s.machine), placedMachine(s.machine));
  }
  if (stopped()) return;
  // "Sending the job to the laser…" from here until the laser has the file (or it fails)
  const uploads = linkCaps(s).upload;
  if (uploads) setState({ upload: { state: "preparing", since: Date.now() } });
  try {
  if (s.machine && linkCaps(s).plannedJob) {
    // xTool V2 (X1, M2, …): send the prepared job file; the machine pairs and runs it on a button press.
    // Galvo cards on USB (BSL): the same planned job; the session turns it into the card's moves.
    const jobDoc = withinRanges(doc, s.machine);
    await api.sendXtoolV2Job(s.session, jobDoc, placedMachine(s.machine), s.materialHeight);
  } else {
    await api.startJob(s.session, gcode);
  }
  } catch (e) {
    if (uploads) setState({ upload: null });
    throw e;
  }
  // Stop pressed while the job was being planned and handed over reached the laser before the job did: again
  if (stops !== before) {
    if (uploads) setState({ upload: null });
    await api.stopJob(s.session).catch(() => {});
    toast(t("Stopped."), "info");
    return;
  }
  const st = getState();
  // the next Start asks about the material height again
  setState({ series: onStart(st.series, st.seriesCfg, seriesKey(st)), heightOk: false, paused: false, jobPageId: st.pageId, runFrom: s.status?.hasPos ? { x: s.status.x, y: s.status.y } : null });
  sound("start");
  jobStarted({
    project: st.projectPath ? st.projectPath.split(/[\\/]/).pop()!.replace(/\.(lzdg|pilight|smeb)$/i, "") : "Untitled",
    machine: st.machine?.name ?? "",
    connection: st.connKind,
    layers: out.layerIds.map((id) => fullName(st.doc.layers, id) ?? id),
    estimateS: out.stats.timeS,
    cutMm: out.stats.cutMm,
  });
  // serial numbers and rows move on only when one was engraved
  if (hasVariableText(doc)) await advanceVars();
}

/** What Frame traces: the job, plus tool layers (never burned, but framed: guides and jigs show where the
 * work goes). With output-on tool layers the frame is planned from a copy where they're plain line layers, marked as
 * guides so the job is still placed by what burns. */
async function frameOutput() {
  const s = getState();
  if (!s.machine) return null;
  if (!s.doc.layers.some((l) => l.mode === "tool" && l.enabled)) return generateNow();
  const doc = runDoc({
    ...s.doc,
    layers: s.doc.layers.map((l) => (l.mode === "tool" ? { ...l, mode: "line" as const, passes: 1, guide: true } : l)),
  }, s);
  try {
    return await api.generate(withinRanges(doc, s.machine), placedMachine(s.machine));
  } catch (e) {
    toast(String(e), "error");
    return null;
  }
}

/** Frame traces with the head's red dot (a gantry laser without a rotary on). */
export const dotFrames = (m: Machine) => m.motion === "gantry" && !!m.redDot?.on && m.redDot.frame && !(m.rotary?.enabled);

/** Frame: trace the job's box or outline. `laserOff` (the AI assistant's frame) never turns the beam on, whatever
 * the laser's settings. */
/** Frame: the tab is held in front until the frame has gone to its laser. */
export const frameJob = (opts: { laserOff?: boolean } = {}) => holdTab(() => frameJobNow(opts));

/** Stop a looping frame and wait until the controller is ready for its next command. */
async function endFrame(session: number): Promise<boolean> {
  setState({ framing: false, dotOn: false });
  await api.stopJob(session).catch(() => {});
  for (let i = 0; i < 50 && getState().status?.state === "Run"; i++) await new Promise((r) => setTimeout(r, 100));
  return getState().status?.state !== "Run";
}

/** Keep a galvo card's pointer on at the field centre until the button is pressed again or another action takes over. */
export const showRedDot = () => holdTab(async () => {
  const s = getState(), m = s.machine;
  if (!s.connected || !m) return toast(t("Connect to the device first."), "error");
  if (!holdsRedDot(m) || s.connKind !== "usb-galvo") return;
  if (starting || s.upload || (s.progress?.running && !s.framing)) return toast(t("The laser is still running a job. Stop it or wait for it to finish."), "info");
  const before = stops;
  if (s.framing && !(await endFrame(s.session))) return toast(t("The laser is still framing. Press Stop first."), "error");
  if (stops !== before) return;
  const { path, machine } = redDotFrame(m);
  await api.frameXtoolV2(s.session, path, placedMachine(machine), s.materialHeight)
    .then(() => setState({ framing: true, dotOn: true }))
    .catch((e) => toast(String(e), "error"));
});

async function frameJobNow(opts: { laserOff?: boolean }) {
  stopHoldJog();
  try { await stopManualFire(getState().session); } catch (e) { return toast(String(e), "error"); }
  if (nestShowing()) return;
  let s = getState();
  if (!s.connected) return toast(t("Press Connect in the Laser panel first. To try it without the laser, choose View ▸ Virtual Laser."), "error");
  // Frame has a key (⌘F) as well as its button: never over a running job, which it would end
  const busy = () => starting || !!getState().upload || !!getState().progress?.running;
  const BUSY = t("The laser is running a job. Frame when it's done, or stop it first.");
  if (busy()) return toast(BUSY, "info");
  if (s.dotOn) {
    const before = stops;
    if (!(await endFrame(s.session))) return toast(t("The laser is still framing. Press Stop first."), "error");
    if (stops !== before) return;
    s = getState();
  }
  if (s.framing && !s.dotOn) return; // already tracing
  if (s.machine && capsFor(s.machine).noFrame && !simulating(s)) return toast(t("LaserDog can't frame on this laser yet. Take a photo to see where the job goes."), "error");
  if (rotaryRefused(s)) return toast(ROTARY_REFUSED, "error");
  if (jobsHere && !s.status?.hasPos) return toast(t("The laser hasn't reported where the head is yet. Try again in a moment."), "error");
  if (noneSelected()) return;
  const before = stops;
  setState({ runFrom: s.status?.hasPos ? { x: s.status.x, y: s.status.y } : null });
  const out = await frameOutput();
  if (!out || !s.machine || stops !== before) return;
  if (busy()) return toast(BUSY, "info");
  const b = out.stats.bbox;
  // An empty job's bbox comes back as Infinity, which JSON turns into null —
  // and isFinite(null) is true, so guard on the move count and real numbers.
  const finite = (v: number | null | undefined) => typeof v === "number" && isFinite(v);
  if (!out.stats.moves || !finite(b.minX) || !finite(b.minY) || !finite(b.maxX) || !finite(b.maxY) || b.maxX < b.minX) {
    return toast(t("Nothing to frame — add a shape on a layer with its output on."), "error");
  }
  const m = s.machine;
  if (linkCaps(s).plannedJob) {
    // xTool V2 (X1…): the machine traces the outline with its red dot, started on its button;
    // galvo cards on USB (BSL): the session traces it laser-off until Stop
    // a galvo's rotary frame starts on the line its strips burn on (galvoRotaryLoop, frame.ts)
    const loop = galvoRotaryLoop(
      s.frameMode === "outline" && out.hull && out.hull.length >= 3
        ? out.hull.map(([x, y]) => [x, y] as [number, number])
        : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]],
      m,
    );
    // galvo lasers (USB cards, xTool galvos) keep tracing until stopped: the Frame button then reads "Framing…"
    // (and the P3 keeps the frame ready for its button until then)
    const loops = s.connKind === "usb-galvo" || m.motion === "galvo" || capsFor(m).frameWaits;
    return api
      .frameXtoolV2(s.session, [...loop, loop[0]], placedMachine(m), s.materialHeight)
      .then(() => { if (loops) setState({ framing: true }); })
      .catch((e) => toast(String(e), "error"));
  }
  const tm = (x: number, y: number) => {
    if (m.origin === "frontLeft") return [x, m.bedH - y];
    if (m.origin === "center") return [x - m.bedW / 2, m.bedH / 2 - y];
    if (m.origin === "rearRight") return [m.bedW - x, y];
    return [x, y];
  };
  const f = Math.min(m.maxRate, 3000);
  const st = getState().status;
  const hull = out.hull;
  let moves: string[];
  const r = m.rotary;
  if (r?.enabled && m.motion === "gantry") {
    // same surface → rotation mapping as the job (top edge stays put)
    const corners =
      s.frameMode === "outline" && hull && hull.length >= 3
        ? [...hull, hull[0]]
        : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY], [b.minX, b.minY]];
    const surf = Math.PI * (r.kind === "roller" ? r.rollerDiameter : r.objectDiameter);
    const k = (r.axis === "y" ? rotarySteps(r) / r.yStepsPerMm : 360) / surf;
    const sign = r.reverse ? -1 : 1;
    moves = corners.map(([x, y]) => {
      const d = sign * k * (y - b.minY);
      if (r.axis === "a") {
        const [mx] = tm(x, b.minY);
        return `G1 X${mx.toFixed(3)} A${d.toFixed(3)} F${f}`;
      }
      const [mx, my] = tm(x, b.minY + d);
      return `G1 X${mx.toFixed(3)} Y${my.toFixed(3)} F${f}`;
    });
  } else {
    // Trace the loop starting at the point nearest the head, so each side is
    // drawn once and the head finishes exactly where it began (in
    // Current-position mode that point is the job's anchor — no doubled side).
    // with the red dot: the head goes where the dot then lands on the outline (Device Settings ▸ Red dot or crosshair)
    const [ox, oy] = dotFrames(m) ? [m.redDot!.x, m.redDot!.y] : [0, 0];
    const loop = (
      s.frameMode === "outline" && hull && hull.length >= 3
        ? hull
        : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]]
    ).map(([x, y]) => tm(x - ox, y - oy));
    let start = 0;
    if (st?.hasPos) {
      let best = Infinity;
      loop.forEach(([x, y], i) => {
        const d = (x - st.mx) ** 2 + (y - st.my) ** 2;
        if (d < best) {
          best = d;
          start = i;
        }
      });
    }
    const path = loop.map((_, i) => loop[(start + i) % loop.length]);
    path.push(path[0]); // close the loop back to the start point
    moves = path.map(([x, y]) => `G1 X${x.toFixed(3)} Y${y.toFixed(3)} F${f}`);
  }
  // xTool jobs start with G92 X0 Y0 at the head's position, so a frame must
  // use the same origin and return there, or the next job would shift.
  // GRBL lasers (and the virtual laser, a GRBL simulation) may frame with a faint beam (Device Settings ▸ "Frame with the laser on low")
  const end = frameEnd(m, startMode(m), st?.hasPos ? [st.mx, st.my] : null, tm(m.startFrom?.userX ?? 0, m.startFrom?.userY ?? 0) as [number, number]);
  // a frame on the A axis has already turned the object back to where it began
  const back = end ? [`G0 X${end[0].toFixed(3)}${r?.enabled && r.axis === "a" ? "" : ` Y${end[1].toFixed(3)}`}`] : [];
  const sim = simulating(s); // plain GRBL, whatever the laser is
  const laserOn = opts?.laserOff !== true && !!m.frameLowPower && isGrbl(m) && !dotFrames(m);
  const lines =
    capsFor(m).headOrigin && !sim
      ? [...(m.homeFirst ? ["M28"] : []), "G92 X0 Y0", "G90", "M5", ...moves, `G0 X0 Y0 F${f}`]
      : ["G90", ...frameMoves(moves, sim ? { ...m, sMax: 1000 } : m, laserOn), ...back];
  await api.frameJob(s.session, lines.join("\n"));
}

/** Pause, or carry on when paused: by what the laser reports (Hold), else by what was asked last. */
export async function pauseResume() {
  const s = getState();
  const held = s.status?.state === "Hold";
  if (!s.connected || (!s.progress?.running && !held)) return;
  const link = linkCaps(s);
  if (link.controlsOnLaser) return toast(t("Use the button on the laser to pause and carry on."), "info");
  if (link.noPause) return toast(t("LaserDog can't pause this laser. Use Stop."), "error");
  // these only go on from their own button
  if (link.buttonResumes) return held ? toast(t("Press the button on the laser to carry on (lid closed)."), "info") : api.realtime(s.session, 0x21);
  const resume = held || s.paused;
  setState({ paused: !resume });
  if (!resume) sound("pause");
  await api.realtime(s.session, resume ? 0x7e : 0x21);
}

/** Lasers with auto focus on a link that has it (ComMarker COX on USB): the head finds the best height with its sensor. */
export const canAutoFocus = (s = getState()) => linkCaps(s).autoFocus;

export async function focusLaser() {
  const s = getState();
  if (!s.connected || !s.machine) return toast(t("Connect to the device first."), "error");
  setState({ measuring: true });
  try {
    await api.measureHeight(s.session, { x: 0, y: 0 }, placedMachine(s.machine), { kind: "sensor" });
  } catch (e) {
    setState({ measuring: false });
    toast(String(e), "error");
  }
}

export async function stopLaser() {
  stopHoldJog();
  void stopManualFire(getState().session).catch(e => toast(String(e), "error"));
  cancelStart();
  jobStopping();
  setState({ framing: false, dotOn: false, paused: false, series: { kind: "idle" } });
  const s = getState();
  await api.stopJob(s.session).catch((e) => {
    if (getState().connected) toast(t("Stop didn't reach the laser: stop it at the laser. ({e})", { e: String(e) }), "error");
  });
}

/** Manual homing requires a known, stationary controller. An alarm can require homing. */
export function canHome(s = getState()) {
  return !!(s.connected && s.machine && capsFor(s.machine).home && s.machine.motion !== "galvo" &&
    !s.progress?.running && !s.framing && !s.upload && !s.measuring &&
    (s.status?.state === "Idle" || s.status?.state === "Alarm"));
}

function homeOnConnection() {
  const s = getState();
  if (!s.connected || !s.machine || !capsFor(s.machine).home || s.machine.motion === "galvo" ||
      s.progress?.running || s.framing || s.upload || s.measuring ||
      (s.status && s.status.state !== "Idle" && s.status.state !== "Alarm")) return;
  // Ruida's session translates this request to its native Home order.
  return api.sendLine(s.session, "$H").catch((e) => toast(String(e), "error"));
}

export async function home() {
  stopHoldJog();
  const session = getState().session;
  try {
    await stopManualFire(session);
    if (getState().session === session && canHome()) return homeOnConnection();
  } catch (e) { toast(String(e), "error"); }
}

export const FIRE_POWER_MAX = 100;
export function firePower(m: Machine): number {
  const p = m.firePower;
  return typeof p === "number" && Number.isFinite(p) ? Math.min(FIRE_POWER_MAX, Math.max(0.1, p)) : 1;
}

/** Manual pulses are available only on an idle GRBL gantry. */
export function canFire(s = getState()) {
  return !!(s.connected && s.machine && isGrbl(s.machine) && s.machine.motion === "gantry" &&
    s.status?.state === "Idle" && !s.progress?.running && !s.framing && !s.upload && !s.measuring);
}

/** Toggle manual firing. Turning it off remains available even if the device changes state. */
export async function toggleFire() {
  const s = getState();
  if (manualFireActive(s.session)) {
    try { await stopManualFire(s.session); } catch (e) { toast(String(e), "error"); }
    return;
  }
  if (!canFire(s) || !s.machine || !Number.isFinite(s.machine.sMax) || s.machine.sMax <= 0) return;
  const power = Math.max(1, Math.round(s.machine.sMax * firePower(s.machine) / 100));
  try {
    await setManualFire(s.session, power);
  } catch (e) {
    toast(String(e), "error");
  }
}

const OVERRIDE = { speed: { reset: 0x90, up: 0x91, down: 0x92 }, power: { reset: 0x99, up: 0x9a, down: 0x9b } };

/** Change the speed or power of the job that's running (PiLight#163). The layers keep theirs, and the next job starts at
 *  100% (grbl.rs `start`). */
export function overrideJob(what: "speed" | "power", step: "up" | "down" | "reset") {
  const s = getState();
  if (!s.connected || s.framing || !s.progress?.running || !s.status?.overrides) return;
  api.realtime(s.session, OVERRIDE[what][step]).catch((e) => toast(String(e), "error"));
}

function jogLine(m: Machine, moveX: number, moveY: number, feed: number) {
  // design Y is down; machine Y direction depends on origin
  const ySign = m.origin === "rearLeft" || m.origin === "rearRight" ? 1 : -1;
  const xSign = m.origin === "rearRight" ? -1 : 1;
  return `$J=G91 G21 X${(moveX * xSign).toFixed(3)} Y${(moveY * ySign).toFixed(3)} F${feed}`;
}

function prepareJog(session: number, keep: boolean) {
  // GRBL $J inherits the active spindle state. Never issue another M3 on a move.
  return keep ? waitForManualFire(session) : stopManualFire(session);
}

export const canHoldJog = (s = getState()) => !!s.machine && s.connected && !!s.status?.hasPos &&
  !s.progress?.running && !s.framing && !s.upload && !s.measuring && !s.machine.rotary?.enabled &&
  s.machine.motion === "gantry" && isGrbl(s.machine) && !linkCaps(s).noJog &&
  ["Idle", "Jog"].includes(s.status.state);

let endHold: (() => void) | null = null;
export const stopHoldJog = () => endHold?.();

export function startHoldJog(dx: number, dy: number, feed: number, keepFire = false) {
  stopHoldJog();
  const s = getState();
  const { session, machine: m, status: pos } = s;
  if (!m || !pos || !canHoldJog(s) || pos.state !== "Idle" || !(feed > 0) || !Number.isFinite(feed)) return;
  if (Math.abs(dx) + Math.abs(dy) !== 1 || !Number.isInteger(dx) || !Number.isInteger(dy)) return;
  if (!(pos.x >= 0 && pos.x <= m.bedW && pos.y >= 0 && pos.y <= m.bedH)) return;
  const most = dx ? (dx > 0 ? m.bedW - pos.x : pos.x) : (dy > 0 ? m.bedH - pos.y : pos.y);
  // Round down to the controller's precision so rounding cannot accumulate past the edge.
  const mm = Math.floor(chunkMm(feed) * 1000) / 1000;
  if (mm <= 0 || !Number.isFinite(most)) return;
  const line = jogLine(m, dx * mm, dy * mm, feed);
  const budget = Math.floor(most * 1000 + 1e-8) / 1000;
  const lastError = () => {
    const log = getState().console;
    for (let i = log.length - 1; i >= 0; i--) if (log[i].dir === "error") return log[i];
  };
  const before = lastError();
  const lit = keepFire && manualFireActive(session) && canFire(s);
  let plan: HoldPlan = { until: 0, gone: 0 };
  let timer: ReturnType<typeof setInterval> | undefined;
  const cancel = () => {
    if (endHold !== cancel) return;
    endHold = null;
    clearInterval(timer);
    if (plan.gone > 0) void api.realtime(session, 0x85).catch((e) => toast(String(e), "error"));
  };
  endHold = cancel;
  const fail = (error: unknown) => {
    if (endHold !== cancel) return;
    cancel();
    if (lit) void stopManualFire(session).catch((e) => toast(String(e), "error"));
    toast(String(error), "error");
  };
  const tick = () => {
    if (endHold !== cancel) return;
    const now = getState();
    if (now.session !== session || now.machine?.id !== m.id || !canHoldJog(now) ||
        manualFireActive(session) !== lit || lastError() !== before) return cancel();
    const time = performance.now();
    const next = nextChunks(plan, time, feed, budget, mm);
    plan = next.plan;
    for (let i = 0; i < next.n; i++) api.sendLine(session, line).catch(fail);
    // At low clearance even the first chunk may be longer than the remaining travel.
    const tail = Math.floor((budget - plan.gone + 1e-8) * 1000) / 1000;
    if (tail >= 0.001 && tail < mm && plan.until < time + AHEAD_MS) {
      plan.gone = budget;
      api.sendLine(session, jogLine(m, dx * tail, dy * tail, feed)).catch(fail);
    }
  };
  void prepareJog(session, lit).then(() => {
    if (endHold !== cancel) return;
    timer = setInterval(tick, 40);
    tick();
  }).catch((e) => { cancel(); toast(String(e), "error"); });
}

export function jog(dx: number, dy: number, step: number, feed: number, keepFire = false) {
  const s = getState();
  const m = s.machine;
  const pos = s.status;
  if (!s.connected || !m || endHold || s.progress?.running || s.framing || s.upload || s.measuring) return;
  if (![dx, dy, step, feed].every(Number.isFinite) || feed <= 0) return;
  if (!pos?.hasPos || ![pos.x, pos.y].every(Number.isFinite)) {
    return toast(t("Load the head position from the device first."), "error");
  }
  // Head positions use design coordinates (Y down), as do these relative deltas.
  const rawX = pos.x + dx * step;
  const rawY = pos.y + dy * step;
  const targetX = Math.max(0, Math.min(m.bedW, rawX));
  const targetY = Math.max(0, Math.min(m.bedH, rawY));
  const moveX = targetX - pos.x;
  const moveY = targetY - pos.y;
  if (targetX !== rawX || targetY !== rawY) toast(t("The move was limited to the work area."));
  if (Math.abs(moveX) < 1e-6 && Math.abs(moveY) < 1e-6) return;
  const session = s.session;
  const lit = keepFire && manualFireActive(session) && canFire(s) && !m.rotary?.enabled;
  void prepareJog(session, lit).then(() => {
    const now = getState();
    if (now.session !== session || !now.connected || now.progress?.running || now.framing ||
        now.machine !== m || manualFireActive(session) !== lit || (lit && !canFire(now))) return;
    return api.sendLine(session, jogLine(m, moveX, moveY, feed)).catch(async (e) => {
      if (lit) await stopManualFire(session);
      throw e;
    });
  }).catch((e) => toast(String(e), "error"));
}

/** Move the head to an absolute point in the Move pane's displayed work-area coordinates. */
export function moveHeadToPosition(x: number, displayedY: number, keepFire = false) {
  const s = getState();
  const m = s.machine;
  if (!s.connected || !m) return toast(t("Connect to the laser first."), "error");
  if (!capsFor(m).jog || m.rotary?.enabled) return;
  if (!s.status?.hasPos) return toast(t("Load the head position from the device first."), "error");
  if (s.status.state !== "Idle" || s.progress?.running || s.framing || s.upload || s.measuring) {
    return toast(t("Wait until the laser is idle before moving it."), "error");
  }
  if (![x, displayedY].every(Number.isFinite) || x < 0 || displayedY < 0 || x > m.bedW || displayedY > m.bedH) {
    return toast(t("That point is off the work area."), "error");
  }
  const designY = m.bedH - displayedY;
  jog(x - s.status.x, designY - s.status.y, 1, Math.min(m.maxRate || 3000, 6000), keepFire);
}

/** Move the laser head (beam off) over a point of the selection: (fx, fy) = 0 / 0.5 / 1 across and down its box.
 *  A relative jog from where the head says it is, so it doesn't matter whether the laser reports machine or work
 *  coordinates. GRBL lasers with a moving head only. */
export function moveLaserToSelection(fx: number, fy: number) {
  const s = getState();
  const m = s.machine;
  const b = unionBox(s.doc.items.filter((i) => s.selection.includes(i.id)));
  if (!m || !b) return;
  if (!s.connected || !s.status?.hasPos) return toast(t("Connect to the laser first, so LaserDog knows where the head is."), "error");
  const tx = b.minX + fx * (b.maxX - b.minX), ty = b.minY + fy * (b.maxY - b.minY);
  if (tx < 0 || ty < 0 || tx > m.bedW || ty > m.bedH) return toast(t("That point is off the work area."), "error");
  jog(tx - s.status.x, ty - s.status.y, 1, Math.min(m.maxRate || 3000, 6000));
}

/** One rotary jog: turn the object so its surface moves `surface` mm in design Y (+ = down the design),
 * with the same surface → rotation scale as jobs. `feed` is the speed on the surface, mm/min. */
export function rotaryLine(surface: number, feed: number) {
  const m = getState().machine!;
  const r = m.rotary;
  const turn = Math.PI * (r.kind === "roller" ? r.rollerDiameter : r.objectDiameter);
  const k = (r.axis === "y" ? rotarySteps(r) / Math.max(r.yStepsPerMm, 1e-9) : 360) / Math.max(turn, 1e-9);
  let d = (r.reverse ? -1 : 1) * k * surface;
  // design Y is down; on the Y port the machine Y direction depends on the origin (as jog)
  if (r.axis === "y" && m.origin !== "rearLeft" && m.origin !== "rearRight") d = -d;
  // never faster than the machine allows (A: degrees/min, capped at 20 turns a minute)
  const f = Math.max(1, Math.round(Math.min(r.axis === "y" ? m.maxRate : 7200, feed * k)));
  return `$J=G91 G21 ${r.axis === "y" ? "Y" : "A"}${d.toFixed(3)} F${f}`;
}

/** Move pane, rotary on: turn the object by `step` mm of its surface (dir −1 = ▲, +1 = ▼). */
export function rotaryJog(dir: 1 | -1, step: number, feed: number) {
  const s = getState();
  if (!s.machine || !s.connected) return toast(t("Connect to the device first."), "error");
  api.sendLine(getState().session, rotaryLine(dir * step, feed)).catch((e) => toast(String(e), "error"));
}

/** Rotary test: turn the object once round (its circumference on the surface), then back to where it was.
 * A correct setup brings a mark on the object right round to where it started. */
export function rotaryTest() {
  const s = getState();
  if (!s.machine || !s.connected) return toast(t("Connect to the device first."), "error");
  // galvo cards turn the motor by steps: one turn of the roller / chuck, then back
  if (s.machine.motion === "galvo") {
    const per = rotarySteps(s.machine.rotary);
    const steps = per * (s.machine.rotary.reverse ? -1 : 1);
    (async () => {
      await api.rotaryTurn(s.session, steps, per);
      await api.rotaryTurn(s.session, -steps, per);
    })().catch((e) => toast(String(e), "error"));
    return;
  }
  const circ = Math.PI * s.machine.rotary.objectDiameter;
  // about 3 s each way
  const feed = (circ / 3) * 60;
  (async () => {
    await api.sendLine(s.session, rotaryLine(circ, feed));
    await api.sendLine(s.session, rotaryLine(-circ, feed));
  })().catch((e) => toast(String(e), "error"));
}

/** This laser can measure the material (its driver's capabilities, src/lib/caps.ts). */
export const canMeasureHeight = (s = getState()) => capsFor(s.machine).measure !== "none";

/** Lasers that set their own focus height from the material height. */
export const setsOwnFocus = (s = getState()) => capsFor(s.machine).ownFocus;

export function setMaterialHeight(h: number, how: "measured" | "typed" = "typed") {
  const v = Math.max(0, Math.round(h * 10) / 10);
  const m = getState().machine;
  const heightSet = m ? { machineId: m.id, how, at: Date.now() } : null;
  setState({ materialHeight: v, heightSet, heightOk: true });
  try {
    localStorage.setItem("pilight.materialHeight", String(v));
    localStorage.setItem("pilight.materialHeightSet", JSON.stringify(heightSet));
  } catch {
    /* not saved; fine */
  }
}

/** "5 minutes ago", "today at 10:42", "on Dec 4". */
function whenSaid(at: number): string {
  const min = Math.round((Date.now() - at) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return t("{min} minute{s} ago", { min: String(min), s: String(min === 1 ? "" : "s") });
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === new Date().toDateString()) return t("today at {time}", { time: String(time) });
  return `on ${d.toLocaleDateString([], { month: "short", day: "numeric" })} at ${time}`;
}

/** Lasers whose jobs focus from a red-dot material height (the xTool X1): before Start, make sure the height is the material's.
 *  None for this laser yet: measure or type it first. Not measured or typed since the last Start: ask whether
 *  it's still the material on the laser (the user, 2026-12-06: the X1's first Start went with an old height). */
async function heightReady(): Promise<boolean> {
  const s = getState();
  // lasers that measure with the red dot at a point (the X1): their jobs set the head's focus from the number
  // (the user, 2026-12-06: X1 only; the P-series and the xTool galvos don't ask)
  const fromHeight = capsFor(s.machine).measure === "atPoint";
  if (!s.machine || s.connKind === "virtual" || !setsOwnFocus(s) || !fromHeight || s.heightOk) return true;
  const set = s.heightSet?.machineId === s.machine.id ? s.heightSet : null;
  const measure = canMeasureHeight(s);
  if (!set) {
    await message(
      t("LaserDog doesn't know how thick the material is yet, and this laser focuses for it.\n\n{v}, then press Start again.", { v: String(measure ? t("Press Measure in the Job pane to measure it, or type its height there") : t("Type its height in the Job pane")) }),
      { title: t("Material height"), kind: "warning" },
    );
    return false;
  }
  return ask(
    t("The material height is {materialHeight}, {how} {v}.\n\nIs that the material on the laser now? If not, cancel and {v2} in the Job pane.", { materialHeight: String(fmtLen(s.materialHeight, s.units)), how: String(set.how), v: String(whenSaid(set.at)), v2: String(measure ? t("measure it again") : t("type its height")) }),
    { title: t("Material height"), kind: "info", okLabel: t("Start"), cancelLabel: t("Cancel") },
  );
}

/** Show the material-height target so it can be placed (then "Measure here" measures). */
export function startHeightPick() {
  const s = getState();
  if (!s.machine || !s.connected || !linkCaps(s).tools) return toast(t("Connect to the laser over the network first."), "error");
  // a galvo (F2 Ultra) measures at the field's center: no target to place
  if (capsFor(s.machine).measure === "center") return void measureMaterial();
  setState({ heightPicking: true, markPicking: 0 });
}

export const cancelHeightPick = () => setState({ heightPicking: false });

/** Measure the material height with the laser's red dot, at the target on the canvas. */
export async function measureMaterial() {
  const s = getState();
  if (!s.machine || !s.connected || !linkCaps(s).tools) return toast(t("Connect to the laser over the network first."), "error");
  setState({ measuring: true });
  try {
    const m = s.machine;
    const how = measureHow(capsFor(m));
    if (!how) {
      setState({ measuring: false, heightPicking: false });
      return toast(t("LaserDog hasn't been set up to measure with this model yet — type the material height instead."), "error");
    }
    // the F2 Ultra measures at the field's center (its own auto-focus); the X1 with its red dot and the P-series
    // with its distance sensor at the target
    const center = { x: m.bedW / 2, y: m.bedH / 2 };
    await api.measureHeight(s.session, how.kind === "center" ? center : (s.heightTarget ?? center), placedMachine(m), how);
  } catch (e) {
    setState({ measuring: false, heightPicking: false });
    toast(String(e), "error");
  }
}
