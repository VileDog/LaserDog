// Nested groups. An object's `groupId` is its outermost group (what a click selects); `innerGroups`
// lists the groups it was in before that, the most recent last. Group pushes, Ungroup pops one level.
// Editing inside a group (the user, 2026-12-18): `inGroup` in the store is the group entered. What's in it then counts
// as if that group weren't there: `inside` below is that group, the one entered now unless told otherwise.
import type { Item } from "./types";
import { getState, newId } from "./store";

const entered = () => getState().inGroup;

/** Every group an object is in, the outermost first. */
export const groupPath = (it: Item): string[] => (it.groupId ? [it.groupId, ...[...(it.innerGroups ?? [])].reverse()] : []);
function withPath<T extends Item>(it: T, path: string[]): T {
  const { groupId: _g, innerGroups: _i, ...rest } = it;
  return { ...rest, ...(path.length ? { groupId: path[0] } : {}), ...(path.length > 1 ? { innerGroups: path.slice(1).reverse() } : {}) } as T;
}
/** Where in its path an object's own groups start: past the group entered, if it's in that. */
const start = (path: string[], inside: string | null) => (inside ? path.indexOf(inside) + 1 : 0);

/** Is the object in this group, at any depth? */
export const isIn = (it: Item, gid: string) => it.groupId === gid || !!it.innerGroups?.includes(gid);

/** The group a click on the object selects; undefined for one that's picked on its own. */
export function unitOf(it: Item, inside = entered()): string | undefined {
  if (!inside || !it.innerGroups) return it.groupId === inside ? undefined : it.groupId;
  const path = groupPath(it);
  return path[start(path, inside)];
}

/** The objects a click selects together with others, as part of a group; the rest are picked on their own. */
export function groupedIds(items: Item[], inside = entered()): Set<string> {
  const n = new Map<string, number>();
  const units = items.map((it) => unitOf(it, inside));
  for (const u of units) if (u) n.set(u, (n.get(u) ?? 0) + 1);
  return new Set(items.filter((_, i) => units[i] && n.get(units[i]!)! > 1).map((it) => it.id));
}

/** The groups entered to get to `gid`, the outermost first, itself last; empty when nothing is in it. */
export function pathTo(items: Item[], gid: string | null): string[] {
  const it = gid ? items.find((i) => isIn(i, gid)) : undefined;
  if (!it) return [];
  const path = groupPath(it);
  return path.slice(0, start(path, gid));
}

/** The innermost of the groups in `path` that has all these objects in it (and has any at all); null for none. */
export function levelOf(items: Item[], ids: string[], path: string[]): string | null {
  const want = new Set(ids);
  for (const gid of [...path].reverse()) {
    let some = false;
    if (items.every((it) => { const on = isIn(it, gid); some ||= on; return on || !want.has(it.id); }) && some) return gid;
  }
  return null;
}

/** An object as it is seen from inside the group entered: without that group and the ones round it. */
export function takeOut<T extends Item>(it: T, inside = entered()): T {
  const path = groupPath(it), n = start(path, inside);
  return n ? withPath(it, path.slice(n)) : it;
}
/** Put an object into the groups in `path` (`pathTo`), keeping its own inside them. */
export const putIn = <T extends Item>(it: T, path: string[]): T => (path.length ? withPath(it, [...path, ...groupPath(it)]) : it);

/** The objects a selection holds: one per outer group (all its members), one per loose item. A group is one
 *  object to Align, Distribute and Group (the user, 2026-12-11): nothing inside it moves on its own. */
export function objectsOf<T extends Item>(items: T[], inside = entered()): T[][] {
  const out = new Map<string, T[]>();
  for (const it of items) {
    const k = unitOf(it, inside) ?? `#${it.id}`;
    const o = out.get(k);
    if (o) o.push(it);
    else out.set(k, [it]);
  }
  return [...out.values()];
}

/** Put an object into a new outer group, keeping the group it was in underneath. */
export function pushGroup<T extends Item>(it: T, gid: string, inside = entered()): T {
  const path = groupPath(it), n = start(path, inside);
  return withPath(it, [...path.slice(0, n), gid, ...path.slice(n)]);
}

/** Take an object out of its outer group only: the group it was in before comes back. */
export function popGroup<T extends Item>(it: T, inside = entered()): T {
  const path = groupPath(it), n = start(path, inside);
  return withPath(it, [...path.slice(0, n), ...path.slice(n + 1)]);
}

/** Take an object out of every group. */
export function noGroups<T extends Item>(it: T): T {
  const { groupId: _g, innerGroups: _i, ...rest } = it;
  return rest as T;
}

/** Groups that arrays and nesting make themselves (their Group checkbox) have ids starting with this. Nesting opens
 *  them, so an array's copies, or parts nested before, nest one by one; a group the user made nests as one piece. */
const AUTO_GROUP = "auto";
export const autoGroupId = () => newId(AUTO_GROUP);
export function openAutoGroup<T extends Item>(it: T): T {
  while (it.groupId?.startsWith(AUTO_GROUP)) it = popGroup(it, null);
  return it;
}

/** Copies get their own group ids at every level, so they never join the originals' groups. */
export function freshGroups<T extends Item>(items: T[]): T[] {
  const remap = new Map<string, string>();
  const re = (g: string) => { if (!remap.has(g)) remap.set(g, g.startsWith(AUTO_GROUP) ? autoGroupId() : newId("g")); return remap.get(g)!; };
  return items.map((it) => {
    const c = { ...it };
    if (it.groupId) c.groupId = re(it.groupId);
    if (it.innerGroups?.length) c.innerGroups = it.innerGroups.map(re);
    return c;
  });
}
