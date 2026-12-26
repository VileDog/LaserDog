// Font picker: every font installed on the computer, searchable, each name
// shown in its own typeface, recently used fonts first. Names come at once, typefaces as they load (lib/fontList.ts).
import { t } from "../lib/i18n";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getPrefs, setPrefs } from "../lib/prefs";
import { pickSans, setSansFont } from "../lib/fonts";
import { FONT_ROW, loadInTurn, rowsInView, scrollToRow } from "../lib/fontList";

const FALLBACK = ["Helvetica", "Arial", "Georgia", "Times New Roman", "Courier New", "Verdana"];
let cache: Promise<string[]> | null = null;
let loaded: string[] | null = null;
/** The installed fonts (asked for once, then shared). Never empty: common fonts if the list can't be read. */
export function systemFonts(): Promise<string[]> {
  cache ??= invoke<string[]>("system_fonts")
    .then((l) => (loaded = l.length ? l : FALLBACK))
    .catch(() => (loaded = FALLBACK))
    .then((l) => {
      const sans = pickSans(l);
      setSansFont(sans);
      // the default text font, when this computer has no Helvetica: show the font that's really used
      const pf = getPrefs();
      if (pf.textFont === "Helvetica" && !l.includes("Helvetica") && sans !== "Helvetica") setPrefs({ ...pf, textFont: sans });
      return l;
    });
  return cache;
}

const RECENT_KEY = "pilight.recentFonts";
function recentFonts(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
  } catch {
    return [];
  }
}
function noteRecent(f: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([f, ...recentFonts().filter((x) => x !== f)].slice(0, 8)));
  } catch {
    /* fine */
  }
}

export function FontPicker({ value, onChange, onTry, disabled }: {
  value: string;
  onChange: (font: string) => void;
  /** show the text in this font while choosing (the arrow keys, or pointing at one); null: as it was (PiLight#175) */
  onTry?: (font: string | null) => void;
  disabled?: boolean;
}) {
  // the full list if it's already been read, else common fonts until it arrives
  const [fonts, setFonts] = useState<string[]>(() => loaded ?? FALLBACK);
  const [ready, setReady] = useState(!!loaded);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 300 });
  useEffect(() => {
    let live = true;
    systemFonts().then((l) => { if (live) { setFonts(l); setReady(true); } });
    return () => { live = false; };
  }, []);
  // close when clicking elsewhere
  useEffect(() => {
    if (!open) return;
    const f = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", f);
    return () => document.removeEventListener("mousedown", f);
  }, [open]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const match = (f: string) => !needle || f.toLowerCase().includes(needle);
    // the current font is always listed, even if it isn't installed
    const all = value && !fonts.includes(value) ? [value, ...fonts] : fonts;
    const recent = needle ? [] : recentFonts().filter((f) => all.includes(f));
    const rest = all.filter((f) => match(f) && !recent.includes(f));
    return { recent, rest, all: [...recent, ...rest] };
  }, [fonts, q, open, value]);

  // a new search, or the full list arriving, starts at the top
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    el.scrollTop = 0;
    setView({ top: 0, height: el.clientHeight || 300 });
  }, [open, q, fonts]);
  const [from, to] = rowsInView(view.top, view.height, shown.all.length);
  const inView = shown.all.slice(from, to);
  const [, redraw] = useState(0);
  const missing = open ? inView.filter((f) => !faces.has(f)) : [];
  useEffect(
    () => loadInTurn(missing, loadFace, (batch) => { batch.forEach((f) => faces.add(f)); redraw((n) => n + 1); }),
    [open, inView.join("\n")],
  );

  // closed without picking one: the text goes back to its own font
  const tryRef = useRef(onTry);
  tryRef.current = onTry;
  const timer = useRef(0);
  useEffect(() => {
    if (!open) return;
    return () => { clearTimeout(timer.current); tryRef.current?.(null); };
  }, [open]);
  /** Row `n` marked, and the text shown in its font a moment later (not for each one run past). */
  const mark = (n: number) => {
    setHi(n);
    clearTimeout(timer.current);
    const f = shown.all[n];
    if (f) timer.current = window.setTimeout(() => tryRef.current?.(f), 120);
  };

  const pick = (f: string) => {
    clearTimeout(timer.current);
    onTry?.(null);
    noteRecent(f);
    onChange(f);
    setOpen(false);
    setQ("");
  };
  const installed = disabled || !ready || fonts.includes(value);

  return (
    <div className="font-picker" ref={box}>
      <button
        className="font-current"
        disabled={disabled}
        style={{ fontFamily: `"${value}", sans-serif` }}
        onClick={() => { setOpen(!open); setHi(0); }}
        title={disabled ? t("Select a piece of text to change its font") : installed ? value : t("{value} isn't installed on this computer — a fallback font is used", { value: String(value) })}
      >
        {value}{!installed && " ⚠"}
        <span className="caret">▾</span>
      </button>
      {open && !disabled && (
        <div className="font-pop">
          <input
            autoFocus
            placeholder={ready ? t("Search {length} fonts…", { length: String(fonts.length) }) : t("Search fonts… (reading the full list)")}
            value={q}
            onChange={(e) => { setQ(e.target.value); setHi(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const n = Math.max(0, Math.min(shown.all.length - 1, hi + (e.key === "ArrowDown" ? 1 : -1)));
                mark(n);
                const el = list.current;
                if (el) { el.scrollTop = scrollToRow(n, el.scrollTop, el.clientHeight); setView({ top: el.scrollTop, height: el.clientHeight }); }
              }
              if (e.key === "Enter" && shown.all[hi]) pick(shown.all[hi]);
              if (e.key === "Escape") setOpen(false);
            }}
          />
          <div className="font-list" ref={list} onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}>
            {shown.all.length > 0 && (
              <div style={{ height: shown.all.length * FONT_ROW, position: "relative" }}>
                {inView.map((f, k) => (
                  <FontRow key={f} i={from + k} f={f} face={faces.has(f)} on={f === value} hi={from + k === hi} sep={shown.recent.length > 0 && from + k === shown.recent.length} onPick={pick} onPoint={() => { if (onTry && from + k !== hi) mark(from + k); }} />
                ))}
              </div>
            )}
            {!shown.all.length && <div className="muted-text">{t("No font matches “")}{q}”.</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/** The fonts loaded so far: their names are shown in their own typeface. */
const faces = new Set<string>();
let pen: CanvasRenderingContext2D | null = null;
/** Load a font by measuring its name in it. */
function loadFace(f: string) {
  pen ??= document.createElement("canvas").getContext("2d");
  if (!pen) return;
  pen.font = `16px "${f}", sans-serif`;
  pen.measureText(f);
}

function FontRow({ i, f, face, on, hi, sep, onPick, onPoint }: { i: number; f: string; face: boolean; on: boolean; hi: boolean; sep: boolean; onPick: (f: string) => void; onPoint: () => void }) {
  return (
    <>
      {sep && <div className="font-sep" style={{ top: i * FONT_ROW }} />}
      <div onMouseMove={onPoint} className={`font-row${on ? " on" : ""}${hi ? " hi" : ""}`} style={{ top: i * FONT_ROW, height: FONT_ROW, lineHeight: `${FONT_ROW}px`, ...(face ? { fontFamily: `"${f}", sans-serif` } : {}) }} onMouseDown={(e) => { e.preventDefault(); onPick(f); }} title={f}>
        {f}
      </div>
    </>
  );
}
