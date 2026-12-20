// A small picture of a page's design for the Pages pulldown: the work area
// with every visible shape in its layer color, and pictures as themselves.
import { inBurnOrder } from "../lib/store";
import { memo } from "react";
import { imageCache } from "../lib/actions";
import { withoutShownPaths } from "../lib/pathText";
import type { Doc } from "../lib/types";

export const PageThumb = memo(function PageThumb({ doc, bedW, bedH, size = 34 }: { doc: Doc; bedW: number; bedH: number; size?: number }) {
  const k = size / Math.max(bedW, bedH);
  const w = Math.max(8, bedW * k), h = Math.max(8, bedH * k);
  const layers = new Map(doc.layers.map((l) => [l.id, l]));
  // stroke width in design units so lines stay about a pixel wide
  const sw = 1 / k;
  return (
    <svg className="page-thumb" width={w} height={h} viewBox={`0 0 ${bedW} ${bedH}`} preserveAspectRatio="xMidYMid meet">
      <rect x={0} y={0} width={bedW} height={bedH} fill="#f4f1ea" />
      {inBurnOrder(withoutShownPaths(doc)).map((it) => {
        const l = layers.get(it.layerId);
        if (l?.hidden) return null;
        if (it.kind === "image") {
          const url = imageCache.get(it.imageId)?.dataUrl;
          return url ? (
            <image key={it.id} href={url} x={it.x} y={it.y} width={it.w} height={it.h} preserveAspectRatio="none" />
          ) : (
            <rect key={it.id} x={it.x} y={it.y} width={it.w} height={it.h} fill="#9aa3ad" />
          );
        }
        const d = it.paths
          .map((p) => p.pts.map((q, i) => `${i ? "L" : "M"}${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join("") + (p.closed ? "Z" : ""))
          .join("");
        const filled = l?.mode === "fill" || l?.mode === "image";
        return (
          <path
            key={it.id}
            d={d}
            fill={filled ? l!.color : "none"}
            fillRule="evenodd"
            fillOpacity={0.5}
            stroke={l?.color ?? "#555"}
            strokeWidth={sw * 1.2}
            strokeDasharray={l?.mode === "tool" ? `${sw * 3} ${sw * 2}` : undefined}
          />
        );
      })}
    </svg>
  );
});
