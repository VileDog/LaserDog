// Font picker: every font installed on the computer, searchable, each name
// shown in its own typeface, recently used fonts first.
import { t } from "../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getPrefs, setPrefs } from "../lib/prefs";
import { pickSans, setSansFont } from "../lib/fonts";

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

export function FontPicker({ value, onChange, disabled }: { value: string; onChange: (font: string) => void; disabled?: boolean }) {
  // the full list if it's already been read, else common fonts until it arrives
  const [fonts, setFonts] = useState<string[]>(() => loaded ?? FALLBACK);
  const [ready, setReady] = useState(!!loaded);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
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

  const pick = (f: string) => {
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
                setHi(n);
                list.current?.querySelector(`[data-i="${n}"]`)?.scrollIntoView({ block: "nearest" });
              }
              if (e.key === "Enter" && shown.all[hi]) pick(shown.all[hi]);
              if (e.key === "Escape") setOpen(false);
            }}
          />
          <div className="font-list" ref={list}>
            {shown.all.map((f, i) => (
              <FontRow key={f} i={i} f={f} on={f === value} hi={i === hi} sep={shown.recent.length > 0 && i === shown.recent.length} onPick={pick} />
            ))}
            {!shown.all.length && <div className="muted-text">{t("No font matches “")}{q}”.</div>}
          </div>
        </div>
      )}
    </div>
  );
}

function FontRow({ i, f, on, hi, sep, onPick }: { i: number; f: string; on: boolean; hi: boolean; sep: boolean; onPick: (f: string) => void }) {
  return (
    <>
      {sep && <div className="font-sep" />}
      <div data-i={i} className={`font-row${on ? " on" : ""}${hi ? " hi" : ""}`} style={{ fontFamily: `"${f}", sans-serif` }} onMouseDown={(e) => { e.preventDefault(); onPick(f); }} title={f}>
        {f}
      </div>
    </>
  );
}
