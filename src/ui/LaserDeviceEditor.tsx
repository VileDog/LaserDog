// The Laser Device Editor (docs/PIDEV.md §11): describe a laser PiLight doesn't know as a laser device file
// (.pidev), from scratch, a LightBurn file, another device file, or a laser already set up. It works on device.json
// itself; the driver's settings form comes from its descriptor (pidev/drivers.ts). Saved devices go into Add
// Laser's list like any other, and can be saved as a file to share or ship. In Add Laser it is "Set it up myself";
// Device Settings ▸ Edit Device… opens it on its own.
import { t as tr } from "../lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { open as openFile } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { setState, toast, useStore } from "../lib/store";
import { catalog, rememberMachine } from "../lib/machineSettings";
import { LASER_CATALOG, fromCatalog, xtoolProfileFor } from "../lib/laserCatalog";
import { LIGHTBURN_EXTENSIONS, readLightBurnFile } from "../lib/lbvendor";
import type { LbDevice } from "../lib/lbdev";
import { chooseManufacturerSettings } from "../lib/jczFiles";
import { DRIVERS, LASER_FIELDS, STANDARD_FIELDS, driverById, driverFields, driverOptions, type DriverDescriptor } from "../lib/pidev/drivers";
import { PICTURE_TYPES, checkDevice, deviceModels, readPidev } from "../lib/pidev/load";
import { blankDevice, deviceFromMachine, galvoToDevice, nextVersion, startingProfile, suggestId, type Files } from "../lib/pidev/write";
import type { GalvoSettings, LaserKind, Machine } from "../lib/types";
import type { Installed } from "../lib/pidev/installed";
import { fromLabel, onlineState, type OnlineEntry } from "../lib/pidev/online";
import { shareMaterials, type SharedMaterial } from "../lib/sharedLasers";
import { DEFAULT_SETTINGS } from "../lib/library";
import { PopSelect, Segmented, Toggle } from "./fields";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
export interface DevicePackage { json: Json; files: Files }

const KINDS: [LaserKind, string][] = [["diode", tr("Diode")], ["co2", tr("CO2")], ["fiber", tr("Fiber")], ["mopa", tr("MOPA")], ["uv", tr("UV")]];
const LINKS: [string, string][] = [["usb", "USB"], ["wifi", tr("Wi-Fi")], ["ethernet", tr("Ethernet")], ["file", tr("Saved G-code file")]];
const STEPS = [["start", tr("Start from")], ["name", tr("Name it")], ["laser", tr("The laser")], ["driver", tr("Driver")], ["connect", tr("Connections")], ["more", tr("More")], ["check", tr("Check and save")]] as const;
type StepId = (typeof STEPS)[number][0];

/** Field names for the layer field checklist. */
const FIELD_LABEL: Record<string, string> = {
  speed: tr("Speed"), power: tr("Power"), powerMin: tr("Min power"), passes: tr("Passes"), interval: tr("Line interval"), scanAngle: tr("Scan angle"),
  overscan: tr("Overscan"), bidir: tr("Bidirectional fill"), dither: tr("Dithering"), airAssist: tr("Air assist"), airLevel: tr("Air strength"),
  zOffset: tr("Z offset"), zStep: tr("Z step per pass"), frequency: tr("Frequency"), qPulse: tr("Q-pulse"), laserSource: tr("Laser source"),
  wobble: tr("Wobble"), crosshatch: tr("Crosshatch"), tabs: tr("Tabs"), overcut: tr("Overcut"), leadIn: tr("Lead-in"), perforate: tr("Perforate"),
};

/** device.json with a dotted path set (undefined removes it; emptied objects go too). */
function setPath(j: Json, path: string, v: unknown): Json {
  const out = structuredClone(j);
  const ks = path.split(".");
  const chain: Json[] = [out];
  let o = out;
  for (const k of ks.slice(0, -1)) {
    if (typeof o[k] !== "object" || o[k] === null || Array.isArray(o[k])) o[k] = {};
    o = o[k];
    chain.push(o);
  }
  const last = ks[ks.length - 1];
  if (v === undefined) delete o[last];
  else o[last] = v;
  for (let i = chain.length - 1; i > 0; i--) if (!Object.keys(chain[i]).length) delete chain[i - 1][ks[i - 1]];
  return out;
}
const get = (j: Json, path: string) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), j);

/** A machine from a LightBurn laser, on PiLight's plain profile for its kind. */
function lbMachine(d: LbDevice): Machine {
  const kind = d.patch.kind ?? (d.patch.motion === "galvo" ? "fiber" : "diode");
  const base = catalog().find((m) => m.id === ({ diode: "diode-10w", co2: "co2-60w", fiber: "fiber-30w", mopa: "mopa-60w", uv: "uv-5w" } as Record<string, string>)[kind]) ?? catalog()[0];
  return { ...base, family: "", ...d.patch, name: d.name };
}

/** A laser the user has, as a device to start from (their own manufacturer and model, or its name). */
export function packageFromMachine(m: Machine): DevicePackage {
  const entry = LASER_CATALOG.find((c) => c.maker === m.maker)?.models.find((x) => x.model === m.model);
  const w = deviceFromMachine(catalog(), m, {
    manufacturer: m.maker ?? "", model: m.model ?? m.name, watts: entry?.powers.length ? entry.powers : [m.watts], about: entry?.note,
  }, { xtool: xtoolProfileFor(m) ?? undefined });
  return { json: { ...w.json, id: "", author: "" }, files: w.files };
}

/** Share This Laser: the laser as a device someone else can import, named as the user named it, with its USB card's
 *  ids and (if chosen) the user's material settings for it. */
export function sharePackage(m: Machine, maker: string, model: string, opts: { usb?: { vid: number; pid: number }; materials?: SharedMaterial[] } = {}): DevicePackage {
  const p = packageFromMachine({ ...m, maker: maker.trim(), model: model.trim() });
  const json = { ...p.json, id: suggestId(maker, model), manufacturer: maker.trim(), model: model.trim(), author: "" };
  const files: Files = { ...p.files };
  if (opts.usb && json.connect?.usb) json.connect = { ...json.connect, usb: { ...json.connect.usb, ids: [{ vid: hex4(opts.usb.vid), pid: hex4(opts.usb.pid) }] } };
  if (opts.materials?.length && m.watts) {
    const path = `materials/default-${m.watts}W.json`;
    files[path] = slim(opts.materials);
    json.materials = { source: maker.trim(), sets: { default: { byWatts: { [m.watts]: path } } } };
  }
  if (m.worksSent) json.verified = true;
  return { json, files };
}

export function LaserDeviceEditor({ start, preset, onAdd, onClose, stepBack }: {
  /** a device to edit (no Start step) */
  start?: DevicePackage | null;
  /** what Find my Laser read (controller, family, connection), for a laser it didn't know */
  preset?: Partial<Machine> | null;
  /** in Add Laser: the laser the saved device sets up, on to its connection and name */
  onAdd?: (m: Machine) => void;
  onClose?: () => void;
  /** set to go one step back; false when it's at its first step (Add Laser's Back then leaves it) */
  stepBack?: { current: (() => boolean) | null };
}) {
  const machines = useStore((s) => s.machines);
  const [pkg, setPkg] = useState<DevicePackage | null>(() => start ?? (preset ? fromPreset(preset) : null));
  const [step, setStep] = useState<StepId>(start || preset ? "name" : "start");
  const [idEdited, setIdEdited] = useState(!!start?.json?.id);
  const [loaded, setLoaded] = useState<DevicePackage | null>(null);
  const [lb, setLb] = useState<LbDevice[] | null>(null);
  const [busy, setBusy] = useState(false);
  const j = pkg?.json;
  const d: DriverDescriptor | undefined = j ? driverById(j.driver?.id) : undefined;
  const set = (path: string, v: unknown) => setPkg((p) => {
    if (!p) return p;
    let json = setPath(p.json, path, v);
    // the id follows the manufacturer and model until someone types one
    if (!idEdited && (path === "manufacturer" || path === "model")) json = { ...json, id: suggestId(json.manufacturer, json.model) };
    return { ...p, json };
  });
  const begin = (p: DevicePackage, keepId = false) => {
    const json = keepId ? p.json : { ...p.json, id: suggestId(p.json.manufacturer ?? "", p.json.model ?? "") };
    setPkg({ ...p, json });
    setIdEdited(keepId);
    setStep("name");
  };
  const check = useMemo(() => (pkg ? checkDevice({ json: pkg.json, read: (p) => pkg.files[p], raw: (p) => (pkg.files[p] instanceof Uint8Array ? (pkg.files[p] as Uint8Array) : undefined) }) : null), [pkg]);
  const picture = useMemo(() => {
    const b = j?.image ? pkg?.files[j.image] : undefined;
    const type = j?.image ? PICTURE_TYPES[String(j.image).split(".").pop()!.toLowerCase()] : undefined;
    return b instanceof Uint8Array && type ? URL.createObjectURL(new Blob([b as BlobPart], { type })) : undefined;
  }, [pkg?.files, j?.image]);
  useEffect(() => () => { if (picture) URL.revokeObjectURL(picture); }, [picture]);
  const choosePicture = async () => {
    const p = await openFile({ filters: [{ name: "Picture", extensions: Object.keys(PICTURE_TYPES) }] });
    if (!p || Array.isArray(p) || !pkg) return;
    const bytes = Uint8Array.from(atob(await api.readB64(p)), (c) => c.charCodeAt(0));
    if (bytes.length > 2_000_000) return toast(tr("That picture is over 2 MB: a smaller one, please (about 600 pixels across is plenty)."), "error");
    const name = `picture.${p.split(".").pop()!.toLowerCase()}`;
    const files = { ...pkg.files };
    if (pkg.json.image) delete files[pkg.json.image];
    setPkg({ json: { ...pkg.json, image: name }, files: { ...files, [name]: bytes } });
  };
  const dropPicture = () => {
    if (!pkg?.json.image) return;
    const files = { ...pkg.files };
    delete files[pkg.json.image];
    setPkg({ json: { ...pkg.json, image: undefined }, files });
  };
  const at = STEPS.findIndex(([s]) => s === step);
  const nextStep = () => setStep(STEPS[Math.min(at + 1, STEPS.length - 1)][0]);
  const first = STEPS.findIndex(([s]) => s === (start || preset ? "name" : "start"));
  if (stepBack) stepBack.current = () => (at > first ? (setStep(STEPS[at - 1][0]), true) : false);

  // ---- starting points
  const fromLightBurn = async () => {
    const p = await openFile({ filters: [{ name: "LightBurn file (.lbdev, .lbvendor, .lbzip)", extensions: LIGHTBURN_EXTENSIONS }] });
    if (!p || Array.isArray(p)) return;
    try {
      const r = await readLightBurnFile(p, api.readText, async (f) => Uint8Array.from(atob(await api.readB64(f)), (c) => c.charCodeAt(0)));
      if (r.devices.length === 1) takeLb(r.devices[0], r.vendor?.maker);
      else setLb(r.devices.map((x) => ({ ...x, maker: r.vendor?.maker } as LbDevice & { maker?: string })));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };
  const takeLb = (x: LbDevice, maker?: string) => {
    const w = deviceFromMachine(catalog(), lbMachine(x), { manufacturer: maker ?? "", model: x.name });
    begin({ json: { ...w.json, author: "" }, files: w.files });
    if (x.notes.length) toast(x.notes.join(" "));
  };
  const fromPidev = async () => {
    const p = await openFile({ filters: [{ name: "LaserDog laser device", extensions: ["pidev"] }] });
    if (!p || Array.isArray(p)) return;
    try {
      const dev = await readPidev(Uint8Array.from(atob(await api.readB64(p)), (c) => c.charCodeAt(0)), p);
      const files: Files = {};
      collectFiles(dev.json, dev.read, files, dev.raw);
      setLoaded({ json: dev.json, files });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  // ---- save
  const install = async (andAdd: boolean) => {
    if (!pkg || !check || check.errors.length) return;
    setBusy(true);
    try {
      const { installDevice } = await import("../lib/pidev/installed");
      const dev = await installDevice(forSaving(pkg.json), pkg.files);
      const { maker, models } = deviceModels(dev);
      const model = models.find((m) => m.variant === undefined || (dev.json.variants ?? []).find((v: Json) => v.default)?.label === m.variant) ?? models[0];
      if (andAdd && onAdd) {
        const m = fromCatalog(catalog(), maker, model, model.powers[0]);
        if (m) onAdd(preset ? { ...m, ...pick(preset, ["connKind", "address", "link", "baud", "family"]) } : m);
      } else {
        toast(tr("Saved the {maker} {model} device: it's in Add Laser's list.", { maker: String(maker), model: String(dev.json.model) }));
        onClose?.();
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  };
  const saveFile = async () => {
    if (!pkg || !check || check.errors.length) return;
    const { saveDeviceFile } = await import("../lib/pidev/installed");
    try {
      const path = await saveDeviceFile(forSaving(pkg.json), pkg.files);
      if (path) { toast(tr("Saved {v}.", { v: String(path.split(/[\\/]/).pop()) })); api.revealFile(path).catch(() => {}); }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  return (
    <div className="device-editor">
      <nav className="prefs-tabs">
        {STEPS.filter(([s]) => s !== "start" || !start).map(([s, label]) => (
          <button key={s} className={s === step ? "on" : ""} disabled={!pkg && s !== "start"} onClick={() => setStep(s)}>{label}</button>
        ))}
      </nav>
      <div className="device-editor-body">
        {step === "start" && (
          <div className="wiz-form">
            <p className="wiz-lead">{tr("Describe the laser once, as a laser device file. It joins Add Laser's list, and you can share it.")}</p>
            <div className="device-starts">
              <button className="btn" onClick={() => begin({ json: blankDevice("grbl", "diode", catalog()), files: {} })}>{tr("Start from scratch")}</button>
              <button className="btn" onClick={fromLightBurn} title={tr("A LightBurn device file (.lbdev), manufacturer file (.lbvendor) or settings bundle (.lbzip)")}>{tr("From a LightBurn file…")}</button>
              <button className="btn" onClick={fromPidev}>{tr("From a laser device file (.pidev)…")}</button>
            </div>
            {lb && (
              <label className="field">
                <span className="field-label">{tr("The file has")}{" "}{lb.length}{" "}{tr("lasers: which one?")}</span>
                <PopSelect value="" onChange={(v) => takeLb(lb[+v], (lb[+v] as { maker?: string }).maker)} options={[{ value: "", label: tr("Choose…") }, ...lb.map((x, i) => ({ value: String(i), label: x.name }))]} />
              </label>
            )}
            {loaded && (
              <div className="wiz-summary">
                <div><span>{tr("Read")}</span>{loaded.json.manufacturer} {loaded.json.model}{tr(", version")}{" "}{loaded.json.version}</div>
                <div className="row">
                  <button className="btn" onClick={() => begin({ json: { ...loaded.json, version: nextVersion(loaded.json.version) }, files: loaded.files }, true)} title={tr("Same device, next version: lasers set up from it take its new values")}>{tr("Edit it (version")}{" "}{nextVersion(loaded.json.version)})</button>
                  <button className="btn" onClick={() => begin({ json: { ...loaded.json, version: "1.0.0", model: `${loaded.json.model} (mine)`, verified: undefined }, files: loaded.files })} title={tr("A device of its own, with a new id: the two never depend on each other")}>{tr("Make a new device based on it")}</button>
                </div>
              </div>
            )}
            {machines.some((m) => !m.virtualLaser) && (
              <label className="field">
                <span className="field-label">{tr("From one of my lasers")}</span>
                <PopSelect value="" onChange={(id) => { const m = machines.find((x) => x.id === id); if (m) begin(packageFromMachine(m)); }} options={[{ value: "", label: tr("Choose…") }, ...machines.filter((m) => !m.virtualLaser).map((m) => ({ value: m.id, label: m.name }))]} />
              </label>
            )}
          </div>
        )}

        {j && step === "name" && (
          <div className="wiz-form">
            <p className="wiz-lead">{tr("Who makes it, and what is it called? (Built it yourself? Put your own name.)")}</p>
            <div className="grid2">
              <Text label={tr("Manufacturer")} value={j.manufacturer} onChange={(v) => set("manufacturer", v)} />
              <Text label={tr("Model")} value={j.model} onChange={(v) => set("model", v)} />
              <Text label={tr("Written by")} value={j.author ?? ""} onChange={(v) => set("author", v || undefined)} hint={tr("You, or the manufacturer")} />
              <Text label={tr("Support page (optional)")} value={j.supportUrl ?? ""} onChange={(v) => set("supportUrl", v || undefined)} />
            </div>
            <div className="field">
              <span className="field-label">{tr("Picture (optional, shown in Add Laser)")}</span>
              <div className="row device-picture">
                {picture && <img src={picture} alt="" />}
                <button className="btn small" onClick={choosePicture}>{picture ? tr("Change…") : tr("Choose…")}</button>
                {picture && <button className="btn small" onClick={dropPicture}>{tr("Remove")}</button>}
              </div>
            </div>
            <label className="field">
              <span className="field-label">{tr("About it (shown when it's picked)")}</span>
              <textarea rows={2} value={j.about ?? ""} onChange={(e) => set("about", e.target.value || undefined)} />
            </label>
            <div className="grid2">
              <Text label={tr("Device id")} value={j.id} onChange={(v) => { setIdEdited(true); set("id", v); }} hint={tr("Never reused: a manufacturer uses its web address backwards (com.example.model)")} />
              <Text label={tr("Version")} value={j.version} onChange={(v) => set("version", v)} hint={tr("Higher versions replace lower ones")} />
            </div>
          </div>
        )}

        {j && step === "laser" && (
          <div className="wiz-form">
            <div className="field">
              <span className="field-label">{tr("Laser type")}</span>
              <Segmented<LaserKind> value={j.laser.kind} onChange={(k) => {
                let json = setPath(j, "laser.kind", k);
                // a driver that can't drive it: the first one that can
                if (!d?.kinds.includes(k)) json = { ...json, driver: { id: DRIVERS.find((x) => x.kinds.includes(k))!.id } };
                const nd = driverById(json.driver.id)!;
                if (!nd.motion.includes(json.laser.motion)) json = setPath(json, "laser.motion", nd.motion[0]);
                setPkg({ ...pkg!, json });
              }} options={KINDS} />
            </div>
            {d && d.motion.length > 1 && (
              <div className="field">
                <span className="field-label">{tr("Motion")}</span>
                <Segmented<string> value={j.laser.motion} onChange={(v) => set("laser.motion", v)} options={[["gantry", tr("Gantry (XY)")], ["galvo", tr("Galvo (scan head)")]]} />
              </div>
            )}
            <div className="grid2">
              <Text label={tr("Power choices (W)")} value={(j.laser.watts ?? []).join(", ")} onChange={(v) => set("laser.watts", v.split(/[,\s]+/).map(Number).filter((x) => x > 0))} hint={tr("The first is the default, e.g. 10, 20, 40")} />
              <span />
              <NumIn label={j.laser.motion === "galvo" ? tr("Field width (mm)") : tr("Work area width (mm)")} value={j.laser.workArea?.x} onChange={(v) => set("laser.workArea.x", v)} />
              <NumIn label={j.laser.motion === "galvo" ? tr("Field depth (mm)") : tr("Work area depth (mm)")} value={j.laser.workArea?.y} onChange={(v) => set("laser.workArea.y", v)} />
              <NumIn label={tr("Max height (mm, optional)")} value={j.laser.maxHeight} onChange={(v) => set("laser.maxHeight", v)} />
              <NumIn label={tr("Beam spot (mm, optional)")} value={j.laser.spot} onChange={(v) => set("laser.spot", v)} />
            </div>
            <div className="field">
              <span className="field-label">{tr("Origin (where X0 Y0 is)")}</span>
              <Segmented<string> value={j.laser.workArea?.origin ?? (j.laser.motion === "galvo" ? "center" : "frontLeft")} onChange={(v) => set("laser.workArea.origin", v)} options={[["rearLeft", tr("Rear left")], ["rearRight", tr("Rear right")], ["frontLeft", tr("Front left")], ["center", tr("Center")]]} />
            </div>
            <div className="wiz-toggles">
              {([["zAxis", tr("Motorized Z")], ["autoFocus", tr("Auto focus")], ["camera", tr("Camera")], ["rotary", tr("Rotary")], ["airAssist", tr("Air assist")]] as const).map(([k, label]) => (
                <Toggle key={k} label={label} value={!!j.laser.features?.[k]} onChange={(v) => set(`laser.features.${k}`, v || undefined)} />
              ))}
              <Toggle label={tr("Fixed power (the layer pane has no Power)")} value={(j.layerFields?.hide ?? []).includes("power")} onChange={(v) => set("layerFields.hide", toggleIn(j.layerFields?.hide, "power", v))} />
            </div>
          </div>
        )}

        {j && d && step === "driver" && <DriverStep j={j} d={d} files={pkg!.files} setPkg={(json, files) => setPkg({ json, files: files ?? pkg!.files })} />}

        {j && d && step === "connect" && (
          <div className="wiz-form">
            <p className="wiz-lead">{tr("How does it connect? Tick every way it can; LaserDog starts on the one you pick.")}</p>
            <div className="wiz-toggles">
              {LINKS.filter(([l]) => d.links.includes(l as never)).map(([l, label]) => (
                <Toggle key={l} label={label} value={j.connect?.[l] !== undefined} onChange={(v) => {
                  let json = setPath(j, `connect.${l}`, v ? {} : undefined);
                  const on = LINKS.map(([x]) => x).filter((x) => json.connect?.[x] !== undefined);
                  if (!on.includes(json.connect?.start)) json = setPath(json, "connect.start", on[0]);
                  setPkg({ ...pkg!, json });
                }} />
              ))}
            </div>
            <div className="field">
              <span className="field-label">{tr("Starts on")}</span>
              <Segmented<string> value={j.connect?.start ?? ""} onChange={(v) => set("connect.start", v)} options={LINKS.filter(([l]) => j.connect?.[l] !== undefined) as [string, string][]} />
            </div>
            {j.connect?.usb !== undefined && (
              <UsbIds ids={j.connect.usb.ids ?? []} galvo={!!d.galvoCard} onChange={(ids) => set("connect.usb.ids", ids.length ? ids : undefined)} />
            )}
            {d.id === "grbl" && (
              <Text label={tr("What its controller says when it starts (optional)")} value={(j.connect?.grblBanner ?? []).join(", ")} onChange={(v) => set("connect.grblBanner", v.trim() ? v.split(/\s*,\s*/).filter(Boolean) : undefined)} hint={tr("Words from its start-up line, e.g. OLF for Ortur, so Find my Laser can name it")} />
            )}
          </div>
        )}

        {j && d && step === "more" && <MoreStep j={j} d={d} set={set} files={pkg!.files} setPkg={(json, files) => setPkg({ json, files: files ?? pkg!.files })} />}

        {j && step === "check" && check && (
          <div className="wiz-form">
            {check.errors.length ? (
              <div className="device-problems">
                <b>{tr("Fix these first:")}</b>
                <ul>{check.errors.map((e) => <li key={e}>{e}</li>)}</ul>
              </div>
            ) : (
              <p className="wiz-lead">{tr("The")}{" "}{j.manufacturer} {j.model}{" "}{tr("is ready")}{j.variants?.length ? (" " + tr("({length} versions)", { length: String(j.variants.length) })) : ""}.</p>
            )}
            {check.warnings.length > 0 && <div className="muted-text">{tr("Ignored:")}{" "}{check.warnings.join("; ")}</div>}
            <div className="muted-text">{tr("It stays on this computer until you share it. It shows as “unverified” until it has run a job.")}</div>
            <div className="row">
              <span className="spacer" />
              <button className="btn" disabled={!!check.errors.length} onClick={saveFile}>{tr("Save the device file…")}</button>
              {onAdd
                ? <button className="btn primary" disabled={!!check.errors.length || busy} onClick={() => install(true)}>{tr("Add this laser")}</button>
                : <button className="btn primary" disabled={!!check.errors.length || busy} onClick={() => install(false)}>{tr("Save to Add Laser's list")}</button>}
            </div>
          </div>
        )}
        {pkg && step !== "check" && step !== "start" && (
          <div className="row"><span className="spacer" />{onClose && <button className="btn" onClick={onClose}>{tr("Cancel")}</button>}<button className="btn primary" onClick={nextStep}>{tr("Next")}</button></div>
        )}
      </div>
    </div>
  );
}

/** Find my Laser's reading as a starting device. */
function fromPreset(p: Partial<Machine>): DevicePackage {
  const kind = p.kind ?? "diode";
  const base = catalog().find((m) => m.id === ({ diode: "diode-10w", co2: "co2-60w", fiber: "fiber-30w", mopa: "mopa-60w", uv: "uv-5w" } as Record<string, string>)[kind]) ?? catalog()[0];
  const w = deviceFromMachine(catalog(), { ...base, ...p, kind } as Machine, { manufacturer: p.maker ?? "", model: p.model ?? "" });
  return { json: { ...w.json, id: "", author: "" }, files: w.files };
}

const pick = <T extends object>(o: T, keys: (keyof T)[]): Partial<T> => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]])) as Partial<T>;
const toggleIn = (list: string[] | undefined, k: string, on: boolean) => {
  const out = (list ?? []).filter((x) => x !== k);
  if (on) out.push(k);
  return out.length ? out : undefined;
};

/** Every package file a device refers to (lens files, camera data, materials), read for a copy of it. */
function collectFiles(j: Json, read: (p: string) => unknown, out: Files, raw?: (p: string) => Uint8Array | undefined) {
  const add = (p: unknown) => { if (typeof p === "string" && read(p) !== undefined) out[p] = read(p); };
  if (typeof j.image === "string" && raw?.(j.image)) out[j.image] = raw(j.image);
  for (const v of [j, ...(j.variants ?? []).map((x: Json) => ({ ...x.set }))]) {
    add(get(v, "corrections.lens.cor") ?? v["corrections.lens"]?.cor);
    add(get(v, "corrections.lens.calibration") ?? v["corrections.lens"]?.calibration);
    add(get(v, "driver.settings.camera") ?? v["driver.settings"]?.camera);
  }
  for (const set of Object.values((j.materials?.sets ?? {}) as Record<string, Json>)) for (const f of Object.values(set.byWatts ?? {})) add(f);
}

function Text({ label, value, onChange, hint }: { label: string; value: string; onChange: (v: string) => void; hint?: string }) {
  return (
    <label className="field" title={hint}>
      <span className="field-label">{label}</span>
      <input value={value ?? ""} onChange={(e) => onChange(e.target.value)} placeholder={hint} />
    </label>
  );
}

/** A number that may be left empty (the driver's value then). */
function NumIn({ label, value, onChange, placeholder, hint }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; placeholder?: string; hint?: string }) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  // a value set from elsewhere (the manufacturer's files) shows
  useEffect(() => { if (Number(text) !== value && !(text.trim() === "" && value === undefined)) setText(value === undefined ? "" : String(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <label className="field" title={hint}>
      <span className="field-label">{label}</span>
      <input inputMode="decimal" value={text} placeholder={placeholder} onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        onChange(e.target.value.trim() === "" ? undefined : Number.isFinite(n) ? n : value);
      }} />
    </label>
  );
}

/** The driver, its profile (xTool) and its settings form, made from its descriptor; galvos read the manufacturer's files. */
/** The xTool driver's options and their choices, in words. */
const OPTION_LABEL: Record<string, string> = { rasterRules: tr("Fill and picture rules"), jobFormat: tr("Job format"), jobStart: tr("Starting a job"), camera: tr("Camera"), focus: tr("Measuring the material") };
const OPTION_VALUE: Record<string, string> = {
  x1: tr("X1"), pSeries: tr("P-series"), xf: tr(".xf file"), gcode: tr("Packed G-code"), liftTable: tr("Sets the table"), upload: tr("Plain upload (lid shut)"),
  auto: tr("The laser's cameras"), lidOpen: tr("Camera in the lid"), overview: tr("Fixed overview camera"), measure: tr("The laser's own"), bedLift: tr("IR sensor, bed raised"),
};

function DriverStep({ j, d, files, setPkg }: { j: Json; d: DriverDescriptor; files: Files; setPkg: (json: Json, files?: Files) => void }) {
  const s = j.driver.settings ?? {};
  const base = startingProfile(d, j.laser.kind, s.profile, catalog());
  // every driver is offered; one that can't drive this type of laser says which types it drives, and picking it
  // switches the laser type (Ruida is CO2 only, so it was missing while the type was still Diode)
  const kindName = (k: LaserKind) => KINDS.find(([v]) => v === k)?.[1] ?? k;
  const driverLabel = (x: DriverDescriptor) => (x.kinds.includes(j.laser.kind) ? x.name : `${x.name} (${x.kinds.map(kindName).join(", ")})`);
  const setS = (k: string, v: unknown) => setPkg(setPath(j, `driver.settings.${k}`, v));
  const galvo = !!d.galvoCard;
  const readMaker = async () => {
    const g = { ...(base?.galvo ?? {}) } as GalvoSettings;
    const r = await chooseManufacturerSettings(g);
    if (!r) return;
    const nf: Files = { ...files };
    const out = galvoToDevice(d, r.galvo, base?.galvo, nf, "lens");
    let json = setPath(j, "driver.settings", { ...s, ...out.settings });
    json = setPath(json, "corrections.lens", out.lens);
    json = setPath(json, "layerFields.ranges", { ...(j.layerFields?.ranges ?? {}), ...(out.ranges ?? {}) });
    if (r.workArea) json = setPath(setPath(json, "laser.workArea.x", r.workArea[0]), "laser.workArea.y", r.workArea[1]);
    setPkg(json, nf);
  };
  const value = (k: string) => (s[k] !== undefined ? s[k] : galvo ? (base?.galvo as Json)?.[k] ?? (base as Json)?.[k] : (base as Json)?.[k]);
  return (
    <div className="wiz-form">
      <label className="field">
        <span className="field-label">{tr("Driver (the controller inside)")}</span>
        <PopSelect value={d.id} onChange={(id) => {
          const nd = driverById(id)!;
          const profile = nd.profiles ? Object.keys(nd.profiles)[0] : undefined;
          let json = setPath(j, "driver", { id, ...(profile ? { settings: { profile } } : {}) });
          if (!nd.kinds.includes(json.laser.kind)) {
            json = setPath(json, "laser.kind", nd.kinds[0]);
            toast(tr("Laser type set to {v}: {label} drives {v2} lasers.", { v: String(kindName(nd.kinds[0])), label: String(nd.label), v2: String(nd.kinds.map(kindName).join(", ")) }));
          }
          if (!nd.motion.includes(json.laser.motion)) json = setPath(json, "laser.motion", nd.motion[0]);
          // links the new driver can't use go
          for (const l of ["usb", "wifi", "ethernet", "file"]) if (json.connect?.[l] !== undefined && !nd.links.includes(l as never)) json = setPath(json, `connect.${l}`, undefined);
          if (!json.connect?.[json.connect?.start]) json = setPath(json, "connect", { start: nd.links[0], [nd.links[0]]: {} });
          setPkg(json);
        }} options={DRIVERS.map((x) => ({ value: x.id, label: driverLabel(x) }))} />
      </label>
      {d.profiles && (
        <label className="field">
          <span className="field-label">{tr("Model family")}</span>
          <PopSelect value={s.profile ?? ""} onChange={(v) => setS("profile", v)} options={Object.keys(d.profiles).map((p) => ({ value: p, label: p.toUpperCase().replace(/-/g, " ") }))} />
        </label>
      )}
      {d.options && (
        <div className="grid2">
          {Object.entries(d.options).map(([k, o]) => {
            const given = driverOptions(d, s.profile)![k];
            const set = (v: string) => {
              const own = { ...(s.options ?? {}) };
              if (v === given) delete own[k];
              else own[k] = v;
              setS("options", Object.keys(own).length ? own : undefined);
            };
            return (
              <label key={k} className="field" title={o.hint}>
                <span className="field-label">{o.user?.label ?? OPTION_LABEL[k] ?? labelFor(k)}</span>
                <PopSelect value={s.options?.[k] ?? given} onChange={set} options={o.values.map((v) => ({ value: v, label: (o.user ? o.user.values[v] ?? v : OPTION_VALUE[v] ?? v) + (v === given ? (" " + tr("(the family's)")) : "") }))} />
              </label>
            );
          })}
        </div>
      )}
      {galvo && (
        <div className="field">
          <span className="field-label">{tr("Manufacturer's files")}</span>
          <div className="row">
            <span className="muted-text" style={{ flex: 1 }}>{j.corrections?.lens?.cor ? tr("Lens corrections read.") : tr("The markcfg file (and its .cor) from the laser's USB stick or the manufacturer's download set the scan head up.")}</span>
            <button className="btn small" onClick={readMaker}>{tr("Choose…")}</button>
          </div>
        </div>
      )}
      <div className="muted-text">{tr("Leave a setting empty for the driver's value (shown in gray).")}</div>
      <div className="grid2">
        {Object.entries(d.settings).filter(([k, spec]) => spec.type !== "object" && k !== "camera").map(([k, spec]) =>
          spec.type === "boolean" ? (
            <Toggle key={k} label={spec.hint ?? labelFor(k)} value={!!value(k)} onChange={(v) => setS(k, v)} />
          ) : spec.type === "number" ? (
            <NumIn key={k} label={labelFor(k)} hint={spec.hint} value={s[k]} placeholder={value(k) !== undefined ? String(value(k)) : ""} onChange={(v) => setS(k, v)} />
          ) : (
            <Text key={k} label={labelFor(k)} hint={spec.hint} value={s[k] ?? ""} onChange={(v) => setS(k, v || undefined)} />
          ),
        )}
      </div>
    </div>
  );
}

const SETTING_LABEL: Record<string, string> = {
  sMax: tr("Max power value (S)"), maxRate: tr("Max speed (mm/min)"), accel: tr("Acceleration (mm/s²)"), baud: tr("USB speed (baud)"),
  offsetX: tr("Offset X (mm)"), offsetY: tr("Offset Y (mm)"), angle: tr("Rotation (°)"), frameSpeed: tr("Frame speed (mm/s)"), jumpSpeed: tr("Jump speed (mm/s)"),
  minJumpDelay: tr("Min jump delay (µs)"), maxJumpDelay: tr("Max jump delay (µs)"), jumpDistanceLimit: tr("Jump distance limit (mm)"),
  laserOnDelay: tr("Laser on delay (µs)"), laserOffDelay: tr("Laser off delay (µs)"), endDelay: tr("End delay (µs)"), polygonDelay: tr("Polygon delay (µs)"),
  ticklePulseUs: tr("Tickle pulse (µs)"), tickleKhz: tr("Tickle frequency (kHz)"), fpkStartPower: tr("FPK start power (%)"), fpkIncrement: tr("FPK increment"), zStepsPerMm: tr("Powered Z (steps per mm, 0 = not known)"),
  fiberType: tr("Fiber type"), qPulse: tr("Q-pulse control"), pwm: tr("PWM power control"), tickle: tr("Tickle"),
  sourceOutput: tr("Source output (from 0, -1 = none)"), sourceHigh: tr("Source output high for blue"), irScale1: tr("Infrared scale, galvo 1 (%)"), irScale2: tr("Infrared scale, galvo 2 (%)"), jobOutput: tr("Output on during jobs (from 0, -1 = none)"),
};
const labelFor = (k: string) => {
  if (SETTING_LABEL[k]) return SETTING_LABEL[k];
  const w = k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return w.charAt(0).toUpperCase() + w.slice(1);
};

/** Optional: which layer fields show and their ranges, and the manufacturer's macros. */
function MoreStep({ j, d, set, files, setPkg }: { j: Json; d: DriverDescriptor; set: (path: string, v: unknown) => void; files: Files; setPkg: (json: Json, files?: Files) => void }) {
  const lf = j.layerFields ?? {};
  const listed = driverFields(d, j.laser.kind, j.laser.motion);
  const standard = STANDARD_FIELDS.filter((k) => !LASER_FIELDS.includes(k) || listed.has(k) || (j.laser.features?.zAxis && (k === "zOffset" || k === "zStep")));
  const optional = d.layerFields.optional.filter((k) => !standard.includes(k));
  const shown = (k: string) => (standard.includes(k) ? !(lf.hide ?? []).includes(k) : (lf.show ?? []).includes(k));
  const ranged = [...new Set(["speed", ...Object.keys(d.layerFields.limits)])].filter((k) => shown(k) || k === "speed");
  const macros: Json[] = j.macros ?? [];
  return (
    <div className="wiz-form">
      <p className="wiz-lead">{tr("Nothing here is needed: the driver's values work. Change them to fit this laser.")}</p>
      <div className="field">
        <span className="field-label">{tr("Layer settings it shows")}</span>
        <div className="device-fields">
          {[...standard, ...optional].map((k) => (
            <label key={k} className="toggle">
              <input type="checkbox" checked={shown(k)} onChange={(e) => (standard.includes(k) ? set("layerFields.hide", toggleIn(lf.hide, k, !e.target.checked)) : set("layerFields.show", toggleIn(lf.show, k, e.target.checked)))} />
              <span>{FIELD_LABEL[k] ?? k}</span>
            </label>
          ))}
        </div>
      </div>
      <div className="field">
        <span className="field-label">{tr("Ranges (empty: the driver's)")}</span>
        {ranged.map((k) => {
          const lim = d.layerFields.limits[k] ?? {};
          return (
            <div key={k} className="grid2 device-range">
              <NumIn label={tr("{v} from", { v: String(FIELD_LABEL[k] ?? k) })} value={lf.ranges?.[k]?.min} placeholder={lim.min !== undefined ? String(lim.min) : ""} onChange={(v) => set(`layerFields.ranges.${k}.min`, v)} />
              <NumIn label={tr("to")} value={lf.ranges?.[k]?.max} placeholder={lim.max !== undefined ? String(lim.max) : ""} onChange={(v) => set(`layerFields.ranges.${k}.max`, v)} />
            </div>
          );
        })}
      </div>
      <div className="field">
        <span className="field-label">{tr("Macros (Console buttons it comes with)")}</span>
        {macros.map((m, i) => (
          <div key={m.id ?? i} className="device-macro">
            <input value={m.name ?? ""} placeholder={tr("Name")} onChange={(e) => set("macros", macros.map((x, n) => (n === i ? { ...x, name: e.target.value } : x)))} />
            <textarea rows={2} value={m.gcode ?? ""} placeholder={tr("G-code")} onChange={(e) => set("macros", macros.map((x, n) => (n === i ? { ...x, gcode: e.target.value } : x)))} />
            <button className="btn small" onClick={() => set("macros", macros.length > 1 ? macros.filter((_, n) => n !== i) : undefined)}>{tr("Remove")}</button>
          </div>
        ))}
        <button className="btn small" onClick={() => set("macros", [...macros, { id: `m${Date.now().toString(36)}`, name: "", gcode: "" }])}>{tr("Add a macro")}</button>
      </div>
      {d.id === "grbl" && <CustomFieldsEdit j={j} set={set} />}
      <VariantsEdit j={j} d={d} files={files} setPkg={setPkg} />
      <MaterialsEdit j={j} files={files} setPkg={setPkg} />
      <PagesEdit j={j} set={set} />
      <Toggle label={tr("It has run jobs with LaserDog (verified)")} value={!!j.verified} onChange={(v) => set("verified", v || undefined)} />
    </div>
  );
}

const hex4 = (n: number) => `0x${n.toString(16).padStart(4, "0")}`;

/** USB vendor:product ids, typed or read from a laser that's plugged in (so Find my Laser can name it). */
function UsbIds({ ids, galvo, onChange }: { ids: { vid: string; pid: string }[]; galvo: boolean; onChange: (ids: { vid: string; pid: string }[]) => void }) {
  const shown = ids.map((x) => `${x.vid}:${x.pid}`).join(", ");
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const [found, setFound] = useState<{ label: string; vid: string; pid: string }[] | null>(null);
  const parse = (v: string) => v.split(/[,\s]+/).map((x) => x.match(/^(0x[0-9a-f]{1,4}):(0x[0-9a-f]{1,4})$/i)).filter(Boolean).map((m) => ({ vid: hex4(parseInt(m![1], 16)), pid: hex4(parseInt(m![2], 16)) }));
  const bad = text.trim() !== "" && parse(text).length !== text.split(/[,\s]+/).filter(Boolean).length;
  const look = async () => {
    const list = galvo
      ? (await api.findUsbLasers().catch(() => [])).map((u) => ({ label: `${u.maker} ${u.product}`.trim() || u.name, vid: hex4(u.vid), pid: hex4(u.pid) }))
      : (await api.listPorts().catch(() => [])).filter((p) => p.vid != null && p.pid != null).map((p) => ({ label: `${p.desc || tr("USB serial")} (${p.name})`, vid: hex4(p.vid!), pid: hex4(p.pid!) }));
    setFound(list);
  };
  const take = (f: { vid: string; pid: string }) => {
    if (!ids.some((x) => x.vid === f.vid && x.pid === f.pid)) onChange([...ids, { vid: f.vid, pid: f.pid }]);
    setFound(null);
  };
  return (
    <div className="field">
      <span className="field-label">{tr("USB ids (optional)")}</span>
      <div className="row">
        <input style={{ flex: 1 }} value={text} placeholder={tr("vendor:product, e.g. 0x1a86:0x7523")} onChange={(e) => setText(e.target.value)} onBlur={() => { if (!bad) onChange(parse(text)); }} />
        <button className="btn small" onClick={look}>{tr("Read from the laser…")}</button>
      </div>
      {bad && <div className="warning">{tr("Write each as vendor:product in hex, e.g. 0x1a86:0x7523.")}</div>}
      {found && (found.length ? (
        <div className="device-usb-found">
          <span className="muted-text">{tr("Plug the laser in and pick it:")}</span>
          {found.map((f, i) => <button key={i} className="btn small" onClick={() => take(f)}>{f.label} · {f.vid}:{f.pid}</button>)}
        </div>
      ) : <div className="muted-text">{tr("No USB")}{" "}{galvo ? tr("galvo card") : tr("serial device")}{" "}{tr("found. Is the laser plugged in and switched on?")}</div>)}
      <div className="muted-text">{tr("So LaserDog can tell it's this laser. Many lasers share a USB chip (CH340 is 0x1a86:0x7523), so the ids alone may not name it.")}</div>
    </div>
  );
}

const PAGE_KIND: [string, string][] = [["number", tr("Number")], ["toggle", tr("On / off")], ["choice", tr("Choice")], ["text", tr("Text")], ["gcode", tr("G-code")]];

/** The manufacturer's Device Settings pages (tabs of their own in Device Settings): sections of fields, as data. */
function PagesEdit({ j, set }: { j: Json; set: (path: string, v: unknown) => void }) {
  const pages: Json[] = j.settingsPages ?? [];
  const put = (list: Json[]) => set("settingsPages", list.length ? list : undefined);
  const putPage = (pi: number, pg: Json) => put(pages.map((x, n) => (n === pi ? pg : x)));
  const putSec = (pi: number, si: number, sec: Json) => putPage(pi, { ...pages[pi], sections: pages[pi].sections.map((x: Json, n: number) => (n === si ? sec : x)) });
  const putField = (pi: number, si: number, fi: number, f: Json) => {
    const sec = pages[pi].sections[si];
    putSec(pi, si, { ...sec, fields: sec.fields.map((x: Json, n: number) => (n === fi ? f : x)) });
  };
  const optText = (o: [string, string][] = []) => o.map(([v, l]) => (v === l ? v : `${v}=${l}`)).join(", ");
  const parseOpts = (t: string): [string, string][] => t.split(",").map((x) => x.trim()).filter(Boolean).map((x) => { const [v, l] = x.split("=").map((y) => y.trim()); return [v, l || v]; });
  return (
    <div className="field">
      <span className="field-label">{tr("Device Settings pages of its own")}</span>
      <div className="muted-text">{tr("Tabs in Device Settings with the manufacturer's own settings. People see and change them there; LaserDog keeps the values with the laser. On GRBL and other plain G-code lasers a field can also send G-code at the start or end of each job:")}{" "}<code>{tr("{value}")}</code>{" "}{tr("is the field's value, and the page's other number, on / off and choice fields go by their keys.")}</div>
      {pages.map((pg, pi) => (
        <div key={pi} className="device-custom">
          <div className="grid2">
            <Text label={tr("Tab name")} value={pg.label ?? ""} onChange={(label) => putPage(pi, { ...pg, label, ...(pg.idEdited ? {} : { id: slugId(label) }) })} />
            <Text label={tr("Id (keep it between versions)")} value={pg.id ?? ""} onChange={(id) => putPage(pi, { ...pg, id, idEdited: true })} />
          </div>
          {(pg.sections ?? []).map((sec: Json, si: number) => (
            <div key={si} className="device-page-section">
              <div className="grid2">
                <Text label={tr("Section")} value={sec.title ?? ""} onChange={(title) => putSec(pi, si, { ...sec, title })} />
                <Text label={tr("Note (optional)")} value={sec.note ?? ""} onChange={(note) => putSec(pi, si, { ...sec, note: note || undefined })} />
              </div>
              <div className="row">
                <Segmented<string> value={String(sec.column ?? 1)} onChange={(c) => putSec(pi, si, { ...sec, column: c === "2" ? 2 : undefined })} options={[["1", tr("Left column")], ["2", tr("Right column")]]} />
                <span className="spacer" />
                <button className="btn small" onClick={() => putPage(pi, { ...pg, sections: pg.sections.filter((_: Json, n: number) => n !== si) })}>{tr("Remove section")}</button>
              </div>
              {(sec.fields ?? []).map((f: Json, fi: number) => (
                <div key={fi} className="device-page-field">
                  <input value={f.label ?? ""} placeholder={tr("Label")} onChange={(e) => putField(pi, si, fi, { ...f, label: e.target.value, ...(f.keyEdited ? {} : { key: slugKey(e.target.value) }) })} />
                  <input value={f.key ?? ""} placeholder={tr("key")} onChange={(e) => putField(pi, si, fi, { ...f, key: e.target.value, keyEdited: true })} />
                  <PopSelect value={f.kind ?? "number"} onChange={(kind) => putField(pi, si, fi, { key: f.key, label: f.label, kind, keyEdited: f.keyEdited, ...(kind === "choice" ? { options: [["a", "A"], ["b", "B"]] } : {}) })} options={PAGE_KIND.map(([value, label]) => ({ value, label }))} />
                  {f.kind === "number" && <input value={f.unit ?? ""} placeholder={tr("unit")} onChange={(e) => putField(pi, si, fi, { ...f, unit: e.target.value || undefined })} />}
                  {f.kind === "number" && <input value={f.min ?? ""} placeholder="min" onChange={(e) => putField(pi, si, fi, { ...f, min: e.target.value === "" ? undefined : Number(e.target.value) })} />}
                  {f.kind === "number" && <input value={f.max ?? ""} placeholder={tr("max")} onChange={(e) => putField(pi, si, fi, { ...f, max: e.target.value === "" ? undefined : Number(e.target.value) })} />}
                  {f.kind === "choice" && <input className="wide" value={optText(f.options)} placeholder={tr("value=Label, value=Label")} onChange={(e) => putField(pi, si, fi, { ...f, options: parseOpts(e.target.value) })} />}
                  {f.kind === "toggle"
                    ? <label className="toggle"><input type="checkbox" checked={!!f.default} onChange={(e) => putField(pi, si, fi, { ...f, default: e.target.checked || undefined })} /><span>{tr("on")}</span></label>
                    : <input value={f.default ?? ""} placeholder={tr("starts as")} onChange={(e) => putField(pi, si, fi, { ...f, default: e.target.value === "" ? undefined : f.kind === "number" ? Number(e.target.value) : e.target.value })} />}
                  <input className="wide" value={f.hint ?? ""} placeholder={tr("hint (optional)")} onChange={(e) => putField(pi, si, fi, { ...f, hint: e.target.value || undefined })} />
                  <button className="btn small" onClick={() => putSec(pi, si, { ...sec, fields: sec.fields.filter((_: Json, n: number) => n !== fi) })}>✕</button>
                  {f.kind !== "text" && (
                    <div className="device-page-send">
                      <PopSelect value={f.send?.at ?? ""} onChange={(at) => putField(pi, si, fi, { ...f, send: at ? { ...f.send, at } : undefined })}
                        options={[{ value: "", label: tr("Sends nothing") }, { value: "start", label: tr("Sends G-code at each job's start") }, { value: "end", label: tr("Sends G-code at each job's end") }]} />
                      {f.send && (f.kind === "gcode"
                        ? <input className="wide" value={f.send.gcode ?? ""} placeholder={tr("its own text, or G-code here")} onChange={(e) => putField(pi, si, fi, { ...f, send: { ...f.send, gcode: e.target.value || undefined } })} />
                        : <input className="wide" value={f.send.gcode ?? ""} placeholder={f.kind === "toggle" ? tr("G-code while on") : tr("G-code, e.g. M106 S{value*2.55}")} onChange={(e) => putField(pi, si, fi, { ...f, send: { ...f.send, gcode: e.target.value || undefined } })} />)}
                      {f.send && f.kind === "toggle" && <input className="wide" value={f.send.gcodeOff ?? ""} placeholder={tr("G-code while off")} onChange={(e) => putField(pi, si, fi, { ...f, send: { ...f.send, gcodeOff: e.target.value || undefined } })} />}
                    </div>
                  )}
                </div>
              ))}
              <button className="btn small" onClick={() => putSec(pi, si, { ...sec, fields: [...(sec.fields ?? []), { key: `field${(sec.fields?.length ?? 0) + 1}`, label: "", kind: "number" }] })}>{tr("Add a field")}</button>
            </div>
          ))}
          <div className="row">
            <button className="btn small" onClick={() => putPage(pi, { ...pg, sections: [...(pg.sections ?? []), { title: tr("Settings"), fields: [] }] })}>{tr("Add a section")}</button>
            <span className="spacer" />
            <button className="btn small" onClick={() => put(pages.filter((_, n) => n !== pi))}>{tr("Remove page")}</button>
          </div>
        </div>
      ))}
      <button className="btn small" onClick={() => put([...pages, { id: `page${pages.length + 1}`, label: "", sections: [{ title: tr("Settings"), fields: [] }] }])}>{tr("Add a page")}</button>
    </div>
  );
}

/** device.json without the editor's own notes (which keys and ids were typed by hand). */
function forSaving(j: Json): Json {
  const out = structuredClone(j);
  for (const f of out.layerFields?.custom ?? []) delete f.keyEdited;
  for (const v of out.variants ?? []) delete v.idEdited;
  for (const pg of out.settingsPages ?? []) {
    delete pg.idEdited;
    for (const sec of pg.sections ?? []) for (const f of sec.fields ?? []) delete f.keyEdited;
  }
  return out;
}

const slugKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : "")).replace(/^[^a-z]+/, "") || "field";

/** GRBL lasers: layer fields of their own, sent as G-code around each layer (docs/PIDEV.md §6.2). */
function CustomFieldsEdit({ j, set }: { j: Json; set: (path: string, v: unknown) => void }) {
  const list: Json[] = j.layerFields?.custom ?? [];
  const put = (i: number, patch: Json) => set("layerFields.custom", list.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  const add = () => {
    const keys = new Set(list.map((f) => f.key));
    let k = "fan", n = 2;
    while (keys.has(k)) k = `fan${n++}`;
    set("layerFields.custom", [...list, { key: k, label: tr("Fan"), kind: "number", unit: "%", min: 0, max: 100, default: 100, send: { gcodeBefore: `M106 S{${k}*2.55}`, gcodeAfter: "M107" } }]);
  };
  return (
    <div className="field">
      <span className="field-label">{tr("Layer settings of its own (sent as G-code around each layer)")}</span>
      <div className="muted-text">{tr("For fans, extra air, outputs and Z moves. Put a value in braces: M106 S{fan*2.55}. Only air, fan, output, dwell and Z commands are allowed.")}</div>
      {list.map((f, i) => (
        <div key={i} className="device-custom">
          <div className="grid2">
            <Text label={tr("Name")} value={f.label ?? ""} onChange={(v) => put(i, { label: v, ...(f.keyEdited ? {} : { key: slugKey(v) }) })} />
            <Text label={tr("Key (in the G-code)")} value={f.key ?? ""} onChange={(v) => put(i, { key: v, keyEdited: true })} />
          </div>
          <div className="row">
            <Segmented<string> value={f.kind ?? "number"} onChange={(kind) => put(i, kind === "boolean" ? { kind, unit: undefined, min: undefined, max: undefined, default: !!f.default } : { kind, default: Number(f.default) || 0 })} options={[["number", tr("Number")], ["boolean", tr("On / off")]]} />
          </div>
          {f.kind !== "boolean" ? (
            <div className="grid4">
              <Text label={tr("Unit")} value={f.unit ?? ""} onChange={(v) => put(i, { unit: v || undefined })} />
              <NumIn label={tr("From")} value={f.min} onChange={(v) => put(i, { min: v })} />
              <NumIn label={tr("To")} value={f.max} onChange={(v) => put(i, { max: v })} />
              <NumIn label={tr("Starts at")} value={f.default} onChange={(v) => put(i, { default: v ?? 0 })} />
            </div>
          ) : (
            <Toggle label={tr("On for new layers")} value={!!f.default} onChange={(v) => put(i, { default: v })} />
          )}
          <div className="grid2">
            <label className="field"><span className="field-label">{tr("Before the layer")}</span><textarea rows={2} value={f.send?.gcodeBefore ?? ""} onChange={(e) => put(i, { send: { ...f.send, gcodeBefore: e.target.value || undefined } })} /></label>
            <label className="field"><span className="field-label">{tr("After the layer")}</span><textarea rows={2} value={f.send?.gcodeAfter ?? ""} onChange={(e) => put(i, { send: { ...f.send, gcodeAfter: e.target.value || undefined } })} /></label>
          </div>
          <button className="btn small" onClick={() => set("layerFields.custom", list.length > 1 ? list.filter((_, n) => n !== i) : undefined)}>{tr("Remove")}</button>
        </div>
      ))}
      <button className="btn small" onClick={add}>{tr("Add a layer setting")}</button>
    </div>
  );
}

const slugId = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "v";

/** Versions of this laser (lenses, sources, powers), each changing only what differs (docs/PIDEV.md §8). */
function VariantsEdit({ j, d, files, setPkg }: { j: Json; d: DriverDescriptor; files: Files; setPkg: (json: Json, files?: Files) => void }) {
  const vs: Json[] = j.variants ?? [];
  const galvo = j.laser.motion === "galvo" && !!d.galvoCard;
  const put = (list: Json[] | undefined, nf?: Files) => setPkg(list?.length ? { ...j, variants: list } : (({ variants: _v, ...rest }) => rest)(j), nf);
  const putOne = (i: number, v: Json) => put(vs.map((x, n) => (n === i ? v : x)));
  const setIn = (i: number, key: string, value: unknown) => {
    const set = { ...(vs[i].set ?? {}) };
    if (value === undefined || (typeof value === "object" && value && !Array.isArray(value) && !Object.values(value).some((x) => x !== undefined))) delete set[key];
    else set[key] = value;
    putOne(i, { ...vs[i], set });
  };
  const start = () => put([
    { id: "a", label: tr("Version 1"), default: true, set: {} },
    { id: "b", label: tr("Version 2"), set: {} },
  ]);
  const lensFile = async (i: number) => {
    const { chooseCor } = await import("../lib/jczFiles");
    const g = await chooseCor({ fieldSize: vs[i].set?.["corrections.lens"]?.fieldSize ?? j.corrections?.lens?.fieldSize ?? j.laser.workArea?.x } as GalvoSettings);
    if (!g?.cor) return;
    const path = `lens/${vs[i].id}.json`;
    const nf = { ...files, [path]: g.cor };
    const set = { ...(vs[i].set ?? {}), "corrections.lens": { ...(vs[i].set?.["corrections.lens"] ?? {}), fieldSize: g.fieldSize, cor: path } };
    put(vs.map((x, n) => (n === i ? { ...x, set } : x)), nf);
  };
  return (
    <div className="field">
      <span className="field-label">{tr("Versions (lenses, sources, powers)")}</span>
      {!vs.length ? (
        <div className="row">
          <span className="muted-text" style={{ flex: 1 }}>{tr("One version. Add versions when the laser comes with different lenses or powers: Add Laser then asks which one.")}</span>
          <button className="btn small" onClick={start}>{tr("Add versions")}</button>
        </div>
      ) : (
        <>
          {vs.map((v, i) => {
            const wa = v.set?.["laser.workArea"] ?? {};
            const lens = v.set?.["corrections.lens"] ?? {};
            return (
              <div key={i} className="device-custom">
                <div className="grid2">
                  <Text label={tr("Name")} value={v.label ?? ""} onChange={(label) => putOne(i, { ...v, label, ...(v.idEdited ? {} : { id: slugId(label) }) })} />
                  <Text label={tr("Id")} value={v.id ?? ""} onChange={(id) => putOne(i, { ...v, id, idEdited: true })} />
                </div>
                <div className="grid4">
                  <NumIn label={tr("Width")} value={wa.x} placeholder={String(j.laser.workArea?.x ?? "")} onChange={(x) => setIn(i, "laser.workArea", { ...wa, x })} />
                  <NumIn label={tr("Height")} value={wa.y} placeholder={String(j.laser.workArea?.y ?? "")} onChange={(y) => setIn(i, "laser.workArea", { ...wa, y })} />
                  <Text label={tr("Powers (W)")} value={(v.set?.["laser.watts"] ?? []).join(", ")} hint={(j.laser.watts ?? []).join(", ")} onChange={(t) => { const w = t.split(/[ ,]+/).map(Number).filter((x) => x > 0); setIn(i, "laser.watts", w.length ? w : undefined); }} />
                  {galvo && <NumIn label={tr("Field lens")} value={lens.fieldSize} placeholder={String(j.corrections?.lens?.fieldSize ?? "")} onChange={(fieldSize) => setIn(i, "corrections.lens", { ...lens, fieldSize })} />}
                </div>
                <Text label={tr("About this version (optional)")} value={v.about ?? ""} onChange={(about) => putOne(i, { ...v, about: about || undefined })} />
                <OtherChanges set={v.set ?? {}} onChange={(rest) => putOne(i, { ...v, set: { ...pickKeys(v.set ?? {}, HANDLED), ...rest } })} />
                <div className="row">
                  <label className="toggle"><input type="radio" checked={!!v.default} onChange={() => put(vs.map((x, n) => ({ ...x, default: n === i ? true : undefined })))} /><span>{tr("Picked first")}</span></label>
                  {galvo && <button className="btn small" onClick={() => lensFile(i)}>{lens.cor ? tr("Lens corrections read · Change…") : tr("Lens corrections (.cor)…")}</button>}
                  <span className="spacer" />
                  <button className="btn small" onClick={() => put(vs.length > 2 ? vs.filter((_, n) => n !== i) : undefined)}>{vs.length > 2 ? tr("Remove") : tr("Back to one version")}</button>
                </div>
              </div>
            );
          })}
          <button className="btn small" onClick={() => put([...vs, { id: `v${vs.length + 1}`, label: tr("Version {v}", { v: String(vs.length + 1) }), set: {} }])}>{tr("Add a version")}</button>
        </>
      )}
    </div>
  );
}

/** What the version form edits itself; anything else a version changes is in "Other changes". */
const HANDLED = ["laser.workArea", "laser.watts", "corrections.lens"];
const pickKeys = (o: Json, keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => keys.includes(k)));

/** A version's other changes, as JSON: dotted paths under laser, driver, connect, layerFields, corrections,
 *  settingsPages or macros, e.g. {"driver.settings": {"maxRate": 6000}} (docs/PIDEV.md §8). */
function OtherChanges({ set, onChange }: { set: Json; onChange: (rest: Json) => void }) {
  const rest = Object.fromEntries(Object.entries(set).filter(([k]) => !HANDLED.includes(k)));
  const shown = Object.keys(rest).length ? JSON.stringify(rest, null, 1) : "";
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState("");
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    if (!text.trim()) { setBad(""); onChange({}); return; }
    try {
      const v = JSON.parse(text);
      if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(tr("It should be an object: {\"path\": value}."));
      setBad("");
      onChange(v);
    } catch (e) {
      setBad(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <label className="field">
      <span className="field-label">{tr("Other changes (optional, JSON)")}</span>
      <textarea className="mono" rows={2} spellCheck={false} value={text} placeholder={tr("{\"driver.settings\": {\"maxRate\": 6000}, \"laser.spot\": 0.05}")} onChange={(e) => setText(e.target.value)} onBlur={commit} />
      {bad && <div className="warning">{bad}</div>}
    </label>
  );
}

/** The manufacturer's material settings, by version and power (docs/PIDEV.md §9): from a laser's library, a
 *  LightBurn library (.clb) or PiLight's JSON. Each setting keeps only what differs from the defaults. */
function MaterialsEdit({ j, files, setPkg }: { j: Json; files: Files; setPkg: (json: Json, files?: Files) => void }) {
  const machines = useStore((s) => s.machines);
  const library = useStore((s) => s.library);
  const vs: Json[] = j.variants ?? [];
  const sets = vs.length ? vs.map((v) => ({ name: v.id as string, label: v.label as string, watts: (v.set?.["laser.watts"] ?? j.laser.watts ?? []) as number[] })) : [{ name: "default", label: "", watts: (j.laser.watts ?? []) as number[] }];
  const fileOf = (set: string, w: number) => `materials/${set}-${w}W.json`;
  const count = (set: string, w: number) => (files[j.materials?.sets?.[set]?.byWatts?.[w]] as unknown[] | undefined)?.length ?? 0;
  const store = async (set: string, w: number, list: SharedMaterial[] | null) => {
    const nf = { ...files };
    const path = fileOf(set, w);
    let json = structuredClone(j);
    const byWatts = { ...(json.materials?.sets?.[set]?.byWatts ?? {}) };
    if (list?.length) { nf[path] = list; byWatts[w] = path; } else { delete nf[path]; delete byWatts[w]; }
    const allSets = { ...(json.materials?.sets ?? {}) };
    if (Object.keys(byWatts).length) allSets[set] = { ...(allSets[set] ?? {}), byWatts };
    else delete allSets[set];
    if (Object.keys(allSets).length) json.materials = { source: json.materials?.source ?? json.manufacturer, ...json.materials, sets: allSets };
    else delete json.materials;
    if (vs.length) json.variants = json.variants.map((v: Json) => ({ ...v, materials: allSets[v.id] ? v.id : undefined }));
    setPkg(json, nf);
  };
  const fromLaser = (id: string, set: string, w: number) => {
    const m = machines.find((x) => x.id === id);
    if (m) store(set, w, slim(shareMaterials(library.entries, m)));
  };
  const fromFile = async (set: string, w: number) => {
    const p = await openFile({ filters: [{ name: "Material library (.clb, .json)", extensions: ["clb", "json"] }] });
    if (!p || Array.isArray(p)) return;
    try {
      const text = await api.readText(p);
      const lib = await import("../lib/library");
      const entries = /\.clb$/i.test(p) ? lib.importLightBurn(text, null).entries : lib.importJson(text);
      store(set, w, slim(entries.map((e) => ({ material: e.material, thickness: e.thickness, name: e.name, ...(e.cut != null ? { cut: e.cut } : {}), settings: e.settings, notes: e.notes, tested: e.tested }))));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };
  return (
    <div className="field">
      <span className="field-label">{tr("Material settings it comes with")}</span>
      <TextInput label={tr("From (shown in the library)")} value={j.materials?.source ?? ""} placeholder={j.manufacturer} disabled={!j.materials} onChange={(v) => setPkg({ ...j, materials: { ...j.materials, source: v || undefined } })} />
      {sets.map((st) => (!st.watts.length ? (
        <div key={st.name} className="muted-text">{st.label ? `${st.label}: ` : ""}{tr("Give the laser its power choices first: material settings go by power.")}</div>
      ) : st.watts.map((w) => (
        <div key={`${st.name}-${w}`} className="row device-materials">
          <span style={{ flex: 1 }}>{st.label ? `${st.label}, ` : ""}{w} W: {count(st.name, w) ? tr("{v} settings", { v: String(count(st.name, w)) }) : "none"}</span>
          <PopSelect value="" onChange={(id) => fromLaser(id, st.name, w)} options={[{ value: "", label: tr("From my laser…") }, ...machines.filter((m) => !m.virtualLaser).map((m) => ({ value: m.id, label: m.name }))]} />
          <button className="btn small" onClick={() => fromFile(st.name, w)}>{tr("From a file…")}</button>
          {count(st.name, w) > 0 && <button className="btn small" onClick={() => store(st.name, w, null)}>{tr("Clear")}</button>}
        </div>
      ))))}
    </div>
  );
}

/** Material settings with only what differs from the defaults (as devices keep them). */
function slim(list: SharedMaterial[]): SharedMaterial[] {
  return list.map((e) => ({ ...e, settings: Object.fromEntries(Object.entries(e.settings ?? {}).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify((DEFAULT_SETTINGS as Json)[k]))) as SharedMaterial["settings"] }));
}

function TextInput({ label, value, onChange, placeholder, disabled }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; disabled?: boolean }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input value={value} placeholder={placeholder} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** Device Settings ▸ Edit Device…: the editor in a window of its own. */
export function LaserDeviceEditorWindow() {
  const open = useStore((s) => s.deviceEditor);
  if (!open) return null;
  const close = () => setState({ deviceEditor: null });
  return (
    <div className="modal-back">
      <div className="modal wizard">
        <header>
          <h2>{open.start ? tr("Edit {manufacturer} {model}", { manufacturer: String(open.start.json.manufacturer), model: String(open.start.json.model) }) : tr("New laser device")}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="wiz-body">
          <LaserDeviceEditor start={open.start} onClose={close} />
        </div>
      </div>
    </div>
  );
}

/** Device Settings ▸ Edit Device…: the laser's own device (the next version if the user made it, else a new device
 *  based on it), or one made from the laser's settings if it has none. */
export async function editDeviceOf(m: Machine): Promise<void> {
  const { devicePackage } = await import("../lib/pidev/installed");
  const dev = m.device ? await devicePackage(m.device.id) : undefined;
  if (!dev) {
    setState({ deviceEditor: { start: packageFromMachine(m) } });
    return;
  }
  const files: Files = {};
  collectFiles(dev.json, dev.read, files, dev.raw);
  const own = dev.source !== "shipped";
  const json = own
    ? { ...dev.json, version: nextVersion(dev.json.version) }
    : { ...dev.json, id: suggestId(dev.json.manufacturer, `${dev.json.model} mine`), version: "1.0.0", model: `${dev.json.model} (mine)`, verified: undefined };
  setState({ deviceEditor: { start: { json, files } } });
  if (!own) toast(tr("LaserDog's own device can't be changed here: this is a new device based on it."));
}


/** Device Settings ▸ Save to the Device (docs/PIDEV.md §11.4): a laser from the user's own device puts its settings
 *  into that device, as its next version, so they are the device's values rather than the user's changes. The
 *  device's other parts (materials, pages, connections, layer fields) stay as they are. Returns the laser, now on the
 *  new version, or undefined if it couldn't. */
export async function saveToDevice(m: Machine): Promise<Machine | undefined> {
  const inst = await import("../lib/pidev/installed");
  if (!m.device || m.device.variant || !(await inst.isUsersDevice(m.device.id))) return undefined;
  const dev = await inst.devicePackage(m.device.id);
  if (!dev || dev.json.variants?.length) return undefined;
  const o = dev.json;
  const files: Files = {};
  collectFiles(o, dev.read, files, dev.raw);
  const camera = typeof o.driver?.settings?.camera === "string" ? dev.read(o.driver.settings.camera) : undefined;
  const w = deviceFromMachine(catalog(), m, { manufacturer: o.manufacturer, model: o.model, id: o.id, version: nextVersion(o.version), author: o.author, watts: o.laser?.watts }, { xtool: camera, profile: o.driver?.settings?.profile });
  // lens files and calibrations are written afresh from the laser
  for (const k of Object.keys(files)) if (k.startsWith("lens/")) delete files[k];
  const json = {
    ...o,
    version: w.json.version,
    laser: { ...w.json.laser, ...(o.laser?.watts ? { watts: o.laser.watts } : {}) },
    driver: { ...o.driver, settings: w.json.driver.settings },
    layerFields: { ...(o.layerFields ?? {}), ...(w.json.layerFields ?? {}) },
    corrections: w.json.corrections,
    macros: w.json.macros,
  };
  for (const k of ["layerFields", "corrections", "macros"] as const) if (json[k] === undefined || (typeof json[k] === "object" && !Array.isArray(json[k]) && !Object.keys(json[k]).length)) delete json[k];
  await inst.installDevice(json, { ...files, ...w.files }, { updateLasers: false });
  const { rebaseOnDevice } = await import("../lib/pidev/deviceUpdates");
  const next = rebaseOnDevice(catalog(), m);
  // this laser is saved on the new version; other lasers from the device take its new values where they hadn't
  // changed them
  rememberMachine(next);
  setState((s) => ({ machines: s.machines.map((x) => (x.id === next.id ? next : x)), machine: s.machine?.id === next.id ? next : s.machine }));
  inst.updateLasersFromDevices();
  return next;
}

/** The Laser Devices window (no longer on the File menu since 2026-12-07; not opened from anywhere: Add Laser covers it): the devices the user installed or made, to edit, save as a file or remove. */
export function LaserDevicesWindow() {
  const open = useStore((s) => s.deviceList);
  const machines = useStore((s) => s.machines);
  const [list, setList] = useState<Installed[] | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    import("../lib/pidev/installed").then((m) => m.installedDevices()).then((l) => live && setList(l));
    return () => { live = false; };
  }, [open, tick, machines]);
  if (!open) return null;
  const close = () => setState({ deviceList: false });
  const lib = () => import("../lib/pidev/installed");
  const remove = async (d: Installed) => {
    const { ask } = await import("@tauri-apps/plugin-dialog");
    const keeps = d.lasers.length ? tr("{v} keep{s} its settings.", { v: String(d.lasers.join(", ")), s: String(d.lasers.length === 1 ? "s" : "") }) : "";
    const back = d.shipped ? ("\n\n" + tr("LaserDog's own version of it comes back in Add Laser's list.")) : "";
    if (!(await ask(tr("Remove the {manufacturer} {model} (version {version}) from Add Laser's list?{back}{keeps}\n\nSave it as a file first if you may want it again.", { manufacturer: String(d.manufacturer), model: String(d.model), version: String(d.version), back: String(back), keeps: String(keeps) }), { title: tr("Remove laser device"), kind: "warning", okLabel: tr("Remove"), cancelLabel: tr("Cancel") }))) return;
    await (await lib()).removeInstalledDevice(d.file);
    toast(tr("Removed the {manufacturer} {model}.", { manufacturer: String(d.manufacturer), model: String(d.model) }));
    setTick((t) => t + 1);
  };
  const save = async (d: Installed) => {
    const path = await (await lib()).exportInstalledDevice(d.file);
    if (path) toast(tr("Saved {v}.", { v: String(path.split(/[\\/]/).pop()) }));
  };
  const edit = async (d: Installed) => {
    const dev = await (await lib()).devicePackage(d.id);
    if (!dev) return;
    const files: Files = {};
    collectFiles(dev.json, dev.read, files, dev.raw);
    setState({ deviceList: false, deviceEditor: { start: { json: { ...dev.json, version: nextVersion(dev.json.version) }, files } } });
  };
  return (
    <div className="modal-back">
      <div className="modal device-list">
        <header>
          <h2>{tr("Laser devices")}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="device-list-body">
          <div className="muted-text">{tr("Devices you imported or made. LaserDog's own are always in Add Laser's list.")}</div>
          {list === null ? <div className="muted-text">{tr("Loading…")}</div> : !list.length ? <div className="muted-text">{tr("None yet. Import… below, or dropping a .pidev file on the window, adds one; New… or Add Laser ▸ Set it up myself makes one.")}</div> : (
            <table className="device-list-table">
              <tbody>
                {list.map((d) => (
                  <tr key={d.file}>
                    <td><b>{d.manufacturer} {d.model}</b><div className="muted-text">{d.id}{" "}{tr("· version")}{" "}{d.version}{d.from ? (" " + tr("· {v}, from PiLight's online list", { v: String(fromLabel(d.from)) })) : ""}{d.shipped ? (" " + tr("· replaces PiLight's own")) : ""}{d.lasers.length ? (" " + tr("· used by {v}", { v: String(d.lasers.join(", ")) })) : ""}</div></td>
                    <td className="device-list-actions">
                      <button className="btn small" onClick={() => edit(d)}>{tr("Edit…")}</button>
                      <button className="btn small" onClick={() => save(d)}>{tr("Save as File…")}</button>
                      <button className="btn small danger" onClick={() => remove(d)}>{tr("Remove…")}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <footer>
          <button className="btn" onClick={() => import("../lib/pidev/installed").then((m) => m.importLaserDevice()).then(() => setTick((t) => t + 1))}>{tr("Import…")}</button>
          <button className="btn" onClick={() => setState({ deviceList: false, deviceEditor: { start: null } })}>{tr("New…")}</button>
          <button className="btn" onClick={() => setState({ deviceOnline: true })}>{tr("Look Online…")}</button>
          <span style={{ flex: 1 }} />
          <button className="btn primary" onClick={close}>{tr("Done")}</button>
        </footer>
      </div>
    </div>
  );
}

/** Look Online…: PiLight's online list of laser devices (signed by PiLight; read only when this opens). */
export function DeviceOnlineWindow() {
  const open = useStore((s) => s.deviceOnline);
  const machines = useStore((s) => s.machines);
  const [list, setList] = useState<OnlineEntry[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [find, setFind] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setList(null);
    setErr("");
    api.deviceIndexFetch().then((ix) => live && setList(ix.packages), (e) => live && setErr(String(e)));
    return () => { live = false; };
  }, [open]);
  if (!open) return null;
  const close = () => setState({ deviceOnline: false });
  const add = async (e: OnlineEntry) => {
    setBusy(e.id);
    try {
      await (await import("../lib/pidev/installed")).installOnlineDevice(e);
      toast(tr("Added the {manufacturer} {model} (version {version}) to Add Laser's list.", { manufacturer: String(e.manufacturer), model: String(e.model), version: String(e.version) }));
      setTick((t) => t + 1);
    } catch (x) {
      toast(tr("The {manufacturer} {model} wasn't added: {v}", { manufacturer: String(e.manufacturer), model: String(e.model), v: String((x as Error).message ?? x) }), "error");
    } finally {
      setBusy("");
    }
  };
  const q = find.trim().toLowerCase();
  const shown = (list ?? []).filter((e) => !q || `${e.manufacturer} ${e.model} ${e.id}`.toLowerCase().includes(q))
    .sort((a, b) => `${a.manufacturer} ${a.model}`.localeCompare(`${b.manufacturer} ${b.model}`));
  void tick; void machines;
  return (
    <div className="modal-back">
      <div className="modal device-list">
        <header>
          <h2>{tr("Laser devices online")}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="device-list-body">
          <div className="muted-text">{tr("Lasers PiLight lists online, newer than this PiLight or not in it yet. PiLight checks the list was signed by PiLight and each file is the one it lists.")}</div>
          {err ? <div className="warning">{err}</div> : list === null ? <div className="muted-text">{tr("Reading LaserDog's list…")}</div> : (
            <>
              <input className="device-online-find" value={find} placeholder={tr("Find a manufacturer or model")} onChange={(e) => setFind(e.target.value)} />
              {!shown.length ? <div className="muted-text">{list.length ? tr("Nothing matches.") : tr("The list is empty for now.")}</div> : (
                <table className="device-list-table">
                  <tbody>
                    {shown.map((e) => {
                      const st = onlineState(e);
                      return (
                        <tr key={e.id}>
                          <td>
                            <b>{e.manufacturer} {e.model}</b>
                            <div className="muted-text">{tr("version")}{" "}{e.version} · {fromLabel(e.from)}{e.verified ? (" " + tr("· tried on a real laser")) : ""}{e.versions?.length ? ` · ${e.versions.join(", ")}` : ""}</div>
                            {e.about && <div className="muted-text">{e.about}</div>}
                          </td>
                          <td className="device-list-actions">
                            {st.state === "have" ? <span className="muted-text">{tr("You have")}{" "}{st.have === e.version ? tr("it") : tr("version {have}", { have: String(st.have) })}</span>
                              : <button className="btn small primary" disabled={!!busy} onClick={() => add(e)}>{busy === e.id ? tr("Adding…") : st.state === "update" ? tr("Update from {have}", { have: String(st.have) }) : tr("Add")}</button>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </>
          )}
        </div>
        <footer>
          <span style={{ flex: 1 }} />
          <button className="btn primary" onClick={close}>{tr("Done")}</button>
        </footer>
      </div>
    </div>
  );
}
