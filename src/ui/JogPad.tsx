// The arrows that move the head, with Home in the middle, and how far each press goes: in the Move pane and in
// Print & Cut. A press moves one step; on GRBL lasers, holding an arrow keeps the head moving.
import { useEffect, useRef } from "react";
import { canHoldJog, home, jog, startHoldJog, stopHoldJog } from "../lib/actions";
import { linkCaps } from "../lib/caps";
import { t } from "../lib/i18n";
import { useStore } from "../lib/store";

/** An arrow held this long isn't a press any more, ms. */
const HELD_MS = 300;

export function Arrow({ dx, dy, step, feed, disabled, children, keepFire = false }: {
  dx: number; dy: number; step: number; feed: number; disabled: boolean; children: string; keepFire?: boolean;
}) {
  const holds = useStore(canHoldJog);
  const timer = useRef(0);
  const pressed = useRef<number | null>(null);
  const held = useRef(false);
  const letGo = () => {
    clearTimeout(timer.current);
    pressed.current = null;
    if (held.current) stopHoldJog();
  };
  useEffect(() => {
    // the release never comes when another window takes over
    const hide = () => {
      if (pressed.current !== null) held.current = true;
      letGo();
    };
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
      letGo();
    };
  }, []);
  return (
    <button
      disabled={disabled}
      title={holds ? t("Click to move one step. Hold to keep moving.") : undefined}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary || pressed.current !== null) return;
        held.current = false;
        if (!holds) return;
        pressed.current = e.pointerId;
        e.currentTarget.setPointerCapture(e.pointerId);
        clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          held.current = true;
          startHoldJog(dx, dy, feed, keepFire);
        }, HELD_MS);
      }}
      onPointerUp={(e) => { if (pressed.current === e.pointerId) letGo(); }}
      onPointerCancel={(e) => {
        if (pressed.current !== e.pointerId) return;
        held.current = true;
        letGo();
      }}
      onLostPointerCapture={letGo}
      onContextMenu={(e) => holds && e.preventDefault()}
      onClick={() => {
        // the click that ends a hold isn't another step
        if (!held.current) jog(dx, dy, step, feed, keepFire);
        held.current = false;
      }}
    >
      {children}
    </button>
  );
}

export function JogArrows({ step }: { step: number }) {
  const fixed = useStore((s) => linkCaps(s).noJog);
  const connected = useStore((s) => s.connected) && !fixed;
  const feed = useStore((s) => Math.min(s.machine?.maxRate ?? 3000, 3000));
  return (
    <div className="jog-pad" title={fixed ? t("LaserDog can't move this laser's head.") : undefined}>
      <span />
      <Arrow dx={0} dy={-1} step={step} feed={feed} disabled={!connected}>▲</Arrow>
      <span />
      <Arrow dx={-1} dy={0} step={step} feed={feed} disabled={!connected}>◀</Arrow>
      <button className="jog-home" disabled={!connected} onClick={home} title={fixed ? undefined : t("Home ($H)")}>⌂</button>
      <Arrow dx={1} dy={0} step={step} feed={feed} disabled={!connected}>▶</Arrow>
      <span />
      <Arrow dx={0} dy={1} step={step} feed={feed} disabled={!connected}>▼</Arrow>
      <span />
    </div>
  );
}

export function JogSteps({ step, setStep }: { step: number; setStep: (mm: number) => void }) {
  const units = useStore((s) => s.units);
  return (
    <div className="jog-steps">
      {(units === "in" ? [[0.254, "0.01 in"], [2.54, "0.1 in"], [25.4, "1 in"], [50.8, "2 in"]] as const : [[0.1, "0.1 mm"], [1, "1 mm"], [10, "10 mm"], [50, "50 mm"]] as const).map(([s, l]) => (
        <button key={l} className={Math.abs(s - step) < 1e-9 ? "on" : ""} onClick={() => setStep(s)}>{l}</button>
      ))}
    </div>
  );
}
