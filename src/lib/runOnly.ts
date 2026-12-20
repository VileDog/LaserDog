// "Selected only" in the Job pane (issue 88, the user 2026-12-19): Start, Frame, the preview and saved job files use only
// what's selected. With it on and nothing selected nothing runs, rather than everything. It's never saved: each tab
// starts with it off.
import type { AppState } from "./store";
import { withoutShownPaths } from "./pathText";
import { expandSubLayers } from "./subLayers";
import type { Doc, Item } from "./types";

type Choice = Pick<AppState, "selectedOnly" | "selection" | "materialTestOpen" | "calibrateOpen" | "laserTest">;

/** Whether jobs are only the selection now. The tests and calibrations that make their own design run all of it. */
export const runsSelected = (s: Choice) => s.selectedOnly && !s.materialTestOpen && !s.calibrateOpen && !s.laserTest;

/** Which part of the design a job is of: "" for all of it (the preview is made again when this changes). */
export function runKey(s: Choice): string {
  if (!runsSelected(s)) return "";
  let key = keys.get(s.selection);
  if (key === undefined) keys.set(s.selection, (key = `only:${[...s.selection].sort().join(",")}`));
  return key;
}
/** read on every change in PiLight, so each selection's is worked out once */
const keys = new WeakMap<string[], string>();

/** The design as the job takes it. What's left out goes along (`leftOut`), so a job started from the head or a user
 *  origin puts the selected shapes where the whole design would have (`plan::plan_holding`). */
export function runDoc(doc: Doc, s: Choice): Doc & { leftOut?: Item[] } {
  doc = withoutShownPaths(doc);
  if (!runsSelected(s)) return doc;
  const chosen = new Set(s.selection);
  const run = expandSubLayers({ ...doc, items: doc.items.filter((i) => chosen.has(i.id)) });
  const all = expandSubLayers(doc);
  const runs = new Set(run.items.map((i) => `${i.layerId} ${i.id}`));
  return { ...all, items: run.items, leftOut: all.items.filter((i) => !runs.has(`${i.layerId} ${i.id}`)) };
}
