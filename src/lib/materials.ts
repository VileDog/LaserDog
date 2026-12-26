import type { Layer, LaserKind } from "./types";

export interface MaterialPreset {
  name: string;
  kinds: LaserKind[];
  settings: Partial<Layer>;
}

// Starting points only — every machine differs. Always run a material test.
export const MATERIALS: MaterialPreset[] = [
  // diode
  { name: "Plywood 3 mm — cut", kinds: ["diode"], settings: { mode: "line", speed: 4, powerMax: 100, passes: 2, airAssist: true } },
  { name: "Wood — engrave fill", kinds: ["diode"], settings: { mode: "fill", speed: 120, powerMax: 45, interval: 0.1, overscanPct: 2.5 } },
  { name: "Wood — photo", kinds: ["diode"], settings: { mode: "image", speed: 150, powerMax: 55, powerMin: 0, interval: 0.1, dither: "jarvis" } },
  { name: "Slate — photo", kinds: ["diode", "co2"], settings: { mode: "image", speed: 200, powerMax: 40, interval: 0.08, dither: "jarvis" } },
  { name: "Leather — engrave", kinds: ["diode", "co2"], settings: { mode: "fill", speed: 150, powerMax: 25, interval: 0.1 } },
  // co2
  { name: "Acrylic 3 mm — cut", kinds: ["co2"], settings: { mode: "line", speed: 12, powerMax: 65, passes: 1, airAssist: true } },
  { name: "Acrylic — engrave", kinds: ["co2"], settings: { mode: "fill", speed: 300, powerMax: 22, interval: 0.08, airAssist: false } },
  { name: "Plywood 3 mm — cut (CO2)", kinds: ["co2"], settings: { mode: "line", speed: 18, powerMax: 60, passes: 1, airAssist: true } },
  { name: "Glass — etch", kinds: ["co2"], settings: { mode: "fill", speed: 250, powerMax: 25, interval: 0.12 } },
  // fiber
  { name: "Stainless — dark mark", kinds: ["fiber", "mopa"], settings: { mode: "fill", speed: 500, powerMax: 80, interval: 0.02, frequencyKhz: 30, passes: 1 } },
  { name: "Anodized Al — white mark", kinds: ["fiber", "mopa"], settings: { mode: "fill", speed: 1500, powerMax: 40, interval: 0.03, frequencyKhz: 40 } },
  { name: "Brass — deep engrave", kinds: ["fiber", "mopa"], settings: { mode: "fill", speed: 800, powerMax: 100, interval: 0.02, passes: 10, scanAngle: 0 } },
  // mopa
  { name: "Stainless — color blue", kinds: ["mopa"], settings: { mode: "fill", speed: 600, powerMax: 30, interval: 0.004, frequencyKhz: 500, pulseNs: 4 } },
  { name: "Stainless — color gold", kinds: ["mopa"], settings: { mode: "fill", speed: 600, powerMax: 30, interval: 0.004, frequencyKhz: 300, pulseNs: 10 } },
  { name: "Black on aluminum (MOPA)", kinds: ["mopa"], settings: { mode: "fill", speed: 1000, powerMax: 80, interval: 0.01, frequencyKhz: 1000, pulseNs: 2 } },
  // uv
  { name: "Plastic / glass — UV mark", kinds: ["uv"], settings: { mode: "fill", speed: 1000, powerMax: 60, interval: 0.02, frequencyKhz: 40 } },
];
