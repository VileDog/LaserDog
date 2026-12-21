// A plasma job's G-code as the machine runs it, move by move with its Z, for the preview (PlasmaSim.tsx). It reads the
// very file that's saved, the user's own start and end G-code included, not PiLight's plan of it.

export type PlasmaPhase = "travel" | "down" | "probe" | "pierce" | "plunge" | "cut" | "up" | "wait";

export interface PlasmaStep {
  phase: PlasmaPhase;
  /** from and to, machine mm */
  a: [number, number, number];
  b: [number, number, number];
  torch: boolean;
  /** seconds since the start when it begins and ends */
  t0: number;
  t1: number;
  /** which cut it belongs to, from 1 (0 = before the first) */
  cut: number;
  /** its line in the file, from 0 */
  line: number;
}

export interface PlasmaRun {
  steps: PlasmaStep[];
  total: number;
  cuts: number;
  /** lowest height it moves fast across the sheet at (null = it never does) */
  travelZ: number | null;
  /** lowest the torch goes outside a probe */
  lowZ: number;
  highZ: number;
  /** what looks dangerous */
  problems: ("fastWithTorch" | "lowTravel" | "belowSheet" | "torchLeftOn")[];
}

/** The file doesn't say how fast fast moves are: across at the machine's own speed, up and down at this, mm/min. */
const Z_RATE = 1000;

/** A command's words, however it's typed. */
const command = (s: string) => s.toUpperCase().replace(/\s+/g, "");

/** `own`: the cutter's own torch commands (none = M3 or M4, and M5). */
export function readPlasma(gcode: string, maxRate: number, own?: { torchOn: string; torchOff: string }): PlasmaRun {
  const ownOn = command(own?.torchOn ?? ""), ownOff = command(own?.torchOff ?? "");
  const custom = !!ownOn && !!ownOff;
  const steps: PlasmaStep[] = [];
  const problems = new Set<PlasmaRun["problems"][number]>();
  let pos: [number, number, number] = [0, 0, 0];
  let zKnown = false, xyKnown = false;
  let torch = false, abs = true, unit = 1, feed = 0, mode = 0, t = 0, cut = 0;
  let travelZ: number | null = null, low = Infinity, high = 0;
  const add = (phase: PlasmaPhase, b: [number, number, number], secs: number, line: number) => {
    steps.push({ phase, a: pos, b, torch, t0: t, t1: t + secs, cut, line });
    t += secs;
    pos = b;
  };
  gcode.split("\n").forEach((raw, line) => {
    const text = raw.replace(/\(.*?\)/g, "").split(";")[0].trim().toUpperCase();
    if (!text || text[0] === "$" || text[0] === "%") return;
    const words = [...text.matchAll(/([A-Z])\s*([-+]?\d*\.?\d+)/g)].map((w) => [w[1], Number(w[2])] as const);
    const get = (c: string) => words.find((w) => w[0] === c)?.[1];
    const gs = words.filter((w) => w[0] === "G").map((w) => w[1]);
    const has = (c: string) => get(c) !== undefined;
    if (gs.includes(20)) unit = 25.4;
    if (gs.includes(21)) unit = 1;
    if (gs.includes(90)) abs = true;
    if (gs.includes(91)) abs = false;
    if (has("F")) feed = get("F")! * unit;
    for (const [c, v] of words) if (c === "M") {
      if (custom ? command(text) === ownOn : v === 3 || v === 4) {
        if (!torch) cut++;
        torch = true;
      }
      const end = v === 2 || v === 30;
      if (end || (custom ? command(text) === ownOff : v === 5)) {
        if (end && torch) problems.add("torchLeftOn");
        torch = false;
      }
    }
    // G4 P0 only waits for the moves before it
    if (gs.includes(4) && !get("P")) return;
    if (gs.includes(4)) return add(torch ? "pierce" : "wait", pos, Math.max(0, get("P") ?? 0), line);
    // a probe: down to the sheet, wherever that is; the G10 after it sets Z to what it already is here
    if (gs.includes(38.2)) {
      const off = -(gcode.split("\n")[line + 1]?.match(/G10\b.*Z\s*(-?[\d.]+)/i)?.[1] ?? 0);
      const to: [number, number, number] = [pos[0], pos[1], -off];
      return add("probe", to, (Math.abs(pos[2] - to[2]) / Math.max(1, feed)) * 60, line);
    }
    if (gs.some((g) => g === 10 || g === 92 || g === 28 || g === 30 || g === 53)) return;
    for (const g of gs) if (g >= 0 && g <= 3) mode = g;
    if (!has("X") && !has("Y") && !has("Z")) return;
    const to = (["X", "Y", "Z"] as const).map((c, i) => (has(c) ? (abs ? 0 : pos[i]) + get(c)! * unit : pos[i])) as [number, number, number];
    // where the machine stands before the file says so isn't known: it starts at its first position
    if (!zKnown && has("Z")) { pos = [pos[0], pos[1], to[2]]; zKnown = true; }
    if (!xyKnown && (has("X") || has("Y"))) { xyKnown = true; if (mode !== 0) pos = [to[0], to[1], pos[2]]; }
    const flat = Math.hypot(to[0] - pos[0], to[1] - pos[1]), dz = to[2] - pos[2];
    if (flat < 1e-9 && Math.abs(dz) < 1e-9) return;
    high = Math.max(high, to[2], pos[2]);
    low = Math.min(low, to[2]);
    if (mode === 0) {
      if (torch) problems.add("fastWithTorch");
      if (flat > 1e-9) travelZ = Math.min(travelZ ?? Infinity, pos[2], to[2]);
      const secs = Math.max((flat / Math.max(1, maxRate)) * 60, (Math.abs(dz) / Math.min(Z_RATE, Math.max(1, maxRate))) * 60);
      return add(flat > 1e-9 ? "travel" : dz < 0 ? "down" : "up", to, secs, line);
    }
    const secs = (Math.hypot(flat, dz) / Math.max(1, feed)) * 60;
    add(flat > 1e-9 ? (torch ? "cut" : "travel") : dz < 0 ? (torch ? "plunge" : "down") : "up", to, secs, line);
  });
  if (torch) problems.add("torchLeftOn");
  if (low < -1e-6) problems.add("belowSheet");
  const cutTop = steps.reduce((m, s) => (s.phase === "cut" || s.phase === "pierce" ? Math.max(m, s.a[2]) : m), 0);
  if (travelZ !== null && cut > 0 && travelZ <= cutTop + 1e-6) problems.add("lowTravel");
  return { steps, total: t, cuts: cut, travelZ, lowZ: Number.isFinite(low) ? low : 0, highZ: high, problems: [...problems] };
}

/** The step at time `time` (the last one at the end), by halving. */
export function stepAt(run: PlasmaRun, time: number): number {
  let lo = 0, hi = run.steps.length - 1;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (run.steps[m].t1 <= time) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** Where the torch is at `time`. */
export function torchAt(run: PlasmaRun, time: number): { at: [number, number, number]; i: number; f: number } {
  const i = stepAt(run, time);
  const s = run.steps[i];
  if (!s) return { at: [0, 0, 0], i: 0, f: 0 };
  const f = s.t1 > s.t0 ? Math.min(1, Math.max(0, (time - s.t0) / (s.t1 - s.t0))) : 1;
  return { at: [0, 1, 2].map((k) => s.a[k] + (s.b[k] - s.a[k]) * f) as [number, number, number], i, f };
}
