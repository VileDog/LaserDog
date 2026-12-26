// A laser set up from a device file keeps the user's changes apart from the manufacturer's values (docs/PIDEV.md §10).
// It remembers a stamp of every value its device gave it (`Machine.deviceBase`); a value that no longer matches its
// stamp is the user's. When a newer version of the device arrives, the laser takes the new values everywhere the user
// hasn't changed something, and Device Settings can list what the user changed, with the manufacturer's value.
import { t } from "../i18n";
import { LASER_CATALOG, fromCatalog, type CatalogModel } from "../laserCatalog";
import { reportsAs } from "./match";
import type { Machine } from "../types";
import { newer } from "./load";
import { driverOf, driverOptions } from "./drivers";
import { profileFor } from "./write";

type Flat = Record<string, unknown>;

/** The user's own: who the laser is, how it's connected, where jobs start and leave the head, its rotary, test
 *  presets, the choices on the manufacturer's Device Settings pages, what's been reported. */
const SKIP = new Set([
  "id", "name", "watts", "maker", "model", "device", "deviceBase", "connKind", "address", "link", "startFrom", "finishAt", "rotary",
  "homeChosen", "jobDone", "worksSent", "virtualLaser", "testPresets", "testDefaults", "testOutline", "makerSettings", "printCut",
]);
/** Settings blocks compared value by value (a changed frame speed doesn't make the whole galvo block the user's). */
const DEEP = new Set(["galvo", "gcode", "options"]);

const isPlain = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
function sortKeys(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(sortKeys);
  if (isPlain(x)) return Object.fromEntries(Object.keys(x).sort().filter((k) => x[k] != null).map((k) => [k, sortKeys(x[k])]));
  return x;
}

/** A value as a short string: itself, or a hash for big ones (lens corrections). Missing and null stamp as "". */
export function stamp(v: unknown): string {
  if (v == null) return "";
  const s = JSON.stringify(sortKeys(v));
  if (s.length <= 400) return s;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return `#${(h >>> 0).toString(16)}:${s.length}`;
}

/** A laser's device-given settings by path ("bedW", "galvo.frameSpeed", "macros#acmer-focus"). */
export function flatten(m: Partial<Machine>): Flat {
  const out: Flat = {};
  for (const [k, v] of Object.entries(m)) {
    if (SKIP.has(k) || v == null) continue;
    // a gantry laser's galvo block is unused (older saved lasers lack some of it)
    if (k === "galvo" && m.motion !== "galvo") continue;
    if (DEEP.has(k) && isPlain(v)) for (const [sk, sv] of Object.entries(v)) { if (sv != null) out[`${k}.${sk}`] = sv; }
    else if (k === "macros" && Array.isArray(v)) for (const mc of v as { id: string }[]) out[`macros#${mc.id}`] = mc;
    else out[k] = v;
  }
  return out;
}

/** Paths compared for this laser (a gantry laser's galvo block isn't, even where an older stamp has it). */
const counts = (m: Pick<Machine, "motion">, p: string) => m.motion === "galvo" || !p.startsWith("galvo.");

/** Two stamps say the same: empty values (none, off, "", [], {}) all count as none, so a laser that saved an empty
 *  list where its device gives nothing hasn't changed anything (the user, 2026-12-08: Device Settings listed equal values). */
const EMPTY = new Set(["", "false", "0", '""', "[]", "{}"]);
export const sameStamp = (a: string, b: string) => a === b || (EMPTY.has(a) && EMPTY.has(b));

const stamps = (f: Flat): Record<string, string> => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, stamp(v)]));

/** The catalog laser a laser was set up from: by its device (and variant), or by manufacturer and model. */
export function deviceEntryOf(m: Pick<Machine, "device" | "maker" | "model">, list = LASER_CATALOG): { maker: string; model: CatalogModel } | undefined {
  const all = list.flatMap((c) => c.models.filter((x) => x.device).map((x) => ({ maker: c.maker, model: x })));
  if (m.device) {
    const hit = all.find(({ model: x }) => x.device!.id === m.device!.id && (x.device!.variant ?? "") === (m.device!.variant ?? ""));
    if (hit) return hit;
  }
  return all.find(({ maker, model: x }) => maker === m.maker && x.model === m.model);
}

/** The settings a laser's device gives it now (at the laser's power), by path. */
export function deviceValues(profiles: Machine[], m: Machine, entry = deviceEntryOf(m)): Flat | undefined {
  if (!entry) return undefined;
  const d = fromCatalog(profiles, entry.maker, entry.model, m.watts);
  return d ? flatten(d) : undefined;
}

const refOf = (x: CatalogModel) => ({ id: x.device!.id, version: x.device!.version, ...(x.device!.variant ? { variant: x.device!.variant } : {}) });

/** The manufacturer's macros for a laser set up from a device (as its device gives them now), and how each stands
 *  in the laser's list: the ones the user changed, and the ones they deleted. Undefined when its device has none. */
export interface MakerMacros {
  /** the manufacturer's name, for "Longer's version" */
  by: string;
  list: NonNullable<Machine["macros"]>;
  /** ids the user changed */
  edited: Set<string>;
  /** the manufacturer's macros not in the laser's list (deleted) */
  missing: NonNullable<Machine["macros"]>;
}

export function makerMacros(profiles: Machine[], m: Machine, mine = m.macros ?? []): MakerMacros | undefined {
  if (!m.device) return undefined;
  const now = deviceValues(profiles, m);
  if (!now) return undefined;
  const list = Object.entries(now).filter(([p]) => p.startsWith("macros#")).map(([, v]) => v) as NonNullable<Machine["macros"]>;
  if (!list.length) return undefined;
  const have = new Map(mine.map((x) => [x.id, x]));
  return {
    by: m.maker?.trim() || "the manufacturer",
    list,
    edited: new Set(list.filter((x) => have.has(x.id) && stamp(have.get(x.id)) !== stamp(x)).map((x) => x.id)),
    missing: list.filter((x) => !have.has(x.id)),
  };
}

/** What a laser's device update did: values it took, and values the manufacturer changed that the user had changed too. */
export interface Updated {
  machine: Machine;
  from?: string;
  to: string;
  taken: string[];
  kept: string[];
}

/** Bring a laser up to date with its device: remember the device's values if it hasn't yet (lasers added before
 *  this, or from the built-in tables), or take a newer version's values where the user hasn't changed them.
 *  Undefined when there's nothing to do. */
export function updateFromDevice(profiles: Machine[], m: Machine): Updated | undefined {
  if (m.virtualLaser) return undefined;
  const entry = deviceEntryOf(m);
  if (!entry) return undefined;
  const ref = refOf(entry.model);
  if (m.deviceBase && m.device && (m.device.id !== ref.id || newer(ref.version, m.device.version) <= 0)) return undefined;
  const now = deviceValues(profiles, m, entry);
  if (!now) return undefined;
  if (!m.deviceBase || !m.device) {
    // what the device gives now becomes the base: anything the laser has that differs is the user's
    return { machine: { ...m, device: ref, deviceBase: stamps(now) }, to: ref.version, taken: [], kept: [] };
  }
  const base = m.deviceBase;
  const mine = flatten(m);
  const out: Machine = { ...m, galvo: m.galvo ? { ...m.galvo } : m.galvo, gcode: m.gcode ? { ...m.gcode } : m.gcode };
  const taken: string[] = [];
  const kept: string[] = [];
  const macros = new Map<string, unknown>();
  for (const p of new Set([...Object.keys(base), ...Object.keys(now)].filter((p) => counts(m, p)))) {
    const was = base[p] ?? "";
    const changedByUser = !sameStamp(stamp(mine[p]), was);
    const changedByMaker = !sameStamp(stamp(now[p]), was);
    if (!changedByMaker) continue;
    if (changedByUser) { kept.push(p); continue; }
    taken.push(p);
    if (p.startsWith("macros#")) macros.set(p.slice(7), now[p]);
    else setPath(out, p, now[p]);
  }
  if (macros.size) {
    // the user's list, in their order, with the manufacturer's new versions; then the manufacturer's new macros
    const list = (m.macros ?? []).flatMap((x) => (macros.has(x.id) ? (macros.get(x.id) ? [macros.get(x.id)] : []) : [x]));
    for (const [id, x] of macros) if (x && !list.some((y) => (y as { id: string }).id === id)) list.push(x);
    out.macros = list as Machine["macros"];
  }
  return { machine: { ...out, device: ref, deviceBase: stamps(now) }, from: m.device.version, to: ref.version, taken, kept };
}

/** The laser with its device's current values as the base (after "Save to the device" made its values the
 *  device's): what still differs is what the device can't say. */
export function rebaseOnDevice(profiles: Machine[], m: Machine): Machine {
  const entry = deviceEntryOf(m);
  const now = entry && deviceValues(profiles, m, entry);
  return entry && now ? { ...m, device: refOf(entry.model), deviceBase: stamps(now) } : m;
}

function setPath(m: Machine, p: string, v: unknown) {
  const [k, sk] = p.split(".");
  const o = m as unknown as Record<string, unknown>;
  if (sk === undefined) {
    if (v === undefined) delete o[k];
    else o[k] = v;
    return;
  }
  const block = { ...((o[k] as Record<string, unknown>) ?? {}) };
  if (v === undefined) delete block[sk];
  else block[sk] = v;
  o[k] = block;
}

/** A laser saved before drivers had options (docs/PIDEV.md §6.3) gets its profile and options: its device's, else
 *  the profile its model and settings fit best. Where it remembers its device's values, these join them (they're
 *  the manufacturer's, not the user's). Undefined when it has them already or its driver has none. */
export function fillDriverOptions(profiles: Machine[], m: Machine): Machine | undefined {
  const d = driverOf(m);
  if (!d?.options || Object.keys(m.options ?? {}).length) return undefined;
  const entry = deviceEntryOf(m);
  const from = entry ? fromCatalog(profiles, entry.maker, entry.model, m.watts) : null;
  const profile = from?.profile ?? m.profile ?? profileFor(d, m, profiles);
  const options = from?.options ?? driverOptions(d, profile)!;
  const out: Machine = { ...m, ...(profile ? { profile } : {}), options };
  if (m.deviceBase && from) out.deviceBase = { ...m.deviceBase, ...stamps(flatten({ profile, options })) };
  return out;
}

/** An xTool tells PiLight its model when it connects (the device's `connect.reportsAs`, else its model name). A laser that has no device yet (added by hand) takes the
 *  profile and options of the device for that model, so planning and the next connection use them. The match is on
 *  the catalog's data (the devices' model names), not on names written into the driver. */
export function reportedModelPatch(profiles: Machine[], m: Machine, reported: string, list = LASER_CATALOG): Partial<Machine> | undefined {
  if (m.device || !reported.trim() || !driverOf(m)?.options) return undefined;
  const head = (x: string) => (x.toLowerCase().replace(/^\s*xtool\s*/, "").match(/[a-z0-9]+/) ?? [""])[0];
  const all = list.flatMap((c) => c.models.filter((x) => x.device && x.patch?.family === m.family).map((x) => ({ maker: c.maker, model: x })));
  const hit = all.find((x) => reportsAs(x.model, reported)) ?? all.find((x) => head(x.model.model) === head(reported));
  const d = hit && fromCatalog(profiles, hit.maker, hit.model, m.watts);
  if (!d || (d.profile === m.profile && stamp(d.options) === stamp(m.options) && m.model)) return undefined;
  return { maker: hit!.maker, model: m.model || reported.trim(), profile: d.profile, options: d.options };
}

/** A device-given setting the user changed: where, theirs, and the manufacturer's (as the device gives it now). */
export interface Changed {
  path: string;
  label: string;
  mine: unknown;
  maker: unknown;
}

/** A mirror's settings (`galvo.galvo1` / `galvo2`) with this laser's own Scale: the Scale and Galvo lens tests set it
 *  (with the field calibration, which isn't the manufacturer's either), so it's no change to take back. */
const ownScale = (p: string, theirs: unknown, mine: unknown) =>
  /^galvo\.galvo[12]$/.test(p) && isPlain(theirs) && isPlain(mine) ? { ...theirs, scale: mine.scale } : theirs;

/** The manufacturer's settings this laser no longer has as given. */
export function userChanges(profiles: Machine[], m: Machine): Changed[] {
  if (!m.deviceBase) return [];
  const now = deviceValues(profiles, m);
  if (!now) return [];
  const mine = flatten(m);
  return [...new Set([...Object.keys(m.deviceBase), ...Object.keys(now)])]
    // changed since the device gave it, and not what the manufacturer gives now (a value the user set that a newer
    // device version also has is no longer a change of theirs)
    .filter((p) => counts(m, p) && !sameStamp(stamp(mine[p]), m.deviceBase![p] ?? "") && !sameStamp(stamp(mine[p]), stamp(ownScale(p, now[p], mine[p]))))
    .map((p) => ({ path: p, label: labelOf(p, (mine[p] ?? now[p]) as { name?: string }), mine: mine[p], maker: ownScale(p, now[p], mine[p]) }));
}

/** The laser with one setting (or all, no path) back to the manufacturer's value. */
export function withMakerValue(profiles: Machine[], m: Machine, path?: string): Machine {
  const out: Machine = { ...m };
  for (const c of userChanges(profiles, m)) {
    if (path && c.path !== path) continue;
    if (c.path.startsWith("macros#")) {
      const id = c.path.slice(7);
      const list = (out.macros ?? []).filter((x) => x.id !== id);
      out.macros = (c.maker ? [...list, c.maker] : list) as Machine["macros"];
    } else setPath(out, c.path, c.maker);
  }
  return out;
}

const LABELS: Record<string, string> = {
  bedW: t("Work area width"), bedH: t("Work area height"), origin: t("Origin"), maxRate: t("Max speed"), accel: t("Acceleration"),
  sMax: t("Max power value"), spot: t("Beam spot"), kind: t("Laser"), motion: t("Motion"), controller: t("Controller"), baud: t("USB speed"),
  zAxis: t("Motorized Z"), zReverse: t("Reverse Z"), maxHeight: t("Max height"), autoFocus: t("Auto focus"), camera: t("Camera"),
  homeOnConnect: t("Home when connected"), homeFirst: t("Home first"), dynamicPower: t("Dynamic power"), arcFitting: t("Arcs"),
  fixedPower: t("Fixed power"), "galvo.fieldSize": t("Field lens"), "galvo.cor": t("Lens corrections"),
  "galvo.correction": t("Field calibration"), "galvo.frameSpeed": t("Frame speed"), "galvo.jumpSpeed": t("Jump speed"),
  "galvo.maxSpeed": t("Top marking speed"), "galvo.minFreqKhz": t("Lowest frequency"), "galvo.maxFreqKhz": t("Highest frequency"),
  "galvo.galvo2IsX": t("Galvo 2 is X"), "galvo.galvo1": t("Galvo 1"), "galvo.galvo2": t("Galvo 2"), "galvo.fpk": t("First pulse killer"), "galvo.tickle": t("Tickle"), "galvo.zStepsPerMm": t("Z steps per mm"),
  "galvo.sourceOutput": t("Source output"), "galvo.sourceHigh": t("Level for blue"), "galvo.irScale1": t("Infrared scale, galvo 1"), "galvo.irScale2": t("Infrared scale, galvo 2"), "galvo.jobOutput": t("Output on during jobs"),
};

/** "galvo.laserOnDelay" → "Laser on delay"; a macro by its id. */
export function labelOf(p: string, macro?: { name?: string }): string {
  if (LABELS[p]) return LABELS[p];
  if (p.startsWith("macros#")) return `Macro “${macro?.name ?? p.slice(7)}”`;
  const w = p.split(".").pop()!.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return w.charAt(0).toUpperCase() + w.slice(1);
}
