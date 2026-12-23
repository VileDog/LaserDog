// Tools ▸ Material Test…: the test is built on a page of its own while the window is open ("Material test"), so
// Frame and Start burn it as they burn any page, and closing the window takes the page away again: nothing is left
// in the design (the user, 2026-12-15). Add to Project puts a copy on the page the window was opened from.
import { t as tr } from "../i18n";
import { workArea } from "../workArea";
import { rectPath, translate, unionBox } from "../geom";
import { addPage, allPages, commit, getState, makeLayer, newId, removePage, setState, switchPage, toast } from "../store";
import { cutLayerSettings, PARAM_INFO, planTest, testName, type TestSpec } from "../materialTest";
import type { Item, Layer, TextSpec } from "../types";
import { getPrefs } from "../prefs";
import { sansFont } from "../fonts";
import { pickedUnits, speedUnitFor } from "../units";
import { textToPaths } from "./text";

/** The test page's name; a page by this name holding only test layers is one left from a window PiLight was closed
 *  with, and is used again. */
export const TEST_PAGE = "Material test";

/** Where the test goes: the middle of the work area, or with its lower-left corner (labels included) at a position,
 *  mm from the work area's lower-left corner with Y up, as the rulers and the Position toolbar count (the user,
 *  2026-12-15, in place of "at the laser head"). */
export type TestPlace = { at: "center" } | { at: "position"; x: number; y: number };

/** The test's squares and labels (one layer per square, so each burns with its own settings; the labels on one
 *  layer) and the cut round them, grouped, not yet moved to their place. `first` numbers the new layers after those already there. */
export async function buildTest(spec: TestSpec, first: number): Promise<{ layers: Layer[]; items: Item[] }> {
  const m = getState().machine;
  const galvo = m?.motion === "galvo";
  // the card's values in the units a layer's Speed and Interval show, to copy the best square's across as they are
  const { units } = getState(), prefs = getPrefs(), usual = speedUnitFor(units, prefs);
  const plan = planTest(spec, pickedUnits("mm/s", prefs.fieldUnits["layer.speed"], units, usual).su, pickedUnits("mm", prefs.fieldUnits["layer.interval"], units, usual).u);
  const layers: Layer[] = [];
  const items: Item[] = [];
  const gid = newId("g");
  for (const c of plan.cells) {
    const l = makeLayer(first + layers.length, { ...c.settings, name: c.name });
    layers.push(l);
    items.push({ kind: "vector", id: newId(), layerId: l.id, name: c.name, paths: [rectPath(c.x, c.y, spec.cell, spec.cell)], groupId: gid });
  }
  if (plan.labels.length) {
    const lab = makeLayer(first + layers.length, { name: `${testName(spec)} labels`, mode: "fill", speed: galvo ? 1000 : Math.max(spec.base.speed, 100), powerMax: 30, interval: galvo ? 0.03 : 0.1, airAssist: spec.air !== false, color: "#9aa3ad", ...(spec.source ? { laserSource: spec.source, frequencyKhz: spec.base.frequency } : {}),
      // the infrared source of a blue / infrared laser is the weak one: labels at 30 % may not show
      ...(spec.source === "ir" ? { powerMax: Math.max(80, spec.base.power) } : {}) });
    layers.push(lab);
    for (const t of plan.labels) {
      try {
        const ts: TextSpec = { content: t.text, font: sansFont(), size: spec.labelSize, bold: true, italic: false };
        items.push({ kind: "vector", id: newId(), layerId: lab.id, name: `Label ${t.text}`, paths: await textToPaths(ts, t.x, t.y), groupId: gid });
      } catch {
        /* a missing label isn't worth failing the test for */
      }
    }
  }
  // last, so nothing moves before it's engraved; round what's really there, as the labels' planned widths are a guess
  const box = spec.cut?.on ? unionBox(items) : null;
  if (box) {
    const l = makeLayer(first + layers.length, { ...cutLayerSettings(spec), name: `${testName(spec)}: cut out`, color: "#ff2d95" });
    const m = spec.cut!.margin;
    layers.push(l);
    items.push({ kind: "vector", id: newId(), layerId: l.id, name: "Cut out", paths: [rectPath(box.minX - m, box.minY - m, box.maxX - box.minX + 2 * m, box.maxY - box.minY + 2 * m)], groupId: gid });
  }
  return { layers, items };
}

/** The items moved so the whole test (labels too) is centered on the work area, or has its lower-left corner at the
 *  position given (counted from the lower left, Y up; the design's own Y runs down). */
export function placeTest(items: Item[], place: TestPlace): Item[] {
  const m = getState().machine;
  const box = unionBox(items);
  if (!box || !m) return items;
  const [dx, dy] = place.at === "position"
    ? [place.x - box.minX, workArea(m).h - place.y - box.maxY]
    : [workArea(m).w / 2 - (box.minX + box.maxX) / 2, workArea(m).h / 2 - (box.minY + box.maxY) / 2];
  return items.map((it) => translate(it, dx, dy));
}

/** The window's page: { mine, back } while it's open. */
export type TestPageRef = { mine: string; back: string; dirty: boolean };

const onlyTest = (layers: Layer[]) => layers.every((l) => l.name.includes(": ") || l.name.endsWith(" labels"));

/** Open the test's page (or one left over) and go to it; returns where to come back to. */
export function openTestPage(): TestPageRef {
  const s0 = getState();
  const dirty = s0.dirty;
  const left = allPages().find((p) => p.name === TEST_PAGE && onlyTest(p.doc.layers));
  const back = left && left.id === s0.pageId ? (s0.pages.find((p) => p.id !== left.id)?.id ?? s0.pageId) : s0.pageId;
  if (left) switchPage(left.id);
  else addPage(TEST_PAGE, { layers: [], items: [] });
  return { mine: getState().pageId, back, dirty };
}

let showSeq = 0;
/** Put the test on its page (replacing what was there), in its place. */
export async function showTest(ref: TestPageRef, spec: TestSpec, place: TestPlace) {
  const seq = ++showSeq;
  const { layers, items } = await buildTest(spec, 0);
  if (seq !== showSeq || getState().pageId !== ref.mine) return; // a newer one, or the page is gone
  commit({ ...getState().doc, layers, items: placeTest(items, place) }, { selection: [] });
}

/** Leave the test's page: back to the page the window was opened from, and the test page removed. */
export function closeTestPage(ref: TestPageRef | null) {
  showSeq++;
  if (!ref) return;
  if (getState().pages.some((p) => p.id === ref.back)) switchPage(ref.back);
  removePage(ref.mine);
  // the test page came and went: the project is as it was (unless Add to Project changes it after)
  if (!ref.dirty) setState({ dirty: false });
}

/** Add to Project: the test, placed as on its page, added to the page the window came from (and selected). */
export async function addTestToProject(ref: TestPageRef | null, spec: TestSpec, place: TestPlace) {
  closeTestPage(ref);
  const doc = getState().doc;
  const { layers, items } = await buildTest(spec, doc.layers.length);
  const placed = placeTest(items, place);
  commit({ ...getState().doc, layers: [...getState().doc.layers, ...layers], items: [...getState().doc.items, ...placed] }, { selection: placed.map((i) => i.id) });
  const r = PARAM_INFO[spec.rows.param].label.toLowerCase(), c = PARAM_INFO[spec.cols.param].label.toLowerCase();
  toast(tr("Added “{v}”, a {count}×{count2} test: rows = {r}, columns = {c}, one layer per square.", { v: String(testName(spec)), count: String(spec.rows.count), count2: String(spec.cols.count), r: String(r), c: String(c) }));
}
