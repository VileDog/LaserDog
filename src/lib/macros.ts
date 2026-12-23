// Macros: the user's own one-click buttons that send G-code to the
// controller. Each laser keeps its own (`Machine.macros`, saved with the laser);
// a laser without any starts from the old shared list in macros.json, or DEFAULT_MACROS.
import { invoke } from "@tauri-apps/api/core";
import type { Machine } from "./types";
import { capsFor } from "./caps";

export interface Macro {
  id: string;
  name: string;
  /** one command per line; blank lines and ; or ( ) comments are skipped */
  gcode: string;
  /** button color (one of MACRO_COLORS); none = plain */
  color?: string;
  /** ask "Run …?" before sending. Macros that turn the laser on always ask */
  confirm?: boolean;
}

/** Button colors: muted enough for text on top in light and dark themes. */
export const MACRO_COLORS = ["", "#3d7fc1", "#2f9b8f", "#5b9b3a", "#c48a1c", "#c2562f", "#b0436e", "#7a55b3"];

export const DEFAULT_MACROS: Macro[] = [
  { id: "m-unlock", name: "Unlock", gcode: "$X ; clear an alarm" },
  { id: "m-air-on", name: "Air on", gcode: "M8", color: "#3d7fc1" },
  { id: "m-air-off", name: "Air off", gcode: "M9" },
  { id: "m-lasermode", name: "Laser mode", gcode: "$32=1 ; no pausing at corners" },
];

/** Ready-made macros offered in the editor, so nobody has to know the codes. */
export const STARTERS: Omit<Macro, "id">[] = [
  { name: "Unlock", gcode: "$X ; clear an alarm so the laser moves again" },
  { name: "Home", gcode: "$H ; find the home switches" },
  { name: "Go to origin", gcode: "G90\nG0 X0 Y0" },
  { name: "Air on", gcode: "M8", color: "#3d7fc1" },
  { name: "Air off", gcode: "M9" },
  { name: "Laser settings", gcode: "$$ ; list the laser's settings in the Console" },
  { name: "Laser info", gcode: "$I ; firmware version and options" },
  { name: "Laser mode on", gcode: "$32=1 ; laser mode: no pausing at corners" },
  { name: "Test dot", gcode: "G91\nM3 S10 ; 1 % power\nG1 X0.1 F100\nM5\nG90", color: "#c2562f" },
];

/** The lines a macro sends: comments stripped, blanks dropped. */
export function macroLines(gcode: string): string[] {
  return gcode
    .split(/\r?\n/)
    .map((l) => l.replace(/;.*$/, "").replace(/\([^)]*\)/g, "").trim())
    .filter((l) => l.length > 0);
}

/** What a macro does that deserves a word before it runs. */
export interface MacroCheck {
  /** turns the laser on (M3 / M4 with power above 0) */
  fires: boolean;
  /** leaves the laser in relative moves (G91 without G90 after it) */
  leavesRelative: boolean;
  /** writes a setting the laser keeps ($n=…) */
  writesSettings: boolean;
  /** turns the laser on and never off (no M5 after the last M3 / M4) */
  leavesOn: boolean;
}

export function checkMacro(gcode: string): MacroCheck {
  const lines = macroLines(gcode).map((l) => l.toUpperCase());
  let fires = false, relative = false, writes = false, on = false;
  let lastS = NaN; // no S yet: the laser keeps its last power, so M3 / M4 may fire
  for (const l of lines) {
    if (/^\$\d+\s*=/.test(l)) writes = true;
    const s = l.match(/S\s*(-?\d*\.?\d+)/);
    if (s) lastS = parseFloat(s[1]);
    for (const w of l.replace(/\s+/g, "").match(/[GM]\d+(\.\d+)?/g) ?? []) {
      if (w === "G91") relative = true;
      if (w === "G90") relative = false;
      if (w === "M3" || w === "M03" || w === "M4" || w === "M04") {
        on = true;
        if (!(lastS <= 0)) fires = true;
      }
      if (w === "M5" || w === "M05") on = false;
    }
    // a power set while the laser is already on still fires
    if (on && s && lastS > 0) fires = true;
  }
  return { fires, leavesRelative: relative, writesSettings: writes, leavesOn: on && fires };
}

/** Macros are for GRBL lasers (USB, network, and the virtual laser, which is GRBL too). */
export const isGrbl = (m: Machine | null) => !!m && (capsFor(m).grblCommands || !!m.virtualLaser);

/** The list a laser without macros of its own starts from (macros.json from before 2026-12-03, or the defaults). */
export async function loadMacros(): Promise<Macro[]> {
  try {
    const raw = await invoke<string>("appdata_load", { name: "macros.json" });
    if (!raw.trim()) return DEFAULT_MACROS;
    const v = JSON.parse(raw);
    return Array.isArray(v.macros) ? v.macros : DEFAULT_MACROS;
  } catch {
    return DEFAULT_MACROS;
  }
}


export const newMacroId = () => `m-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

/** The list with one macro moved to before place `at` (counted with it still in its old place). */
export function moveMacro(list: Macro[], id: string, at: number): Macro[] {
  const from = list.findIndex((m) => m.id === id);
  if (from < 0) return list;
  const rest = list.filter((m) => m.id !== id);
  rest.splice(at > from ? at - 1 : at, 0, list[from]);
  return rest;
}
