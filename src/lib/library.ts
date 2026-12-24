// Material library: tested cut settings per machine, persisted in the app's
// data folder (materials.json, with a .bak of the previous save).
import { invoke } from "@tauri-apps/api/core";
import { MATERIALS } from "./materials";
import type { Dither, Layer, LayerMode, Machine } from "./types";
import { fromOperation, MODE_CHOICES, modeChoice, modeLabel, type ModeChoice } from "./layerMode";
import type { MaterialPhoto } from "./materialPhotos";
import { plasmaOf, type PlasmaCut } from "./plasma";
import { bladeOf, type BladeCut } from "./blade";
import { defaultSpeedUnit, fmtSpeed, type SpeedUnit, type Units } from "./units";

/** The parts of a layer a library entry stores (everything but identity). */
export type CutSettings = Omit<Layer, "id" | "name" | "color" | "enabled" | "cut">;

export const SETTING_KEYS: (keyof CutSettings)[] = [
  "mode", "speed", "powerMax", "powerMin", "passes", "interval", "scanAngle", "dither", "bidir", "overscan", "overscanPct", "overscanAuto",
  "airAssist", "airLevel", "frequencyKhz", "pulseNs", "laserSource", "wobble", "wobbleSize", "wobbleStep",
  "tabs", "tabCount", "tabSize", "tabsSkipInner", "crosshatch", "angleStep", "fillIndividually", "zOffset", "zStep", "zEvery", "outline", "outlineSpeed", "outlinePower", "ramp", "rampLength", "rampMin", "dotWidth", "halftoneCell", "halftoneAngle", "kerfOffset", "overcut", "startAtCorners", "cutDirection", "leadIn", "leadOut", "perforate", "perfCut", "perfSkip", "plasma", "blade",
];

export interface MaterialEntry {
  id: string;
  material: string;
  /** mm; null when thickness doesn't matter (e.g. engraving) */
  thickness: number | null;
  /** optional short name telling apart settings of the same material and type ("Blue", "Deep"); the type itself
   *  (Cut, Line, Fill, Image) is `libraryType` */
  name: string;
  /** a Line setting that cuts through the material, listed as Cut instead of Line (the user, 2026-12-15). The same
   *  label as a layer's `cut`, which it sets when applied. Absent = not decided yet, so normalizeEntry reads the name */
  cut?: boolean;
  /** older libraries and shares: a free-text operation ("Cut", "Score", "color blue"). Read once by normalizeEntry
   *  and written alongside the name so older PiLight versions can still read the file. */
  operation?: string;
  /** machine the settings were tuned on ("" = any) */
  machineId: string;
  machineName: string;
  /** tuned for a laser model, not one laser (machineId ""): every laser added as this maker + model lists it
   *  (an import picks the model; the user, 2026-12-05) */
  maker?: string;
  model?: string;
  settings: CutSettings;
  notes: string;
  /** photos of what the setting did (materialPhotos.ts) */
  photos?: MaterialPhoto[];
  /** confirmed on a real cut */
  /** no longer shown or set by hand (the user, 2026-12-08); kept so older files and shares load. True for the
   *  user's own saves, false for imported and manufacturer's settings */
  tested: boolean;
  /** machines (ids) that list this entry in their Favorite Materials pulldown */
  favoriteFor?: string[];
  source: "user" | "import" | "lightburn" | "shared";
  created: string;
  updated: string;
}

export interface Library {
  version: 1;
  entries: MaterialEntry[];
}

export const emptyLibrary = (): Library => ({ version: 1, entries: [] });

let seq = Date.now() % 1e6;
/** Starred for this machine: shown in the layer's Favorite Materials pulldown. */
/** Listed under "This laser": made for it, for its maker + model, or for any laser. */
export function suitsLaser(e: Pick<MaterialEntry, "machineId" | "maker" | "model">, m: { id: string; maker?: string; model?: string } | null | undefined): boolean {
  if (!e.machineId && !e.model) return true;
  if (!m) return false;
  return e.machineId === m.id || (!!e.model && e.maker === m.maker && e.model === m.model);
}

/** Tag entries for a laser model (the import's Manufacturer / Model choice). */
export const forModel = (entries: MaterialEntry[], maker: string, model: string): MaterialEntry[] =>
  entries.map((e) => ({ ...e, machineId: "", machineName: `${maker} ${model}`, maker, model }));

export const isFavorite = (e: Pick<MaterialEntry, "favoriteFor">, machineId: string | undefined) => !!machineId && !!e.favoriteFor?.includes(machineId);

export const entryId = () => `m${(seq++).toString(36)}`;

/** What applying an entry puts on a layer: only today's material settings, so an older entry's offset pattern
 *  (no longer a material setting) leaves the layer's own alone. */
export function settingsToApply(s: Partial<CutSettings>): Partial<CutSettings> {
  const out: Record<string, unknown> = {};
  for (const k of SETTING_KEYS) if (s[k] !== undefined) out[k] = s[k];
  return out as Partial<CutSettings>;
}

export function settingsOf(l: Layer): CutSettings {
  const s = {} as Record<string, unknown>;
  for (const k of SETTING_KEYS) s[k] = l[k];
  if (modeChoice(l) !== "cut") s.kerfOffset = 0;
  return s as CutSettings;
}

/** Keys where the layer no longer matches the entry it was applied from (Cut and Line count as different types). */
export function differences(l: Layer, e: MaterialEntry): (keyof CutSettings)[] {
  return SETTING_KEYS.filter((k) => {
    if (k === "mode") return modeChoice(l) !== libraryType(e);
    // only cuts have a kerf offset; one saved without it counts as 0, which is what applying it sets
    if (k === "kerfOffset") return modeChoice(l) === "cut" && libraryType(e) === "cut" && Math.abs((l.kerfOffset ?? 0) - (e.settings.kerfOffset ?? 0)) > 1e-9;
    if (k === "plasma") return !!e.settings.plasma && Object.entries(plasmaOf(l)).some(([x, v]) => v !== plasmaOf(e.settings)[x as keyof PlasmaCut]);
    if (k === "blade") return !!e.settings.blade && Object.entries(bladeOf(l)).some(([x, v]) => v !== bladeOf(e.settings)[x as keyof BladeCut]);
    const a = l[k], b = e.settings[k];
    if (b === undefined) return false; // entry saved before this setting existed
    if (typeof b === "boolean") return !!a !== b; // a layer from before the setting existed reads as off
    return typeof a === "number" && typeof b === "number" ? Math.abs(a - b) > 1e-9 : a !== b;
  });
}

/** The library's types: the layer types people burn with. */
export type LibraryType = Exclude<ModeChoice, "tool">;
export const LIBRARY_TYPES: [LibraryType, string, string][] = MODE_CHOICES.filter((c): c is [LibraryType, string, string] => c[0] !== "tool");
export const libraryType = (e: Pick<MaterialEntry, "cut" | "settings">): LibraryType =>
  modeChoice({ mode: e.settings.mode, cut: e.cut }) as LibraryType;
/** What picking a type changes on an entry. */
export const libraryTypePatch = (e: Pick<MaterialEntry, "settings">, c: LibraryType): Pick<MaterialEntry, "cut" | "settings"> => ({
  cut: c === "cut" ? true : c === "line" ? false : undefined,
  settings: { ...e.settings, mode: c === "cut" ? "line" : c },
});

/** "Cut", "Fill · Blue": the type and, when there is one, the short name. */
export const typeAndName = (e: Pick<MaterialEntry, "name" | "settings" | "cut">) =>
  `${modeLabel({ mode: e.settings.mode, cut: e.cut })}${e.name ? ` · ${e.name}` : ""}`;

export const entryLabel = (e: Pick<MaterialEntry, "material" | "thickness" | "name" | "settings" | "cut">, u: Units = "mm") =>
  `${e.material}${e.thickness != null ? ` · ${thicknessLabel(e.thickness, u)}` : ""} · ${typeAndName(e)}`;

/** "Cut", "Cut (10 W)", "Cutting 3 mm", "Kiss cut": a name that says the setting cuts ("Cut-out" doesn't). */
const saysCut = (name: string | undefined) => /\bcut(ting)?\b(?![\s-]*outs?\b)/i.test(name ?? "");

/** An entry from an older library, file or share in today's shape: a free-text operation becomes its short name
 *  ("Deep engrave" → "Deep"), and a Score from before Cut and Score became Line keeps "Score" in its name. A line
 *  setting called "Cut" from before Cut was a library type (2026-12-15) becomes one, without the word in its name. */
export function normalizeEntry<T extends Partial<MaterialEntry> & { settings: CutSettings }>(e: T): T & { name: string } {
  const settings: CutSettings & { score?: boolean } = { ...e.settings };
  const wasScore = settings.score === true && settings.mode === "line";
  delete settings.score;
  let name = typeof e.name === "string" ? e.name : fromOperation(e.operation).name;
  // a Score from before Cut and Score became Line (2026-12-08) keeps the word in its name
  if (wasScore && !/\bscor/i.test(name)) name = name ? `Score, ${name[0].toLowerCase()}${name.slice(1)}` : "Score";
  const rest = { ...e };
  delete rest.operation;
  if (settings.mode !== "line") delete rest.cut;
  else if (rest.cut === undefined) {
    rest.cut = !wasScore && saysCut(typeof e.name === "string" ? e.name : e.operation);
    if (rest.cut) {
      name = name.replace(/^cut(ting)?\b[\s;,:·–-]*/i, "").replace(/^\(([^()]*)\)$/, "$1");
      name = name && name[0].toUpperCase() + name.slice(1);
    }
  }
  return { ...rest, name, settings };
}

/** What older PiLight versions read as the operation. */
const legacy = (e: MaterialEntry): MaterialEntry => ({ ...e, operation: typeAndName(e) });

/** "3 mm" / "0.118 in" */
export const thicknessLabel = (mm: number, u: Units = "mm") => (u === "in" ? `${(mm / 25.4).toFixed(3)} in` : `${mm} mm`);

export function summary(s: Partial<CutSettings>, u: Units = "mm", su: SpeedUnit = defaultSpeedUnit(u)): string {
  const sp = s.speed == null ? "?" : fmtSpeed(s.speed, su);
  // the type (Cut, Fill…) is shown beside it, so it isn't repeated here
  const parts = [sp, `${s.powerMax ?? "?"}%`];
  if (s.passes && s.passes > 1) parts.push(`×${s.passes}`);
  if (s.mode && s.mode !== "line" && s.interval) parts.push(u === "in" ? `${(s.interval / 25.4).toFixed(4)} in` : `${s.interval} mm`);
  return parts.join(" · ");
}

// ---------------------------------------------------------------- persistence

export async function loadLibrary(): Promise<Library> {
  const raw = await invoke<string>("library_load");
  if (!raw.trim()) return emptyLibrary();
  const v = JSON.parse(raw) as Library;
  if (!Array.isArray(v.entries)) throw new Error("materials.json is not a material library");
  return { version: 1, entries: v.entries.map((e) => normalizeEntry({ ...e, settings: { ...DEFAULT_SETTINGS, ...e.settings } })) };
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pending: Library | null = null;
/** Debounced save; resolves to the file path. */
export function saveLibrary(lib: Library, onError: (e: string) => void) {
  pending = lib;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const l = pending!;
    pending = null;
    invoke<string>("library_save", { json: JSON.stringify({ ...l, entries: l.entries.map(legacy) }, null, 1) }).catch((e) => onError(String(e)));
  }, 300);
}

// ---------------------------------------------------------------- starters

/** Built-in starting points (not machine-specific, read-only). */
export function starters(m: Machine | null): MaterialEntry[] {
  return MATERIALS.filter((p) => !m || p.kinds.includes(m.kind)).map((p, i) => {
    const [mat, op] = p.name.split(" — ");
    const th = mat.match(/(\d+(?:\.\d+)?)\s*mm/);
    const settings = { ...DEFAULT_SETTINGS, ...p.settings } as CutSettings;
    const t = fromOperation(op?.replace(/\s*\(.*\)\s*$/, ""));
    return {
      id: `starter-${i}`,
      material: mat.replace(/\s*\d+(?:\.\d+)?\s*mm/, "").trim(),
      thickness: th ? parseFloat(th[1]) : null,
      name: t.name,
      ...(settings.mode === "line" ? { cut: saysCut(op) } : {}),
      machineId: "",
      machineName: "Starter (any " + p.kinds.join("/") + ")",
      settings,
      notes: "Starting point only — run a material test.",
      tested: false,
      source: "user",
      created: "",
      updated: "",
    };
  });
}

export const DEFAULT_SETTINGS: CutSettings = {
  mode: "line", speed: 10, powerMax: 50, powerMin: 0, passes: 1, interval: 0.1, scanAngle: 0, dither: "jarvis",
  bidir: true, overscan: 2.5, overscanPct: 2.5, airAssist: true, airLevel: 100, frequencyKhz: 30, pulseNs: 200, laserSource: "", wobble: false, wobbleSize: 0.3, wobbleStep: 0.1,
  tabs: false, tabCount: 4, tabSize: 0.5, tabsSkipInner: true, crosshatch: false, offsetFill: false, angleStep: 0, fillIndividually: false, zOffset: 0, zStep: 0, zEvery: 1, outline: false, outlineSpeed: 20, outlinePower: 40, ramp: false, rampLength: 1, rampMin: 0, dotWidth: 0, halftoneCell: 0.8, halftoneAngle: 45, kerfOffset: 0, overcut: 0, startAtCorners: false, cutDirection: "any", leadIn: 0, leadOut: true, perforate: false, perfCut: 2, perfSkip: 1,
};

// ---------------------------------------------------------------- import / export

export function exportJson(entries: MaterialEntry[]): string {
  return JSON.stringify({ app: "PiLight", kind: "material-library", version: 1, entries: entries.map(legacy) }, null, 1);
}

export function importJson(text: string): MaterialEntry[] {
  const v = JSON.parse(text);
  const list: MaterialEntry[] = Array.isArray(v) ? v : v.entries;
  if (!Array.isArray(list)) throw new Error("No material entries found in that file.");
  const now = new Date().toISOString();
  return list.map((e) => normalizeEntry({ ...e, id: entryId(), source: "import" as const, created: e.created || now, updated: now, settings: { ...DEFAULT_SETTINGS, ...e.settings } }));
}

/**
 * LightBurn .clb library (XML). Values are read tolerantly; entries come in
 * as *untested* so they get checked before trusting them.
 */
const decode = (t: string) =>
  t.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = decode(m[2]);
  return out;
}

export function importLightBurn(xml: string, machine: Machine | null): { entries: MaterialEntry[]; skipped: number } {
  if (!/<LightBurnLibrary\b/i.test(xml)) throw new Error("That doesn't look like a LightBurn library (.clb).");
  const now = new Date().toISOString();
  const out: MaterialEntry[] = [];
  let skipped = 0;
  for (const mm of xml.matchAll(/<Material\b([^>]*)>([\s\S]*?)<\/Material>/g)) {
    const material = attrs(mm[1]).name || "Material";
    for (const em of mm[2].matchAll(/<Entry\b([^>]*)>([\s\S]*?)<\/Entry>/g)) {
      const ea = attrs(em[1]);
      const thRaw = parseFloat(ea.Thickness ?? "");
      const thickness = isFinite(thRaw) && thRaw > 0 ? thRaw : null;
      const desc = ea.Desc || ea.NoThickTitle || "Setting";
      const cm = em[2].match(/<CutSetting(?:_Img)?\b([^>]*)>([\s\S]*?)<\/CutSetting(?:_Img)?>/);
      if (!cm) { skipped++; continue; }
      const v: Record<string, string> = {};
      for (const c of cm[2].matchAll(/<(\w+)\b([^>]*?)\/?>/g)) {
        const a = attrs(c[2]);
        if (a.Value != null) v[c[1].toLowerCase()] = a.Value;
      }
      const num = (k: string, d: number) => (v[k] != null && isFinite(parseFloat(v[k])) ? parseFloat(v[k]) : d);
      const bool = (k: string, d: boolean) => (v[k] == null ? d : v[k] === "1" || v[k].toLowerCase() === "true");
      const type = (attrs(cm[1]).type || "Cut").toLowerCase();
      const mode: LayerMode = type.includes("image") ? "image" : type === "cut" ? "line" : "fill";
      const ditherMap: Record<string, Dither> = {
        threshold: "threshold", ordered: "ordered", atkinson: "atkinson", dither: "floyd", floyd: "floyd",
        stucki: "stucki", jarvis: "jarvis", norton: "norton", "norton white tile": "norton", grayscale: "grayscale", "3dslice": "slices", newsprint: "halftone", halftone: "halftone",
      };
      const settings: CutSettings = {
        ...DEFAULT_SETTINGS,
        mode,
        offsetFill: type.includes("offset"),
        speed: num("speed", 10),
        powerMax: num("maxpower", 50),
        powerMin: num("minpower", 0),
        passes: Math.max(1, Math.round(num("numpasses", 1))),
        interval: num("interval", 0.1),
        scanAngle: num("angle", 0),
        dither: ditherMap[(v["dithermode"] || "").toLowerCase()] ?? "jarvis",
        bidir: bool("bidir", true),
        crosshatch: mode === "fill" && bool("crosshatch", false),
        // LightBurn: "overscanning" is a % of the speed; "overscandist" a distance in mm
        ...(v["overscandist"] != null
          ? { overscan: num("overscandist", 2.5), overscanPct: undefined }
          : { overscan: 2.5, overscanPct: num("overscanning", 2.5) }),
        airAssist: bool("airassist", true),
        frequencyKhz: v["frequency"] ? num("frequency", 30000) / 1000 : 30,
        pulseNs: num("qpulsewidth", 200),
        kerfOffset: mode === "line" ? num("kerf", 0) : 0,
      };
      // without a thickness, LightBurn groups settings under a title ("10-14K Yellow", "Golf Ball"): it says what the
      // setting is for, so it's kept in front of the name unless it only names the type
      const title = thickness == null && ea.Desc ? (ea.NoThickTitle ?? "") : "";
      const kind = /^general$/i.test(title.trim()) ? "" : fromOperation(title).name;
      const t = { name: [kind, fromOperation(desc).name].filter((x, i, l) => x && l.indexOf(x) === i).join(", ") };
      out.push({
        id: entryId(),
        material,
        thickness,
        name: t.name,
        ...(mode === "line" ? { cut: saysCut(desc) || saysCut(title) || settings.kerfOffset !== 0 } : {}),
        machineId: machine?.id ?? "",
        machineName: machine?.name ?? "",
        settings,
        notes: "Imported from LightBurn — check speed units and values before use.",
        tested: false,
        source: "lightburn",
        created: now,
        updated: now,
      });
    }
  }
  return { entries: out, skipped };
}
