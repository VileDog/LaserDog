// Projects: new, open, save, autosave and recovery.
import { connectionOf, realLink } from "../connKinds";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save, ask, message } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { syncLanguageMenu, t } from "../i18n";
import { getPrefs, setPrefs } from "../prefs";
import { ownIds, addTab, defaultDoc, freshTab, getState, holdTab, inTab, makeLayer, resetHistory, setState, stopRedDotFrame, switchTab, toast, allPages, newPageId, setPages, type ConnKind } from "../store";
import { tabForOpening, tabLabels, type TabLabel } from "../tabs";
import { frameAngle, rememberFrameAngle } from "../geom";
import type { Doc, ImageItem, Item, VectorItem } from "../types";
import { cacheImage, imageCache } from "./importing";
import { isLightBurnFile, openLightBurn } from "./lightburn";
import { addRecent, dropRecent } from "../recent";
import { designName } from "../projectName";
import { stopManualFire } from "../manualFire";

// ---------------------------------------------------------------- project

const PROJECT_VERSION = "1.0";
const nativeProject = () => ({ name: t("LaserDog Project"), extensions: ["lzdg"] });
const legacyProject = () => ({ name: t("PiLight Project"), extensions: ["pilight"] });

// These angles describe the editor frame only. Path coordinates are already rotated.
type StoredVector = VectorItem & { frameAngle?: number };
function storeDoc(doc: Doc): Doc {
  const items = doc.items.map((it): Item => {
    if (it.kind !== "vector") return it;
    const angle = frameAngle(it);
    if (!angle) return it;
    const saved: StoredVector = { ...it, frameAngle: angle };
    return saved;
  });
  return { ...doc, items };
}

function restoreItem(it: StoredVector | ImageItem, native: boolean): Item {
  if (it.kind !== "vector" || it.frameAngle === undefined) return it;
  const { frameAngle: angle, ...item } = it;
  if (native && typeof angle === "number") rememberFrameAngle(item.paths, angle);
  return item;
}

interface ProjectFile {
  /** "SME-Burn" in projects saved before the app was renamed */
  app: "LaserDog" | "PiLight" | "SME-Burn";
  version: typeof PROJECT_VERSION | 1;
  machineId?: string;
  /** the page that was open (older readers only know this one) */
  doc: Doc;
  /** every workspace page, in order (missing in projects from before pages) */
  pages?: { id: string; name: string; doc: Doc }[];
  /** id of the page that was open */
  page?: string;
  images: Record<string, string>;
}

export async function newProject() {
  if (getState().dirty && !(await ask(t("Discard unsaved changes?"), { title: t("New Project"), kind: "warning" }))) return;
  const doc = defaultDoc();
  resetHistory();
  clearAutosave();
  setPages([{ id: newPageId(), name: "Page 1", doc }], "");
  // a series repeats the design it began with
  setState({ projectPath: null, projectName: null, dirty: false, series: { kind: "idle" } });
}

export async function saveProject(as = false) {
  let path = getState().projectPath;
  // A normal Save on a legacy project proposes a native copy alongside it.
  if (!path || as || !/\.lzdg$/i.test(path)) {
    const base = path ? path.replace(/\.(pilight|smeb|lzdg)$/i, "") : designName(getState()) ?? "Untitled";
    path = await save({ filters: [nativeProject(), legacyProject()], defaultPath: `${base}.lzdg` });
    if (!path) return false;
  }
  const legacy = /\.pilight$/i.test(path);
  if (!legacy && !/\.lzdg$/i.test(path)) {
    toast(t("Choose a .lzdg or .pilight file name."), "error");
    return false;
  }
  if (legacy && allPages().some(p => p.doc.items.some(it => it.kind === "vector" && frameAngle(it) !== 0))) {
    const proceed = await ask(t("PiLight keeps the rotated artwork but loses the selection frame angle. Save as .lzdg to keep it. Continue with .pilight?"),
      { title: t("PiLight Project"), kind: "warning", okLabel: t("Save"), cancelLabel: t("Cancel") });
    if (!proceed) return false;
  }
  await api.writeText(path, JSON.stringify(projectFile(legacy)));
  setState({ projectPath: path, projectName: null, dirty: false });
  addRecent(path);
  clearAutosave();
  toast(t("Saved {v}", { v: String(path.split(/[\\/]/).pop()) }));
  return true;
}

/** Ask before leaving one or more tabs. A cancelled Save As keeps them open. */
export async function saveOrDiscard(text: string, ids: string[], saveLabel = t("Save and close")): Promise<boolean> {
  const discard = t("Close without saving");
  const choice = await message(text, {
    title: t("Unsaved changes"),
    kind: "warning",
    buttons: { yes: saveLabel, no: discard, cancel: t("Keep editing") },
  });
  if (choice === discard || choice === "No") return true;
  if (choice !== saveLabel && choice !== "Yes") return false;
  const front = getState().tabId;
  try {
    for (const id of ids) {
      if (!switchTab(id)) {
        toast(t("Wait until the job has gone to the laser, then switch tabs."), "info");
        return false;
      }
      if (!(await holdTab(() => saveProject()))) return false;
    }
    return true;
  } catch (e) {
    toast(String(e), "error");
    return false;
  } finally {
    if (getState().tabId !== front) switchTab(front);
  }
}

/** The current design as a project file (images embedded). */
function projectFile(legacy = false): ProjectFile {
  const s = getState();
  const pages = legacy ? allPages() : allPages().map(p => ({ ...p, doc: storeDoc(p.doc) }));
  // pictures used on any page
  const used = new Set(pages.flatMap((p) => p.doc.items).filter((i): i is ImageItem => i.kind === "image").map((i) => i.imageId));
  const images: Record<string, string> = {};
  for (const id of used) {
    const c = imageCache.get(id);
    if (c) images[id] = c.dataUrl;
  }
  const doc = pages.find(p => p.id === s.pageId)?.doc ?? (legacy ? s.doc : storeDoc(s.doc));
  return { app: legacy ? "PiLight" : "LaserDog", version: legacy ? 1 : PROJECT_VERSION, machineId: s.machine?.id, doc, pages, page: s.pageId, images };
}

function checkedProject(f: ProjectFile): ProjectFile {
  const native = f.app === "LaserDog";
  if (!native && f.app !== "PiLight" && f.app !== "SME-Burn") throw new Error(t("Not a LaserDog project"));
  if (native && f.version !== PROJECT_VERSION) throw new Error(t("Unsupported LaserDog project version {version}.", { version: String(f.version) }));
  return f;
}

/** Put a project file into the editor. */
async function loadProjectFile(f: ProjectFile, path: string | null, dirty: boolean, name: string | null = null) {
  const native = f.app === "LaserDog";
  // projects saved before a setting existed get its default
  const fix = (d: Doc): Doc => ({
    ...d,
    layers: d.layers.map((l, i) => makeLayer(i, l)),
    items: ownIds(d.items.map(it => restoreItem(it, native))),
  });
  const pages = f.pages?.length
    ? f.pages.map((p, i) => ({ id: p.id || newPageId(), name: p.name || `Page ${i + 1}`, doc: fix(p.doc) }))
    : [{ id: newPageId(), name: "Page 1", doc: fix(f.doc) }];
  for (const [id, url] of Object.entries(f.images)) {
    await api.importImage(url, id);
    await cacheImage(id, url);
  }
  const m = getState().machines.find((x) => x.id === f.machineId);
  resetHistory();
  setPages(pages, f.page ?? "");
  setState({ projectPath: path, projectName: path ? null : name, dirty, series: { kind: "idle" }, ...(m ? { machine: m } : {}) });
}

// ---------------------------------------------------------------- autosave / recovery, per laser tab

// One file holds every laser tab: its laser and file, and its unsaved work (kept every 30 s). After a crash the
// unsaved work is offered back; after a normal quit the tabs come back with their lasers and files.
const AUTOSAVE = "autosave.lzdg";
let lastAutosave = "";

/** One laser tab as remembered */
interface TabSave {
  machineId?: string;
  connKind: ConnKind;
  address: string;
  projectPath: string | null;
  projectName?: string;
  /** the unsaved work, when there is some */
  project?: ProjectFile;
}
interface Session {
  app: "LaserDog" | "PiLight";
  kind: "tabs";
  savedAt: number;
  /** the tab that was in front */
  front: number;
  tabs: TabSave[];
}

/** What to remember of every tab; `unsaved` false: leave the unsaved work out (the user chose not to keep it). */
function session(unsaved: boolean): Session {
  const s = getState();
  const tabs = s.tabs.map(
    (id) =>
      inTab(id, (): TabSave => {
        const ts = getState();
        const work = unsaved && ts.dirty && allPages().some((p) => p.doc.items.length);
        return {
          machineId: ts.machine?.id,
          ...realLink(ts),
          projectPath: ts.projectPath,
          ...(work ? { project: projectFile(), ...(ts.projectName ? { projectName: ts.projectName } : {}) } : {}),
        };
      })!,
  );
  return { app: "LaserDog", kind: "tabs", savedAt: Date.now(), front: Math.max(0, s.tabs.indexOf(s.tabId)), tabs };
}

async function writeSession(unsaved = true) {
  // savedAt changes every time: compare without it
  const ses = session(unsaved);
  const same = JSON.stringify({ ...ses, savedAt: 0 });
  if (same === lastAutosave) return;
  try {
    await invoke("appdata_save", { name: AUTOSAVE, json: JSON.stringify(ses) });
    lastAutosave = same;
  } catch {
    /* try again next time */
  }
}

/** Called every 30 s: keep every tab's unsaved work, and which tabs are open, in the app's data folder. */
export async function autosaveTick() {
  await writeSession();
}

/** The work is safe in a real file (or deliberately thrown away): the autosave no longer needs it. (Called just
 *  before the state says so, hence a moment later.) */
export function clearAutosave() {
  setTimeout(() => void writeSession(), 0);
}

/** Leaving PiLight: remember the tabs, not the unsaved work the user chose to leave. */
async function sessionOnQuit() {
  lastAutosave = "";
  await writeSession(false);
}

/** Jobs are running: ask before PiLight goes. A laser PiLight sends the job to stops then (Rust `end_all_sessions`);
 *  one that has the whole job carries on. */
async function leaveJobs(labels: TabLabel[]): Promise<boolean> {
  const running = labels.filter((l) => l.running);
  if (!running.length) return true;
  const laser = running[0].laser || running[0].file;
  const n = running.length;
  const stops = running.some((l) => !l.ownJob);
  return ask(
    n === 1
      ? stops
        ? t("A job is running on {laser}. Closing LaserDog stops it. Close anyway?", { laser })
        : t("A job is running on {laser}. It carries on, but LaserDog stops watching it. Close anyway?", { laser })
      : stops
        ? t("{n} jobs are running. Closing LaserDog stops them, except on lasers that run a job by themselves. Close anyway?", { n })
        : t("{n} jobs are running. They carry on, but LaserDog stops watching them. Close anyway?", { n }),
    { title: t("Jobs running"), kind: "warning", okLabel: t("Close anyway"), cancelLabel: t("Keep LaserDog open") },
  );
}

/**
 * Quit / close the window: with unsaved changes, ask first. Leaving without
 * saving forgets the autosave too, so there's no recovery prompt next time.
 */
export async function requestClose() {
  try { await stopManualFire(getState().session); } catch (e) { toast(String(e), "error"); }
  stopRedDotFrame();
  // every laser tab counts: a job running in any, unsaved work in any
  const labels = tabLabels();
  if (!(await leaveJobs(labels))) return;
  const unsaved = labels.filter((l) => l.dirty);
  if (unsaved.length) {
    const leave = await saveOrDiscard(
      unsaved.length === 1 && labels.length === 1
        ? t("You have unsaved changes.")
        : t("Unsaved changes in: {tabs}.", { tabs: unsaved.map((l) => l.file).join(", ") }),
      unsaved.map((l) => l.id),
    );
    if (!leave) return;
  }
  await sessionOnQuit();
  await getCurrentWindow().destroy();
}

/** Restart PiLight (a new language shows from the start), asking first if there's unsaved work. */
export async function requestRestart() {
  if (!(await leaveJobs(tabLabels()))) return;
  if (tabLabels().some((l) => l.dirty)) {
    const go = await ask(t("You have unsaved changes. Restart without saving them?"), {
      title: t("Unsaved changes"),
      kind: "warning",
      okLabel: t("Restart without saving"),
      cancelLabel: t("Keep editing"),
    });
    if (!go) return;
  }
  await invoke("prepare_language_reload");
  await sessionOnQuit();
  window.location.reload();
}

/** Use another interface language: remembered, ticked in the 🌐 menu, and shown after a restart. */
export async function chooseLanguage(code: string) {
  const old = getPrefs().language;
  if (code === old) return;
  setPrefs({ ...getPrefs(), language: code });
  syncLanguageMenu(code);
  const now = await ask(t("LaserDog shows the new language when it starts again."), {
    title: t("Language"),
    okLabel: t("Restart now"),
    cancelLabel: t("Later"),
  });
  if (now) await requestRestart();
}

/** On launch: bring back last time's laser tabs (their lasers and files), and offer back what wasn't saved. */
export async function offerRecovery() {
  let raw = "";
  try {
    raw = await invoke<string>("appdata_load", { name: AUTOSAVE });
    // The first launch after upgrading may have an older recovery file.
    if (!raw.trim()) raw = await invoke<string>("appdata_load", { name: "autosave.pilight" });
  } catch {
    return;
  }
  if (!raw.trim()) return;
  let ses: Session;
  try {
    const f = JSON.parse(raw) as Session | (ProjectFile & { savedAt?: number; projectPath?: string | null });
    // before laser tabs the file was one design's unsaved work
    ses = "kind" in f && f.kind === "tabs"
      ? f
      : { app: "PiLight", kind: "tabs", savedAt: f.savedAt ?? 0, front: 0, tabs: [{ machineId: (f as ProjectFile).machineId, connKind: getState().connKind, address: getState().address, projectPath: (f as { projectPath?: string | null }).projectPath ?? null, project: f as ProjectFile }] };
  } catch (e) {
    toast(t("The autosave couldn't be read ({error}). It has been set aside.", { error: String(e) }), "error");
    lastAutosave = "";
    return;
  }
  const fileName = (p: string | null) => (p ? p.split(/[\\/]/).pop()! : t("Untitled"));
  const unsaved = ses.tabs.filter((x) => x.project);
  if (unsaved.length) {
    const when = ses.savedAt ? new Date(ses.savedAt).toLocaleString() : "";
    const yes = await ask(
      t("LaserDog closed with unsaved changes to {files} (autosaved {when}). Recover them?", { files: unsaved.map((x) => x.projectPath ? fileName(x.projectPath) : x.projectName ?? t("Untitled")).join(", "), when }),
      { title: t("Recover unsaved work"), kind: "warning", okLabel: t("Recover"), cancelLabel: t("Discard") },
    );
    if (!yes) for (const x of unsaved) delete x.project;
  }
  // a tab with nothing to open comes back only for its laser, and not if it would be the only one
  const tabs = ses.tabs.filter((x) => x.project || x.projectPath || ses.tabs.length > 1);
  if (!tabs.length) return void writeSession();
  const front = Math.min(ses.front, tabs.length - 1);
  const ids: string[] = [];
  let recovered = false;
  for (let [i, x] of tabs.entries()) {
    const m = getState().machines.find((y) => y.id === x.machineId) ?? null;
    // the tab's connection as saved, if the laser's driver still offers it (a laser moved to another driver since,
    // e.g. the Aliencell X1 from GRBL's "tcp" to its own, takes the driver's)
    const c = m ? connectionOf({ ...m, connKind: x.connKind, address: x.address }) : null;
    if (c) x = { ...x, connKind: c.kind, address: c.address || (c.kind === m!.connKind ? m!.address ?? "" : "") };
    if (i === 0) {
      if (m) setState({ machine: m, connKind: x.connKind, address: x.address, output: null });
      ids.push(getState().tabId);
    } else {
      const id = addTab(freshTab(m ?? getState().machine, m ? x.connKind : getState().connKind, m ? x.address : getState().address));
      if (!id) break;
      ids.push(id);
    }
    await holdTab(async () => {
      try {
        if (x.project) {
          await loadProjectFile(checkedProject(x.project), x.projectPath, true, x.projectName ?? null);
          recovered = true;
        } else if (x.projectPath) {
          await loadProjectFile(checkedProject(JSON.parse(await api.readText(x.projectPath))), x.projectPath, false);
        }
      } catch {
        toast(t("{file} couldn't be opened again (moved or deleted?).", { file: fileName(x.projectPath) }), "error");
      }
    });
  }
  if (ids[front]) switchTab(ids[front]);
  if (recovered) toast(t("Recovered. Save it to keep it."));
  lastAutosave = "";
  void writeSession();
}

export async function openProject() {
  // .smeb: projects saved before the app was renamed
  const path = await open({
    filters: [
      { name: t("LaserDog, PiLight or LightBurn Project"), extensions: ["lzdg", "pilight", "smeb", "lbrn2", "lbrn"] },
      nativeProject(),
      { ...legacyProject(), extensions: ["pilight", "smeb"] },
      { name: "LightBurn Project", extensions: ["lbrn2", "lbrn"] },
    ],
  });
  if (!path || Array.isArray(path)) return;
  await openProjectFile(path);
}

/** File ▸ Open Recent: a file that was moved or deleted comes off the list. */
export async function openRecent(path: string) {
  try {
    await api.readText(path);
  } catch (e) {
    dropRecent(path);
    return toast(t("Could not open project: {e}", { e: String(e) }), "error");
  }
  await openProjectFile(path);
}

/** Project files double-clicked or dropped on PiLight's icon (Rust open_files.rs): each in its own tab, or the tab that
 *  already has it. From the start on, once last time's tabs are back. */
export function openWaitingFiles() {
  opening = opening.then(async () => {
    for (const path of await invoke<string[]>("take_open_files")) {
      const tab = getState().tabs.find((id) => inTab(id, () => getState().projectPath === path));
      if (tab) switchTab(tab);
      else await openRecent(path);
    }
  }).catch(() => {});
}
/** one file after another, also when more come in meanwhile */
let opening = Promise.resolve();

export async function openProjectFile(path: string) {
  // Check the version before creating a tab, so an unsupported file leaves the current design in front.
  try {
    const file = isLightBurnFile(path) ? null : checkedProject(JSON.parse(await api.readText(path)));
    if (!tabForOpening()) return toast(t("Wait until the job has gone to the laser, then open the project."), "info");
    await holdTab(async () => {
      if (!file) return openLightBurn(path);
      await loadProjectFile(file, path, false);
      addRecent(path);
      clearAutosave();
    });
  } catch (e) {
    toast(t("Could not open project: {e}", { e: String(e) }), "error");
  }
}
