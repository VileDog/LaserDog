// Add Laser's list of lasers: manufacturer ▸ model ▸ version as a tree, with a search box above it
// (docs/PIDEV.md §11.1). Used by "By manufacturer and model" and by Find my Laser's "Which laser is it?".
import { t as tr } from "../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { UNVERIFIED, type CatalogMaker, type CatalogModel } from "../lib/laserCatalog";

/** A maker's models as the list shows them: a device's versions (its lenses…) are one entry. */
export function entriesOf(models: CatalogModel[]): { name: string; items: number[]; unverified: boolean }[] {
  const entries: { name: string; items: number[]; unverified: boolean }[] = [];
  models.forEach((x, i) => {
    const e = x.group ? entries.find((o) => o.name === x.group && models[o.items[0]].group === x.group) : undefined;
    if (e) e.items.push(i);
    else entries.push({ name: x.group ?? x.model, items: [i], unverified: false });
  });
  for (const e of entries) e.unverified = e.items.every((i) => !models[i].verified && !models[i].imported);
  return entries;
}

/** The version a click on the model picks: its device's default, or the first shown. */
export const firstOf = (models: CatalogModel[], items: number[]): number => items.find((i) => models[i].first) ?? items[0];

const words = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);
const hit = (ws: string[], text: string) => { const t = text.toLowerCase(); return ws.every((w) => t.includes(w)); };

export function LaserTree({ makers, maker, mi, onPick, height = 260, startFolded = false }: {
  makers: CatalogMaker[];
  /** the laser picked: its manufacturer and its index in that manufacturer's models */
  maker: string;
  mi: number;
  onPick: (maker: string, mi: number) => void;
  height?: number;
  /** open with every manufacturer folded (By manufacturer and model: its first pick is only a default) */
  startFolded?: boolean;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(() => new Set(startFolded ? [] : [maker]));
  const picked = useRef<HTMLButtonElement | null>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    setOpen((o) => (o.has(maker) ? o : new Set([...o, maker])));
  }, [maker]);
  useEffect(() => { picked.current?.scrollIntoView({ block: "nearest" }); }, []);
  const ws = words(q);
  const shown = useMemo(() => makers.map((mk) => {
    const es = entriesOf(mk.models).map((e) => ({
      ...e,
      versions: e.items.length,
      // a version matches by its own name too ("150 mm")
      items: ws.length ? e.items.filter((i) => hit(ws, `${mk.maker} ${e.name} ${mk.models[i].variant ?? ""}`)) : e.items,
    })).filter((e) => e.items.length);
    return { mk, es };
  }).filter((x) => x.es.length), [makers, q]); // eslint-disable-line react-hooks/exhaustive-deps
  // a search that hides the laser picked picks the first one it shows, so the details below match the list
  useEffect(() => {
    if (!ws.length || !shown.length) return;
    if (shown.some(({ mk, es }) => mk.maker === maker && es.some((e) => e.items.includes(mi)))) return;
    onPick(shown[0].mk.maker, firstOf(shown[0].mk.models, shown[0].es[0].items));
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (m: string) => setOpen((o) => { const n = new Set(o); if (n.has(m)) n.delete(m); else n.add(m); return n; });
  const count = (mk: CatalogMaker) => entriesOf(mk.models).length;
  return (
    <div className="laser-tree">
      <input className="laser-tree-find" value={q} placeholder={tr("Find a laser: manufacturer, model, lens…")} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div className="laser-tree-list" role="tree" style={{ maxHeight: height }}>
        {!shown.length && <div className="muted-text laser-tree-none">{tr("No laser matches “")}{q}”.</div>}
        {shown.map(({ mk, es }) => {
          const isOpen = ws.length > 0 || open.has(mk.maker);
          return (
            <div key={mk.maker} role="treeitem" aria-expanded={isOpen}>
              <button className={`laser-tree-maker${mk.maker === maker ? " has-pick" : ""}`} onClick={() => toggle(mk.maker)}>
                <span className="laser-tree-arrow">{isOpen ? "▾" : "▸"}</span>{mk.maker}<span className="muted-text"> {count(mk)}</span>
              </button>
              {isOpen && es.map((e) => {
                const here = mk.maker === maker && e.items.includes(mi);
                const sel = here && e.versions === 1;
                return (
                  <div key={e.name}>
                    <button ref={sel ? picked : undefined} className={`laser-tree-model${sel ? " picked" : ""}${here ? " has-pick" : ""}`}
                      onClick={() => onPick(mk.maker, here ? mi : firstOf(mk.models, e.items))}>
                      {e.name}{e.unverified && <span className="laser-tree-tag">{UNVERIFIED}</span>}
                      {e.versions > 1 && <span className="muted-text"> · {e.versions}{" "}{tr("versions")}</span>}
                    </button>
                    {e.versions > 1 && (here || ws.length > 0) && e.items.map((i) => (
                      <button key={i} ref={mk.maker === maker && i === mi ? picked : undefined}
                        className={`laser-tree-version${mk.maker === maker && i === mi ? " picked" : ""}`} onClick={() => onPick(mk.maker, i)}>
                        {mk.models[i].variant ?? mk.models[i].model}
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
