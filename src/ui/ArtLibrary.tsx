// Art library: save the selection for reuse, browse with thumbnails, drop
// into the design.
import { t } from "../lib/i18n";
import { Fragment, useEffect, useState } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { setState, useStore } from "../lib/store";
import { artEntries, deleteArt, insertArt, onArt, renameArt, renameArtCategory, saveSelectionToArt, setArtCategory } from "../lib/actions";
import { artCategories, categoryFor, searchArt, type ArtEntry } from "../lib/artLibrary";
import { fmtSizeU } from "../lib/units";

/** A small SVG of an entry: vectors as outlines/fills, pictures as their frame. */
function Thumb({ e }: { e: ArtEntry }) {
  const pad = Math.max(e.width, e.height) * 0.06 + 0.5;
  const vb = `${-pad} ${-pad} ${e.width + 2 * pad} ${e.height + 2 * pad}`;
  const modeOf = (layerId: string) => e.layers.find((l) => l.id === layerId)?.mode ?? "line";
  const colorOf = (layerId: string) => e.layers.find((l) => l.id === layerId)?.color ?? "currentColor";
  const sw = Math.max(e.width, e.height) / 120;
  return (
    <svg viewBox={vb} preserveAspectRatio="xMidYMid meet">
      {e.items.map((it) =>
        it.kind === "image" ? (
          e.images[it.imageId] ? (
            <image key={it.id} href={e.images[it.imageId]} x={it.x} y={it.y} width={it.w} height={it.h} preserveAspectRatio="none" />
          ) : (
            <rect key={it.id} x={it.x} y={it.y} width={it.w} height={it.h} fill="none" stroke="currentColor" strokeWidth={sw} />
          )
        ) : (
          <path
            key={it.id}
            d={it.paths.map((p) => `M${p.pts.map((q) => `${q.x} ${q.y}`).join("L")}${p.closed ? "Z" : ""}`).join("")}
            fill={modeOf(it.layerId) === "line" ? "none" : colorOf(it.layerId)}
            fillRule="evenodd"
            stroke={colorOf(it.layerId)}
            strokeWidth={sw}
          />
        ),
      )}
    </svg>
  );
}

/** A card's category: pick one, none, or type a new one. */
function CategoryPick({ e, categories }: { e: ArtEntry; categories: string[] }) {
  const [typing, setTyping] = useState(false);
  if (typing) {
    return (
      <input
        autoFocus
        placeholder={t("New category")}
        onBlur={(ev) => { if (ev.target.value.trim()) setArtCategory(e.id, ev.target.value); setTyping(false); }}
        onKeyDown={(ev) => { if (ev.key === "Enter") (ev.target as HTMLInputElement).blur(); if (ev.key === "Escape") { ev.stopPropagation(); (ev.target as HTMLInputElement).value = ""; setTyping(false); } }}
      />
    );
  }
  // values are numbered, so no category's name can be taken for one of the other two choices
  return (
    <select className="art-cat" title={t("Category")} value={e.category ? String(categories.indexOf(e.category)) : "none"} onChange={(ev) => {
      const v = ev.target.value;
      if (v === "new") setTyping(true);
      else setArtCategory(e.id, v === "none" ? "" : categories[+v]);
    }}>
      <option value="none">{t("No category")}</option>
      {categories.map((c, i) => <option key={c} value={String(i)}>{c}</option>)}
      <option value="new">{t("New category…")}</option>
    </select>
  );
}

/** What the library shows: everything, the designs in no category, or one category. */
type Filter = { kind: "all" } | { kind: "none" } | { kind: "one"; name: string };

export function ArtLibrary() {
  const open = useStore((s) => s.artLibraryOpen);
  const selCount = useStore((s) => s.selection.length);
  const units = useStore((s) => s.units);
  const [entries, setEntries] = useState<ArtEntry[]>([]);
  const [q, setQ] = useState("");
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [category, setCategory] = useState("");
  const [picked, setPicked] = useState<Filter>({ kind: "all" });
  const [renamingCat, setRenamingCat] = useState(false);
  useEffect(() => {
    if (!open) return;
    artEntries().then((l) => setEntries([...l]));
    return onArt(() => artEntries().then((l) => setEntries([...l])));
  }, [open]);
  if (!open) return null;
  const close = () => setState({ artLibraryOpen: false });
  const cats = artCategories(entries), names = cats.map((c) => c.name);
  const loose = entries.filter((e) => !e.category).length;
  // a category that was emptied or removed, or the last loose design filed: back to everything
  const filter: Filter = (picked.kind === "one" && !names.includes(picked.name)) || (picked.kind === "none" && (!loose || !cats.length)) ? { kind: "all" } : picked;
  const one = filter.kind === "one" ? filter.name : null;
  const shown = searchArt(entries.filter((e) => (filter.kind === "all" ? true : e.category === (one ?? undefined))), q);
  const pick = (f: Filter) => {
    // what's saved next goes in the category being looked at
    setCategory(f.kind === "one" ? f.name : "");
    setRenamingCat(false);
    setPicked(f);
  };
  const save = () => {
    if (!name.trim()) return;
    const to = categoryFor(entries, category);
    saveSelectionToArt(name, category).then(() => {
      setName("");
      // show it where it went, unless everything is shown
      if (filter.kind !== "all") setPicked(to ? { kind: "one", name: to } : { kind: "none" });
    });
  };
  // beside the category showing: rename or remove it
  const catTools = one !== null && (renamingCat ? (
      <input
        autoFocus
        defaultValue={one}
        onBlur={(ev) => {
          const v = ev.target.value;
          setRenamingCat(false);
          if (!v.trim() || v === one) return;
          const to = categoryFor(entries.filter((e) => e.category !== one), v)!;
          renameArtCategory(one, v).then(() => pick({ kind: "one", name: to }));
        }}
        onKeyDown={(ev) => { if (ev.key === "Enter") (ev.target as HTMLInputElement).blur(); if (ev.key === "Escape") { (ev.target as HTMLInputElement).value = one; (ev.target as HTMLInputElement).blur(); ev.stopPropagation(); } }}
      />
    ) : (
      <span className="art-cat-do">
        <button className="link-btn" onClick={() => setRenamingCat(true)}>{t("rename")}</button>
        <button className="link-btn" title={t("Its designs stay in the library, in no category")} onClick={async () => { if (await ask(t("Remove the category “{name}”? Its designs stay in the library.", { name: one }), { title: t("Art Library"), kind: "warning" })) renameArtCategory(one, "").then(() => pick({ kind: "all" })); }}>{t("remove")}</button>
      </span>
    ));
  const chip = (f: Filter, label: string, count: number, on: boolean) => (
    <button className={`art-chip${on ? " on" : ""}`} aria-pressed={on} onClick={() => pick(f)}>{label} <span>{count}</span></button>
  );
  return (
    <div className="modal-back" onMouseDown={(ev) => ev.target === ev.currentTarget && close()}>
      <div className="modal art-dialog">
        <header>
          <h2>{t("Art Library")}</h2>
          <span className="muted-text">{t("Your reusable designs — shared by every project")}</span>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="art-body">
          <div className="row">
            <input className="grow" placeholder={selCount ? t("Name for the selection…") : t("Select objects in the design to save them here")} value={name} disabled={!selCount} onChange={(ev) => setName(ev.target.value)} onKeyDown={(ev) => ev.key === "Enter" && save()} />
            <input className="art-cat-new" list="art-cats" placeholder={t("Category (optional)")} title={t("Pick a category or type a new one")} value={category} disabled={!selCount} onChange={(ev) => setCategory(ev.target.value)} onKeyDown={(ev) => ev.key === "Enter" && save()} />
            <datalist id="art-cats">{names.map((n) => <option key={n} value={n} />)}</datalist>
            <button className="btn small primary" disabled={!selCount || !name.trim()} onClick={save}>{t("Save selection")}</button>
          </div>
          {cats.length > 0 && (
            <div className="art-cats">
              {chip({ kind: "all" }, t("All"), entries.length, filter.kind === "all")}
              {cats.map((c) => <Fragment key={c.name}>{chip({ kind: "one", name: c.name }, c.name, c.count, one === c.name)}{one === c.name && catTools}</Fragment>)}
              {loose > 0 && chip({ kind: "none" }, t("No category"), loose, filter.kind === "none")}
            </div>
          )}
          {entries.length > 6 && <input placeholder={t("Search {length} designs…", { length: String(entries.length) })} value={q} onChange={(ev) => setQ(ev.target.value)} />}
          {!entries.length ? (
            <div className="muted-text art-empty">{t("Nothing saved yet. Select a logo, jig, border or anything you reuse, give it a name above, and save it — it'll be here in every project, with its layer settings.")}</div>
          ) : (
            <div className="art-grid">
              {shown.map((e) => (
                <div key={e.id} className="art-card" title={t("{name} — {width} · click to add", { name: String(e.name), width: String(fmtSizeU(e.width, e.height, units)) })}>
                  <button className="art-thumb" onClick={() => { insertArt(e); close(); }}>
                    <Thumb e={e} />
                  </button>
                  {renaming === e.id ? (
                    <input
                      autoFocus
                      defaultValue={e.name}
                      onBlur={(ev) => { renameArt(e.id, ev.target.value); setRenaming(null); }}
                      onKeyDown={(ev) => { if (ev.key === "Enter") (ev.target as HTMLInputElement).blur(); if (ev.key === "Escape") setRenaming(null); }}
                    />
                  ) : (
                    <div className="art-name" onDoubleClick={() => setRenaming(e.id)}>{e.name}</div>
                  )}
                  <CategoryPick e={e} categories={names} />
                  <div className="art-meta">
                    {fmtSizeU(e.width, e.height, units)}
                    <button className="link-btn" title={t("Delete from the library")} onClick={async () => { if (await ask(t("Delete “{name}” from the art library?", { name: String(e.name) }), { title: t("Art Library"), kind: "warning" })) deleteArt(e.id); }}>{t("delete")}</button>
                  </div>
                </div>
              ))}
              {!shown.length && <div className="muted-text">{t("Nothing matches “")}{q}”.</div>}
            </div>
          )}
        </div>
        <footer>
          <span className="muted-text">{t("Click a design to add it · double-click a name to rename")}</span>
        </footer>
      </div>
    </div>
  );
}
