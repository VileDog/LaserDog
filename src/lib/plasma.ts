// Plasma cutters: a torch on a GRBL board. PiLight plans the cuts and saves the G-code file (crates/core/src/plasma.rs,
// whose defaults these are); it never runs the job itself.
import type { Layer, Machine } from "./types";
import { t } from "./i18n";

export type PlasmaSide = "auto" | "outside" | "inside" | "on";

/** A layer's plasma settings; its speed is the layer's own. */
export interface PlasmaCut {
  /** the full width the arc cuts away, mm */
  kerf: number;
  side: PlasmaSide;
  pierceHeight: number;
  /** seconds */
  pierceDelay: number;
  cutHeight: number;
  leadIn: number;
  overcut: number;
}

/** The cutter's own settings, the same for every layer. */
export interface PlasmaMachine {
  safeZ: number;
  /** mm/min */
  plungeFeed: number;
  probe: boolean;
  probeOffset: number;
  probeFeed: number;
  probeDepth: number;
  /** what switches the torch (both empty: M3 and M5) */
  torchOn: string;
  torchOff: string;
}

export const PLASMA_CUT: PlasmaCut = { kerf: 1.8, side: "auto", pierceHeight: 1, pierceDelay: 1, cutHeight: 0.1, leadIn: 2, overcut: 0 };
export const PLASMA_MACHINE: PlasmaMachine = { safeZ: 8, plungeFeed: 60, probe: false, probeOffset: 3, probeFeed: 500, probeDepth: 30, torchOn: "", torchOff: "" };

export const isPlasma = (m: Pick<Machine, "kind"> | null | undefined) => m?.kind === "plasma";
export const plasmaOf = (l: Pick<Layer, "plasma">): PlasmaCut => ({ ...PLASMA_CUT, ...l.plasma });
export const plasmaMachineOf = (m: Pick<Machine, "plasma">): PlasmaMachine => ({ ...PLASMA_MACHINE, ...m.plasma });

/** What a machine needs to be a plasma cutter: GRBL, a file as its only way out, and plain lines. */
export const plasmaPatch = (m: Machine): Partial<Machine> => ({
  kind: "plasma", motion: "gantry", controller: "grbl", family: "", fileOnly: true, connKind: "file", address: "", link: undefined,
  arcFitting: false, plasma: plasmaMachineOf(m),
});

/** A new plasma cutter, its zero at the front left. */
export const newPlasmaCutter = (base: Machine): Machine => ({
  ...base, ...plasmaPatch(base), name: t("Plasma cutter"), bedW: 740, bedH: 830, origin: "frontLeft", maxRate: 6000, zAxis: false,
  gcode: { ...base.gcode!, start: "G54" },
});
