// Add a laser: a wizard with four ways in.
//   Find my Laser      scan USB, read the controller          → name
//   By model           manufacturer, model, power             → connection → name
//   LightBurn defs     import a .lbdev / .lbvendor / .lbzip                        → connection → name
//   Custom             driver, size, focus, camera, homing    → connection → name
import { t as tr } from "../lib/i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ask, open as openFile } from "@tauri-apps/plugin-dialog";
import type { Installed } from "../lib/pidev/installed";
import { api, type NetLaser, type UsbLaser, type XtoolIdentified } from "../lib/api";
import { getState, setState, toast, useStore, type ConnKind } from "../lib/store";
import { catalog, forgetRemoved, newLaserId, removedLaserLike, saveMachine } from "../lib/machineSettings";
import { giveBack, whatComesBack } from "../lib/keptLaser";
import { LASER_CATALOG, catalogWith, devicePort, fromCatalog, catalogOn, grblCatalog, guessMaker, variantsOf, UNVERIFIED_NOTE, type CatalogMaker, type CatalogModel } from "../lib/laserCatalog";
import { addEntries } from "../lib/libraryActions";
import { addMakerMaterials } from "../lib/makerMaterials";
import { DEFAULT_SETTINGS, entryId } from "../lib/library";
import { LIGHTBURN_EXTENSIONS, addVendor, loadVendors, readLightBurnFile, removeVendorModel, type Vendor } from "../lib/lbvendor";
import type { LbDevice } from "../lib/lbdev";
import { machineFromDollars, parseDollars } from "../lib/grblSettings";
import { LINK_LABEL, USB_ADDRESS, connKindsFor, familyFor, fitsFound, isIp, isUsbAddress, linkOf, linksFor, ownJobFile, savesOnly, type LinkKind } from "../lib/connKinds";
import { capsFor } from "../lib/caps";
import { tabForNewLaser } from "../lib/tabs";
import { driverOf } from "../lib/pidev/drivers";
import type { LaserKind, Machine } from "../lib/types";
import { disconnectLaser, openLaserBackup, openLaserTest, simulateLaser } from "../lib/actions";
import { Segmented, PopSelect } from "./fields";
import { LaserDeviceEditor } from "./LaserDeviceEditor";
import { LaserTree } from "./LaserTree";
import { devicesMatching, matchCatalog, reportsAs, type Match, type Seen } from "../lib/pidev/match";
import { fmtLen, fmtSizeU } from "../lib/units";
import { isPlasma, newPlasmaCutter } from "../lib/plasma";
import { isBlade, isCutter, newBladeCutter } from "../lib/blade";

type Path = "find" | "model" | "custom";
type Step = "choose" | Path | "trouble" | "connect" | "name";
type Found = Awaited<ReturnType<typeof api.findLasers>>[number];

const KIND_BASE: Record<LaserKind, string> = { diode: "diode-10w", co2: "co2-60w", fiber: "fiber-30w", mopa: "mopa-60w", uv: "uv-5w", plasma: "diode-10w", blade: "diode-10w" };
const ico = (d: string) => (
  <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
);
const PATHS: [Path, string, string, ReactNode][] = [
  ["model", tr("By manufacturer and model"), tr("Pick it from the list of lasers LaserDog knows, such as xTool or ComMarker. Most lasers are here."), ico("M4 5h16M4 12h16M4 19h10M18 17l2 2 3-4")],
  ["find", tr("Find my Laser"), tr("Not listed? Switch it on, plugged in by USB or on your network. LaserDog finds it and reads its settings."), ico("M10.5 10.5m-6.5 0a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0M15.5 15.5L21 21M8 10.5h5M10.5 8v5")],
  ["custom", tr("Set it up myself"), tr("Still not known? Describe it once, from scratch or a LightBurn file. It becomes a laser device file you can share."), ico("M4 20h4L19 9l-4-4L4 16zM13 7l4 4")],
];

// the two badges under the ways of adding a laser
const VIRTUAL_ICON = ico("M3 4h18v12H3zM8 20h8M12 16v4M12 7l3 1.5v3L12 13l-3-1.5v-3zM12 10v3M9 8.5l3 1.5 3-1.5");
// a blade in its holder over a cut line
const BLADE_ICON = ico("M10 2h4v9h-4zM11 11l1 5 1-5M3 20c3-3 6-3 9 0s6 3 9 0");
const PLASMA_ICON = ico("M8 2h8v5l-2.5 4h-3L8 7zM12 11v6M3 17h6M15 17h6M9.5 20l-1 2M14.5 20l1 2M12 20v2");
const STOP_ICON = ico("M8.2 2h7.6L22 8.2v7.6L15.8 22H8.2L2 15.8V8.2zM12 7v6M12 16.5v.5");

export function AddLaserWizard() {
  const open = useStore((s) => s.addLaserOpen);
  const hasLasers = useStore((s) => s.machines.length > 0);
  const [trail, setTrail] = useState<Step[]>(["choose"]);
  const editorBack = useRef<(() => boolean) | null>(null);
  const [path, setPath] = useState<Path | null>(null);
  const [draft, setDraft] = useState<Machine | null>(null);
  const [name, setName] = useState("");
  const [testAfter, setTestAfter] = useState(false); // came from "My laser won't connect": the test opens after adding
  /** no laser yet: pick the one to try, and it's simulated once added */
  const [trial, setTrial] = useState(false);
  /** Find my Laser found an xTool that isn't in the list: the custom step starts from what was found */
  const [preset, setPreset] = useState<Partial<Machine> | null>(null);
  const [tested, setTested] = useState<boolean | null>(null);
  /** other versions of the picked laser (its other lenses…) to add as well */
  const [alsoAdd, setAlsoAdd] = useState<string[]>([]);
  /** give a removed laser of this model its calibration back */
  const [restore, setRestore] = useState(true);
  const machines = useStore((s) => s.machines);
  const units = useStore((s) => s.units);
  useEffect(() => {
    if (open) { setTrail(["choose"]); setPath(null); setDraft(null); setName(""); setTestAfter(false); setTrial(false); setPreset(null); setTested(null); setAlsoAdd([]); setRestore(true); }
  }, [open]);
  if (!open) return null;
  const step = trail[trail.length - 1];
  const go = (s: Step) => setTrail([...trail, s]);
  // in "Set it up myself", Back goes through the editor's own steps first
  const back = () => { if (step === "custom" && editorBack.current?.()) return; setTrail(trail.length > 1 ? trail.slice(0, -1) : trail); };
  const close = () => setState({ addLaserOpen: false });
  const up = (p: Partial<Machine>) => draft && setDraft({ ...draft, ...p });
  const base = (id: string) => catalog().find((m) => m.id === id) ?? catalog()[0];
  /** a path has its laser: on to the connection (or straight to the name) */
  const ready = (m: Machine, skipConnection = false) => {
    setDraft(m);
    setName(m.name);
    go(skipConnection ? "name" : "connect");
  };
  const variants = draft ? variantsOf(LASER_CATALOG, draft.maker, draft.model) : [];
  // the same laser was on the list before: what it would get back
  const before = draft && !trial && !draft.virtualLaser ? removedLaserLike(draft) : undefined;
  const comesBack = before && draft
    ? whatComesBack(before.machine, draft, {
        camera: !!getState().cameraCalibs[before.machine.id],
        materials: getState().library.entries.filter((e) => e.machineId === before.machine.id).length,
      })
    : [];
  const finish = () => {
    if (!draft || !name.trim() || !tabForNewLaser()) return;
    // the other versions first (same connection), so the one set up here ends up selected
    const extra: string[] = [];
    // the material settings that come with a catalog laser, into that laser's library (not yet tested here): the
    // manufacturer's own for the chosen power, else a shared laser's
    const withMaterials = (lm: Machine): number => {
      const maker = addMakerMaterials(lm);
      if (maker) return maker.added;
      const cm = LASER_CATALOG.find((c) => c.maker.toLowerCase() === (draft.maker ?? "").toLowerCase())?.models.find((x) => x.model === lm.model);
      const list = cm?.materials ?? [];
      // a laser given its old settings back has these already
      if (!list.length || getState().library.entries.some((e) => e.machineId === lm.id)) return 0;
      const now = new Date().toISOString();
      addEntries(list.map((e) => ({
        ...e, settings: { ...DEFAULT_SETTINGS, ...e.settings }, id: entryId(), machineId: lm.id, machineName: lm.name, tested: false,
        source: "shared" as const, created: now, updated: now,
        notes: [e.notes, tr("Came with the shared {maker} {model}. Check it on a scrap first.", { maker: String(draft.maker), model: String(lm.model) })].filter(Boolean).join(" "),
      })));
      return list.length;
    };
    for (const v of variants.filter((x) => alsoAdd.includes(x.model))) {
      const vm = fromCatalog(catalog(), draft.maker ?? "", v, draft.watts);
      if (!vm) continue;
      const added = { ...vm, id: newLaserId(), connKind: draft.connKind, address: draft.address, link: draft.link, baud: draft.baud };
      saveMachine(added);
      withMaterials(added);
      extra.push(vm.name);
    }
    const back = restore && comesBack.length > 0 ? before : undefined;
    const m: Machine = { ...(back ? giveBack(draft, back.machine) : { ...draft, id: newLaserId() }), name: name.trim() };
    saveMachine(m);
    if (back) forgetRemoved(m.id);
    const materialCount = withMaterials(m);
    setState({ addLaserOpen: false, connKind: m.connKind ?? "virtual", address: m.address ?? "", connected: false });
    if (back) toast(tr("Added “{name}” with its earlier settings: {v}.", { name: String(m.name), v: String(comesBack.join(", ")) }));
    else if (materialCount) toast(tr("Added “{name}” with {materialCount} material setting{s} in the Material Library.", { name: String(m.name), materialCount: String(materialCount), s: String(materialCount === 1 ? "" : "s") }));
    else toast(extra.length ? tr("Added “{name}” (now selected) and {v}.", { name: String(m.name), v: String(extra.map((x) => `“${x}”`).join(", ")) }) : tr("Added “{name}”. It's now the selected laser.", { name: String(m.name) }));
    if (trial) return void simulateLaser();
    if (testAfter && !m.virtualLaser && !savesOnly(m)) openLaserTest(m, "pilight");
  };
  // a plasma cutter isn't a laser: say so once it's been picked
  const plasma = !!draft && isPlasma(draft);
  const blade = !!draft && isBlade(draft);
  const steps = trial ? [tr("How"), tr("Laser"), tr("Name")] : path === "find" ? [tr("How"), tr("Find"), tr("Name")] : [tr("How"), tr("Laser"), tr("Connection"), tr("Name")];
  const at = step === "choose" ? 0 : step === "name" ? steps.length - 1 : step === "connect" ? 2 : 1;

  return (
    <div className="modal-back">
      <div className="modal wizard">
        <header>
          <h2>{plasma ? tr("Add a plasma cutter") : blade ? tr("Add a blade cutter") : tr("Add a laser")}</h2>
          <ol className="wiz-steps">
            {steps.map((s, i) => <li key={s} className={i === at ? "on" : i < at ? "done" : ""}>{s}</li>)}
          </ol>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="wiz-body">
          {step === "choose" && (
            <>
              <p className="wiz-lead">{hasLasers ? tr("How would you like to add it?") : tr("Let's set up your first laser. How would you like to add it?")}</p>
              <div className="wiz-paths">
                {PATHS.map(([p, title, text, icon]) => (
                  <button key={p} className="wiz-path" onClick={() => { setTrial(false); setPath(p); go(p); }}>
                    {icon}
                    <b>{title}</b>
                    <span>{text}</span>
                  </button>
                ))}
                <button className="wiz-path" onClick={() => { setTrial(true); setPath("model"); go("model"); }} title={tr("Nothing is burned. Handy before your laser arrives, or to try things out")}>
                  {VIRTUAL_ICON}
                  <b>{tr("I don't have a laser yet")}</b>
                  <span>{tr("Pick one you'd like to try. LaserDog simulates it, with your jobs burning in a 3D window.")}</span>
                </button>
                <button className="wiz-path" onClick={() => { setTrial(false); ready(newPlasmaCutter(base("diode-10w")), true); }}>
                  {PLASMA_ICON}
                  <b>{tr("Plasma cutter")}</b>
                  <span>{tr("A torch on a GRBL board. LaserDog saves the G-code file, and you run it with your usual program.")}</span>
                </button>
                <button className="wiz-path" onClick={() => { setTrial(false); ready(newBladeCutter(base("diode-10w")), true); }}>
                  {BLADE_ICON}
                  <b>{tr("Blade cutter")}</b>
                  <span>{tr("A vinyl cutter or drag knife. LaserDog saves an HPGL or G-code file, and you send it with your usual program.")}</span>
                </button>
                <button className="wiz-path stop" onClick={() => {
                  setTrial(false);
                  go("trouble");
                }}>
                  {STOP_ICON}
                  <b>{tr("My laser won't connect")}</b>
                  <span>{tr("Test it step by step, or let LaserDog record the app that works and learn from it.")}</span>
                </button>
              </div>
              <p className="muted-text wiz-restore">{tr("Have a backup from Device Settings?")}{" "}<button className="link-btn" onClick={() => void openLaserBackup()}>{tr("Restore a laser from a backup…")}</button>
              </p>
            </>
          )}
          {step === "trouble" && (
            <div className="wiz-form">
              <p className="wiz-lead">{tr("Which laser? The test takes five short steps.")}</p>
              <div className="wiz-trouble">
                {machines.filter((x) => !x.virtualLaser && !savesOnly(x)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })).map((x) => (
                  <button key={x.id} className="btn" onClick={() => { setState({ addLaserOpen: false }); openLaserTest(x); }}>{x.name}</button>
                ))}
                <button className="btn" onClick={() => { setTestAfter(true); setPath("model"); go("model"); }}>{tr("It isn't added yet: add it first")}</button>
                <button className="btn" onClick={() => { setState({ addLaserOpen: false, laserTest: { machine: null } }); }}>{tr("It isn't in LaserDog's list: record the app that works")}</button>
              </div>
            </div>
          )}
          {step === "find" && <FindStep onPick={(m) => ready(m, true)} onCustom={(p) => { setPreset(p); go("custom"); }} base={base("diode-10w")} />}
          {step === "model" && <ModelStep onPick={(m) => ready(m, trial)} />}
          {step === "custom" && <LaserDeviceEditor preset={path === "find" ? preset : null} onAdd={(m) => ready(m, path === "find" && !!preset)} stepBack={editorBack} />}
          {step === "connect" && draft && <ConnectStep m={draft} up={up} onTested={setTested} />}
          {step === "name" && draft && (
            <div className="wiz-form">
              <p className="wiz-lead">{tr("What would you like to call it?")}</p>
              <label className="field">
                <span className="field-label">{tr("Name")}</span>
                <input autoFocus value={name} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && finish()} placeholder={tr("e.g. Workshop diode")} />
              </label>
              <div className="muted-text">{tr("It's shown in the Laser panel. Change it any time in Device Settings")}{trial ? tr(", and how the laser connects once you have it") : ""}.</div>
              {before && comesBack.length > 0 && (
                <div className="wiz-variants">
                  <label className="toggle" title={tr("Untick it to start fresh, or if this is a different laser of the same model")}>
                    <input type="checkbox" checked={restore} onChange={(e) => setRestore(e.target.checked)} />
                    <span>{tr("Use the settings from “")}{before.machine.name}{tr("”, removed on")}{" "}{new Date(before.at).toLocaleDateString()}</span>
                  </label>
                  <div className="muted-text">{tr("Brings back:")}{" "}{comesBack.join(", ")}.</div>
                </div>
              )}
              {variants.length > 0 && (
                <div className="wiz-variants">
                  <div className="field-label">{tr("The")}{" "}{variants[0].group}{" "}{tr("also comes")}{" "}{variants.length === 1 ? tr("with a {v}", { v: String(variants[0].variant ?? variants[0].model) }) : tr("in other versions")}{tr(". Add")}{" "}{variants.length === 1 ? tr("that") : tr("them")}{" "}{tr("as")}{" "}{variants.length === 1 ? tr("a laser") : tr("lasers")}{" "}{tr("too, so you can switch in the Laser panel?")}</div>
                  {variants.map((v) => (
                    <label key={v.model} className="toggle">
                      <input type="checkbox" checked={alsoAdd.includes(v.model)} onChange={(e) => setAlsoAdd(e.target.checked ? [...alsoAdd, v.model] : alsoAdd.filter((x) => x !== v.model))} />
                      <span>{tr("Also add")}{" "}{draft.maker} {v.model}</span>
                    </label>
                  ))}
                </div>
              )}
              <Summary m={draft} />
            </div>
          )}
        </div>
        <footer>
          {trail.length > 1 && <button className="btn" onClick={back}>{tr("Back")}</button>}
          <span className="spacer" />
          <button className="btn" onClick={close}>{tr("Cancel")}</button>
          {step === "connect" && draft && (
            <button className="btn primary" disabled={!connReady(draft)} onClick={() => go("name")}
              title={tested ? "" : tr("The laser hasn't answered yet. You can still add it and connect later")}>
              {tested || !Object.keys(linksFor(draft)).length ? tr("Next") : tr("Next without testing")}
            </button>
          )}
          {step === "name" && <button className="btn primary" disabled={!name.trim()} onClick={finish}>{plasma ? tr("Add Plasma Cutter") : blade ? tr("Add Blade Cutter") : tr("Add Laser")}</button>}
        </footer>
      </div>
    </div>
  );
}

/** What the laser will be set up as. */
function Summary({ m }: { m: Machine }) {
  const kind = { diode: "Diode", co2: "CO2", fiber: "Fiber", mopa: "MOPA", uv: "UV", plasma: tr("Plasma"), blade: tr("Blade cutter") }[m.kind];
  const link = linkOf(m);
  const links = linksFor(m);
  // a real laser starts with the placeholder connection "virtual": until a link is picked, say so
  const conn = Object.keys(links).length && !Object.values(links).includes(m.connKind ?? "virtual") && m.connKind !== "file" ? tr("Not chosen yet")
    : m.connKind === "virtual" || !m.connKind ? "Virtual Laser"
    : m.connKind === "file" ? ownJobFile(m) ? tr("Saves a job file") : tr("Saves a G-code file")
    : m.connKind === "serial" ? `USB ${m.address || tr("(port chosen when connecting)")}`
    // "usb" isn't an address to show: PiLight finds the laser on its cable
    : m.connKind === "usb-galvo" || isUsbAddress(m.address) ? tr("USB (found when connecting)")
    : `${link ? LINK_LABEL[link] : "Network"} ${m.address || tr("(no IP address yet)")}`;
  const extras = [m.autoFocus && "auto focus", m.camera && "camera", m.homeOnConnect && tr("homes when connected"), m.zAxis && "motorized Z"].filter(Boolean);
  return (
    <div className="wiz-summary">
      <div><span>{isCutter(m) ? tr("Machine") : tr("Laser")}</span>{isCutter(m) ? kind : <>{kind} {m.watts} W · {m.motion === "galvo" ? "galvo" : "gantry"}</>}</div>
      <div><span>{tr("Work area")}</span>{fmtSizeU(m.bedW, m.bedH, getState().units)}{m.maxHeight ? (" " + tr("· {maxHeight} tall", { maxHeight: String(fmtLen(m.maxHeight, getState().units)) })) : ""}</div>
      <div><span>{tr("Controller")}</span>{driverOf(m)?.label ?? tr("Unknown")}</div>
      <div><span>{tr("Connection")}</span>{conn}</div>
      {extras.length > 0 && <div><span>{tr("Features")}</span>{extras.join(", ")}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- Find my Laser

function FindStep({ onPick: done, onCustom, base }: { onPick: (m: Machine) => void; onCustom: (preset: Partial<Machine>) => void; base: Machine }) {
  // the manufacturer's LightBurn file, if the user has one: its settings on top of what was found (not the connection)
  const [dev, setDev] = useState<LbDevice | null>(null);
  const onPick = (m: Machine) => done(withLbdev(m, dev, true));
  const connected = useStore((s) => s.connected);
  const machines = useStore((s) => s.machines);
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Found[] | null>(null);
  const [net, setNet] = useState<NetLaser[] | null>(null);
  const [usbNote, setUsbNote] = useState("");
  /** another app holds the port Ruida lasers answer to */
  const [ruidaBusy, setRuidaBusy] = useState(false);
  const [kind, setKind] = useState<LaserKind>("diode");
  const [which, setWhich] = useState<NetLaser | null>(null);
  // a newer xTool being asked which model it is, and what it said (when it named a model PiLight doesn't know)
  const [asking, setAsking] = useState<NetLaser | null>(null);
  const askingNow = useRef<NetLaser | null>(null);
  const [answer, setAnswer] = useState<XtoolIdentified | null>(null);
  const [galvos, setGalvos] = useState<UsbLaser[] | null>(null);
  const [whichGalvo, setWhichGalvo] = useState<UsbLaser | null>(null);
  /** a GRBL laser was found: which catalog laser is it? (GRBL can't say) */
  const [whichGrbl, setWhichGrbl] = useState<{ f?: Found; n?: NetLaser } | null>(null);
  /** USB ids of the serial ports, by port, to match devices' USB ids */
  const [portIds, setPortIds] = useState<Record<string, { vid: number; pid: number }>>({});
  const scan = async () => {
    setBusy(true);
    setFound(null);
    setNet(null);
    setGalvos(null);
    setWhich(null);
    setWhichGalvo(null);
    setWhichGrbl(null);
    setUsbNote("");
    setRuidaBusy(false);
    // USB ports can't be looked at while a laser holds one; the network and raw USB cards can
    const usb = api.findLasers().catch((e) => { setUsbNote(String(e)); return [] as Found[]; });
    const lan = api.findNetworkLasers().then((n) => { setRuidaBusy(n.ruidaPortBusy); return n.lasers; }).catch(() => [] as NetLaser[]);
    const cards = api.findUsbLasers().catch(() => [] as UsbLaser[]);
    const ids = api.listPorts().then((ps) => Object.fromEntries(ps.filter((p) => p.vid != null && p.pid != null).map((p) => [p.name, { vid: p.vid!, pid: p.pid! }]))).catch(() => ({}));
    const [u, n, g, pi] = await Promise.all([usb, lan, cards, ids]);
    setPortIds(pi);
    setFound(u);
    setNet(n);
    setGalvos(g);
    setBusy(false);
  };
  // catalog lasers that use this galvo card (ComMarker COX for BSL…)
  const galvoModels = (c: UsbLaser) =>
    LASER_CATALOG.flatMap((mk) => mk.models.filter((x) => (x.patch?.controller ?? catalog().find((p) => p.id === x.base)?.controller) === c.controller).map((x) => ({ maker: mk.maker, model: x })));
  const useGalvo = (c: UsbLaser, pick?: { maker: string; model: CatalogModel; watts?: number }) => {
    if (!pick) {
      const ms = galvoModels(c);
      if (ms.length !== 1) return setWhichGalvo(c);
      pick = ms[0];
    }
    const m = fromCatalog(catalog(), pick.maker, pick.model, pick.watts ?? pick.model.powers[0]);
    if (m) onPick({ ...m, connKind: "usb-galvo", link: "usb", address: USB_ADDRESS });
  };
  useEffect(() => { scan(); }, []);
  // the catalog laser picked for a found GRBL controller; what the controller reports ($130/$131…) still wins
  const picked = (pick?: { maker: string; model: CatalogModel; watts?: number }) =>
    pick ? fromCatalog(catalog(), pick.maker, pick.model, pick.watts ?? pick.model.powers[0]) : null;
  const use = (f: Found, pick?: { maker: string; model: CatalogModel; watts?: number }) => {
    const d = parseDollars(f.lines);
    const cm = picked(pick);
    const kb = cm ?? catalog().find((m) => m.id === KIND_BASE[kind]) ?? base;
    const read = machineFromDollars(d).patch;
    onPick({
      ...kb, ...read, controller: "grbl", family: "", baud: f.baud, connKind: "serial", address: f.port,
      homeOnConnect: d[22] === 1, // $132 (Z travel) is there on GRBL boards with no Z motor too: a laser from the list goes by its device file
      zAxis: cm ? !!cm.zAxis : (d[132] ?? 0) > 0 || !!kb.zAxis, maxHeight: d[132] || kb.maxHeight || 0,
      name: cm?.name ?? (f.desc ? `${f.desc}` : `Laser on ${f.port.split("/").pop()}`),
    });
  };
  const xtoolModels = (family: string): CatalogModel[] =>
    (LASER_CATALOG.find((c) => c.maker === "xTool")?.models ?? []).filter((x) => (x.patch?.family ?? catalog().find((p) => p.id === x.base)?.family) === family);
  const link = (n: NetLaser) => (n.usb ? "usb" : "wifi") as LinkKind;
  /** A newer xTool says its model once PiLight is allowed in: pair (its button, the first time) and ask. One
   *  model that answers that way is set up straight away; otherwise "Which xTool?" asks, saying what it said. */
  const askXtool = (n: NetLaser) => {
    askingNow.current = n;
    setAsking(n);
    setAnswer(null);
    api.xtoolIdentify(n.address).then((id) => {
      if (askingNow.current !== n) return;
      askingNow.current = null;
      setAsking(null);
      const ms = id.machineType ? xtoolModels("xtool-v2").filter((x) => reportsAs(x, id.machineType)) : [];
      if (ms.length === 1) return useNet(n, ms[0], id.laserPower.find((w) => ms[0].powers.includes(w)));
      if (id.machineType) setAnswer(id);
      setWhich(n);
    }).catch(() => {
      if (askingNow.current !== n) return;
      askingNow.current = null;
      setAsking(null);
      setWhich(n);
    });
  };
  const stopAsking = () => {
    const n = askingNow.current;
    askingNow.current = null;
    setAsking(null);
    api.xtoolIdentifyCancel().catch(() => {});
    if (n) setWhich(n);
  };
  const useNet = (n: NetLaser, model?: CatalogModel, watts?: number) => {
    if (n.connKind === "tcp") {
      const kb = catalog().find((m) => m.id === KIND_BASE[kind]) ?? base;
      return onPick({ ...kb, controller: "grbl", family: "", connKind: "tcp", address: n.address, link: "wifi", name: `${n.model || "GRBL laser"} at ${n.address}` });
    }
    if (n.connKind === "ruida") {
      // it says its work area ("… 900 × 600 mm")
      const size = /(\d+) × (\d+) mm/.exec(n.model);
      const kb = catalog().find((m) => m.id === "co2-ruida") ?? base;
      return onPick({ ...kb, ...(size ? { bedW: +size[1], bedH: +size[2] } : {}), connKind: "ruida", address: n.address, link: "ethernet", name: `Ruida laser at ${n.address}` });
    }
    if (n.connKind === "aliencell") {
      // it says its model and laser ("Aliencell X1 · X1-PW20-01"): that Aliencell model, at the power its laser code says
      const models = LASER_CATALOG.find((c) => c.maker === "Aliencell")?.models ?? [];
      // its model is the longest catalog name (less the power) in what it says: "Aliencell X1 Lite" is the X1 Lite,
      // not the X1; then the entry at the power its laser code says ("PW20": 20 W)
      const said = n.model.toLowerCase().replace(/[^a-z0-9]/g, "");
      const key = (x: CatalogModel) => x.model.replace(/\s*\(\d+\s*W\)\s*$/i, "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const best = Math.max(0, ...models.filter((x) => said.includes(key(x))).map((x) => key(x).length));
      const same = models.filter((x) => key(x).length === best && said.includes(key(x)));
      const w = Number(/PW(\d+)/i.exec(n.model)?.[1]) || undefined;
      const pick = same.find((x) => w && x.powers.includes(w)) ?? same[0];
      const am2 = pick && fromCatalog(catalog(), "Aliencell", pick, w && pick.powers.includes(w) ? w : pick.powers[0]);
      if (am2) return onPick({ ...am2, connKind: "aliencell", address: n.address, link: "wifi" });
      return setWhich(n);
    }
    if (!model) {
      // an older xTool says its model; pick the matching catalog entry, else ask
      const said = n.model.toLowerCase().replace(/[^a-z0-9]/g, "");
      const match = n.connKind === "xtool-wifi" ? xtoolModels("xtool-d").find((x) => x.model.toLowerCase().replace(/[^a-z0-9]/g, "").includes(said)) : undefined;
      if (!match) return n.connKind === "xtool-v2" ? askXtool(n) : setWhich(n);
      model = match;
    }
    const m = fromCatalog(catalog(), "xTool", model, watts ?? model.powers[0]);
    if (m) onPick({ ...m, connKind: n.connKind, address: n.address, link: link(n) });
  };
  const known = (a: string) => machines.find((x) => !x.virtualLaser && (x.address ?? "").split(":")[0] === a);
  const describe = (n: NetLaser) =>
    n.connKind === "tcp" ? tr("GRBL laser · {model}", { model: String(n.model) }) : n.connKind === "aliencell" || n.connKind === "ruida" ? n.model : n.connKind === "xtool-wifi" ? `xTool ${n.model || ""}`.trim() : "xTool laser";

  if (whichGrbl) {
    const { f, n } = whichGrbl;
    const done = (pick?: { maker: string; model: CatalogModel; watts?: number }) => {
      if (f) return use(f, pick);
      const cm = picked(pick);
      if (!cm) return useNet(n!);
      onPick({ ...cm, controller: "grbl", family: "", connKind: "tcp", address: n!.address, link: "wifi" });
    };
    const said = f ? [f.desc, f.firmware, ...f.lines].join(" ") : n!.model;
    const seen: Seen = f ? { usb: portIds[f.port], said } : { said, netName: n!.model };
    return <GrblWhich said={said} where={f ? `USB ${f.port.split("/").pop()}` : n!.address} onPick={done} onBack={() => setWhichGrbl(null)} seen={seen} />;
  }
  if (whichGalvo) {
    const c = whichGalvo;
    return (
      <GrblWhich
        said={`${c.maker} ${c.product}`}
        where={`the ${c.name}`}
        makers={catalogOn(catalog(), c.controller)}
        seen={{ usb: { vid: c.vid, pid: c.pid } }}
        lead={`The card says who made it (${[c.maker, c.product].filter(Boolean).join(" ")}), not which laser it's in. Pick it once and LaserDog remembers.`}
        onPick={(pick) => pick
          ? useGalvo(c, pick)
          : onCustom({ controller: c.controller, motion: "galvo", origin: "center", connKind: "usb-galvo", link: "usb", address: USB_ADDRESS })}
        onBack={() => setWhichGalvo(null)}
      />
    );
  }
  if (asking) {
    return (
      <div className="wiz-form">
        <p className="wiz-lead">{tr("Asking the xTool")}{" "}{asking.usb ? tr("on the USB cable") : tr("at {address}", { address: String(asking.address) })}{" "}{tr("which model it is…")}</p>
        <div className="muted-text">{tr("If the laser asks whether to allow LaserDog, press its button or accept it on its screen. That's only needed once: connecting to it later won't ask again.")}</div>
        <div className="row"><button className="btn" onClick={stopAsking}>{tr("Pick it myself")}</button></div>
      </div>
    );
  }
  if (which) {
    const models = xtoolModels(which.connKind === "xtool-v2" ? "xtool-v2" : "xtool-d");
    const says = answer && [answer.deviceName || answer.machineType, answer.laserType.map((t, i) => `${answer.laserPower[i] ? `${answer.laserPower[i]} W ` : ""}${t}`).join(" + ")].filter(Boolean).join(", ");
    return (
      <div className="wiz-form">
        <p className="wiz-lead">{tr("Which xTool is at")}{" "}{which.usb ? tr("the USB cable") : which.address}?</p>
        <div className="muted-text">
          {says
            ? tr("It says it's a {says}, which LaserDog doesn't know by that name yet. Pick it once and LaserDog remembers.", { says: String(says) })
            : tr("It answered, but didn't say which model it is. Pick it once and LaserDog remembers.")}
        </div>
        <div className="wiz-trouble">
          {models.map((x) => <button key={x.model} className="btn" onClick={() => useNet(which, x)}>{x.model}</button>)}
          <button className="btn" onClick={() => onCustom({ controller: "xtool", family: familyFor({ controller: "xtool" }, which.connKind) ?? "xtool-d", connKind: which.connKind, address: which.address, link: link(which) })}>{tr("It's not in the list")}</button>
        </div>
      </div>
    );
  }
  const none = found && net && galvos && !found.length && !net.length && !galvos.length;
  return (
    <div className="wiz-form">
      <p className="wiz-lead">{tr("Switch the laser on. LaserDog looks on the USB ports and on this computer's network.")}</p>
      <LbdevButton dev={dev} set={setDev} />
      <div className="row">
        <button className="btn primary" disabled={busy} onClick={scan}>{busy ? tr("Looking…") : tr("Look again")}</button>
        {busy && <span className="muted-text">{tr("Checking USB ports and the network; this takes a few seconds. Nothing moves.")}</span>}
      </div>
      {!busy && ruidaBusy && !connected && (
        <div className="warning">{tr("Couldn't look for Ruida lasers on the network, because another app is using the connection they need. Quit LightBurn, RDWorks or any other laser app, then look again.")}</div>
      )}
      {connected && usbNote && <div className="muted-text">{tr("USB ports were skipped while a laser is connected.")}</div>}
      {none && (
        <div className="muted-text">{tr("No laser answered. Check it's switched on, plugged in or on the same network as this computer, and that no other program (LightBurn, the manufacturer's app) has it open, then look again. You can also add it by model.")}</div>
      )}
      {found && found.length > 0 && (
        <>
          <Segmented<LaserKind> value={kind} onChange={setKind} options={[["diode", tr("Diode")], ["co2", tr("CO2")], ["fiber", tr("Fiber")], ["mopa", tr("MOPA")], ["uv", tr("UV")]]} />
          <div className="muted-text">{tr("A GRBL controller can't say what kind of laser it drives: pick the type above, then the laser.")}</div>
          {found.map((f) => {
            const r = machineFromDollars(parseDollars(f.lines));
            return (
              <button key={f.port} className="wiz-found" onClick={() => setWhichGrbl({ f })}>
                <b>{f.desc || f.port.split("/").pop()}</b>
                <span>{f.firmware}{" "}{tr("· USB")}{" "}{f.port} · {f.baud.toLocaleString()}{" "}{tr("baud")}</span>
                {r.found.length > 0 && <span className="muted-text">{r.found.join(" · ")}</span>}
              </button>
            );
          })}
        </>
      )}
      {galvos && galvos.map((c) => (
        <button key={`${c.vid}:${c.pid}`} className="wiz-found" onClick={() => useGalvo(c)}>
          <b>{c.name}</b>
          <span>{tr("On USB ·")}{" "}{[c.maker, c.product].filter(Boolean).join(" ")}</span>
          <span className="muted-text">{tr("Galvo laser on a")}{" "}{driverOf(c)?.label}{" "}{tr("card")}</span>
        </button>
      ))}
      {net && net.map((n) => {
        const k = known(n.address);
        return (
          <button key={`${n.address}-${n.connKind}`} className="wiz-found" onClick={() => (n.connKind === "tcp" ? setWhichGrbl({ n }) : useNet(n))}>
            <b>{describe(n)}</b>
            <span>{n.usb ? tr("On the USB cable") : tr("On the network at {address}", { address: String(n.address) })}</span>
            {k && <span className="muted-text">{tr("Already added as “")}{k.name}”</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Find my Laser found a GRBL controller: which laser is it? A GRBL board doesn't say, so PiLight guesses the
 *  maker from what it reports (its name, $I) and asks. The controller's own settings ($130/$131…) still win. */
function GrblWhich({ said, where, onPick, onBack, makers: every = grblCatalog(catalog()), lead, seen }: {
  said: string; where: string;
  onPick: (pick?: { maker: string; model: CatalogModel; watts?: number }) => void; onBack: () => void;
  /** the lasers to pick from (GRBL ones by default) and what to say about the find */
  makers?: CatalogMaker[]; lead?: string;
  /** what was found, to offer the devices that recognise it (their USB ids, banner, network name) */
  seen?: Seen;
}) {
  const matches = seen ? devicesMatching(every, seen) : [];
  // with matches, only those are listed until the user asks for every laser
  const [all, setAll] = useState(!matches.length);
  const makers = all ? every : matchCatalog(matches);
  const at = (cat: CatalogMaker[], m: Match) => Math.max(0, cat.find((c) => c.maker === m.maker)?.models.indexOf(m.model) ?? 0);
  const guess = matches[0]?.maker ?? guessMaker(makers, said);
  const [maker, setMaker] = useState(guess ?? makers[0]?.maker ?? "");
  const models = makers.find((c) => c.maker === maker)?.models ?? [];
  const [mi, setMi] = useState(matches[0] ? at(makers, matches[0]) : 0);
  const showAll = (v: boolean) => {
    setAll(v);
    // keep the laser picked if it's in the new list, else the first match
    const cur = models[Math.min(mi, models.length - 1)];
    const cat = v ? every : matchCatalog(matches);
    const keep = cat.find((c) => c.maker === maker)?.models.indexOf(cur) ?? -1;
    if (keep >= 0) setMi(keep);
    else if (matches[0]) { setMaker(matches[0].maker); setMi(at(cat, matches[0])); }
  };
  const model = models[Math.min(mi, models.length - 1)];
  const [watts, setWatts] = useState<number | undefined>(model?.powers[0]);
  useEffect(() => setWatts(model?.powers[0]), [maker, mi, model?.model]);
  return (
    <div className="wiz-form">
      <p className="wiz-lead">{tr("Which laser is on")}{" "}{where}?</p>
      <div className="muted-text">{lead ?? tr("It's a GRBL laser, but GRBL doesn't say which model it is. Pick it once and LaserDog remembers. The work area the laser reports is used either way.")}</div>
      {matches.length > 0 && (
        <div className="wiz-summary">
          <div>{matches.length === 1
            ? <>{tr("It looks like the")}{" "}<b>{matches[0].maker} {matches[0].model.group ?? matches[0].model.model}</b>{tr(", going by")}{" "}{matches[0].why}.</>
            : <>{matches.length}{" "}{tr("lasers LaserDog knows fit, going by")}{" "}{matches[0].why}{tr(". Pick yours.")}</>}</div>
          <div className="row"><button className="link-btn" onClick={() => showAll(!all)}>{all ? tr("Show only the matching lasers") : tr("Show every laser")}</button></div>
        </div>
      )}
      <LaserTree makers={makers} maker={maker} mi={Math.min(mi, Math.max(0, models.length - 1))} onPick={(mk, i) => { setMaker(mk); setMi(i); }} height={220} />
      {model && !model.verified && <div className="muted-text">{UNVERIFIED_NOTE}</div>}
      {model && model.powers.length > 1 && (
        <div className="field">
          <span className="field-label">{tr("Laser power")}</span>
          <Segmented<string> value={String(watts)} onChange={(v) => setWatts(+v)} options={model.powers.map((p) => [String(p), `${p} W`])} />
        </div>
      )}
      <div className="row">
        <button className="btn primary" disabled={!model} onClick={() => onPick({ maker, model, watts })}>{tr("Use this laser")}</button>
        <button className="btn" onClick={() => onPick()}>{tr("It's not in the list")}</button>
        <button className="btn" onClick={onBack}>{tr("Back")}</button>
      </div>
    </div>
  );
}

/** A laser picked in the wizard, with the settings from the manufacturer's LightBurn file on top (its own name stays).
 *  `keepConnection`: the laser was found, so how it was reached (and its USB speed) stays as found. */
export function withLbdev(m: Machine, d: LbDevice | null, keepConnection: boolean): Machine {
  if (!d) return m;
  const { connKind, address, ...p } = d.patch;
  void address;
  return {
    ...m, ...p,
    ...(keepConnection ? { baud: m.connKind === "serial" ? m.baud : (p.baud ?? m.baud) } : connKind ? { connKind } : {}),
    name: m.name,
  };
}

/** Ask for a LightBurn file (.lbdev, .lbvendor or .lbzip) and read the lasers in it; null if none was chosen. */
async function chooseLightBurnFile() {
  const p = await openFile({ filters: [{ name: "LightBurn file (.lbdev, .lbvendor, .lbzip)", extensions: LIGHTBURN_EXTENSIONS }] });
  if (!p || Array.isArray(p)) return null;
  return readLightBurnFile(p, api.readText, async (f) => b64bytes(await api.readB64(f)));
}

/** "Have a LightBurn file?": an .lbdev, .lbvendor or .lbzip, whose settings go on top of the laser picked (a file
 *  with several lasers asks which). `onVendor`: a manufacturer file goes there instead (the model list adds its lasers). */
function LbdevButton({ dev, set, onVendor }: { dev: LbDevice | null; set: (d: LbDevice | null) => void; onVendor?: (v: Vendor) => void }) {
  const [list, setList] = useState<LbDevice[]>([]);
  const load = async () => {
    try {
      const r = await chooseLightBurnFile();
      if (!r) return;
      if (r.vendor && onVendor) return onVendor(r.vendor);
      setList(r.devices);
      set(r.devices[0]);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };
  return dev ? (
    <div className="wiz-summary">
      {list.length > 1 && (
        <label className="field">
          <span className="field-label">{tr("The file has")}{" "}{list.length}{" "}{tr("lasers: which one?")}</span>
          <PopSelect value={String(Math.max(0, list.indexOf(dev)))} onChange={(v) => set(list[+v])} options={list.map((x, i) => ({ value: String(i), label: x.name }))} />
        </label>
      )}
      <div><span>{tr("From")}{" "}{dev.name}</span>{dev.found.join(" · ")}</div>
      {dev.notes.map((n) => <div key={n} className="muted-text">{n}</div>)}
      <div className="row"><button className="btn" onClick={() => { set(null); setList([]); }}>{tr("Don't use this file")}</button></div>
    </div>
  ) : onVendor ? (
    // By manufacturer: the list already has the laser's settings, so this is a quiet extra
    <div className="muted-text">{tr("Not needed for lasers in the list: LaserDog already has their settings.")}{" "}
      <button className="link-btn" onClick={load}>{tr("Use a LightBurn file from the manufacturer…")}</button>{" "}{tr("(.lbdev, .lbvendor or .lbzip), e.g. to add a manufacturer that isn't listed.")}</div>
  ) : (
    <div className="row">
      <button className="btn" onClick={load}>{tr("Use a LightBurn file…")}</button>
      <span className="muted-text">{tr("Optional: a .lbdev, .lbvendor or .lbzip from the manufacturer or LightBurn; its settings are used.")}</span>
    </div>
  );
}

// ---------------------------------------------------------------- by model

function ModelStep({ onPick: done }: { onPick: (m: Machine) => void }) {
  const [dev, setDev] = useState<LbDevice | null>(null);
  const onPick = (m: Machine) => done(withLbdev(m, dev, false));
  const [vendors, setVendors] = useState<Vendor[]>([]);
  useEffect(() => { loadVendors().then(setVendors); }, []);
  // a device added from Look Online… joins the list when that window closes
  useStore((s) => s.deviceOnline);
  const makers = catalogWith(vendors);
  const [maker, setMaker] = useState(LASER_CATALOG[0].maker);
  const models = (makers.find((c) => c.maker === maker) ?? makers[0]).models;
  const [mi, setMi] = useState(0);
  const model = models[Math.min(mi, models.length - 1)];
  const [watts, setWatts] = useState<number | undefined>(model.powers[0]);
  useEffect(() => setWatts(model.powers[0]), [maker, mi, model.model]);
  const m = fromCatalog(catalog(), maker, model, watts);
  const imp = model.imported;

  /** a manufacturer file (.lbvendor) chosen with "Use a LightBurn file…": its lasers join the list, the first picked */
  const addMaker = (v: Vendor) => {
    const list = addVendor(v);
    setVendors([...list]);
    const ms = catalogWith(list).find((c) => c.maker.toLowerCase() === v.maker.toLowerCase())!;
    setMaker(ms.maker);
    setMi(Math.max(0, ms.models.findIndex((x) => x.model === v.models[0].model && x.imported)));
    toast(tr("Added {maker}: {v}.", { maker: String(v.maker), v: String(v.models.map((x) => x.model).join(", ")) }));
  };
  const forget = () => {
    setVendors([...removeVendorModel(maker, model.model)]);
    setMi(0);
  };
  /** the device files the user installed (a dropped .pidev, Look Online…, Set it up myself): the picked model's, if any */
  const [mine, setMine] = useState<Installed[]>([]);
  const [minesTick, setMinesTick] = useState(0);
  const lookOnline = useStore((s) => s.deviceOnline);
  useEffect(() => { let live = true; import("../lib/pidev/installed").then((x) => x.installedDevices()).then((l) => live && setMine(l)); return () => { live = false; }; }, [minesTick, lookOnline]);
  const own = model.device ? mine.find((d) => d.id === model.device!.id) : undefined;
  /** take an installed device file off the list (the old File ▸ Laser Devices… window's Remove…; the user, 2026-12-07) */
  const removeOwn = async (d: Installed) => {
    const keeps = d.lasers.length ? tr("{v} keep{s} its settings.", { v: String(d.lasers.join(", ")), s: String(d.lasers.length === 1 ? "s" : "") }) : "";
    const back = d.shipped ? ("\n\n" + tr("LaserDog's own version of it comes back in this list.")) : "";
    if (!(await ask(tr("Remove your device file for the {manufacturer} {model} (version {version}) from this list?{back}{keeps}", { manufacturer: String(d.manufacturer), model: String(d.model), version: String(d.version), back: String(back), keeps: String(keeps) }), { title: tr("Remove laser device"), kind: "warning", okLabel: tr("Remove"), cancelLabel: tr("Cancel") }))) return;
    await (await import("../lib/pidev/installed")).removeInstalledDevice(d.file);
    toast(tr("Removed the {manufacturer} {model} device file.", { manufacturer: String(d.manufacturer), model: String(d.model) }));
    setMi(0);
    setMinesTick((t) => t + 1);
  };

  return (
    <div className="wiz-form wiz-fill">
      <p className="wiz-lead">{tr("Which laser is it?")}</p>
      <LaserTree makers={makers} maker={maker} mi={Math.min(mi, models.length - 1)} onPick={(mk, i) => { setMaker(mk); setMi(i); }} startFolded />
      {model.powers.length > 1 && (
        <div className="field">
          <span className="field-label">{tr("Laser power (optional: used for simulating and starting settings)")}</span>
          <Segmented<string> value={String(watts)} onChange={(v) => setWatts(+v)} options={model.powers.map((p) => [String(p), `${p} W`])} />
        </div>
      )}
      {imp && (
        <div className="wiz-vendor">
          {imp.image && <img src={imp.image} alt="" />}
          <div>
            <div><b>{tr("From")}{" "}{imp.file}</b></div>
            <div className="muted-text">{tr("Read:")}{" "}{imp.found.join(" · ")}</div>
            <div className="row">
              {imp.supportUrl && <a href={imp.supportUrl} onClick={(e) => { e.preventDefault(); api.openUrl(imp.supportUrl!).catch(() => {}); }}>{tr("Manufacturer's support")}</a>}
              <button className="btn small" onClick={forget} title={tr("Take this model off the list (you can import the file again)")}>{tr("Remove from list")}</button>
            </div>
          </div>
        </div>
      )}
      {own && !imp && (
        <div className="row">
          <span className="muted-text">{tr("From your device file (version")}{" "}{own.version}{own.from ? tr(", from PiLight's online list") : ""}){own.shipped ? tr(", in place of PiLight's own") : ""}.</span>
          <span className="spacer" />
          <button className="btn small" onClick={() => removeOwn(own)} title={tr("Take this device file off the list (your lasers keep their settings)")}>{tr("Remove from list")}</button>
        </div>
      )}
      {model.image && !imp && <img className="wiz-device-picture" src={model.image} alt="" />}
      {model.note && <div className="warning">{model.note}</div>}
      {!model.verified && !imp && <div className="muted-text">{UNVERIFIED_NOTE}</div>}
      {m && <Summary m={m} />}
      <LbdevButton dev={dev} set={setDev} onVendor={addMaker} />
      <div className="row">
        <button className="btn small" title={tr("PiLight's online list of laser devices: lasers newer than this PiLight")} onClick={() => setState({ deviceOnline: true })}>{tr("Not listed? Look Online…")}</button>
        <span className="spacer" />
        <button className="btn primary" disabled={!m} onClick={() => m && onPick(m)}>{tr("Next")}</button>
      </div>
    </div>
  );
}

/** base64 → bytes */
function b64bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------- LightBurn file


// ---------------------------------------------------------------- custom


// ---------------------------------------------------------------- connection

/** The connection step is filled in enough to go on: a connection is chosen, and a network one has its IP address. */
function connReady(m: Machine): boolean {
  const links = linksFor(m);
  if (!Object.keys(links).length) return true; // virtual or file-only: nothing to choose
  if (!m.link || !links[m.link]) return false;
  return m.link === "usb" || isIp(m.address ?? "");
}

/** The wizard's Connection step; Device Settings ▸ Machine ▸ Connection shows it too (`auto` off: no test by itself on
 *  opening the settings). */
export function ConnectStep({ m, up, onTested, auto = true }: { m: Machine; up: (p: Partial<Machine>) => void; onTested: (ok: boolean | null) => void; auto?: boolean }) {
  const links = linksFor(m);
  // in Device Settings a laser saved before the wizard asked shows the connection it uses (`linkOf`)
  const guess = auto ? undefined : linkOf(m);
  const link = m.link && links[m.link] ? m.link : guess && links[guess] ? guess : undefined;
  const [ports, setPorts] = useState<{ name: string; desc: string }[]>([]);
  const [test, setTest] = useState<{ busy?: boolean; ok?: boolean; text: string; fix?: ConnKind } | null>(null);
  const connected = useStore((s) => s.connected);
  const current = useStore((s) => s.machine);
  const scan = () => api.listPorts().then(setPorts).catch(() => setPorts([]));
  // USB as a serial port (GRBL, xTool D1…), or as a network adapter (xTool galvos: found by PiLight)
  const usbPort = link === "usb" && m.connKind === "serial";
  const usbNet = link === "usb" && m.connKind !== "serial";
  useEffect(() => { if (usbPort) scan(); }, [usbPort]);
  // a changed connection makes the last test result stale
  useEffect(() => setTest(null), [link, m.address]);
  useEffect(() => onTested(test && !test.busy ? !!test.ok : null), [test]);
  // lasers on the network nearby, for "Find it on the network"
  const [near, setNear] = useState<NetLaser[] | null>(null);
  const [looking, setLooking] = useState(false);
  // test by itself once a whole IP address is typed (and on picking a found laser); hooks stay above the early return
  const autoRun = useRef<null | (() => void)>(null);
  useEffect(() => {
    const t = setTimeout(() => autoRun.current?.(), 700);
    return () => clearTimeout(t);
  }, [link, m.connKind, m.address]);
  const lookNearby = async () => {
    setLooking(true);
    setNear(await api.findNetworkLasers().then((n) => n.lasers).catch(() => []));
    setLooking(false);
  };
  // lasers that don't connect get their fixed connection type; a laser with only one way to connect gets that one
  useEffect(() => {
    if (!auto) return; // Device Settings changes nothing by itself
    const ls = Object.keys(links) as LinkKind[];
    if (!ls.length) up({ connKind: connKindsFor(m)[0][0], link: undefined, address: "" });
    else if (ls.length === 1 && !link) {
      // nothing to ask: take the only connection (a port is still picked below for USB serial)
      const l = ls[0], kind = links[l]!;
      up({ link: l, connKind: kind, address: l === "usb" && kind !== "serial" ? USB_ADDRESS : kind === m.connKind ? m.address : "" });
    }
  }, []);
  // the port box keeps what's typed (even empty) while the address drops a default :23. Until then it shows the port
  // the laser's device file names for this connection (the Ray5 mini's Wi-Fi is on 8847); an address saved without a
  // port is on 23
  const [typedPort, setPortText] = useState<string | null>(() => { const [ip, port] = (m.address ?? "").split(":"); return port ?? (isIp(ip) ? "23" : null); });
  const portText = typedPort ?? String(devicePort(m, link) ?? 23);

  // virtual and file-only lasers don't connect: just say what happens
  if (!Object.keys(links).length) {
    return (
      <div className="wiz-form">
        {m.connKind === "file"
          ? ownJobFile(m)
            ? <p className="wiz-lead">{tr("LaserDog can't connect to this laser. It saves each job as the laser's own file, for you to carry to the laser on a USB stick.")}</p>
            : <p className="wiz-lead">{tr("LaserDog saves each job as a G-code file, with the laser's own start and end code, for you to send with")}{" "}{m.maker ? tr("{maker}'s", { maker: m.maker }) : tr("the manufacturer's")}{" "}{tr("app or copy to the laser.")}</p>
          : <p className="wiz-lead">{tr("This laser shows its jobs burning in the Virtual Laser window.")}</p>}
        <Summary m={m} />
      </div>
    );
  }

  const choose = (l: LinkKind) => {
    const kind = links[l]!;
    // keep the address when it still fits (a port for USB, an IP address for the network)
    if (l === "usb" && kind !== "serial") return up({ link: l, connKind: kind, address: USB_ADDRESS });
    const keep = (l === "usb") === (m.connKind === "serial") && kind === m.connKind && !isUsbAddress(m.address);
    up({ link: l, connKind: kind, address: keep ? m.address : "" });
  };
  // GRBL over the network: IP address plus port (23 unless the laser's device file or the user says otherwise)
  const tcp = m.connKind === "tcp" && link !== "usb";
  const [ip] = (m.address ?? "").split(":");
  const setAddr = (ip: string, port = portText) => up({ address: port && port !== "23" ? `${ip.trim()}:${port}` : ip.trim() });
  const ipBad = !!ip && !isIp(ip);
  const canTest = usbNet || (link === "usb" ? !!m.address : isIp(m.address ?? ""));
  const runTest = async () => {
    setTest({ busy: true, text: usbNet ? tr("Looking for the laser on USB…") : link === "usb" ? (tr("Asking the laser on") + " ") + m.address + "…" : (tr("Looking for the laser at") + " ") + ip + "…" });
    try {
      // a GRBL laser on USB: find the speed it answers at, and use that (the Longer Nano is 57600)
      let mm = m;
      if (m.connKind === "serial" && capsFor(m).grblCommands && m.address) {
        const b = await api.serialBaud(m.address, m.baud).catch(() => null);
        if (b && b !== m.baud) { mm = { ...m, baud: b }; up({ baud: b }); }
      }
      const text = await api.testLink(mm.connKind!, mm.address ?? "", mm);
      setTest({ ok: true, text: mm.baud !== m.baud ? tr("{text} LaserDog will use {v} baud.", { text: String(text), v: String(mm.baud.toLocaleString()) }) : text });
    } catch (e) {
      const err = String(e);
      if (link === "usb" || /disconnect it first/i.test(err)) return setTest({ ok: false, text: err });
      // on the network: look for the connections PiLight knows at that address
      setTest({ busy: true, text: tr("That didn't answer. LaserDog is looking for the laser another way…") });
      try {
        const f = await api.findLink(m.address ?? "", m.connKind ?? "");
        const kind = f.connKind as ConnKind | undefined;
        const family = kind && familyFor(m, kind);
        if (kind && family) {
          // e.g. an xTool on the other xTool connection: switch to it (the user can't be expected to know which it is)
          up({ family, connKind: kind, address: (m.address ?? "").split(":")[0] });
          setTest({ ok: true, text: tr("Found it, and LaserDog will use that. {text}", { text: String(f.text) }) });
        } else if (kind) {
          setTest({ ok: false, text: f.text, fix: kind });
        } else {
          setTest({ ok: false, text: `${err} ${f.text}` });
        }
      } catch {
        setTest({ ok: false, text: err });
      }
    }
  };
  // a galvo card on USB is found by PiLight: test straight away, as for a typed IP address
  autoRun.current = auto && ((link && link !== "usb" && canTest) || (link === "usb" && m.connKind === "usb-galvo")) ? runTest : null;
  const pickNear = (n: NetLaser) => {
    const family = familyFor(m, n.connKind);
    if (family) up({ family, connKind: n.connKind, address: n.address });
    else if (n.connKind === "tcp" || n.connKind === "ruida") up({ connKind: n.connKind, address: n.address });
    setPortText(n.address.split(":")[1] ?? "23"); // the one it answered on
    setNear(null);
  };
  const fits = (n: NetLaser) => !n.usb && fitsFound(m, n.connKind);
  // a manufacturer's own protocol (its driver names the manufacturer's app) vs a plain GRBL network laser
  const makerApp = driverOf(m)?.makerApp;
  const brand = makerApp ? driverOf(m)!.label : "";
  const applyFound = (kind: ConnKind) => {
    const ip = (m.address ?? "").split(":")[0];
    if (kind === "tcp") { up({ controller: "grbl", family: "", connKind: "tcp", address: ip }); setPortText("23"); }
    else up({ controller: "xtool", family: kind === "xtool-v2" ? "xtool-v2" : "xtool-d", connKind: kind, address: ip });
    setTest({ ok: true, text: kind === "tcp" ? tr("Switched to a GRBL laser on the network. Test it again to check.") : tr("Switched to that xTool connection. Test it again to check.") });
  };

  return (
    <div className="wiz-form">
      {Object.keys(links).length > 1 ? (
        <>
          <p className="wiz-lead">{tr("How is the laser connected?")}</p>
          <label className="field">
            <span className="field-label">{tr("Connection")}</span>
            <PopSelect
              value={link ?? ""}
              placeholder={tr("Choose…")}
              onChange={(v) => choose(v as LinkKind)}
              options={(Object.keys(LINK_LABEL) as LinkKind[]).map((l) => ({ value: l, label: LINK_LABEL[l], disabled: !links[l], detail: links[l] ? undefined : tr("not on this laser") }))}
            />
          </label>
        </>
      ) : (
        // only one way to connect (BSL galvos: USB): nothing to ask
        <p className="wiz-lead">{link ? tr("This laser connects by {v}.", { v: String(LINK_LABEL[link]) }) : tr("Connecting…")}</p>
      )}
      {usbNet && (
        <div className="muted-text">{tr("Plug the laser into this computer with its USB cable and switch it on. LaserDog finds it by itself")}{m.connKind === "usb-galvo" ? tr(": there's no port to pick.") : (" " + tr("when connecting."))}</div>
      )}
      {usbPort && (
        <>
          <label className="field">
            <span className="field-label">{tr("USB port")}</span>
            <div className="row">
              <PopSelect
                className="grow"
                value={m.address ?? ""}
                onChange={(v) => up({ address: v })}
                options={[
                  { value: "", label: tr("Choose when connecting") },
                  ...ports.map((p) => ({ value: p.name, label: p.name, detail: p.desc || undefined })),
                  ...(m.address && !ports.some((p) => p.name === m.address) ? [{ value: m.address, label: m.address }] : []),
                ]}
              />
              <button className="icon-btn" title={tr("Look for ports again")} onClick={scan}>↻</button>
            </div>
          </label>
          {/* the speed is one of the driver's settings (lasers on no driver: GRBL-style, so yes) */}
          {(!driverOf(m) || !!driverOf(m)!.settings.baud) && (
            <label className="field">
              <span className="field-label">{tr("Speed (baud)")}</span>
              <PopSelect
                value={String(m.baud)}
                onChange={(v) => up({ baud: +v })}
                options={[...new Set([115200, 57600, 230400, 250000, 460800, 921600, 500000, 1000000, 9600, m.baud])].map((b) => ({ value: String(b), label: b.toLocaleString(), detail: b === 115200 ? tr("most lasers") : undefined }))}
              />
            </label>
          )}
          <div className="muted-text">{tr("Plug the laser in and switch it on to see its port. Test link tries the other speeds by itself if the laser doesn't answer.")}</div>
        </>
      )}
      {link && link !== "usb" && (
        <>
          <div className={tcp ? "grid-ip" : ""}>
            <label className="field">
              <span className="field-label">{tr("IP address")}</span>
              <input autoFocus className="wide" placeholder="e.g. 192.168.1.50" value={ip ?? ""} onChange={(e) => setAddr(e.target.value)} />
            </label>
            {tcp && (
              <label className="field">
                <span className="field-label">{tr("Port")}</span>
                <input inputMode="numeric" value={portText} onChange={(e) => { const v = e.target.value.replace(/\D/g, "").slice(0, 5); setPortText(v); setAddr(ip ?? "", v); }} />
              </label>
            )}
          </div>
          {ipBad
            ? <div className="err muted-text">{tr("That isn't an IP address: four numbers 0–255 with dots, like 192.168.1.50.")}</div>
            : <div className="muted-text">
                {brand ? tr("Don't know it? Let LaserDog look, or find it in {brand}'s app (device info).", { brand: String(brand) }) : tr("Don't know it? Let LaserDog look, or find it on the laser's screen or your router's list of devices.")}
                {link === "ethernet" ? (" " + tr("Plug the laser into your router or network switch.")) : (" " + tr("The laser has to be on the same Wi-Fi network as this computer."))}
              </div>}
          <div className="row">
            <button className="btn" disabled={looking} onClick={lookNearby} title={tr("Looks for lasers on this computer's network. Nothing moves")}>{looking ? tr("Looking…") : tr("Find it on the network")}</button>
            {looking && <span className="muted-text">{tr("A few seconds…")}</span>}
            {near && !near.filter(fits).length && <span className="muted-text">{tr("No")}{" "}{brand || (m.controller === "ruida" ? tr("Ruida controller") : tr("GRBL laser"))}{" "}{tr("answered on this network. Is it switched on and on the same network?")}</span>}
          </div>
          {near && near.filter(fits).map((n) => (
            <button key={`${n.address}-${n.connKind}`} className="wiz-found" onClick={() => pickNear(n)}>
              <b>{n.connKind === "tcp" ? tr("GRBL laser · {model}", { model: String(n.model) }) : n.connKind === "aliencell" || n.connKind === "ruida" ? n.model : n.connKind === "xtool-wifi" ? `xTool ${n.model}`.trim() : tr("Unknown xTool laser")}</b>
              <span>{tr("At")}{" "}{n.address}</span>
            </button>
          ))}
        </>
      )}
      {link && (
        <div className="row link-test">
          <button className="btn" disabled={!canTest || test?.busy} onClick={runTest} title={tr("Check LaserDog can reach the laser. Nothing moves or fires")}>
            {test?.busy ? tr("Testing…") : tr("Test link")}
          </button>
          {test && <span className={test.busy ? "muted-text" : test.ok ? "ok" : "err"}>{test.text}</span>}
          {test?.fix && !test.busy && <button className="btn" onClick={() => applyFound(test.fix!)}>{test.fix === "tcp" ? tr("Use it as a GRBL laser") : tr("Use that connection")}</button>}
          {test && !test.ok && !test.busy && connected && /disconnect it first/i.test(test.text) && (
            <button className="btn" onClick={async () => { if (await disconnectLaser()) runTest(); }}>{tr("Disconnect")}{" "}{current?.name ?? tr("it")}{" "}{tr("and test")}</button>
          )}
          {!test && !canTest && <span className="muted-text">{link === "usb" ? tr("Choose the port to test it.") : tr("Enter the IP address to test it.")}</span>}
        </div>
      )}
      {/* Device Settings is that place, and has the rest beside it */}
      {auto && <div className="muted-text">{tr("You can change this later in Device Settings if the connection changes.")}</div>}
      {auto && <Summary m={m} />}
    </div>
  );
}
