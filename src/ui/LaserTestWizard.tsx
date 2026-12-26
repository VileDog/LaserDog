// Laser test (Help ▸ Test My Laser…): one short checklist (connect, frame, run, pause, stop), then a report. Either
// PiLight runs the laser, and its connection log (Rust connlog.rs) goes with the report; or another app does (LightBurn,
// xTool Studio…) and PiLight records what it and the laser say to each other (`laserlink::recorder`), so PiLight can
// learn it. What can be recorded, and how, is in lib/laserTest.ts. Nothing moves or fires unless the user presses a
// button here or in their app.
import { t as tr } from "../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { downloadDir, join } from "@tauri-apps/api/path";
import { api } from "../lib/api";
import { linkOf } from "../lib/connKinds";
import { connectLaser, disconnectLaser, frameJob, pauseResume, setJobsHere, startJob, stopLaser } from "../lib/actions";
import { rectPath } from "../lib/geom";
import { addPage, getState, makeLayer, newId, removePage, setState, switchPage, commit, useStore } from "../lib/store";
import type { Doc, Machine, VectorItem } from "../lib/types";
import { makerAppFor } from "../lib/laserCatalog";
import { capsFor } from "../lib/caps";
import { appFor, cantRecord, leastBytes, startArgs, pressFor, stepsFor, targetOf, targetsFound, wayFor, type Os, type Target } from "../lib/laserTest";
import { Num } from "./fields";

const OS: Os = typeof navigator === "undefined" || /Mac/.test(navigator.platform) ? "mac" : /Win/.test(navigator.platform) ? "windows" : "linux";
const APPS = ["LightBurn", "xTool Studio", "Another app"];
const KIND: Record<Target["kind"], string> = { serial: "USB", grbl: "Network", ruida: "Network", xtool: "xTool", network: "Network", usb: tr("USB galvo") };

type Answer = "worked" | "failed" | "skipped";
interface Result { answer: Answer; comment: string; bytes: number; seen: string[] }
type Rec = Awaited<ReturnType<typeof api.recorderStatus>>;
type Page = "who" | "laser" | "ready" | "steps" | "send";

const size = (n: number) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const isNetwork = (m: Machine) => linkOf(m) !== "usb" && m.connKind !== "serial" && m.connKind !== "usb-galvo";

/** A 20 mm square, filled so it takes long enough to pause: an outline is over in a second or two. */
function squareDoc(m: Machine, power: number): Doc {
  const galvo = m.motion === "galvo";
  const speed = galvo ? 200 : Math.min(100, m.maxRate > 0 ? m.maxRate / 60 : 100);
  const layer = makeLayer(0, { name: "Test square", mode: "fill", powerMax: power, speed, interval: galvo ? 0.1 : 0.2, airAssist: false });
  const item: VectorItem = { kind: "vector", id: newId(), layerId: layer.id, name: "Test square", paths: [rectPath(m.bedW / 2 - 10, m.bedH / 2 - 10, 20, 20)] };
  return { layers: [layer], items: [item] };
}

export function LaserTestWizard() {
  const t = useStore((s) => s.laserTest);
  return t ? <Wizard key={t.machine?.id ?? ""} machine={t.machine} runBy={t.runBy} /> : null;
}

interface State {
  page: Page; busy: string; error: string;
  by: "pilight" | "app";
  found: Target[] | null; target: Target | null; typed: boolean; kind: Target["kind"]; address: string; listen: boolean;
  app: string; other: string; model: string;
  at: number; results: (Result | undefined)[]; seen: string[]; from: number; rec: Rec | null;
  quiet: boolean; failing: boolean; stopping: boolean; leaving: boolean; comment: string; power: number;
  text: string; job: string; note: string; contact: string; saved: boolean; issue: string; posting: boolean;
}

function Wizard({ machine, runBy }: { machine: Machine | null; runBy?: "pilight" }) {
  const [known] = useState(() => machine && targetOf(machine)); // one object: compared with the picked one
  const [s, put] = useState<State>(() => ({
    page: "who", busy: "", error: "", by: "app",
    found: null, target: known, typed: false, kind: "grbl", address: "", listen: false,
    app: machine ? (APPS.includes(makerAppFor(machine)) ? makerAppFor(machine) : "Another app") : "LightBurn",
    other: machine && !APPS.includes(makerAppFor(machine)) ? makerAppFor(machine) : "", model: machine?.name ?? "",
    at: 0, results: [], seen: [], from: 0, rec: null,
    quiet: false, failing: false, stopping: false, leaving: false, comment: "", power: 10,
    text: "", job: "", note: "", contact: "", saved: false, issue: "", posting: false,
  }));
  // async work reads the newest state, not the one it started with
  const now = useRef(s);
  const set = (p: Partial<State>) => { now.current = { ...now.current, ...p }; put(now.current); };
  const connected = useStore((x) => x.connected);
  const progress = useStore((x) => x.progress);
  const toastMsg = useStore((x) => x.toast);
  const consoleMsgs = useStore((x) => x.console);
  const address = useStore((x) => x.address);
  const [canSend, setCanSend] = useState(false);
  useEffect(() => { api.canSendReports().then(setCanSend).catch(() => {}); }, []);

  const mine = s.by === "pilight";
  const steps = stepsFor(machine, mine);
  const target: Target | null = s.typed ? { kind: s.kind, name: "", address: s.address.trim(), baud: 0 } : s.target;
  const app = s.app === "Another app" ? s.other.trim() || tr("your laser app") : s.app;
  const way = target ? wayFor(target, s.listen) : "bridge";
  const no = target && cantRecord(target, OS);
  const caps = capsFor(machine);
  // said before anything is run: the laser in PiLight can't be recorded with another app (unless it keeps its last job)
  const knownNo = known && !caps.lastJob ? cantRecord(known, OS) : null;
  const running = !!progress?.running;
  // PiLight's own test: the laser did something in this step (Frame / Start here, or from the main window)
  const did = useRef(false);
  const framing = useStore((x) => x.framing);

  const run = async (busy: string, f: () => unknown) => {
    set({ busy, error: "" });
    try { await f(); } catch (e) { set({ error: String(e) }); }
    set({ busy: "" });
  };
  const mark = (text: string) => api.connlogMark(text).catch(() => {});
  const see = (text: string) => { mark(`seen: ${text}`); set({ seen: [...now.current.seen, text] }); };

  // ---- PiLight runs the laser: what it shows belongs to the step it happened in
  const watching = mine && s.page === "steps";
  useEffect(() => { if (watching && toastMsg) see(`${toastMsg.kind === "error" ? "error" : "message"} shown: ${toastMsg.text}`); }, [toastMsg]);
  const read = useRef(0);
  const stopped = useRef(false); // Stop was pressed: a GRBL laser then says ALARM:3 (reset while moving), which isn't a fault
  useEffect(() => {
    const fresh = consoleMsgs.slice(read.current);
    read.current = consoleMsgs.length;
    if (watching) for (const c of fresh) if (c.dir === "error" && !(stopped.current && /^ALARM:3\b/.test(c.text))) see(`console error: ${c.text}`);
  }, [consoleMsgs]);

  // ---- no homing: the laser doesn't know where its head is, so the square goes where the head is
  const homes = useStore((x) => !!x.machine?.homeOnConnect); // set from the laser's own $22 on connecting
  const noHome = mine && caps.grblCommands && machine?.motion === "gantry" && !homes;
  useEffect(() => { setJobsHere(noHome); return () => setJobsHere(false); }, [noHome]);

  useEffect(() => { if (watching && (running || framing)) did.current = true; }, [watching, running, framing, s.at]);

  // ---- the test square, on a page of its own
  const page = useRef<{ test: string; back: string } | null>(null);
  const showSquare = () => {
    const doc = squareDoc(machine!, now.current.power);
    if (!page.current) {
      const back = getState().pageId;
      addPage("Laser test", doc);
      page.current = { test: getState().pageId, back };
    } else {
      if (getState().pageId !== page.current.test) switchPage(page.current.test);
      commit(doc, { selection: [] });
    }
  };
  const dropSquare = () => {
    const p = page.current;
    page.current = null;
    if (!p) return;
    if (getState().pages.some((x) => x.id === p.back)) switchPage(p.back);
    removePage(p.test);
  };
  const setPower = (power: number) => { set({ power }); if (page.current) showSquare(); };

  // ---- recording
  useEffect(() => {
    if (mine || s.page !== "steps") return;
    const t = setInterval(() => {
      if (now.current.busy) return;
      api.recorderStatus().then((rec) => set({ rec, quiet: now.current.quiet && rec.bytes - now.current.from < leastBytes(now.current.typed ? now.current.kind : now.current.target?.kind ?? "network") })).catch(() => {});
    }, 700);
    return () => clearInterval(t);
  }, [mine, s.page]);
  const letGo = async () => {
    const r = await api.recorderStatus().catch(() => null);
    if (r?.recording) await api.recorderStop().catch(() => {});
    await api.recorderClear().catch(() => {});
  };
  useEffect(() => () => { void letGo(); api.connlogEnd().catch(() => {}); }, []);

  const find = () => run("find", async () => {
    set({ found: null, target: null });
    const none = () => [];
    const [usb, net, cards] = await Promise.all([api.findLasers().catch(none), api.findNetworkLasers().then((n) => n.lasers).catch(none), api.findUsbLasers().catch(none)]);
    const found = targetsFound(usb, net, cards);
    const only = found.length === 1 && !now.current.typed ? found[0] : null;
    set({ found, ...(only && { target: only, app: appFor(only.kind, now.current.app) }) });
  });

  const choose = (by: State["by"]) => {
    set({ by, error: "" });
    if (by === "pilight") return set({ page: "ready" });
    if (now.current.target) return set({ page: "laser" });
    set({ page: "laser" });
    void find();
  };
  useEffect(() => { if (runBy && machine) choose(runBy); }, []);

  const begin = async (at: number) => {
    const st = steps[at];
    did.current = false;
    const p: Partial<State> = { at, quiet: false, failing: false, stopping: false, comment: "", seen: [], page: "steps" };
    if (mine) {
      mark(`=== Step ${at + 1}: ${st.title} ===`);
      if (st.id !== "connect") showSquare();
    } else {
      const rec = await api.recorderStatus();
      Object.assign(p, { rec, from: rec.bytes });
      await api.recorderMark(`${at + 1}. ${st.mark}`);
    }
    set(p);
  };

  const start = () => run(mine ? "Starting…" : tr("Starting the recording…"), async () => {
    set({ results: [], saved: false, issue: "", text: "", job: "" });
    if (mine) {
      const m = machine!;
      if (getState().machine?.id !== m.id) setState({ machine: m, connKind: m.connKind ?? "virtual", address: m.address ?? "" });
      const l = getState();
      await api.recorderClear().catch(() => {});
      await api.connlogBegin(m, l.connKind, l.address);
    } else {
      // only one program can hold the laser
      if (getState().connected && !(await disconnectLaser())) return;
      const a = startArgs(target!, s.listen);
      await api.recorderStart(a.host, a.ports, a.way, a.baud);
    }
    await begin(0);
  });

  const finish = async () => {
    if (mine) dropSquare();
    else { await api.recorderStop(); set({ text: await api.recorderText() }); }
    set({ page: "send" });
  };

  const answer = (a: Answer, anyway = false) => run("", async () => {
    const { at, from, results, seen, comment } = now.current;
    const had = results[at];
    let bytes = 0;
    if (mine) {
      if (a === "worked" && pressFor(steps[at].id) && !did.current && had?.answer !== "worked") return set({ quiet: true });
      mark(`answer for ${steps[at].title}: ${a}${comment ? ` (${comment})` : ""}`);
      // a frame still tracing (galvos go on until stopped) ends with its step; a skipped or failed run too
      // (not a laser that already stands still: on GRBL a Stop is a reset)
      const l = getState();
      if (l.progress?.running || l.framing || (steps[at].id === "frame" && l.status?.state !== "Idle")) await stopLaser().catch(() => {});
    } else {
      const rec = await api.recorderStatus();
      bytes = Math.max(0, rec.bytes - from) + (had?.bytes ?? 0); // a step gone back to keeps what it had
      if (a === "worked" && bytes < leastBytes(target!.kind) && !anyway) return set({ rec, quiet: true });
    }
    const next = [...results];
    next[at] = { answer: a, comment: comment.trim(), bytes, seen: [...(had?.seen ?? []), ...seen] };
    set({ results: next });
    if (at + 1 < steps.length) return begin(at + 1);
    set({ busy: "Finishing…" });
    await finish();
  });

  /** End early: with nothing recorded there's nothing to keep, so back to Get ready. */
  const endEarly = () => run("Stopping…", async () => {
    const { at, from, results, leaving, seen } = now.current;
    if (mine && getState().progress?.running) await stopLaser().catch(() => {});
    if (leaving) return close();
    set({ stopping: false, failing: false, quiet: false });
    const rec = mine ? null : await api.recorderStatus();
    if (mine ? !results.length : !rec!.bytes) {
      if (mine) dropSquare(); else await letGo();
      return set({ page: "ready", rec: null, results: [] });
    }
    const had = results[at], next = [...results];
    const bytes = (rec ? Math.max(0, rec.bytes - from) : 0) + (had?.bytes ?? 0);
    next[at] = { answer: had?.answer ?? "skipped", comment: had?.comment || tr("The test was stopped in this step."), bytes, seen: [...(had?.seen ?? []), ...seen] };
    set({ results: next });
    await finish();
  });
  const askStop = (leaving = false) => {
    if (s.page === "steps" && (mine ? running || (!leaving && s.results.length) : s.rec?.bytes)) return set({ stopping: true, leaving });
    // a recording nobody sent or saved: ask once
    if (leaving && s.page === "send" && s.text && !s.saved && !s.issue && !s.leaving)
      return set({ leaving: true, error: tr("This recording isn't sent or saved yet. Press ✕ again to throw it away.") });
    if (leaving) return close();
    void endEarly();
  };
  const close = () => { dropSquare(); setState({ laserTest: null }); };

  /** newer xTools keep the last job they ran: ask for a copy, where the app itself can't be recorded */
  const fetchJob = () => run("Fetching…", async () => {
    if (getState().connected && !(await disconnectLaser())) return;
    const job = await api.makerJobFetch(machine!.address ?? "", machine!.id);
    set({ job, page: "send" });
  });

  const report = () => ({
    kind: "laser-test",
    // the laser picked in PiLight, unless another one was chosen or typed for the recording
    laser: machine && (mine || s.model === machine.name)
      ? { name: machine.name, maker: machine.maker, model: machine.model, kind: machine.kind, motion: machine.motion, controller: machine.controller, family: machine.family, watts: machine.watts, bed: [machine.bedW, machine.bedH] }
      : { name: s.model.trim(), controller: target ? { serial: "grbl", grbl: "grbl", ruida: "ruida", xtool: "xtool", network: "unknown", usb: "unknown" }[target.kind] : "unknown" },
    app: mine ? undefined : app,
    connection: mine
      ? { kind: getState().connKind, link: linkOf({ ...machine!, connKind: getState().connKind, address }) }
      : { kind: target?.kind === "serial" ? "USB" : "Network", link: `${target?.kind === "serial" ? "USB" : "Network"}, ${s.job ? "last job" : way}` },
    steps: s.job
      ? [{ id: "job", title: tr("Last job"), answer: "worked", seen: [s.job] }]
      : steps.map((x, i) => {
          const r = s.results[i];
          return { id: x.id, title: x.title, answer: r?.answer ?? "skipped", comment: r?.comment, seen: mine ? r?.seen ?? [] : [r?.bytes ? `${size(r.bytes)} recorded` : "nothing recorded"] };
        }),
    settings: mine ? { power: s.power, speed: squareDoc(machine!, s.power).layers[0].speed } : undefined,
    recorded: !mine && !s.job,
    jobFetched: !!s.job,
    contact: s.contact.trim() || undefined,
    note: s.note.trim() || undefined,
    made: new Date().toISOString(),
  });
  const saveReport = () => run("", async () => {
    const name = `PiLight laser test - ${s.model || "laser"}.zip`.replace(/[\\/:*?"<>|]/g, "-");
    const dir = await downloadDir().catch(() => "");
    const path = await save({ defaultPath: dir ? await join(dir, name) : name, filters: [{ name: "Zip", extensions: ["zip"] }] });
    if (!path) return;
    await api.saveTestReport(path, report());
    set({ saved: true });
    api.revealFile(path).catch(() => {});
  });
  const sendReport = () => run("Sending…", async () => { set({ posting: false }); set({ issue: await api.sendTestReport(report()) }); });

  // ------------------------------------------------------------------ words
  const listen = s.rec?.listen;
  const port = listen && listen !== 23 && target?.kind !== "ruida" ? listen : null;
  const there = <><code>127.0.0.1</code>{port && <>{tr(", port")}{" "}<code>{port}</code></>}</>;
  const quietHint = way === "bridge" && target?.kind === "serial"
    ? <>{tr("In")}{" "}{app}{tr(", check that you picked the new laser at")}{" "}{there}{tr(". Your usual one goes straight to the USB cable, where LaserDog can't see it.")}</>
    : way === "bridge"
    ? <>{tr("Check that the laser's address in")}{" "}{app}{" "}{tr("is")}{" "}{there}.</>
    : <>{tr("Quit")}{" "}{app}{" "}{tr("completely and open it again, then connect.")}</>;
  const putBack = !mine && !s.job && way === "bridge" && target && (
    <div className="lt-box"><p><b>{tr("Put")}{" "}{app}{" "}{tr("back:")}</b> {target.kind === "serial"
      ? tr("go back to your usual laser. You can delete the 127.0.0.1 one.")
      : <>{tr("change the laser's address back to")}{" "}<code>{target.address}</code>.</>}</p></div>
  );
  const button = caps.buttonStart && machine?.motion !== "galvo" && <p className="muted-text">{tr("This laser waits for you to press its own button.")}</p>;
  const st = steps[s.at];

  const act = (label: string, f: () => unknown) => run(label, async () => { stopped.current = false; mark(`pressed ${label}`); did.current = true; set({ quiet: false }); await f(); });
  const startBtn = <button className="btn" disabled={!connected || !!s.busy || running} onClick={() => act("Start", startJob)}>{tr("Start")}</button>;
  const stopBtn = <button className="btn" disabled={!connected} onClick={() => { mark("pressed Stop"); stopped.current = true; void stopLaser(); }}>{tr("Stop")}</button>;
  const fresh = noHome ? tr("Move the scrap, or the head, so a fresh spot is under the head. Keep the same room around it. Press Start.") : tr("Move the scrap to a fresh spot and press Start.");
  const ours = () => {
    const m = machine!;
    switch (st.id) {
      case "connect":
        return (
          <>
            <p>{tr("Switch the laser on, and quit any other app that uses it. Then press Connect.")}</p>
            {isNetwork({ ...m, address }) && (
              <label className="field"><span className="field-label">{tr("IP address")}</span>
                <input className="wide" value={address} disabled={connected} placeholder="192.168.1.50" onChange={(e) => setState({ address: e.target.value })} /></label>
            )}
            {caps.buttonStart && <p className="muted-text">{tr("The first time, the laser may ask for a button press. Answer it straight away.")}</p>}
            <div className="row">
              <button className="btn" disabled={!!s.busy || connected} onClick={() => act("Connect", connectLaser)}>{s.busy === "Connect" ? tr("Connecting…") : tr("Connect")}</button>
              <span className={connected ? "ok" : "muted-text"}>{connected ? tr("Connected") : tr("Not connected")}</span>
            </div>
          </>
        );
      case "frame":
        if (caps.noFrame) return <p>{tr("LaserDog can't frame on this laser yet. Press")}{" "}<b>{tr("Skip")}</b>.</p>;
        return (
          <>
            {noHome ? <p>{tr("This laser doesn't home, so the square goes where the head is. Put the head over the scrap, with")}{" "}<b>{tr("at least 30 mm free behind it and to its right")}</b>{tr(", and 5 mm to its left. That's the square's front-left corner. Frame traces round it without burning.")}</p>
              : <p>{tr("The square is in the middle of the work area. Frame traces round it without burning.")}</p>}
            {button}
            <div className="row"><button className="btn" disabled={!connected || !!s.busy} onClick={() => act("Frame", () => frameJob())}>{tr("Frame")}</button>{stopBtn}</div>
          </>
        );
      case "run":
        return (
          <>
            <p>{noHome ? tr("With scrap under the framed spot") : tr("With scrap in the middle of the bed")}{" "}{tr("and the laser in focus, press Start and let the square finish.")}</p>
            {machine?.motion !== "galvo" && <p className="muted-text">{tr("The laser fills the square line by line and moves only a little each time, so it can look as if it stays on one line. It usually takes about a minute.")}</p>}
            <div className="lt-power"><Num label={tr("Power")} unit="%" value={s.power} min={1} max={50} step={1} onChange={setPower} hint={tr("Start low. Raise it if nothing marks")} /></div>
            {button}
            <div className="row">{startBtn}{stopBtn}{running && <span className="muted-text">{tr("Running…")}</span>}</div>
          </>
        );
      case "pause":
        return (
          <>
            <ol className="lt-list"><li>{fresh}</li><li>{tr("About halfway, press Pause. Wait 5 seconds.")}</li><li>{tr("Press Resume and let it finish.")}</li></ol>
            {button}
            <div className="row">{startBtn}<button className="btn" disabled={!connected || !running} onClick={() => { mark("pressed Pause / Resume"); void pauseResume(); }}>{tr("Pause / Resume")}</button>{stopBtn}</div>
          </>
        );
      case "stop":
        return (
          <>
            <ol className="lt-list"><li>{fresh}</li><li>{tr("About halfway, press Stop.")}</li><li>{tr("Wait until the laser is still.")}</li></ol>
            {button}
            <div className="row">{startBtn}{stopBtn}</div>
          </>
        );
    }
  };
  const theirs = () => {
    const x = target?.kind === "xtool"; // Studio prepares the job; the laser's own button runs it
    const again = x ? <>{tr("Move to a fresh spot and send the square again.")}</> : <>{tr("Move to a fresh spot and press")}{" "}<b>{tr("Start")}</b>{" "}{tr("again.")}</>;
    switch (st.id) {
      case "connect":
        return way !== "bridge" ? <><p>{tr("LaserDog only listens here:")}{" "}{app}{" "}{tr("connects to the laser.")}</p><ol className="lt-list"><li>{tr("Open")}{" "}{app}.</li><li>{tr("In")}{" "}{app}{tr(", connect to your laser as you always do. Wait until it's ready.")}</li></ol></>
          : target?.kind === "serial" ? (
            <><p>{tr("Your laser stays on its USB cable.")}{" "}{app}{" "}{tr("reaches it through LaserDog, so add it as a")}{" "}<b>{tr("new")}</b>{" "}{tr("network laser. Don't change or delete your usual one.")}</p>
            <ol className="lt-list"><li>{tr("Open")}{" "}{app}.</li>
              {app === "LightBurn"
                ? <><li>{tr("Choose")}{" "}<b>{tr("Devices")}</b> ▸ <b>{tr("Create Manually")}</b> ▸ <b>GRBL</b> ▸ <b>{tr("Ethernet/TCP")}</b>.</li><li>{tr("Address:")}{" "}{there}{tr(". Give it the same work area and origin as your usual laser.")}</li></>
                : <li>{tr("Add your laser as a")}{" "}<b>{tr("GRBL network")}</b>{" "}{tr("laser at")}{" "}{there}.</li>}
              <li>{tr("Pick the new laser from the list in")}{" "}{app}{tr(", not your usual one. Wait until it's ready.")}</li></ol></>
          ) : <ol className="lt-list"><li>{tr("Open")}{" "}{app}{tr(", and your laser's device settings.")}</li><li>{tr("Change its address to")}{" "}{there}.</li><li>{tr("Connect and wait until it's ready.")}</li></ol>;
      case "frame":
        return x ? <p>{tr("If")}{" "}{app}{" "}{tr("has a")}{" "}<b>{tr("Frame")}</b>{" "}{tr("button for your laser, frame the 20 mm square over the scrap. If not, press")}{" "}<b>{tr("Skip")}</b>.</p>
          : <p>{tr("With the 20 mm square over the scrap, press")}{" "}<b>{tr("Frame")}</b> in {app}{tr(". Wait until the laser stops moving.")}</p>;
      case "run":
        return x ? <p>{tr("Send the square from")}{" "}{app}{tr(", start it as you always do, and let it finish.")}</p> : <p>{tr("Press")}{" "}<b>{tr("Start")}</b> in {app}{" "}{tr("and let the square finish.")}</p>;
      case "pause":
        return <ol className="lt-list"><li>{again}</li><li>{tr("About halfway,")}{" "}{x ? <><b>pause</b>{" "}{tr("it as you always do")}</> : <>{tr("press")}{" "}<b>{tr("Pause")}</b></>}{tr(". Wait 5 seconds.")}</li><li>{x ? <><b>{tr("Resume")}</b>{" "}{tr("it")}</> : <>{tr("Press")}{" "}<b>{tr("Resume")}</b></>}{" "}{tr("and let it finish.")}</li></ol>;
      case "stop":
        return <ol className="lt-list"><li>{again}</li><li>{tr("About halfway,")}{" "}{x ? <><b>stop</b>{" "}{tr("it as you always do")}</> : <>{tr("press")}{" "}<b>{tr("Stop")}</b></>}.</li><li>{tr("Wait until the laser is still.")}</li></ol>;
    }
  };

  // ------------------------------------------------------------------ pages: [body, buttons]
  const doneText = s.at + 1 < steps.length ? tr("Done, next step") : "Done, finish";
  const bytes = (s.rec?.bytes ?? 0) - s.from;
  const laserReady = !!target && !no && !!s.model.trim() && (!s.typed || /^\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(target.address)) && (s.app !== "Another app" || !!s.other.trim());
  const gap = <span className="spacer" />;
  const pages: Record<Page, () => [JSX.Element, JSX.Element | null]> = {
    who: () => [
      <>
        <p className="wiz-lead">{tr("What should run the laser?")}</p>
        <div className="wiz-paths">
          <button className="wiz-path" disabled={!machine} onClick={() => choose("pilight")}>
            <b>LaserDog</b><span>{machine ? tr("Try {name} with LaserDog, step by step.", { name: String(machine.name) }) : tr("Add your laser to LaserDog first to try this.")}</span>
          </button>
          <button className="wiz-path" onClick={() => choose("app")}>
            <b>{tr("Another app")}</b><span>{tr("If LaserDog doesn't work right with a laser, use the app that does: LightBurn, xTool Studio or another. You pick the laser next. LaserDog records what it says to the laser and learns from it.")}</span>
          </button>
        </div>
        {knownNo && machine && <div className="lt-box"><p><b>{tr("Another app can't be recorded with")}{" "}{machine.name}</b></p><p>{knownNo[1]}</p></div>}
        <p className="muted-text">{tr("Both take up to five short steps: connect, frame, run, pause and stop a 20 mm square. Then you can send the result to PiLight's developer.")}</p>
      </>, null],
    laser: () => [
      <>
        <p className="wiz-lead">{tr("Which laser?")}</p>
        {known && s.target === known
          ? <div className="wiz-found lt-still"><b>{known.name}</b><span className="muted-text">{KIND[known.kind]}{known.address && known.address !== "usb" ? ` · ${known.address}` : ""}</span></div>
          : s.found === null ? <p className="muted-text" role="status">{tr("Looking for lasers on USB and your network…")}</p>
          : <>
              {s.found.map((f, i) => (
                <button key={i} className={`wiz-found${!s.typed && s.target === f ? " on" : ""}`} aria-pressed={!s.typed && s.target === f}
                  onClick={() => set({ target: f, typed: false, listen: false, app: appFor(f.kind, s.app) })}>
                  <b>{f.name || tr("Laser")}</b><span className="muted-text">{KIND[f.kind]}{f.address && f.address !== "usb" ? ` · ${f.address}` : ""}</span>
                </button>
              ))}
              <button className={`wiz-found${s.typed ? " on" : ""}`} aria-pressed={s.typed} onClick={() => set({ typed: true, target: null, listen: false })}>
                <b>{s.found.length ? tr("It isn't listed") : tr("Type its address")}</b><span className="muted-text">{tr("For a laser on your network")}</span>
              </button>
              {!s.found.length && <p className="muted-text">{tr("No laser found. Check it's on and plugged in, and that no other app is connected to it.")}</p>}
            </>}
        {!(s.found === null && !s.target) && <button className="link-btn lt-left" onClick={() => { if (known && s.target === known) set({ model: "" }); void find(); }}>{known && s.target === known ? tr("It's another laser") : tr("Look again")}</button>}
        {s.typed && (
          <div className="grid2">
            <label className="field"><span className="field-label">{tr("Its controller")}</span>
              <select value={s.kind} onChange={(e) => set({ kind: e.target.value as Target["kind"], app: appFor(e.target.value as Target["kind"], s.app) })}>
                <option value="grbl">{tr("GRBL (most diode lasers)")}</option><option value="ruida">{tr("Ruida (most CO2 lasers)")}</option><option value="xtool">xTool</option><option value="network">{tr("Something else, or not sure")}</option>
              </select></label>
            <label className="field"><span className="field-label">{tr("Its IP address")}</span><input value={s.address} placeholder="192.168.1.50" spellCheck={false} onChange={(e) => set({ address: e.target.value })} /></label>
          </div>
        )}
        {target && no && <div className="lt-box"><p><b>{no[0]}</b></p><p>{no[1]}</p></div>}
        {target && no && caps.lastJob && s.target === known && (
          <>
            <p>{tr("It can still learn something: this laser keeps the last job it ran, and LaserDog can ask for a copy.")}</p>
            <ol className="lt-list"><li>{tr("In")}{" "}{app}{tr(", run a small square at low power on scrap. Wait until it has finished.")}</li><li>{tr("Quit")}{" "}{app}{tr(", then press")}{" "}<b>{tr("Fetch the job")}</b>.</li></ol>
            <div className="row"><button className="btn" disabled={!!s.busy} onClick={fetchJob}>{s.busy || tr("Fetch the job")}</button></div>
          </>
        )}
        {target && !no && (
          <div className="grid2">
            <label className="field"><span className="field-label">{tr("Make and model")}</span><input value={s.model} placeholder={tr("Ortur Laser Master 3")} onChange={(e) => set({ model: e.target.value })} /></label>
            <label className="field"><span className="field-label">{tr("App that works with it")}</span>
              <select value={s.app} onChange={(e) => set({ app: e.target.value })}>{APPS.map((a) => <option key={a}>{a}</option>)}</select></label>
            {s.app === "Another app" && <label className="field"><span className="field-label">{tr("The app's name")}</span><input value={s.other} onChange={(e) => set({ other: e.target.value })} /></label>}
          </div>
        )}
      </>,
      <><button className="btn" onClick={() => set({ page: "who", error: "" })}>{tr("Back")}</button>{gap}<button className="btn primary" disabled={!laserReady} onClick={() => set({ page: "ready", error: "" })}>{tr("Next")}</button></>],
    ready: () => [
      <>
        <p className="wiz-lead">{tr("Get ready")}</p>
        <div className="lt-box"><ol className="lt-list">
          <li>{tr("Put")}{" "}<b>{tr("scrap material")}</b>{" "}{tr("on the bed, and wear your laser glasses.")}</li>
          {mine ? <li>{tr("LaserDog puts a 20 mm square on a page of its own. It's removed when you finish.")}</li>
            : <li>{tr("In")}{" "}{app}{tr(", draw a")}{" "}<b>{tr("20 mm square")}</b>{tr(". Set it to")}{" "}<b>{tr("Fill")}</b>{" "}{tr("at low power, so it takes at least 20 seconds: long enough to pause.")}</li>}
          <li>{tr("Stay with the laser the whole time. Nothing moves or fires until you press a button")}{mine ? "" : (" " + tr("in {app}", { app: String(app) }))}.</li>
        </ol></div>
        {!mine && target && (
          <>
            {target.kind === "serial" ? <p>{tr("Next, you'll add your laser to")}{" "}{app}{" "}{tr("once more, at an address LaserDog gives you. Your usual one stays as it is. If")}{" "}{app}{" "}{tr("is connected to the laser now,")}{" "}<b>{tr("quit")}{" "}{app}</b>{" "}{tr("first: only one app can use the USB port.")}</p>
              : way === "bridge" ? <p>{tr("Next, you'll change the laser's address in")}{" "}{app}{" "}{tr("for a few minutes. At the end you change it back to")}{" "}<code>{target.address}</code>.</p>
              : <p>{tr("You use")}{" "}{app}{" "}{tr("as you always do.")}{" "}<b>{tr("Quit")}{" "}{app}</b>{" "}{tr("now if it's open. Your Mac asks for your password when you press Start, so LaserDog can")}{" "}{way === "redirect" ? tr("pass the connection through") : tr("listen to your laser's address")}{tr(". That ends when you finish.")}</p>}
            {OS === "mac" && (target.kind === "grbl" || target.kind === "ruida") && <button className="link-btn lt-left" onClick={() => set({ listen: !s.listen })}>{s.listen ? tr("Use the way that needs no password") : tr("I can't change the address in {app}", { app: String(app) })}</button>}
          </>
        )}
      </>,
      <><button className="btn" disabled={!!s.busy} onClick={() => set({ page: mine ? "who" : "laser", error: "" })}>{tr("Back")}</button>{gap}<button className="btn primary" disabled={!!s.busy} onClick={start}>{s.busy || (mine ? tr("Start the test") : tr("Start recording"))}</button></>],
    steps: () => [
      <>
        <ul className="lt-steps">{steps.map((x, i) => {
          const a = s.results[i]?.answer;
          return <li key={x.id} className={i === s.at ? "on" : ""} aria-current={i === s.at ? "step" : undefined}><span className={a === "worked" ? "ok" : a === "failed" ? "err" : ""}>{a ? { worked: "✓", failed: "✗", skipped: "–" }[a] : i + 1}</span>{x.title}</li>;
        })}</ul>
        <div className="lt-box">
          <p className="wiz-lead">{st.title}</p>
          {mine ? ours() : theirs()}
          {!mine && <div className="lt-live" role="status"><i className={bytes > 0 ? "on" : ""} />{bytes > 0 ? tr("Recording: {v} in this step", { v: String(size(bytes)) }) : tr("Waiting for {app}…", { app: String(app) })}</div>}
        </div>
        {s.stopping ? (
          <div className="lt-box" role="alert"><p><b>{mine ? tr("Stop the test?") : tr("Stop recording?")}</b></p>
            <p>{mine ? tr("LaserDog stops the laser if it's running.") : <><b>{tr("Wait until the laser is still.")}</b>{way === "bridge" && (" " + tr("Stopping also ends the connection between {app} and the laser.", { app: String(app) }))}</>}{s.leaving ? (" " + tr("What you have so far is thrown away.")) : (" " + tr("You can save or send what you have so far."))}</p></div>
        ) : s.failing ? <label className="field"><span className="field-label">{tr("What happened?")}</span><textarea rows={3} autoFocus value={s.comment} onChange={(e) => set({ comment: e.target.value })} /></label>
          : s.quiet && mine ? <p className="err" role="alert">{pressFor(st.id) === "Frame" ? tr("This step hasn't been run yet. Press Frame first, or Skip.") : tr("This step hasn't been run yet. Press Start first, or Skip.")}</p>
          : s.quiet && <p className="err" role="alert">{s.rec?.bytes ? tr("{app} is connected, but hasn't done this step yet. Press Done after the laser has finished it.", { app: String(app) }) : <>{tr("Nothing was recorded in this step.")}{" "}{quietHint}</>}</p>}
      </>,
      s.stopping ? <><button className="btn" disabled={!!s.busy} onClick={() => set({ stopping: false, leaving: false })}>{tr("Keep going")}</button>{gap}<button className="btn primary" disabled={!!s.busy} onClick={endEarly}>{s.leaving ? tr("Close") : mine ? tr("Stop the test") : tr("Stop recording")}</button></>
        : s.failing ? <><button className="btn" onClick={() => set({ failing: false })}>{tr("Back")}</button>{gap}<button className="btn primary" disabled={!!s.busy} onClick={() => answer("failed")}>{tr("Next step")}</button></>
        : <>
            <button className="btn" disabled={!!s.busy || (mine && running)} onClick={() => (s.at ? void run("", () => begin(s.at - 1)) : askStop())}>{tr("Back")}</button>
            <button className="btn" onClick={() => askStop()}>{mine ? tr("Stop the test") : tr("Stop recording")}</button>{gap}
            <button className="btn" disabled={!!s.busy} onClick={() => answer("skipped")}>{tr("Skip")}</button>
            <button className="btn" disabled={!!s.busy} onClick={() => set({ failing: true, quiet: false })}>{tr("It didn't work")}</button>
            <button className="btn primary" disabled={!!s.busy || (mine && (!connected || (running && st.id !== "frame")))} onClick={() => answer("worked", s.quiet)}>{s.quiet && !mine ? tr("Go on anyway") : doneText}</button>
          </>],
    send: () => {
      const any = mine || !!s.job || s.results.some((r) => r && r.bytes > 0);
      const failed = s.results.some((r) => r?.answer === "failed");
      const again = () => { void letGo(); set({ page: "who", results: [], rec: null, issue: "", saved: false, leaving: false, text: "", job: "", note: "", error: "", posting: false }); };
      if (s.issue) return [
        <>
          <p className="wiz-lead">{tr("Sent. Thank you!")}</p>
          <p>{tr("We'll answer on its page:")}</p>
          <button className="link-btn lt-left" onClick={() => api.openUrl(s.issue)}>{s.issue}</button>
          {putBack}
          {mine && failed && <p>{tr("One more thing helps a lot: let LaserDog record")}{" "}{app}{" "}{tr("doing the same steps, so it can learn what works.")}</p>}
        </>,
        <>{gap}{mine && failed && <button className="btn primary" onClick={() => { again(); choose("app"); }}>{tr("Record")}{" "}{app}</button>}<button className={`btn${mine && failed ? "" : " primary"}`} onClick={close}>{tr("Close")}</button></>];
      return [
        <>
          <p className="wiz-lead">{!any ? tr("Nothing was recorded") : mine ? (failed ? tr("Test finished") : tr("Your laser works with LaserDog")) : s.job ? tr("Got the job") : tr("Recording finished")}</p>
          {!any ? <p className="err">{tr("LaserDog never saw")}{" "}{app}{" "}{tr("talk to the laser.")}{" "}{quietHint}</p>
            : mine ? <p>{s.results.filter((r) => r?.answer === "worked").length}{" "}{tr("of")}{" "}{steps.length}{" "}{tr("steps worked. Sending the result helps other people with the same laser.")}</p>
            : !s.job && <p>{s.results.filter((r) => r && r.bytes > 0).length}{" "}{tr("of")}{" "}{steps.length}{" "}{tr("steps have data.")}</p>}
          {putBack}
          {any && (
            <>
              <label className="field"><span className="field-label">{tr("Anything else we should know? (optional, public)")}</span><textarea rows={3} value={s.note} onChange={(e) => set({ note: e.target.value })} /></label>
              <label className="field"><span className="field-label">{tr("Your email (optional, private)")}</span><input className="wide" type="email" value={s.contact} onChange={(e) => set({ contact: e.target.value })} /></label>
              <p className="muted-text">{tr("Sending opens a public page on GitHub with your laser's name, your answers and your notes. The")}{" "}{mine ? tr("connection log") : tr("recording")}{" "}{tr("and your email go only to PiLight's developer. Passwords, serial numbers and Wi-Fi details PiLight recognizes are blanked out first.")}</p>
              {s.posting && <div className="lt-box" role="alert"><p><b>{tr("Post this on LaserDog's public page?")}</b></p><p>{tr("Anyone can read your laser's name, your answers and your notes there.")}</p></div>}
              {s.text && <details><summary>{tr("See what was recorded")}</summary><pre className="lt-text">{s.text.slice(0, 60000)}</pre></details>}
            </>
          )}
        </>,
        s.posting ? <><button className="btn" onClick={() => set({ posting: false })}>{tr("Back")}</button>{gap}<button className="btn" onClick={() => { set({ posting: false }); void saveReport(); }}>{tr("Save as a file instead…")}</button><button className="btn primary" disabled={!!s.busy} onClick={sendReport}>{tr("Post it")}</button></> :
        <><button className="btn" disabled={!!s.busy} onClick={again}>{tr("Start over")}</button>{gap}
          {any && <button className={`btn${canSend ? "" : " primary"}`} disabled={!!s.busy} onClick={saveReport}>{s.saved ? tr("Saved") : tr("Save as a file…")}</button>}
          {any && canSend && <button className="btn primary" disabled={!!s.busy} onClick={() => set({ posting: true, error: "" })}>{s.busy || tr("Send…")}</button>}</>];
    },
  };
  const [body, foot] = pages[s.page]();
  const bar = [tr("Laser"), tr("Get ready"), tr("Checklist"), tr("Send")], on = { who: 0, laser: 0, ready: 1, steps: 2, send: 3 }[s.page];

  // looks and sits like the Add Laser wizard it's often opened from
  return (
    <div className="modal-back">
      <div className="modal wizard laser-test" role="dialog" aria-label={tr("Test my laser")}>
        <header>
          <h2>{tr("Test my laser")}</h2>
          <ol className="wiz-steps">{bar.map((b, i) => <li key={b} className={i === on ? "on" : i < on ? "done" : ""}>{b}</li>)}</ol>
          <button className="icon-btn" onClick={() => askStop(true)} title={tr("Close the test")}>✕</button>
        </header>
        <div className="wiz-body"><div className="wiz-form lt-body">{body}{s.error && <p className="err" role="alert">{s.error}</p>}</div></div>
        <footer>{foot ?? <><span className="spacer" /><button className="btn" onClick={close}>{tr("Cancel")}</button></>}</footer>
      </div>
    </div>
  );
}
