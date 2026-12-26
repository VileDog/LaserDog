// Read a LightBurn project (.lbrn2, and the older .lbrn) into PiLight layers and items.
// Pure functions (a small XML reader of its own, no DOM), so it can be tested in node.
// Worked out from LightBurn projects saved by the user; nothing else.
//
// LightBurn's work area normally runs with Y up (origin bottom-left); PiLight's runs with Y down.
// Projects saved with MirrorY="True" already run Y down (MirrorX="True": X runs leftward). Everything
// comes out the way LightBurn showed it, measured from LightBurn's origin; lbrnPlace puts it on the bed.
import { ellipseNodes, filletNodes, flattenNodes } from "./bezier";
import { modePatch } from "./layerMode";
import type { BarcodeSpec, BarKind, CurveNode, Dither, Layer, Path, Pt, SubLayer } from "./types";

// ---------------------------------------------------------------- XML

export interface XEl {
  name: string;
  attrs: Record<string, string>;
  children: XEl[];
  text: string;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescape = (s: string) =>
  s.includes("&")
    ? s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
        e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m,
      )
    : s;

export function parseXml(src: string): XEl {
  const root: XEl = { name: "#root", attrs: {}, children: [], text: "" };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  const attrRe = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[6] !== undefined) {
      if (m[6].trim()) top.text += unescape(m[6]);
    } else if (m[1] !== undefined) {
      top.text += m[1];
    } else if (m[3]) {
      if (m[2]) {
        // closing tag: pop back to the matching element
        for (let i = stack.length - 1; i > 0; i--) if (stack[i].name === m[3]) { stack.length = i; break; }
      } else {
        const attrs: Record<string, string> = {};
        let a: RegExpExecArray | null;
        attrRe.lastIndex = 0;
        while ((a = attrRe.exec(m[4]))) attrs[a[1]] = unescape(a[2] ?? a[3] ?? "");
        const el: XEl = { name: m[3], attrs, children: [], text: "" };
        top.children.push(el);
        if (!m[5]) stack.push(el);
      }
    }
  }
  return root;
}

const kid = (e: XEl, name: string) => e.children.find((c) => c.name === name);
/** `<name Value="…"/>` inside a cut setting */
const val = (e: XEl, name: string) => kid(e, name)?.attrs.Value;
const num = (s: string | undefined, d: number) => (s !== undefined && s.trim() !== "" && isFinite(+s) ? +s : d);
const bool = (s: string | undefined, d: boolean) => (s === undefined ? d : s === "1" || /^true$/i.test(s));

// ---------------------------------------------------------------- transforms

/** [a b c d e f]: x' = a·x + c·y + e, y' = b·x + d·y + f */
type M = [number, number, number, number, number, number];
const ID: M = [1, 0, 0, 1, 0, 0];
const mul = (p: M, q: M): M => [
  p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1],
  p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3],
  p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5],
];
const ap = (m: M, p: Pt): Pt => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });
function xformOf(e: XEl): M {
  const t = kid(e, "XForm")?.text.trim().split(/[\s,]+/).map(Number);
  return t && t.length === 6 && t.every(isFinite) ? (t as M) : ID;
}
const mapNodes = (m: M, ns: CurveNode[]): CurveNode[] =>
  ns.map((n) => ({ ...ap(m, n), ...(n.in ? { in: ap(m, n.in) } : {}), ...(n.out ? { out: ap(m, n.out) } : {}) }));
const pathOf = (nodes: CurveNode[], closed: boolean): Path => ({ nodes, closed, pts: flattenNodes(nodes, closed) });

// ---------------------------------------------------------------- paths

/** a vertex with its two handles: c0 leaves it, c1 arrives at it */
type V = { x: number; y: number; c0?: Pt; c1?: Pt };
type Prim = { bez: boolean; a: number; b: number };

/** A handle as LightBurn saves it: a coordinate that's exactly 0 is left out, and in .lbrn2 "c0x1" on its own means no
 *  handle (seen in hundreds of real files; issue 83: circles lost a handle where their edge is at 0). */
function handle(x: string | undefined, y: string | undefined): Pt | undefined {
  return x === undefined && y === undefined ? undefined : { x: num(x, 0), y: num(y, 0) };
}

/** .lbrn2: "V x y c0x… c0y… c1x… c1y…" */
function vertList(s: string): V[] {
  const out: V[] = [];
  for (const chunk of s.split("V")) {
    const t = chunk.trim();
    if (!t) continue;
    const head = t.match(/^(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)/);
    if (!head) continue;
    const v: V = { x: +head[1], y: +head[2] };
    for (const k of ["c0", "c1"] as const) {
      const x = t.match(new RegExp(`${k}x(-?[\\d.eE+-]+)`))?.[1], y = t.match(new RegExp(`${k}y(-?[\\d.eE+-]+)`))?.[1];
      const h = y === undefined && x !== undefined && +x === 1 ? undefined : handle(x, y);
      if (h) v[k] = h;
    }
    out.push(v);
  }
  return out;
}

/** .lbrn2: "L0 1B1 2…", or "LineClosed" / "LineOpen" for a plain polyline */
function primList(s: string, n: number): Prim[] {
  const t = s.trim();
  if (/^Line(Closed|Open)?$/i.test(t) || /^Line/i.test(t)) {
    const ps: Prim[] = [];
    for (let i = 0; i + 1 < n; i++) ps.push({ bez: false, a: i, b: i + 1 });
    if (!/open/i.test(t) && n > 2) ps.push({ bez: false, a: n - 1, b: 0 });
    return ps;
  }
  const out: Prim[] = [];
  for (const m of t.matchAll(/([LB])\s*(\d+)\s+(\d+)/g)) out.push({ bez: m[1] === "B", a: +m[2], b: +m[3] });
  return out;
}

/** Chains the primitives into separate outlines. */
function chain(vs: V[], prims: Prim[]): { nodes: CurveNode[]; closed: boolean }[] {
  const out: { nodes: CurveNode[]; closed: boolean }[] = [];
  let cur: CurveNode[] = [];
  let first = -1, last = -1;
  const flush = (closed: boolean) => {
    if (cur.length > 1) out.push({ nodes: cur, closed });
    cur = [];
    first = last = -1;
  };
  for (const p of prims) {
    const va = vs[p.a], vb = vs[p.b];
    if (!va || !vb) continue;
    if (p.a !== last) {
      flush(false);
      cur.push({ x: va.x, y: va.y });
      first = p.a;
    }
    const prev = cur[cur.length - 1];
    if (p.bez && va.c0) prev.out = { ...va.c0 };
    const inH = p.bez && vb.c1 ? { ...vb.c1 } : undefined;
    if (p.b === first) {
      // back to the start: closed, the handle lands on the first node
      if (inH) cur[0].in = inH;
      flush(true);
      continue;
    }
    cur.push({ x: vb.x, y: vb.y, ...(inH ? { in: inH } : {}) });
    last = p.b;
  }
  flush(false);
  return out;
}

/** Shared vertex / primitive lists: later shapes refer back to them by id. */
type Shared = { verts: Map<string, V[]>; prims: Map<string, string> };

/** The outlines of a Path shape (or a text's backup path) in its own coordinates. */
function pathShape(e: XEl, sh: Shared): { nodes: CurveNode[]; closed: boolean }[] {
  // .lbrn: <V vx vy c0x c0y c1x c1y/> and <P T="L|B" p0 p1/>
  const oldV = e.children.filter((c) => c.name === "V");
  if (oldV.length) {
    const vs: V[] = oldV.map((c) => {
      const a = c.attrs;
      const v: V = { x: num(a.vx, 0), y: num(a.vy, 0) };
      const c0 = handle(a.c0x, a.c0y), c1 = handle(a.c1x, a.c1y);
      if (c0) v.c0 = c0;
      if (c1) v.c1 = c1;
      return v;
    });
    const ps = e.children.filter((c) => c.name === "P").map((c) => ({ bez: c.attrs.T === "B", a: num(c.attrs.p0, 0), b: num(c.attrs.p1, 0) }));
    return chain(vs, ps.length ? ps : primList("LineOpen", vs.length));
  }
  const vl = kid(e, "VertList");
  const pl = kid(e, "PrimList");
  let vs: V[] | undefined;
  if (vl) {
    vs = vertList(vl.text);
    if (e.attrs.VertID !== undefined) sh.verts.set(e.attrs.VertID, vs);
  } else if (e.attrs.VertID !== undefined) vs = sh.verts.get(e.attrs.VertID);
  let ptext: string | undefined;
  if (pl) {
    ptext = pl.text;
    if (e.attrs.PrimID !== undefined) sh.prims.set(e.attrs.PrimID, ptext);
  } else if (e.attrs.PrimID !== undefined) ptext = sh.prims.get(e.attrs.PrimID);
  if (!vs?.length) return [];
  return chain(vs, primList(ptext ?? "LineClosed", vs.length));
}

function rectNodes(w: number, h: number, r: number): CurveNode[] {
  const pts = [{ x: -w / 2, y: -h / 2 }, { x: w / 2, y: -h / 2 }, { x: w / 2, y: h / 2 }, { x: -w / 2, y: h / 2 }];
  return r > 0 ? filletNodes(pts, Math.min(r, w / 2, h / 2)) : pts;
}

function starNodes(rx: number, ry: number, n: number, inner: number, star: boolean): CurveNode[] {
  const out: CurveNode[] = [];
  const k = star ? n * 2 : n;
  for (let i = 0; i < k; i++) {
    const a = Math.PI / 2 + (i * 2 * Math.PI) / k; // first point straight up
    const f = star && i % 2 ? inner : 1;
    out.push({ x: Math.cos(a) * rx * f, y: Math.sin(a) * ry * f });
  }
  return out;
}

// ---------------------------------------------------------------- layers

/** LightBurn's layer colors, C00…C29 */
export const LB_COLORS = [
  "#000000", "#0000ff", "#ff0000", "#00e000", "#d0d000", "#ff8000", "#00e0e0", "#ff00ff", "#b4b4b4", "#0000a0",
  "#a00000", "#00a000", "#a0a000", "#c08000", "#00a0ff", "#a000a0", "#808080", "#7d87b9", "#bb7784", "#4a6fe3",
  "#d33f6a", "#8cd78c", "#f0b98d", "#f6c4e1", "#fa9ed4", "#500a78", "#b45a00", "#004754", "#86fa88", "#ffdb66",
];

/** LightBurn's two tool layers, T1 and T2: guides it never sends to the laser. */
const TOOL_FIRST = 30;
const TOOL_COLORS = ["#f36926", "#0c96d9"];
export const isToolCut = (index: number) => index >= TOOL_FIRST && index < TOOL_FIRST + TOOL_COLORS.length;
/** All of LightBurn's layer numbers: C00…C29, T1, T2 */
export const LB_LAYERS = Array.from({ length: TOOL_FIRST + TOOL_COLORS.length }, (_, i) => i);
/** LightBurn's name and color for a layer number (C00…, T1, T2). */
export const lbName = (index: number) => (isToolCut(index) ? `T${index - TOOL_FIRST + 1}` : `C${String(index).padStart(2, "0")}`);
export const lbColor = (index: number) => (isToolCut(index) ? TOOL_COLORS[index - TOOL_FIRST] : LB_COLORS[index % LB_COLORS.length]);

const DITHER: Record<string, Dither> = {
  threshold: "threshold", ordered: "ordered", atkinson: "atkinson", dither: "floyd", floyd: "floyd", stucki: "stucki",
  jarvis: "jarvis", norton: "norton", "norton white tile": "norton", halftone: "halftone", newsprint: "halftone", grayscale: "grayscale", "3dslice": "slices", sketch: "jarvis",
};

/** `subs`: its sub-layers (LightBurn's <SubLayer>, read like a layer of their own: what isn't saved is LightBurn's
 *  default, not the layer's), in order */
export type LbLayer = { index: number; priority: number; settings: Partial<Layer>; subs: Partial<SubLayer>[] };

function readCut(e: XEl): LbLayer {
  const index = num(val(e, "index"), num(e.attrs.index, 0));
  const type = (e.attrs.type ?? "Cut").toLowerCase();
  const image = e.name === "CutSetting_Img" || type === "image";
  // "Scan", "Scan+Cut" and "Offset" (its Offset Fill) all fill (PiLight#194)
  const scan = type.includes("scan") || type.includes("fill") || type.includes("offset");
  // a tool layer must never come in as one the laser runs (issue 67)
  const tool = e.name !== "SubLayer" && (type === "tool" || isToolCut(index));
  const mode: Layer["mode"] = tool ? "tool" : image ? "image" : scan ? "fill" : "line";
  const s: Partial<Layer> = {
    name: (e.name === "SubLayer" ? val(e, "subname") || `Sub-layer ${index}` : val(e, "name")) || lbName(index),
    color: lbColor(index),
    mode,
    speed: num(val(e, "speed"), mode === "line" ? 10 : 100),
    powerMax: num(val(e, "maxPower"), 20),
    powerMin: num(val(e, "minPower"), 0),
    passes: Math.max(1, Math.round(num(val(e, "numPasses"), 1))),
    enabled: bool(val(e, e.name === "SubLayer" ? "suboutput" : "doOutput"), true),
    hidden: bool(val(e, "hide"), false),
    airAssist: bool(val(e, "runBlower"), true),
    zOffset: num(val(e, "zOffset"), 0),
    zStep: num(val(e, "zPerPass"), 0),
  };
  // only guides: none of the settings below mean anything on it
  if (tool) return { index, priority: num(val(e, "priority"), index), settings: s, subs: [] };
  if (mode !== "line") {
    const dpi = num(val(e, "dpi"), 0);
    s.interval = num(val(e, "interval"), dpi > 0 ? 25.4 / dpi : 0.1);
    s.scanAngle = num(val(e, "angle"), 0);
    s.bidir = bool(val(e, "bidir"), true);
    s.crosshatch = bool(val(e, "crossHatch"), false);
    const pct = val(e, "overscanPercent");
    if (pct !== undefined) s.overscanPct = num(pct, 2.5);
    else if (val(e, "overscan") !== undefined) { s.overscan = num(val(e, "overscan"), 2.5); s.overscanPct = undefined; }
  }
  if (type.includes("offset")) s.offsetFill = true;
  if (type.includes("cut") && scan) {
    // Scan+Cut: fill, then trace the outlines at the same settings
    s.outline = true;
    s.outlineSpeed = s.speed;
    s.outlinePower = s.powerMax;
  }
  if (image) {
    const d = val(e, "ditherMode");
    if (d) s.dither = DITHER[d.toLowerCase()] ?? "jarvis";
    if (val(e, "halftoneAngle") !== undefined) s.halftoneAngle = num(val(e, "halftoneAngle"), 45);
    const cpi = num(val(e, "cellsPerInch"), 0);
    if (cpi > 0) s.halftoneCell = 25.4 / cpi;
  }
  // how far its lines move, mm: the same number here, on a Cut, the only type that has it
  const kerf = num(val(e, "kerf"), 0);
  if (mode === "line" && kerf !== 0) Object.assign(s, modePatch("cut"), { kerfOffset: kerf });
  if (bool(val(e, "tabsEnabled"), false)) {
    s.tabs = true;
    s.tabCount = Math.max(1, Math.round(num(val(e, "tabCount"), 4)));
  }
  if (bool(val(e, "perforate"), false)) {
    s.perforate = true;
    s.perfCut = num(val(e, "perfLen"), 2);
    s.perfSkip = num(val(e, "perfSkip"), 1);
  }
  const f = num(val(e, "frequency"), 0);
  if (f > 0) s.frequencyKhz = f >= 1000 ? f / 1000 : f;
  const q = num(val(e, "QPulseWidth"), 0);
  if (q > 0) s.pulseNs = q;
  const subs = e.children.filter((c) => c.name === "SubLayer").map((c): Partial<SubLayer> => {
    const sub = readCut(c).settings;
    if (!bool(val(c, "isCleanup"), false)) return sub;
    // 3D slices' cleanup: its passes are "Clean after # of passes", how many slices between cleans, and it runs only
    // while the layer's own "Enable cleanup pass" is on. (The pass count is read from saved files, where it's always a
    // likely number of slices, 2 to 10; LightBurn doesn't document it.)
    const on = s.dither === "slices" && bool(val(e, "cleanupPass"), false);
    return { ...sub, passes: 1, cleanEvery: sub.passes, enabled: on && sub.enabled !== false };
  });
  return { index, priority: num(val(e, "priority"), index), settings: s, subs };
}

// ---------------------------------------------------------------- shapes

export type LbVector = { kind: "vector"; cut: number; name: string; paths: Path[]; group?: number };
export type LbImage = {
  kind: "image"; cut: number; name: string; group?: number;
  /** base64 picture, and its type */
  data: string; mime: string;
  /** center, size, mm, and turn (clockwise on screen, degrees) */
  cx: number; cy: number; w: number; h: number; rotation: number; flipX: boolean; flipY: boolean;
  gamma: number; contrast: number; brightness: number;
};
/** a LightBurn barcode, made again by PiLight's own encoder when it's placed (so it stays editable) */
export type LbBarcode = {
  kind: "barcode"; cut: number; name: string; group?: number;
  barKind: BarKind; data: string; ec: BarcodeSpec["ec"];
  /** center, size, mm, and turn (clockwise on screen, degrees) */
  cx: number; cy: number; w: number; h: number; rotation: number;
};
export type LbItem = (LbVector | LbImage | LbBarcode) & { page?: number };

/**
 * LightBurn saves a barcode's type as the number the Zint barcode library gives it (58 = QR code, seen in a
 * real file); the rest follow Zint's list. Types PiLight doesn't make are skipped with a note.
 */
const ZINT_KINDS: Record<number, BarKind> = {
  58: "qr", 97: "microqr", 71: "datamatrix", 20: "code128", 60: "code128", 8: "code39", 25: "code93",
  18: "codabar", 3: "itf", 13: "ean13", 14: "ean13", 34: "upca", 35: "upca",
};
const ZINT_EC: Record<string, BarcodeSpec["ec"]> = { "1": "L", "2": "M", "3": "Q", "4": "H" };

export interface LbProject {
  layers: LbLayer[];
  items: LbItem[];
  warnings: string[];
  /** LightBurn's axes ran the other way (see the top of this file) */
  mirrorX: boolean;
  mirrorY: boolean;
  /** texts read (as the outlines LightBurn saved with them) */
  texts: number;
  pages: string[];
  currentPage: number;
}

const mimeOf = (b64: string) => (b64.startsWith("/9j/") ? "image/jpeg" : b64.startsWith("R0lG") ? "image/gif" : b64.startsWith("Qk") ? "image/bmp" : "image/png");

/** Read a LightBurn project. Throws with a readable message if it isn't one. */
export function parseLbrn(text: string): LbProject {
  const root = parseXml(text);
  const proj = root.children.find((c) => c.name === "LightBurnProject");
  if (!proj) throw new Error("That file isn't a LightBurn project (.lbrn / .lbrn2).");
  const layers = proj.children.filter((c) => c.name === "CutSetting" || c.name === "CutSetting_Img").map(readCut);
  const items: LbItem[] = [];
  const sh: Shared = { verts: new Map(), prims: new Map() };
  const skipped: Record<string, number> = {};
  /** `what`: "barcode" / "picture{s} with no data saved" ({s} marks where the plural goes) */
  const skip = (what: string) => (skipped[what] = (skipped[what] ?? 0) + 1);
  let groups = 0, texts = 0;
  const mirrorX = bool(proj.attrs.MirrorX, false), mirrorY = bool(proj.attrs.MirrorY, false);
  // LightBurn → screen: flip Y unless it already ran down, X if it ran leftward
  const screen: M = [mirrorX ? -1 : 1, 0, 0, mirrorY ? 1 : -1, 0, 0];

  // a shape's XForm is within its group's: `parent` is the groups' combined transform
  const walk = (e: XEl, group: number | undefined, parent: M) => {
    const type = e.attrs.Type;
    const cut = num(e.attrs.CutIndex, 0);
    const m = mul(parent, xformOf(e));
    const vec = (name: string, outlines: { nodes: CurveNode[]; closed: boolean }[], mm: M) => {
      const paths = outlines.map((o) => pathOf(mapNodes(mm, o.nodes), o.closed)).filter((p) => p.pts.length > 1);
      if (paths.length) items.push({ kind: "vector", cut, name, paths, ...(group !== undefined ? { group } : {}) });
    };
    switch (type) {
      case "Group": {
        const kids = kid(e, "Children")?.children.filter((c) => c.name === "Shape") ?? [];
        const g = group ?? groups++;
        for (const c of kids) walk(c, g, m);
        return;
      }
      case "Path":
        return vec("Path", pathShape(e, sh), m);
      case "Rect":
        return vec("Rectangle", [{ nodes: rectNodes(num(e.attrs.W, 0), num(e.attrs.H, 0), num(e.attrs.Cr, 0)), closed: true }], m);
      case "Ellipse":
        return vec(e.attrs.Rx === e.attrs.Ry ? "Circle" : "Ellipse", [{ nodes: ellipseNodes(0, 0, num(e.attrs.Rx, 0), num(e.attrs.Ry, 0)), closed: true }], m);
      case "Polygon":
        return vec("Polygon", [{ nodes: starNodes(num(e.attrs.Rx, 0), num(e.attrs.Ry, 0), Math.max(3, num(e.attrs.N, 6)), 1, false), closed: true }], m);
      case "Star":
        return vec("Star", [{ nodes: starNodes(num(e.attrs.Rx, 0), num(e.attrs.Ry, 0), Math.max(3, num(e.attrs.N, 5)), num(e.attrs.Ra, 0.4), true), closed: true }], m);
      case "Text": {
        const bp = kid(e, "BackupPath");
        const label = (e.attrs.Str ?? "Text").replace(/\s+/g, " ").trim() || "Text";
        if (!bp) return skip("text{s} with no outlines saved");
        texts++;
        // the saved outlines carry their own XForm, within the text's group (not the text's own XForm)
        return vec(label, pathShape(bp, sh), mul(parent, xformOf(bp)));
      }
      case "Bitmap": {
        const data = (e.attrs.Data ?? "").replace(/\s+/g, "");
        if (!data) return skip("picture{s} with no data saved");
        const w0 = num(e.attrs.W, 0), h0 = num(e.attrs.H, 0);
        const sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3]);
        // the saved picture's rows run along LightBurn's +Y (first row at the lowest Y), so in a
        // Y-up project it's stored upside down: flipped whenever that axis points up on screen
        const mirrored = m[0] * m[3] - m[1] * m[2] < 0;
        // turn of the picture's X axis on screen (Y down: positive = clockwise)
        const rot = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
        const file = (e.attrs.File ?? "").split(/[\\/]/).pop() || "Picture";
        items.push({
          kind: "image", cut, name: file, data, mime: mimeOf(data),
          cx: m[4], cy: m[5], w: w0 * sx, h: h0 * sy, rotation: Math.abs(rot) < 1e-6 ? 0 : rot, flipX: false, flipY: mirrored,
          gamma: num(e.attrs.Gamma, 1), contrast: num(e.attrs.Contrast, 0), brightness: num(e.attrs.Brightness, 0),
          ...(group !== undefined ? { group } : {}),
        });
        return;
      }
      case "BarCode": {
        const z = num(e.attrs.BarCodeType, -1);
        let barKind = ZINT_KINDS[z];
        const data = e.attrs.Content ?? "";
        if (!barKind) return skip("barcode{s} of a kind LaserDog doesn't make");
        if (!data) return skip("empty barcode");
        // Zint's EAN takes EAN-8 and EAN-13 by length
        if (barKind === "ean13" && data.replace(/\D/g, "").length <= 8) barKind = "ean8";
        const sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3]);
        const rot = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
        items.push({
          kind: "barcode", cut, name: data.slice(0, 20), barKind, data, ec: ZINT_EC[e.attrs.Option_1 ?? ""] ?? "M",
          cx: m[4], cy: m[5], w: num(e.attrs.W, 10) * sx, h: num(e.attrs.H, 10) * sy, rotation: Math.abs(rot) < 1e-6 ? 0 : rot,
          ...(group !== undefined ? { group } : {}),
        });
        return;
      }
      default:
        return skip(type ? `${type} shape` : "unknown shape");
    }
  };
  // LightBurn 2.2 stores additional pages as groups with SubType="Page".
  const pages = [proj.attrs.Page0Name || "Page 1"];
  for (const c of proj.children) {
    if (c.name !== "Shape") continue;
    if (c.attrs.Type !== "Group" || c.attrs.SubType !== "Page") { walk(c, undefined, screen); continue; }
    const page = pages.push(c.attrs.Name || `Page ${pages.length + 1}`) - 1;
    const m = mul(screen, xformOf(c)), from = items.length;
    for (const s of kid(c, "Children")?.children.filter((k) => k.name === "Shape") ?? []) walk(s, undefined, m);
    for (let i = from; i < items.length; i++) items[i].page = page;
  }
  const currentPage = Math.min(pages.length - 1, Math.max(0, Math.round(num(proj.attrs.CurrentPage, 0))));

  const warnings = Object.entries(skipped).map(([what, n]) => {
    const w = what.includes("{s}") ? what : `${what}{s}`;
    return `${n} ${w.replace("{s}", n > 1 ? "s" : "")} skipped`;
  });
  return { layers, items, warnings, mirrorX, mirrorY, texts, pages, currentPage };
}

/** Bounding box of what was read (PiLight coordinates). */
export function lbrnBounds(p: LbProject) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (x: number, y: number) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); };
  for (const it of p.items) {
    if (it.kind === "vector") for (const pa of it.paths) for (const q of pa.pts) add(q.x, q.y);
    else {
      const a = (it.rotation * Math.PI) / 180;
      const ex = Math.abs(Math.cos(a)) * it.w / 2 + Math.abs(Math.sin(a)) * it.h / 2;
      const ey = Math.abs(Math.sin(a)) * it.w / 2 + Math.abs(Math.cos(a)) * it.h / 2;
      add(it.cx - ex, it.cy - ey);
      add(it.cx + ex, it.cy + ey);
    }
  }
  return { minX, minY, maxX, maxY };
}

/**
 * How far to move everything onto the bed. LightBurn's origin is a corner of its work area
 * (bottom-left, unless its axes were mirrored), so the design keeps its place when it fits there;
 * otherwise it's centered.
 */
export function lbrnPlace(p: LbProject, bedW: number, bedH: number): Pt & { centered: boolean } {
  const o = { x: p.mirrorX ? bedW : 0, y: p.mirrorY ? 0 : bedH, centered: false };
  const b = lbrnBounds(p);
  if (!isFinite(b.minX)) return o;
  const eps = 0.01;
  const fits = b.minX + o.x >= -eps && b.maxX + o.x <= bedW + eps && b.minY + o.y >= -eps && b.maxY + o.y <= bedH + eps;
  return fits ? o : { x: bedW / 2 - (b.minX + b.maxX) / 2, y: bedH / 2 - (b.minY + b.maxY) / 2, centered: true };
}
