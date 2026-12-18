// Art library: save the selection for reuse, browse with thumbnails, drop
// into the design.
import { t } from "../lib/i18n";
import { useEffect, useState } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { setState, useStore } from "../lib/store";
import { artEntries, deleteArt, insertArt, onArt, renameArt, saveSelectionToArt } from "../lib/actions";
import { searchArt, type ArtEntry } from "../lib/artLibrary";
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

export function ArtLibrary() {
  const open = useStore((s) => s.artLibraryOpen);
  const selCount = useStore((s) => s.selection.length);
  const units = useStore((s) => s.units);
  const [entries, setEntries] = useState<ArtEntry[]>([]);
  const [q, setQ] = useState("");
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    artEntries().then((l) => setEntries([...l]));
    return onArt(() => artEntries().then((l) => setEntries([...l])));
  }, [open]);
  if (!open) return null;
  const close = () => setState({ artLibraryOpen: false });
  const shown = searchArt(entries, q);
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
            <input className="grow" placeholder={selCount ? t("Name for the selection…") : t("Select objects in the design to save them here")} value={name} disabled={!selCount} onChange={(ev) => setName(ev.target.value)} onKeyDown={(ev) => ev.key === "Enter" && name.trim() && saveSelectionToArt(name).then(() => setName(""))} />
            <button className="btn small primary" disabled={!selCount || !name.trim()} onClick={() => saveSelectionToArt(name).then(() => setName(""))}>{t("Save selection")}</button>
          </div>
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
