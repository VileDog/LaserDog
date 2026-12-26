// Preferences ▸ Icons ▸ Customize icons…: every icon in PiLight, by group. Click one to replace it with an SVG
// file (it goes into the icon set in use; with PiLight's own icons, a new set "My icons" is made for it), or put
// PiLight's back. "Make editable copy" writes every icon, as drawn now, into a new set to edit in any drawing app.
import { open as openFile } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { setState, toast, useStore } from "../lib/store";
import { getPrefs, setPrefs } from "../lib/prefs";
import { applyIcons, currentSvgFile, iconSetNames, ICON_SPECS, loadIconSetNames, useIconState } from "../lib/iconSets";
import { MenuIcon } from "./MenuIcon";
import { t } from "../lib/i18n";

/** The groups, by the start of the icons' ids, in the order shown. */
const GROUPS: [string, string][] = [
  ["tools", t("Tools")],
  ["shape", t("Shapes")],
  ["file", t("File")],
  ["edit", t("Edit")],
  ["view", t("View")],
  ["arrange", t("Arrange")],
  ["array", t("Arrays")],
  ["text", t("Text")],
  ["size", t("Position and size")],
  ["page", t("Pages")],
  ["layer", t("Layers")],
  ["laser", t("Laser")],
  ["app", t("LaserDog")],
];

/** A set name not taken yet: "My icons", "My icons 2"… */
const unused = (base: string) => {
  const taken = new Set(iconSetNames().map((n) => n.toLowerCase()));
  for (let i = 1; ; i++) {
    const n = i === 1 ? base : `${base} ${i}`;
    if (!taken.has(n.toLowerCase())) return n;
  }
};

export function IconsDialog() {
  const open = useStore((s) => s.iconsOpen);
  const st = useIconState();
  if (!open) return null;
  const close = () => setState({ iconsOpen: false });
  const prefs = getPrefs();
  const set = prefs.iconSet;
  const ids = Object.keys(ICON_SPECS);
  const groups = GROUPS.map(([g, label]) => [label, ids.filter((id) => id.split(".")[0] === g).sort()] as const);
  const others = ids.filter((id) => !GROUPS.some(([g]) => id.split(".")[0] === g));
  if (others.length) groups.push([t("Other"), others.sort()]);

  /** Switch to a set (and read it again). */
  const use = async (name: string) => {
    const p = getPrefs();
    if (p.iconSet !== name) setPrefs({ ...p, iconSet: name });
    await loadIconSetNames();
    await applyIcons(name, p.iconWeight);
  };
  const replace = async (id: string) => {
    const f = await openFile({ multiple: false, filters: [{ name: "SVG", extensions: ["svg"] }] });
    if (typeof f !== "string") return;
    const name = set || unused(t("My icons"));
    try {
      await invoke("icon_set_write", { name, id, from: f });
      await use(name);
      if (!set) toast(t("Saved in a new icon set, “{name}”.", { name }));
    } catch (e) {
      toast(String(e), "error");
    }
  };
  const putBack = async (id: string) => {
    try {
      await invoke("icon_set_remove", { name: set, id });
      await use(set);
    } catch (e) {
      toast(String(e), "error");
    }
  };
  const copy = async () => {
    const name = unused(t("{name} (my copy)", { name: set || "LaserDog" }));
    try {
      for (const id of ids) {
        const svg = currentSvgFile(id);
        if (svg) await invoke("icon_set_write", { name, id, svg });
      }
      await use(name);
      invoke("icons_reveal", { name }).catch(() => {});
      toast(t("Wrote every icon to “{name}”: edit the SVG files, then press Reload in Preferences.", { name }));
    } catch (e) {
      toast(t("Couldn't write the copy: {error}", { error: String(e) }), "error");
    }
  };
  const own = (id: string) => !!st.icons[id];
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal icons-dialog" role="dialog" aria-label={t("Customize Icons")}>
        <header>
          <h2>{t("Customize Icons")}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="icons-intro muted-text">
          {set
            ? t("Icon set: {name}. Click an icon to replace it with an SVG file; icons the set leaves out are LaserDog's own.", { name: set })
            : t("LaserDog's own icons. Click one to replace it with an SVG file: it's kept in a new icon set, “My icons”.")}{" "}
          {t("Use currentColor in the file to follow the theme's text color.")}
        </div>
        <div className="icons-body">
          {groups.filter(([, list]) => list.length).map(([label, list]) => (
            <section key={label}>
              <h3>{label}</h3>
              <div className="icons-grid">
                {list.map((id) => (
                  <div key={id} className={`icons-cell ${own(id) ? "own" : ""}`}>
                    <button className="icons-pick" title={t("Replace {id} with an SVG file…", { id })} onClick={() => replace(id)}>
                      <MenuIcon id={id} size={24} />
                      <span>{id}</span>
                    </button>
                    {own(id) && (
                      <button className="icons-back" title={t("Put LaserDog's icon back")} aria-label={t("Put LaserDog's icon back")} onClick={() => putBack(id)}>↺</button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
        <footer>
          <button className="btn small" onClick={copy} title={t("Write every icon, as drawn now, into a new icon set: a folder of SVG files to edit in any drawing app")}>{t("Make editable copy")}</button>
          <button className="btn small" onClick={() => invoke("icons_reveal", { name: set || null }).catch((e) => toast(String(e), "error"))}>{t("Icons folder")}</button>
          <span style={{ flex: 1 }} />
          <button className="btn small primary" onClick={close}>{t("Done")}</button>
        </footer>
      </div>
    </div>
  );
}
