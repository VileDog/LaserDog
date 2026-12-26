// Adjust Image: edit a picture's tones with a live preview of the dots the laser will burn.
// The preview comes from the same code that makes the job (Rust imgpreview.rs), at the layer's
// real line interval, so what's shown is what engraves. Changes apply on OK as one undo step.
import { pixelRatio } from "../lib/uiScale";
import { t as tr } from "../lib/i18n";
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { api } from "../lib/api";
import { commit, getState, setState, toast, useStore } from "../lib/store";
import type { Dither, ImageItem, Layer } from "../lib/types";
import { Num, Segmented, Select, Toggle, PopSelect } from "./fields";
import { fmtLen, fmtSizeU } from "../lib/units";

type Preview = Awaited<ReturnType<typeof api.imagePreview>>;
type ViewMode = "side" | "split" | "dots";

/** most dots computed for the preview (bigger jobs are previewed a little coarser) */
const MAX_DOTS = 4_000_000;
/** while a control is moving: fewer dots, so the picture keeps up; full detail once it stops */
const LIVE_DOTS = 500_000;
/** the fixed original's size, and the adjusted picture's (only used for the histogram) */
const ADJUSTED_PX = 1400;
const HIST_PX = 400;
/** a change this recent (ms) means a control is still moving */
const SETTLE_MS = 250;

const MODES: [Dither, string][] = [
  ["jarvis", tr("Jarvis dither (photos)")], ["norton", tr("Norton White Tile")], ["stucki", tr("Stucki dither")], ["floyd", tr("Floyd–Steinberg")], ["atkinson", tr("Atkinson (high contrast)")],
  ["ordered", tr("Ordered / Bayer")], ["halftone", tr("Halftone (newsprint dots)")], ["threshold", tr("Threshold (black & white)")], ["grayscale", tr("Grayscale (variable power)")], ["slices", "3D slices (relief)"],
];

// what the material looks like, and what a full burn looks like on it
const MATERIALS = {
  light: { bg: [255, 255, 255], burn: [20, 20, 20], label: tr("Light material") },
  wood: { bg: [233, 205, 160], burn: [70, 42, 20], label: tr("Wood") },
  dark: { bg: [34, 34, 36], burn: [235, 235, 230], label: tr("Dark (slate, anodized)") },
} as const;
type Material = keyof typeof MATERIALS;

const IMAGE_DEFAULTS: Partial<ImageItem> = { brightness: 0, contrast: 0, gamma: 1, invert: false, blackPoint: 0, whitePoint: 1, sharpen: 0 };

export function ImageAdjustDialog() {
  const id = useStore((s) => s.imageAdjustId);
  const item = useStore((s) => s.doc.items.find((i) => i.id === id && i.kind === "image") as ImageItem | undefined);
  const layer = useStore((s) => (item ? s.doc.layers.find((l) => l.id === item.layerId) : undefined));
  if (!id || !item || !layer) return null;
  return <Dialog key={id} original={item} originalLayer={layer} />;
}

function Dialog({ original, originalLayer }: { original: ImageItem; originalLayer: Layer }) {
  const units = useStore((s) => s.units);
  const [im, setIm] = useState<ImageItem>(original);
  const [ly, setLy] = useState<Layer>(originalLayer);
  const [prev, setPrev] = useState<Preview | null>(null);
  // the picture as imported (no adjustments): made once, never changes
  const [orig, setOrig] = useState<Preview | null>(null);
  useEffect(() => { api.imagePreview({ ...original, ...IMAGE_DEFAULTS }, originalLayer, 1, ADJUSTED_PX).then(setOrig).catch(() => {}); }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<ViewMode>("side");
  const [material, setMaterial] = useState<Material>(() => (localStorage.getItem("pilight.imgadj.material") as Material) || "light");
  const others = useStore((s) => s.doc.items.filter((i) => i.layerId === originalLayer.id && i.kind === "image" && i.id !== original.id).length);
  const up = (p: Partial<ImageItem>) => setIm((v) => ({ ...v, ...p }));
  const upL = (p: Partial<Layer>) => setLy((v) => ({ ...v, ...p }));
  const close = () => setState({ imageAdjustId: null });
  const ok = () => {
    const doc = getState().doc;
    commit({
      ...doc,
      items: doc.items.map((i) => (i.id === im.id ? im : i)),
      layers: doc.layers.map((l) => (l.id === ly.id ? ly : l)),
    });
    close();
  };
  useEffect(() => { try { localStorage.setItem("pilight.imgadj.material", material); } catch { /* private mode */ } }, [material]);

  // live preview: redraw as fast as previews can be made. While a control moves, previews use
  // fewer dots so they keep up; once it has been still for a moment, one full-detail preview.
  const want = useRef(0);
  const changedAt = useRef(0);
  const running = useRef(false);
  const latest = useRef({ im, ly });
  latest.current = { im, ly };
  const live = async () => {
    if (running.current) return; // the running loop picks up the newest settings
    running.current = true;
    setBusy(true);
    try {
      for (;;) {
        const asked = want.current;
        const moving = performance.now() - changedAt.current < SETTLE_MS;
        const { im, ly } = latest.current;
        const p = await api.imagePreview(im, ly, moving ? LIVE_DOTS : MAX_DOTS, HIST_PX);
        setPrev(p);
        setError("");
        if (asked !== want.current) continue; // changed meanwhile: go again
        if (!moving) break; // full detail of the newest settings: done
        await new Promise((r) => setTimeout(r, SETTLE_MS)); // wait to see if it's still moving
      }
    } catch (e) {
      setError(String(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  useEffect(() => {
    want.current++;
    changedAt.current = performance.now();
    live();
  }, [im, ly]);

  // Esc cancels
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, []);

  const [levelsNote, setLevelsNote] = useState("");
  const autoLevels = async () => {
    try {
      const [blackPoint, whitePoint] = await api.imageAutoLevels(im.imageId);
      up({ blackPoint, whitePoint });
      setLevelsNote(blackPoint === 0 && whitePoint === 1
        ? tr("Nothing to stretch: the picture already goes from black to white.")
        : tr("Stretched {blackPoint}–{whitePoint} % gray to black–white.", { blackPoint: String(Math.round(blackPoint * 100)), whitePoint: String(Math.round(whitePoint * 100)) }));
    } catch (e) {
      toast(String(e), "error");
    }
  };
  useEffect(() => { if (levelsNote) { const t = setTimeout(() => setLevelsNote(""), 6000); return () => clearTimeout(t); } }, [levelsNote]);

  const dpi = 25.4 / ly.interval;
  return (
    <div className="modal-back">
      <div className="modal imgadj">
        <header>
          <h2>{tr("Adjust Image")}</h2>
          <span className="muted-text imgadj-name">{im.name}</span>
          <button className="icon-btn" onClick={close} title={tr("Cancel (Esc)")}>✕</button>
        </header>
        <div className="imgadj-body">
          <div className="imgadj-view">
            <div className="row imgadj-viewbar">
              <Segmented<ViewMode> value={mode} onChange={setMode} options={[
                ["side", tr("Side by side"), tr("The picture as imported next to how it will engrave")],
                ["split", tr("Before | after"), tr("Drag the divider to compare the picture as imported with how it will engrave")],
                ["dots", tr("As engraved only"), tr("Only how it will engrave: the dots the laser burns")],
              ]} />
              <span className="spacer" />
              <PopSelect className="auto" value={material} onChange={(v) => setMaterial(v as Material)} hint={tr("Show the burn on this kind of material")} options={(Object.keys(MATERIALS) as Material[]).map((m) => ({ value: m, label: MATERIALS[m].label }))} />
            </div>
            <Viewer prev={prev} orig={orig} mode={mode} material={material} aspect={im.w / im.h} />
            <div className="row imgadj-info">
              {prev ? (
                <span>
                  {prev.realCols.toLocaleString()} × {prev.realRows.toLocaleString()}{" "}{tr("dots ·")}{" "}{fmtLen(+ly.interval.toFixed(3), units)}{" "}{tr("lines (")}{Math.round(dpi)}{" "}{tr("DPI)")}</span>
              ) : <span>{tr("Making the preview…")}</span>}
              <span className="spacer" />
              {busy && <span className="muted-text">{tr("updating…")}</span>}
              {error && <span className="err">{error}</span>}
            </div>
          </div>

          <div className="imgadj-controls">
            <div className="mini-title">{tr("Tones")}</div>
            <Histogram prev={prev} black={im.blackPoint ?? 0} white={im.whitePoint ?? 1} onChange={(blackPoint, whitePoint) => up({ blackPoint, whitePoint })} />
            <div className="row">
              <button className="btn small" onClick={autoLevels} title={tr("Stretch the darkest and lightest tones to black and white")}>{tr("Auto levels")}</button>
              <span className={levelsNote ? "imgadj-note" : "muted-text"}>{levelsNote || tr("or drag the ▲ markers")}</span>
            </div>
            <Slider label={tr("Brightness")} value={im.brightness} min={-1} max={1} step={0.01} onChange={(brightness) => up({ brightness })} />
            <Slider label={tr("Contrast")} value={im.contrast} min={-1} max={3} step={0.01} onChange={(contrast) => up({ contrast })} />
            <Slider label={tr("Gamma")} value={im.gamma} min={0.2} max={4} step={0.01} onChange={(gamma) => up({ gamma })} hint={tr("Below 1 lightens the mid-tones, above 1 darkens them")} />
            <Slider label={tr("Sharpen")} value={im.sharpen ?? 0} min={0} max={5} step={0.05} onChange={(sharpen) => up({ sharpen })} hint={tr("Brings back detail the laser spot softens. 0 = off, 1 = moderate, 2–3 = strong")} />
            {(im.sharpen ?? 0) > 0 && (
              <Slider label={tr("Sharpen radius")} unit="mm" value={im.sharpenRadius ?? 0.3} min={0.05} max={3} step={0.05} onChange={(sharpenRadius) => up({ sharpenRadius })} hint={tr("Size of the detail to sharpen — about 2–4 line intervals")} />
            )}
            <Toggle label={tr("Negative (burn the light parts)")} value={im.invert} onChange={(invert) => up({ invert })} hint={tr("For dark materials where the burn comes out light, like slate or anodized aluminum")} />

            <div className="mini-title imgadj-layer-title">{tr("Engraving · layer “")}{ly.name}”</div>
            {others > 0 && <div className="muted-text">{tr("These also change the layer's")}{" "}{others} other {others === 1 ? "image" : tr("images")}.</div>}
            <Select<Dither> label={tr("Image mode")} value={ly.dither} options={MODES} onChange={(dither) => upL({ dither })} />
            {ly.dither === "norton" && <div className="muted-text">{tr("Higher-contrast Jarvis dithering tuned for Norton White Tile.")}</div>}
            {/* one setting, two ways to say it: DPI = 25.4 ÷ line interval (mm) */}
            <Slider label={tr("Line interval")} unit="mm" value={ly.interval} min={0.02} max={1} step={0.001} digits={3} reset={originalLayer.interval}
              onChange={(interval) => upL({ interval })} hint={tr("Distance between engraved lines and dots. Bigger = fewer, coarser dots; the picture stays the same size")} />
            <Slider label={tr("DPI")} unit="dpi" value={dpi} min={25} max={1270} step={1} digits={0} reset={25.4 / originalLayer.interval}
              onChange={(d) => d > 0 && upL({ interval: Math.round((25.4 / d) * 100000) / 100000 })} hint={tr("Dots per inch: the same setting as the line interval, the other way round")} />
            {prev && <div className="muted-text">{prev.realCols.toLocaleString()} × {prev.realRows.toLocaleString()}{" "}{tr("dots across the same")}{" "}{fmtSizeU(im.w, im.h, units, units === "in" ? 2 : 1)}</div>}
            <div className="grid2">
              {ly.dither === "halftone" && (
                <>
                  <Num label={tr("Halftone cell")} unit="mm" value={ly.halftoneCell} min={0.1} step={0.05} onChange={(halftoneCell) => upL({ halftoneCell })} hint={tr("Size of each newsprint dot's cell")} />
                  <Num label={tr("Halftone angle")} unit="°" value={ly.halftoneAngle} step={1} onChange={(halftoneAngle) => upL({ halftoneAngle })} />
                </>
              )}
            </div>
          </div>
        </div>
        <footer>
          <button
            className="btn"
            onClick={() => {
              up(IMAGE_DEFAULTS);
              upL({ dither: originalLayer.dither, interval: originalLayer.interval, halftoneCell: originalLayer.halftoneCell, halftoneAngle: originalLayer.halftoneAngle });
            }}
            title={tr("Clear the tone settings, and put the image mode, line interval and DPI back to how they were when this opened")}
          >{tr("Reset")}</button>
          <span className="spacer" />
          <button className="btn" onClick={close}>{tr("Cancel")}</button>
          <button className="btn primary" onClick={ok}>{tr("OK")}</button>
        </footer>
      </div>
    </div>
  );
}

/** A slider with its number beside it. */
/** A slider with its number beside it. Typing a number applies it straight away; double-click the
 *  slider to put it back (to `reset`, or the usual neutral value). */
function Slider(props: { label: string; value: number; min: number; max: number; step: number; digits?: number; reset?: number; unit?: string; hint?: string; onChange: (v: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const digits = props.digits ?? (props.step < 0.1 ? 2 : props.step < 1 ? 1 : 0);
  const neutral = props.reset ?? (props.label === tr("Gamma") ? 1 : props.label === tr("Sharpen radius") ? 0.3 : 0);
  const typed = (t: string) => {
    setText(t);
    const v = parseFloat(t);
    if (Number.isFinite(v) && v >= props.min && v <= props.max) props.onChange(v);
  };
  const shown = text ?? props.value.toFixed(digits);
  const done = () => {
    if (text != null) {
      const v = parseFloat(text);
      if (Number.isFinite(v)) props.onChange(Math.min(props.max, Math.max(props.min, v)));
      setText(null);
    }
  };
  return (
    <label className="imgadj-slider" title={props.hint}>
      <span>{props.label}</span>
      <input type="range" min={props.min} max={props.max} step={props.step} value={props.value} onChange={(e) => props.onChange(+e.target.value)} onDoubleClick={() => props.onChange(neutral)} />
      <input type="text" inputMode="decimal" value={shown} onChange={(e) => typed(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === "Enter" && done()} />
      <em>{props.unit ?? ""}</em>
    </label>
  );
}

// ---------------------------------------------------------------- preview pictures

function b64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Gray bytes (255 = untouched) → a canvas colored as burns on the material. */
function toCanvas(bytes: Uint8Array, w: number, h: number, material: Material | "gray"): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  const data = ctx.createImageData(w, h);
  const { bg, burn } = material === "gray" ? { bg: [255, 255, 255], burn: [0, 0, 0] } : MATERIALS[material];
  // lookup table: gray → color
  const lut = new Uint8Array(256 * 3);
  for (let g = 0; g < 256; g++) for (let k = 0; k < 3; k++) lut[g * 3 + k] = Math.round(burn[k] + (bg[k] - burn[k]) * (g / 255));
  const d = data.data;
  for (let i = 0, n = w * h; i < n; i++) {
    const g = bytes[i] * 3;
    d[i * 4] = lut[g];
    d[i * 4 + 1] = lut[g + 1];
    d[i * 4 + 2] = lut[g + 2];
    d[i * 4 + 3] = 255;
  }
  ctx.putImageData(data, 0, 0);
  return c;
}

type View = { zoom: number; cx: number; cy: number }; // zoom 1 = fit; center in picture fractions

function Viewer({ prev, orig, mode, material, aspect }: { prev: Preview | null; orig: Preview | null; mode: ViewMode; material: Material; aspect: number }) {
  // as imported is always plain gray; only the engraved look takes the material's colors
  const original = useMemo(() => (orig ? toCanvas(b64(orig.adjusted), orig.aw, orig.ah, "gray") : null), [orig]);
  const pics = useMemo(() => {
    if (!prev || !original) return null;
    return { dots: toCanvas(b64(prev.dots), prev.cols, prev.rows, material), original, cols: prev.cols };
  }, [prev, original, material]);
  const [view, setView] = useState<View>({ zoom: 1, cx: 0.5, cy: 0.5 });
  const [split, setSplit] = useState(0.5);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 600, h: 400 });
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const panes = mode === "side" ? 2 : 1;
  const gap = 8;
  const pw = (size.w - gap * (panes - 1)) / panes;
  const ph = size.h;
  // fit: picture px per picture-width fraction
  const fitScale = Math.min(pw, ph * aspect) * 0.96;
  const scale = fitScale * view.zoom; // screen px for the picture's full width
  const actual = pics ? pics.cols / (fitScale * pixelRatio()) : 1; // zoom where one dot = one screen pixel

  const zoomAt = (f: number, px?: number, py?: number) => setView((v) => {
    const zoom = Math.min(64, Math.max(1, v.zoom * f));
    if (px == null || py == null) return { ...v, zoom };
    // keep the picture point under the pointer still
    const s0 = fitScale * v.zoom, s1 = fitScale * zoom;
    const ux = v.cx + (px - pw / 2) / s0, uy = v.cy + (py - ph / 2) / (s0 / aspect);
    return clampView({ zoom, cx: ux - (px - pw / 2) / s1, cy: uy - (py - ph / 2) / (s1 / aspect) });
  });
  const clampView = (v: View): View => v.zoom <= 1 ? { zoom: 1, cx: 0.5, cy: 0.5 } : { ...v, cx: Math.min(1, Math.max(0, v.cx)), cy: Math.min(1, Math.max(0, v.cy)) };

  const drag = useRef<{ x: number; y: number; v: View; split?: boolean } | null>(null);
  const down = (e: RPointerEvent<HTMLDivElement>) => {
    const r = box.current!.getBoundingClientRect();
    const onDivider = mode === "split" && Math.abs(e.clientX - r.left - split * pw) < 10;
    drag.current = { x: e.clientX, y: e.clientY, v: view, split: onDivider };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const move = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    if (d.split) {
      const r = box.current!.getBoundingClientRect();
      setSplit(Math.min(1, Math.max(0, (e.clientX - r.left) / pw)));
      return;
    }
    setView(clampView({ ...d.v, cx: d.v.cx - (e.clientX - d.x) / scale, cy: d.v.cy - (e.clientY - d.y) / (scale / aspect) }));
  };

  const pane = (which: "original" | "dots" | "split", key: string, label: string) => (
    <div className="imgadj-pane" key={key} style={{ width: pw, height: ph }}>
      <PaneCanvas pics={pics} which={which} view={view} scale={scale} aspect={aspect} w={pw} h={ph} split={split} />
      <span className="imgadj-label">{label}</span>
      {which === "split" && <span className="imgadj-label right">{tr("As engraved")}</span>}
    </div>
  );
  return (
    <div className="imgadj-stage-wrap">
      <div
        ref={box}
        className={`imgadj-stage${view.zoom > 1 ? " pan" : ""}${mode === "split" ? " split" : ""}`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={() => (drag.current = null)}
        onWheel={(e) => {
          const r = box.current!.getBoundingClientRect();
          const x = e.clientX - r.left;
          zoomAt(Math.exp(-e.deltaY * 0.002), mode === "side" && x > pw ? x - pw - gap : x, e.clientY - r.top);
        }}
        onDoubleClick={() => setView({ zoom: 1, cx: 0.5, cy: 0.5 })}
      >
        {mode === "side" && [pane("original", "o", tr("As imported")), pane("dots", "d", tr("As engraved"))]}
        {mode === "split" && pane("split", "s", tr("As imported"))}
        {mode === "dots" && pane("dots", "d", tr("As engraved"))}
        {!pics && <div className="imgadj-wait">{tr("Making the preview…")}</div>}
      </div>
      <div className="imgadj-zoom">
        <button className="btn small" onClick={() => setView({ zoom: 1, cx: 0.5, cy: 0.5 })} title={tr("Whole picture (double-click the preview)")}>{tr("Fit")}</button>
        <button className="btn small" onClick={() => setView((v) => clampView({ ...v, zoom: Math.max(1, actual) }))} title={tr("One engraved dot per screen pixel")}>{tr("1:1 dots")}</button>
        <button className="btn small" onClick={() => zoomAt(1 / 1.5)} title={tr("Zoom out (scroll wheel)")}>−</button>
        <button className="btn small" onClick={() => zoomAt(1.5)} title={tr("Zoom in (scroll wheel)")}>+</button>
        <span className="muted-text">{Math.round(view.zoom * 100)}%</span>
      </div>
    </div>
  );
}

function PaneCanvas(p: {
  pics: { dots: HTMLCanvasElement; original: HTMLCanvasElement } | null;
  which: "original" | "dots" | "split"; view: View; scale: number; aspect: number; w: number; h: number; split: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = pixelRatio();
    c.width = Math.max(1, Math.round(p.w * dpr));
    c.height = Math.max(1, Math.round(p.h * dpr));
    const ctx = c.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, p.w, p.h);
    if (!p.pics) return;
    const pw = p.scale, ph = p.scale / p.aspect;
    const x = p.w / 2 - p.view.cx * pw, y = p.h / 2 - p.view.cy * ph;
    const draw = (img: HTMLCanvasElement, crisp: boolean) => {
      ctx.imageSmoothingEnabled = !crisp;
      ctx.drawImage(img, x, y, pw, ph);
    };
    // dots stay crisp once each is bigger than a screen pixel
    const crisp = pw * dpr > p.pics.dots.width && ph * dpr > p.pics.dots.height;
    if (p.which === "original") draw(p.pics.original, false);
    else if (p.which === "dots") draw(p.pics.dots, crisp);
    else {
      draw(p.pics.dots, crisp);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, p.w * p.split, p.h);
      ctx.clip();
      draw(p.pics.original, false);
      ctx.restore();
      ctx.fillStyle = "rgba(0,0,0,0.35)";
      ctx.fillRect(p.w * p.split - 1.5, 0, 3, p.h);
      ctx.fillStyle = "#fff";
      ctx.fillRect(p.w * p.split - 0.5, 0, 1, p.h);
      ctx.beginPath();
      ctx.arc(p.w * p.split, p.h / 2, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#333";
      ctx.font = "11px system-ui";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("⇔", p.w * p.split, p.h / 2 + 0.5);
    }
    // picture outline
    ctx.strokeStyle = "rgba(128,128,128,0.6)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x - 0.5, y - 0.5, pw + 1, ph + 1);
  }, [p.pics, p.which, p.view, p.scale, p.aspect, p.w, p.h, p.split]);
  return <canvas ref={ref} style={{ width: p.w, height: p.h }} />;
}

// ---------------------------------------------------------------- histogram with levels

function Histogram({ prev, black, white, onChange }: { prev: Preview | null; black: number; white: number; onChange: (b: number, w: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const W = 260, H = 70;
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = pixelRatio();
    c.width = W * dpr;
    c.height = H * dpr;
    const ctx = c.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const css = getComputedStyle(c);
    const muted = css.getPropertyValue("--muted").trim() || "#888";
    const accent = css.getPropertyValue("--accent").trim() || "#4a9";
    // gray ramp along the bottom
    const g = ctx.createLinearGradient(0, 0, W, 0);
    g.addColorStop(0, "#000");
    g.addColorStop(1, "#fff");
    ctx.fillStyle = g;
    ctx.fillRect(0, H - 6, W, 6);
    if (!prev) return;
    const bars = (h: number[], color: string, alpha: number) => {
      const max = Math.max(1, ...h.slice(1, -1), Math.max(...h) / 4); // tall end bins don't flatten the rest
      const bw = W / h.length;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      h.forEach((v, i) => {
        const bh = Math.min(1, v / max) * (H - 10);
        ctx.fillRect(i * bw, H - 8 - bh, Math.max(1, bw - 0.5), bh);
      });
      ctx.globalAlpha = 1;
    };
    bars(prev.histSource, muted, 0.35);
    bars(prev.histAdjusted, accent, 0.8);
    // levels: shade what's clipped
    ctx.fillStyle = "rgba(0,0,0,0.25)";
    ctx.fillRect(0, 0, black * W, H - 6);
    ctx.fillRect(white * W, 0, W - white * W, H - 6);
  }, [prev, black, white]);
  const drag = useRef<"b" | "w" | null>(null);
  const at = (e: RPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  };
  const set = (v: number) => {
    if (drag.current === "b") onChange(Math.min(v, white - 0.02), white);
    else if (drag.current === "w") onChange(black, Math.max(v, black + 0.02));
  };
  return (
    <div
      className="imgadj-hist"
      title={tr("Tones in the picture: gray = original, colored = adjusted. Drag the markers to set the black and white points")}
      onPointerDown={(e) => {
        const v = at(e);
        drag.current = Math.abs(v - black) <= Math.abs(v - white) ? "b" : "w";
        e.currentTarget.setPointerCapture(e.pointerId);
        set(v);
      }}
      onPointerMove={(e) => drag.current && set(at(e))}
      onPointerUp={() => (drag.current = null)}
      onDoubleClick={() => onChange(0, 1)}
    >
      <canvas ref={ref} style={{ width: W, height: H }} />
      <span className="imgadj-mark" style={{ left: `${black * 100}%` }}>▲</span>
      <span className="imgadj-mark white" style={{ left: `${white * 100}%` }}>▲</span>
    </div>
  );
}
