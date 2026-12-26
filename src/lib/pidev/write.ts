// Writing laser device files (docs/PIDEV.md §11): a laser as PiLight has it → device.json (only what differs from its
// driver's starting profile) plus the files it refers to, and a device → a .pidev zip. The Laser Device Editor
// starts from these; `toModel` in load.ts is the way back, and a test checks the two agree.
import type { Machine } from "../types";
import { DRIVERS, driverById, driverOf, driverOptions, type DriverDescriptor } from "./drivers";
import { linksFor, savesOnly } from "../connKinds";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
export type Files = Record<string, unknown>;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** A reverse-domain style id from a manufacturer and model ("user.my-shop.k40-plus"). */
export function suggestId(manufacturer: string, model: string, prefix = "user"): string {
  const slug = (s: string) => s.toLowerCase().replace(/×/g, "x").replace(/\+/g, " plus ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${prefix}.${slug(manufacturer) || "laser"}.${slug(model) || "model"}`;
}

/** The next version of a device someone edits (1.0.0 → 1.1.0). */
export function nextVersion(v: string): string {
  const [a, b] = v.split(".").map((x) => Number(x) || 0);
  return `${a}.${b + 1}.0`;
}

/** The driver profile a laser runs on, for drivers with profiles (xTool): its device's, else the one whose starting
 *  profile matches it best. */
export function profileFor(d: DriverDescriptor, m: Machine, profiles: Machine[]): string | undefined {
  if (!d.profiles) return undefined;
  const names = Object.keys(d.profiles);
  const name = (m.model ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const score = (n: string) => {
    const p = profiles.find((x) => x.id === d.profiles![n].base);
    if (!p) return -1;
    // the model's name names the profile (the longest that fits: "F2 Ultra UV" is f2-ultra-uv, not f2), else the
    // starting profile it matches best
    return (name.startsWith(n) ? 100 + n.length : 0) + (p.id === m.id ? 50 : 0) + (p.family === m.family ? 4 : 0) + (p.kind === m.kind ? 2 : 0) + (p.motion === m.motion ? 1 : 0);
  };
  return names.reduce((best, n) => (score(n) > score(best) ? n : best), names[0]);
}

/** The built-in profile a device on this driver starts from. */
export function startingProfile(d: DriverDescriptor, kind: string, profile: string | undefined, profiles: Machine[]): Machine | undefined {
  const id = d.profiles ? (profile ? d.profiles[profile]?.base : undefined) : d.baseByKind?.[kind as never];
  return profiles.find((p) => p.id === id);
}

export interface Meta {
  manufacturer: string;
  model: string;
  id?: string;
  version?: string;
  author?: string;
  about?: string;
  supportUrl?: string;
  app?: string;
  verified?: boolean;
  /** power choices (W); the laser's own when not given */
  watts?: number[];
}

/** A laser as a device: everything that differs from its driver's starting profile, and the files it needs (lens
 *  corrections, a calibration, xTool camera data). Problems are what a device can't say (the editor shows them). */
export function deviceFromMachine(profiles: Machine[], m: Machine, meta: Meta, extra: { xtool?: unknown; profile?: string } = {}): { json: Json; files: Files; problems: string[] } {
  const problems: string[] = [];
  const files: Files = {};
  const d = driverOf(m) ?? DRIVERS[0];
  if (!driverOf(m)) problems.push(`LaserDog has no driver for a ${m.controller} controller yet; it's set up as GRBL.`);
  const profile = extra.profile && d.profiles?.[extra.profile] ? extra.profile : m.profile && d.profiles?.[m.profile] ? m.profile : profileFor(d, m, profiles);
  const B = startingProfile(d, m.kind, profile, profiles) ?? profiles[0];

  const laser: Json = { kind: m.kind, motion: m.motion, watts: meta.watts ?? (m.watts ? [m.watts] : []), workArea: { x: m.bedW, y: m.bedH, ...(m.origin !== B.origin ? { origin: m.origin } : {}) } };
  if (m.spot !== B.spot) laser.spot = m.spot;
  if ((m.maxHeight ?? 0) !== (B.maxHeight ?? 0)) laser.maxHeight = m.maxHeight;
  const features: Json = {};
  for (const k of ["zAxis", "camera", "autoFocus"] as const) if (!!m[k] !== !!B[k]) features[k] = !!m[k];
  if (Object.keys(features).length) laser.features = features;

  const settings: Json = profile ? { profile } : {};
  const layerFields: Json = {};
  let corrections: Json;
  if (m.fixedPower && !B.fixedPower) layerFields.hide = ["power"];
  if (m.customFields?.length) layerFields.custom = m.customFields.map((f) => ({ ...f, ...(f.kind === "boolean" ? { default: !!f.default } : {}) }));
  if (d.galvoCard) {
    if (m.maxRate !== B.maxRate) settings.maxRate = m.maxRate;
    const g = galvoToDevice(d, m.galvo, B.galvo, files, "lens");
    Object.assign(settings, g.settings);
    if (g.lens) corrections = { lens: g.lens };
    if (g.ranges) layerFields.ranges = g.ranges;
  } else if ("camera" in d.settings) {
    // drivers whose camera data is a file in the package (xTool)
    if (!!m.homeFirst !== !!B.homeFirst) settings.homeFirst = !!m.homeFirst;
    if (m.bedZ !== undefined && m.bedZ !== B.bedZ && "bedZ" in d.settings) settings.bedZ = m.bedZ;
    if (extra.xtool) { settings.camera = "camera.json"; files["camera.json"] = extra.xtool; }
  } else {
    for (const k of Object.keys(d.settings)) if (!same((m as Json)[k], (B as Json)[k])) settings[k] = (m as Json)[k];
  }
  // driver options the laser has that its profile doesn't
  const given = driverOptions(d, profile);
  if (given && m.options) {
    const own = Object.fromEntries(Object.entries(m.options).filter(([k, v]) => k in given && given[k] !== v));
    if (Object.keys(own).length) settings.options = own;
  }
  const links = linksFor(m);
  const connect: Json = {};
  for (const l of ["usb", "wifi", "ethernet"] as const) if (links[l] && d.links.includes(l)) connect[l] = {};
  if (savesOnly(m) && d.links.includes("file")) connect.file = {};
  if (d.id === "jcz" && connect.usb) connect.usb = { ids: [{ vid: "0x9588", pid: "0x9899" }] };
  const start = m.link && connect[m.link] ? m.link : Object.keys(connect)[0];
  const json: Json = {
    pidev: 1,
    id: meta.id ?? suggestId(meta.manufacturer, meta.model),
    version: meta.version ?? "1.0.0",
    manufacturer: meta.manufacturer,
    model: meta.model,
    author: meta.author ?? meta.manufacturer,
    ...(meta.app ? { app: meta.app } : {}),
    ...(meta.supportUrl ? { supportUrl: meta.supportUrl } : {}),
    ...(meta.about ? { about: meta.about } : {}),
    ...(meta.verified ? { verified: true } : {}),
    laser,
    driver: { id: d.id, ...(Object.keys(settings).length ? { settings } : {}) },
    connect: { ...(start ? { start } : {}), ...connect },
    ...(Object.keys(layerFields).length ? { layerFields } : {}),
    ...(corrections ? { corrections } : {}),
    ...(m.macros?.length && !same(m.macros, B.macros) ? { macros: m.macros } : {}),
  };
  return { json, files, problems };
}

/** A galvo block as device settings: the card settings that differ from the starting profile, the lens (field size,
 *  corrections and calibration as files named after `tag`), and the frequency and speed ranges. */
export function galvoToDevice(d: DriverDescriptor, G: Json = {}, BG: Json = {}, files: Files, tag: string) {
  const lens: Json = {};
  if (G.fieldSize !== BG.fieldSize || G.cor) lens.fieldSize = G.fieldSize;
  if (G.cor) { lens.cor = `lens/${tag}.json`; files[lens.cor] = G.cor; }
  if (G.correction) { lens.calibration = `lens/${tag}-calibration.json`; files[lens.calibration] = G.correction; }
  const ranges: Json = {};
  if (G.minFreqKhz !== BG.minFreqKhz || G.maxFreqKhz !== BG.maxFreqKhz) ranges.frequency = { min: G.minFreqKhz, max: G.maxFreqKhz };
  if (G.maxSpeed !== BG.maxSpeed && G.maxSpeed) ranges.speed = { max: G.maxSpeed };
  const settings: Json = {};
  for (const k of new Set([...Object.keys(G), ...Object.keys(BG)])) {
    if (["fieldSize", "cor", "correction", "corFile", "minFreqKhz", "maxFreqKhz", "maxSpeed"].includes(k)) continue;
    if (!same(G[k], BG[k]) && d.settings[k] && G[k] !== undefined) settings[k] = G[k];
  }
  return { settings, lens: Object.keys(lens).length ? lens : undefined, ranges: Object.keys(ranges).length ? ranges : undefined };
}

/** A new, empty device for a driver and laser kind: the driver's defaults fill everything. */
export function blankDevice(driverId: string, kind: string, profiles: Machine[]): Json {
  const d = driverById(driverId)!;
  const profile = d.profiles ? Object.keys(d.profiles)[0] : undefined;
  const B = startingProfile(d, kind, profile, profiles);
  return {
    pidev: 1, id: "", version: "1.0.0", manufacturer: "", model: "", author: "",
    laser: { kind, motion: B?.motion ?? d.motion[0], watts: [B?.watts ?? 10], workArea: { x: B?.bedW ?? 400, y: B?.bedH ?? 400 } },
    driver: { id: d.id, ...(profile ? { settings: { profile } } : {}) },
    connect: { start: d.links[0], [d.links[0]]: {} },
  };
}

// ---------------------------------------------------------------- the zip

let crcTable: Uint32Array | null = null;
function crc32(b: Uint8Array): number {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  let c = ~0;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

async function deflate(b: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([b as BlobPart]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A device as a .pidev: a zip (deflated) with device.json at its root and the files beside it (JSON values, or
 *  bytes as they are: a picture). */
export async function zipPidev(json: Json, files: Files): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const entries: [string, Uint8Array][] = [["device.json", enc.encode(JSON.stringify(json, null, 2) + "\n")], ...Object.entries(files).map(([p, v]): [string, Uint8Array] => [p, v instanceof Uint8Array ? v : enc.encode(JSON.stringify(v))])];
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let off = 0;
  for (const [name, data] of entries) {
    const packed = await deflate(data);
    const nm = enc.encode(name);
    const crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(8, 8, true); h.setUint32(14, crc, true);
    h.setUint32(18, packed.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nm.length, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(10, 8, true); c.setUint32(16, crc, true);
    c.setUint32(20, packed.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
    parts.push(new Uint8Array(h.buffer), nm, packed);
    central.push(new Uint8Array(c.buffer), nm);
    off += 30 + nm.length + packed.length;
  }
  const cdSize = central.reduce((s, p) => s + p.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
  e.setUint32(12, cdSize, true); e.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(e.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}
