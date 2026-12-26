// UI themes. A theme is a name, light or dark, and a color for each of the
// variables below. Built-in themes live here; your own are JSON files in the
// app's "themes" folder (see docs/THEMES.md). Missing colors fall back to the
// theme named in "base".
import { applyUiScale, isUiScale, keepUiScale, lastUiScale, UI_SCALES } from "./uiScale";
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Every themeable color, with what it paints (also the docs' reference table). */
export const THEME_VARS: [string, string][] = [
  ["bg", "Window background, and the inside of text boxes and fields"],
  ["panel", "Toolbars, side panels, dialogs and pop-ups"],
  ["panel-2", "Raised controls on panels: buttons, the open tab, hovered rows"],
  ["line", "Borders and dividers"],
  ["inset", "Recessed wells: the layer list, layer settings, console, dialog bodies"],
  ["well", "Picture areas inside dialogs (box maker preview, camera view)"],
  ["text", "Main text"],
  ["muted", "Secondary text, labels and hints"],
  ["accent", "Focus rings, hovered borders, links and highlights"],
  ["accent-2", "Second highlight: warnings, changed values, machine origin"],
  ["laser", "Laser-on color in previews"],
  ["go", "Success and Start: borders, ticks, connected dot"],
  ["go-bg", "Fill of the Start button and done steps"],
  ["danger", "Errors and Stop: borders and text"],
  ["danger-bg", "Fill of Stop / Delete buttons and error messages"],
  ["on-strong", "Text on the go-bg and danger-bg fills"],
  ["star", "Favorite-material stars"],
  ["air", "Air assist on, in the layer list (kept apart from the green output dot)"],
  ["sel", "Fill of selected things: the current tool, toolbar toggles, primary buttons"],
  ["sel-line", "Border of selected things"],
  ["sel-text", "Text and icons on the sel fill"],
  ["canvas-bg", "Around the work area on the design canvas"],
  ["bed", "The work area itself"],
  ["grid", "Minor grid lines"],
  ["grid-major", "Major grid lines and the work-area border"],
  ["canvas-ink", "Strong marks on the canvas (selected nodes)"],
  ["overlay", "See-through panels over the canvas (coordinates, virtual laser help); use rgba()"],
  ["shadow", "Drop shadows under pop-ups and dialogs; use rgba()"],
  ["scrim", "Dimming behind a dialog; use rgba()"],
  ["console-text", "Replies from the machine in the console"],
  ["brand-pi", "The “Laser” of the LaserDog word mark"],
  ["brand-light", "The “Dog” of the LaserDog word mark"],
  ["brand-outline", "Outline round “Light”: a width and color such as 0.7px #000, or 0 transparent"],
];

export interface Theme {
  id: string;
  name: string;
  dark: boolean;
  /** variable name (without "--") → CSS color */
  colors: Record<string, string>;
  /** where it came from: built in, or the custom file's name */
  source?: string;
  /** an icon set to switch to with this theme (a folder in the icons folder), if it names one */
  icons?: string;
  /** size of the text and everything else PiLight draws, in % (uiScale.ts); 100 when it doesn't say */
  size?: number;
}

/** The "Pi" of the PiLight word mark: the app icon's blue (its tile, app-icon.svg), the same in every built-in
 *  theme so the toolbar's name matches the icon and the About box; a lighter blue where the background is dark. */
export const ICON_BLUE = "#1f4f99";
const ICON_BLUE_ON_DARK = "#6a9fe8";

const PILIGHT: Theme = {
  id: "pilight",
  name: "Slate",
  dark: false,
  colors: {
    bg: "#eef1f2", panel: "#ffffff", "panel-2": "#e9edef", line: "#d3d9dc", inset: "#f5f7f8", well: "#e4e9eb",
    text: "#1c2226", muted: "#637078", accent: "#46636f", "accent-2": "#b98a10", laser: "#e0621c",
    go: "#2e9b4f", "go-bg": "#2e9b4f", danger: "#cf3f3f", "danger-bg": "#cf3f3f", "on-strong": "#ffffff", star: "#e0ad20", air: "#2a86c8",
    sel: "#637c87", "sel-line": "#4f6873", "sel-text": "#ffffff",
    "canvas-bg": "#e3e8ea", bed: "#ffffff", grid: "#edf0f2", "grid-major": "#d5dce0", "canvas-ink": "#1c2226",
    overlay: "rgba(255, 255, 255, 0.92)", shadow: "rgba(28, 40, 48, 0.2)", scrim: "rgba(28, 40, 48, 0.35)",
    "console-text": "#33414a", "brand-pi": ICON_BLUE, "brand-light": "#ffd97d", "brand-outline": "0.7px #1c2226",
  },
};

export const BUILTIN_THEMES: Theme[] = [
  PILIGHT,
  {
    id: "pilight-dark",
    name: "Slate Dark",
      dark: true,
    colors: {
      bg: "#0d0d0d", panel: "#161717", "panel-2": "#212324", line: "#303436", inset: "#0a0a0a", well: "#0f1011",
      text: "#f1f2f2", muted: "#9aa3a7", accent: "#93aeb8", "accent-2": "#ffd97d", laser: "#ff7a2a",
      go: "#3fbf68", "go-bg": "#22783f", danger: "#ef5a5a", "danger-bg": "#6a1f24", "on-strong": "#ffffff", star: "#ffd97d", air: "#5bb4f0",
      sel: "#637c87", "sel-line": "#7d97a2", "sel-text": "#ffffff",
      "canvas-bg": "#080808", bed: "#141516", grid: "#1c1e1f", "grid-major": "#2e3335", "canvas-ink": "#ffffff",
      overlay: "rgba(13, 13, 13, 0.88)", shadow: "rgba(0, 0, 0, 0.55)", scrim: "rgba(0, 0, 0, 0.6)",
      "console-text": "#c9cfd2", "brand-pi": ICON_BLUE_ON_DARK, "brand-light": "#ffd97d", "brand-outline": "0 transparent",
    },
  },
  {
    id: "laserdog",
    name: "LiserDog light",
    dark: false,
    colors: {
      bg: "#f5f6f8", panel: "#ffffff", "panel-2": "#edf0f3", line: "#cfd5dc", inset: "#f1f3f5", well: "#e6e9ed",
      text: "#20242b", muted: "#586270", accent: "#b41f32", "accent-2": "#ab5a08", laser: "#e54417",
      go: "#16734e", "go-bg": "#14734d", danger: "#c5202c", "danger-bg": "#ba202d", "on-strong": "#ffffff", star: "#ce8409", air: "#1671b4",
      sel: "#b42032", "sel-line": "#94182b", "sel-text": "#ffffff",
      "canvas-bg": "#dfe3e8", bed: "#ffffff", grid: "#edf0f3", "grid-major": "#cbd2da", "canvas-ink": "#171b22",
      overlay: "rgba(255, 255, 255, 0.94)", shadow: "rgba(25, 30, 40, 0.18)", scrim: "rgba(22, 27, 35, 0.38)",
      "console-text": "#303c4c", "brand-pi": "#cc252c", "brand-light": "#20242b", "brand-outline": "0 transparent",
    },
  },
  {
    id: "laserdog-dark",
    name: "LiserDog dark",
    dark: true,
    colors: {
      bg: "#181b21", panel: "#22262e", "panel-2": "#2d333d", line: "#414954", inset: "#191c22", well: "#15181d",
      text: "#f1f3f6", muted: "#adb7c5", accent: "#ff8085", "accent-2": "#ffc367", laser: "#ff743e",
      go: "#50d49f", "go-bg": "#146847", danger: "#ff8486", "danger-bg": "#aa2636", "on-strong": "#ffffff", star: "#ffbe50", air: "#70c6ff",
      sel: "#ad2639", "sel-line": "#ff8085", "sel-text": "#ffffff",
      "canvas-bg": "#101217", bed: "#1d2128", grid: "#292e37", "grid-major": "#424a56", "canvas-ink": "#ffffff",
      overlay: "rgba(29, 33, 40, 0.94)", shadow: "rgba(0, 0, 0, 0.45)", scrim: "rgba(0, 0, 0, 0.60)",
      "console-text": "#c7d6e5", "brand-pi": "#ff656b", "brand-light": "#f1f3f6", "brand-outline": "0 transparent",
    },
  },
  {
    id: "midnight",
    name: "Midnight Blue",
    dark: true,
    colors: {
      bg: "#0a1626", panel: "#0f1f35", "panel-2": "#142843", line: "#213a5c", inset: "#060e19", well: "#08121f",
      text: "#e6eef9", muted: "#8ea3bf", accent: "#6da7ec", "accent-2": "#e5b225", laser: "#ff7a2a",
      go: "#2fbf5a", "go-bg": "#1d7f3d", danger: "#ef5a5a", "danger-bg": "#6a1f24", "on-strong": "#ffffff", star: "#f5c542", air: "#7cc8ff",
      sel: "#184f95", "sel-line": "#2a67b5", "sel-text": "#ffffff",
      "canvas-bg": "#08121f", bed: "#101f33", grid: "#172b45", "grid-major": "#24446b", "canvas-ink": "#ffffff",
      overlay: "rgba(8, 18, 31, 0.85)", shadow: "rgba(0, 0, 0, 0.5)", scrim: "rgba(3, 8, 16, 0.6)",
      "console-text": "#b9c6d8", "brand-pi": ICON_BLUE_ON_DARK, "brand-light": "#ffd97d", "brand-outline": "0 transparent",
    },
  },
  {
    id: "high-contrast",
    name: "High Contrast",
    dark: false,
    colors: {
      bg: "#ffffff", panel: "#ffffff", "panel-2": "#f0f0f0", line: "#000000", inset: "#ffffff", well: "#f4f4f4",
      text: "#000000", muted: "#333333", accent: "#0040c0", "accent-2": "#8a5a00", laser: "#d1400a",
      go: "#006b26", "go-bg": "#006b26", danger: "#b00000", "danger-bg": "#b00000", "on-strong": "#ffffff", star: "#8a5a00", air: "#0060a8",
      sel: "#000000", "sel-line": "#000000", "sel-text": "#ffffff",
      "canvas-bg": "#d9d9d9", bed: "#ffffff", grid: "#e6e6e6", "grid-major": "#9a9a9a", "canvas-ink": "#000000",
      overlay: "rgba(255, 255, 255, 0.96)", shadow: "rgba(0, 0, 0, 0.35)", scrim: "rgba(0, 0, 0, 0.45)",
      "console-text": "#000000", "brand-pi": "#173f80", "brand-light": "#ffd97d", "brand-outline": "0.8px #000000",
    },
  },
];

// ---------------------------------------------------------------- palette families
// Each palette is a light and a dark theme made from a few numbers: the tint of the panels (hue, saturation) and an
// accent (hue, saturation, lightness in the dark version; the light version darkens it so links stay readable).
// `bed` / `bedDark`: a work area that isn't the panel tint (white paper, cream); `over`: colors that don't follow
// the recipe.
interface Palette {
  id: string; name: string;
  h: number; s: number;
  a: [number, number, number];
  bed?: string; bedDark?: string;
  over?: Partial<Record<"light" | "dark", Record<string, string>>>;
}
const hsl = (h: number, s: number, l: number) => `hsl(${h} ${Math.round(s)}% ${l}%)`;
const hsla = (h: number, s: number, l: number, a: number) => `hsl(${h} ${Math.round(s)}% ${l}% / ${a})`;

function familyThemes(p: Palette): Theme[] {
  const { h, s } = p;
  const [ah, as, al] = p.a;
  const dark: Record<string, string> = {
    bg: hsl(h, s, 9), panel: hsl(h, s, 12), "panel-2": hsl(h, s, 17), line: hsl(h, s, 24), inset: hsl(h, s, 7), well: hsl(h, s, 8),
    text: hsl(h, 12, 93), muted: hsl(h, 10, 67), accent: hsl(ah, as, al), "accent-2": "#ffd97d", laser: "#ff7a2a",
    go: "#3fbf68", "go-bg": "#22783f", danger: "#ef5a5a", "danger-bg": "#6a1f24", "on-strong": "#ffffff", star: "#ffd97d", air: "#5bb4f0",
    sel: hsl(ah, Math.min(as, 60), 36), "sel-line": hsl(ah, Math.min(as, 60), 48), "sel-text": "#ffffff",
    "canvas-bg": hsl(h, s, 6), bed: p.bedDark ?? hsl(h, s, 11), grid: hsl(h, s, 15), "grid-major": hsl(h, s, 24), "canvas-ink": "#ffffff",
    overlay: hsla(h, s, 9, 0.88), shadow: "rgba(0, 0, 0, 0.55)", scrim: "rgba(0, 0, 0, 0.6)",
    "console-text": hsl(h, 10, 80), "brand-pi": ICON_BLUE_ON_DARK, "brand-light": "#ffd97d", "brand-outline": "0 transparent",
  };
  // a light bed under a dark theme gets grid lines that show on it
  if (p.bedDark) Object.assign(dark, { grid: hsl(h, s * 0.6, 88), "grid-major": hsl(h, s * 0.6, 76), "canvas-ink": hsl(h, 15, 12) });
  const light: Record<string, string> = {
    bg: hsl(h, s, 94), panel: hsl(h, s * 0.6, 99), "panel-2": hsl(h, s, 91), line: hsl(h, s, 83), inset: hsl(h, s, 96.5), well: hsl(h, s, 90),
    text: hsl(h, 15, 12), muted: hsl(h, 10, 38), accent: hsl(ah, as, 36), "accent-2": "#b98a10", laser: "#e0621c",
    go: "#2e9b4f", "go-bg": "#2e9b4f", danger: "#cf3f3f", "danger-bg": "#cf3f3f", "on-strong": "#ffffff", star: "#e0ad20", air: "#2a86c8",
    sel: hsl(ah, Math.min(as, 60), 40), "sel-line": hsl(ah, Math.min(as, 60), 32), "sel-text": "#ffffff",
    "canvas-bg": hsl(h, s, 88), bed: p.bed ?? hsl(h, s * 0.3, 99.5), grid: hsl(h, s, 93), "grid-major": hsl(h, s, 83), "canvas-ink": hsl(h, 15, 12),
    overlay: hsla(h, s, 99, 0.92), shadow: hsla(h, 30, 15, 0.2), scrim: hsla(h, 30, 12, 0.35),
    "console-text": hsl(h, 15, 25), "brand-pi": ICON_BLUE, "brand-light": "#ffd97d", "brand-outline": `0.7px ${hsl(h, 15, 12)}`,
  };
  return [
    { id: p.id, name: p.name, dark: false, colors: { ...light, ...p.over?.light } },
    { id: `${p.id}-dark`, name: `${p.name} Dark`, dark: true, colors: { ...dark, ...p.over?.dark } },
  ];
}

const PALETTES: Palette[] = [
  { id: "workshop", name: "Workshop", h: 200, s: 8, a: [145, 60, 62], bed: "#ffffff", bedDark: "#ffffff" },
  { id: "moss", name: "Moss", h: 135, s: 10, a: [128, 30, 64] },
  { id: "anodized-blue", name: "Anodized Blue", h: 212, s: 28, a: [208, 72, 70] },
  { id: "copper", name: "Copper", h: 28, s: 14, a: [24, 62, 62] },
  { id: "patina", name: "Patina", h: 180, s: 25, a: [172, 62, 50] },
  { id: "amethyst", name: "Amethyst", h: 272, s: 12, a: [268, 58, 75] },
  { id: "garnet", name: "Garnet", h: 340, s: 10, a: [345, 70, 68] },
  { id: "ember", name: "Ember", h: 15, s: 10, a: [16, 88, 60] },
  { id: "laser-orange", name: "Laser Orange", h: 30, s: 16, a: [32, 95, 56] },
  { id: "brass", name: "Brass", h: 48, s: 12, a: [46, 88, 60] },
  {
    id: "denim-apron", name: "Denim Apron", h: 214, s: 34, a: [214, 58, 62], bed: "#fffdf7", bedDark: "#f7f3e8",
    // light: cream panels round a denim-blue surround; dark: denim panels round a cream work area
    over: { light: { bg: "hsl(40 40% 93%)", panel: "hsl(42 45% 97%)", "panel-2": "hsl(40 35% 89%)", line: "hsl(214 20% 78%)", inset: "hsl(42 40% 95%)", "canvas-bg": "hsl(214 38% 40%)", accent: "hsl(214 60% 40%)", sel: "hsl(214 55% 42%)", "sel-line": "hsl(214 55% 34%)" } },
  },
  { id: "phosphor", name: "Phosphor", h: 185, s: 30, a: [155, 78, 60], bedDark: "#f4fbf8" },
  {
    id: "drafting-paper", name: "Drafting Paper", h: 42, s: 30, a: [215, 62, 58], bed: "#fffdf6",
    over: { light: { bg: "hsl(42 38% 92%)", panel: "hsl(44 50% 97%)", "panel-2": "hsl(42 32% 88%)", line: "hsl(40 22% 78%)", grid: "hsl(210 45% 92%)", "grid-major": "hsl(210 45% 82%)", accent: "hsl(215 62% 40%)", sel: "hsl(215 55% 42%)", "sel-line": "hsl(215 55% 34%)" } },
  },
];
BUILTIN_THEMES.push(...PALETTES.flatMap(familyThemes));

export const DEFAULT_THEME = "laserdog";
/** Pseudo-theme: Slate in light mode, Slate Dark in dark mode. "system:<light>|<dark>" does the same for any two. */
export const SYSTEM_THEME = "system";
const SYS = "system:";

/** A built-in theme's two versions ("moss" and "moss-dark"); a theme with one version is both. */
export function themePair(id: string): [string, string] {
  const light = id.replace(/-dark$/, "");
  const has = (x: string) => BUILTIN_THEMES.some((t) => t.id === x);
  return has(light) && has(`${light}-dark`) ? [light, `${light}-dark`] : [id, id];
}
/** The theme the preferences ask for; with Match the system, its light or dark version as the system is. */
export const prefTheme = (p: { theme: string; themeSystem: boolean }) => {
  const [l, d] = themePair(p.theme);
  return p.themeSystem && l !== d ? `${SYS}${l}|${d}` : p.theme;
};

// ---------------------------------------------------------------- custom themes

let custom: Theme[] = [];
let customRead = false;
let problems: string[] = [];
const subs = new Set<() => void>();
let seq = 0;
const emit = () => { seq++; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => subs.delete(f); };
/** Re-render when the theme or the list of themes changes (canvases read colors while drawing). */
export const useThemeSeq = () => useSyncExternalStore(subscribe, () => seq);

export const allThemes = (): Theme[] => [...BUILTIN_THEMES, ...custom];
export const themeProblems = () => problems;

const COLOR_OK = (v: string) => typeof CSS === "undefined" || CSS.supports("color", v) || /^[\d.]+px\s|^0\s/.test(v);

/** Turn a theme file's JSON into a Theme, or explain what's wrong with it. */
export function parseThemeFile(file: string, json: string): Theme | string {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(json);
  } catch (e) {
    return `${file}: not valid JSON (${e instanceof Error ? e.message : e})`;
  }
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : file.replace(/\.json$/i, "");
  const base = BUILTIN_THEMES.find((t) => t.id === raw.base) ?? (raw.dark ? BUILTIN_THEMES[1] : PILIGHT);
  const colors: Record<string, string> = { ...base.colors };
  const given = (raw.colors ?? {}) as Record<string, unknown>;
  const known = new Set(THEME_VARS.map(([k]) => k));
  const bad: string[] = [];
  for (const [k0, v] of Object.entries(given)) {
    const k = k0.replace(/^--/, "");
    if (!known.has(k)) bad.push(`unknown color "${k0}"`);
    else if (typeof v !== "string" || !COLOR_OK(v)) bad.push(`"${k0}": ${JSON.stringify(v)} isn't a color`);
    else colors[k] = v;
  }
  if (raw.size !== undefined && !isUiScale(raw.size)) bad.push(`"size": ${JSON.stringify(raw.size)} isn't one of ${UI_SCALES.join(", ")}`);
  if (bad.length) return `${file}: ${bad.join("; ")}`;
  return {
    id: `custom:${file}`,
    name,
    dark: typeof raw.dark === "boolean" ? raw.dark : base.dark,
    colors,
    source: file,
    icons: typeof raw.icons === "string" && raw.icons.trim() ? raw.icons.trim() : undefined,
    size: isUiScale(raw.size) && raw.size !== 100 ? raw.size : undefined,
  };
}

/** Read the theme files from the app's themes folder. */
export async function loadCustomThemes() {
  try {
    const files = await invoke<[string, string][]>("themes_list");
    const parsed = files.map(([f, j]) => parseThemeFile(f, j));
    custom = parsed.filter((t): t is Theme => typeof t !== "string");
    problems = parsed.filter((t): t is string => typeof t === "string");
  } catch {
    custom = [];
  }
  customRead = true;
  emit();
}

// ---------------------------------------------------------------- applying

const systemDark = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-color-scheme: dark)").matches;

export function resolveTheme(id: string): Theme {
  if (id === SYSTEM_THEME) return systemDark() ? BUILTIN_THEMES[1] : PILIGHT;
  if (id.startsWith(SYS)) {
    const [l, d] = id.slice(SYS.length).split("|");
    return resolveTheme(systemDark() ? d : l);
  }
  return allThemes().find((t) => t.id === id) ?? PILIGHT;
}

/** Preferences ▸ Workspace ▸ Work area color: the work area in place of the theme's, with grid lines that show on it. */
export const BED_SHADES = {
  white: { bed: "#ffffff", grid: "#edeeef", "grid-major": "#d3d7da", "canvas-ink": "#1c2226" },
  light: { bed: "#e0e0e0", grid: "#d2d2d2", "grid-major": "#b6b6b6", "canvas-ink": "#1c2226" },
  medium: { bed: "#b0b0b0", grid: "#a3a3a3", "grid-major": "#888888", "canvas-ink": "#111111" },
  dark: { bed: "#4a4a4a", grid: "#565656", "grid-major": "#707070", "canvas-ink": "#ffffff" },
} as const;
export type BedShade = "theme" | keyof typeof BED_SHADES;

let current = DEFAULT_THEME;
let shade: BedShade = "theme";
/** Show a theme, with the work area color given (left out: as it was). */
export function applyTheme(id: string, bed: BedShade = shade) {
  current = id;
  shade = bed;
  const th = resolveTheme(id);
  const size = id.startsWith("custom:") && !customRead ? lastUiScale() : th.size ?? 100;
  keepUiScale(size);
  paint(shade === "theme" ? th : { ...th, colors: { ...th.colors, ...BED_SHADES[shade] } }, size);
}

/** Show a theme that isn't saved yet (the theme editor's live preview). */
export const previewTheme = (t: Theme) => paint(t);

type Rgb = [number, number, number];
/** A CSS color as red, green, blue 0–255, or null if it isn't hex, rgb() or hsl() (see-through parts ignored). */
function rgbOf(css: string): Rgb | null {
  let m = /^#([0-9a-f]{3,8})$/i.exec(css.trim());
  if (m) {
    const h = m[1].length < 6 ? [...m[1]].map((c) => c + c).join("") : m[1];
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
  }
  m = /^(rgb|hsl)a?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%?[\s,]+([\d.]+)%?/i.exec(css.trim());
  if (!m) return null;
  const [a, b, c] = [+m[2], +m[3], +m[4]];
  if (m[1].toLowerCase() === "rgb") return [a, b, c];
  const s = b / 100, l = c / 100, k = (n: number) => (n + a / 30) % 12;
  const f = (n: number) => 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}
const luminance = (c: Rgb) => {
  const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** WCAG contrast of two colors, 1–21; null if either can't be read. */
export function contrast(a: string, b: string): number | null {
  const x = rgbOf(a), y = rgbOf(b);
  if (!x || !y) return null;
  const [lo, hi] = [luminance(x), luminance(y)].sort((p, q) => p - q);
  return (hi + 0.05) / (lo + 0.05);
}

/** Colors for what sits right on the surround (canvas-bg): the open laser tab and the ruler numbers. They're the
 *  theme's own text, muted and accent where those can be read there, otherwise white or near-black. Worked out, not
 *  themeable: Denim Apron has a dark surround with light panels, and a custom theme can too. */
export function onCanvas(colors: Record<string, string>): Record<"on-canvas" | "on-canvas-muted" | "on-canvas-accent", string> {
  const of = (k: string) => colors[k] ?? PILIGHT.colors[k];
  const bg = of("canvas-bg");
  const white = (contrast("#ffffff", bg) ?? 0) >= (contrast("#111111", bg) ?? 0);
  const pick = (k: string, min: number, other: string) => ((contrast(of(k), bg) ?? 21) >= min ? of(k) : other);
  return {
    "on-canvas": pick("text", 4.5, white ? "#ffffff" : "#111111"),
    "on-canvas-muted": pick("muted", 3, white ? "rgba(255, 255, 255, 0.88)" : "rgba(17, 17, 17, 0.88)"),
    "on-canvas-accent": pick("accent", 2.5, white ? "#ffffff" : "#111111"),
  };
}

function paint(t: Theme, size = t.size ?? 100) {
  applyUiScale(size);
  const root = document.documentElement.style;
  for (const [k] of THEME_VARS) root.setProperty(`--${k}`, t.colors[k] ?? PILIGHT.colors[k]);
  for (const [k, v] of Object.entries(onCanvas(t.colors))) root.setProperty(`--${k}`, v);
  root.setProperty("color-scheme", t.dark ? "dark" : "light");
  document.documentElement.dataset.theme = t.dark ? "dark" : "light";
  emit();
}

// follow the system when the theme is "Match system"
if (typeof window !== "undefined")
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
    if (current === SYSTEM_THEME || current.startsWith(SYS)) applyTheme(current);
  });

/** A theme as a file people can start from (every color written out). */
export function themeFileJson(t: Theme, name = `${t.name} (my copy)`): string {
  return JSON.stringify({ name, base: BUILTIN_THEMES.some((b) => b.id === t.id) ? t.id : undefined, dark: t.dark, icons: t.icons, size: t.size, colors: t.colors }, null, 2) + "\n";
}

/** Read a CSS color variable (for canvases). */
export const themeColor = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
