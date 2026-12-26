import { createRoot } from "react-dom/client";
import { lazy, Suspense } from "react";
// the Virtual Laser window's 3D view (three.js, ~0.5 MB) loads only in that window, not with the main one
const SimWindow = lazy(() => import("./ui/SimWindow").then((m) => ({ default: m.SimWindow })));
import { isSimWindow } from "./lib/simLink";
import "./styles.css";
import { getPrefs } from "./lib/prefs";
import { applyTheme, prefTheme, loadCustomThemes } from "./lib/themes";
import { followUiScale } from "./lib/uiScale";
import { loadLanguage } from "./lib/i18n";
import { applyIcons, loadIconSetNames } from "./lib/iconSets";

// macOS draws thin overlay scroll bars itself; Windows and Linux get PiLight's own (styles.css)
if (!/Mac/.test(navigator.platform)) document.documentElement.classList.add("custom-scrollbars");

if (isSimWindow()) followUiScale();
// colors before the first paint; custom theme files arrive a moment later
applyTheme(prefTheme(getPrefs()), getPrefs().bedShade);
loadCustomThemes().then(() => applyTheme(prefTheme(getPrefs()), getPrefs().bedShade));
// the icon set (Preferences ▸ Icons); the main window also sends it to the menus
if (!isSimWindow()) {
  applyIcons(getPrefs().iconSet, getPrefs().iconWeight);
  loadIconSetNames();
}

// the language is read before the interface loads (App is imported after it), so text made when a module loads is
// translated too; the Virtual Laser window leaves the menus to the main one
loadLanguage(getPrefs().language, !isSimWindow()).then(async () => {
  const { default: App } = await import("./App");
  // the Virtual Laser opens in a window of its own, running this same page in sim mode
  createRoot(document.getElementById("root")!).render(isSimWindow() ? <Suspense fallback={null}><SimWindow /></Suspense> : <App />);
});
