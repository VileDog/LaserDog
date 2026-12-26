// A layer's settings on a plasma cutter (in place of the laser's), and the cutter's own in Device Settings.
import { t } from "../lib/i18n";
import { plasmaMachineOf, plasmaOf, type PlasmaCut, type PlasmaMachine, type PlasmaSide } from "../lib/plasma";
import type { Layer, Machine } from "../lib/types";
import { Num, Select, Toggle } from "./fields";

export function PlasmaLayerFields({ layer, up }: { layer: Layer; up: (p: Partial<Layer>) => void }) {
  const c = plasmaOf(layer);
  const set = (p: Partial<PlasmaCut>) => up({ plasma: { ...c, ...p } });
  return (
    <>
      <div className="grid2">
        <Num label={t("Cutting speed")} unit="mm/s" speedUnit="mm/min" pick="plasma.speed" value={layer.speed} min={1 / 60} step={50 / 60} onChange={(speed) => up({ speed })} />
        <Num label={t("Kerf width")} unit="mm" pick="plasma.kerf" value={c.kerf} min={0} step={0.1} onChange={(kerf) => set({ kerf })} hint={t("The whole width the torch cuts away. Cuts move over by half of it, so parts come out the size they're drawn")} />
      </div>
      <Select<PlasmaSide>
        label={t("Cut side")}
        value={c.side}
        onChange={(side) => set({ side })}
        options={[["auto", t("Automatic: outside parts, inside holes")], ["outside", t("Outside the line")], ["inside", t("Inside the line")], ["on", t("On the line")]]}
        hint={t("Automatic looks at this layer's own shapes: one inside another is a hole. For holes on a layer of their own, choose Inside")}
      />
      <div className="grid2">
        <Num label={t("Pierce height")} unit="mm" pick="plasma.pierceHeight" value={c.pierceHeight} step={0.1} onChange={(pierceHeight) => set({ pierceHeight })} hint={t("Torch height while it pierces, above the sheet")} />
        <Num label={t("Pierce delay")} unit="s" value={c.pierceDelay} min={0} step={0.1} onChange={(pierceDelay) => set({ pierceDelay })} hint={t("How long it waits there with the torch on")} />
        <Num label={t("Cut height")} unit="mm" pick="plasma.cutHeight" value={c.cutHeight} step={0.1} onChange={(cutHeight) => set({ cutHeight })} hint={t("Torch height while it cuts")} />
        <Num label={t("Lead-in")} unit="mm" pick="plasma.leadIn" value={c.leadIn} min={0} step={0.5} onChange={(leadIn) => set({ leadIn })} hint={t("Pierce this far out in the scrap, so the pierce mark stays off the part. 0 = pierce on the line")} />
        <Num label={t("Overcut")} unit="mm" pick="plasma.overcut" value={c.overcut} min={0} step={0.5} onChange={(overcut) => set({ overcut })} hint={t("Carry closed cuts past where they started, so the last bit is sure to be through")} />
      </div>
    </>
  );
}

export function PlasmaMachineFields({ m, up }: { m: Machine; up: (p: Partial<Machine>) => void }) {
  const p = plasmaMachineOf(m);
  const set = (x: Partial<PlasmaMachine>) => up({ plasma: { ...p, ...x } });
  return (
    <section>
      <h3>{t("Plasma")}</h3>
      <div className="grid2">
        <Num label={t("Safe height")} unit="mm" value={p.safeZ} min={0.1} step={1} onChange={(safeZ) => set({ safeZ })} hint={t("Height the torch travels at between cuts. Z0 is the top of the sheet")} />
        <Num label={t("Plunge speed")} unit="mm/min" value={p.plungeFeed} min={1} step={10} onChange={(plungeFeed) => set({ plungeFeed })} hint={t("From the pierce height down to the cut height, with the torch on. Too slow widens the pierce hole")} />
      </div>
      <Toggle label={t("Find the sheet before every cut")} value={p.probe} onChange={(probe) => set({ probe })} hint={t("Lowers the torch until the probe switch trips (G38.2) and sets Z zero there. Only for machines with a floating head or a probe wired to the board")} />
      {p.probe && (
        <div className="grid2">
          <Num label={t("Switch offset")} unit="mm" value={p.probeOffset} min={0} step={0.1} onChange={(probeOffset) => set({ probeOffset })} hint={t("How far the torch is pushed up before the switch trips")} />
          <Num label={t("Probe speed")} unit="mm/min" value={p.probeFeed} min={1} step={50} onChange={(probeFeed) => set({ probeFeed })} />
          <Num label={t("Probe down to")} unit="mm" value={p.probeDepth} min={1} step={5} onChange={(probeDepth) => set({ probeDepth })} hint={t("How far below zero it looks for the sheet before the machine stops with an alarm")} />
        </div>
      )}
      <div className="grid2">
        <label className="field" title={t("The command that switches the torch on (empty: M3). Change it if the torch's relay isn't on the spindle output: M8 for coolant, M64 P0 for an extra output on grblHAL")}>
          <span className="field-label">{t("Torch on command")}</span>
          <input className="mono" style={{ width: "100%", minWidth: 0 }} value={p.torchOn} placeholder={`M3 S${m.sMax}`} onChange={(e) => set({ torchOn: e.target.value })} />
        </label>
        <label className="field" title={t("The command that switches the torch off (empty: M5): M9 for coolant, M65 P0 for an extra output on grblHAL")}>
          <span className="field-label">{t("Torch off command")}</span>
          <input className="mono" style={{ width: "100%", minWidth: 0 }} value={p.torchOff} placeholder="M5" onChange={(e) => set({ torchOff: e.target.value })} />
        </label>
      </div>
      {!p.torchOn.trim() !== !p.torchOff.trim() && <div className="warning">{t("Fill in both torch commands, or leave both empty for M3 and M5.")}</div>}
      {p.torchOn.trim() && p.torchOff.trim() && <div className="muted-text">{t("Before you cut, check with the torch disconnected that the relay also opens when you press the machine's stop or reset.")}</div>}
      <div className="muted-text">{t("LaserDog saves the job as a G-code file. Always try a new file with the torch disconnected first.")}</div>
    </section>
  );
}
