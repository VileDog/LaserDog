// SVG → paths in millimeters. Handles every path command (incl. arcs),
// basic shapes, nested transforms, viewBox and physical units.
import type { CurveNode, Path, Pt } from "./types";
import { cssHex, shapeColor } from "./importColors";
import { arcToCubics, ellipseNodes, mapNode, withNodes } from "./bezier";


type M = DOMMatrix;

function unitToMm(v: string | null, fallbackPx: number): number {
  if (!v) return fallbackPx * (25.4 / 96);
  const m = v.trim().match(/^([\d.+-eE]+)\s*([a-z%]*)$/);
  if (!m) return fallbackPx * (25.4 / 96);
  const n = parseFloat(m[1]);
  switch (m[2]) {
    case "mm": return n;
    case "cm": return n * 10;
    case "in": return n * 25.4;
    case "pt": return (n * 25.4) / 72;
    case "pc": return (n * 25.4) / 6;
    default: return (n * 25.4) / 96; // px or unitless
  }
}

function tokenize(d: string): (string | number)[] {
  const out: (string | number)[] = [];
  const re = /([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  let m: RegExpExecArray | null;
  let arc = -1; // in an arc: how many of its numbers have been read
  while ((m = re.exec(d))) {
    if (m[1]) arc = m[1] === "A" || m[1] === "a" ? 0 : -1;
    else if (arc >= 0 && (arc % 7 === 3 || arc % 7 === 4) && /^[01]/.test(m[2])) {
      // an arc's two flags are one digit each, and small files run them into the next number ("0 015 5" is 0, 0, 1, 5, 5)
      m[2] = m[2][0];
      re.lastIndex = m.index + 1;
    }
    if (!m[1] && arc >= 0) arc++;
    out.push(m[1] ?? parseFloat(m[2]));
  }
  return out;
}

/** How many numbers each command takes */
const TAKES: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** Parse SVG path data into Bézier node paths (curves kept, not flattened). */
export function parsePathNodes(d: string): Path[] {
  const t = tokenize(d);
  const paths: Path[] = [];
  let cur: CurveNode[] = [];
  let x = 0, y = 0, sx = 0, sy = 0;
  let lcx = 0, lcy = 0; // last control point, for S/T reflection
  let lastWasCurve = false;
  let cmd = "";
  let i = 0;
  const num = () => t[i++] as number;
  const start = (nx: number, ny: number) => { cur = [{ x: nx, y: ny }]; };
  const flush = (closed: boolean) => {
    if (cur.length > 1 || (closed && cur.length > 0)) {
      if (closed && cur.length > 1) {
        const f = cur[0], l = cur[cur.length - 1];
        if (Math.hypot(f.x - l.x, f.y - l.y) < 1e-9) { f.in = l.in; cur.pop(); }
      }
      if (cur.length > 1) paths.push({ closed, nodes: cur, pts: [] });
    }
    cur = [];
  };
  const ensure = () => { if (!cur.length) start(x, y); };
  const lineTo = (nx: number, ny: number) => { ensure(); cur.push({ x: nx, y: ny }); x = nx; y = ny; };
  const cubicTo = (c1: Pt, c2: Pt, nx: number, ny: number) => {
    ensure();
    cur[cur.length - 1].out = c1;
    cur.push({ x: nx, y: ny, in: c2 });
    x = nx; y = ny; lcx = c2.x; lcy = c2.y;
  };

  while (i < t.length) {
    if (typeof t[i] === "string") cmd = t[i++] as string;
    else if (!cmd) { i++; continue; }
    // where a number is missing the path ends, drawn up to there (as SVG has it)
    const n = TAKES[cmd.toUpperCase()];
    if (i + n > t.length || t.slice(i, i + n).some((v) => !Number.isFinite(v))) break;
    const rel = cmd === cmd.toLowerCase();
    const ox = rel ? x : 0, oy = rel ? y : 0;
    let curve = false;
    switch (cmd.toUpperCase()) {
      case "M": {
        flush(false);
        x = num() + ox; y = num() + oy; sx = x; sy = y;
        start(x, y);
        cmd = rel ? "l" : "L";
        break;
      }
      case "L": lineTo(num() + ox, num() + oy); break;
      case "H": lineTo(num() + (rel ? x : 0), y); break;
      case "V": lineTo(x, num() + (rel ? y : 0)); break;
      case "C": {
        const c1 = { x: num() + ox, y: num() + oy }, c2 = { x: num() + ox, y: num() + oy };
        cubicTo(c1, c2, num() + ox, num() + oy);
        curve = true;
        break;
      }
      case "S": {
        const c1 = lastWasCurve ? { x: 2 * x - lcx, y: 2 * y - lcy } : { x, y };
        const c2 = { x: num() + ox, y: num() + oy };
        cubicTo(c1, c2, num() + ox, num() + oy);
        curve = true;
        break;
      }
      case "Q":
      case "T": {
        const q = cmd.toUpperCase() === "Q" ? { x: num() + ox, y: num() + oy } : lastWasCurve ? { x: 2 * x - lcx, y: 2 * y - lcy } : { x, y };
        const ex = num() + ox, ey = num() + oy;
        const x0 = x, y0 = y;
        cubicTo({ x: x0 + (2 / 3) * (q.x - x0), y: y0 + (2 / 3) * (q.y - y0) }, { x: ex + (2 / 3) * (q.x - ex), y: ey + (2 / 3) * (q.y - ey) }, ex, ey);
        lcx = q.x; lcy = q.y; // reflection uses the quadratic control point
        curve = true;
        break;
      }
      case "A": {
        const rx = num(), ry = num(), ph = num(), la = num(), sw = num(), ex = num() + ox, ey = num() + oy;
        for (const [c1, c2, e] of arcToCubics(x, y, rx, ry, ph, la, sw, ex, ey)) cubicTo(c1, c2, e.x, e.y);
        break;
      }
      case "Z": {
        flush(true);
        x = sx; y = sy;
        cmd = ""; // numbers after a Z belong to nothing: skipped, or this would never end
        break;
      }
      default: i++;
    }
    lastWasCurve = curve;
  }
  flush(false);
  return paths;
}

function shapePaths(el: Element): Path[] {
  const n = (a: string) => parseFloat(el.getAttribute(a) || "0");
  switch (el.tagName.toLowerCase()) {
    case "path": return parsePathNodes(el.getAttribute("d") || "");
    case "rect": {
      const x = n("x"), y = n("y"), w = n("width"), h = n("height");
      return w && h ? [{ closed: true, pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] }] : [];
    }
    case "circle":
    case "ellipse": {
      const cx = n("cx"), cy = n("cy");
      const rx = el.tagName === "circle" ? n("r") : n("rx");
      const ry = el.tagName === "circle" ? n("r") : n("ry");
      return [{ closed: true, nodes: ellipseNodes(cx, cy, rx, ry), pts: [] }];
    }
    case "line": return [{ closed: false, pts: [{ x: n("x1"), y: n("y1") }, { x: n("x2"), y: n("y2") }] }];
    case "polyline":
    case "polygon": {
      const v = (el.getAttribute("points") || "").trim().split(/[\s,]+/).map(parseFloat);
      const pts: Pt[] = [];
      for (let i = 0; i + 1 < v.length; i += 2) pts.push({ x: v[i], y: v[i + 1] });
      return pts.length > 1 ? [{ closed: el.tagName === "polygon", pts }] : [];
    }
  }
  return [];
}

/** One drawn element of an SVG (a path with its holes, a circle…), with the name the file gives it, if any, and its color. */
export interface SvgElement { name: string; paths: Path[]; color?: string }

/** A picture inside an SVG: the file's bytes, its box in the drawing, and how that box lies on the page (mm). */
export interface SvgPicture { name: string; mime: string; b64: string; box: { x: number; y: number; w: number; h: number }; fit: string; m: { a: number; b: number; c: number; d: number; e: number; f: number } }

/** The bytes of a `data:` picture PiLight can read; null for a linked file, or another kind (an SVG in the SVG). */
export function dataPicture(href: string): { mime: string; b64: string } | null {
  const m = href.trim().match(/^data:(image\/(?:png|jpe?g|bmp|gif|tiff|webp))((?:;[^,;]*)*),/i);
  if (!m || !/;base64$/i.test(m[2])) return null;
  let b64 = href.trim().slice(m[0].length);
  if (b64.includes("%")) b64 = decodeURIComponent(b64);
  b64 = b64.replace(/\s+/g, "");
  return b64 ? { mime: m[1].toLowerCase().replace("jpg", "jpeg"), b64 } : null;
}

/**
 * Where a picture of iw × ih pixels goes: its unturned box, mm, its turn and whether it's mirrored; `crop` = the box it's
 * cut off at, when it's to fill it. A slant isn't kept (pictures can't have one).
 */
export function pictureFrame(p: SvgPicture, iw: number, ih: number) {
  const { a, b, c, d, e, f } = p.m;
  const at = (x: number, y: number): Pt => ({ x: a * x + c * y + e, y: b * x + d * y + f });
  const w0 = p.box.w || iw, h0 = p.box.h || ih;
  const [align, how] = p.fit.trim().split(/\s+/);
  // as SVG has it: whole and in the middle of its box, unless the file says otherwise
  const k = align === "none" ? null : how === "slice" ? Math.max(w0 / iw, h0 / ih) : Math.min(w0 / iw, h0 / ih);
  const w = k === null ? w0 : iw * k, h = k === null ? h0 : ih * k;
  const part = (s: string) => (s.includes("Min") ? 0 : s.includes("Max") ? 1 : 0.5);
  const x = p.box.x + (w0 - w) * part(align.slice(0, 4)), y = p.box.y + (h0 - h) * part(align.slice(4));
  const sx = Math.hypot(a, b), sy = sx ? (a * d - b * c) / sx : 0;
  const mid = at(x + w / 2, y + h / 2);
  const crop = how === "slice" && k !== null
    ? [at(p.box.x, p.box.y), at(p.box.x + w0, p.box.y), at(p.box.x + w0, p.box.y + h0), at(p.box.x, p.box.y + h0)] : undefined;
  return { x: mid.x - (w * sx) / 2, y: mid.y - (h * Math.abs(sy)) / 2, w: w * sx, h: h * Math.abs(sy), rotation: (Math.atan2(b, a) * 180) / Math.PI, flipY: sy < 0, crop };
}

/** A fill or stroke as `#rrggbb`; a gradient's is its first color. Null for none (or a pattern). */
function paint(svg: Element, value: string, opacity: string): string | null {
  if (parseFloat(opacity) === 0) return null;
  const ref = value.match(/^url\(\s*["']?[^#"')]*#([^"')]+)["']?\s*\)/);
  if (!ref) return cssHex(value);
  let id = ref[1];
  for (let k = 0; k < 8; k++) {
    const g = [...svg.querySelectorAll("linearGradient,radialGradient")].find((e) => e.id === id);
    const stop = g?.querySelector("stop");
    if (stop) return cssHex(getComputedStyle(stop).stopColor);
    const next = g?.getAttribute("href") ?? g?.getAttribute("xlink:href");
    if (!next) return null;
    id = next.replace(/^#/, "");
  }
  return null;
}

/** Parse SVG text into paths (mm), all together and by element, and the pictures in it. Uses the live DOM only to resolve
 *  transforms and styles. What can't be seen (no fill and no outline, or fully see-through) is left out, unless that's all there is. */
export function parseSvg(text: string): { paths: Path[]; elements: SvgElement[]; pictures: SvgPicture[]; widthMm: number; heightMm: number; skipped: number } {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const svg = doc.documentElement as unknown as SVGSVGElement;
  if (svg.tagName.toLowerCase() !== "svg") throw new Error("Not an SVG file");
  const vb = (svg.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(parseFloat);
  const hasVb = vb.length === 4 && vb.every((v) => !isNaN(v));
  const wAttr = svg.getAttribute("width");
  const hAttr = svg.getAttribute("height");
  const uw = hasVb ? vb[2] : parseFloat(wAttr || "100");
  const uh = hasVb ? vb[3] : parseFloat(hAttr || "100");
  const wMm = wAttr && !wAttr.endsWith("%") ? unitToMm(wAttr, uw) : uw * (25.4 / 96);
  const hMm = hAttr && !hAttr.endsWith("%") ? unitToMm(hAttr, uh) : uh * (25.4 / 96);
  // Render in a hidden container sized so 1 CSS px == 1 mm, then use getCTM.
  if (!hasVb) svg.setAttribute("viewBox", `0 0 ${uw} ${uh}`);
  svg.setAttribute("width", String(wMm));
  svg.setAttribute("height", String(hMm));
  svg.setAttribute("preserveAspectRatio", "none");
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-99999px;top:0;visibility:hidden";
  const live = document.importNode(svg, true) as SVGSVGElement;
  host.appendChild(live);
  document.body.appendChild(host);
  const elements: SvgElement[] = [];
  const unseen = new Set<SvgElement>();
  const pictures: SvgPicture[] = [];
  let skipped = 0;
  const clear = new Map<Element, boolean>();
  const seeThrough = (el: Element | null): boolean => {
    if (!el || el === host) return false;
    const known = clear.get(el);
    if (known !== undefined) return known;
    const v = parseFloat(getComputedStyle(el).opacity) === 0 || seeThrough(el.parentElement);
    clear.set(el, v);
    return v;
  };
  const none = (value: string, opacity: string) => parseFloat(opacity) === 0 || (!value.startsWith("url(") && !cssHex(value) && !value.startsWith("color("));
  try {
    live.querySelectorAll("path,rect,circle,ellipse,line,polyline,polygon,text,image,use").forEach((el) => {
      if (el.closest("defs,clipPath,mask,symbol,marker,pattern")) return;
      const tag = el.tagName.toLowerCase();
      if (tag === "text" || tag === "use") { skipped++; return; }
      const style = getComputedStyle(el);
      if (style.display === "none") return;
      const ctm = (el as SVGGraphicsElement).getCTM() as M | null;
      if (tag === "image") {
        if (seeThrough(el)) return;
        const pic = dataPicture(el.getAttribute("href") ?? el.getAttribute("xlink:href") ?? "");
        if (!pic) { skipped++; return; }
        const n = (a: string) => parseFloat(el.getAttribute(a) || "0") || 0;
        const { a, b, c, d, e, f } = ctm ?? new DOMMatrix();
        pictures.push({ name: el.getAttribute("inkscape:label") || el.id, ...pic, box: { x: n("x"), y: n("y"), w: n("width"), h: n("height") }, fit: el.getAttribute("preserveAspectRatio") || "xMidYMid meet", m: { a, b, c, d, e, f } });
        return;
      }
      const out: Path[] = [];
      for (const p of shapePaths(el)) {
        const f = (q: Pt): Pt => { if (!ctm) return q; const r = new DOMPoint(q.x, q.y).matrixTransform(ctm); return { x: r.x, y: r.y }; };
        if (p.nodes) out.push(withNodes(p.nodes.map((n) => mapNode(n, f)), p.closed));
        else out.push({ closed: p.closed, pts: p.pts.map(f) });
      }
      if (out.length) {
        const lineless = parseFloat(style.strokeWidth) === 0;
        const stroke = lineless ? null : paint(live, style.stroke, style.strokeOpacity);
        const made: SvgElement = { name: el.getAttribute("inkscape:label") || el.id, paths: out, color: shapeColor(stroke, paint(live, style.fill, style.fillOpacity)) };
        elements.push(made);
        if (seeThrough(el) || ((lineless || none(style.stroke, style.strokeOpacity)) && none(style.fill, style.fillOpacity))) unseen.add(made);
      }
    });
  } finally {
    host.remove();
  }
  const seen = elements.filter((e) => !unseen.has(e));
  const keep = seen.length || pictures.length ? seen : elements;
  return { paths: keep.flatMap((e) => e.paths), elements: keep, pictures, widthMm: wMm, heightMm: hMm, skipped };
}
