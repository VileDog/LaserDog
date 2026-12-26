// LightBurn manufacturer files (.lbvendor): a zip holding a manifest
// (LightBurnSoftware.json), one or more device files (.lbdev) and the manufacturer's
// details (vendor.json: name, links, a picture of the laser). Imported makers
// are remembered in vendors.json and join the wizard's manufacturer list.
import { t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { parseLbdev, type LbDevice } from "./lbdev";
import { knownFacts } from "./knownLasers";

export interface VendorModel extends LbDevice {
  /** the model's name without the manufacturer's (e.g. "R1") */
  model: string;
}

export interface Vendor {
  maker: string;
  url?: string;
  supportUrl?: string;
  /** picture of the laser, as a data: URL */
  image?: string;
  /** the file it came from */
  file: string;
  models: VendorModel[];
}

// ---------------------------------------------------------------- zip

/** Every file in a zip archive (stored or deflated entries), by name. */
export async function unzip(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // end of central directory: last 22+ bytes, signature PK\5\6
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error(t("not a zip file"));
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const files = new Map<string, Uint8Array>();
  for (let n = 0; n < count; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error(t("damaged zip file"));
    const method = v.getUint16(p + 10, true);
    const size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true), extraLen = v.getUint16(p + 30, true), commentLen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    // sizes come from the central directory: the local header may leave them 0
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    if (method === 0) files.set(name, data);
    else if (method === 8) files.set(name, await inflate(data));
    else throw new Error(t("“{name}” uses a compression LaserDog can't read", { name: String(name) }));
  }
  return files;
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// ---------------------------------------------------------------- reading

const text = (b: Uint8Array) => new TextDecoder().decode(b).replace(/^﻿/, "");
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Read a .lbvendor file's bytes. Throws with a readable message. */
export async function parseLbvendor(bytes: Uint8Array, file: string): Promise<Vendor> {
  let files: Map<string, Uint8Array>;
  try {
    files = await unzip(bytes);
  } catch {
    throw new Error(t("That file isn't a LightBurn manufacturer file (.lbvendor)."));
  }
  const find = (want: string) => [...files.keys()].find((k) => k.split("/").pop()!.toLowerCase() === want.toLowerCase());
  const json = (name: string | undefined) => {
    if (!name) return undefined;
    try { return JSON.parse(text(files.get(name)!)); } catch { return undefined; }
  };
  const info = (json(find("vendor.json")) ?? {}) as Record<string, unknown>;
  const manifest = (json(find("LightBurnSoftware.json"))?.LightBurnSoftware?.manifest ?? []) as Record<string, unknown>[];

  // the device files: the ones the manifest imports, or any .lbdev in the zip
  let lbdevs = manifest
    .filter((e) => String(e.action ?? "").includes("device"))
    .map((e) => find(String(e.filename ?? e.source ?? "")))
    .filter((n): n is string => !!n);
  if (!lbdevs.length) lbdevs = [...files.keys()].filter((k) => k.toLowerCase().endsWith(".lbdev"));
  const devices = lbdevs.flatMap((n) => parseLbdev(text(files.get(n)!)));
  if (!devices.length) throw new Error(t("No lasers were found in that manufacturer file."));

  const maker = str(info.vendor_name) ?? makerFrom(devices[0].name);
  const image = str(info.device_png);
  return {
    maker,
    url: str(info.vendor_url),
    supportUrl: str(info.support_url),
    image: image ? (image.startsWith("data:") ? image : `data:image/png;base64,${image}`) : undefined,
    file,
    models: devices.map((d) => {
      const patch = { ...d.patch };
      // a power in the manufacturer's file header (Bambu: "laser_power":55)
      const w = /"laser_power"\s*:\s*(\d+(?:\.\d+)?)/.exec(patch.gcode?.header ?? "");
      if (w && !patch.watts) patch.watts = +w[1];
      const model = stripMaker(d.name, maker);
      return { ...d, patch: { ...patch, ...knownFacts({ maker, model }) }, model };
    }),
  };
}

/** A LightBurn settings bundle (.lbzip, File ▸ Export Prefs or a manufacturer's download): a zip with settings.lbprefs and one
 *  or more .lbdev files. Only the lasers are read. Throws with a readable message. */
export async function parseLbzip(bytes: Uint8Array): Promise<LbDevice[]> {
  let files: Map<string, Uint8Array>;
  try {
    files = await unzip(bytes);
  } catch {
    throw new Error(t("That file isn't a LightBurn settings bundle (.lbzip)."));
  }
  const devices = [...files.keys()].filter((k) => k.toLowerCase().endsWith(".lbdev")).flatMap((n) => parseLbdev(text(files.get(n)!)));
  if (!devices.length) throw new Error(t("That LightBurn bundle (.lbzip) has no laser in it."));
  return devices;
}

/** The LightBurn files Add Laser reads wherever it offers one. */
export const LIGHTBURN_EXTENSIONS = ["lbdev", "lbvendor", "lbzip"];

/** Any of them: the lasers in it, and the manufacturer's details for an .lbvendor. */
export async function readLightBurnFile(path: string, readText: (p: string) => Promise<string>, readBytes: (p: string) => Promise<Uint8Array>): Promise<{ devices: LbDevice[]; vendor?: Vendor; file: string }> {
  const file = path.split(/[\\/]/).pop() ?? path;
  if (/\.lbvendor$/i.test(path)) {
    const vendor = await parseLbvendor(await readBytes(path), file);
    return { devices: vendor.models, vendor, file };
  }
  if (/\.lbzip$/i.test(path)) return { devices: await parseLbzip(await readBytes(path)), file };
  const devices = parseLbdev(await readText(path));
  if (!devices.length) throw new Error(t("No laser was found in that LightBurn device file."));
  return { devices, file };
}

const makerFrom = (name: string) => name.split(/\s+/)[0] || "Imported";
function stripMaker(name: string, maker: string) {
  const n = name.trim();
  return n.toLowerCase().startsWith(maker.toLowerCase() + " ") ? n.slice(maker.length).trim() : n;
}

// ---------------------------------------------------------------- remembered makers

let vendors: Vendor[] = [];
let loaded = false;

export async function loadVendors(): Promise<Vendor[]> {
  if (loaded) return vendors;
  try {
    const raw = await invoke<string>("appdata_load", { name: "vendors.json" });
    const list = raw.trim() ? JSON.parse(raw) : [];
    vendors = Array.isArray(list) ? list : [];
    // manufacturers' files saved before a fact about their models was known
    vendors = vendors.map((v) => ({ ...v, models: v.models.map((m) => ({ ...m, patch: { ...m.patch, ...knownFacts({ maker: v.maker, model: m.model }) } })) }));
  } catch {
    vendors = [];
  }
  loaded = true;
  return vendors;
}

const persist = () => invoke("appdata_save", { name: "vendors.json", json: JSON.stringify(vendors, null, 2) }).catch(() => {});

/** Remember a manufacturer's file (a newer file for the same maker replaces its models of the same name). */
export function addVendor(v: Vendor): Vendor[] {
  const old = vendors.find((x) => x.maker.toLowerCase() === v.maker.toLowerCase());
  const keep = old ? old.models.filter((m) => !v.models.some((n) => n.model === m.model)) : [];
  vendors = [...vendors.filter((x) => x !== old), { ...v, models: [...keep, ...v.models] }];
  persist();
  return vendors;
}

export function removeVendorModel(maker: string, model: string): Vendor[] {
  vendors = vendors
    .map((v) => (v.maker === maker ? { ...v, models: v.models.filter((m) => m.model !== model) } : v))
    .filter((v) => v.models.length);
  persist();
  return vendors;
}
