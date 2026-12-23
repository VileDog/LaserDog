// A small edit badge at the top-right corner of a selected shape, like the "A" badge on text (the user,
// 2026-12-10). Click it for what that shape can change: corner radius, sides / points / teeth / scallops / turns,
// and its own size ratio (a star's inner radius, a gear's root depth, an arrow's shaft width…), in a pop-up over
// the design. Shapes with nothing to change (an ellipse, a heart) get no badge.
import { MenuIcon } from "./MenuIcon";
import { useEffect, useRef, useState } from "react";
import { countRange, hasCount, updateShape } from "../lib/actions";
import { itemBox, radiusCapable } from "../lib/geom";
import { libInfo } from "../lib/shapeLibrary";
import { useStore } from "../lib/store";
import type { ShapeSpec, VectorItem } from "../lib/types";
import { t } from "../lib/i18n";
import { Num } from "./fields";
import { FloatPanel } from "./TextBadge";

type View = { scale: number; ox: number; oy: number };

const BASIC_NAME: Record<string, string> = { rect: t("Rectangle"), polygon: t("Polygon"), star: t("Star"), path: t("Shape") };
const COUNT_NAME: Record<string, string> = { polygon: t("Sides"), star: t("Points") };

/** What a shape lets you change, or null when nothing. */
export function shapeFields(sh: ShapeSpec) {
  const lib = libInfo(sh.type);
  // a line shape rounds only where it's closed
  const radius = radiusCapable(sh.type) && (sh.type !== "path" || !!sh.base?.some((p) => p.closed));
  const count = hasCount(sh.type) ? (lib?.sidesLabel ?? COUNT_NAME[sh.type]) : null;
  const inner = lib ? lib.innerLabel ?? null : sh.type === "star" ? t("Inner radius") : null;
  if (!radius && !count && !inner) return null;
  return { name: lib?.name ?? BASIC_NAME[sh.type] ?? t("Shape"), radius, count, inner };
}

// the tools that leave a just-drawn shape selected
const SHAPE_TOOLS = ["select", "rect", "polygon", "star", "shape"];

/** The edit badges' pencil (a picture's uses it too: ImageBadge.tsx). */
export const PencilIcon = () => <MenuIcon id="edit.pencil" size={13} />;

export function ShapeBadge({ view }: { view: View }) {
  const tool = useStore((s) => s.tool);
  const sel = useStore((s) => s.selection);
  const it = useStore((s) => (s.selection.length === 1 ? s.doc.items.find((i) => i.id === s.selection[0]) : undefined)) as VectorItem | undefined;
  const [open, setOpen] = useState(false);
  const badge = useRef<HTMLButtonElement>(null);
  // a different selection closes the pop-up
  useEffect(() => setOpen(false), [sel.join(",")]);
  if (!SHAPE_TOOLS.includes(tool) || !it || it.kind !== "vector" || !it.shape || it.text) return null;
  const fields = shapeFields(it.shape);
  if (!fields) return null;
  const b = itemBox(it);
  if (![b.minX, b.minY, b.maxX, b.maxY].every(isFinite)) return null;
  // just outside the top-right corner, clear of the corner handle (where text has its "A")
  const left = b.maxX * view.scale + view.ox + 8;
  const top = b.minY * view.scale + view.oy - 26;
  return (
    <>
      <button
        ref={badge}
        className={`text-badge shape-badge ${open ? "on" : ""}`}
        style={{ left, top }}
        title={t("{name} settings", { name: fields.name })}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => setOpen((o) => !o)}
      >
        <PencilIcon />
      </button>
      {open && (
        <FloatPanel anchor={badge} onClose={() => setOpen(false)} className="text-options shape-options">
          <div className="shape-fields">
            {fields.radius && (
                <Num label={t("Corner radius")} unit="mm" pick="shape.radius" value={it.shape.radius} min={0} step={0.5} onChange={(radius) => updateShape(it.id, { radius })} />
            )}
            {fields.count && (
              <Num
                label={fields.count}
                value={it.shape.sides}
                {...countRange(it.shape.type)}
                step={1}
                onChange={(v) => updateShape(it.id, { sides: Math.round(v) })}
              />
            )}
            {fields.inner && (
              <Num label={fields.inner} unit="%" value={Math.round(it.shape.inner * 100)} min={5} max={95} step={5} onChange={(v) => updateShape(it.id, { inner: v / 100 })} />
            )}
          </div>
        </FloatPanel>
      )}
    </>
  );
}
