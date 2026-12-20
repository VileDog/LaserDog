// A text on a path keeps the path: the shape it was put on leaves the design and goes along inside the text
// (`onPath.shape`), hidden, so nobody has to delete it (the user, 2026-12-19). Edit Path puts it back in the design as
// an ordinary object, to move, resize or node-edit while the text follows (`onPath.shown`: its id there). It's in the
// design only while it's selected by itself: select anything else and it goes back into the text. It never runs.
import { groupPath, noGroups, putIn } from "./groups";
import { layoutOnPath, type Glyph, type OnPath } from "./textPath";
import type { Doc, Item, Path, TextSpec, VectorItem } from "./types";

export type PathText = VectorItem & { text: TextSpec & { onPath: OnPath } };
export const isPathText = (it: Item | undefined): it is PathText => it?.kind === "vector" && !!it.text?.onPath;

const pathLength = (p: Path) => p.pts.reduce((t, q, i) => (i ? t + Math.hypot(q.x - p.pts[i - 1].x, q.y - p.pts[i - 1].y) : 0), 0);
/** The line a text follows on a shape: its longest outline. */
export const guideOf = (it: VectorItem): Path => {
  const { closed, pts } = it.paths.reduce((a, b) => (pathLength(b) > pathLength(a) ? b : a));
  return { closed, pts };
};

/** A text's path as an object for the design, in the text's group. Texts put on a path before 2026-12-19 have only its line. */
export function pathItem(text: PathText, id: string, doc: Doc): VectorItem {
  const { guide, shape } = text.text.onPath;
  const it: VectorItem = shape ?? { kind: "vector", id, layerId: text.layerId, name: "Path", paths: [guide] };
  const layer = doc.layers.find((l) => l.id === it.layerId);
  return { ...putIn(it, groupPath(text)), id, layerId: layer && !layer.hidden && !layer.locked ? layer.id : text.layerId };
}

/** A shape as a text keeps it, out of any groups. */
export const keptShape = (it: VectorItem): VectorItem => noGroups(it);

/** Texts' paths that are in the design now, to be edited: they're not part of the job. */
export function shownPaths(doc: Pick<Doc, "items">): Set<string> {
  return new Set(doc.items.flatMap((i) => (isPathText(i) && i.text.onPath.shown ? [i.text.onPath.shown] : [])));
}
export function withoutShownPaths(doc: Doc): Doc {
  const shown = shownPaths(doc);
  return shown.size ? { ...doc, items: doc.items.filter((i) => !shown.has(i.id)) } : doc;
}

/**
 * The design with each text on the path being edited laid along it as it is now, and paths no longer being edited back in
 * their texts. `letters` gives a text's letters, or null while they're being made. The same design if nothing changes.
 */
export function followPaths(doc: Doc, selection: string[], letters: (text: PathText) => Glyph[] | null): Doc {
  const gone = new Set<string>();
  let changed = false;
  const items = doc.items.map((t) => {
    if (!isPathText(t) || !t.text.onPath.shown) return t;
    const o = t.text.onPath;
    const path = doc.items.find((i): i is VectorItem => i.id === o.shown && i.kind === "vector" && !!i.paths.length);
    const editing = !!path && selection.length === 1 && selection[0] === path.id;
    let next: OnPath = o;
    let paths = t.paths;
    if (path && path.paths !== o.shape?.paths) {
      const glyphs = letters(t);
      if (!glyphs) return t;
      next = { ...o, guide: guideOf(path), shape: path };
      const laid = layoutOnPath(glyphs, next);
      if (laid.length) paths = laid;
      else next = o; // squashed to nothing: the text stays where it was
    }
    if (!editing) {
      const { shown: _s, ...rest } = next;
      next = rest.shape ? { ...rest, shape: keptShape(rest.shape) } : rest;
      if (path) gone.add(path.id);
    }
    if (next === o) return t;
    changed = true;
    return { ...t, paths, text: { ...t.text, onPath: next } };
  });
  return changed ? { ...doc, items: items.filter((i) => !gone.has(i.id)) } : doc;
}
