import { t } from "./i18n";
import { findLayer, isSubKey, patchSub } from "./subLayers";
import { modePatch } from "./layerMode";
import { commit, getState, setState, toast } from "./store";
import { entryId, entryLabel, isFavorite, libraryType, loadLibrary, normalizeEntry, saveLibrary, settingsOf, settingsToApply, type MaterialEntry } from "./library";
import { forgetPhotos, type MaterialPhoto } from "./materialPhotos";

let loaded = false;

export async function initLibrary() {
  try {
    const library = await loadLibrary();
    loaded = true;
    setState({ library });
  } catch (e) {
    // never overwrite a library we couldn't read
    toast(t("Could not read the material library: {e}. Changes won't be saved until this is fixed.", { e: String(e) }), "error");
  }
}

function setEntries(entries: MaterialEntry[]) {
  const library = { version: 1 as const, entries };
  setState({ library });
  if (loaded) saveLibrary(library, (e) => toast(e, "error"));
}

export const libraryEntries = () => getState().library.entries;

/** Add entries; ones from older files or shares (free-text operation) are brought up to date on the way in. */
export function addEntries(list: (Omit<MaterialEntry, "name"> & { name?: string })[]) {
  setEntries([...libraryEntries(), ...list.map(normalizeEntry)]);
}

export function updateEntry(id: string, patch: Partial<MaterialEntry>) {
  const now = new Date().toISOString();
  setEntries(libraryEntries().map((e) => (e.id === id ? { ...e, ...patch, updated: now } : e)));
}

// photos don't count as an edit of the setting
const patchPhotos = (id: string, f: (l: MaterialPhoto[]) => MaterialPhoto[]) =>
  setEntries(libraryEntries().map((e) => (e.id === id ? { ...e, photos: f(e.photos ?? []) } : e)));
export const addPhotos = (id: string, list: MaterialPhoto[]) => patchPhotos(id, (l) => [...l, ...list]);
export const updatePhoto = (id: string, photo: string, patch: Pick<MaterialPhoto, "note">) => patchPhotos(id, (l) => l.map((p) => (p.id === photo ? { ...p, ...patch } : p)));
export function deletePhoto(id: string, photo: string) {
  const gone = libraryEntries().find((e) => e.id === id)?.photos?.filter((p) => p.id === photo);
  patchPhotos(id, (l) => l.filter((p) => p.id !== photo));
  if (loaded) forgetPhotos(gone, libraryEntries());
}

/** Star / unstar an entry for the selected machine (doesn't count as an edit). */
export function toggleFavorite(id: string) {
  const m = getState().machine;
  if (!m) return toast(t("Pick a machine first: favorites are kept per laser."), "error");
  setEntries(
    libraryEntries().map((e) => {
      if (e.id !== id) return e;
      const set = new Set(e.favoriteFor ?? []);
      if (isFavorite(e, m.id)) set.delete(m.id);
      else set.add(m.id);
      return { ...e, favoriteFor: [...set] };
    }),
  );
}

export function deleteEntry(id: string) {
  const gone = libraryEntries().find((e) => e.id === id);
  setEntries(libraryEntries().filter((e) => e.id !== id));
  // (a library that couldn't be read isn't saved either: its photos stay)
  if (loaded) forgetPhotos(gone?.photos, libraryEntries());
  // unlink layers that pointed at it
  const doc = getState().doc;
  if (doc.layers.some((l) => l.material?.entryId === id))
    commit({ ...doc, layers: doc.layers.map((l) => (l.material?.entryId === id ? { ...l, material: undefined } : l)) });
}

export function duplicateEntry(id: string) {
  const e = libraryEntries().find((x) => x.id === id);
  if (!e) return;
  const now = new Date().toISOString();
  // without the photos: they show what the original did
  addEntries([{ ...e, id: entryId(), name: e.name ? `${e.name} (copy)` : "Copy", tested: false, favoriteFor: [], photos: undefined, created: now, updated: now }]);
}

/** Copy an entry's settings onto a layer (and remember the link). */
export function applyEntry(layerId: string, e: MaterialEntry) {
  const doc = getState().doc;
  const m = getState().machine;
  const isStarter = e.id.startsWith("starter-");
  // a cut saved without a kerf offset sets 0: one measured on another material would be wrong here
  const patch = { ...settingsToApply(e.settings), ...(libraryType(e) === "cut" ? { kerfOffset: e.settings.kerfOffset ?? 0 } : {}), ...modePatch(libraryType(e)), material: isStarter ? undefined : { entryId: e.id, label: entryLabel(e) } };
  commit({
    ...doc,
    layers: isSubKey(layerId) ? patchSub(doc.layers, layerId, patch) : doc.layers.map((l) => (l.id === layerId ? { ...l, ...patch } : l)),
  });
  if (!isStarter && e.machineId && m && e.machineId !== m.id)
    toast(t("Applied “{v}” — note it was tuned on {machineName}, not this machine.", { v: String(entryLabel(e)), machineName: String(e.machineName) }));
}

/** Save a layer's current settings as a new library entry. */
export function saveLayerAsEntry(layerId: string, meta: { material: string; thickness: number | null; name: string; notes: string }) {
  const l = findLayer(getState().doc.layers, layerId);
  const m = getState().machine;
  if (!l) return;
  const now = new Date().toISOString();
  const e: MaterialEntry = {
    id: entryId(),
    ...meta,
    ...(l.mode === "line" ? { cut: !!l.cut } : {}),
    // saved from a layer the user worked out (the Tested switch is gone, 2026-12-08; the setup checklist still counts these)
    tested: true,
    machineId: m?.id ?? "",
    machineName: m?.name ?? "",
    settings: settingsOf(l),
    // not a favorite until its star is clicked (the user, 2026-12-07; it used to be starred straight away)
    favoriteFor: [],
    source: "user",
    created: now,
    updated: now,
  };
  addEntries([e]);
  const doc = getState().doc;
  commit({ ...doc, layers: doc.layers.map((x) => (x.id === layerId ? { ...x, material: { entryId: e.id, label: entryLabel(e) } } : x)) });
  toast(t("Saved “{v}” to the material library.", { v: String(entryLabel(e)) }));
}

/** Overwrite an entry with a layer's (tweaked) settings. */
export function updateEntryFromLayer(entryId: string, layerId: string) {
  const l = findLayer(getState().doc.layers, layerId);
  if (!l) return;
  updateEntry(entryId, { settings: settingsOf(l), cut: l.mode === "line" ? !!l.cut : undefined });
  toast(t("Library entry updated with this layer's settings."));
}
