// The arrows that move the head, with Home in the middle, and how far each press goes: in the Move pane and in
// Print & Cut.
import { home, jog } from "../lib/actions";
import { linkCaps } from "../lib/caps";
import { t } from "../lib/i18n";
import { useStore } from "../lib/store";

export function JogArrows({ step }: { step: number }) {
  const fixed = useStore((s) => linkCaps(s).noJog);
  const connected = useStore((s) => s.connected) && !fixed;
  const feed = useStore((s) => Math.min(s.machine?.maxRate ?? 3000, 3000));
  return (
    <div className="jog-pad" title={fixed ? t("PiLight can't move this laser's head.") : undefined}>
      <span />
      <button disabled={!connected} onClick={() => jog(0, -1, step, feed)}>▲</button>
      <span />
      <button disabled={!connected} onClick={() => jog(-1, 0, step, feed)}>◀</button>
      <button className="jog-home" disabled={!connected} onClick={home} title={fixed ? undefined : t("Home ($H)")}>⌂</button>
      <button disabled={!connected} onClick={() => jog(1, 0, step, feed)}>▶</button>
      <span />
      <button disabled={!connected} onClick={() => jog(0, 1, step, feed)}>▼</button>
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
