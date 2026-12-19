// Art library: the user's own reusable designs (logos, jigs, borders…),
// shared by every project. Entries store their objects moved so the top-left
// corner sits at (0, 0), plus the pictures they use, so they can be dropped
// anywhere. Kept in artlib.json in the app data folder.
import type { Item, Layer } from "./types";
import { freshGroups, noGroups, pushGroup } from "./groups";
import { freeLayerColor } from "./layerColors";

export interface ArtEntry {
  id: string;
  name: string;
  /** objects at the origin */
  items: Item[];
  /** the layers they were on (settings travel with the art) */
  layers: Layer[];
  /** image id → data URL for any pictures */
  images: Record<string, string>;
  width: number;
  height: number;
  savedAt: number;
  /** the category it's filed under (issue 82); unset: none */
  category?: string;
}

type Box = { minX: number; minY: number; maxX: number; maxY: number };

/** Move items so their box starts at (0, 0) (`move` is the app's translate). */
export function normalize(items: Item[], box: Box, move: (it: Item, dx: number, dy: number) => Item) {
  return { items: items.map((it) => move(it, -box.minX, -box.minY)), width: box.maxX - box.minX, height: box.maxY - box.minY };
}

/**
 * Items to add for an entry: fresh ids, groups kept together (as a new group
 * when there are several objects), layers matched by name to the project's or
 * added, placed with the top-left at (x, y).
 */
export function placeEntry(
  e: ArtEntry,
  projectLayers: Layer[],
  x: number,
  y: number,
  move: (it: Item, dx: number, dy: number) => Item,
  newId: (p?: string) => string,
  makeLayer: (i: number, over: Partial<Layer>) => Layer,
): { items: Item[]; layers: Layer[] } {
  const layers = [...projectLayers];
  const layerMap = new Map<string, string>();
  for (const l of e.layers) {
    const match = layers.find((p) => p.name === l.name && p.mode === l.mode);
    if (match) layerMap.set(l.id, match.id);
    else {
      const { id: _id, ...settings } = l;
      const added = makeLayer(layers.length, { ...settings, color: freeLayerColor(layers, settings.color) });
      layers.push(added);
      layerMap.set(l.id, added.id);
    }
  }
  const outer = e.items.length > 1 ? newId("g") : undefined;
  // the art's own groups stay inside (with fresh ids, so two placements never share a group)
  const placed = freshGroups(e.items.map((it) => {
    const moved = move(structuredClone(it), x, y);
    return { ...moved, id: newId(), layerId: layerMap.get(it.layerId) ?? projectLayers[0]?.id ?? it.layerId } as Item;
  }));
  const items = outer ? placed.map((it) => pushGroup(it, outer)) : placed.map(noGroups);
  return { items, layers };
}

const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

/** The categories in use, by name, with how many designs each holds. */
export function artCategories(entries: ArtEntry[]): { name: string; count: number }[] {
  const n = new Map<string, number>();
  for (const e of entries) if (e.category) n.set(e.category, (n.get(e.category) ?? 0) + 1);
  return [...n].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** What was typed as a category: tidied, and as an existing one is written when only capitals differ; undefined for none. */
export function categoryFor(entries: ArtEntry[], typed: string): string | undefined {
  const c = typed.trim().replace(/\s+/g, " ");
  return c ? artCategories(entries).find((x) => same(x.name, c))?.name ?? c : undefined;
}

/** The entry filed under a category (undefined: under none). */
export function filed(e: ArtEntry, category: string | undefined): ArtEntry {
  const { category: _c, ...rest } = e;
  return category ? { ...rest, category } : rest;
}

/** Every design of one category moved to another name: a rename, a merge with one that exists, or none at all. */
export function moveCategory(entries: ArtEntry[], from: string, typed: string): ArtEntry[] {
  const to = categoryFor(entries.filter((e) => e.category !== from), typed);
  return entries.map((e) => (e.category === from ? filed(e, to) : e));
}

/** Case-insensitive search on names and categories (every word must match). */
export function searchArt(entries: ArtEntry[], q: string): ArtEntry[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((e) => words.every((w) => `${e.name} ${e.category ?? ""}`.toLowerCase().includes(w)));
}
