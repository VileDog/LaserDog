import { t } from "../lib/i18n";
import { lazy, Suspense, useEffect } from "react";
import { JobPreview } from "./JobPreview";
import { runKey } from "../lib/runOnly";
import { useStore } from "../lib/store";
import { exportMachineFile, generateNow } from "../lib/actions";
import { fmtTime } from "./LaserPanel";
import { driverOf } from "../lib/pidev/drivers";
import { isPlasma } from "../lib/plasma";

// 3D, so only loaded for a plasma cutter
const PlasmaSim = lazy(() => import("./PlasmaSim"));

const MAX_LINES = 4000;

export function GcodeView() {
  const out = useStore((s) => s.output);
  const doc = useStore((s) => s.doc);
  const outFor = useStore((s) => s.outputFor);
  const key = useStore(runKey);
  const outKey = useStore((s) => s.outputKey);
  const machine = useStore((s) => s.machine);
  const drivers = useStore((s) => s.drivers);
  const generating = useStore((s) => s.generating);
  const genError = useStore((s) => s.genError);

  useEffect(() => {
    if (outFor !== doc || outKey !== key || !out) generateNow();
  }, [doc, machine, key]);


  const lines = out?.gcode.split("\n") ?? [];
  // the laser's plug-in (by driver id, else by controller)
  const driver = drivers.find((d) => d.id === driverOf(machine)?.id) ?? drivers.find((d) => d.controller === machine?.controller);
  return (
    <div className="gcode-view">
      <div className="gcode-preview">
        {out && machine ? (isPlasma(machine) ? <Suspense fallback={null}><PlasmaSim out={out} machine={machine} doc={doc} /></Suspense> : <JobPreview out={out} machine={machine} doc={doc} />) : null}
        {generating && <div className="busy">{t("Generating…")}</div>}
      </div>
      <div className="gcode-side">
        <div className="stats">
          <div><em>{t("Estimated time")}</em><b>{out ? fmtTime(out.stats.timeS) : "—"}</b></div>
          <div><em>{t("Burn length")}</em><b>{out ? `${(out.stats.cutMm / 1000).toFixed(2)} m` : "—"}</b></div>
          <div><em>{t("Travel")}</em><b>{out ? `${(out.stats.travelMm / 1000).toFixed(2)} m` : "—"}</b></div>
          <div><em>{t("Lines")}</em><b>{out?.listedOnly ? "—" : lines.length.toLocaleString()}</b></div>
          <div><em>{t("Arcs (G2/G3)")}</em><b>{out ? out.stats.arcs.toLocaleString() : "—"}</b></div>
          <div><em>{t("File size")}</em><b>{out && !out.listedOnly ? t("{v} KB", { v: String((out.gcode.length / 1024).toFixed(out.gcode.length > 1e6 ? 0 : 1)) }) : "—"}</b></div>
        </div>
        <div className="driver-line">{t("Output driver:")}{" "}<b>{driver?.name ?? "—"}</b> {driver && !driver.ready && <span className="warn">{t("(planned — GRBL shown for simulation)")}</span>}
        </div>
        {!out && !generating && genError && <div className="warning">⚠ {genError}</div>}
        {out?.warnings.map((w, i) => <div key={i} className="warning">⚠ {w}</div>)}
        <button className="btn primary" onClick={exportMachineFile}>{t("Export machine file…")}</button>
        <pre className="gcode-text" tabIndex={-1}>
          {lines.slice(0, MAX_LINES).join("\n")}
          {lines.length > MAX_LINES && t("… {v} more lines (export to see all)", { v: String((lines.length - MAX_LINES).toLocaleString()) })}
        </pre>
      </div>
    </div>
  );
}
