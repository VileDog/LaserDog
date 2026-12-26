// What a removed laser gets back when the same model is added again (the user, 2026-12-13): removing a laser used to
// lose its calibration for good. `deleteMachine` keeps the removed laser (machineSettings.ts), and the Add Laser wizard
// offers it back on its last step. It comes back under its old id, so what's filed under the id (camera alignment,
// materials, setup checklist) is its again too. Pure, tested in scripts/test-kept.ts.
import { t } from "./i18n";
import type { GalvoSettings, Machine, Rotary } from "./types";

/** A laser taken off the list, whole, and when (ISO). */
export interface RemovedLaser { machine: Machine; at: string }

/** Removed lasers kept, at most: the newest. */
export const KEEP_REMOVED = 20;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const text = (s?: string) => (s ?? "").trim().toLowerCase();

/** The same kind of laser: maker and model, or, for one with no model, everything that says what it is. */
function sameLaser(a: Machine, b: Machine): boolean {
  if (a.motion !== b.motion || a.controller !== b.controller) return false;
  if (a.model || b.model) return text(a.maker) === text(b.maker) && text(a.model) === text(b.model);
  return a.kind === b.kind && a.bedW === b.bedW && a.bedH === b.bedH;
}

/** The removed list with one more on it (a laser removed twice is there once). */
export function withRemoved(list: RemovedLaser[], m: Machine, at: string): RemovedLaser[] {
  if (m.virtualLaser) return list;
  return [{ machine: m, at }, ...list.filter((r) => r.machine.id !== m.id)].slice(0, KEEP_REMOVED);
}

/** The last removed laser that's the same as the one being added. */
export const removedLike = (list: RemovedLaser[], m: Machine): RemovedLaser | undefined =>
  list.filter((r) => sameLaser(r.machine, m)).sort((a, b) => b.at.localeCompare(a.at))[0];

const RED_DOT: (keyof GalvoSettings)[] = ["redDotOffsetX", "redDotOffsetY", "redDotScaleX", "redDotScaleY"];
const TIMING: (keyof GalvoSettings)[] = ["laserOnDelay", "laserOffDelay", "endDelay", "polygonDelay", "minJumpDelay", "maxJumpDelay", "jumpDistanceLimit"];
// switching the rotary on or off isn't a setting worth giving back
const rotaryOf = ({ enabled: _, ...r }: Rotary) => r;

/** What `old` has that the fresh laser doesn't, in words; empty: nothing worth offering. */
export function whatComesBack(old: Machine, fresh: Machine, filed: { camera: boolean; materials: number }): string[] {
  const out: string[] = [];
  const g = old.galvo, f = fresh.galvo;
  const differ = (ks: (keyof GalvoSettings)[]) => !!g && ks.some((k) => !same(g[k], f?.[k]));
  if (g?.correction && !same(g.correction, f?.correction)) out.push("lens calibration");
  if (g && f && (g.galvo1?.scale !== f.galvo1?.scale || g.galvo2?.scale !== f.galvo2?.scale)) out.push("galvo scale");
  if (differ(RED_DOT)) out.push("red dot");
  if (differ(TIMING)) out.push("laser timing");
  const offset = (m: Machine) => [m.offsetX ?? 0, m.offsetY ?? 0, m.scaleXPct ?? 0, m.scaleYPct ?? 0];
  if (!same(offset(old), offset(fresh))) out.push(t("position and scale"));
  if (filed.camera) out.push("camera alignment");
  if (old.rotary && !same(rotaryOf(old.rotary), fresh.rotary && rotaryOf(fresh.rotary))) out.push("rotary settings");
  if (old.macros && !same(old.macros, fresh.macros)) out.push("macros");
  if (old.testPresets?.length) out.push(t("material test presets"));
  if (filed.materials) out.push(t("{materials} material setting{s}", { materials: String(filed.materials), s: String(filed.materials === 1 ? "" : "s") }));
  return out;
}

/** The fresh laser with the removed one's calibration and own settings, under its old id. How it connects, its name
 *  and everything else stay as just set up. */
export function giveBack(fresh: Machine, old: Machine): Machine {
  const out: Machine = {
    ...fresh, id: old.id,
    offsetX: old.offsetX, offsetY: old.offsetY, scaleXPct: old.scaleXPct, scaleYPct: old.scaleYPct,
    // off, as on any laser just added: a flat job would be burned in strips
    rotary: old.rotary ? { ...fresh.rotary, ...old.rotary, enabled: false } : fresh.rotary,
    macros: old.macros ?? fresh.macros,
    testPresets: old.testPresets ?? fresh.testPresets,
    testDefaults: old.testDefaults ?? fresh.testDefaults,
    testOutline: old.testOutline ?? fresh.testOutline,
    jobDone: old.jobDone, worksSent: old.worksSent, printCut: old.printCut,
  };
  if (fresh.motion === "galvo" && old.galvo) {
    // a lens calibration only holds with the work area, mirrors and lens it was made with (`calBasis`): all or nothing
    out.galvo = { ...fresh.galvo, ...old.galvo };
    out.bedW = old.bedW;
    out.bedH = old.bedH;
  }
  return out;
}

/** Settings being edited (`draft`) after the saved laser went from `was` to `now` underneath: what changed there comes
 *  in, except the settings the user changed in the draft. */
export function withSaved(draft: Machine, was: Machine, now: Machine): Machine {
  const out = { ...draft } as unknown as Record<string, unknown>;
  const d = out, w = was as unknown as Record<string, unknown>, n = now as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(w), ...Object.keys(n)]))
    if (!same(w[k], n[k]) && same(d[k], w[k])) out[k] = n[k];
  return out as unknown as Machine;
}
