// Device Settings tabs. The dialog shows every tab whose `showFor` accepts the laser,
// in `order`. PiLight's own tabs register in MachineDialog.tsx; a laser's maker adds
// pages in two ways:
//  - a page described as data (`MakerPage`): sections of fields, shipped with the
//    laser's catalog entry (`CatalogModel.pages`) and later with its plug-in. No code;
//    PiLight draws it and saves the values with the laser (`Machine.makerSettings`).
//  - a page with its own code (`registerDeviceTab`), for what a list of fields can't do.
import type { ReactNode } from "react";
import type { Machine } from "./types";
import { LASER_CATALOG } from "./laserCatalog";

export interface DeviceTabProps {
  m: Machine;
  up: (p: Partial<Machine>) => void;
}

export interface DeviceTab {
  id: string;
  label: string;
  /** PiLight's own tabs use 10–90; manufacturers' pages come after */
  order: number;
  showFor: (m: Machine) => boolean;
  Page: (p: DeviceTabProps) => ReactNode;
}

const registered: DeviceTab[] = [];

/** Add a tab (replaces one with the same id). */
export function registerDeviceTab(t: DeviceTab) {
  const i = registered.findIndex((x) => x.id === t.id);
  if (i >= 0) registered[i] = t;
  else registered.push(t);
}

// ---- pages described as data

export interface MakerField {
  /** saved under this name (unique on the page) */
  key: string;
  label: string;
  kind: "number" | "text" | "toggle" | "choice" | "gcode";
  /** shown after a number ("mm", "%", "µs" …) */
  unit?: string;
  /** tooltip */
  hint?: string;
  min?: number;
  max?: number;
  step?: number;
  /** "choice": [value, label] */
  options?: [string, string][];
  default?: number | string | boolean;
  /** G-code sent with every job (drivers that send plain G-code: GRBL, xTool D-series and S1), at its start or its end
   *  (docs/PIDEV.md §11.6). `{…}` is worked out as in custom layer fields: `{value}` is this field's value, and
   *  the page's number, on / off (1 / 0) and number-valued choice fields go by their keys. A G-code field
   *  without `gcode` sends its own text; an on / off field sends `gcode` while on and `gcodeOff` while off. */
  send?: { at: "start" | "end"; gcode?: string; gcodeOff?: string };
}

export interface MakerSection {
  title: string;
  /** a line of plain text under the title */
  note?: string;
  /** 2 = the right-hand column */
  column?: 1 | 2;
  fields: MakerField[];
}

export interface MakerPage {
  /** saved under this name; keep it the same between versions */
  id: string;
  /** tab label */
  label: string;
  sections: MakerSection[];
}

const EMPTY: Record<MakerField["kind"], number | string | boolean> = { number: 0, text: "", toggle: false, choice: "", gcode: "" };

/** A field's value on this laser: what the user set, else the manufacturer's default. */
export function makerValue(m: Machine, page: string, f: MakerField): number | string | boolean {
  return m.makerSettings?.[page]?.[f.key] ?? f.default ?? (f.kind === "choice" ? f.options?.[0]?.[0] ?? "" : EMPTY[f.kind]);
}

/** What a page field sends with each job, ready for the G-code writer (Rust `PageSend`). */
export interface PageSend {
  /** "page.key", for the comment when a line can't be worked out */
  key: string;
  at: "start" | "end";
  gcode: string;
  values: Record<string, number>;
}

const asNumber = (v: number | string | boolean): number | undefined =>
  typeof v === "boolean" ? (v ? 1 : 0) : typeof v === "number" ? v : v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined;

/** The G-code a laser's manufacturer pages send with each job, with this laser's values. */
export function pageSendsFor(m: Machine, pages: MakerPage[] = makerPagesFor(m)): PageSend[] {
  const out: PageSend[] = [];
  for (const pg of pages) {
    const fields = pg.sections.flatMap((s) => s.fields);
    const values: Record<string, number> = {};
    for (const f of fields) {
      if (f.kind === "text" || f.kind === "gcode") continue;
      const n = asNumber(makerValue(m, pg.id, f));
      if (n !== undefined) values[f.key] = n;
    }
    for (const f of fields) {
      if (!f.send || (f.send.at !== "start" && f.send.at !== "end")) continue;
      const v = makerValue(m, pg.id, f);
      const gcode = f.kind === "gcode" && !f.send.gcode ? String(v) : f.kind === "toggle" && !v ? f.send.gcodeOff ?? "" : f.send.gcode ?? "";
      if (!gcode.trim()) continue;
      const n = asNumber(v);
      out.push({ key: `${pg.id}.${f.key}`, at: f.send.at, gcode, values: { ...values, ...(n !== undefined && f.kind !== "gcode" ? { value: n } : {}) } });
    }
  }
  return out;
}

/** The change that sets one field. */
export function setMakerValue(m: Machine, page: string, key: string, v: number | string | boolean): Partial<Machine> {
  return { makerSettings: { ...m.makerSettings, [page]: { ...m.makerSettings?.[page], [key]: v } } };
}

/** The manufacturer's pages for a laser added from the catalog (by maker and model). */
export function makerPagesFor(m: { maker?: string; model?: string } | null | undefined): MakerPage[] {
  if (!m?.maker || !m.model) return [];
  return LASER_CATALOG.find((c) => c.maker === m.maker)?.models.find((x) => x.model === m.model)?.pages ?? [];
}

/** Every tab for this laser, in order: registered ones, then the manufacturer's pages (`asTab` draws those). */
export function deviceTabsFor(m: Machine, asTab: (p: MakerPage, order: number) => DeviceTab): DeviceTab[] {
  const ids = new Set<string>();
  const out: DeviceTab[] = [];
  for (const t of [...registered.filter((t) => t.showFor(m)), ...makerPagesFor(m).map((p, i) => asTab(p, 100 + i))]) {
    if (ids.has(t.id)) continue;
    ids.add(t.id);
    out.push(t);
  }
  return out.sort((a, b) => a.order - b.order);
}
