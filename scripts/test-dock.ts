// Checks the panels' layout (src/lib/dock.ts): moving them to a window of their own and back keeps how they're arranged,
// and is remembered; panels can be shown and closed meanwhile; a stored layout that's odd is put right.
// Run with `npm run test-dock` (bundled by esbuild, run by node).
const kept: Record<string, string> = {};
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => kept[k] ?? null,
  setItem: (k: string, v: string) => void (kept[k] = v),
  removeItem: (k: string) => void delete kept[k],
};
// an older version's layout: nothing about a window in it
kept["pilight.dock"] = JSON.stringify({ top: { tabs: ["layers"], active: "layers" }, bottom: { tabs: ["laser", "job"], active: "job" }, floating: [], split: 0.5, width: 400 });

const { closePane, dockPane, getLayout, dockWidth, openPanes, placeOf, resetLayout, setDetached, setTabsWidth, setWidth, showPane } = await import("../src/lib/dock");

let failed = 0;
let checks = 0;
function check(ok: unknown, what: string) {
  checks++;
  if (!ok) {
    failed++;
    console.error(`✗ ${what}`);
  }
}
const stored = () => JSON.parse(kept["pilight.dock"]);

check(getLayout().detached === false, "an older layout has its panels in the main window");
check(getLayout().width === 400 && getLayout().bottom.active === "job", "an older layout is kept");

const before = JSON.stringify({ ...getLayout(), detached: null });
setDetached(true);
check(getLayout().detached && stored().detached === true, "moved to their own window, and remembered");
check(JSON.stringify({ ...getLayout(), detached: null }) === before, "arranged as they were");

showPane("rotary");
check(placeOf(getLayout(), "rotary") && getLayout().detached, "a panel shown while they're in their own window goes there");
dockPane("job", "top", 0);
check(getLayout().top.tabs[0] === "job" && getLayout().detached, "tabs move between the groups there");
closePane("job");
check(!openPanes(getLayout()).includes("job") && getLayout().detached, "and close there");

setDetached(false);
check(!getLayout().detached && stored().detached === false, "put back, and remembered");
check(openPanes(getLayout()).includes("rotary") && !openPanes(getLayout()).includes("job"), "what changed in their own window stays");

setDetached(true);
resetLayout();
check(!getLayout().detached, "Reset Panel Layout puts them back in the main window");

// the dock is never narrower than its tabs need (the user, 2026-12-20)
setWidth(300);
check(dockWidth(getLayout()) === 300, "narrowed while the tabs fit");
setTabsWidth(395.2);
check(dockWidth(getLayout()) === 396, "a dock left too narrow widens to show its tabs");
setWidth(300);
check(getLayout().width === 396, "and can't be dragged narrower");
setTabsWidth(900);
check(dockWidth(getLayout()) === 560, "with too many tabs it stops at the widest");

// the Layers panel can't be closed, and one closed before comes back; panels reopen in their own group
resetLayout();
closePane("layers");
check(placeOf(getLayout(), "layers") === "top", "the Layers panel can't be closed");
const { sanitize } = await import("../src/lib/dock");
const old = sanitize({ top: { tabs: ["console"], active: "console" }, bottom: { tabs: ["laser"], active: "laser" }, floating: [] });
check(old.top.tabs[0] === "layers" && old.top.tabs.includes("console"), "a layout saved without it gets it back at the top");
closePane("console"); showPane("console");
check(placeOf(getLayout(), "console") === "top", "the Console reopens at the top");
closePane("job"); showPane("job");
check(placeOf(getLayout(), "job") === "bottom", "the Job panel reopens at the bottom");
showPane("printcut");
check(placeOf(getLayout(), "printcut") === "top" && getLayout().top.active === "printcut", "Print & Cut opens at the top");

console.log(failed ? `${failed} of ${checks} dock checks failed` : `${checks} dock checks passed`);
process.exit(failed ? 1 : 0);
