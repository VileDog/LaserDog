// SVG → paths in millimeters. Handles every path command (incl. arcs),
// basic shapes, nested transforms, viewBox and physical units.
import type { CurveNode, Path, Pt } from "./types";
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
  while ((m = re.exec(d))) out.push(m[1] ?? parseFloat(m[2]));
  return out;
}

/** Parse SVG path data into Bézier node paths (curves kept, not flattened). */
function parsePathNodes(d: string): Path[] {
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

/** One drawn element of an SVG (a path with its holes, a circle…), with the name the file gives it, if any. */
export interface SvgElement { name: string; paths: Path[] }

/** Parse SVG text into paths (mm), all together and by element. Uses the live DOM only to resolve transforms. */
export function parseSvg(text: string): { paths: Path[]; elements: SvgElement[]; widthMm: number; heightMm: number; skipped: number } {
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
  let skipped = 0;
  try {
    live.querySelectorAll("path,rect,circle,ellipse,line,polyline,polygon,text,image,use").forEach((el) => {
      if (el.closest("defs,clipPath,mask,symbol,marker,pattern")) return;
      const tag = el.tagName.toLowerCase();
      if (tag === "text" || tag === "image" || tag === "use") { skipped++; return; }
      const style = getComputedStyle(el);
      if (style.display === "none") return;
      const ctm = (el as SVGGraphicsElement).getCTM() as M | null;
      const out: Path[] = [];
      for (const p of shapePaths(el)) {
        const f = (q: Pt): Pt => { if (!ctm) return q; const r = new DOMPoint(q.x, q.y).matrixTransform(ctm); return { x: r.x, y: r.y }; };
        if (p.nodes) out.push(withNodes(p.nodes.map((n) => mapNode(n, f)), p.closed));
        else out.push({ closed: p.closed, pts: p.pts.map(f) });
      }
      if (out.length) elements.push({ name: el.getAttribute("inkscape:label") || el.id, paths: out });
    });
  } finally {
    host.remove();
  }
  return { paths: elements.flatMap((e) => e.paths), elements, widthMm: wMm, heightMm: hMm, skipped };
}
