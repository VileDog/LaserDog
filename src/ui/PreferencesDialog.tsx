// PiLight ▸ Preferences… (⌘,): how the editor behaves. Changes apply on OK.
import { useEffect, useState } from "react";
import { getState, setState, useStore } from "../lib/store";
import { DEFAULT_PREFS, getPrefs, setPrefs, previewGridColor, type Prefs } from "../lib/prefs";
import { setUnits } from "../lib/actions";
import { speedUnitFor, type SpeedUnit, type Units } from "../lib/units";
import { Num, Segmented, Toggle, PopSelect } from "./fields";
import { FontPicker } from "./FontPicker";
import { invoke } from "@tauri-apps/api/core";
import { allThemes, applyTheme, loadCustomThemes, prefTheme, resolveTheme, themeFileJson, themePair, themeProblems, useThemeSeq, BED_SHADES, type BedShade, type Theme } from "../lib/themes";
import { toast } from "../lib/store";
import { resetToolbars } from "../lib/toolbars";
import { resetLayout } from "../lib/dock";
import { applyMcpPrefs } from "../lib/mcp";
import { api, inTauri, type McpInfo } from "../lib/api";
import { applyIcons, iconSetNames, loadIconSetNames, useIconState } from "../lib/iconSets";
import { t, t as tr } from "../lib/i18n";
import type { WheelMode } from "../lib/wheel";
import { isMac } from "../lib/shortcuts";
import { playSound, SOUND_EVENTS, SOUND_FILE_TYPES, type SoundEvent } from "../lib/sounds";
import { open as openDialog } from "@tauri-apps/plugin-dialog";


/** The Preferences tabs, in order. */
const PREF_TABS = [
  ["general", t("General")],
  ["canvas", t("Workspace")],
  ["sounds", t("Sounds")],
] as const;
type PrefTab = (typeof PREF_TABS)[number][0];

function GridColorField({ color, change }: { color: string; change: (color: string) => void }) {
  return <div className="field">
    <label className="field-label">{t("Grid color")} <input type="color" value={color} onInput={(e) => change(e.currentTarget.value)} onChange={(e) => change(e.target.value)} /></label>
  </div>;
}

export function PreferencesDialog() {
  const open = useStore((s) => s.prefsOpen);
  // always opens on General (the user, 2026-12-07)
  const [tab, setTab] = useState<PrefTab>("general");
  const pickTab = (t: PrefTab) => setTab(t);
  const [p, setP] = useState<Prefs>(getPrefs());
  const [units, setU] = useState<Units>(getState().units);
  // start from the saved values each time it opens
  useEffect(() => {
    if (open) { setP(getPrefs()); setU(getState().units); setTab("general"); }
  }, [open]);
  if (!open) return null;
  const up = (patch: Partial<Prefs>) => setP({ ...p, ...patch });
  // themes preview live while the dialog is open; Cancel puts the saved one back
  const close = () => {
    previewGridColor(undefined);
    const saved = getPrefs();
    applyTheme(prefTheme(saved), saved.bedShade);
    applyIcons(saved.iconSet, saved.iconWeight);
    setState({ prefsOpen: false });
  };
  // icons preview live too
  const pickIcons = (patch: Partial<Prefs>) => { const next = { ...p, ...patch }; setP(next); applyIcons(next.iconSet, next.iconWeight); };
  const pickTheme = (patch: Partial<Prefs>) => {
    // a theme that names an icon set (and it's there) switches to it too
    const want = patch.theme ? resolveTheme(prefTheme({ ...p, ...patch })).icons : undefined;
    const next = { ...p, ...patch, ...(want && iconSetNames().includes(want) ? { iconSet: want } : {}) };
    setP(next);
    applyTheme(prefTheme(next), next.bedShade);
    if (next.iconSet !== p.iconSet) applyIcons(next.iconSet, next.iconWeight);
  };
  // the work area's color previews live, like a theme
  const pickShade = (bedShade: BedShade) => { setP({ ...p, bedShade }); applyTheme(prefTheme(p), bedShade); };
  /** Save and use these preferences. */
  const apply = (next: Prefs, nextUnits: Units, closeAfter: boolean) => {
    previewGridColor(undefined);
    const old = getPrefs();
    setPrefs(next);
    applyTheme(prefTheme(next), next.bedShade);
    applyIcons(next.iconSet, next.iconWeight);
    if (nextUnits !== getState().units) setUnits(nextUnits);
    // defaults that also make sense to apply straight away
    const now: Partial<ReturnType<typeof getState>> = { snapGrid: next.snapGridDefault, snapObjects: next.snapObjectsDefault };
    setState({ ...now, ...(closeAfter ? { prefsOpen: false } : {}) });
    if (next.mcpEnabled !== old.mcpEnabled || next.mcpAllowMotion !== old.mcpAllowMotion) {
      applyMcpPrefs().then((info) => {
        if (info?.error && next.mcpEnabled) toast(t("Assistant connection: {error}", { error: String(info.error) }), "error");
        else if (next.mcpEnabled !== old.mcpEnabled) toast(next.mcpEnabled ? t("Assistants can now work in LaserDog.") : t("Assistants are switched off."));
      });
    }
  };
  const ok = () => apply(p, units, true);
  /** Everything back to how PiLight came, straight away: preferences, units, theme, toolbars, panels, window size. */
  const resetAll = () => {
    const d = { ...DEFAULT_PREFS };
    setP(d);
    setU("mm");
    apply(d, "mm", false);
    resetToolbars();
    resetLayout();
    invoke("reset_main_window").catch(() => {});
    toast(t("Everything is back to how LaserDog came."));
  };
  return (
    // no dimming behind Preferences: the theme being tried shows its true colors, as it will after OK (#13)
    <div className="modal-back see-through" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal prefs-dialog">
        <header>
          <h2>{t("Preferences")}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="prefs-panel">
          <nav className="prefs-tabs">
            {PREF_TABS.map(([id, label]) => (
              <button key={id} className={tab === id ? "on" : ""} onClick={() => pickTab(id)}>{label}</button>
            ))}
          </nav>
          <div className="prefs-body" key={tab}>
            {tab === "general" && (
              <>
                <div className="prefs-col">
                  <ThemeSection p={p} onChange={pickTheme} onEdit={() => { ok(); setState({ themeEditor: resolveTheme(prefTheme(p)).id }); }} />
                  <IconsSection p={p} onChange={pickIcons} onCustomize={() => { ok(); setState({ iconsOpen: true }); }} />
                </div>
                <div className="prefs-col">
                  <section>
                    <h3>{t(t("Units"))}</h3>
                    <Segmented<Units> value={units} onChange={setU} options={[["mm", t("Millimeters")], ["in", t("Inches")]]} />
                    {/* all four with either length unit, and the picked one stays (the user, 2026-12-18) */}
                    <div className="field">
                      <span className="field-label">{t("Speed")}</span>
                      <Segmented<SpeedUnit>
                        value={speedUnitFor(units, p)}
                        onChange={(su) => up({ speedTime: su.endsWith("/min") ? "min" : "s", speedLen: su.startsWith("mm") ? "mm" : "in" })}
                        options={[
                          ["mm/s", "mm/s", t("Millimeters per second")], ["mm/min", "mm/min", t("Millimeters per minute")],
                          ["in/s", "in/s", t("Inches per second")], ["in/min", "in/min", t("Inches per minute")],
                        ]}
                      />
                    </div>
                  </section>
                  <section>
                    <h3>{t("Keyboard shortcuts")}</h3>
                    <Segmented<"pilight" | "lightburn">
                      value={p.lightburnKeys ? "lightburn" : "pilight"}
                      onChange={(v) => up({ lightburnKeys: v === "lightburn" })}
                      options={[["pilight", "LaserDog", t("V N B R E… pick the tools")], ["lightburn", "LightBurn", t("L R T B C E align; ⌘ / Ctrl + L R E T draw")]]}
                    />
                    <div className="muted-text">{t("LightBurn's keys for the commands LaserDog has; the laser keys stay the same. Your own keys: Tools ▸ Keyboard Shortcuts….")}</div>
                  </section>
                  <section>
                    <h3>{t("Mouse wheel")}</h3>
                    <Segmented<WheelMode>
                      value={p.wheelMode}
                      onChange={(wheelMode) => up({ wheelMode })}
                      options={[["auto", t("Automatic"), t("A mouse wheel zooms, a trackpad scrolls")], ["pan", t("Scroll pans"), t("Best for trackpads")], ["zoom", t("Scroll zooms"), t("Best for a mouse wheel")]]}
                    />
                    <div className="muted-text">{isMac ? t("⌘ + scroll does the other one. Pinching a trackpad always zooms.") : t("Ctrl + the mouse wheel scrolls up and down, Shift + the wheel sideways. Pinching a trackpad always zooms.")}</div>
                    <Toggle label={t("Invert the zoom direction")} value={p.invertWheelZoom} onChange={(invertWheelZoom) => up({ invertWheelZoom })} hint={t("Trackpad pinch-to-zoom isn't affected")} />
                  </section>
                </div>
                <div className="prefs-col">
                  <section>
                    <h3>{t("Saving")}</h3>
                    <Num label={t("Autosave every")} unit="min" value={p.autosaveMinutes} min={0} max={60} step={0.5} onChange={(autosaveMinutes) => up({ autosaveMinutes })} hint={t("Unsaved work is kept safe this often, and offered back if LaserDog closes unexpectedly. 0 turns it off.")} />
                  </section>
                  <section>
                    <h3>{t("When LaserDog opens")}</h3>
                    <Toggle label={t("Check for updates")} value={p.checkUpdatesOnStart} onChange={(checkUpdatesOnStart) => up({ checkUpdatesOnStart })} hint={t("If a newer LaserDog is out, it says so and asks before installing. Help ▸ Check for Updates any time.")} />
                    <Toggle label={t("Show Getting Started")} value={p.welcomeEveryLaunch} onChange={(welcomeEveryLaunch) => up({ welcomeEveryLaunch })} hint={t("It's always in Help ▸ Getting Started")} />
                  </section>
                  <AssistantSection p={p} up={up} />
                </div>
              </>
            )}
            {tab === "sounds" && <SoundsSection p={p} up={up} />}
            {tab === "canvas" && (
              <>
                <div className="prefs-col">
                  <section>
                    <h3>{t("Work area")}</h3>
                    <PopSelect label={t("Color")} value={p.bedShade} onChange={(v) => pickShade(v as BedShade)} hint={t("Only how the work area looks on screen. It stays when you change themes.")} options={([
                      ["theme", t("The theme's own")], ["white", t("White")], ["light", t("Light gray")], ["medium", t("Medium gray")], ["dark", t("Dark gray")],
                    ] as [BedShade, string][]).map(([value, label]) => ({ value, label, icon: <ShadeChip shade={value} theme={resolveTheme(prefTheme(p))} /> }))} />
                  </section>
                  <section>
                    <h3>{t("Grid & snapping")}</h3>
                    <Toggle label={t("Show the grid")} value={p.showGrid} onChange={(showGrid) => up({ showGrid })} />
                    <Toggle label={t("Custom grid color")} value={p.gridCustomColor} onChange={(gridCustomColor) => { up({ gridCustomColor }); previewGridColor(gridCustomColor ? p.gridColor : null); }} />
                    {p.gridCustomColor && <GridColorField color={p.gridColor} change={(gridColor) => { up({ gridColor }); previewGridColor(gridColor); }} />}
                    <Toggle label={t("Snap to the grid")} value={p.snapGridDefault} onChange={(snapGridDefault) => up({ snapGridDefault })} />
                    <Num label={t("Grid snap step (0 = automatic)")} unit="mm" value={p.snapStep} min={0} max={100} step={0.5} onChange={(snapStep) => up({ snapStep })} hint={t("Automatic: 1 mm, or 1/16 in when working in inches")} />
                    <Toggle label={t("Snap to objects (edges, centers, end points and midpoints)")} value={p.snapObjectsDefault} onChange={(snapObjectsDefault) => up({ snapObjectsDefault })} />
                    <div className="muted-text">{t("Hold Alt while dragging to skip snapping for that move.")}</div>
                    <hr />
                    <Num label={t("Rotation step (Shift)")} unit="°" value={p.rotationStep} min={0.1} max={180} step={1}
                      onChange={(rotationStep) => up({ rotationStep })} />
                  </section>
                </div>
                <div className="prefs-col">
                  <section>
                    <h3>{t("Drawing")}</h3>
                    <Toggle label={t("Switch to the Select tool after drawing a shape")} value={p.selectAfterDraw} onChange={(selectAfterDraw) => up({ selectAfterDraw })} hint={t("Off: the drawing tool stays on so you can draw several in a row")} />
                  </section>
                  <section>
                    <h3>{t("Box selection")}</h3>
                    <Segmented<"inside" | "touch" | "direction">
                      value={p.boxSelect}
                      onChange={(boxSelect) => up({ boxSelect })}
                      options={[
                        ["inside", t("Fully inside"), t("Dragging a box selects only what's wholly inside it")],
                        ["touch", t("Touching"), t("Dragging a box selects everything it touches")],
                        ["direction", t("By direction"), t("Drag left to right for what's wholly inside, right to left for everything it touches")],
                      ]}
                    />
                    <div className="muted-text">{t("A box that selects what it touches is drawn dashed.")}</div>
                  </section>
                  <section>
                    <h3>{t("New text")}</h3>
                    <div className="field">
                      <span className="field-label">{t("Default font")}</span>
                      <FontPicker value={p.textFont} onChange={(textFont) => up({ textFont })} />
                    </div>
                    <Num label={t("Default height")} unit="mm" value={p.textSize} min={0.5} max={500} step={1} onChange={(textSize) => up({ textSize })} />
                    <Toggle label={t("Bold")} value={p.textBold} onChange={(textBold) => up({ textBold })} />
                    <Toggle label={t("Italic")} value={p.textItalic} onChange={(textItalic) => up({ textItalic })} />
                  </section>
                </div>
                <div className="prefs-col">
                  <section>
                    <h3>{t("Imported images")}</h3>
                    <Num label={t("Resolution")} unit="dpi" value={p.imageDpi} min={10} max={5000} step={10} onChange={(imageDpi) => up({ imageDpi: Math.round(imageDpi) })} hint={t("Sets their starting size: 254 dpi makes each pixel 0.1 mm")} />
                    <Toggle label={t("Anchor new images from their center")} value={p.centerAnchorOnImport} onChange={(centerAnchorOnImport) => up({ centerAnchorOnImport })} hint={t("On: an imported image gets its own center anchor (Position & Size). Off: it starts at the bottom left. Other objects keep theirs.")} />
                    <Toggle label={t("Put each new image on its own layer")} value={p.imageOwnLayer} onChange={(imageOwnLayer) => up({ imageOwnLayer })} hint={t("On: every image you import or drop gets a new image layer, with its own settings. Off: it goes on the image layer in use, or the first one in the list.")} />
                    <Toggle label={t("Shrink large imports to fit the work area")} value={p.fitImports} onChange={(fitImports) => up({ fitImports })} hint={t("Pictures and drawings larger than the work area are scaled down to its size")} />
                    <Toggle label={t("Convert color images to grayscale")} value={p.grayImports} onChange={(grayImports) => up({ grayImports })} hint={t("Off: color images keep their colors on screen and in saved projects (from the next import or open). The laser always engraves them in gray.")} />
                    <Toggle label={t("Show images with adjustments")} value={p.showImageAdjustments} onChange={(showImageAdjustments) => up({ showImageAdjustments })} hint={t("On: shown as they'll engrave, with their image settings (brightness, contrast, dithering…) applied. Off: as imported. Only changes the view: the laser always uses the settings.")} />
                  </section>
                </div>
              </>
            )}
          </div>
        </div>
        <footer>
          <button className="btn" onClick={resetAll} title={t("Every preference, the toolbars, the panels and the window size back to how LaserDog came, straight away")}>{t("Reset to Defaults")}</button>
          <span className="spacer" />
          <button className="btn" onClick={close}>{t("Cancel")}</button>
          <button className="btn primary" onClick={ok}>{t("OK")}</button>
        </footer>
      </div>
    </div>
  );
}

/** Preferences ▸ Appearance: pick a theme; make and load your own. */
/** A theme in a chip: its panel color with the work area and the accent on it. */
function ThemeChip({ t }: { t: Theme }) {
  return (
    <span className="theme-chip" style={{ background: t.colors.panel, borderColor: t.colors.line }}>
      <i style={{ background: t.colors.bed, borderColor: t.colors["grid-major"] }} />
      <i style={{ background: t.colors.accent }} />
    </span>
  );
}

/** A work area color in a chip. */
function ShadeChip({ shade, theme }: { shade: BedShade; theme: Theme }) {
  const c = shade === "theme" ? theme.colors : BED_SHADES[shade];
  return <span className="theme-chip" style={{ background: c.bed, borderColor: c["grid-major"] }} />;
}

function ThemeSection({ p, onChange, onEdit }: { p: Prefs; onChange: (patch: Partial<Prefs>) => void; onEdit: () => void }) {
  useThemeSeq(); // the list changes when theme files are reloaded
  const themes = allThemes();
  const problems = themeProblems();
  const value = prefTheme(p);
  const copy = async () => {
    const t = resolveTheme(value);
    const base = t.name.replace(/\s*\(my copy\)$/i, "");
    try {
      const path = await invoke<string>("themes_save", { file: `${base} (my copy).json`, json: themeFileJson(t, `${base} (my copy)`) });
      await loadCustomThemes();
      onChange({ theme: `custom:${path.split(/[\\/]/).pop()}` });
      toast(tr("Saved a copy you can edit: {path}", { path }));
      invoke("themes_reveal").catch(() => {});
    } catch (e) {
      toast(tr("Couldn't save the copy: {e}", { e: String(e) }), "error");
    }
  };
  // one list in three branches: your own theme files, then the built-in light and dark ones
  // A–Z within each branch
  const branch = (group: string, list: typeof themes) =>
    [...list]
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }))
      .map((t) => ({ value: t.id, label: t.name, group, icon: <ThemeChip t={t} /> }));
  const options = [
    ...branch("Custom", themes.filter((t) => t.source)),
    ...branch("Light", themes.filter((t) => !t.source && !t.dark)),
    ...branch("Dark", themes.filter((t) => !t.source && t.dark)),
  ];
  const [l, d] = themePair(p.theme);
  return (
    <section>
      <h3>{t("Themes")}</h3>
      <PopSelect label={t("Theme")} value={p.theme} onChange={(theme) => onChange({ theme })} options={options} />
      <Toggle
        label={t("Match the system's light or dark mode")}
        value={p.themeSystem}
        onChange={(themeSystem) => onChange({ themeSystem })}
        hint={l !== d ? t("Uses this theme's light or dark version as your computer does (Moss ↔ Moss Dark)") : t("This theme has only one version, so it stays as it is")}
      />
      <div className="row theme-actions">
        <button className="btn small" onClick={copy} title={t("Write the theme in use to a file in your themes folder, ready to edit")}>{t("Make editable copy")}</button>
        <button className="btn small primary" onClick={onEdit} title={t("Change the colors and the text size of the theme in use (built-in themes are saved as your own copy). Saves your preferences first.")}>{t("Edit theme…")}</button>
        <button className="btn small" onClick={() => invoke("themes_reveal").catch((e) => toast(String(e), "error"))} title={t("Your theme files live here. They can be shared and edited by hand: see docs/THEMES.md.")}>{t("Themes folder")}</button>
        <button className="btn small" onClick={() => loadCustomThemes().then(() => applyTheme(value))} title={t("Read the theme files again after editing them")}>{t("Reload")}</button>
      </div>
      {problems.map((m) => <div key={m} className="warning">{m}</div>)}
    </section>
  );
}

/** Preferences ▸ General ▸ Icons: the icon set (a folder of SVG files) and the line weight of PiLight's own icons. */
function IconsSection({ p, onChange, onCustomize }: { p: Prefs; onChange: (patch: Partial<Prefs>) => void; onCustomize: () => void }) {
  const st = useIconState(); // the list changes when the folder is read again
  const sets = iconSetNames();
  const options = [
    { value: "", label: t("LaserDog") },
    ...sets.map((n) => ({ value: n, label: n })),
    ...(p.iconSet && !sets.includes(p.iconSet) ? [{ value: p.iconSet, label: t("{name} (missing)", { name: p.iconSet }), disabled: true }] : []),
  ];
  const reload = () => loadIconSetNames().then(() => applyIcons(p.iconSet, p.iconWeight));
  return (
    <section>
      <h3>{t("Icons")}</h3>
      <PopSelect label={t("Icon set")} value={p.iconSet} onChange={(iconSet) => onChange({ iconSet })} options={options}
        hint={t("A folder of SVG files in your icons folder. Icons a set leaves out are LaserDog's own.")} />
      <div className="field">
        <span className="field-label">{t("Line weight")}</span>
        <Segmented<Prefs["iconWeight"]>
          value={p.iconWeight}
          onChange={(iconWeight) => onChange({ iconWeight })}
          options={[["thin", t("Thin")], ["regular", t("Regular")], ["bold", t("Bold")]]}
        />
      </div>
      <div className="row theme-actions">
        <button className="btn small primary" onClick={onCustomize} title={t("Replace single icons with SVG files, or make a whole set to edit. Saves your preferences first.")}>{t("Customize icons…")}</button>
        <button className="btn small" onClick={() => invoke("icons_reveal", { name: p.iconSet || null }).catch((e) => toast(String(e), "error"))} title={t("Your icon sets live here, a folder for each")}>{t("Icons folder")}</button>
        <button className="btn small" onClick={reload} title={t("Read the icon files again after editing them")}>{t("Reload")}</button>
      </div>
      {st.problems.map((m) => <div key={m} className="warning">{m}</div>)}
    </section>
  );
}

/** Preferences ▸ Assistant: let AI assistants (Claude…) work in PiLight over MCP, and how to connect them. */
/** Preferences ▸ Sounds (PiLight#112): a sound for each of the laser's events, PiLight's tone or a file of the user's. */
function SoundsSection({ p, up }: { p: Prefs; up: (patch: Partial<Prefs>) => void }) {
  const label: Record<SoundEvent, string> = {
    connect: t("Laser connected"),
    start: t("Job started"),
    done: t("Job done"),
    pause: t("Job paused"),
    stop: t("Job stopped"),
    error: t("Error, alarm or connection lost"),
  };
  const pick = async (e: SoundEvent) => {
    const f = await openDialog({ multiple: false, filters: [{ name: t("Sound"), extensions: SOUND_FILE_TYPES }] });
    if (typeof f === "string") up({ soundFiles: { ...p.soundFiles, [e]: f } });
  };
  const own = (e: SoundEvent) => {
    const { [e]: _, ...rest } = p.soundFiles;
    up({ soundFiles: rest });
  };
  const fileName = (f: string) => f.split(/[\\/]/).pop() ?? f;
  return (
    <>
      <div className="prefs-col">
        <section>
          <h3>{t("Sounds")}</h3>
          <Toggle label={t("Play sounds for the laser")} value={p.soundsOn} onChange={(soundsOn) => up({ soundsOn })} hint={t("A short sound when the laser connects, a job starts, ends, pauses or stops, and when something goes wrong, so you don't have to watch the screen")} />
          <label className="field">
            <span className="field-label">{t("Volume")}</span>
            <input type="range" min={0} max={100} step={5} value={p.soundVolume} disabled={!p.soundsOn} onChange={(e) => up({ soundVolume: +e.target.value })} />
          </label>
        </section>
      </div>
      <div className="prefs-col">
        <section>
          <h3>{t("Play a sound when")}</h3>
          {SOUND_EVENTS.map((e) => (
            <div key={e} className="sound-row">
              <Toggle label={label[e]} value={p.soundEvents[e] !== false} onChange={(on) => up({ soundEvents: { ...p.soundEvents, [e]: on } })} />
              <div className="row">
                <button className="btn small" disabled={!p.soundsOn} title={t("Play it now")} onClick={() => playSound(p, e, { test: true, readFile: api.readB64 })}>▶</button>
                <button className="btn small" disabled={!p.soundsOn} onClick={() => pick(e)} title={t("Use a sound file of your own (WAV, MP3, OGG…)")}>{p.soundFiles[e] ? fileName(p.soundFiles[e]) : t("LaserDog's sound")}</button>
                {p.soundFiles[e] && <button className="btn small" disabled={!p.soundsOn} onClick={() => own(e)} title={t("Go back to LaserDog's own sound")}>✕</button>}
              </div>
            </div>
          ))}
        </section>
      </div>
    </>
  );
}

function AssistantSection({ p, up }: { p: Prefs; up: (patch: Partial<Prefs>) => void }) {
  const [info, setInfo] = useState<McpInfo | null>(null);
  // what's running now (the saved settings), for the status line
  useEffect(() => {
    if (!inTauri) return;
    const saved = getPrefs();
    api.mcpConfig(saved.mcpEnabled, saved.mcpAllowMotion).then(setInfo).catch(() => {});
  }, []);
  const saved = getPrefs().mcpEnabled;
  return (
    <section>
      <h3>{t("AI Assistant")}</h3>
      <Toggle
        label={t("Let AI assistants work in LaserDog")}
        value={p.mcpEnabled}
        onChange={(mcpEnabled) => up({ mcpEnabled })}
        hint={t("Claude and other assistants that speak MCP can read and edit the open design, set layers and prepare the job. They can never start the laser: only you can, with Start.")}
      />
      <Toggle
        label={t("AI assistants can move laser (laser will not fire)")}
        value={p.mcpAllowMotion}
        onChange={(mcpAllowMotion) => up({ mcpAllowMotion })}
        hint={t("Home, jog, frame and turn the rotary. Leave off if anyone might have their hands in the machine.")}
      />
      {p.mcpEnabled && (
        <div className="muted-text">
          {!saved ? t("Click OK to switch it on.") : info?.error ? t("Not running: {error}", { error: String(info.error) }) : info?.running ? t("Listening on this computer only (port {port}).", { port: String(info.port) }) : t("Starting…")}
        </div>
      )}
      {/* the setup text and Copy buttons are in the help, so turning this on doesn't make the tab scroll */}
      <button className="link-btn" onClick={() => setState({ prefsOpen: false, helpOpen: "assistant" })}>{t("How it works and how to connect…")}</button>
    </section>
  );
}
