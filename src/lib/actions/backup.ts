// A laser's backup file: Device Settings ▸ Back Up This Laser…, and putting one back (dropped on the window, or Add a
// laser ▸ Restore a laser from a backup…). What's in the file: laserBackup.ts; the window that asks: RestoreLaser.tsx.
import { t } from "../i18n";
import { open, save } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { saveCalibs } from "../cameraRuntime";
import { BACKUP_EXT, backupName, makeBackup, readBackup, unpack, type LaserBackup } from "../laserBackup";
import { entryId } from "../library";
import { addEntries, libraryEntries } from "../libraryActions";
import { packPhotos, unpackPhotos } from "../materialPhotos";
import { fillMachine, forgetRemoved, newLaserId, saveMachine } from "../machineSettings";
import { getState, setState, tabState, toast } from "../store";
import { tabForNewLaser } from "../tabs";
import type { Machine } from "../types";

const FILTER = [{ name: "PiLight laser backup", extensions: [BACKUP_EXT] }];

/** Saves the laser as it's shown to a file the user picks. */
export async function backUpLaser(m: Machine) {
  try {
    const now = new Date();
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const path = await save({ title: t("Back up this laser"), defaultPath: backupName(m, day), filters: FILTER });
    if (!path) return;
    const app = await import("@tauri-apps/api/app").then((a) => a.getVersion()).catch(() => "");
    const b = makeBackup(m, getState().cameraCalibs[m.id], libraryEntries(), app, now.toISOString());
    await api.writeText(path, JSON.stringify({ ...b, materials: await packPhotos(b.materials) }, null, 1));
    toast(t("Backed up “{name}”. To put it back, drop the file on the LaserDog window.", { name: String(m.name) }));
  } catch (e) {
    toast(String(e), "error");
  }
}

/** Opens a backup (asking for it when no path is given) and shows what's in it; nothing changes until the user says. */
export async function openLaserBackup(given?: string) {
  try {
    const path = given ?? (await open({ multiple: false, title: t("Restore a laser from a backup"), filters: FILTER }));
    if (!path || Array.isArray(path)) return;
    setState({ restoreLaser: readBackup(await api.readText(path)), addLaserOpen: false });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), "error");
  }
}

/** Puts a backup in place: over the laser it came from (or as it was, if that's no longer on the list), or as a copy. */
export function restoreLaser(b: LaserBackup, asCopy: boolean): boolean {
  const s = getState();
  const here = !asCopy && s.machines.some((m) => m.id === b.machine.id);
  if (here && s.tabs.some((id) => { const x = tabState(id); return x?.connected && x.machine?.id === b.machine.id; })) {
    toast(t("Disconnect the laser first, then restore it."), "error");
    return false;
  }
  if (!tabForNewLaser()) return false;
  const names = s.machines.filter((m) => !here || m.id !== b.machine.id).map((m) => m.name);
  const r = unpack(b, libraryEntries(), names, asCopy ? { id: newLaserId(), entryId } : undefined);
  const m = fillMachine(r.machine);
  saveMachine(m);
  if (!asCopy) forgetRemoved(m.id);
  if (r.camera) {
    const camera = r.camera;
    setState((x) => ({ cameraCalibs: { ...x.cameraCalibs, [m.id]: camera }, cameraDevice: camera.source }));
    saveCalibs();
  }
  if (r.materials.length) addEntries(unpackPhotos(r.materials, (e) => toast(e, "error")));
  // Device Settings left open would put the old values back on OK
  setState({ restoreLaser: null, machineDraft: null, connKind: m.connKind ?? "virtual", address: m.address ?? "", connected: false });
  toast(here ? t("Restored “{name}” from its backup.", { name: String(m.name) }) : t("Added “{name}” from its backup. It's now the selected laser.", { name: String(m.name) }));
  return true;
}
