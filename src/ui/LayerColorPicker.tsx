// The layer color picker. No two layers on a page may share a color, so colors another layer
// already has are shown crossed out and can't be picked (a custom color that's taken is refused).

import { useWin } from "../lib/panelsWindow";
import { t as tr } from "../lib/i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Layer } from "../lib/types";
import { toast } from "../lib/store";
import { layerWithColor, normColor, PICKER_COLUMNS } from "../lib/layerColors";
import { LB_LAYERS, lbColor, lbName } from "../lib/lbrn";
import "./LayerColorPicker.css";

export function LayerColorPicker({ layer, layers, onPick }: { layer: Layer; layers: Layer[]; onPick: (color: string) => void }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const mine = normColor(layer.color);
  const win = useWin();

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const w = 248;
    setAt({ left: Math.max(8, Math.min(r.left, win.innerWidth - w - 8)), top: r.bottom + 4 });
  }, [open]);
  // it's tall: moved up when it would run off the window
  useLayoutEffect(() => {
    const h = pop.current?.offsetHeight;
    if (at && h && at.top + h > win.innerHeight - 8) {
      const top = Math.max(8, win.innerHeight - h - 8);
      if (top !== at.top) setAt({ ...at, top });
    }
  }, [at]);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !btn.current?.contains(t)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    win.addEventListener("pointerdown", down, true);
    win.addEventListener("keydown", key);
    return () => { win.removeEventListener("pointerdown", down, true); win.removeEventListener("keydown", key); };
  }, [open]);

  /** Use `c` unless another layer has it. */
  const pick = (c: string, close: boolean) => {
    const other = layerWithColor(layers, c, layer.id);
    if (other) return toast(tr("“{name}” already uses that color. Each layer needs a color of its own.", { name: String(other.name) }), "error");
    onPick(normColor(c));
    if (close) setOpen(false);
  };

  const swatch = (c: string, name: string) => {
    const other = layerWithColor(layers, c, layer.id);
    return (
      <button
        key={name}
        className={`lcp-swatch ${c === mine ? "on" : ""} ${other ? "taken" : ""}`}
        style={{ background: c }}
        disabled={!!other}
        aria-disabled={!!other}
        title={other ? tr("Used by “{name}”", { name: String(other.name) }) : c === mine ? tr("This layer's color") : name}
        onClick={() => pick(c, true)}
      />
    );
  };

  return (
    <>
      <button ref={btn} className="lcp-button" style={{ background: layer.color }} title={tr("Layer color")} onClick={() => setOpen((o) => !o)} />
      {open && at && createPortal(
        <div ref={pop} className="lcp-pop" style={{ left: at.left, top: at.top }}>
          <div className="lcp-grid lcp-columns">{PICKER_COLUMNS.flat().map((c) => swatch(c, c))}</div>
          <div className="lcp-title">{tr("LightBurn's colors")}</div>
          <div className="lcp-grid">{LB_LAYERS.map((i) => swatch(lbColor(i), `${lbName(i)} · ${lbColor(i)}`))}</div>
          <label className="lcp-custom" title={tr("Any other color (one no other layer uses)")}>
            <input type="color" value={layer.color} onChange={(e) => pick(e.target.value, false)} />
            <span>{tr("Custom color…")}</span>
          </label>
          <div className="lcp-note">{tr("Crossed-out colors are used by other layers on this page.")}</div>
        </div>,
        win.document.body,
      )}
    </>
  );
}
