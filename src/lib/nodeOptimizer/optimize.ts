import { withNodes } from "../bezier";
import { parsePathNodes } from "../svg";
import { svgData } from "../svgExport";
import type { Path } from "../types";
import { KINDS, Native } from "./wasm";

export interface Request { groups: Path[][]; tolerance: number }

/** Run the bundled PiLight Node Optimizer, without installing a plugin or
 *  giving it access to the document. Each object keeps its own layer and holes. */
export async function optimizeNodes(wasm: Uint8Array, { groups, tolerance }: Request): Promise<Path[][]> {
  if (!Number.isFinite(tolerance) || tolerance <= 0) throw new Error("Invalid optimization tolerance");
  const deadline = performance.now() + 30_000;
  const engine = await Native.create(wasm, 128 * 1024 * 1024, () => {
    if (performance.now() > deadline) throw new Error("Node Optimizer timed out");
  }, () => {});
  return groups.map((paths) => {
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
  });
}
