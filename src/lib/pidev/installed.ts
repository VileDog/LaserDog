// Laser devices the user installed (a .pidev dropped on the window, or Look Online…): the .pidev files, kept as they came in
// PiLight's app data (devices.json), loaded into the catalog at start.
import { t as tr } from "../i18n";
import { invoke } from "@tauri-apps/api/core";
import { ask, message, open as openFile, save as saveFile } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { getState, log, setState, toast } from "../store";
import { catalog, rememberMachine } from "../machineSettings";
import { LASER_CATALOG, addDevice, removeDevice } from "../laserCatalog";
/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
import { checkDevice, describeGcode, deviceModels, deviceTemplates, newer, readPidev, type Device } from "./load";
import { driverById } from "./drivers";
import { fillDriverOptions, labelOf, updateFromDevice } from "./deviceUpdates";
import { zipPidev, type Files } from "./write";
import { shippedDevices } from "./shipped";
import { unzip } from "../lbvendor";
import type { OnlineEntry, OnlineFrom } from "./online";

interface Stored {
  file: string;
  b64: string;
  /** came from PiLight's online list (who sent it there) */
  from?: OnlineFrom;
}

let stored: Stored[] = [];
let loaded: Promise<void> | null = null;

const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const persist = () => invoke("appdata_save", { name: "devices.json", json: JSON.stringify(stored) }).catch(() => {});

/** Load the user's devices into the catalog (once; later calls wait for the first). */
export function loadInstalledDevices(): Promise<void> {
  loaded ??= (async () => {
    try {
      const raw = await invoke<string>("appdata_load", { name: "devices.json" });
      const list = raw.trim() ? JSON.parse(raw) : [];
      stored = Array.isArray(list) ? list : [];
    } catch {
      stored = [];
    }
    for (const s of stored) {
      try {
        addDevice(await readPidev(bytesOf(s.b64), s.file));
      } catch (e) {
        console.warn(`Laser device ${s.file} not loaded:`, e);
      }
    }
  })();
  return loaded;
}

/** What a device adds, for the user to confirm before it's installed (docs/PIDEV.md §12). */
function summary(dev: Device): string {
  const j = dev.json;
  const { models } = deviceModels(dev);
  const d = driverById(j.driver.id);
  const links = ["usb", "wifi", "ethernet", "file"].filter((l) => j.connect?.[l] !== undefined).map((l) => ({ usb: "USB", wifi: "Wi-Fi", ethernet: "Ethernet", file: tr("a saved file") })[l]);
  const materials = models.reduce((n, m) => n + Object.values(m.makerMaterials?.byPower ?? {}).reduce((k, l) => k + (l?.length ?? 0), 0), 0);
  const lines = [
    tr("{manufacturer} {model}, version {version}{v}", { manufacturer: String(j.manufacturer), model: String(j.model), version: String(j.version), v: String(j.author ? ` (by ${j.author})` : "") }),
    models.length > 1 ? `Versions: ${models.map((m) => m.variant).join(", ")}` : "",
    `Driver: ${d?.name ?? j.driver.id}`,
    links.length ? tr("Connects over: {v}", { v: String(links.join(", ")) }) : "",
    materials ? tr("Material settings: {materials}", { materials: String(materials) }) : "",
    j.verified ? tr("Its author says it has been run on a real laser with PiLight.") : tr("Not yet run on a real laser with PiLight (unverified)."),
  ];
  const templates = deviceTemplates(j);
  if (templates.length) {
    lines.push("", tr("G-code it sends:"));
    for (const t of templates) for (const g of t.gcode.split(/\r?\n/).filter((x) => x.trim())) lines.push(`• ${t.where}: ${describeGcode(g)}   [${g.trim()}]`);
  }
  return lines.filter((l, i) => l || i > 0).join("\n");
}

/** A .pidev dropped on the window: check it, show what it adds, and install it. */
export async function importLaserDevice(given?: string): Promise<void> {
  const path = given ?? (await openFile({ multiple: false, title: tr("Import a laser device file"), filters: [{ name: "PiLight laser device", extensions: ["pidev"] }] }));
  if (typeof path !== "string") return;
  const file = path.split(/[\\/]/).pop() ?? path;
  await loadInstalledDevices();
  let dev: Device;
  let b64: string;
  try {
    b64 = await api.readB64(path);
    dev = await readPidev(bytesOf(b64), file);
  } catch (e) {
    await message(String((e as Error).message ?? e), { title: tr("Can't use that file"), kind: "error" });
    return;
  }
  const c = checkDevice(dev);
  if (c.errors.length) {
    await message(tr("LaserDog can't use this laser device:\n\n• {v}{v2}", { v: String(c.errors.slice(0, 12).join("\n• ")), v2: String(c.errors.length > 12 ? tr("…and {v} more", { v: String(c.errors.length - 12) }) : "") }), { title: `${file}`, kind: "error" });
    return;
  }
  const have = LASER_CATALOG.flatMap((m) => m.models).find((m) => m.device?.id === dev.json.id)?.device;
  if (have && newer(have.version, dev.json.version) > 0) {
    await message(tr("LaserDog already has version {version} of the {manufacturer} {model}, which is newer than this file's {version2}.", { version: String(have.version), manufacturer: String(dev.json.manufacturer), model: String(dev.json.model), version2: String(dev.json.version) }), { title: file, kind: "info" });
    return;
  }
  const notes = c.warnings.length ? `\n\nIgnored:\n• ${c.warnings.join("\n• ")}` : "";
  const go = await ask(tr("{v}{notes}\n\nAdd it to LaserDog's lasers?", { v: String(summary(dev)), notes: String(notes) }), { title: tr("Import laser device"), kind: "info", okLabel: tr("Add It"), cancelLabel: tr("Cancel") });
  if (!go) return;
  addDevice(dev);
  stored = [...stored.filter((s) => s.file !== file && !sameId(s, dev.json.id)), { file, b64 }];
  persist();
  toast(tr("Added the {manufacturer} {model} to Add Laser's list.", { manufacturer: String(dev.json.manufacturer), model: String(dev.json.model) }));
  // lasers already set up from an older version take its new values
  updateLasersFromDevices();
}

const ids = new Map<string, string>();
function sameId(s: Stored, id: string): boolean {
  if (!ids.has(s.b64)) {
    // the id of a stored device, read once (the catalog holds the parsed device)
    const m = LASER_CATALOG.flatMap((c) => c.models).find((x) => x.device?.source === s.file);
    ids.set(s.b64, m?.device?.id ?? "");
  }
  return ids.get(s.b64) === id;
}

/** Bring the user's lasers up to date with their device files (at start, and after a device is imported): each
 *  takes a newer version's values wherever the user hasn't changed them; lasers that don't remember their device's
 *  values yet start to. Says what changed. */
export function updateLasersFromDevices(): void {
  const profiles = catalog();
  const said: string[] = [];
  const machines = getState().machines.map((m0) => {
    // lasers saved before their driver had options get them first
    const filled = fillDriverOptions(profiles, m0);
    if (filled) rememberMachine(filled);
    const m = filled ?? m0;
    const u = updateFromDevice(profiles, m);
    if (!u) return m;
    rememberMachine(u.machine);
    if (u.from) {
      const kept = u.kept.length ? (" " + tr("Kept your own {v}.", { v: String(u.kept.map((p) => labelOf(p)).join(", ")) })) : "";
      log({ dir: "info", text: tr("{name}: its device file is now version {to} (was {from}). Took the manufacturer's new {v}.{kept}", { name: String(m.name), to: String(u.to), from: String(u.from), v: String(u.taken.map((p) => labelOf(p)).join(", ") || "settings"), kept: String(kept) }) });
      said.push(m.name);
    }
    return u.machine;
  });
  const cur = getState().machine;
  setState({ machines, machine: cur ? machines.find((m) => m.id === cur.id) ?? cur : cur });
  if (said.length) toast(tr("Updated {v} from the manufacturer's newer device file. Your own changes were kept (Console has the details).", { v: String(said.join(", ")) }));
}

/** A device the user installed or made, as the Laser Devices window lists it. */
export interface Installed {
  file: string;
  id: string;
  manufacturer: string;
  model: string;
  version: string;
  /** PiLight ships a device with this id too (it comes back when this one is removed) */
  shipped: boolean;
  /** lasers in My Lasers set up from it */
  lasers: string[];
  /** from PiLight's online list */
  from?: OnlineFrom;
}

/** The user's devices (installed or made in the editor), by manufacturer and model. */
export async function installedDevices(): Promise<Installed[]> {
  await loadInstalledDevices();
  const out: Installed[] = [];
  for (const s of stored) {
    try {
      const dev = await readPidev(bytesOf(s.b64), s.file);
      const j = dev.json;
      out.push({
        file: s.file, id: j.id, manufacturer: j.manufacturer, model: j.model, version: j.version,
        shipped: shippedDevices().some((d) => d.json?.id === j.id),
        lasers: getState().machines.filter((m) => m.device?.id === j.id).map((m) => m.name),
        ...(s.from ? { from: s.from } : {}),
      });
    } catch { /* unreadable: left out (it never loaded) */ }
  }
  return out.sort((a, b) => `${a.manufacturer} ${a.model}`.localeCompare(`${b.manufacturer} ${b.model}`));
}

/** Remove one of the user's devices: it leaves Add Laser's list (PiLight's own version comes back if it ships one).
 *  Lasers already set up from it keep their settings. */
export async function removeInstalledDevice(file: string): Promise<void> {
  await loadInstalledDevices();
  const s = stored.find((x) => x.file === file);
  if (!s) return;
  let id = "";
  try { id = (await readPidev(bytesOf(s.b64), s.file)).json.id; } catch { /* unreadable: just drop it */ }
  stored = stored.filter((x) => x !== s);
  ids.delete(s.b64);
  persist();
  if (id) {
    removeDevice(id);
    const own = shippedDevices().find((d) => d.json?.id === id);
    if (own) addDevice(own);
  }
}

/** The user's own copy of a device (installed or made by them), if they have one. */
export async function isUsersDevice(id: string): Promise<boolean> {
  await loadInstalledDevices();
  return stored.some((s) => sameId(s, id));
}

/** "It works" on a laser from the user's own device: their device file now says so (`verified`), same version. */
export async function markDeviceVerified(id: string): Promise<boolean> {
  await loadInstalledDevices();
  const s = stored.find((x) => sameId(x, id));
  if (!s) return false;
  const entries = await unzip(bytesOf(s.b64));
  const json = JSON.parse(new TextDecoder().decode(entries.get("device.json")!));
  if (json.verified) return false;
  json.verified = true;
  const files: Files = {};
  for (const [p, b] of entries) if (p !== "device.json" && !p.endsWith("/")) files[p] = b;
  await installDevice(json, files, { updateLasers: false });
  return true;
}

/** Save one of the user's devices as a .pidev file, as it is. */
export async function exportInstalledDevice(file: string): Promise<string | null> {
  await loadInstalledDevices();
  const s = stored.find((x) => x.file === file);
  if (!s) return null;
  const path = await saveFile({ defaultPath: s.file, filters: [{ name: "PiLight laser device", extensions: ["pidev"] }] });
  if (!path) return null;
  await api.writeB64(path, s.b64);
  return path;
}

const toB64 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

/** A device made in the Laser Device Editor: zipped, checked, kept with the user's devices and put in Add Laser's
 *  list (replacing an older version of it). Returns it as loaded, or throws with what's wrong. */
export async function installDevice(json: Json, files: Files, opts: { updateLasers?: boolean } = {}): Promise<Device> {
  await loadInstalledDevices();
  const bytes = await zipPidev(json, files);
  const file = `${json.id}.pidev`;
  const dev = await readPidev(bytes, file);
  const c = checkDevice(dev);
  if (c.errors.length) throw new Error(c.errors.join("\n"));
  if (!addDevice(dev)) throw new Error(tr("It couldn't be added to the list."));
  stored = [...stored.filter((s) => s.file !== file && !sameId(s, json.id)), { file, b64: toB64(bytes) }];
  persist();
  if (opts.updateLasers !== false) updateLasersFromDevices();
  return dev;
}

/** Save a device as a .pidev file the user can share or ship. Returns the path, or null if they cancelled. */
export async function saveDeviceFile(json: Json, files: Files): Promise<string | null> {
  const path = await saveFile({ defaultPath: `${json.manufacturer} ${json.model}.pidev`.replace(/[\\/:*?"<>|]/g, "-"), filters: [{ name: "PiLight laser device", extensions: ["pidev"] }] });
  if (!path) return null;
  await api.writeB64(path, toB64(await zipPidev(json, files)));
  return path;
}

/** A device in the catalog as its package (device.json and its files), for the editor to start from: the user's
 *  own copy if they installed one, else PiLight's. */
export async function devicePackage(id: string): Promise<Device | undefined> {
  await loadInstalledDevices();
  const st = stored.find((s) => sameId(s, id));
  if (st) {
    try { return await readPidev(bytesOf(st.b64), st.file); } catch { /* fall through to the shipped one */ }
  }
  return shippedDevices().find((d) => d.json?.id === id);
}

/** Add (or update to) a device from PiLight's online list. The package is the one the signed list names (checked in
 *  device_index.rs), then checked like any import. */
export async function installOnlineDevice(e: OnlineEntry): Promise<Device> {
  await loadInstalledDevices();
  const b64 = await api.devicePackageFetch(e.file);
  const file = `${e.id}.pidev`;
  const dev = await readPidev(bytesOf(b64), file);
  if (dev.json.id !== e.id || dev.json.version !== e.version) throw new Error(tr("The package isn't the device the list says."));
  const c = checkDevice(dev);
  if (c.errors.length) throw new Error(c.errors.join("\n"));
  if (!addDevice(dev)) throw new Error(tr("It couldn't be added to the list."));
  stored = [...stored.filter((s) => s.file !== file && !sameId(s, dev.json.id)), { file, b64, from: e.from }];
  persist();
  updateLasersFromDevices();
  return dev;
}
