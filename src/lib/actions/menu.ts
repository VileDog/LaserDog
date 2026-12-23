// The native menus: what each menu id does; units switching.
import { clearRecent, recentFiles } from "../recent";
import { activeDoc } from "../panelsWindow";
import { open, save } from "@tauri-apps/plugin-dialog";
import { PANES, closePane, getLayout, placeOf, setDetached, showPane, type PaneId } from "../dock";
import { pickable, getState, redo, setState, toast, undo, type Tool } from "../store";
import { closeTabAsking, newLaserTab } from "../tabs";
import { isIn } from "../groups";
import { t } from "../i18n";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { align, booleanSelection, copySelection, cutSelection, deleteSelection, distribute, duplicateSelection, enterGroup, exitGroup, flip, groupSelection, pasteClipboard, rotateSelection, traceSelection } from "./arrange";
import { openLaserTest, openSetupChecklist, openHelp, reportIssue } from "./help";
import { importDialog, importLightBurnDialog } from "./importing";
import { openSimWindow } from "../simLink";
import { simulating } from "../connKinds";
import { connectOrOffer, simulateLaser, disconnectLaser, exportMachineFile, frameJob, home, materialTest, pauseResume, startJob, stopLaser } from "./laser";
import { exportArtworkSvg } from "./printAndCut";
import { chooseLanguage, newProject, openProject, openRecent, requestClose, saveProject } from "./project";
import { startTangentCircles } from "./tangent";
import { breakApart, cleanUp, combineSelection, convertToPath, maskImage, ungroupOrBreakApart } from "./shapes";
import { inspectContours } from "./contours";

// ---------------------------------------------------------------- units

/** Show lengths in mm or inches (documents stay in mm). Remembered between runs. */
export function setUnits(units: "mm" | "in") {
  setState({ units });
  try {
    localStorage.setItem("pilight.units", units);
  } catch {
    /* just won't be remembered */
  }
  toast(units === "in" ? t("Showing inches.") : t("Showing millimeters."));
}

// ---------------------------------------------------------------- menu

export const zoomBus = new Set<(cmd: "in" | "out" | "fit" | "sel" | "parked") => void>();

function inTextField() {
  const a = activeDoc().activeElement as HTMLElement | null;
  return !!a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable);
}

/** Run a command by its id: a menu or toolbar command, or "tool.<name>" to pick a drawing tool (keyboard shortcuts). */
export function runCommand(id: string) {
  if (id.startsWith("tool.")) return void setState({ tool: id.slice(5) as Tool });
  handleMenu(id);
}

export function handleMenu(id: string) {
  if (id.startsWith("lang.")) return void chooseLanguage(id.slice(5));
  if (id === "file.clearRecent") return clearRecent();
  if (id.startsWith("file.recent.")) {
    const path = recentFiles()[+id.slice(12)];
    return path ? void openRecent(path) : undefined;
  }
  const map: Record<string, () => unknown> = {
    "file.newTab": () => void newLaserTab(),
    "file.closeTab": () => void closeTabAsking(getState().tabId),
    // asks about unsaved work, as the red button does (App's onCloseRequested)
    // (the panels' own window: closing it puts them back)
    "app.closeWindow": () => (activeDoc() === document ? void getCurrentWindow().close() : setDetached(false)),
    "file.new": newProject,
    "file.open": openProject,
    "file.save": () => saveProject(false),
    "file.saveAs": () => saveProject(true),
    "file.import": importDialog,
    "file.importLb": importLightBurnDialog,
    "file.export": exportMachineFile,
    "app.quit": () => requestClose(),
    "file.exportSvg": exportArtworkSvg,
    "edit.undo": () => (inTextField() ? activeDoc().execCommand("undo") : undo()),
    "edit.redo": () => (inTextField() ? activeDoc().execCommand("redo") : redo()),
    "edit.duplicate": duplicateSelection,
    // (the Edit menu's own Cut / Copy / Paste are the OS's; these are for the context menu)
    "edit.cut": cutSelection,
    "edit.copy": copySelection,
    "edit.paste": pasteClipboard,
    "edit.delete": deleteSelection,
    "edit.selectAll": () => {
      if (inTextField()) return (activeDoc().activeElement as HTMLInputElement).select?.();
      // clicked into the console or the G-code view: select its text, as any app would
      const pane = (activeDoc().activeElement as HTMLElement | null)?.closest?.(".console, .gcode-text");
      if (pane) {
        const r = activeDoc().createRange();
        r.selectNodeContents(pane);
        const sel = activeDoc().getSelection();
        sel?.removeAllRanges();
        sel?.addRange(r);
        return;
      }
      const inside = getState().inGroup; // editing inside a group: what's in it
      setState({ selection: getState().doc.items.filter((i) => pickable(i) && (!inside || isIn(i, inside))).map((i) => i.id) });
    },
    "arrange.flipH": () => flip(true),
    "arrange.flipV": () => flip(false),
    "arrange.rotate90": () => rotateSelection(90),
    // LightBurn's . and , (no menu items)
    "arrange.rotateCW": () => rotateSelection(90),
    "arrange.rotateCCW": () => rotateSelection(-90),
    "arrange.rotate45CW": () => rotateSelection(45),
    "arrange.rotate45CCW": () => rotateSelection(-45),
    "tools.trace": traceSelection,
    "tools.union": () => booleanSelection("union"),
    "tools.subtract": () => booleanSelection("subtract"),
    "tools.intersect": () => booleanSelection("intersect"),
    "tools.exclude": () => booleanSelection("exclude"),
    "tools.offset": () =>
      getState().doc.items.some((i) => i.kind === "vector" && getState().selection.includes(i.id))
        ? setState({ offsetOpen: true })
        : toast(t("Select the shapes to offset first.")),
    "tools.shortcuts": () => setState({ shortcutsOpen: true }),
    "tools.tangent": startTangentCircles,
    "tools.array": () => (getState().selection.length ? setState({ view: "design", arrayAsk: "array" }) : toast(t("Select the objects to copy first."))),
    "arrange.group": groupSelection,
    "arrange.nest": () => (getState().doc.items.length ? setState({ view: "design", arrayAsk: "nest" }) : toast(t("Nothing to nest — add some parts first."))),
    "arrange.ungroup": ungroupOrBreakApart,
    "arrange.enterGroup": () => enterGroup(),
    "arrange.exitGroup": exitGroup,
    "arrange.distH": () => distribute(true),
    "arrange.distV": () => distribute(false),
    "tools.materialTest": materialTest,
    // calibrating burns on the laser: only while it's connected (a file-only laser, such as the Bambu R1, never is)
    "tools.calibrate": () => (getState().connected ? setState({ calibrateOpen: true }) : toast(t("Connect to the laser first, then calibrate it."), "info")), // as openCalibrate (ui/CalibrateDialog.tsx)
    "tools.boxMaker": () => setState({ boxMakerOpen: true }),
    "tools.barcode": () => setState({ barcodeOpen: true }),
    "tools.join": () => cleanUp("join"),
    "tools.checkContours": inspectContours,
    "tools.optimizeShapes": () => setState({ shapeOptimizeOpen: true }),
    "tools.mask": maskImage,
    "tools.artLibrary": () => setState({ artLibraryOpen: true }),
    "arrange.breakApart": breakApart,
    "arrange.combine": combineSelection,
    "arrange.toPath": convertToPath,
    "tools.dedupe": () => cleanUp("dedupe"),
    "tools.library": () => setState({ libraryOpen: true }),
    "laser.add": () => setState({ addLaserOpen: true }),
    "laser.connect": () => (getState().connected ? null : connectOrOffer()),
    "laser.disconnect": disconnectLaser,
    "laser.home": home,
    "laser.frame": () => frameJob(),
    "laser.start": startJob,
    "laser.pause": pauseResume,
    "laser.stop": stopLaser,
    "view.design": () => setState({ view: "design" }),
    "view.units": () => setUnits(getState().units === "mm" ? "in" : "mm"),
    // simulate this tab's laser, or bring back its window if it was closed
    "view.sim": () => {
      const s = getState();
      if (simulating(s)) return void openSimWindow().catch((e) => toast(String(e), "error"));
      if (!s.machine) return setState({ addLaserOpen: true });
      if (s.connected) return toast(t("{laser} is connected. Press Disconnect in the Laser panel first to simulate it.", { laser: s.machine.name }), "info");
      void simulateLaser();
    },
    "view.gcode": () => setState({ view: "gcode" }),
    "view.zoomIn": () => zoomBus.forEach((f) => f("in")),
    "view.zoomOut": () => zoomBus.forEach((f) => f("out")),
    "view.zoomFit": () => zoomBus.forEach((f) => f("fit")),
    "view.zoomSel": () => zoomBus.forEach((f) => f("sel")),
    "app.prefs": () => setState({ prefsOpen: true }),
    "app.about": () => setState({ aboutOpen: true }),
    "app.updates": () => setState({ updateOpen: true }),
    "app.settings": () => {
      const m = getState().machine;
      if (m) setState({ machineDraft: m });
    },
    "help.site": () => void openHelp(),
    "help.start": () => setState({ helpOpen: "start" }),
    "help.assistant": () => setState({ helpOpen: "assistant" }),
    "help.report": () => reportIssue("bug"),
    "help.connection": () => openLaserTest(),
    "help.setup": openSetupChecklist,
    "help.suggest": () => reportIssue("feature"),
    "help.feedback": () => setState({ helpOpen: "feedback" }),
    "help.virtualLaser": () => toast(t("Choose View ▸ Virtual Laser with any laser: its jobs burn in the Virtual Laser window. To test other software, run `npm run virtual-laser` and connect to TCP port 2323.")),
  };
  if (id.startsWith("arrange.align") || id === "arrange.centerBed") return align(id.split(".")[1]);
  // View ▸ Panels toggles: show a hidden pane, or close a shown one.
  if (id === "view.panel.window") return setDetached(!getLayout().detached);
  if (id.startsWith("view.panel.")) {
    const pane = id.slice("view.panel.".length) as PaneId;
    if (!(pane in PANES)) return; // a pane that's gone (an old menu): adding it would break the dock
    return placeOf(getLayout(), pane) ? closePane(pane) : showPane(pane);
  }
  map[id]?.();
}
