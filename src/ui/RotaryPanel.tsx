import { rotaryTest } from "../lib/actions";
import { openCalibrate } from "./CalibrateDialog";
import { rotarySteps, rotaryStepsPatch } from "../lib/rotarySteps";
import { patchMachine } from "../lib/machineSettings";
import { useStore } from "../lib/store";
import { fmtLenU } from "../lib/units";
import type { Rotary } from "../lib/types";
import { Num, Section, Segmented, Toggle } from "./fields";
import { t } from "../lib/i18n";

export function RotaryPanel() {
  const m = useStore((s) => s.machine)!;
  const units = useStore((s) => s.units);
  const connected = useStore((s) => s.connected);
  const r = m.rotary;
  // galvo cards turn the motor by steps, strip by strip; gantries move the Y port or an A axis
  const galvo = m.motion === "galvo";
  const set = (p: Partial<Rotary>) => patchMachine({ rotary: { ...r, ...p } });
  const surfacePerTurn = Math.PI * (r.kind === "roller" ? r.rollerDiameter : r.objectDiameter);
  const perTurn = galvo ? rotarySteps(r) : r.axis === "y" ? rotarySteps(r) / Math.max(r.yStepsPerMm, 1e-9) : 360;
  const k = perTurn / Math.max(surfacePerTurn, 1e-9);
  const circ = Math.PI * r.objectDiameter;
  return (
    <Section right={<Toggle label={t("On")} value={r.enabled} onChange={(enabled) => set({ enabled })} />}>
      {!r.enabled ? (
        <div className="muted-text">{t("Engrave cylindrical objects — tumblers, glasses, rolling pins. Turn on when the rotary attachment is fitted.")}</div>
      ) : (
        <>
          <div className="grid2">
            <div>
              <span className="field-label">{t("Type")}</span>
              <Segmented<Rotary["kind"]> value={r.kind} onChange={(kind) => set({ kind })} options={[["roller", t("Roller")], ["chuck", t("Chuck")]]} />
            </div>
            {!galvo && (
              <div>
                <span className="field-label">{t("Connected to")}</span>
                <Segmented<Rotary["axis"]> value={r.axis} onChange={(axis) => set({ axis })} options={[["y", t("Y port")], ["a", t("A axis")]]} />
              </div>
            )}
            <Num label={t("Object diameter")} unit="mm" value={r.objectDiameter} min={1} step={1} onChange={(objectDiameter) => set({ objectDiameter })} hint={t("Measure where you'll engrave — tapered tumblers differ top to bottom")} />
            <Num label={t("Object circumference")} unit="mm" value={circ} min={Math.PI} step={1} onChange={(c) => set({ objectDiameter: c / Math.PI })} hint={t("Or wrap a tape or a strip of paper round it where you'll engrave — the diameter follows")} />
            {r.kind === "roller" && <Num label={t("Roller diameter")} unit="mm" value={r.rollerDiameter} min={1} step={0.5} onChange={(rollerDiameter) => set({ rollerDiameter })} hint={t("The driven roller the object rests on")} />}
            {galvo && (
              <div>
                <span className="field-label">{t("The object lies")}</span>
                <Segmented<"lr" | "fb"> value={r.frontToBack ? "fb" : "lr"} onChange={(v) => set({ frontToBack: v === "fb" })} options={[["lr", t("Left to right")], ["fb", t("Front to back")]]} />
              </div>
            )}
            {galvo && (
              <>
                <Num label={r.kind === "chuck" ? t("Chuck steps per rotation") : t("Roller steps per rotation")} value={rotarySteps(r)} min={1} step={100} onChange={(v) => set(rotaryStepsPatch(r, v))} hint={t("Motor steps for one turn of the roller/chuck, incl. microstepping and gearing (from the rotary's manual)")} />
                <Num label={t("Split size")} unit="mm" value={r.stripWidth ?? 5} min={0.5} step={1} onChange={(stripWidth) => set({ stripWidth })} hint={t("The design is burned in slices this wide (round the object), each across the middle of the field, turning the object between them. Smaller follows the curve more closely.")} />
              </>
            )}
            {!galvo && r.axis === "y" && (
              <>
                <Num label={r.kind === "chuck" ? t("Chuck steps per rotation") : t("Roller steps per rotation")} value={rotarySteps(r)} min={1} step={100} onChange={(v) => set(rotaryStepsPatch(r, v))} hint={t("Motor steps for one turn of the roller/chuck, incl. microstepping and gearing (from the rotary's manual)")} />
                <Num label={t("Y steps per mm")} value={r.yStepsPerMm} min={1} step={1} onChange={(yStepsPerMm) => set({ yStepsPerMm })} hint={t("Your controller's Y setting ($101 on GRBL) — leave it as it is for flat work")} />
              </>
            )}
          </div>
          <Toggle label={t("Reverse direction")} value={r.reverse} onChange={(reverse) => set({ reverse })} hint={t("Tick if the design comes out mirrored round the object")} />
          <div className="row">
            {/* galvos: Calibrate Laser… ▸ Rotary position frames the line jobs burn on (the user, 2026-12-11) */}
            {galvo && (
              <button className="btn small" disabled={!connected} onClick={() => openCalibrate("rotaryLine")} title={connected ? t("Frame a red line where rotary jobs burn, to set the rotary under it") : t("Connect to the laser first")}>
                {t("Position Rotary…")}
              </button>
            )}
            <button className="btn small" disabled={!connected} onClick={rotaryTest} title={connected ? t("Turn the object once round, then back to where it started. Mark the object first: the mark should come right round to where it began.") : t("Connect to the laser first")}>
              {t("Test rotation")}
            </button>
            <button className="btn small" disabled={!connected} onClick={() => openCalibrate("rotary")} title={connected ? undefined : t("Connect to the laser first")}>
              {t("Calibrate Scale…")}
            </button>
          </div>
          <div className="muted-text">
            {t("Fits {len} of design height once round · 1 {units} on the surface = {k} {travel}.", {
              len: fmtLenU(circ, units, units === "in" ? 2 : 1),
              units,
              k: (galvo ? (units === "in" ? k * 25.4 : k) : r.axis === "y" ? k : units === "in" ? k * 25.4 : k).toFixed(galvo ? 1 : 4),
              travel: galvo ? t("motor steps") : r.axis === "y" ? t("{units} of Y travel", { units }) : "°",
            })}
            {r.kind === "roller" ? " " + t("With rollers only the roller size sets the scale; the object size sets how much fits.") : ""}
          </div>
        </>
      )}
    </Section>
  );
}
