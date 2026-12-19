// Production runs: variable text (serials, dates, CSV rows) and the run counter.
import { t } from "../i18n";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { itemBox } from "../geom";
import { commit, getState, inTab, setState, toast } from "../store";
import { onJobEnd } from "../jobLog";
import { afterRun, type SeriesState } from "../series";
import { advance, defaultVars, hasTokens, parseCsv, type VarText } from "../variableText";
import type { Doc, Item, Path, VectorItem } from "../types";
import { cancelStart, seriesKey, startNextRun } from "./laser";
import { barcodePaths, keepAnchor, textToPaths } from "./text";

// ---------------------------------------------------------------- production runs

/** Wire the series runner to job ends (call once at startup). */
export function initSeries() {
  return onJobEnd((r) => {
    const s = getState();
    let next = afterRun(s.series, r === "unknown" || r === "running" ? "stopped" : r, s.seriesCfg, Date.now());
    // another page (or laser) since this run began: the rest of the series isn't for it
    if ((next.kind === "countdown" || next.kind === "waiting") && moved(next)) {
      setState({ series: { kind: "idle" } });
      toast(MOVED, "info");
      return;
    }
    setState({ series: next });
    if (s.series.kind === "running" && next.kind === "idle" && r !== "finished") toast(t("Series stopped after run {run} of {total}.", { run: String(s.series.run), total: String(s.series.total) }), "error");
    else if (s.series.kind === "running" && next.kind === "idle") toast(t("Series done: {total} runs.", { total: String(s.series.total) }));
    if (next.kind === "countdown") {
      // the next run starts in its own tab: at once if it's in front, else when it next comes to the front (starting
      // a job waits on things, which only the front tab can do)
      const tab = getState().tabId;
      const at = next.at;
      setTimeout(() => {
        if (getState().tabId !== tab) {
          if (inTab(tab, () => getState().series.kind === "countdown")) toast(t("A series' next run is waiting: it starts when you go to its tab."));
          return;
        }
        const c = getState().series;
        if (c.kind === "countdown" && c.at === at) startDue(c);
      }, Math.max(0, at - Date.now()));
    }
  });
}

const MOVED = t("The series ended: its next run was for another laser or page.");
const moved = (s: SeriesState & { key?: string }) => s.key !== undefined && s.key !== seriesKey();

/** A countdown has run out: start the next run, if the laser, connection and page are still the ones it's for. */
function startDue(c: SeriesState) {
  if (moved(c) || !getState().connected) {
    setState({ series: { kind: "idle" } });
    toast(MOVED, "info");
    return;
  }
  startNextRun();
}

/** A tab came to the front: a series' next run that came due while it was in the back starts now. */
export function resumeSeriesIfDue() {
  const c = getState().series;
  if (c.kind === "countdown" && c.at <= Date.now()) startDue(c);
}

/** Give up on the rest of a series (between runs). */
export function cancelSeries() {
  cancelStart();
  setState({ series: { kind: "idle" } });
}

// ---------------------------------------------------------------- variable text

const isVariable = (it: Item): it is VectorItem =>
  it.kind === "vector" && ((!!it.text && hasTokens(it.text.content)) || (!!it.barcode && hasTokens(it.barcode.data)));
export const hasVariableText = (doc: Doc = getState().doc) => doc.items.some(isVariable);

let refreshSeq = 0;
/**
 * Re-render every text item that uses tokens with the current values. The
 * text keeps its top-left corner where it was. No undo entry: this follows
 * the values, it isn't an edit.
 */
export async function refreshVariableText() {
  const seq = ++refreshSeq;
  const items = getState().doc.items.filter(isVariable);
  if (!items.length) return;
  const fresh = new Map<string, Path[]>();
  for (const it of items) {
    const b = itemBox(it);
    try {
      if (it.barcode) {
        fresh.set(it.id, await barcodePaths(it.barcode, b.minX, b.minY));
        continue;
      }
      fresh.set(it.id, keepAnchor(await textToPaths(it.text!, b.minX, b.minY), b, it.text!));
    } catch (e) {
      toast(String(e), "error");
    }
  }
  if (seq !== refreshSeq) return; // a newer refresh is on its way
  const doc = getState().doc;
  setState({ doc: { ...doc, items: doc.items.map((it) => (fresh.has(it.id) ? { ...(it as VectorItem), paths: fresh.get(it.id)! } : it)) }, dirty: true });
}

/** Change the serial number / CSV settings (undoable), then re-render. */
export async function setVars(patch: Partial<VarText>) {
  const doc = getState().doc;
  commit({ ...doc, vars: { ...(doc.vars ?? defaultVars()), ...patch } });
  // the App re-renders the text when doc.vars changes (also after undo / redo)
}

export async function loadCsv() {
  const path = await open({ filters: [{ name: "CSV / tab-separated", extensions: ["csv", "tsv", "txt"] }] });
  if (!path || Array.isArray(path)) return;
  try {
    const csv = parseCsv(await api.readText(path), path.split(/[\\/]/).pop() ?? "data.csv");
    if (!csv.rows.length) return toast(t("That file has a header row but no data rows."), "error");
    await setVars({ csv, row: 0 });
    toast(t("Loaded {length} rows · columns: {v}", { length: String(csv.rows.length), v: String(csv.headers.join(", ")) }));
  } catch (e) {
    toast(t("Could not read the CSV: {e}", { e: String(e) }), "error");
  }
}

/** After a job is sent: move to the next serial number / CSV row. */
export async function advanceVars() {
  const doc = getState().doc;
  if (!hasVariableText(doc)) return;
  const v = doc.vars ?? defaultVars();
  if (!v.autoAdvance) return;
  const next = advance(v);
  if (!next) return toast(t("That was the last CSV row — variable text stays on it."));
  setState({ doc: { ...doc, vars: next }, dirty: true });
}
