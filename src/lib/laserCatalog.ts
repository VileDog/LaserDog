// Known lasers for the Add Laser wizard's "By manufacturer and model" path: the laser device files PiLight ships
// (devices/<id>/, gathered by pidev/shipped.ts), lasers shared by PiLight users, and devices the user installed.
// Each model starts from one of its driver's built-in profiles and says what differs. Add lasers as device files.
import type { Machine } from "./types";
import type { Vendor } from "./lbvendor";
import type { XtoolProfile } from "./xcamAlign";
import { CONTRIBUTED } from "./contributed";
import { sharedModel } from "./sharedLasers";
import { checkDevice, deviceModels, newer, type Device, type DeviceRef } from "./pidev/load";
import { shippedDevices } from "./pidev/shipped";
import { driverOf } from "./pidev/drivers";

export interface CatalogModel {
  model: string;
  /** machine profile it's based on (crates/core/src/machine.rs presets) */
  base: string;
  /** laser power choices, watts (the first is the default) */
  powers: number[];
  /** anything that differs from the base profile */
  patch?: Partial<Machine>;
  /** a short note shown when it's picked */
  note?: string;
  /** run on a real laser of this model with PiLight (jobs burned). Others show as "unverified" until someone says it works. */
  verified?: boolean;
  /** material settings that come with it (a shared laser's), added to the library when it's added */
  materials?: import("./sharedLasers").SharedMaterial[];
  /** the manufacturer's own material settings, by the laser power chosen (W); takes the place of `materials` for that power.
   *  Settings hold only what differs from the library's defaults. */
  makerMaterials?: { source: string; byPower: Record<number, import("./sharedLasers").SharedMaterial[]> };
  /** versions of one laser (e.g. its lenses) share a group: adding one offers to add the others too */
  group?: string;
  /** what tells this version apart within its group ("150 mm lens") */
  variant?: string;
  /** the version picked first (its device file's `default`) */
  first?: boolean;
  /** xTool V2 models measured on a real machine: camera targets, red dot, Measure */
  xtool?: XtoolProfile;
  /** the manufacturer's own Device Settings pages (deviceTabs.ts) */
  pages?: import("./deviceTabs").MakerPage[];
  /** its device's picture (a data URL) */
  image?: string;
  /** came from a laser device file (.pidev, docs/PIDEV.md): PiLight's own, or one the user installed */
  device?: DeviceRef;
  /** came from a manufacturer file (.lbvendor) the user imported */
  imported?: { file: string; found: string[]; image?: string; supportUrl?: string };
}

export interface CatalogMaker {
  maker: string;
  /** the app this manufacturer's lasers are normally used with, named in the laser test's recording step (LightBurn if not set) */
  app?: string;
  models: CatalogModel[];
}

// Every laser PiLight knows is a device file in devices/<id>/ (docs/PIDEV.md), added below with `addDevice`.
const CATALOG: CatalogMaker[] = [];

// lasers shared by PiLight users (src/lib/contributed/*.json), under their maker
for (const s of CONTRIBUTED) {
  const model = sharedModel(s);
  const same = CATALOG.find((c) => c.maker.toLowerCase() === s.maker.toLowerCase());
  if (same) {
    if (!same.models.some((x) => x.model.toLowerCase() === model.model.toLowerCase())) same.models.push(model);
  } else CATALOG.push({ maker: s.maker, models: [model] });
}
CATALOG.sort((a, b) => a.maker.localeCompare(b.maker, undefined, { sensitivity: "base" }));

const byModel = (a: CatalogModel, b: CatalogModel) => a.model.localeCompare(b.model, undefined, { numeric: true, sensitivity: "base" });

/** The catalog with each manufacturer's models in name order ("F2" before "F2 Ultra", "M1" before "M2"). Laser
 *  device files (shipped, then the user's) join it with `addDevice`. */
export const LASER_CATALOG: CatalogMaker[] = CATALOG.map((c) => ({ ...c, models: [...c.models].sort(byModel) }));

/** Put a device's models in the catalog. They take the place of a shared laser of the same manufacturer and
 *  model, and of an older version of the same device; a newer version already there is kept. Returns false (and
 *  changes nothing) if the device has errors. */
export function addDevice(dev: Device): boolean {
  const check = checkDevice(dev);
  if (check.errors.length) {
    console.warn(`Laser device ${dev.json?.id ?? dev.source} not loaded:`, check.errors);
    return false;
  }
  const { maker, app, models } = deviceModels(dev);
  const same = (m: CatalogModel) => m.device?.id === dev.json.id;
  const have = LASER_CATALOG.flatMap((c) => c.models).find(same);
  if (have?.device && newer(have.device.version, dev.json.version) > 0) return true;
  for (const c of LASER_CATALOG) c.models = c.models.filter((m) => !same(m));
  let mk = LASER_CATALOG.find((c) => c.maker.toLowerCase() === maker.toLowerCase());
  if (!mk) {
    mk = { maker, ...(app ? { app } : {}), models: [] };
    LASER_CATALOG.push(mk);
    LASER_CATALOG.sort((a, b) => a.maker.localeCompare(b.maker, undefined, { sensitivity: "base" }));
  }
  if (app && !mk.app) mk.app = app;
  const names = new Set(models.map((m) => m.model.toLowerCase()));
  mk.models = [...mk.models.filter((m) => !names.has(m.model.toLowerCase())), ...models].sort(byModel);
  return true;
}

/** Take a device's models out of the catalog (a maker left with none goes too). */
export function removeDevice(id: string): void {
  for (const c of LASER_CATALOG) c.models = c.models.filter((m) => m.device?.id !== id);
  for (let i = LASER_CATALOG.length - 1; i >= 0; i--) if (!LASER_CATALOG[i].models.length) LASER_CATALOG.splice(i, 1);
}

for (const d of shippedDevices()) addDevice(d);

/** The built-in list plus the makers imported from .lbvendor files. */
export function catalogWith(vendors: Vendor[]): CatalogMaker[] {
  const list: CatalogMaker[] = LASER_CATALOG.map((c) => ({ ...c, models: [...c.models] }));
  for (const v of vendors) {
    const models: CatalogModel[] = v.models.map((m) => ({
      model: m.model,
      base: m.patch.motion === "galvo" ? "fiber-30w" : "diode-10w",
      powers: m.patch.watts ? [m.patch.watts] : [],
      patch: { family: "", ...m.patch },
      note: m.notes.join(" ") || undefined,
      imported: { file: v.file, found: m.found, image: v.image, supportUrl: v.supportUrl },
    }));
    const same = list.find((c) => c.maker.toLowerCase() === v.maker.toLowerCase());
    if (same) same.models.push(...models);
    else list.push({ maker: v.maker, models });
  }
  // manufacturers A→Z
  list.sort((a, b) => a.maker.localeCompare(b.maker, undefined, { sensitivity: "base" }));
  return list;
}

/** The other versions of a catalog laser (same maker and group, e.g. its other lenses). */
export function variantsOf(catalog: CatalogMaker[], maker?: string, model?: string): CatalogModel[] {
  const mk = catalog.find((c) => c.maker.toLowerCase() === (maker ?? "").toLowerCase());
  const me = mk?.models.find((x) => x.model === model);
  if (!mk || !me?.group) return [];
  return mk.models.filter((x) => x !== me && x.group === me.group);
}

/** The laser a catalog pick describes (a new entry, not yet saved). */
export function fromCatalog(profiles: Machine[], maker: string, model: CatalogModel, watts?: number): Machine | null {
  const base = profiles.find((m) => m.id === model.base);
  if (!base) return null;
  const w = watts ?? model.patch?.watts ?? base.watts;
  // "Laser Master 3 (20 W / 40 W)" is one model at two powers: its name has only the one picked
  const [short, more] = model.model.split(" / ");
  const own = more && model.powers.length ? short.replace(/\s*\([^)]*$/, "").replace(/\s*\d+(\.\d+)? ?W$/i, "") : short;
  // and not twice: "Delta 40 W" says it already
  const power = model.powers.length && !new RegExp(`(^|[^\\d.])${w} ?W\\b`, "i").test(own) ? ` ${w} W` : "";
  // a model may change a few galvo settings (the lens field…) without wiping the rest
  const galvo = model.patch?.galvo && base.galvo ? { ...base.galvo, ...model.patch.galvo } : (model.patch?.galvo ?? base.galvo);
  const device = model.device ? { id: model.device.id, version: model.device.version, ...(model.device.variant ? { variant: model.device.variant } : {}) } : undefined;
  return { ...base, ...model.patch, ...(galvo ? { galvo } : {}), watts: w, maker, model: model.model, name: `${maker} ${own}${power}`, ...(device ? { device } : {}) };
}

/** The network port a laser's device file names for this way of connecting (`connect.wifi.port`), if any */
export function devicePort(m: Pick<Machine, "device">, link: string | undefined): number | undefined {
  const d = m.device && link ? LASER_CATALOG.flatMap((c) => c.models).find((x) => x.device?.id === m.device!.id)?.device : undefined;
  return d?.connect?.[link!]?.port;
}

/** The measured xTool profile for a laser added from the catalog (by maker and model), if any. */
export function xtoolProfileFor(m: { maker?: string; model?: string } | null | undefined): XtoolProfile | null {
  if (!m?.maker || !m.model) return null;
  return LASER_CATALOG.find((c) => c.maker === m.maker)?.models.find((x) => x.model === m.model)?.xtool ?? null;
}

/** The app a laser is normally used with (for the laser test's "Show PiLight how … does it" step). */
export function makerAppFor(m: { maker?: string; controller?: string; family?: string } | null | undefined): string {
  const own = driverOf(m)?.makerApp;
  if (own) return own;
  const c = m?.maker ? LASER_CATALOG.find((x) => x.maker.toLowerCase() === m.maker!.toLowerCase()) : undefined;
  return c?.app ?? "LightBurn";
}

/** The makers and models that use a GRBL controller (for Find my Laser: a GRBL board doesn't say which laser it's in). */
export function grblCatalog(profiles: Pick<Machine, "id" | "controller">[], list: CatalogMaker[] = LASER_CATALOG): CatalogMaker[] {
  return catalogOn(profiles, "grbl", list);
}

/** The makers and models on one controller (a GRBL board, a BSL or JCZ galvo card…). */
export function catalogOn(profiles: Pick<Machine, "id" | "controller">[], controller: string, list: CatalogMaker[] = LASER_CATALOG): CatalogMaker[] {
  const ctl = (x: CatalogModel) => x.patch?.controller ?? profiles.find((p) => p.id === x.base)?.controller;
  return list.map((c) => ({ ...c, models: c.models.filter((x) => ctl(x) === controller) })).filter((c) => c.models.length > 0);
}

// words some GRBL lasers report (their USB name, $I build info) that name the maker without saying it
const MAKER_HINTS: [RegExp, string][] = [
  [/\bOLF\b|ortur/i, "Ortur"],
  [/falcon|creality/i, "Creality"],
  [/\bray ?5\b|longer/i, "Longer"],
  [/jinsoku|sainsmart/i, "SainSmart"],
];

/** The maker a found GRBL laser most likely is, from what it reported, if one of the listed makers fits. */
export function guessMaker(makers: CatalogMaker[], said: string): string | undefined {
  const flat = said.toLowerCase().replace(/[^a-z0-9]/g, "");
  const named = makers.find((c) => {
    const n = c.maker.toLowerCase().replace(/[^a-z0-9]/g, "");
    return n.length >= 3 && flat.includes(n);
  });
  if (named) return named.maker;
  for (const [re, maker] of MAKER_HINTS) if (re.test(said) && makers.some((c) => c.maker === maker)) return maker;
  return undefined;
}

/** A catalog laser nobody has confirmed works with PiLight yet (lasers set up by hand or from a file aren't in the catalog: null). */
export function unverifiedModel(m: { maker?: string; model?: string } | null | undefined, list: CatalogMaker[] = LASER_CATALOG): boolean {
  if (!m?.maker || !m.model) return false;
  const x = list.find((c) => c.maker.toLowerCase() === m.maker!.toLowerCase())?.models.find((y) => y.model === m.model);
  return !!x && !x.imported && !x.verified;
}

/** The wording shown beside an unverified laser and under the list. */
export const UNVERIFIED = "unverified";
export const UNVERIFIED_NOTE = "Unverified: nobody has told PiLight yet that this exact laser works with it. It uses PiLight's standard driver for its kind and should work; once you've run a job, Device Settings lets you say how it went.";
