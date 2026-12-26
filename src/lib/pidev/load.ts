// Laser device files (.pidev, docs/PIDEV.md): check one against the schema and its driver, then turn it into the
// catalog models Add Laser already uses (one per variant). A .pidev is a zip with device.json at its root; PiLight's
// own devices are the same layout unpacked, in devices/<id>/ (shipped.ts).
import schema from "./pidev.schema.json";
import { LASER_FIELDS, STANDARD_FIELDS, driverById, driverFields, driverOptions, type DriverDescriptor, type Limit } from "./drivers";
import { unzip } from "../lbvendor";
import type { CatalogModel } from "../laserCatalog";
import type { CustomField, Machine } from "../types";
import type { SharedMaterial } from "../sharedLasers";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

/** Reads a JSON file in the device's package by its path there; undefined if it isn't there. */
export type ReadJson = (path: string) => unknown;

/** A device as loaded: its device.json and a way to read the package's other files. */
export interface Device {
  json: Json;
  read: ReadJson;
  /** where it came from: "shipped" (in PiLight), or the file name it was imported from */
  source: string;
  /** a file in the package as it is (a picture); only packages read from a .pidev have it */
  raw?: (path: string) => Uint8Array | undefined;
}

/** The kinds of picture a device may have, by file extension. */
export const PICTURE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
const pictureType = (p: unknown) => (typeof p === "string" ? PICTURE_TYPES[p.split(".").pop()!.toLowerCase()] : undefined);

export interface Check {
  errors: string[];
  warnings: string[];
}

export const MAX_PACKAGE_BYTES = 32 * 1024 * 1024;
export const MAX_PACKAGE_FILES = 2000;

// ---------------------------------------------------------------- the schema (a small JSON Schema reader)

function schemaErrors(v: unknown, s: Json, at: string, out: string[]) {
  if (s.$ref) s = (schema as Json).$defs[String(s.$ref).split("/").pop()!];
  const type = s.type as string | undefined;
  const isObj = (x: unknown) => typeof x === "object" && x !== null && !Array.isArray(x);
  const typeOk =
    !type ||
    (type === "object" ? isObj(v) : type === "array" ? Array.isArray(v) : type === "integer" ? Number.isInteger(v) : type === "number" ? typeof v === "number" && Number.isFinite(v) : typeof v === type);
  if (!typeOk) {
    out.push(`${at || "device.json"} should be ${type === "integer" ? "a whole number" : type === "object" ? "an object ({…})" : type === "array" ? "a list ([…])" : `a ${type}`}`);
    return;
  }
  if (s.enum && !s.enum.includes(v)) out.push(`${at} should be one of ${s.enum.map((e: unknown) => JSON.stringify(e)).join(", ")}`);
  if (typeof v === "number") {
    if (s.minimum !== undefined && v < s.minimum) out.push(`${at} should be at least ${s.minimum}`);
    if (s.maximum !== undefined && v > s.maximum) out.push(`${at} should be at most ${s.maximum}`);
  }
  if (typeof v === "string") {
    if (s.minLength && v.length < s.minLength) out.push(`${at} is empty`);
    if (s.pattern && !new RegExp(s.pattern).test(v)) out.push(`${at} ("${v}") isn't in the right form`);
  }
  if (Array.isArray(v) && s.items) v.forEach((x, i) => schemaErrors(x, s.items, `${at}[${i}]`, out));
  if (isObj(v)) {
    const o = v as Record<string, unknown>;
    for (const k of s.required ?? []) if (o[k] === undefined) out.push(`${at ? at + "." : ""}${k} is missing`);
    for (const [k, x] of Object.entries(o)) {
      const sub = s.properties?.[k] ?? (typeof s.additionalProperties === "object" ? s.additionalProperties : null);
      if (sub && x !== undefined) schemaErrors(x, sub, at ? `${at}.${k}` : k, out);
    }
  }
}

// ---------------------------------------------------------------- G-code templates (§6.2)

/** Commands a GRBL device's templates may use: air, fans and accessory outputs, dwell, Z moves. */
const ALLOWED_GCODE = /^(M7|M8|M9|M62|M63|M64|M65|M106|M107|G4|G90|G91)$/;

/** Problems with a G-code template: `$` settings, firmware commands, or anything not on the allowed list. */
export function templateProblems(t: string): string[] {
  const out: string[] = [];
  for (const raw of t.split(/\r?\n/)) {
    const line = raw.replace(/\(.*?\)|;.*$/g, "").trim();
    if (!line) continue;
    if (line.includes("$")) { out.push(`"${raw.trim()}" changes the controller's settings ($ commands aren't allowed)`); continue; }
    const words = line.toUpperCase().replace(/\{[^}]*\}/g, "0").match(/[A-Z][-+0-9.]*/g) ?? [];
    const cmd = words[0]?.replace(/^([GM])0*(\d)/, "$1$2") ?? "";
    const zMove = /^G[01]$/.test(cmd) && words.slice(1).every((w) => /^[ZF]/.test(w));
    if (!ALLOWED_GCODE.test(cmd) && !zMove) out.push(`"${raw.trim()}" isn't allowed in a device's G-code (only air, fans, outputs, dwell and Z moves)`);
  }
  return out;
}

/** Values in a template (`{fan*2.55}`): numbers, the fields' keys, + − × ÷ and brackets. Returns the problem, or "". */
export function templateValueProblem(t: string, keys: string[]): string {
  for (const m of t.matchAll(/\{([^}]*)\}?/g)) {
    if (!m[0].endsWith("}")) return `"${t.trim()}" has a { without its }`;
    const toks = m[1].match(/\s*([0-9.]+|[A-Za-z_][A-Za-z0-9_]*|[-+*/()]|\S)/g)?.map((x) => x.trim()) ?? [];
    let i = 0;
    const bad = (why: string) => { throw new Error(`{${m[1]}}: ${why}`); };
    const unary = (): void => {
      const x = toks[i++];
      if (x === "-") return unary();
      if (x === "(") { sum(); if (toks[i++] !== ")") bad("a ( without its )"); return; }
      if (x === undefined) return bad("something missing");
      if (/^[0-9.]+$/.test(x)) { if (Number.isNaN(Number(x))) bad(`can't read ${x}`); return; }
      if (/^[A-Za-z_]/.test(x)) { if (!keys.includes(x)) bad(`there's no field "${x}"`); return; }
      bad(`can't read "${x}"`);
    };
    const product = () => { unary(); while (toks[i] === "*" || toks[i] === "/") { i++; unary(); } };
    const sum = () => { product(); while (toks[i] === "+" || toks[i] === "-") { i++; product(); } };
    try {
      sum();
      if (i < toks.length) bad(`can't read "${toks.slice(i).join("")}"`);
    } catch (e) {
      return (e as Error).message;
    }
  }
  return "";
}

const PAGE_KINDS = ["number", "text", "toggle", "choice", "gcode"];

/** Problems with a device's Device Settings pages (`settingsPages`, deviceTabs.ts `MakerPage`). */
export function pageProblems(pages: unknown): string[] {
  if (pages === undefined) return [];
  if (!Array.isArray(pages)) return ["settingsPages should be a list of pages"];
  const out: string[] = [];
  const ids = new Set<string>();
  pages.forEach((pg: Json, i) => {
    const at = `settingsPages ${pg?.label || pg?.id || i + 1}`;
    if (typeof pg?.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(pg.id)) out.push(`${at}: id should be lowercase letters, digits and -`);
    else if (ids.has(pg.id)) out.push(`${at}: two pages have the id "${pg.id}"`);
    else ids.add(pg.id);
    if (typeof pg?.label !== "string" || !pg.label.trim()) out.push(`${at}: it needs a label (the tab's name)`);
    if (!Array.isArray(pg?.sections) || !pg.sections.length) { out.push(`${at}: it has no sections`); return; }
    const keys = new Set<string>();
    for (const sec of pg.sections) {
      if (typeof sec?.title !== "string") out.push(`${at}: a section has no title`);
      if (sec?.column !== undefined && sec.column !== 1 && sec.column !== 2) out.push(`${at}: column should be 1 or 2`);
      for (const f of Array.isArray(sec?.fields) ? sec.fields : []) {
        const fa = `${at}, ${f?.label || f?.key}`;
        if (typeof f?.key !== "string" || !f.key) out.push(`${fa}: it needs a key`);
        else if (keys.has(f.key)) out.push(`${fa}: two fields on the page have the key "${f.key}"`);
        else keys.add(f.key);
        if (typeof f?.label !== "string" || !f.label) out.push(`${fa}: it needs a label`);
        if (!PAGE_KINDS.includes(f?.kind)) { out.push(`${fa}: kind should be one of ${PAGE_KINDS.join(", ")}`); continue; }
        if (f.kind === "choice" && (!Array.isArray(f.options) || !f.options.length || !f.options.every((o: Json) => Array.isArray(o) && o.length === 2 && typeof o[0] === "string")))
          out.push(`${fa}: a choice needs options, as [value, label] pairs`);
        if (f.kind === "number" && num(f.min) !== undefined && num(f.max) !== undefined && f.min > f.max) out.push(`${fa}: min is above max`);
        if (f.kind === "gcode" && typeof f.default === "string") for (const p of templateProblems(f.default)) out.push(`${fa}: ${p}`);
      }
    }
    // what fields send with each job (§11.6): G-code within the template rules, values the page has
    const fields: Json[] = pg.sections.flatMap((sec: Json) => (Array.isArray(sec?.fields) ? sec.fields : []));
    const numeric = (f: Json) => f?.kind === "number" || f?.kind === "toggle" || (f?.kind === "choice" && Array.isArray(f.options) && f.options.every((o: Json) => Array.isArray(o) && o[0] !== "" && Number.isFinite(Number(o[0]))));
    const keysHere = fields.filter(numeric).map((f) => f.key);
    for (const f of fields) {
      if (f?.send === undefined) continue;
      const fa = `${at}, ${f?.label || f?.key}`;
      const sd = f.send;
      if (typeof sd !== "object" || (sd.at !== "start" && sd.at !== "end")) { out.push(`${fa}: send.at should be "start" or "end"`); continue; }
      if (f.kind === "text") { out.push(`${fa}: a text field can't send G-code`); continue; }
      const own = f.kind === "gcode" && sd.gcode === undefined;
      if (!own && !(typeof sd.gcode === "string" && sd.gcode.trim()) && !(f.kind === "toggle" && typeof sd.gcodeOff === "string" && sd.gcodeOff.trim()))
        out.push(`${fa}: it sends nothing (send.gcode is empty)`);
      if (sd.gcodeOff !== undefined && f.kind !== "toggle") out.push(`${fa}: only an on / off field has send.gcodeOff`);
      const keys = [...keysHere, ...(numeric(f) ? ["value"] : [])];
      for (const t of [sd.gcode, sd.gcodeOff, own ? f.default : undefined]) {
        if (typeof t !== "string") continue;
        for (const p of own ? [] : templateProblems(t)) out.push(`${fa}: ${p}`);
        for (const line of t.split(/\r?\n/)) { const p = templateValueProblem(line, keys); if (p) out.push(`${fa}: ${p}`); }
      }
    }
  });
  return out;
}

/** Whether the device's driver sends jobs as plain G-code (GRBL, xTool D-series and S1), where page fields' G-code goes. */
function sendsGcode(j: Json): boolean {
  return ["grbl", "xtool-d", "xtool-s1"].includes(j?.driver?.id);
}

/** A device's custom layer fields as a laser keeps them (numbers; yes/no as 1 / 0). */
export function customFieldsOf(lf: Json): CustomField[] | undefined {
  if (!Array.isArray(lf?.custom) || !lf.custom.length) return undefined;
  return lf.custom.map((f: Json): CustomField => ({
    key: f.key, label: f.label, kind: f.kind === "boolean" ? "boolean" : "number",
    ...(f.unit ? { unit: f.unit } : {}), ...(num(f.min) !== undefined ? { min: f.min } : {}), ...(num(f.max) !== undefined ? { max: f.max } : {}),
    ...(num(f.step) !== undefined ? { step: f.step } : {}), ...(f.hint ? { hint: f.hint } : {}),
    default: typeof f.default === "boolean" ? (f.default ? 1 : 0) : num(f.default) ?? (f.kind === "boolean" ? 0 : f.min ?? 0),
    send: { ...(typeof f.send?.gcodeBefore === "string" ? { gcodeBefore: f.send.gcodeBefore } : {}), ...(typeof f.send?.gcodeAfter === "string" ? { gcodeAfter: f.send.gcodeAfter } : {}) },
  }));
}

// ---------------------------------------------------------------- variants

const SET_ROOTS = ["about", "verified", "laser", "driver", "connect", "layerFields", "corrections", "settingsPages", "macros"];
const isPlain = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

function merge(a: unknown, b: unknown): unknown {
  if (!isPlain(a) || !isPlain(b)) return structuredClone(b);
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = merge(a[k], v);
  return out;
}

/** device.json with one variant's changes applied (`set`: dotted paths; objects merge, anything else replaces). */
export function withVariant(json: Json, v: Json | null): Json {
  const out = structuredClone(json);
  delete out.variants;
  if (!v) return out;
  if (v.about !== undefined) out.about = v.about;
  if (v.verified !== undefined) out.verified = v.verified;
  for (const [path, value] of Object.entries(v.set ?? {})) {
    const keys = path.split(".");
    let o = out;
    for (const k of keys.slice(0, -1)) o = isPlain(o[k]) ? o[k] : (o[k] = {});
    const last = keys[keys.length - 1];
    o[last] = merge(o[last], value);
  }
  return out;
}

/** The versions a device describes: each variant, or the device itself when it has none. */
export function versionsOf(json: Json): { variant: Json | null; json: Json }[] {
  const vs: Json[] = Array.isArray(json.variants) ? json.variants : [];
  return vs.length ? vs.map((v) => ({ variant: v, json: withVariant(json, v) })) : [{ variant: null, json: withVariant(json, null) }];
}

// ---------------------------------------------------------------- checking

function checkVersion(j: Json, label: string, read: ReadJson, c: Check) {
  const at = label ? ` (${label})` : "";
  const d = driverById(j.driver?.id);
  if (!d) {
    c.errors.push(`This LaserDog has no "${j.driver?.id}" driver`);
    return;
  }
  if ((j.driver.minDriverVersion ?? 1) > d.version) c.errors.push(`It needs a newer LaserDog (its ${d.name} driver version ${j.driver.minDriverVersion})`);
  if (!d.kinds.includes(j.laser.kind)) c.errors.push(`The ${d.name} driver doesn't drive ${j.laser.kind} lasers${at}`);
  if (!d.motion.includes(j.laser.motion)) c.errors.push(`The ${d.name} driver doesn't drive ${j.laser.motion} lasers${at}`);
  const s: Record<string, unknown> = j.driver.settings ?? {};
  if (d.profiles) {
    if (typeof s.profile !== "string" || !d.profiles[s.profile]) c.errors.push(`driver.settings.profile should be one of ${Object.keys(d.profiles).join(", ")}${at}`);
  } else if (!d.baseByKind?.[j.laser.kind as keyof typeof d.baseByKind]) c.errors.push(`The ${d.name} driver has no starting profile for ${j.laser.kind} lasers${at}`);
  if (s.options !== undefined) {
    if (!d.options || !isPlain(s.options)) c.errors.push(`driver.settings.options: the ${d.name} driver has no options${at}`);
    else for (const [k, v] of Object.entries(s.options)) {
      const o = d.options[k];
      if (!o) c.errors.push(`driver.settings.options.${k} isn't a ${d.name} option (${Object.keys(d.options).join(", ")})${at}`);
      else if (typeof v !== "string" || !o.values.includes(v)) c.errors.push(`driver.settings.options.${k} should be one of ${o.values.join(", ")}${at}`);
    }
  }
  for (const [k, v] of Object.entries(s)) {
    if ((k === "profile" && d.profiles) || k === "options") continue;
    const spec = d.settings[k];
    if (!spec) { c.warnings.push(`driver.settings.${k} isn't a ${d.name} setting; it's ignored`); continue; }
    if (spec.type === "object" ? !isPlain(v) : typeof v !== spec.type) c.errors.push(`driver.settings.${k} should be a ${spec.type}${at}`);
    else if (typeof v === "number" && ((spec.min !== undefined && v < spec.min) || (spec.max !== undefined && v > spec.max)))
      c.errors.push(`driver.settings.${k} is ${v}, outside ${spec.min ?? "…"}–${spec.max ?? "…"}${at}`);
  }
  // the start / end of each job (driver.settings.gcode) take any G-code: the user, 2026-12-06 ("No g-code in those
  // boxes can do anything bad to the laser"); page fields and custom layer fields keep their limits below
  checkConnect(j.connect, d, c);
  for (const p of pageProblems(j.settingsPages)) c.errors.push(`${p}${at}`);
  if (JSON.stringify(j.settingsPages ?? []).includes('"send"') && !sendsGcode(j))
    c.warnings.push(`settingsPages${at}: fields send G-code, but this laser's driver doesn't run G-code jobs, so it's never sent`);
  checkFields(j.layerFields, d, c, at, j.laser);
  const lens = j.corrections?.lens;
  if ("camera" in d.settings && typeof s.camera === "string" && !isPlain(read(s.camera))) c.errors.push(`${s.camera} isn't in the package${at}`);
  for (const f of [lens?.cor, lens?.calibration]) if (typeof f === "string" && read(f) === undefined) c.errors.push(`${f} isn't in the package${at}`);
  if (lens?.cor && d.motion.every((m) => m !== "galvo")) c.warnings.push(`corrections.lens is for galvo lasers; the ${d.name} driver ignores it`);
}

function checkConnect(cn: Json, d: DriverDescriptor, c: Check) {
  if (!cn || typeof cn !== "object") return;
  const links = ["usb", "wifi", "ethernet", "file"].filter((l) => cn[l] !== undefined);
  for (const l of links) if (!d.links.includes(l as never)) c.errors.push(`The ${d.name} driver can't connect over ${l}`);
  if (cn.start && !links.includes(cn.start)) c.errors.push(`connect.start is "${cn.start}", but connect has no ${cn.start} link`);
  if (cn.grblBanner && d.id !== "grbl") c.warnings.push("connect.grblBanner is only used for GRBL lasers");
  if (cn.reportsAs && (!Array.isArray(cn.reportsAs) || cn.reportsAs.some((x: unknown) => typeof x !== "string" || !x.trim()))) c.errors.push("connect.reportsAs must be a list of model names");
}

function checkFields(lf: Json, d: DriverDescriptor, c: Check, at: string, laser: Json) {
  if (!lf || typeof lf !== "object") return;
  const custom: string[] = Array.isArray(lf.custom) ? lf.custom.map((f: Json) => f.key) : [];
  for (const k of lf.hide ?? []) if (!STANDARD_FIELDS.includes(k) && !custom.includes(k)) c.errors.push(`layerFields.hide: "${k}" isn't a layer field`);
  for (const k of lf.show ?? []) if (!d.layerFields.optional.includes(k)) c.errors.push(`layerFields.show: the ${d.name} driver has no optional "${k}" field`);
  const shown = new Set([
    ...STANDARD_FIELDS.filter((k) => !LASER_FIELDS.includes(k)),
    ...driverFields(d, laser?.kind, laser?.motion),
    ...(laser?.features?.zAxis ? ["zOffset", "zStep"] : []),
    ...(lf.show ?? []),
    ...custom,
  ]);
  for (const [k, r] of Object.entries((lf.ranges ?? {}) as Record<string, Json>)) {
    if (!shown.has(k)) { c.errors.push(`layerFields.ranges.${k}: the laser doesn't show a "${k}" field`); continue; }
    const lim: Limit = d.layerFields.limits[k] ?? {};
    if (r.min !== undefined && r.max !== undefined && r.min > r.max) c.errors.push(`layerFields.ranges.${k}: min is above max${at}`);
    if (lim.min !== undefined && r.min !== undefined && r.min < lim.min) c.errors.push(`layerFields.ranges.${k}.min ${r.min} is below the driver's ${lim.min}${at}`);
    if (lim.max !== undefined && r.max !== undefined && r.max > lim.max) c.errors.push(`layerFields.ranges.${k}.max ${r.max} is above the driver's ${lim.max}${at}`);
  }
  if (custom.length && d.id !== "grbl") c.errors.push(`layerFields.custom: the ${d.name} driver has no way to send new fields`);
  if (new Set(custom).size !== custom.length) c.errors.push("layerFields.custom: two fields have the same key");
  for (const f of lf.custom ?? []) {
    if (typeof f.key !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(f.key)) c.errors.push(`layerFields.custom: "${f.key}" can't be a key (letters, digits and _, starting with a letter)`);
    else if (STANDARD_FIELDS.includes(f.key)) c.errors.push(`layerFields.custom ${f.key}: that's a standard field's key`);
    if (f.kind !== "number" && f.kind !== "boolean") c.errors.push(`layerFields.custom ${f.key}: kind should be number or boolean`);
    if (num(f.min) !== undefined && num(f.max) !== undefined && f.min > f.max) c.errors.push(`layerFields.custom ${f.key}: min is above max`);
    if (!f.send?.gcodeBefore && !f.send?.gcodeAfter) c.warnings.push(`layerFields.custom ${f.key} sends nothing (no send.gcodeBefore or gcodeAfter)`);
    for (const t of [f.send?.gcodeBefore, f.send?.gcodeAfter]) if (typeof t === "string") {
      for (const p of templateProblems(t)) c.errors.push(`layerFields.custom ${f.key}: ${p}`);
      for (const line of t.split(/\r?\n/)) { const p = templateValueProblem(line, custom); if (p) c.errors.push(`layerFields.custom ${f.key}: ${p}`); }
    }
  }
}

/** Everything wrong with a device (errors refuse it), and things that are only ignored (warnings). */
export function checkDevice(dev: Pick<Device, "json" | "read" | "raw">): Check {
  const c: Check = { errors: [], warnings: [] };
  const j = dev.json;
  schemaErrors(j, schema, "", c.errors);
  if (c.errors.length) return c;
  if (j.image !== undefined) {
    if (!pictureType(j.image)) c.errors.push(`image should be a .png, .jpg or .webp file (it's ${j.image})`);
    else if (dev.raw && !safePath(j.image)) c.errors.push(`image ${j.image} is outside the package`);
    else if (dev.raw && !dev.raw(j.image)) c.errors.push(`${j.image} isn't in the package`);
    else if ((dev.raw?.(j.image)?.length ?? 0) > MAX_PICTURE) c.errors.push(`${j.image} is over ${MAX_PICTURE / 1e6} MB`);
  }
  const vs: Json[] = j.variants ?? [];
  const ids = vs.map((v) => v.id);
  if (new Set(ids).size !== ids.length) c.errors.push("Two variants have the same id");
  if (vs.filter((v) => v.default).length > 1) c.errors.push("More than one variant is the default");
  for (const v of vs) for (const p of Object.keys(v.set ?? {})) if (!SET_ROOTS.includes(p.split(".")[0])) c.errors.push(`Variant ${v.id}: "${p}" can't be changed by a variant`);
  const sets = j.materials?.sets ?? {};
  for (const v of vs) if (v.materials && !sets[v.materials]) c.errors.push(`Variant ${v.id}: there's no materials set "${v.materials}"`);
  for (const [name, set] of Object.entries(sets as Record<string, Json>))
    for (const [w, f] of Object.entries(set.byWatts as Record<string, string>)) {
      if (!Number.isFinite(Number(w))) c.errors.push(`materials.sets.${name}: "${w}" isn't a power in watts`);
      if (!Array.isArray(dev.read(f))) c.errors.push(`${f} isn't in the package, or isn't a list of material settings`);
    }
  for (const { variant, json } of versionsOf(j)) {
    const before = c.errors.length;
    schemaErrors(json, schema, "", c.errors);
    if (c.errors.length === before) checkVersion(json, variant?.label ?? "", dev.read, c);
  }
  c.errors = [...new Set(c.errors)];
  c.warnings = [...new Set(c.warnings)];
  return c;
}

// ---------------------------------------------------------------- reading a package

const safePath = (p: string) => !p.startsWith("/") && !p.startsWith("\\") && !/^[a-zA-Z]:/.test(p) && !p.split(/[\\/]/).includes("..");

/** A .pidev file (a zip). Throws a readable error if it isn't one, or is too big; check it with `checkDevice`. */
export async function readPidev(bytes: Uint8Array, source: string): Promise<Device> {
  if (bytes.length > MAX_PACKAGE_BYTES) throw new Error("That laser device file is over 32 MB.");
  let files: Map<string, Uint8Array>;
  try {
    files = await unzip(bytes);
  } catch {
    throw new Error("That isn't a laser device file (.pidev is a zip with device.json inside).");
  }
  if (files.size > MAX_PACKAGE_FILES) throw new Error("That laser device file holds over 2,000 files.");
  for (const name of files.keys()) {
    if (!safePath(name)) throw new Error(`That laser device file has a file outside it (${name}).`);
    if (/\.(zip|pidev)$/i.test(name)) throw new Error("A laser device file can't hold another zip.");
  }
  const text = (p: string) => {
    const b = files.get(p.replace(/^\.\//, ""));
    return b ? new TextDecoder().decode(b) : undefined;
  };
  const dj = text("device.json");
  if (dj === undefined) throw new Error("That laser device file has no device.json at its top.");
  let json: Json;
  try {
    json = JSON.parse(dj);
  } catch (e) {
    throw new Error(`Its device.json isn't valid JSON (${(e as Error).message}).`);
  }
  const raw = (p: string) => (safePath(p) ? files.get(p.replace(/^\.\//, "")) : undefined);
  const cache = new Map<string, unknown>();
  const read: ReadJson = (p) => {
    if (!safePath(p)) return undefined;
    if (!cache.has(p)) {
      const t = text(p);
      let v: unknown;
      try { v = t === undefined ? undefined : JSON.parse(t); } catch { v = undefined; }
      cache.set(p, v);
    }
    return cache.get(p);
  };
  return { json, read, source, raw };
}

// ---------------------------------------------------------------- into the catalog

/** What a catalog model remembers about the device it came from. */
export interface DeviceRef {
  id: string;
  version: string;
  /** "shipped", or the file it was imported from */
  source: string;
  variant?: string;
  connect?: Json;
  layerFields?: Json;
}

const num = (x: unknown) => (typeof x === "number" ? x : undefined);

const MAX_PICTURE = 2_000_000;
const pictures = new WeakMap<Device, Map<string, string>>();
/** A device's picture as a data URL (for Add Laser), if it has one. */
function pictureOf(dev: Device, p: unknown): string | undefined {
  const type = pictureType(p);
  const bytes = type && dev.raw?.(p as string);
  if (!bytes) return undefined;
  let m = pictures.get(dev);
  if (!m) pictures.set(dev, (m = new Map()));
  if (!m.has(p as string)) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    m.set(p as string, `data:${type};base64,${btoa(s)}`);
  }
  return m.get(p as string);
}

/** One version of a device as the catalog model Add Laser uses: the driver's starting profile plus everything
 *  the device says. */
function toModel(dev: Device, variant: Json | null, j: Json): CatalogModel {
  const d = driverById(j.driver.id)!;
  const s: Record<string, Json> = { ...(j.driver.settings ?? {}) };
  const profile: string | undefined = d.profiles ? s.profile : undefined;
  const prof = profile ? d.profiles![profile] : undefined;
  const options = driverOptions(d, profile, s.options);
  delete s.profile;
  delete s.options;
  const base = prof?.base ?? d.baseByKind![j.laser.kind as keyof typeof d.baseByKind]!;
  const L = j.laser;
  const patch: Partial<Machine> = { kind: L.kind, motion: L.motion, controller: d.controller };
  if (prof?.family !== undefined) patch.family = prof.family;
  if (profile) patch.profile = profile;
  if (options) patch.options = options;
  if (L.workArea) {
    patch.bedW = L.workArea.x;
    patch.bedH = L.workArea.y;
    if (L.workArea.origin) patch.origin = L.workArea.origin;
  }
  if (num(L.spot) !== undefined) patch.spot = L.spot;
  if (num(L.maxHeight) !== undefined) patch.maxHeight = L.maxHeight;
  for (const k of ["zAxis", "camera", "autoFocus"] as const) if (typeof L.features?.[k] === "boolean") patch[k] = L.features[k];
  const lf = j.layerFields ?? {};
  if ((lf.hide ?? []).includes("power")) patch.fixedPower = true;
  if (Array.isArray(j.macros)) patch.macros = j.macros;
  const customFields = customFieldsOf(lf);
  if (customFields) patch.customFields = customFields;
  let xtool: CatalogModel["xtool"];
  if (d.galvoCard) {
    // the top travel speed belongs to the laser, the rest to its galvo card
    if (num(s.maxRate) !== undefined) patch.maxRate = s.maxRate;
    delete s.maxRate;
    const r = lf.ranges ?? {};
    const lens = j.corrections?.lens ?? {};
    const cor = typeof lens.cor === "string" ? dev.read(lens.cor) : undefined;
    const cal = typeof lens.calibration === "string" ? dev.read(lens.calibration) : undefined;
    patch.galvo = {
      ...(num(lens.fieldSize) !== undefined ? { fieldSize: lens.fieldSize } : {}),
      ...s,
      ...(num(r.frequency?.min) !== undefined ? { minFreqKhz: r.frequency.min } : {}),
      ...(num(r.frequency?.max) !== undefined ? { maxFreqKhz: r.frequency.max } : {}),
      ...(num(r.speed?.max) !== undefined ? { maxSpeed: r.speed.max } : {}),
      // only this device's own lens corrections and calibration; none means none
      cor: (cor as never) ?? undefined,
      correction: (cal as never) ?? undefined,
    } as never;
  } else if ("camera" in d.settings) {
    // drivers whose camera data is a file in the package (xTool)
    if (typeof s.homeFirst === "boolean") patch.homeFirst = s.homeFirst;
    if (num(s.bedZ) !== undefined) patch.bedZ = s.bedZ;
    if (typeof s.camera === "string") xtool = dev.read(s.camera) as never;
  } else {
    for (const k of Object.keys(d.settings)) if (s[k] !== undefined) (patch as Record<string, unknown>)[k] = s[k];
  }
  const setName = variant ? variant.materials : "default";
  const set = setName ? j.materials?.sets?.[setName] : undefined;
  const makerMaterials = set
    ? {
        source: set.source ?? j.materials.source ?? j.manufacturer,
        byPower: Object.fromEntries(Object.entries(set.byWatts as Record<string, string>).map(([w, f]) => [Number(w), dev.read(f) as SharedMaterial[]])),
      }
    : undefined;
  const device: DeviceRef = { id: j.id, version: j.version, source: dev.source, ...(variant ? { variant: variant.id } : {}), connect: j.connect, layerFields: j.layerFields };
  return {
    model: variant ? `${j.model} (${variant.label})` : j.model,
    base,
    powers: Array.isArray(L.watts) ? L.watts : [],
    patch,
    ...(j.about ? { note: j.about } : {}),
    ...(j.verified ? { verified: true } : {}),
    ...(makerMaterials ? { makerMaterials } : {}),
    ...(variant ? { group: j.model, variant: variant.label, ...(variant.default ? { first: true } : {}) } : {}),
    ...(xtool ? { xtool } : {}),
    ...(Array.isArray(j.settingsPages) && j.settingsPages.length ? { pages: j.settingsPages } : {}),
    ...(pictureOf(dev, j.image) ? { image: pictureOf(dev, j.image) } : {}),
    device,
  };
}

/** A checked device's catalog models, one per version (variant). */
export function deviceModels(dev: Device): { maker: string; app?: string; models: CatalogModel[] } {
  return { maker: dev.json.manufacturer, ...(dev.json.app ? { app: dev.json.app } : {}), models: versionsOf(dev.json).map(({ variant, json }) => toModel(dev, variant, json)) };
}

/** Compare semver strings: >0 when a is newer. */
export function newer(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

// ---------------------------------------------------------------- in plain words (the import summary)

/** A G-code template line in plain words ("turns on output 2"); the raw line is shown beneath it. */
export function describeGcode(line: string): string {
  const l = line.replace(/\(.*?\)|;.*$/g, "").trim().toUpperCase();
  const p = l.match(/\bP\s*([-0-9.{][^\s]*)/)?.[1];
  const s = l.match(/\bS\s*([-0-9.{][^\s]*)/)?.[1];
  const z = l.match(/\bZ\s*([-0-9.{][^\s]*)/)?.[1];
  const cmd = l.split(/\s+/)[0]?.replace(/^([GM])0*(\d)/, "$1$2");
  switch (cmd) {
    case "M7": return "turns on mist / air assist";
    case "M8": return "turns on air assist";
    case "M9": return "turns off air assist";
    case "M62": case "M64": return `turns on output ${p ?? ""}`.trim();
    case "M63": case "M65": return `turns off output ${p ?? ""}`.trim();
    case "M106": return s ? `sets the fan to ${s}` : "turns on the fan";
    case "M107": return "turns off the fan";
    case "G4": return `waits ${p ?? s ?? ""} s`.replace("  ", " ");
    case "G90": return "uses absolute positions";
    case "G91": return "uses relative positions";
    case "G0": case "G1": return z ? `moves Z to ${z} mm` : "moves";
    default: return "(not allowed)";
  }
}

/** Every G-code template a device carries, by where it's used. */
export function deviceTemplates(json: Json): { where: string; gcode: string }[] {
  const out: { where: string; gcode: string }[] = [];
  for (const { variant, json: j } of versionsOf(json)) {
    const at = variant ? ` (${variant.label})` : "";
    for (const [k, t] of Object.entries((j.driver?.settings?.gcode ?? {}) as Record<string, unknown>)) if (typeof t === "string" && t.trim()) out.push({ where: `Job ${k}${at}`, gcode: t });
    for (const f of j.layerFields?.custom ?? [])
      for (const [k, t] of Object.entries((f.send ?? {}) as Record<string, unknown>)) if (typeof t === "string" && t.trim()) out.push({ where: `${f.label} field, ${k === "gcodeBefore" ? "before" : "after"} the layer${at}`, gcode: t });
  }
  return out.filter((x, i) => out.findIndex((y) => y.where.replace(/ \(.*\)$/, "") === x.where.replace(/ \(.*\)$/, "") && y.gcode === x.gcode) === i);
}
