// Preferences (PiLight ▸ Preferences…): how the editor behaves, kept between
// runs. Machine-specific settings live in Device Settings instead.
import { useSyncExternalStore } from "react";
import { BED_SHADES, DEFAULT_THEME, type BedShade } from "./themes";
import type { WheelMode } from "./wheel";

export interface Prefs {
  /** UI theme id (built-in or "custom:<file>") */
  theme: string;
  /** interface language: "auto" (match the system), a code from LANGUAGES in i18n.ts, or "pseudo"; read at start */
  language: string;
  /** switch between the theme's light and dark versions (Moss / Moss Dark) with the system */
  themeSystem: boolean;
  /** icon set in use: a folder in the app's icons folder, "" = PiLight's own (iconSets.ts) */
  iconSet: string;
  /** line weight of PiLight's own icons */
  iconWeight: "thin" | "regular" | "bold";
  // editor
  /** minutes between autosaves of unsaved work; 0 = off */
  autosaveMinutes: number;
  /** go back to the Select tool after drawing a shape, line or curve */
  selectAfterDraw: boolean;
  /** how wide the eraser is, in screen pixels: zoom in to erase something finer (⌘ / Ctrl + scroll, or [ and ]) */
  eraserSize: number;
  /** the user's own keyboard shortcuts (Preferences ▸ Customize Shortcuts): command id → key ("CmdOrCtrl+K"; "" = no
   *  key), over the PiLight or LightBurn style's */
  customKeys: Record<string, string>;
  /** what a selection box picks: what's wholly inside it, everything it touches, or by drag direction
   *  (left to right inside, right to left touching) */
  boxSelect: "inside" | "touch" | "direction";
  /** what scrolling does (`wheel.ts`): auto = a mouse wheel zooms and a trackpad pans; ⌘ + scroll does the other */
  wheelMode: WheelMode;
  invertWheelZoom: boolean;
  /** LightBurn's keyboard shortcuts instead of PiLight's (lib/shortcuts.ts, LIGHTBURN_KEYS in menu.rs) */
  lightburnKeys: boolean;
  /** open Help ▸ Getting Started every time PiLight starts */
  welcomeEveryLaunch: boolean;
  /** "Device automatically connects" (Device Settings ▸ Features; one setting for every laser): connect to the last
   * laser when PiLight starts, and to a laser as soon as it's picked in the Laser pane */
  autoConnect: boolean;
  /** sounds for the laser's events (PiLight#112; `sounds.ts`): all off by default */
  soundsOn: boolean;
  soundVolume: number;
  soundEvents: Record<string, boolean>;
  soundFiles: Record<string, string>;
  /** look for a newer PiLight on GitHub when it starts */
  checkUpdatesOnStart: boolean;
  /** AI assistants (Claude…) may work in PiLight over MCP; they can never start the laser */
  mcpEnabled: boolean;
  /** …and may home, jog, frame and turn the rotary (laser off) */
  mcpAllowMotion: boolean;
  /** the work area's color, whatever the theme ("theme": the theme's own) */
  bedShade: BedShade;
  // units & grid
  /** speeds per second or per minute ("auto": mm/s with millimeters, in/min with inches); see units.ts */
  speedTime: "auto" | "s" | "min";
  /** speeds in mm or inches whatever the lengths are in ("auto": the same as the lengths, until one is picked) */
  speedLen: "auto" | "mm" | "in";
  /** units picked at a field itself, by clicking its unit (Num's `pick`): field → "mm", "in", "in/min"… Fields not here
   *  follow the units above (the user, 2026-12-22) */
  fieldUnits: Record<string, string>;
  showGrid: boolean;
  gridCustomColor: boolean;
  gridColor: string;
  /** snapping (Preferences ▸ Editor); applies straight away and is remembered */
  snapGridDefault: boolean;
  snapObjectsDefault: boolean;
  /** grid snap step in mm; 0 = automatic (1 mm, or 1/16 in) */
  snapStep: number;
  /** Degrees per increment while holding Shift on a rotation grip. */
  rotationStep: number;
  // text
  textFont: string;
  textSize: number;
  textBold: boolean;
  textItalic: boolean;
  /** Additional typography remembered for new text across launches. */
  textMore: { optimized?: boolean; orientation?: "horizontal" | "vertical"; align?: "left" | "center" | "right"; lineSpacing?: number; letterSpacing?: number };
  // import
  /** resolution assumed for bitmaps that don't say */
  imageDpi: number;
  /** shrink big imports to fit inside the work area */
  fitImports: boolean;
  /** each imported picture on a new image layer; off: the image layer in use, else the first */
  imageOwnLayer: boolean;
  /** set the Position & Size anchor to the centre when an image is imported */
  centerAnchorOnImport: boolean;
  /** draw pictures on the work area as they'll engrave (adjustments + image mode); off = as imported */
  showImageAdjustments: boolean;
  /** turn color pictures gray when they're loaded (shown and saved that way); the laser engraves gray either way */
  grayImports: boolean;
}

/** How PiLight comes: the user's own settings, 2026-12-15 (not their two shortcuts; speedTime stays "auto", the same
 *  mm/s in millimeters and in/min for inches). */
export const DEFAULT_PREFS: Prefs = {
  theme: DEFAULT_THEME,
  themeSystem: false,
  iconSet: "",
  iconWeight: "regular",
  language: "auto",
  speedTime: "auto",
  speedLen: "auto",
  fieldUnits: {},
  autosaveMinutes: 0.5,
  selectAfterDraw: false,
  eraserSize: 20,
  boxSelect: "direction",
  customKeys: {},
  wheelMode: "auto",
  invertWheelZoom: false,
  lightburnKeys: false,
  welcomeEveryLaunch: false,
  autoConnect: false,
  soundsOn: false,
  soundVolume: 60,
  soundEvents: {},
  soundFiles: {},
  checkUpdatesOnStart: true,
  mcpEnabled: false,
  mcpAllowMotion: false,
  bedShade: "theme",
  showGrid: true,
  gridCustomColor: false,
  gridColor: "#87939b",
  snapGridDefault: true,
  snapObjectsDefault: true,
  snapStep: 0,
  rotationStep: 15,
  textFont: "Helvetica",
  textSize: 12,
  textBold: true,
  textItalic: false,
  textMore: {},
  imageDpi: 254,
  fitImports: true,
  imageOwnLayer: true,
  centerAnchorOnImport: false,
  // both off: a picture looks as it did in its file until asked otherwise (the user, 2026-12-19, issue 67)
  showImageAdjustments: false,
  grayImports: false,
};

const KEY = "pilight.prefs";

/** Saved values over the defaults; wrong types and unknown keys are ignored. */
export function sanitizePrefs(raw: unknown): Prefs {
  const p = { ...DEFAULT_PREFS };
  if (!raw || typeof raw !== "object") return p;
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(DEFAULT_PREFS) as (keyof Prefs)[]) {
    if (typeof r[k] === typeof DEFAULT_PREFS[k]) (p as Record<string, unknown>)[k] = r[k];
  }
  // before 0.10.6 "Match the system" was a theme of its own (PiLight / PiLight Dark)
  if (p.theme === "system") Object.assign(p, { theme: "pilight", themeSystem: true });
  // a test build kept "light" / "dark" / "system" here and the themes in themeLight / themeDark
  const was = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : "");
  if (p.theme === "light") p.theme = was("themeLight") || "pilight";
  if (p.theme === "dark") p.theme = was("themeDark") || "pilight-dark";
  if (p.bedShade !== "theme" && !Object.hasOwn(BED_SHADES, p.bedShade)) p.bedShade = "theme";
  if (!["auto", "s", "min"].includes(p.speedTime)) p.speedTime = "auto";
  // 0.29.0 and 0.29.1 only had "speeds stay in millimeters"
  if (r.speedLen === undefined && r.speedMm === true) p.speedLen = "mm";
  if (!["auto", "mm", "in"].includes(p.speedLen)) p.speedLen = "auto";
  // before 0.33 it was on or off, scroll panning; everyone starts on auto (the user, 2026-12-21)
  if (!["auto", "pan", "zoom"].includes(p.wheelMode)) p.wheelMode = "auto";
  if (!p.customKeys || Array.isArray(p.customKeys)) p.customKeys = {};
  for (const k of ["soundEvents", "soundFiles", "fieldUnits"] as const) {
    const v = p[k];
    const want = k === "soundEvents" ? "boolean" : "string";
    (p as Record<string, unknown>)[k] = v && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === want)) : {};
  }
  p.soundVolume = Number.isFinite(p.soundVolume) ? Math.min(100, Math.max(0, p.soundVolume)) : 60;
  p.customKeys = Object.fromEntries(Object.entries(p.customKeys).filter(([k, v]) => typeof k === "string" && typeof v === "string"));
  p.eraserSize = Number.isFinite(p.eraserSize) ? Math.min(200, Math.max(4, p.eraserSize)) : 20;
  if (!["thin", "regular", "bold"].includes(p.iconWeight)) p.iconWeight = "regular";
  p.autosaveMinutes = Math.max(0, Math.min(60, p.autosaveMinutes));
  p.snapStep = Math.max(0, Math.min(100, p.snapStep));
  p.rotationStep = Number.isFinite(p.rotationStep)
    ? Math.round(Math.max(0.1, Math.min(180, p.rotationStep)) * 1000) / 1000
    : DEFAULT_PREFS.rotationStep;
  p.textSize = Math.max(0.5, Math.min(500, p.textSize));
  {
    const m = p.textMore && typeof p.textMore === "object" && !Array.isArray(p.textMore) ? p.textMore : {};
    const number = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined;
    p.textMore = {
      optimized: typeof m.optimized === "boolean" ? m.optimized : undefined,
      orientation: m.orientation === "vertical" || m.orientation === "horizontal" ? m.orientation : undefined,
      align: m.align === "left" || m.align === "center" || m.align === "right" ? m.align : undefined,
      lineSpacing: number(m.lineSpacing, 0.5, 5),
      letterSpacing: number(m.letterSpacing, -50, 50),
    };
  }
  if (!/^#[0-9a-f]{6}$/i.test(p.gridColor)) p.gridColor = DEFAULT_PREFS.gridColor;
  p.imageDpi = Math.max(10, Math.min(5000, p.imageDpi));
  return p;
}

function load(): Prefs {
  try {
    return sanitizePrefs(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

let prefs = load();
const subs = new Set<() => void>();
let gridPreview: string | null | undefined;
export function previewGridColor(color: string | null | undefined) {
  gridPreview = color;
  subs.forEach((f) => f());
}
export const useGridPreview = () => useSyncExternalStore(
  (f) => { subs.add(f); return () => subs.delete(f); },
  () => gridPreview,
);
export const getPrefs = () => prefs;
/** Read the preferences again (another window — the Virtual Laser's — saved them). */
export function reloadPrefs() {
  prefs = load();
  subs.forEach((f) => f());
}
export const usePrefs = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => prefs,
  );
export function setPrefs(p: Prefs) {
  prefs = sanitizePrefs(p);
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* not remembered */
  }
  subs.forEach((f) => f());
}

/** Show a field in another unit from now on; `null` = back to following the preferences. */
export function setFieldUnit(field: string, unit: string | null) {
  const { [field]: _, ...rest } = prefs.fieldUnits;
  setPrefs({ ...prefs, fieldUnits: unit ? { ...rest, [field]: unit } : rest });
}
