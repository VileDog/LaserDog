// Sub-layers (LightBurn's; the user, 2026-12-08): more passes over a layer's objects, each with its own type and
// settings, run in order right after the layer itself. Engrave a shape on a Fill layer, then cut round it with a
// Line sub-layer. They live in `Layer.subs`; the layer list shows them as child rows under their layer.
//
// A sub-layer is addressed as "<layer id>~<sub-layer id>" (`subKey`): that's the active layer id while one is
// being edited, and the id its pass has in the job. Just before a job is planned, `expandSubLayers` turns each
// sub-layer into an ordinary layer straight after its parent, with copies of the parent's objects that it burns:
// an Image sub-layer its pictures; a Line or Fill one its shapes and text, and each picture's outline (its mask, or
// the shape it burns, traced by the planner from the picture: white and see-through parts left out, holes filled),
// so a Fill sub-layer is a cleanup pass over a picture (LightBurn's, after a 3D slice) and a Line one traces round it.
// Nothing past that point knows about sub-layers.
import type { Doc, ImageItem, Item, Layer, Path, SubLayer, VectorItem } from "./types";

export const SUB_SEP = "~";
export const subKey = (layerId: string, subId: string) => `${layerId}${SUB_SEP}${subId}`;
export const isSubKey = (id: string) => id.includes(SUB_SEP);
export const splitKey = (id: string): [string, string | null] => {
  const i = id.indexOf(SUB_SEP);
  return i < 0 ? [id, null] : [id.slice(0, i), id.slice(i + 1)];
};

/** A sub-layer as a layer: its own settings, its parent's color, and the key it's known by. The same object until
 *  the sub-layer or its layer changes: store selectors (`useStore`) return it, and a new object on every read would
 *  re-render without end. */
const views = new WeakMap<SubLayer, { parent: Layer; view: Layer }>();
export function subAsLayer(parent: Layer, sub: SubLayer): Layer {
  const had = views.get(sub);
  if (had && had.parent === parent) return had.view;
  const view = { ...sub, id: subKey(parent.id, sub.id), color: parent.color, hidden: parent.hidden, locked: parent.locked };
  views.set(sub, { parent, view });
  return view;
}

/** A layer or sub-layer by its id or key, as a layer (sub-layers: see `subAsLayer`) */
export function findLayer(layers: Layer[], id: string): Layer | undefined {
  const [lid, sid] = splitKey(id);
  const l = layers.find((x) => x.id === lid);
  if (!l || sid == null) return l;
  const s = l.subs?.find((x) => x.id === sid);
  return s && subAsLayer(l, s);
}

/** "Layer 1" or "Layer 1 ▸ Cut round" */
export function fullName(layers: Layer[], id: string): string | undefined {
  const [lid, sid] = splitKey(id);
  const l = layers.find((x) => x.id === lid);
  if (!l || sid == null) return l?.name;
  const s = l.subs?.find((x) => x.id === sid);
  return s ? `${l.name} ▸ ${s.name}` : l.name;
}

/** A picture's outline in design mm: its mask's outlines when it has one, else its (turned) rectangle. The rectangle
 *  is a stand-in: the planner traces what the picture actually burns (a coin, not its white corners). */
export function pictureOutline(im: ImageItem): Path[] {
  if (im.mask?.length) return im.mask;
  const cx = im.x + im.w / 2, cy = im.y + im.h / 2;
  const a = ((im.rotation ?? 0) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dy]) => {
    const ox = (dx * im.w) / 2, oy = (dy * im.h) / 2;
    return { x: cx + ox * c - oy * s, y: cy + ox * s + oy * c };
  });
  return [{ pts, closed: true }];
}

/** What a sub-layer of this type burns of one of its layer's objects (null: nothing) */
function burnedBy(it: Item, mode: Layer["mode"]): Item | null {
  if (mode === "image") return it.kind === "image" ? it : null;
  if (it.kind === "vector") return it;
  const v: VectorItem = { kind: "vector", id: it.id, layerId: it.layerId, name: `${it.name} (outline)`, paths: pictureOutline(it) };
  return v;
}

/** Whether a sub-layer can clean between its layer's slices (the user, 2026-12-18): a Fill under a 3D slices layer */
export const canClean = (l: Layer, s: Pick<SubLayer, "mode">): boolean => l.mode === "image" && l.dither === "slices" && s.mode === "fill";

/** The design as the planner takes it: each sub-layer an ordinary layer right after its parent, with copies of the
 *  parent's objects it burns; those set to run last come after every layer, in the list's order, and one that cleans between its layer's slices
 *  says so (`cleans`: the planner runs it in that layer's turn). A design without sub-layers comes back as it is. */
export function expandSubLayers<D extends Pick<Doc, "layers" | "items">>(doc: D): D {
  if (!doc.layers.some((l) => l.subs?.length)) return doc;
  const layers: Layer[] = [];
  const last: Layer[] = [];
  const items: Item[] = [...doc.items];
  // outline id → its picture: the planner traces what the picture burns (crates/core/src/picture_outline.rs)
  const pictureOutlines: Record<string, ImageItem> = {};
  for (const l of doc.layers) {
    const { subs, ...main } = l;
    layers.push(main);
    for (const s of subs ?? []) {
      // a layer's output off turns off its sub-layers too (each keeps its own setting for when it's back on)
      const view: Layer & Pick<SubLayer, "runLast"> = { ...subAsLayer(l, s), name: `${l.name} ▸ ${s.name}`, enabled: l.enabled && s.enabled };
      const { runLast, cleanEvery, cleanWhole, ...own } = view as typeof view & Pick<SubLayer, "cleanEvery" | "cleanWhole">;
      const cleans = !runLast && !!cleanEvery && canClean(l, s);
      const sl = cleans ? { ...own, cleans: l.id, cleanEvery, cleanWhole: !!cleanWhole } : own;
      (runLast ? last : layers).push(sl);
      if (s.mode === "tool") continue;
      for (const it of doc.items) {
        const b = it.layerId === l.id ? burnedBy(it, s.mode) : null;
        if (!b) continue;
        const id = `${it.id}${SUB_SEP}${s.id}`;
        items.push({ ...b, id, layerId: sl.id });
        if (it.kind === "image" && b.kind === "vector" && !it.mask?.length) pictureOutlines[id] = it;
      }
    }
  }
  layers.push(...last);
  return Object.keys(pictureOutlines).length ? { ...doc, layers, items, pictureOutlines } : { ...doc, layers, items };
}

/** The sub-layers that burn after every layer, in the order they do, each with its layer */
export function runLastSubs(layers: Layer[]): { layer: Layer; sub: SubLayer }[] {
  return layers.flatMap((layer) => (layer.subs ?? []).filter((s) => s.runLast).map((sub) => ({ layer, sub })));
}

/** Move a sub-layer to place `at` among its layer's that run when it does (right after the layer, or last): the new
 *  list, or null if nothing changes */
export function moveSub(subs: SubLayer[], id: string, at: number): SubLayer[] | null {
  const moving = subs.find((s) => s.id === id);
  if (!moving) return null;
  const same = (s: SubLayer) => !!s.runLast === !!moving.runLast;
  const group = subs.filter(same);
  const from = group.indexOf(moving);
  const to = at > from ? at - 1 : at;
  if (to === from) return null;
  group.splice(from, 1);
  group.splice(to, 0, moving);
  return subs.map((s) => (same(s) ? group.shift()! : s));
}

/** Patch one sub-layer of a layer list (a new list; the same one if it isn't there) */
export function patchSub(layers: Layer[], key: string, patch: Partial<SubLayer>): Layer[] {
  const [lid, sid] = splitKey(key);
  return layers.map((l) => (l.id === lid && l.subs ? { ...l, subs: l.subs.map((s) => (s.id === sid ? { ...s, ...patch, id: s.id } : s)) } : l));
}

/** A sub-layer's settings from a whole layer (drops what a sub-layer doesn't have) */
export function toSub(l: Layer): SubLayer {
  const { subs: _s, color: _c, hidden: _h, locked: _l, ...rest } = l;
  return rest;
}
