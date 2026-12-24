// The material height, with Measure: in the Job pane and in Print & Cut.
import { cancelHeightPick, canMeasureHeight, setMaterialHeight, startHeightPick } from "../lib/actions";
import { capsFor, linkCaps } from "../lib/caps";
import { t } from "../lib/i18n";
import { useStore } from "../lib/store";
import { Num } from "./fields";

/** Material height for lasers that focus themselves (xTool X1 …): typed in, or measured with the red dot. */
export function MaterialHeightBox() {
  const height = useStore((s) => s.materialHeight);
  const measuring = useStore((s) => s.measuring);
  const picking = useStore((s) => s.heightPicking);
  const hasMeasure = useStore((s) => canMeasureHeight(s));
  const galvoMeasure = useStore((s) => capsFor(s.machine).measure === "center");
  const canMeasure = useStore((s) => s.connected && linkCaps(s).tools && !s.progress?.running);
  return (
    <div className="material-height">
      <div className="material-height-row">
        <Num label={t("Height")} unit="mm" value={height} min={0} max={80} step={0.5} digits={1} onChange={setMaterialHeight}
          hint={t("How thick the material is. The laser adjusts its focus for this thickness.")} />
        {hasMeasure && (
          <button className={picking ? "btn small primary" : "btn small"} disabled={!canMeasure || measuring} onClick={picking ? cancelHeightPick : startHeightPick}
            title={picking ? t("Click on the design where the material should be measured (Esc or Measure again to cancel)") : galvoMeasure ? t("Measure the material and focus (at the center of the field)") : t("Measure the material with the laser's red dot: then click on the design where")}>
            {t("Measure")}
          </button>
        )}
      </div>
    </div>
  );
}
