import { recognizeCircle } from "./circles";
import { simplifyPts } from "../polyline";
import { alignTangents, deStaircase, withinDeviation } from "./contours";
import { pathHasCurves, withNodes } from "../bezier";
import { parsePathNodes } from "../svg";
import { svgData } from "../svgExport";
import type { Path, ShapeSpec } from "../types";
import { KINDS, Native } from "./wasm";

const count = (p: Path) => p.nodes?.length ?? p.pts.length;

export interface Request {
  groups: Path[][];
  tolerance: number;
  hybrid?: boolean;
  antiAlias?: boolean;
  circles?: boolean;
  circleTolerance?: number;
}

/** Run the bundled PiLight Node Optimizer, without installing a plugin or
 *  giving it access to the document. Each object keeps its own layer and holes. */
export async function optimizeNodes(wasm: Uint8Array, { groups, tolerance, hybrid = false, antiAlias = true }: Request): Promise<Path[][]> {
  if (!Number.isFinite(tolerance) || tolerance <= 0) throw new Error("Invalid optimization tolerance");
  const deadline = performance.now() + 30_000;
  const engine = await Native.create(wasm, 128 * 1024 * 1024, () => {
    if (performance.now() > deadline) throw new Error("Node Optimizer timed out");
  }, () => {});
  const fit = (paths: Path[], tolerance: number): Path[] => {
    if (performance.now() > deadline) throw new Error("Node Optimizer timed out");
    const d = svgData(paths, 0, 0, 6);
    if (!d) return paths;
    // The preview origin and scale affect only the plugin's own thumbnails.
    // Zero disables recognition of primitives and the extra tolerance for rough shapes.
    const result = engine.call("optimize", [
      { kind: KINDS.text, data: d },
      ...[tolerance, 0, 0, 1, 0, 0].map((data) => ({ kind: KINDS.number, data })),
    ]);
    if (typeof result.data !== "string") throw new Error("Invalid Optimize Nodes response");
    const item = JSON.parse(result.data).items?.[0];
    if (!item) throw new Error("Missing Optimize Nodes result");
    if (!item.changed || !item.d || item.d === d || item.after >= item.before) return paths;
    const out = parsePathNodes(item.d);
    // Never lose a counter in a glyph, close a slit or drop an open cut.
    if (out.length !== paths.length || out.some((p, i) =>
      p.closed !== paths[i].closed || (p.nodes ?? p.pts).some((n) => !Number.isFinite(n.x) || !Number.isFinite(n.y))
    )) return paths;
    return out.map((p) => p.nodes ? withNodes(p.nodes, p.closed) : p);
  };
  if (!hybrid) return groups.map(paths => fit(paths, tolerance));
  return groups.map(paths => {
    const direct = fit(paths, tolerance);
    const filtered = antiAlias ? paths.map(p => deStaircase(p, tolerance)) : paths;
    // Retain original indices even if the fitter skips a small contour.
    const indices = filtered.flatMap((p, i) => p === paths[i] ? [] : [i]);
    const cleaned = new Map<number, Path>();
    if (indices.length) {
      // Leave room for the prefilter; the final bound is always against the original.
      // Collapse residual alternating anchors on the filtered staircase.
      // Fitting every small jog can produce loops even on a diagonal line.
      const outlines = indices.map(i => {
        const { pts, closed } = filtered[i];
        return { pts: simplifyPts(pts, tolerance * 0.18, closed), closed };
      });
      const result = fit(outlines, tolerance * 0.72);
      indices.forEach((i, j) => cleaned.set(i, result[j]));
    }
    return paths.map((original, i) => {
      const base = direct[i];
      const denoised = cleaned.get(i);
      const acceptable = (p: Path) => count(p) <= count(original) && withinDeviation(original, p, tolerance);
      // Prefer fewer anchors, then the anti-aliased fit when counts match.
      const candidates = denoised && count(denoised) <= count(base) ? [denoised, base] : [base, denoised];
      // A straight diagonal beats a series of short, oscillating cubics.
      if (denoised && !original.closed && original.pts.length >= 2) {
        const line = { closed: false, pts: [original.pts[0], original.pts[original.pts.length - 1]] };
        if (line.pts[0].x !== line.pts[1].x || line.pts[0].y !== line.pts[1].y) {
          if (acceptable(line)) return line;
        }
      }
      for (const candidate of candidates) {
        if (!candidate || candidate === original || count(candidate) > count(original)) continue;
        if (count(candidate) === count(original) && !denoised) continue;
        const smooth = alignTangents(candidate, tolerance);
        if (acceptable(smooth)) return smooth;
        if (smooth !== candidate && acceptable(candidate)) return candidate;
      }
      // LaserDog's line simplifier can still remove redundant anchors on
      // technical polylines when a Bézier refit would exceed the limit.
      if (!pathHasCurves(original) && count(original) >= 3) {
        const pts = simplifyPts(original.pts, tolerance * 0.8, original.closed);
        const linear = { pts, closed: original.closed };
        if (pts.length < count(original) && acceptable(linear)) return linear;
      }
      return original;
    });
  });
}

export interface OptimizationResult {
  groups: Path[][];
  shapes: (ShapeSpec | null)[];
  circleCount: number;
}

/** Test the original geometry before fitting. Only an entire single-contour
 *  item can own a shape spec: holes stay in their parent path collection. */
export async function optimizeSelection(wasm: Uint8Array, request: Request): Promise<OptimizationResult> {
  const { groups, tolerance, hybrid, circles } = request;
  const shapes = groups.map<ShapeSpec | null>(() => null);
  if (!hybrid || !circles) return { groups: await optimizeNodes(wasm, request), shapes, circleCount: 0 };

  let circleCount = 0;
  const pending: Path[][] = [];
  const matches = groups.map((paths, i) => {
    const rest: Path[] = [];
    const recognized = paths.map(p => {
      const match = recognizeCircle(p, request.circleTolerance ?? tolerance);
      if (!match) { rest.push(p); return null; }
      circleCount++;
      if (paths.length === 1) shapes[i] = match.shape;
      return match.path;
    });
    if (rest.length) pending.push(rest);
    return recognized;
  });
  const fitted = pending.length ? await optimizeNodes(wasm, { ...request, groups: pending }) : [];
  let group = 0;
  const result = matches.map(paths => {
    const remaining = paths.includes(null) ? fitted[group++] : [];
    let index = 0;
    return paths.map(p => p ?? remaining[index++]);
  });
  return { groups: result, shapes, circleCount };
}
