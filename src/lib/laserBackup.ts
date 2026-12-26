// Back Up This Laser… (Device Settings) and putting it back (the user, 2026-12-13: "save a local copy of the laser
// configuration that I can move to backup storage"). One file, `.pilaser` (JSON): the laser whole, with its name and
// connection, its camera alignment and its material settings. Share This Laser's `.pidev` describes a model for someone
// else and leaves those out. Never in it: xTool pairing tokens (xtool-pairing.json), which aren't the laser's settings.
// Pure, tested in scripts/test-kept.ts; `restoreLaser` in actions/backup.ts carries it out.
import { t } from "./i18n";
import type { CameraCalib } from "./camera";
import { suitsLaser, type MaterialEntry } from "./library";
import type { Machine } from "./types";

export const BACKUP_EXT = "pilaser";
const VERSION = 1;

export interface LaserBackup {
  pilightLaserBackup: number;
  /** when (ISO) and by which PiLight */
  saved: string;
  app: string;
  machine: Machine;
  camera?: CameraCalib;
  materials: MaterialEntry[];
}

/** The laser's own material settings: filed under it or under its model (not the ones for any laser). */
const ownMaterials = (entries: MaterialEntry[], m: Machine) => entries.filter((e) => (e.machineId || e.model) && suitsLaser(e, m));

export function makeBackup(m: Machine, camera: CameraCalib | undefined, entries: MaterialEntry[], app: string, saved: string): LaserBackup {
  return {
    pilightLaserBackup: VERSION, saved, app, machine: m, ...(camera ? { camera } : {}),
    // stars for other lasers mean nothing with this one
    materials: ownMaterials(entries, m).map((e) => ({ ...e, favoriteFor: (e.favoriteFor ?? []).filter((x) => x === m.id) })),
  };
}

/** "ComMarker COX 40 W 2026-12-13.pilaser", safe on every system. */
export const backupName = (m: Machine, day: string) => `${m.name.trim()} ${day}`.replace(/[\\/:*?"<>|]/g, "-") + `.${BACKUP_EXT}`;

/** Reads a backup file; throws what's wrong with it, in words. */
export function readBackup(raw: string): LaserBackup {
  let v: LaserBackup;
  try { v = JSON.parse(raw); } catch { throw new Error(t("That backup can't be read. The file may be damaged or incomplete.")); }
  if (!v || typeof v !== "object" || typeof v.pilightLaserBackup !== "number") throw new Error(t("That isn't a LaserDog laser backup."));
  if (v.pilightLaserBackup > VERSION) throw new Error(t("That backup was made by a newer LaserDog. Update LaserDog, then try again."));
  const m = v.machine;
  const size = (n: unknown) => typeof n === "number" && isFinite(n) && n > 0;
  const str = (s: unknown) => typeof s === "string" && s.trim() !== "";
  if (!m || typeof m !== "object" || !str(m.id) || !str(m.name) || !str(m.controller) || !(m.motion === "gantry" || m.motion === "galvo")
    || !size(m.bedW) || !size(m.bedH) || !m.rotary || typeof m.rotary !== "object" || (m.motion === "galvo" && m.galvo !== undefined && typeof m.galvo !== "object"))
    throw new Error(t("That backup is missing some of the laser's settings, so LaserDog can't use it."));
  return {
    ...v,
    saved: typeof v.saved === "string" ? v.saved : "",
    app: typeof v.app === "string" ? v.app : "",
    camera: v.camera && typeof v.camera === "object" && Array.isArray(v.camera.h) ? v.camera : undefined,
    materials: Array.isArray(v.materials) ? v.materials.filter((e) => e && typeof e === "object" && str(e.id) && !!e.settings && typeof e.material === "string") : [],
  };
}

/** What's in it worth naming, for the restore window. */
export function backupHolds(b: LaserBackup): string[] {
  const m = b.machine;
  const out = ["laser settings"];
  if (m.galvo?.correction) out.push("lens calibration");
  if (m.offsetX || m.offsetY || m.scaleXPct || m.scaleYPct) out.push(t("position and scale"));
  out.push("rotary settings");
  if (b.camera) out.push("camera alignment");
  if (m.macros?.length) out.push(`${m.macros.length} macro${m.macros.length === 1 ? "" : "s"}`);
  if (m.testPresets?.length) out.push(t("material test presets"));
  if (b.materials.length) out.push(t("{length} material setting{s}", { length: String(b.materials.length), s: String(b.materials.length === 1 ? "" : "s") }));
  return out;
}

/** What to put in place. `newId` (a copy beside the laser it came from): the laser, its camera alignment and the
 *  materials filed under it get ids of their own. Materials already in the library are left as they are there. */
export function unpack(b: LaserBackup, have: MaterialEntry[], names: string[], copy?: { id: string; entryId: () => string }): { machine: Machine; camera?: CameraCalib; materials: MaterialEntry[] } {
  const old = b.machine.id;
  const id = copy?.id ?? old;
  let name = b.machine.name;
  for (let n = 1; names.includes(name); n++) name = `${b.machine.name} (${n === 1 ? "restored" : `restored ${n}`})`;
  const there = new Set(have.map((e) => e.id));
  const materials = b.materials
    // a copy gets its own of the ones filed under the laser; the ones for the model already suit it
    .filter((e) => !there.has(e.id) || (copy && e.machineId === old))
    .map((e) => {
      const star = (e.favoriteFor ?? []).includes(old) ? [id] : [];
      return copy && e.machineId === old ? { ...e, id: copy.entryId(), machineId: id, machineName: name, favoriteFor: star } : { ...e, favoriteFor: star };
    });
  return { machine: { ...b.machine, id, name }, ...(b.camera ? { camera: { ...b.camera, machineId: id } } : {}), materials };
}
