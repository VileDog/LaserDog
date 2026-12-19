// The Virtual Laser's own window (it opens when simulating begins and on Start), titled with the laser shown. Each tab's simulated laser has
// a view of its own here, kept (burns and all) while another one is shown.
import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { t } from "../lib/i18n";
import { joinSimLink, type SimSource } from "../lib/simLink";
import { reloadPrefs, getPrefs } from "../lib/prefs";
import { applyTheme, prefTheme, loadCustomThemes } from "../lib/themes";
import { Sim3D } from "./Sim3D";

export function SimWindow() {
  const [view, setView] = useState<{ lasers: SimSource[]; shown: string | null }>({ lasers: [], shown: null });
  useEffect(() => {
    const leave = joinSimLink((lasers, shown) => setView({ lasers, shown }));
    // a theme picked in the main window's Preferences
    const onStorage = () => {
      reloadPrefs();
      loadCustomThemes().then(() => applyTheme(prefTheme(getPrefs()), getPrefs().bedShade));
    };
    window.addEventListener("storage", onStorage);
    return () => {
      leave();
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  // "Acmer S1 (virtual)" (the user, 2026-12-12); a laser added as a virtual one says so in its name
  const m = view.lasers.find((l) => l.tab === view.shown)?.machine;
  const title = m && (m.virtualLaser ? m.name : t("{laser} (virtual)", { laser: m.name }));
  useEffect(() => { if (title) getCurrentWindow().setTitle(title).catch(() => {}); }, [title]);
  return (
    <div className="sim-window">
      {view.lasers.map((l) => <Sim3D key={l.tab} src={l} shown={l.tab === view.shown} />)}
    </div>
  );
}
