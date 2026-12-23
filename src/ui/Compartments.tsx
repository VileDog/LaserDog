import { t as tr } from "../lib/i18n";
import { useRef } from "react";
import type { BoxResult } from "../lib/boxMaker";
import { useLengthUnit } from "./fields";
import { fromDisplay, toDisplay } from "../lib/units";

type Wanted = (number | null)[];

/** One small input per compartment; blank = auto (shares the leftover space). */
export function CompartmentRow(props: {
  label: string;
  sizes: number[];
  wanted: Wanted | undefined;
  onChange: (w: Wanted | undefined) => void;
}) {
  const { sizes } = props;
  const wanted = props.wanted ?? [];
  const units = useLengthUnit("box.size"); // as the box's own sizes
  // sizes are mm; the boxes show and take the preferred unit
  const show = (mm: number, d: number) => String(+toDisplay(mm, "mm", units).toFixed(units === "in" ? d + 2 : d));
  const set = (i: number, raw: string) => {
    const next: Wanted = sizes.map((_, k) => wanted[k] ?? null);
    const v = fromDisplay(parseFloat(raw), "mm", units);
    next[i] = raw.trim() === "" || !(v > 0) ? null : v;
    props.onChange(next.every((x) => x == null) ? undefined : next);
  };
  return (
    <div className="comp-row">
      <div className="comp-head">
        <span className="field-label">{props.label}</span>
        <button className="link-btn" disabled={!props.wanted?.some((x) => x != null)} onClick={() => props.onChange(undefined)}>{tr("Make even")}</button>
      </div>
      <div className="comp-inputs">
        {sizes.map((sz, i) => (
          <input
            // re-mount when the value changes (e.g. after dragging) so the box shows it
            key={`${i}:${wanted[i] ?? "a"}:${sz.toFixed(2)}`}
            defaultValue={wanted[i] != null ? show(wanted[i]!, 2) : ""}
            placeholder={show(sz, 1)}
            title={wanted[i] != null ? tr("Fixed size ({units}) — clear it to make this compartment auto", { units: String(units) }) : tr("Auto — type a size in {units} to fix it", { units: String(units) })}
            className={wanted[i] != null ? "fixed" : ""}
            onBlur={(e) => set(i, e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * Top view of the box interior. Drag a divider to resize the two compartments
 * beside it (snaps to 1 mm; hold Alt for 0.1 mm).
 */
export function TopView(props: {
  box: BoxResult;
  t: number;
  onCols: (w: Wanted) => void;
  onRows: (w: Wanted) => void;
}) {
  const { box, t } = props;
  const { w: W, d: D } = box.outer;
  const VW = 380, VH = 230, pad = 14;
  const k = Math.min((VW - 2 * pad) / W, (VH - 2 * pad) / D);
  const ox = (VW - W * k) / 2, oy = (VH - D * k) / 2;
  const svg = useRef<SVGSVGElement>(null);
  // top view: front of the box at the bottom of the diagram
  const sx = (x: number) => ox + x * k;
  const sy = (y: number) => oy + (D - y) * k;

  const drag = (axis: "x" | "y", idx: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    const el = svg.current!;
    const start = (axis === "x" ? box.cols : box.rows).slice();
    const r0 = el.getBoundingClientRect();
    const p0 = axis === "x" ? e.clientX : e.clientY;
    const move = (ev: PointerEvent) => {
      const step = ev.altKey ? 0.1 : 1;
      let d = ((axis === "x" ? ev.clientX : ev.clientY) - p0) / (k * (r0.width / VW));
      if (axis === "y") d = -d;
      const pair = start[idx] + start[idx + 1];
      let a = Math.round((start[idx] + d) / step) * step;
      a = Math.max(t, Math.min(pair - t, a));
      const next = start.slice();
      next[idx] = a;
      next[idx + 1] = Math.round((pair - a) * 1000) / 1000;
      (axis === "x" ? props.onCols : props.onRows)(next);
    };
    const upH = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", upH); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", upH);
  };

  // compartment label positions
  const colEdges = [t, ...box.xs.flatMap((x) => [x - t / 2, x + t / 2]), W - t];
  const rowEdges = [t, ...box.ys.flatMap((y) => [y - t / 2, y + t / 2]), D - t];
  const cells: { cx: number; cy: number; w: number; d: number }[] = [];
  for (let i = 0; i < box.cols.length; i++)
    for (let j = 0; j < box.rows.length; j++)
      cells.push({ cx: (colEdges[2 * i] + colEdges[2 * i + 1]) / 2, cy: (rowEdges[2 * j] + rowEdges[2 * j + 1]) / 2, w: box.cols[i], d: box.rows[j] });

  return (
    <div className="topview">
      <svg ref={svg} width={VW} height={VH} viewBox={`0 0 ${VW} ${VH}`}>
        <rect x={sx(0)} y={sy(D)} width={W * k} height={D * k} style={{ fill: "var(--panel-2)", stroke: "var(--accent)" }} />
        <rect x={sx(t)} y={sy(D - t)} width={(W - 2 * t) * k} height={(D - 2 * t) * k} style={{ fill: "var(--well)" }} />
        {cells.map((c, i) => (
          <text key={i} x={sx(c.cx)} y={sy(c.cy) + 4} textAnchor="middle" fontSize={10} style={{ fill: "var(--muted)" }}>
            {c.w.toFixed(0)}×{c.d.toFixed(0)}
          </text>
        ))}
        {box.xs.map((x, i) => (
          <g key={`x${i}`} className="divider-handle" onPointerDown={drag("x", i)}>
            <rect x={sx(x) - 6} y={sy(D - t)} width={12} height={(D - 2 * t) * k} fill="transparent" />
            <rect x={sx(x - t / 2)} y={sy(D - t)} width={Math.max(2, t * k)} height={(D - 2 * t) * k} fill="#e5b225" />
          </g>
        ))}
        {box.ys.map((y, j) => (
          <g key={`y${j}`} className="divider-handle horiz" onPointerDown={drag("y", j)}>
            <rect x={sx(t)} y={sy(y) - 6} width={(W - 2 * t) * k} height={12} fill="transparent" />
            <rect x={sx(t)} y={sy(y + t / 2)} width={(W - 2 * t) * k} height={Math.max(2, t * k)} fill="#ff9b54" />
          </g>
        ))}
        <text x={VW / 2} y={VH - 2} textAnchor="middle" fontSize={9} style={{ fill: "var(--muted)" }}>{tr("front")}</text>
      </svg>
      <div className="muted-text">{tr("Drag a divider to resize the compartments beside it · Alt = 0.1 mm steps")}</div>
    </div>
  );
}
