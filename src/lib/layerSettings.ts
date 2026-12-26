// Copy a layer's settings and paste them on another (PiLight#186): right-click a layer in the Layers pane.
import type { Doc, Layer, SubLayer } from "./types";
import { findLayer, isSubKey, splitKey } from "./subLayers";

/** What stays the layer's own: who it is, what's on it, and its place in the job. */
const OWN = ["id", "name", "color", "enabled", "hidden", "locked", "subs", "guide", "runLast", "cleanEvery", "cleanWhole"] as const;
type Copied = { name: string; settings: Partial<Layer> };

let copied: Copied | null = null;
export const copiedSettings = () => copied;

export function copySettings(layers: Layer[], key: string) {
  const l = findLayer(layers, key);
  if (!l) return;
  const settings: Record<string, unknown> = structuredClone({ ...l });
  for (const k of OWN) delete settings[k];
  copied = { name: l.name, settings: settings as Partial<Layer> };
}

/** Pictures only go on Image layers and everything else on the others, so a layer with objects on it can't take
 *  settings of the other kind. A sub-layer burns what suits its type: it takes any. */
export function canPaste(doc: Doc, key: string): boolean {
  if (!copied || !findLayer(doc.layers, key)) return false;
  const image = copied.settings.mode === "image";
  return isSubKey(key) || doc.items.every((it) => it.layerId !== key || (it.kind === "image") === image);
}

/** The page with the copied settings on a layer or sub-layer. A setting the copied layer doesn't have goes, too. */
export function pasteSettings(doc: Doc, key: string): Doc {
  if (!canPaste(doc, key)) return doc;
  const put = <T extends Layer | SubLayer>(l: T): T => {
    const own: Record<string, unknown> = {};
    for (const k of OWN) if (k in l) own[k] = (l as Record<string, unknown>)[k];
    return { ...structuredClone(copied!.settings), ...own } as T;
  };
  const [lid, sid] = splitKey(key);
  return {
    ...doc,
    layers: doc.layers.map((l) => (l.id !== lid ? l : sid == null ? put(l) : { ...l, subs: l.subs?.map((s) => (s.id === sid ? put(s) : s)) })),
  };
}
