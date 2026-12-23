import { message } from "@tauri-apps/plugin-dialog";
import { checkContours, reviewLocations } from "../contourCheck";
import { t } from "../i18n";
import { getState, setState, toast } from "../store";
import type { Doc } from "../types";

/** Select one object at a time so the node editor can be used to repair it. */
export function goToContour(index: number, blockingOnly: boolean) {
  const locations = reviewLocations(getState().doc, blockingOnly);
  if (!locations.length) { setState({ contourReview: null }); return; }
  const at = ((index % locations.length) + locations.length) % locations.length;
  setState({ view: "design", tool: "node", inGroup: null, nodeSel: [], selection: [locations[at].itemId], contourReview: { index: at, blockingOnly } });
}

export function inspectContours() {
  if (!checkContours(getState().doc).length) return toast(t("No open or degenerate contours found on enabled layers."));
  if (!reviewLocations(getState().doc, false).length) return toast(t("Contours could not be located on the canvas."), "error");
  goToContour(0, false);
}

/** Stop output if a contour would be omitted by a Fill layer. */
export async function allowContourOutput(doc: Doc): Promise<boolean> {
  const issues = checkContours(doc).filter((i) => i.blocking);
  if (!issues.length) return true;
  const current = reviewLocations(getState().doc, true);
  const first = issues[0];
  const index = current.findIndex((p) => p.pathIndex === first.pathIndex && (p.itemId === first.itemId || first.itemId.startsWith(p.itemId + "~")));
  if (index >= 0) goToContour(index, true);
  await message(t("Output was cancelled because some contours cannot be used. Review the marked locations, then try again."), {
    title: t("Check contours"), kind: "warning",
  });
  return false;
}
