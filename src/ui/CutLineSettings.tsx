// The settings of the Print & Cut line's layer, in the workflow itself (the user, 2026-12-22): the ones a cut needs. The rest
// (tabs, lead-in, perforation…) are in the Layers panel, where the layer is listed like any other.
import { useMemo } from "react";
import { isBlade, isCutter } from "../lib/blade";
import { showPane } from "../lib/dock";
import { t } from "../lib/i18n";
import { layerFieldsFor } from "../lib/pidev/layerFields";
import { setState, updateLayer, useStore } from "../lib/store";
import type { Layer } from "../lib/types";
import { BladeLayerFields } from "./BladeFields";
import { Num, Select, Toggle } from "./fields";
import { MaterialPicker } from "./LayersPanel";
import { PlasmaLayerFields } from "./PlasmaFields";

export function CutLineSettings({ layer }: { layer: Layer }) {
  const machine = useStore((s) => s.machine);
  const fields = useMemo(() => layerFieldsFor(machine), [machine]);
  const { has, range } = fields;
  const up = (p: Partial<Layer>) => updateLayer(layer.id, p);
  const more = (
    <div className="row"><button className="link-btn" onClick={() => { setState({ activeLayerId: layer.id }); showPane("layers"); }}>{t("All settings in Layers…")}</button></div>
  );
  if (isCutter(machine)) return (
    <>
      <MaterialPicker layerId={layer.id} cuts />
      {isBlade(machine) ? <BladeLayerFields layer={layer} up={up} /> : <PlasmaLayerFields layer={layer} up={up} />}
      {more}
    </>
  );
  const blueIr = has("laserSource") && machine?.controller === "bsl";
  const speed = range("speed"), power = range("power"), freq = range("frequency"), pulse = range("qPulse");
  return (
    <>
      <MaterialPicker layerId={layer.id} cuts />
      {has("laserSource") && (blueIr ? (
        <Select<"blue" | "ir"> label={t("Laser source")} value={layer.laserSource === "ir" ? "ir" : "blue"} options={[["blue", t("Blue")], ["ir", t("Infrared")]]} onChange={(laserSource) => up({ laserSource })} />
      ) : (
        <Select<"mopa" | "diode"> label={t("Laser source")} value={layer.laserSource === "diode" ? "diode" : "mopa"} options={[["mopa", t("MOPA (fiber)")], ["diode", t("Diode (blue)")]]} onChange={(laserSource) => up({ laserSource })} />
      ))}
      <div className="grid2">
        <Num label={t("Speed")} unit="mm/s" pick="layer.speed" value={layer.speed} min={Math.max(0.1, speed.min ?? 0)} max={speed.max} step={speed.step ?? 1} onChange={(v) => up({ speed: v })} />
        {has("power") && <Num label={t("Power")} unit="%" value={layer.powerMax} min={power.min ?? 0} max={power.max ?? 100} step={power.step ?? 1} onChange={(powerMax) => up({ powerMax })} />}
        <Num label={t("Passes")} value={layer.passes} min={1} max={100} step={1} onChange={(v) => up({ passes: Math.round(v) })} />
        {has("frequency") && <Num label={t("Frequency")} unit="kHz" value={layer.frequencyKhz} min={freq.min ?? 1} max={freq.max} step={freq.step ?? 5} onChange={(frequencyKhz) => up({ frequencyKhz })} />}
        {has("qPulse") && has("frequency") && <Num label={t("Pulse width")} unit="ns" value={layer.pulseNs} min={pulse.min ?? 1} max={pulse.max} step={pulse.step ?? 1} onChange={(pulseNs) => up({ pulseNs })} />}
      </div>
      <Toggle label={t("Air assist")} value={layer.airAssist} onChange={(airAssist) => up({ airAssist })} />
      {more}
    </>
  );
}
