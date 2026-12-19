import { t as tr } from "../lib/i18n";
import { useStore } from "../lib/store";
import { loadCsv, setVars } from "../lib/actions";
import { defaultVars, expand, hasTokens } from "../lib/variableText";
import { Num, Toggle } from "./fields";

export const TOKEN_HELP: [string, string][] = [
  ["{n}", "serial number"],
  ["{n:4}", "serial, 4 digits (0042)"],
  ["{date}", "today (YYYY-MM-DD)"],
  ["{date:DD/MM/YY}", "custom date"],
  ["{time}", tr("HH:MM")],
  ["{csv:Name}", "column from the CSV row"],
];

/** Serial number, CSV row and auto-advance for text that uses tokens. */
export function VariableTextBox({ showHelp = false, onInsert }: { showHelp?: boolean; onInsert?: (token: string) => void }) {
  const doc = useStore((s) => s.doc);
  const v = doc.vars ?? defaultVars();
  const sample = doc.items.find((i) => i.kind === "vector" && i.text && hasTokens(i.text.content));
  const csv = v.csv;
  return (
    <div className="var-text">
      <div className="mini-title">{tr("Variable text")}</div>
      {showHelp && (
        <div className="token-chips">
          {TOKEN_HELP.map(([t, d]) => (
            <button key={t} className="chip" title={tr("{d} — click to add", { d: String(d) })} onClick={() => onInsert?.(t)}>{t}</button>
          ))}
        </div>
      )}
      <div className="grid2">
        <Num label={tr("Next serial")} value={v.serial} step={1} onChange={(serial) => setVars({ serial: Math.round(serial) })} />
        <Num label={tr("Step")} value={v.step} step={1} onChange={(step) => setVars({ step: Math.round(step) || 1 })} />
      </div>
      <Toggle label={tr("Advance after each job")} value={v.autoAdvance} onChange={(autoAdvance) => setVars({ autoAdvance })} hint={tr("Starting a job moves to the next serial number and CSV row")} />
      <div className="row">
        <button className="btn small" onClick={loadCsv}>{csv ? tr("Replace CSV…") : tr("Load CSV…")}</button>
        {csv && <button className="link-btn" onClick={() => setVars({ csv: null, row: 0 })}>{tr("remove")}</button>}
      </div>
      {csv && (
        <>
          <div className="row csv-row">
            <button className="btn small" disabled={v.row <= 0} onClick={() => setVars({ row: v.row - 1 })}>◀</button>
            <span className="grow">{tr("Row")}{" "}{v.row + 1}{" "}{tr("of")}{" "}{csv.rows.length}</span>
            <button className="btn small" disabled={v.row >= csv.rows.length - 1} onClick={() => setVars({ row: v.row + 1 })}>▶</button>
          </div>
          <div className="muted-text" title={csv.name}>{tr("Columns:")}{" "}{csv.headers.map((h) => `{csv:${h}}`).join("  ")}
          </div>
        </>
      )}
      {sample?.kind === "vector" && sample.text && (
        <div className="var-preview">{tr("Next job:")}{" "}<b>{expand(sample.text.content, v).split("\n")[0]}</b></div>
      )}
    </div>
  );
}
