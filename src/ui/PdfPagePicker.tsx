import { t } from "../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { placeVector, type VectorImport } from "../lib/actions";
import { getState, setState, toast, useStore } from "../lib/store";
import { fmtSizeU } from "../lib/units";

const getUnits = () => getState().units;

type PageState = { r?: VectorImport; error?: string };

/** Choose which pages of a multi-page PDF / AI file to import. */
export function PdfPagePicker() {
  const pick = useStore((s) => s.pdfPicker);
  const [pages, setPages] = useState<Record<number, PageState>>({});
  const [chosen, setChosen] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const run = useRef(0);

  // load pages one after another so thumbnails appear progressively
  useEffect(() => {
    if (!pick) return;
    const id = ++run.current;
    setPages({});
    setChosen([]);
    (async () => {
      for (let p = 1; p <= pick.count; p++) {
        if (run.current !== id) return;
        let st: PageState;
        try {
          st = { r: await api.importVector(pick.path, p) };
        } catch (e) {
          st = { error: String(e).replace(/^Error: /, "") };
        }
        if (run.current !== id) return;
        setPages((old) => ({ ...old, [p]: st }));
        if (p === 1 && st.r) setChosen([1]);
      }
    })();
    return () => {
      run.current++;
    };
  }, [pick?.path]);

  if (!pick) return null;
  const close = () => setState({ pdfPicker: null });
  const toggle = (p: number) => setChosen((c) => (c.includes(p) ? c.filter((x) => x !== p) : [...c, p].sort((a, b) => a - b)));
  const usable = Object.entries(pages).filter(([, v]) => v.r).map(([k]) => Number(k));
  const loaded = Object.keys(pages).length;

  const doImport = async () => {
    setBusy(true);
    try {
      const parts = [];
      for (const p of chosen) {
        const r = pages[p]?.r ?? (await api.importVector(pick.path, p));
        parts.push({ label: t("page {p}", { p: String(p) }), r });
      }
      placeVector(pick.name, parts.length === 1 ? [{ label: t("page {v}", { v: String(chosen[0]) }), r: parts[0].r }] : parts);
      close();
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal pdf-picker">
        <header>
          <h2>{pick.name}</h2>
          <span className="muted-text">{pick.count}{" "}{t("pages · pick the ones to import")}{loaded < pick.count ? (" " + t("· reading page {v}…", { v: String(loaded + 1) })) : ""}</span>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="page-grid">
          {Array.from({ length: pick.count }, (_, i) => i + 1).map((p) => {
            const st = pages[p];
            const on = chosen.includes(p);
            return (
              <button key={p} className={`page-card ${on ? "on" : ""} ${st?.error ? "empty" : ""}`} disabled={!st?.r} onClick={() => toggle(p)} title={st?.error}>
                <div className="thumb">{st?.r ? <Thumb r={st.r} /> : <span className="muted-text">{st ? t("no vectors") : "…"}</span>}</div>
                <div className="page-label">
                  <input type="checkbox" readOnly checked={on} disabled={!st?.r} />{" "}{t("Page")}{" "}{p}
                </div>
                {st?.r && (
                  <div className="muted-text">
                    {fmtSizeU(st.r.widthMm, st.r.heightMm, getUnits())} · {st.r.groups.reduce((n, g) => n + g[1].length, 0)}{" "}{t("shapes")}</div>
                )}
                {st?.error && <div className="muted-text">{t("Text or images only")}</div>}
              </button>
            );
          })}
        </div>
        <footer>
          <button className="link-btn" disabled={!usable.length} onClick={() => setChosen(usable.sort((a, b) => a - b))}>{t("Select all")}</button>
          <button className="link-btn" disabled={!chosen.length} onClick={() => setChosen([])}>{t("None")}</button>
          <span className="spacer" />
          <button className="btn" onClick={close}>{t("Cancel")}</button>
          <button className="btn primary" disabled={!chosen.length || busy} onClick={doImport}>
            {chosen.length > 1 ? t("Import {length} pages side by side", { length: String(chosen.length) }) : chosen.length ? t("Import page {v}", { v: String(chosen[0]) }) : t("Choose a page")}
          </button>
        </footer>
      </div>
    </div>
  );
}

function Thumb({ r }: { r: VectorImport }) {
  const w = Math.max(r.widthMm, 1), h = Math.max(r.heightMm, 1);
  const d = r.groups
    .flatMap((g) => g[1])
    .map((p) => p.pts.map((q, i) => `${i ? "L" : "M"}${q.x.toFixed(2)} ${q.y.toFixed(2)}`).join("") + (p.closed ? "Z" : ""))
    .join("");
  return (
    <svg viewBox={`${-w * 0.04} ${-h * 0.04} ${w * 1.08} ${h * 1.08}`} preserveAspectRatio="xMidYMid meet">
      <path d={d} fill="none" stroke="currentColor" strokeWidth={Math.max(w, h) / 220} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
