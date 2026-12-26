// Job preview with a timeline: scrub or play the job in cut order, with
// travel moves, the head position and elapsed / remaining time. Segment times
// come from the engine (same estimate as the job total).
//
// Drawing is layered so long raster jobs stay smooth: a base canvas (bed +
// the whole job, faint) is drawn once; a "done" canvas gets segments added as
// time moves forward (redrawn from the start only when scrubbing back); the
// visible canvas composites both and adds the head marker.
import { pixelRatio } from "../lib/uiScale";
import { wheelAction } from "../lib/wheel";
import { t as tr } from "../lib/i18n";
import { findLayer, fullName } from "../lib/subLayers";
import { PopSelect } from "./fields";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Doc, Machine, Output } from "../lib/types";
import { themeColor, useThemeSeq } from "../lib/themes";
import { fmtTime } from "./LaserPanel";
import { getPrefs } from "../lib/prefs";
import { patchMachine } from "../lib/machineSettings";

const SPEEDS: [number, string][] = [[0, tr("Auto")], [1, "1×"], [10, "10×"], [50, "50×"], [200, "200×"]];

/** Index of the first segment that ends after time t (binary search on the time column). */
function segAt(segs: number[][], t: number) {
  let lo = 0, hi = segs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if ((segs[m][6] ?? 0) < t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

export function JobPreview({ out, machine, doc }: { out: Output; machine: Machine; doc: Doc }) {
  const segs = out.preview;
  const themeSeq = useThemeSeq(); // redraw in the new colors
  const total = segs.length ? segs[segs.length - 1][6] ?? out.stats.timeS : 0;
  const [t, setT] = useState(total);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(0);
  const [showTravel, setShowTravel] = useState(true);
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const base = useRef<HTMLCanvasElement | null>(null);
  const done = useRef<HTMLCanvasElement | null>(null);
  const doneIdx = useRef(0);
  const geo = useRef({ s: 1, ox: 0, oy: 0, w: 0, h: 0, dpr: 1 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  // zoom: null = the whole bed, as large as fits. While zooming or dragging the canvas is only stretched (cheap), and
  // redrawn sharp at the new view a moment after the last step.
  const [view, setView] = useState<{ s: number; ox: number; oy: number } | null>(null);
  const live = useRef<{ s: number; ox: number; oy: number } | null>(null);
  const settle = useRef(0);
  const colors = useMemo(() => out.layerIds.map((id) => findLayer(doc.layers, id)?.color ?? "#fff"), [out, doc.layers]);

  // new job → show it finished, the whole bed
  useEffect(() => {
    setT(total);
    setPlaying(false);
    setView(null);
  }, [out]);

  /** Move the view to `v`: stretch what's drawn now, and redraw sharp when it settles. */
  const moveTo = (to: { s: number; ox: number; oy: number }) => {
    const g = geo.current, c = cv.current;
    if (!c) return;
    // move freely, as on the design canvas (the user, 2026-12-19), but nothing is drawn outside the bed here, so a
    // little of it always stays in sight
    const keep = (o: number, bed: number, win: number) => { const m = Math.min(80, bed, win); return Math.min(win - m, Math.max(m - bed, o)); };
    const v = { s: to.s, ox: keep(to.ox, machine.bedW * to.s, size.w), oy: keep(to.oy, machine.bedH * to.s, size.h) };
    live.current = v;
    const k = v.s / g.s;
    c.style.transformOrigin = "0 0";
    c.style.transform = `translate(${v.ox - g.ox * k}px, ${v.oy - g.oy * k}px) scale(${k})`;
    clearTimeout(settle.current);
    settle.current = window.setTimeout(() => setView(live.current), 150);
  };
  const fitScale = () => Math.min((size.w - 30) / machine.bedW, (size.h - 30) / machine.bedH);
  /** Zoom by `k` about (mx, my) in the panel. */
  const zoomAbout = (k: number, mx: number, my: number) => {
    const v = live.current ?? geo.current;
    const fs = fitScale();
    // out to half the size that fits the panel, as on the design canvas (the user, 2026-12-19)
    const ns = Math.min(fs * 400, Math.max(fs * 0.5, v.s * k));
    const f = ns / v.s;
    moveTo({ s: ns, ox: mx - (mx - v.ox) * f, oy: my - (my - v.oy) * f });
  };
  const fitAll = () => {
    clearTimeout(settle.current);
    live.current = null;
    if (cv.current) cv.current.style.transform = ""; // already whole: drop a stretch not yet redrawn
    setView(null);
  };

  // scroll and pinch zoom (or pan) as on the design canvas; added by hand so the panel doesn't scroll instead
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const pf = getPrefs();
      const act = wheelAction(e as WheelEvent & { wheelDeltaY?: number }, pf.wheelMode, pf.invertWheelZoom, e.timeStamp);
      if ("zoom" in act) zoomAbout(act.zoom, e.clientX - r.left, e.clientY - r.top);
      else {
        const v = live.current ?? geo.current;
        moveTo({ s: v.s, ox: v.ox - act.pan[0], oy: v.oy - act.pan[1] });
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [size.w, size.h, machine.bedW, machine.bedH]);

  // drag to move around
  const drag = useRef<{ x: number; y: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    drag.current = { x: e.clientX, y: e.clientY };
    (e.target as Element).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const v = live.current ?? geo.current;
    moveTo({ s: v.s, ox: v.ox + e.clientX - d.x, oy: v.oy + e.clientY - d.y });
    drag.current = { x: e.clientX, y: e.clientY };
  };

  // follow the panel size
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ w: Math.floor(r.width), h: Math.floor(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const seg = (ctx: CanvasRenderingContext2D, p: number[], f = 1) => {
    const { s, ox, oy } = geo.current;
    ctx.moveTo(ox + p[0] * s, oy + p[1] * s);
    ctx.lineTo(ox + (p[0] + (p[2] - p[0]) * f) * s, oy + (p[1] + (p[3] - p[1]) * f) * s);
  };

  /** Draw segments [from, to) onto ctx: burns in layer colors, travel dashed. */
  const drawRange = (ctx: CanvasRenderingContext2D, from: number, to: number, faint: boolean) => {
    ctx.lineWidth = 1;
    if (showTravel || faint) {
      ctx.strokeStyle = faint ? "rgba(54,209,255,0.10)" : "rgba(54,209,255,0.45)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      for (let i = from; i < to; i++) if (segs[i][4] < 0) seg(ctx, segs[i]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    let si = -1;
    ctx.beginPath();
    for (let i = from; i < to; i++) {
      const p = segs[i];
      if (p[4] <= 0) continue;
      if (p[5] !== si) {
        ctx.stroke();
        si = p[5];
        ctx.strokeStyle = colors[si] ?? "#fff";
        ctx.globalAlpha = faint ? 0.13 : 1;
        ctx.beginPath();
      }
      seg(ctx, p);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  };

  // (re)build the base and reset "done" when the job, size or options change
  useEffect(() => {
    const c = cv.current;
    if (!c || !size.w || !size.h) return;
    const dpr = pixelRatio();
    const fs = Math.min((size.w - 30) / machine.bedW, (size.h - 30) / machine.bedH);
    const v = view ?? { s: fs, ox: (size.w - machine.bedW * fs) / 2, oy: (size.h - machine.bedH * fs) / 2 };
    const s = v.s;
    geo.current = { s, ox: v.ox, oy: v.oy, w: size.w, h: size.h, dpr };
    live.current = null;
    c.style.transform = "";
    base.current ??= document.createElement("canvas");
    done.current ??= document.createElement("canvas");
    for (const el of [c, base.current, done.current]) {
      el.width = size.w * dpr;
      el.height = size.h * dpr;
    }
    c.style.width = `${size.w}px`;
    c.style.height = `${size.h}px`;
    const b = base.current!.getContext("2d")!;
    b.setTransform(dpr, 0, 0, dpr, 0, 0);
    b.fillStyle = themeColor("canvas-bg");
    b.fillRect(0, 0, size.w, size.h);
    b.fillStyle = themeColor("bed");
    b.fillRect(geo.current.ox, geo.current.oy, machine.bedW * s, machine.bedH * s);
    drawRange(b, 0, segs.length, true);
    const d = done.current!.getContext("2d")!;
    d.setTransform(dpr, 0, 0, dpr, 0, 0);
    d.clearRect(0, 0, size.w, size.h);
    doneIdx.current = 0;
    paint(t);
  }, [out, size, machine, showTravel, colors, themeSeq, view]);

  /** Bring the "done" layer up to time t and composite. */
  const paint = (time: number) => {
    const c = cv.current, b = base.current, d = done.current;
    if (!c || !b || !d) return;
    const { dpr, w, h } = geo.current;
    const idx = segAt(segs, time); // segments before idx are finished; idx is in progress
    const dctx = d.getContext("2d")!;
    if (idx < doneIdx.current) {
      dctx.clearRect(0, 0, w, h);
      doneIdx.current = 0;
    }
    if (idx > doneIdx.current) {
      drawRange(dctx, doneIdx.current, idx, false);
      doneIdx.current = idx;
    }
    const ctx = c.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(b, 0, 0);
    ctx.drawImage(d, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // the move in progress, part-drawn, and the head
    const cur = segs[Math.min(idx, segs.length - 1)];
    if (!cur) return;
    const t0 = idx > 0 ? segs[idx - 1][6] : 0;
    const f = idx >= segs.length ? 1 : Math.min(1, Math.max(0, (time - t0) / Math.max(1e-9, cur[6] - t0)));
    if (cur[4] > 0 && idx < segs.length) {
      ctx.strokeStyle = colors[cur[5]] ?? "#fff";
      ctx.lineWidth = 1;
      ctx.beginPath();
      seg(ctx, cur, f);
      ctx.stroke();
    }
    const { s, ox, oy } = geo.current;
    const hx = ox + (cur[0] + (cur[2] - cur[0]) * f) * s, hy = oy + (cur[1] + (cur[3] - cur[1]) * f) * s;
    ctx.strokeStyle = themeColor("canvas-ink");
    ctx.fillStyle = cur[4] > 0 && f < 1 ? "#ff5a2a" : "rgba(255,255,255,0.25)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(hx, hy, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  };

  useEffect(() => paint(t), [t]);

  // playback
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const rate = speed || Math.max(1, total / 20); // Auto: the whole job in about 20 s
    const step = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setT((v) => {
        const n = v + dt * rate;
        if (n >= total) {
          setPlaying(false);
          return total;
        }
        return n;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, total]);

  // not where it's drawn: say so, or it looks like a mistake (PiLight#179)
  const movedTo = !out.moved || Math.hypot(...out.moved) < 0.01 ? null
    : machine.startFrom?.mode === "current" ? tr("Shown at the laser's head, not where it's drawn (Start from: Current position).")
    : machine.startFrom?.mode === "user" ? tr("Shown at the origin you set, not where it's drawn (Start from: User origin).") : null;
  const idx = Math.min(segAt(segs, t), segs.length - 1);
  const layerName = idx >= 0 && segs[idx] ? fullName(doc.layers, out.layerIds[segs[idx][5]]) : undefined;
  const pct = total > 0 ? Math.round((t / total) * 100) : 100;
  return (
    <div className="job-preview">
      {movedTo && (
        <div className="job-preview-moved">
          <span>{movedTo}</span>
          <button className="btn small" onClick={() => patchMachine({ startFrom: { ...machine.startFrom, mode: "absolute" } })}>{tr("Use Absolute")}</button>
        </div>
      )}
      <div className="job-preview-canvas" ref={wrap} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)} onDoubleClick={fitAll}
        title={tr("Pinch or ⌘ / Ctrl + scroll to zoom, drag to move around, double-click to see it all")}>
        <canvas ref={cv} />
        {view && <button className="btn small job-preview-fit" onClick={fitAll}>{tr("Fit")}</button>}
      </div>
      <div className="timeline">
        <button
          className="btn small"
          disabled={!total}
          onClick={() => {
            if (!playing && t >= total) setT(0);
            setPlaying(!playing);
          }}
          title={playing ? tr("Pause") : tr("Play the job in cut order")}
        >
          {playing ? "❚❚" : "▶"}
        </button>
        <input
          type="range"
          className="grow"
          min={0}
          max={total || 1}
          step={total / 2000 || 0.01}
          value={t}
          onChange={(e) => {
            setPlaying(false);
            setT(Number(e.target.value));
          }}
        />
        <PopSelect className="auto" value={String(speed)} onChange={(v) => setSpeed(Number(v))} hint={tr("Playback speed")} options={SPEEDS.map(([v, l]) => ({ value: String(v), label: l }))} />
        <label className="toggle" title={tr("Show laser-off travel moves")}>
          <input type="checkbox" checked={showTravel} onChange={(e) => setShowTravel(e.target.checked)} />{" "}{tr("Travel")}</label>
      </div>
      <div className="timeline-info">
        <b>{fmtTime(t)}</b>{" "}{tr("of")}{" "}{fmtTime(total)} · {pct}% · {fmtTime(Math.max(0, total - t))}{" "}{tr("left")}{layerName ? ` · ${layerName}` : ""}
        {out.previewOf ? <span title={tr("The job has {v} moves. The laser burns every row; the preview shows some of them, from all of the job.", { v: String(out.previewOf.toLocaleString()) })}>{" "}{tr("· showing about 1 row in")}{" "}{Math.max(2, Math.round(out.previewOf / segs.length))}</span> : null}
      </div>
    </div>
  );
}
