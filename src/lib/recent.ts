// File ▸ Open Recent: the projects opened or saved last, newest first. Remembered on this computer only.
import { invoke } from "@tauri-apps/api/core";

const KEY = "pilight.recent";
const MOST = 10;

/** `path` put first in the list, once, with the oldest dropped. */
export const withRecent = (list: string[], path: string) => [path, ...list.filter((p) => p !== path)].slice(0, MOST);

/** The menu's names: the file's, with its folder too when two files have the same name. */
export function recentNames(list: string[]): string[] {
  const parts = list.map((p) => p.split(/[\\/]/).filter(Boolean));
  const name = (x: string[]) => x[x.length - 1] ?? "";
  return parts.map((x) => (parts.filter((y) => name(y) === name(x)).length > 1 && x.length > 1 ? `${name(x)} (${x[x.length - 2]})` : name(x)));
}

export function recentFiles(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((p) => typeof p === "string" && p).slice(0, MOST) : [];
  } catch {
    return [];
  }
}

function keep(list: string[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* not remembered */ }
  syncRecentMenu();
}

/** Show the list in the File menu. */
export function syncRecentMenu() {
  void Promise.resolve(invoke("set_recent_files", { names: recentNames(recentFiles()) })).catch(() => {});
}

export function addRecent(path: string) {
  if (recentFiles()[0] !== path) keep(withRecent(recentFiles(), path));
}
export const dropRecent = (path: string) => keep(recentFiles().filter((p) => p !== path));
export const clearRecent = () => keep([]);
