import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useWin } from "../lib/panelsWindow";
import { createPortal } from "react-dom";
import { holdHistory, useStore } from "../lib/store";
import { displayDigits, fromDisplay, niceStep, pickedUnits, speedUnitFor, toDisplay, unitChoices, unitLabel, type SpeedUnit, type Units } from "../lib/units";
import { setFieldUnit, usePrefs } from "../lib/prefs";
import { t } from "../lib/i18n";

interface NumProps {
  label: string;
  /** internal unit: "mm" fields follow the inch / mm preference, "mm/s" fields the laser's speed unit */
  unit?: string;
  /** speed unit to show instead of the current laser's (Device Settings shows the laser being edited) */
  speedUnit?: SpeedUnit;
  /** clicking the unit picks another one for this field, remembered under this name; fields with the same name switch
   *  together */
  pick?: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  hint?: string;
  digits?: number;
  /** ▲ / ▼ buttons to step the value (typing still works; held down they repeat); on unless false */
  spin?: boolean;
  /** greyed out and can't be changed (e.g. while the setting it belongs to is off) */
  disabled?: boolean;
  /** a value that means "not filled in yet": shown as an empty field with `placeholder`, and clearing the field sets it
   *  (a reading the user still has to take, so a 0 isn't left in by mistake) */
  blank?: number;
  placeholder?: string;
  /** each value as it's typed, before Enter / blur sets it (a live preview); only ones within min and max */
  onTyping?: (v: number) => void;
}

/** Numeric input that commits on Enter / blur (one undo step per edit). */
/** The speed unit for the current mm / inch and per second / per minute preferences. */
export function useSpeedUnit(pick?: string, usual?: SpeedUnit): SpeedUnit {
  const u = useStore((s) => s.units);
  const prefs = usePrefs();
  return pickedUnits("mm/s", pick && prefs.fieldUnits[pick], u, usual ?? speedUnitFor(u, prefs)).su;
}

/** The length unit shown for a field that has its own picked one (`pick`). */
export function useLengthUnit(pick: string): Units {
  const u = useStore((s) => s.units);
  return pickedUnits("mm", usePrefs().fieldUnits[pick], u, "mm/s").u;
}

export function Num(props: NumProps) {
  const baseU = useStore((s) => s.units);
  const laserSu = useSpeedUnit();
  const baseSu = props.speedUnit ?? laserSu;
  const prefs = usePrefs();
  const { u, su } = pickedUnits(props.unit, props.pick && prefs.fieldUnits[props.pick], baseU, baseSu);
  const choices = props.pick ? unitChoices(props.unit) : [];
  const usual = unitLabel(props.unit, baseU, baseSu);
  const unitPick = choices.length > 0 && (
    <span className="unit-pick" onClick={(e) => e.preventDefault()}>
      <PopSelect
        className="unit"
        value={unitLabel(props.unit, u, su)!}
        options={choices.map((c) => ({ value: c, label: c, detail: c === usual ? t("default") : undefined }))}
        onChange={(c) => setFieldUnit(props.pick!, c === usual ? null : c)}
        hint={t("Click to show this in another unit")}
      />
    </span>
  );
  const converts = props.unit === "mm/s" ? su !== "mm/s" : props.unit === "mm" && u === "in";
  if (!converts) return <NumField {...props} unitPick={unitPick} />;
  // the field works in the shown unit (inches, mm/min, in/min …); values go back in mm or mm/s
  const td = (v: number) => toDisplay(v, props.unit, u, su);
  return (
    <NumField
      {...props}
      unitPick={unitPick}
      digits={undefined}
      unit={unitLabel(props.unit, u, su)}
      value={td(props.value)}
      blank={props.blank != null ? td(props.blank) : undefined}
      min={props.min != null ? td(props.min) : undefined}
      max={props.max != null ? td(props.max) : undefined}
      step={niceStep(td(props.step ?? 1))}
      precision={displayDigits(props.unit, u, su)}
      onChange={(v) => props.onChange(fromDisplay(v, props.unit, u, su))}
      onTyping={props.onTyping && ((v) => props.onTyping!(fromDisplay(v, props.unit, u, su)))}
    />
  );
}

function NumField(props: NumProps & { precision?: number; unitPick?: ReactNode }) {
  const p = 10 ** (props.precision ?? 3);
  const num = (v: number) => (props.digits != null ? v.toFixed(props.digits) : String(Math.round(v * p) / p));
  const fmt = (v: number) => (props.blank != null && v === props.blank ? "" : num(v));
  const [text, setText] = useState(fmt(props.value));
  useEffect(() => setText(fmt(props.value)), [props.value, props.unit]);
  const commit = () => {
    // untouched text: don't write back a rounded copy of the value
    if (text === fmt(props.value)) return;
    if (props.blank != null && !text.trim()) {
      if (props.value !== props.blank) props.onChange(props.blank);
      return;
    }
    let v = parseFloat(text);
    if (isNaN(v)) return setText(fmt(props.value));
    if (props.min != null) v = Math.max(props.min, v);
    if (props.max != null) v = Math.min(props.max, v);
    if (v !== props.value) props.onChange(v);
    else setText(fmt(v));
  };
  const typed = (s: string) => {
    const v = parseFloat(s);
    if (props.onTyping && !isNaN(v) && v >= (props.min ?? -Infinity) && v <= (props.max ?? Infinity)) props.onTyping(v);
  };
  // the latest text and props, for a held spinner button (its timer outlives the render that started it)
  const live = useRef({ text, props });
  live.current = { text, props };
  /** step up (+1) or down (-1) from what's typed; Shift steps ten times as far */
  const nudge = (dir: 1 | -1, big: boolean) => {
    const { text, props } = live.current;
    let v = (parseFloat(text) || 0) + (props.step ?? 1) * (big ? 10 : 1) * dir;
    if (props.min != null) v = Math.max(props.min, v);
    if (props.max != null) v = Math.min(props.max, v);
    v = Math.round(v * p) / p;
    live.current.text = fmt(v);
    setText(fmt(v));
    props.onChange(v);
  };
  // a spinner button held down repeats (the user, 2026-12-08): after 0.4 s, 12 steps a second, 30 after 2 s; the
  // whole hold is one undo step
  const win = useWin();
  const hold = useRef<{ timer: number; stop: () => void } | null>(null);
  const stopHold = () => hold.current?.stop();
  useEffect(() => stopHold, []);
  const startHold = (dir: 1 | -1, big: boolean) => {
    stopHold();
    const release = holdHistory();
    const began = Date.now();
    nudge(dir, big);
    const tick = () => {
      nudge(dir, big);
      h.timer = window.setTimeout(tick, Date.now() - began > 2000 ? 33 : 80);
    };
    const h = {
      timer: window.setTimeout(tick, 400),
      stop: () => {
        window.clearTimeout(h.timer);
        win.removeEventListener("pointerup", h.stop);
        win.removeEventListener("blur", h.stop);
        hold.current = null;
        release();
      },
    };
    win.addEventListener("pointerup", h.stop);
    win.addEventListener("blur", h.stop);
    hold.current = h;
  };
  return (
    <label className={`field${props.disabled ? " disabled" : ""}`} title={props.hint}>
      <span className="field-label">{props.label}</span>
      <span className="field-input">
        <input
          type="text"
          inputMode="decimal"
          disabled={props.disabled}
          value={text}
          placeholder={props.placeholder}
          onChange={(e) => { setText(e.target.value); typed(e.target.value); }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              nudge(e.key === "ArrowUp" ? 1 : -1, e.shiftKey);
            }
          }}
        />
        {props.unitPick || (props.unit && <em>{props.unit}</em>)}
        {props.spin !== false && (
          <span className="num-spin">
            {([[1, "▲", t("Larger")], [-1, "▼", t("Smaller")]] as const).map(([dir, glyph, tip]) => (
              <button
                key={dir}
                type="button"
                tabIndex={-1}
                title={tip}
                disabled={props.disabled}
                // keep the caret where it is, and don't let the label focus the field
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => e.preventDefault()}
                onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); startHold(dir, e.shiftKey); }}
                onPointerLeave={stopHold}
                onPointerCancel={stopHold}
              >
                {glyph}
              </button>
            ))}
          </span>
        )}
      </span>
    </label>
  );
}

export function Select<T extends string>(props: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void; hint?: string }) {
  return <PopSelect label={props.label} value={props.value} hint={props.hint} options={props.options.map(([value, label]) => ({ value, label }))} onChange={(v) => props.onChange(v as T)} />;
}

export function Toggle(props: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className="toggle" title={props.hint}>
      <input type="checkbox" checked={props.value} onChange={(e) => props.onChange(e.target.checked)} />
      <span>{props.label}</span>
    </label>
  );
}

/** A titled block of a pane; with no title (and nothing on the right) it has no header line. */
export function Section(props: { title?: string; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel-section ${props.className ?? ""}`}>
      {(props.title || props.right) && (
        <header>
          {props.title && <h3>{props.title}</h3>}
          {props.right}
        </header>
      )}
      {props.children}
    </section>
  );
}

export function Segmented<T extends string>(props: { value: T; options: ([T, string] | [T, string, string])[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented">
      {props.options.map(([v, l, tip]) => (
        <button key={v} className={v === props.value ? "on" : ""} title={tip} onClick={() => props.onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

/** A drop-down drawn by PiLight (not the system's pop-up menu): a button showing the choice, and a list over the
 *  window (portal, so a scrolling dialog doesn't clip it) below the button, or above when it doesn't fit.
 *  Each option may carry gray detail text on the right. Arrow keys, Enter and Esc work; a click elsewhere closes it. */
/** `icon`: a small picture before the label (in the list and on the button), e.g. a theme's colors */
export interface PopOption { value: string; label: string; detail?: string; group?: string; disabled?: boolean; icon?: ReactNode }

/** Is this in an open drop-down's list? The list is outside the pop-up panel its button is in, so a panel that closes on a
 *  click elsewhere asks this first. */
export const inPopList = (at: EventTarget | null) => !!(at as Element | null)?.closest?.(".pop-list");

export function PopSelect(props: {
  label?: string;
  value: string;
  /** `group` starts a titled section where it changes; `disabled` options are shown grayed out */
  options: PopOption[];
  placeholder?: string;
  onChange: (v: string) => void;
  hint?: string;
  disabled?: boolean;
  /** extra class on the button ("auto" = as wide as its text, for toolbars; "grow" in a row; "unit" = bare text, no arrow) */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const win = useWin();
  const [hi, setHi] = useState(0);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight: number }>({ left: 0, width: 0, maxHeight: 300 });
  const cur = props.options.find((o) => o.value === props.value);
  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const below = win.innerHeight - r.bottom - 12, above = r.top - 12;
    const want = Math.min(320, props.options.length * 30 + 12);
    // a unit's list is wider than its button: kept inside the window
    const left = props.className === "unit" ? Math.max(4, Math.min(r.left, win.innerWidth - 150)) : r.left;
    setAt(below >= want || below >= above
      ? { left, width: r.width, top: r.bottom + 4, maxHeight: Math.max(80, Math.min(320, below)) }
      : { left, width: r.width, bottom: win.innerHeight - r.top + 4, maxHeight: Math.max(80, Math.min(320, above)) });
  }, [open, props.options.length]);
  useEffect(() => {
    if (!open) return;
    const f = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btn.current?.contains(t) && !pop.current?.contains(t)) setOpen(false);
    };
    // scrolling what's behind it, or resizing the window, would leave the list away from its button
    const away = (e: Event) => { if (!pop.current?.contains(e.target as Node)) setOpen(false); };
    const resize = () => setOpen(false);
    win.document.addEventListener("mousedown", f);
    win.document.addEventListener("scroll", away, true);
    win.addEventListener("resize", resize);
    return () => {
      win.document.removeEventListener("mousedown", f);
      win.document.removeEventListener("scroll", away, true);
      win.removeEventListener("resize", resize);
    };
  }, [open, win]);
  const pick = (v: string) => { setOpen(false); if (v !== props.value) props.onChange(v); btn.current?.focus(); };
  const usable = (i: number) => !!props.options[i] && !props.options[i].disabled;
  const show = () => {
    if (props.disabled) return;
    const i = props.options.findIndex((o) => o.value === props.value);
    setHi(usable(i) ? i : Math.max(0, props.options.findIndex((o) => !o.disabled)));
    setOpen(true);
    // WebKit (macOS) doesn't focus a button on click, so the arrow keys would scroll the panel behind (closing the list)
    btn.current?.focus({ preventScroll: true });
  };
  const button = (
    <button
      ref={btn}
      type="button"
      className={`pop-select${props.className ? " " + props.className : ""}`}
      title={props.hint}
      disabled={props.disabled}
      onClick={() => (open ? setOpen(false) : show())}
      onKeyDown={(e) => {
        // the list's own keys stay here: the arrows would also nudge what's selected on the design
        if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation();
        if (!open) {
          if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === " " || e.key === "Enter") { e.preventDefault(); show(); }
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const d = e.key === "ArrowDown" ? 1 : -1;
          let n = hi + d;
          while (n >= 0 && n < props.options.length && !usable(n)) n += d;
          if (!usable(n)) return;
          setHi(n);
          pop.current?.querySelector(`[data-i="${n}"]`)?.scrollIntoView({ block: "nearest" });
        }
        if (e.key === "Enter" && usable(hi)) { e.preventDefault(); pick(props.options[hi].value); }
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); }
      }}
    >
      {cur?.icon}
      <span className={cur ? "" : "pop-placeholder"}>{cur ? cur.label : (props.placeholder ?? t("Choose…"))}</span>
      {cur?.detail && props.className !== "unit" && <span className="pop-detail">{cur.detail}</span>}
      {props.className !== "unit" && <span className="caret">▾</span>}
    </button>
  );
  return (
    <>
      {props.label ? (
        <div className="field">
          <span className="field-label">{props.label}</span>
          {button}
        </div>
      ) : button}
      {open && createPortal(
        <div ref={pop} className="pop-list" style={{ position: "fixed", left: at.left, minWidth: at.width, top: at.top, bottom: at.bottom, maxHeight: at.maxHeight }}>
          {props.options.map((o, i) => (
            <Fragment key={`${o.value}-${i}`}>
              {o.group != null && o.group !== props.options[i - 1]?.group && <div className="pop-group">{o.group}</div>}
              <div
                data-i={i}
                className={`pop-row${o.value === props.value ? " on" : ""}${i === hi ? " hi" : ""}${o.disabled ? " off" : ""}${o.group != null ? " in-group" : ""}`}
                onMouseEnter={() => !o.disabled && setHi(i)}
                onMouseDown={(e) => { e.preventDefault(); if (!o.disabled) pick(o.value); }}
              >
                <span className="pop-check">{o.value === props.value ? "✓" : ""}</span>
                {o.icon}
                <span className="pop-label">{o.label}</span>
                {o.detail && <span className="pop-detail">{o.detail}</span>}
              </div>
            </Fragment>
          ))}
        </div>,
        win.document.body,
      )}
    </>
  );
}
