// Blade cutters (vinyl cutters and drag knives): PiLight plans the cuts and saves an HPGL or G-code file
// (crates/core/src/blade.rs, whose defaults these are); it never runs the job itself (the user, 2026-12-21, PiLight#38).
import type { Layer, Machine } from "./types";
import { t } from "./i18n";
import { isPlasma } from "./plasma";

/** A layer's blade settings; its speed is the layer's own. */
export interface BladeCut {
  /** how far the tip trails behind the pivot, mm */
  offset: number;
  overcut: number;
  /** degrees of turn from which a corner gets the swivel arc */
  cornerAngle: number;
  weedBox: boolean;
  weedMargin: number;
}

export type BladeFormat = "hpgl" | "gcode";

/** The cutter's own settings, the same for every layer. */
export interface BladeMachine {
  format: BladeFormat;
  /** HPGL cutting force (FS); 0 = as set on the cutter */
  force: number;
  zDown: number;
  zUp: number;
  plungeFeed: number;
  /** what lowers and lifts a blade on a servo or solenoid (both empty: Z) */
  downCmd: string;
  upCmd: string;
}

export const BLADE_CUT: BladeCut = { offset: 0.25, overcut: 1, cornerAngle: 10, weedBox: false, weedMargin: 5 };
export const BLADE_MACHINE: BladeMachine = { format: "hpgl", force: 0, zDown: 0, zUp: 3, plungeFeed: 300, downCmd: "", upCmd: "" };

export const isBlade = (m: Pick<Machine, "kind"> | null | undefined) => m?.kind === "blade";
/** A machine that cuts with something other than a beam: it only cuts lines, and PiLight only saves its file. */
export const isCutter = (m: Pick<Machine, "kind"> | null | undefined) => isPlasma(m) || isBlade(m);
export const bladeOf = (l: Pick<Layer, "blade">): BladeCut => ({ ...BLADE_CUT, ...l.blade });
export const bladeMachineOf = (m: Pick<Machine, "blade">): BladeMachine => ({ ...BLADE_MACHINE, ...m.blade });

/** What a machine needs to be a blade cutter: a gantry, a file as its only way out, and plain lines. */
export const bladePatch = (m: Machine): Partial<Machine> => ({
  kind: "blade", motion: "gantry", controller: "grbl", family: "", fileOnly: true, connKind: "file", address: "", link: undefined,
  arcFitting: false, blade: bladeMachineOf(m),
});

/** A new vinyl cutter: 600 mm wide, its zero at the front left. */
export const newBladeCutter = (base: Machine): Machine => ({
  ...base, ...bladePatch(base), name: t("Blade cutter"), bedW: 600, bedH: 1000, origin: "frontLeft", maxRate: 24000, zAxis: false,
});
