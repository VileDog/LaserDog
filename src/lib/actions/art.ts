// The art library: saved artwork to insert again.
import { t } from "../i18n";
import { workArea } from "../workArea";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { translate, unionBox } from "../geom";
import { commit, getState, makeLayer, newId, toast } from "../store";
import { categoryFor, filed, moveCategory, normalize, placeEntry, type ArtEntry } from "../artLibrary";
import { withGroups } from "./arrange";
import { takeOut } from "../groups";
import { cacheImage, imageCache } from "./importing";

// ---------------------------------------------------------------- art library

let artCache: ArtEntry[] | null = null;
const artListeners = new Set<() => void>();
export function onArt(f: () => void) {
  artListeners.add(f);
  return () => void artListeners.delete(f);
}
export async function artEntries(): Promise<ArtEntry[]> {
  if (artCache) return artCache;
  try {
    const raw = await invoke<string>("appdata_load", { name: "artlib.json" });
    const v = raw.trim() ? JSON.parse(raw) : {};
    artCache = Array.isArray(v.entries) ? v.entries : [];
  } catch {
    artCache = [];
  }
  return artCache!;
}
async function storeArt(entries: ArtEntry[]) {
  artCache = entries;
  artListeners.forEach((f) => f());
  await invoke("appdata_save", { name: "artlib.json", json: JSON.stringify({ version: 1, entries }) }).catch((e) => toast(t("Couldn't save the art library: {e}", { e: String(e) }), "error"));
}

/** Save the selection (whole groups) to the art library under `name`, in a category if one is given. */
export async function saveSelectionToArt(name: string, category = "") {
  const st = getState();
  const ids = withGroups(st.selection, st.doc.items);
  const items = st.doc.items.filter((i) => ids.includes(i.id)).map((i) => takeOut(i));
  const box = unionBox(items);
  if (!items.length || !box) return toast(t("Select what to save first."), "error");
  const { items: atOrigin, width, height } = normalize(items, box, translate);
  const layers = st.doc.layers.filter((l) => items.some((i) => i.layerId === l.id));
  const images: Record<string, string> = {};
  for (const it of items) if (it.kind === "image") { const c = imageCache.get(it.imageId); if (c) images[it.imageId] = c.dataUrl; }
  const entry: ArtEntry = { id: `a${Date.now().toString(36)}`, name: name.trim() || "Untitled", items: atOrigin, layers, images, width, height, savedAt: Date.now() };
  const all = await artEntries();
  await storeArt([filed(entry, categoryFor(all, category)), ...all]);
  toast(t("Saved “{name}” to the art library.", { name: String(entry.name) }));
}

/** Drop an entry into the design, centered on the work area (or at its top-left if it's bigger). */
export async function insertArt(e: ArtEntry) {
  const st = getState();
  const m = st.machine;
  const x = m ? Math.max(0, (workArea(m).w - e.width) / 2) : 10, y = m ? Math.max(0, (workArea(m).h - e.height) / 2) : 10;
  for (const [id, url] of Object.entries(e.images)) {
    if (!imageCache.has(id)) {
      await api.importImage(url, id);
      await cacheImage(id, url);
    }
  }
  const { items, layers } = placeEntry(e, st.doc.layers, x, y, translate, newId, makeLayer);
  commit({ ...st.doc, layers, items: [...st.doc.items, ...items] }, { selection: items.map((i) => i.id) });
}

export async function deleteArt(id: string) {
  await storeArt((await artEntries()).filter((e) => e.id !== id));
}

export async function renameArt(id: string, name: string) {
  await storeArt((await artEntries()).map((e) => (e.id === id ? { ...e, name: name.trim() || e.name } : e)));
}

/** File a design under a category; empty takes it out of its category. */
export async function setArtCategory(id: string, category: string) {
  const all = await artEntries();
  const to = categoryFor(all, category);
  await storeArt(all.map((e) => (e.id === id ? filed(e, to) : e)));
}

/** Rename a category (onto another one: they merge), or drop it with an empty name; its designs stay in the library. */
export async function renameArtCategory(from: string, to: string) {
  await storeArt(moveCategory(await artEntries(), from, to));
}
