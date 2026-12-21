// Which laser-specific layer fields a laser shows, and each field's range (docs/PIDEV.md §5): its driver's fields
// for its kind and motion, then its device file's changes (hide / show / ranges), then the laser's own settings
// (no power control, a Z axis, the galvo's frequency range and top speed as set in Device Settings). The layer pane
// asks this instead of checking controllers, and jobs are held to these ranges before they're sent.
import { t } from "../i18n";
import { capsFor } from "../caps";
import { LASER_CATALOG, type CatalogModel } from "../laserCatalog";
import type { CustomField, Layer, Machine } from "../types";
import { customFieldsOf } from "./load";
import { LASER_FIELDS, driverFields, driverOf, type DriverDescriptor } from "./drivers";

export interface FieldRange {
  min?: number;
  max?: number;
  step?: number;
  default?: number;
  hint?: string;
}

export interface LayerFields {
  /** the field shows for this laser */
  has(key: string): boolean;
  /** its range: the driver's limits, narrowed by the device and the laser's settings */
  range(key: string): FieldRange;
  /** the source's settings (frequency, Q-pulse) sit with Speed */
  sourceFirst: boolean;
  /** the laser's own fields (GRBL devices), shown after the standard ones */
  custom: CustomField[];
  driver?: DriverDescriptor;
}

type Fields = { hide?: string[]; show?: string[]; ranges?: Record<string, FieldRange>; custom?: { key: string }[] };

/** The catalog model a laser was set up from, if it came from a device file. */
export function deviceModelOf(m: Pick<Machine, "device" | "maker" | "model"> | null | undefined): CatalogModel | undefined {
  if (!m) return undefined;
  const all = LASER_CATALOG.flatMap((c) => c.models.map((x) => ({ maker: c.maker, x })));
  if (m.device) {
    const hit = all.find(({ x }) => x.device?.id === m.device!.id && (x.device.variant ?? "") === (m.device!.variant ?? ""));
    if (hit) return hit.x;
  }
  // lasers added before they remembered their device: by manufacturer and model
  return all.find(({ maker, x }) => !!x.device && maker === m.maker && x.model === m.model)?.x;
}

const narrow = (a: FieldRange, b: FieldRange | undefined): FieldRange => {
  if (!b) return a;
  const out: FieldRange = { ...a, ...b };
  if (a.min !== undefined && b.min !== undefined) out.min = Math.max(a.min, b.min);
  if (a.max !== undefined && b.max !== undefined) out.max = Math.min(a.max, b.max);
  return out;
};

/** The layer fields of a laser (none: no laser chosen). */
export function layerFieldsFor(m: Machine | null | undefined): LayerFields {
  const d = driverOf(m);
  const lf: Fields = (deviceModelOf(m)?.device?.layerFields as Fields) ?? {};
  const listed = driverFields(d, m?.kind, m?.motion);
  for (const k of lf.show ?? []) listed.add(k);
  for (const f of lf.custom ?? []) listed.add(f.key);
  // (a galvo whose Z PiLight can't move during a job doesn't show fields that would do nothing)
  if (m?.zAxis && capsFor(m).jobZ) ["zOffset", "zStep"].forEach((k) => listed.add(k));
  // a BSL card that picks between two sources: each layer says which
  if (d?.id === "bsl" && (m?.galvo?.sourceOutput ?? -1) >= 0) listed.add("laserSource");
  const hidden = new Set(lf.hide ?? []);
  if (m?.fixedPower) hidden.add("power");
  // mirrors need no run-up: PiLight gives galvos none, whatever their controller (crates/core/src/plan.rs)
  if (m?.motion === "galvo") hidden.add("overscan");
  const galvo = m?.motion === "galvo" && driverOf(m)?.galvoCard ? m.galvo : undefined;
  // the scan head's own limits; a G-code galvo's controller has its own (WeCreat Lumos)
  const xg = m?.motion === "galvo" && !driverOf(m)?.caps?.gcodeJobs ? m.galvo : undefined;
  return {
    has: (k) => !hidden.has(k) && (!LASER_FIELDS.includes(k) || listed.has(k)),
    range: (k) => {
      let r = narrow(d?.layerFields.limits[k] ?? {}, lf.ranges?.[k]);
      // the galvo's own values, as set in Device Settings (a device's ranges arrive there when the laser is added)
      if (k === "speed" && xg?.maxSpeed) r = { ...r, max: r.max !== undefined ? Math.min(r.max, xg.maxSpeed) : xg.maxSpeed };
      if (k === "frequency" && galvo?.maxFreqKhz) r = { ...r, min: galvo.minFreqKhz || r.min, max: galvo.maxFreqKhz };
      return r;
    },
    sourceFirst: !!d?.layerFields.sourceFirst,
    custom: (m?.customFields ?? customFieldsOf(lf) ?? []).filter((f) => !hidden.has(f.key)),
    driver: d,
  };
}

/** Layer values and the fields they belong to (the pane's names). */
const VALUES: [keyof Layer, string, string][] = [
  ["speed", "speed", t("Speed")],
  ["powerMax", "power", t("Power")],
  ["powerMin", "power", t("Min power")],
  ["outlinePower", "power", t("Outline power")],
  ["outlineSpeed", "speed", t("Outline speed")],
  ["frequencyKhz", "frequency", t("Frequency")],
  ["pulseNs", "qPulse", t("Q-pulse")],
  ["passes", "passes", t("Passes")],
];

/** Layers with every value held to its field's range for this laser, and what was changed ("Layer 2: Power 120 → 100"). */
export function heldToRanges<L extends Layer>(layers: L[], m: Machine | null | undefined): { layers: L[]; held: string[] } {
  if (!m) return { layers, held: [] };
  const f = layerFieldsFor(m);
  const held: string[] = [];
  const out = layers.map((l) => {
    let changed: Partial<Layer> | null = null;
    for (const [key, field, label] of VALUES) {
      const v = l[key];
      if (typeof v !== "number" || !f.has(field)) continue;
      const r = f.range(field);
      const c = Math.min(r.max ?? Infinity, Math.max(r.min ?? -Infinity, v));
      if (c !== v) {
        changed = { ...(changed ?? {}), [key]: c };
        if (l.enabled) held.push(`${l.name}: ${label} ${v} → ${c}`);
      }
    }
    // the laser's own fields
    for (const cf of f.custom) {
      const v = l.custom?.[cf.key];
      if (typeof v !== "number") continue;
      const c = cf.kind === "boolean" ? (v ? 1 : 0) : Math.min(cf.max ?? Infinity, Math.max(cf.min ?? -Infinity, v));
      if (c !== v) {
        changed = { ...(changed ?? {}), custom: { ...(changed?.custom ?? l.custom), [cf.key]: c } };
        if (l.enabled) held.push(`${l.name}: ${cf.label} ${v} → ${c}`);
      }
    }
    return changed ? { ...l, ...(changed as object) } : l;
  });
  return { layers: out, held };
}
