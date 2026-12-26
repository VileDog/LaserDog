// Theme editor: change a theme's colors with color pickers and watch the
// whole window follow. Saving writes an ordinary theme file (docs/THEMES.md),
// so nobody has to touch JSON. It sits at the side without dimming the app.
import { t as tr } from "../lib/i18n";
import { PopSelect, Segmented } from "./fields";
import { UI_SCALES } from "../lib/uiScale";
import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { setState, toast, useStore } from "../lib/store";
import { getPrefs, setPrefs } from "../lib/prefs";
import {
  BUILTIN_THEMES, DEFAULT_THEME, THEME_VARS, allThemes, applyTheme, prefTheme, loadCustomThemes, previewTheme, resolveTheme, themeFileJson, type Theme,
} from "../lib/themes";

/** The colors, in the groups people think in. */
const GROUPS: [string, string[]][] = [
  [tr("Window"), ["bg", "panel", "panel-2", "line", "inset", "well"]],
  [tr("Text"), ["text", "muted", "console-text"]],
  [tr("Selected"), ["sel", "sel-line", "sel-text"]],
  [tr("Highlights"), ["accent", "accent-2", "star", "laser"]],
  [tr("Start / OK and Stop / errors"), ["go", "go-bg", "danger", "danger-bg", "on-strong"]],
  [tr("Design canvas"), ["canvas-bg", "bed", "grid", "grid-major", "canvas-ink"]],
  [tr("See-through layers"), ["overlay", "shadow", "scrim"]],
  [tr("LaserDog word mark"), ["brand-pi", "brand-light", "brand-outline"]],
];
const LABEL: Record<string, string> = {
  bg: tr("Background"), panel: tr("Panels & toolbars"), "panel-2": tr("Buttons & tabs"), line: tr("Borders"), inset: tr("Wells & lists"), well: tr("Picture areas"),
  text: tr("Text"), muted: tr("Labels & hints"), "console-text": tr("Console replies"),
  sel: tr("Fill"), "sel-line": tr("Border"), "sel-text": tr("Text on it"),
  accent: tr("Accent"), "accent-2": tr("Second accent"), star: tr("Favorite star"), laser: tr("Laser in previews"),
  go: tr("Go color"), "go-bg": tr("Start button"), danger: tr("Stop color"), "danger-bg": tr("Stop button"), "on-strong": tr("Text on those buttons"),
  "canvas-bg": tr("Around the work area"), bed: tr("Work area"), grid: tr("Grid"), "grid-major": tr("Major grid"), "canvas-ink": tr("Strong marks"),
  overlay: tr("Panels over the canvas"), shadow: tr("Shadows"), scrim: tr("Behind dialogs"),
  "brand-pi": tr("“Pi”"), "brand-light": tr("“Light”"), "brand-outline": tr("Outline round “Light”"),
};
// themes.ts loads before the language is read: its descriptions are translated here, and listed so `npm run i18n` finds them
const HINT = Object.fromEntries(THEME_VARS.map(([k, d]) => [k, tr(d)]));
void [
  tr("Window background, and the inside of text boxes and fields"),
  tr("Toolbars, side panels, dialogs and pop-ups"),
  tr("Raised controls on panels: buttons, the open tab, hovered rows"),
  tr("Borders and dividers"),
  tr("Recessed wells: the layer list, layer settings, console, dialog bodies"),
  tr("Picture areas inside dialogs (box maker preview, camera view)"),
  tr("Main text"),
  tr("Secondary text, labels and hints"),
  tr("Focus rings, hovered borders, links and highlights"),
  tr("Second highlight: warnings, changed values, machine origin"),
  tr("Laser-on color in previews"),
  tr("Success and Start: borders, ticks, connected dot"),
  tr("Fill of the Start button and done steps"),
  tr("Errors and Stop: borders and text"),
  tr("Fill of Stop / Delete buttons and error messages"),
  tr("Text on the go-bg and danger-bg fills"),
  tr("Favorite-material stars"),
  tr("Air assist on, in the layer list (kept apart from the green output dot)"),
  tr("Fill of selected things: the current tool, toolbar toggles, primary buttons"),
  tr("Border of selected things"),
  tr("Text and icons on the sel fill"),
  tr("Around the work area on the design canvas"),
  tr("The work area itself"),
  tr("Minor grid lines"),
  tr("Major grid lines and the work-area border"),
  tr("Strong marks on the canvas (selected nodes)"),
  tr("See-through panels over the canvas (coordinates, virtual laser help); use rgba()"),
  tr("Drop shadows under pop-ups and dialogs; use rgba()"),
  tr("Dimming behind a dialog; use rgba()"),
  tr("Replies from the machine in the console"),
  tr("The “Laser” of the LaserDog word mark"),
  tr("The “Dog” of the LaserDog word mark"),
  tr("Outline round “Light”: a width and color such as 0.7px #000, or 0 transparent"),
];

// ---------------------------------------------------------------- color helpers

let probe: CanvasRenderingContext2D | null = null;
/** Any CSS color → [#rrggbb, alpha 0–1] (via the browser's own parser). */
export function splitColor(v: string): [string, number] {
  probe ??= document.createElement("canvas").getContext("2d");
  if (!probe) return ["#000000", 1];
  probe.fillStyle = "#000000";
  probe.fillStyle = v;
  const c = String(probe.fillStyle);
  if (c.startsWith("#")) return [c, 1];
  const m = c.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
  if (!m) return ["#000000", 1];
  const hex = "#" + [m[1], m[2], m[3]].map((n) => Math.round(+n).toString(16).padStart(2, "0")).join("");
  return [hex, m[4] != null ? +m[4] : 1];
}
export function joinColor(hex: string, a: number): string {
  if (a >= 0.999) return hex;
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${Math.round(a * 100) / 100})`;
}
/** "0.7px #1c2226" → [0.7, "#1c2226"]; "0 transparent" → [0, …] */
function splitOutline(v: string): [number, string] {
  const m = v.trim().match(/^([\d.]+)(?:px)?\s+(.+)$/);
  return m ? [+m[1], m[2] === "transparent" ? "#000000" : m[2]] : [0, "#000000"];
}

// ---------------------------------------------------------------- the editor

export function ThemeEditor() {
  const openId = useStore((s) => s.themeEditor);
  const [draft, setDraft] = useState<Theme | null>(null);
  const [name, setName] = useState("");
  const [dirty, setDirty] = useState(false);

  // start from the theme being edited (a built-in one is edited as a new copy)
  useEffect(() => {
    if (!openId) return;
    const t = resolveTheme(openId);
    setDraft({ ...t, colors: { ...t.colors } });
    setName(t.source ? t.name : `${t.name} (my version)`);
    setDirty(false);
  }, [openId]);
  // the whole window shows the draft as you edit
  useEffect(() => { if (draft && openId) previewTheme(draft); }, [draft, openId]);

  const editingFile = draft?.source ?? null;
  const taken = useMemo(() => allThemes().filter((t) => t.source !== editingFile).map((t) => t.name.toLowerCase()), [editingFile, openId]);
  if (!openId || !draft) return null;

  const set = (k: string, v: string) => { setDraft({ ...draft, colors: { ...draft.colors, [k]: v } }); setDirty(true); };
  const close = () => { applyTheme(prefTheme(getPrefs()), getPrefs().bedShade); setState({ themeEditor: null }); };
  const cancel = async () => {
    if (dirty && !(await ask(tr("Throw away your changes to the theme?"), { title: tr("Theme editor"), kind: "warning" }))) return;
    close();
  };
  const nameClash = taken.includes(name.trim().toLowerCase());
  const save = async () => {
    const n = name.trim();
    if (!n || nameClash) return;
    const file = editingFile && editingFile.replace(/\.json$/i, "") === draft.name ? editingFile : `${n}.json`;
    try {
      // a renamed file: write the new one, then remove the old
      const path = await invoke<string>("themes_save", { file, json: themeFileJson({ ...draft, name: n }, n) });
      const saved = path.split(/[\\/]/).pop()!;
      if (editingFile && editingFile !== saved) await invoke("themes_delete", { file: editingFile }).catch(() => {});
      await loadCustomThemes();
      const id = `custom:${saved}`;
      const next = { ...getPrefs(), theme: id };
      setPrefs(next);
      applyTheme(prefTheme(next), next.bedShade);
      setState({ themeEditor: null });
      toast(tr("Saved the theme “{n}”.", { n: String(n) }));
    } catch (e) {
      toast(tr("Couldn't save the theme: {e}", { e: String(e) }), "error");
    }
  };
  const remove = async () => {
    if (!editingFile || !(await ask(tr("Delete the theme “{name}”?", { name: String(draft.name) }), { title: tr("Delete theme"), kind: "warning" }))) return;
    await invoke("themes_delete", { file: editingFile }).catch((e) => toast(String(e), "error"));
    await loadCustomThemes();
    if (getPrefs().theme === `custom:${editingFile}`) setPrefs({ ...getPrefs(), theme: DEFAULT_THEME });
    close();
  };
  const startFrom = (id: string) => {
    const t = BUILTIN_THEMES.find((b) => b.id === id);
    if (!t) return;
    setDraft({ ...draft, dark: t.dark, colors: { ...t.colors } });
    setDirty(true);
  };

  return (
    <div className="theme-editor" onKeyDown={(e) => e.key === "Escape" && cancel()}>
      <header>
        <h2>{tr("Theme editor")}</h2>
        <button className="icon-btn" title={tr("Close without saving")} onClick={cancel}>✕</button>
      </header>
      <div className="te-body">
        <section className="te-top">
          <label className="field">
            <span className="field-label">{tr("Name")}</span>
            <input value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} />
          </label>
          {nameClash && <div className="warning">{tr("There's already a theme called “")}{name.trim()}”.</div>}
          <div className="row">
            <div className="segmented te-mode">
              <button className={!draft.dark ? "on" : ""} onClick={() => { setDraft({ ...draft, dark: false }); setDirty(true); }} title={tr("Text boxes, scroll bars and menus drawn light")}>{tr("Light")}</button>
              <button className={draft.dark ? "on" : ""} onClick={() => { setDraft({ ...draft, dark: true }); setDirty(true); }} title={tr("Text boxes, scroll bars and menus drawn dark")}>{tr("Dark")}</button>
            </div>
            <span className="spacer" />
            <PopSelect className="auto" value="" placeholder={tr("Start again from…")} onChange={startFrom} hint={tr("Replace every color with a built-in theme's, then adjust")} options={BUILTIN_THEMES.map((t) => ({ value: t.id, label: t.name }))} />
          </div>
          <div className="field">
            <span className="field-label">{tr("Text and interface size")}</span>
            <Segmented<string> value={String(draft.size ?? 100)} onChange={(v) => { setDraft({ ...draft, size: v === "100" ? undefined : Number(v) }); setDirty(true); }} options={UI_SCALES.map((n) => [String(n), `${n}%`])} />
          </div>
          <div className="muted-text">{tr("The whole window shows your changes as you make them.")}</div>
        </section>
        {GROUPS.map(([title, keys]) => (
          <section key={title}>
            <h3>{title}</h3>
            {keys.map((k) => (
              <ColorRow key={k} k={k} value={draft.colors[k] ?? ""} onChange={(v) => set(k, v)} />
            ))}
          </section>
        ))}
      </div>
      <footer>
        {editingFile && <button className="btn danger" onClick={remove}>{tr("Delete")}</button>}
        <span className="spacer" />
        <button className="btn" onClick={cancel}>{tr("Cancel")}</button>
        <button className="btn primary" disabled={!name.trim() || nameClash} onClick={save}>{tr("Save theme")}</button>
      </footer>
    </div>
  );
}

function ColorRow({ k, value, onChange }: { k: string; value: string; onChange: (v: string) => void }) {
  if (k === "brand-outline") {
    const [w, c] = splitOutline(value);
    const [hex] = splitColor(c);
    return (
      <div className="te-row" title={HINT[k]}>
        <span className="te-label">{LABEL[k]}</span>
        <input type="range" min={0} max={2} step={0.1} value={w} onChange={(e) => { const nw = +e.target.value; onChange(nw ? `${nw}px ${hex}` : "0 transparent"); }} />
        <span className="te-val">{w ? tr("{w} px", { w: String(w) }) : "none"}</span>
        <input type="color" value={hex} disabled={!w} onChange={(e) => onChange(`${w}px ${e.target.value}`)} />
      </div>
    );
  }
  const [hex, a] = splitColor(value);
  const seeThrough = k === "overlay" || k === "shadow" || k === "scrim";
  return (
    <div className="te-row" title={HINT[k]}>
      <span className="te-label">{LABEL[k] ?? k}</span>
      {seeThrough && (
        <>
          <input type="range" min={0} max={1} step={0.01} value={a} onChange={(e) => onChange(joinColor(hex, +e.target.value))} title={tr("How solid it is")} />
          <span className="te-val">{Math.round(a * 100)}%</span>
        </>
      )}
      <input type="color" value={hex} onChange={(e) => onChange(joinColor(e.target.value, a))} />
      <input className="te-hex mono" value={value} spellCheck={false} onChange={(e) => onChange(e.target.value)} title={tr("Or type any CSS color")} />
    </div>
  );
}
