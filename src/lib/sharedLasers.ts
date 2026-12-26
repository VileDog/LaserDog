// Share This Laser: a configured laser's settings, sent to PiLight (or saved as a file) so it can join the
// Add Laser wizard's Manufacturer / Model list. Pure module (esbuild-testable).
//
// What's shared: everything that describes the model (work area, speeds, controller, connection kind,
// galvo settings, the manufacturer's pages, macros), plus how Find My Laser can recognize it (USB numbers).
// Galvo lasers also send their lens corrections table (the manufacturer's .cor as loaded) and PiLight Field
// calibration made over it, so a model added from a share comes ready to burn (the user, 2026-12-04: whoever
// picks it from the list shouldn't need the manufacturer's files; the calibration is from one unit, a close start).
// What isn't sent: this computer's connection (address / port), the laser's id and name.
import { t } from "./i18n";
import type { Machine } from "./types";
import type { CatalogModel } from "./laserCatalog";
import type { MaterialEntry } from "./library";
import { typeAndName } from "./library";

/** A material setting shared with a laser (the sender's library entry without their ids, favorites or dates).
 *  Shares from older versions carry only a free-text `operation` and no `name`; addEntries brings them up to date.
 *  New shares carry both, so older versions can still read them. */
export type SharedMaterial = Pick<MaterialEntry, "material" | "thickness" | "settings" | "notes" | "tested"> & Partial<Pick<MaterialEntry, "name" | "cut" | "operation">>;

export interface SharedLaser {
  format: 1;
  maker: string;
  model: string;
  /** laser power choices, watts */
  powers: number[];
  machine: Partial<Machine>;
  /** the controller card on USB, for Find My Laser */
  usb?: { vid: number; pid: number; maker: string; product: string };
  /** "jcz15.cor, 165 mm field" when the sender had lens corrections loaded (the table itself is in machine.galvo.cor) */
  lensCorrections?: string;
  /** the sender's material settings for this laser, if they chose to include them */
  materials?: SharedMaterial[];
}

/** The material settings of one laser, ready to share. */
export function shareMaterials(entries: MaterialEntry[], m: { id: string; maker?: string; model?: string }): SharedMaterial[] {
  return entries
    .filter((e) => e.machineId === m.id || (!!e.model && e.maker === m.maker && e.model === m.model))
    .map((e) => ({ material: e.material, thickness: e.thickness, name: e.name, ...(e.cut != null ? { cut: e.cut } : {}), operation: typeAndName(e), settings: e.settings, notes: e.notes, tested: e.tested }));
}

/** The shareable copy of a laser. */
export function shareLaser(m: Machine, maker: string, model: string, usb?: SharedLaser["usb"], materials?: SharedMaterial[]): SharedLaser {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { id, name, address, ...rest } = m as Machine & { address?: string };
  const machine: Partial<Machine> = { ...rest, maker: maker.trim(), model: model.trim() };
  delete (machine as Record<string, unknown>).virtualLaser;
  delete (machine as Record<string, unknown>).simulator;
  delete (machine as Record<string, unknown>).printCut;
  // its stamps of its device file's values only matter on this computer
  delete (machine as Record<string, unknown>).deviceBase;
  let lensCorrections: string | undefined;
  if (m.galvo) {
    const { cor, corFile } = m.galvo;
    machine.galvo = { ...m.galvo, corFile: "" } as Machine["galvo"];
    if (cor) lensCorrections = `${corFile ? corFile.split(/[\\/]/).pop() + ", " : ""}${Math.round(65536 / cor.unitsPerMm)} mm field`;
  }
  return { format: 1, maker: maker.trim(), model: model.trim(), powers: m.watts ? [m.watts] : [], machine, ...(usb ? { usb } : {}), ...(lensCorrections ? { lensCorrections } : {}), ...(materials?.length ? { materials } : {}) };
}

/** A shared laser as a catalog model: the plain profile for its source, then the sender's settings over all of it
 *  (they carry the controller, which the wizard's USB-card and network matching uses). Never another laser's
 *  profile. xTool's own protocol has no plain profile, so its shares start from an xTool one. */
const PLAIN: Record<string, string> = { diode: "diode-10w", co2: "co2-60w", fiber: "fiber-30w", mopa: "mopa-60w", uv: "uv-5w" };
export function sharedModel(s: SharedLaser): CatalogModel {
  const base = s.machine.controller === "xtool" ? "xtool-d1pro" : PLAIN[s.machine.kind ?? ""] ?? (s.machine.motion === "galvo" ? "fiber-30w" : "diode-10w");
  return {
    model: s.model,
    base,
    powers: s.powers,
    patch: s.machine,
    ...(s.materials?.length ? { materials: s.materials } : {}),
    note: t("Shared by a LaserDog user.{v}{v2}", { v: String(s.machine.galvo?.cor ? (" " + t("Comes with its lens corrections")) + (s.machine.galvo?.correction ? (" " + t("and a calibration from the sender's laser")) : "") + t(": run Field calibration in Device Settings ▸ Advanced to make it exact for yours.") : ""), v2: String(s.materials?.length ? (" " + t("Comes with {length} material setting{s} from the sender.", { length: String(s.materials.length), s: String(s.materials.length === 1 ? "" : "s") })) : "") }),
  };
}

/** Is this a shared-laser file? */
export function isSharedLaser(v: unknown): v is SharedLaser {
  const o = v as SharedLaser;
  return !!o && o.format === 1 && typeof o.maker === "string" && typeof o.model === "string" && !!o.machine && typeof o.machine === "object";
}
