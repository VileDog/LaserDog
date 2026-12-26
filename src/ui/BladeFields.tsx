// A layer's settings on a blade cutter (in place of the laser's), and the cutter's own in Device Settings.
import { t } from "../lib/i18n";
import { bladeMachineOf, bladeOf, type BladeCut, type BladeFormat, type BladeMachine } from "../lib/blade";
import type { Layer, Machine } from "../lib/types";
import { Num, Select, Toggle } from "./fields";

export function BladeLayerFields({ layer, up }: { layer: Layer; up: (p: Partial<Layer>) => void }) {
  const c = bladeOf(layer);
  const set = (p: Partial<BladeCut>) => up({ blade: { ...c, ...p } });
  return (
    <>
      <div className="grid2">
        <Num label={t("Speed")} unit="mm/s" pick="layer.speed" value={layer.speed} min={0.1} step={10} onChange={(speed) => up({ speed })} />
        <Num label={t("Blade offset")} unit="mm" pick="blade.offset" value={c.offset} min={0} max={5} step={0.05} onChange={(offset) => set({ offset })} hint={t("How far the blade's tip trails behind its center: 0.25 mm for most 45° blades, 0.5 mm for 60°. Corners get a small swing round them so they come out sharp. 0 for a fixed knife")} />
        <Num label={t("Overcut")} unit="mm" pick="blade.overcut" value={c.overcut} min={0} step={0.5} onChange={(overcut) => set({ overcut })} hint={t("Carry closed shapes on past where they started, so they lift out cleanly")} />
        <Num label={t("Corner angle")} unit="°" value={c.cornerAngle} min={0} max={180} step={5} onChange={(cornerAngle) => set({ cornerAngle })} hint={t("Corners that turn more than this get the swing for the blade offset; gentler bends and curves are cut straight on")} />
      </div>
      <Toggle label={t("Weeding box")} value={c.weedBox} onChange={(weedBox) => set({ weedBox })} hint={t("Cut a rectangle round this layer's shapes, last, so the vinyl round the design is easy to peel away")} />
      {c.weedBox && <Num label={t("Weeding box margin")} unit="mm" pick="blade.weedMargin" value={c.weedMargin} min={0} step={1} onChange={(weedMargin) => set({ weedMargin })} hint={t("How far the box is from the shapes")} />}
    </>
  );
}

export function BladeMachineFields({ m, up }: { m: Machine; up: (p: Partial<Machine>) => void }) {
  const p = bladeMachineOf(m);
  const set = (x: Partial<BladeMachine>) => up({ blade: { ...p, ...x } });
  const servo = !!(p.downCmd.trim() || p.upCmd.trim());
  return (
    <section>
      <h3>{t("Blade cutter")}</h3>
      <Select<BladeFormat>
        label={t("File type")}
        value={p.format}
        onChange={(format) => set({ format })}
        options={[["hpgl", t("HPGL (.plt)")], ["gcode", t("G-code")]]}
        hint={p.format === "hpgl" ? t("What most vinyl cutters take. Send the file with the cutter's own program, or copy it to the cutter") : t("For a cutter on a GRBL board, such as a converted plotter or a drag knife on a CNC")}
      />
      {p.format === "hpgl" ? (
        <Num label={t("Cutting force")} value={p.force} min={0} step={1} onChange={(force) => set({ force })} hint={t("Sent as FS, in the cutter's own units (often grams). 0 = leave it as set on the cutter")} />
      ) : (
        <>
          {!servo && (
            <div className="grid2">
              <Num label={t("Cutting height")} unit="mm" value={p.zDown} step={0.1} onChange={(zDown) => set({ zDown })} hint={t("The Z the blade cuts at. Z0 is wherever you zeroed it")} />
              <Num label={t("Travel height")} unit="mm" value={p.zUp} step={0.5} onChange={(zUp) => set({ zUp })} hint={t("The Z the blade moves at between cuts")} />
              <Num label={t("Plunge speed")} unit="mm/min" value={p.plungeFeed} min={1} step={50} onChange={(plungeFeed) => set({ plungeFeed })} />
            </div>
          )}
          <div className="grid2">
            <label className="field" title={t("For a blade on a servo or solenoid, the command that lowers it, such as M3 S90. Empty: the blade goes down with Z")}>
              <span className="field-label">{t("Blade down command")}</span>
              <input className="mono" style={{ width: "100%", minWidth: 0 }} value={p.downCmd} placeholder="Z" onChange={(e) => set({ downCmd: e.target.value })} />
            </label>
            <label className="field" title={t("The command that lifts it again, such as M5")}>
              <span className="field-label">{t("Blade up command")}</span>
              <input className="mono" style={{ width: "100%", minWidth: 0 }} value={p.upCmd} placeholder="Z" onChange={(e) => set({ upCmd: e.target.value })} />
            </label>
          </div>
          {!p.downCmd.trim() !== !p.upCmd.trim() && <div className="warning">{t("Fill in both blade commands, or leave both empty to use Z.")}</div>}
        </>
      )}
      <div className="muted-text">{t("LaserDog saves the job as a file. Try a new setting on a scrap of vinyl first.")}</div>
    </section>
  );
}
