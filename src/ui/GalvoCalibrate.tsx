// Galvo field calibration (Tools ▸ Calibrate Laser… ▸ Galvo lens): print PiLight's sheet, burn a grid
// of dots on it, measure one edge with a ruler, drop in a phone photo; PiLight fits the field and
// corrects it in software. The printed targets let it take the phone's angle and lens out first.
// Rust does the reading and fitting (`crates/core/src/galvo_cal.rs`); see `src/lib/galvoCal.ts`.
import { layerFieldsFor } from "../lib/pidev/layerFields";
import { useEffect, useMemo, useState, useRef } from "react";
import { open as openFile, save as saveFile } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { stopLaser } from "../lib/actions";
import { takeDrops } from "../lib/dropTarget";
import { calDoc, defaultPaper, PAPERS, rememberBurn, scalesOf, uncalibrated, type CalCard, type CalFit, type CalPhoto, type Paper, type RulerLengths } from "../lib/galvoCal";
import { getState, makeLayer, useStore } from "../lib/store";
import type { FieldCorrection, Machine } from "../lib/types";
import { fmtLen } from "../lib/units";
import { Num, Segmented } from "./fields";
import { CalSteps, type CalStep } from "./CalSteps";
import { t } from "../lib/i18n";

/** Translated text with **bold** parts (the numbers a sentence gives) shown in bold. */
const withBold = (s: string) => s.split("**").map((x, i) => (i % 2 ? <b key={i}>{x}</b> : x));

// remembered while PiLight runs
/** the burn's settings, kept while PiLight runs; frequency and Q-pulse start from the laser's own range (0 = not yet) */
let lastBurn = { power: 20, speed: 500, frequencyKhz: 0, pulseNs: 0, interval: 0.12 };
let lastTop = 0;
let lastLeft = 0;
let lastPaper: Paper = defaultPaper();
/** how the burn gets measured: a photo and one ruler length, a flatbed scan, or six ruler lengths alone */
/** the last choice of scrap or the printed sheet, kept while PiLight runs */
let lastNoPrinter = false;
type Method = "photo" | "scan" | "ruler";
let lastMethod: Method = "photo";
let lastRuler: RulerLengths = { top: 0, right: 0, bottom: 0, left: 0, down: 0, up: 0 };
let lastDpi = 0;

/** The 81-point lens test: the Calibrate dialog's Galvo lens tab, as numbered steps (print, frame, burn, measure,
 *  save) beside a picture of the sheet, then of the photo. */
export function GalvoCalibrate({ m, onSave }: { m: Machine; onSave: (c: FieldCorrection) => void }) {
  const [paper, setPaperState] = useState<Paper>(lastPaper);
  const setPaper = (p: Paper) => setPaperState((lastPaper = p));
  const [card, setCard] = useState<CalCard | null>(null);
  const units = useStore((st) => st.units);

  // ---- print, frame, burn
  // the burn's laser settings are always on view (the user, 2026-12-10): Speed, Power, Frequency, Q-Pulse, as the laser has them
  const fields = layerFieldsFor(m);
  const [v, setV] = useState(() => ({
    ...lastBurn,
    frequencyKhz: lastBurn.frequencyKhz || fields.range("frequency").default || (m.kind === "uv" ? 40 : 30),
    pulseNs: lastBurn.pulseNs || fields.range("qPulse").default || 200,
  }));
  const setBurn = (p: Partial<typeof v>) => setV((o) => (lastBurn = { ...o, ...p }));
  // the fill lines' spacing changes the shapes, so the card is made again
  useEffect(() => {
    api.galvoCalCard(m, paper, v.interval).then(setCard).catch(() => {});
  }, [m.bedW, m.bedH, paper, v.interval]);
  const connected = useStore((st) => st.connected);
  const id = useStore((st) => st.machine?.id);
  const running = useStore((st) => !!st.progress?.running);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [framing, setFraming] = useState(false);
  const [printed, setPrinted] = useState(false);
  // no printer (the user, 2026-12-10): burn on plain scrap; the burned crosses straighten the photo, or a ruler measures
  const [noPrinter, setNoPrinterState] = useState(lastNoPrinter);
  const setNoPrinter = (x: boolean) => setNoPrinterState((lastNoPrinter = x));
  const [framed, setFramed] = useState(false);
  const [burned, setBurned] = useState(false);
  const burning = useRef<"" | "asked" | "running">("");
  useEffect(() => {
    if (running && burning.current === "asked") burning.current = "running";
    else if (!running && burning.current === "running") { burning.current = ""; setBurned(true); }
  }, [running]);
  const ready = connected && id === m.id;
  const raw = uncalibrated(m);
  const act = async (what: string, f: () => Promise<void>) => {
    setErr("");
    setBusy(what);
    try {
      await f();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy("");
    }
  };
  const burn = () =>
    act("burn", async () => {
      if (!card) return;
      burning.current = "asked";
      if (m.galvo) rememberBurn("lens", m.id, scalesOf(m.galvo));
      const layer = makeLayer(0, { name: "Calibration", powerMax: v.power, powerMin: v.power, speed: v.speed, frequencyKhz: v.frequencyKhz, pulseNs: v.pulseNs, airAssist: false });
      await api.sendXtoolV2Job(getState().session, calDoc(card, layer), raw, 0);
    });
  // galvo frames loop until stopped: one button for both
  const frame = () =>
    framing
      ? act("stop", async () => { await stopLaser(); setFraming(false); setFramed(true); })
      : act("frame", async () => { if (card) { await api.frameXtoolV2(getState().session, card.outline, raw, 0); setFraming(true); } });
  // leaving the tab stops a frame
  const framingRef = useRef(framing);
  framingRef.current = framing;
  useEffect(() => () => { if (framingRef.current) stopLaser(); }, []);
  // Word, for one, drops the dots from a PDF (issue 75): a picture keeps them
  const savePicture = () => act("print", async () => {
    const path = await saveFile({ defaultPath: `LaserDog calibration sheet (${paper.toUpperCase()}).png`, filters: [{ name: "PNG", extensions: ["png"] }] });
    if (!path) return;
    await api.galvoCalSheetPicture(paper, path);
    setPrinted(true);
  });
  const print = () => act("print", async () => { await api.galvoCalSheet(paper); setPrinted(true); });
  const covered = card ? fmtLen(2 * Math.max(card.layout.hx, card.layout.hy), units) : "";

  // ---- measure
  const [top, setTopState] = useState(lastTop);
  const setTop = (x: number) => setTopState((lastTop = x));
  const [left, setLeftState] = useState(lastLeft);
  const setLeft = (x: number) => setLeftState((lastLeft = x));
  // a flatbed scan instead of a photo: true to size, so no ruler (DPI 0: the file's own)
  const [method, setMethodState] = useState(lastMethod);
  const setMethod = (x: Method) => setMethodState((lastMethod = x));
  const scan = method === "scan";
  const byRuler = method === "ruler";
  const [lengths, setLengthsState] = useState(lastRuler);
  const setLength = (k: keyof RulerLengths, x: number) => setLengthsState((o) => (lastRuler = { ...o, [k]: x }));
  const [dpi, setDpiState] = useState(lastDpi);
  const setDpi = (x: number) => setDpiState((lastDpi = x));
  const [path, setPath] = useState("");
  const [photo, setPhoto] = useState<CalPhoto | null>(null);
  const [reading, setReading] = useState(false);
  const [photoErr, setPhotoErr] = useState("");
  const [fit, setFit] = useState<CalFit | null>(null);
  const [fitErr, setFitErr] = useState("");
  const [saved, setSaved] = useState(false);

  const readPhoto = async (path: string) => {
    setPhotoErr("");
    setReading(true);
    setPhoto(null);
    setPath(path);
    try {
      const p = await api.galvoCalPhoto(path, m, paper, scan, dpi > 0 ? dpi : null);
      // the sheet was printed on another paper size: the rest goes by that one
      if (p.paper) setPaper(p.paper);
      setPhoto(p);
    } catch (e) {
      setPhotoErr(String(e));
    } finally {
      setReading(false);
    }
  };
  // drops go to the latest readPhoto (the paper chosen now, not when this tab opened)
  const readLatest = useRef(readPhoto);
  readLatest.current = readPhoto;
  useEffect(() => takeDrops((paths) => paths[0] && readLatest.current(paths[0])), []);
  // scan or photo, or another DPI: read the same file again
  useEffect(() => { if (path && !byRuler) readPhoto(path); }, [scan, dpi]);
  const choose = async () => {
    const f = await openFile({ multiple: false, filters: [{ name: "Photo", extensions: ["jpg", "jpeg", "png", "heic", "heif", "webp", "tif", "tiff"] }] });
    if (typeof f === "string") readPhoto(f);
  };

  useEffect(() => {
    setFit(null);
    setFitErr("");
    setSaved(false);
    if (byRuler) {
      if (Object.values(lengths).every((x) => x > 1)) api.galvoCalRuler(m, paper, lengths).then(setFit, (e) => setFitErr(String(e)));
      return;
    }
    if (!photo || !(photo.read.scan || top > 1)) return;
    // a photo without the printed sheet needs the left edge too
    if (!photo.read.sheet && !(left > 1)) return;
    api.galvoCalFit(m, photo.paper ?? paper, photo.read, top, photo.read.sheet ? null : left).then(setFit, (e) => setFitErr(String(e)));
  }, [photo, top, left, byRuler, lengths, paper]);

  // how far each dot landed from where it should, for coloring it on the photo
  const errAt = useMemo(() => {
    const e = new Map<string, number>();
    for (const p of fit?.points ?? []) e.set(`${p.i},${p.j}`, Math.hypot(p.landed[0] - p.asked[0], p.landed[1] - p.asked[1]));
    return e;
  }, [fit]);
  const k = photo ? photo.previewW / photo.read.width : 1;
  const c = fit?.correction;
  const pct = (x: number) => `${Math.abs(x) < 0.05 ? "0" : Math.abs(x).toFixed(1)} %`;
  const save = () => {
    if (!c) return;
    onSave({ ...c, on: true, date: new Date().toISOString().slice(0, 10) });
    setSaved(true);
  };
  const expected = card ? fmtLen(2 * card.layout.hx, units) : "";
  const noSheet = !byRuler && !!photo && !photo.read.sheet;
  const tall = card ? fmtLen(2 * card.layout.hy, units) : "";
  const diag = card ? fmtLen(2 * Math.hypot(card.layout.hx, card.layout.hy), units) : "";
  const about = (x: string) => (x ? t("about {length}", { length: x.replace(/ (mm|in)$/, "") }) : undefined);
  const scanned = !byRuler && (scan || !!photo?.read.scan);

  // the picture: the sheet until the burn's done, then the photo (or where to drop it); the six lengths for a ruler
  const picture = byRuler ? (
    <SheetPicture card={card} six />
  ) : photo ? (
    <div className="galvo-cal-photo">
      <img src={photo.preview} width={photo.previewW} height={photo.previewH} alt="" />
      <svg viewBox={`0 0 ${photo.previewW} ${photo.previewH}`}>
        {photo.read.dots.map((d) => {
          const e = errAt.get(`${d.i},${d.j}`);
          const cls = e == null ? "seen" : e < 0.3 ? "good" : e < 1 ? "fair" : "far";
          return <circle key={`${d.i}-${d.j}`} className={cls} cx={d.x * k} cy={d.y * k} r={Math.max(4, photo.previewW / 150)} />;
        })}
      </svg>
    </div>
  ) : burned || reading ? (
    <div className="galvo-cal-drop" onClick={choose}>
      {reading ? <span>{t("Reading the photo…")}</span> : (
        <>
          <strong>{t("Drop the photo here")}</strong>
          <span>{t("or click to choose it")}</span>
        </>
      )}
    </div>
  ) : (
    <SheetPicture card={card} />
  );

  const steps: CalStep[] = [
    {
      done: printed || noPrinter,
      title: t("Choose what to burn on"),
      body: (
        <>
          <Segmented<"sheet" | "scrap"> value={noPrinter ? "scrap" : "sheet"} onChange={(x) => setNoPrinter(x === "scrap")} options={[
            ["scrap", t("Plain scrap (no printer)"), t("Burn on plain paper, card or black scratch paper")],
            ["sheet", t("Printed sheet"), t("LaserDog's sheet, printed at 100 %: the most exact")],
          ]} />
          {noPrinter ? (
            <div className="muted-text">
              {t("No printing needed: LaserDog measures the burn from its own four crosses (or a ruler). A little less exact than the sheet, since a phone's angle can look like the laser's own distortion.")}
            </div>
          ) : (
            <>
              <div className="muted-text">{t("Print it at 100 % (“Actual Size”), not “Fit to Page”.")}</div>
              <div className="row">
                <Segmented<Paper> value={paper} onChange={setPaper} options={PAPERS} />
                <button className="btn small" disabled={busy === "print"} onClick={print}>{t("Print the Sheet…")}</button>
                <button className="btn small" disabled={busy === "print"} onClick={savePicture} title={t("If the sheet opens without its black dots (in Word, for example), save it as a picture and print that")}>{t("Save as Picture…")}</button>
              </div>
              {card && <div className="muted-text">{t("Check the print with a ruler: the corner dots should be {length} apart, center to center.", { length: fmtLen(card.ring, units) })}</div>}
              {card?.short && <div className="muted-text">{t("This paper covers the middle {length} of the field. A bigger sheet (A3 or Tabloid) calibrates more of it.", { length: covered })}</div>}
            </>
          )}
        </>
      ),
    },
    {
      done: framed,
      title: noPrinter
        ? t("Lay a flat piece of scrap under the lens (plain paper, card or black scratch paper, at least as big as the frame) and focus. Frame, move the scrap until the frame sits on it, then stop the frame.")
        : t("Lay it flat under the lens and focus. Frame, and move the sheet until the frame sits inside the gray box, then stop the frame. (To burn on black scratch paper, tape a piece inside the box, leaving the black dots around it uncovered.)"),
      body: <button className="btn small" disabled={!ready || !!busy || (running && !framing) || !card} onClick={frame}>{framing ? t("Stop Frame") : t("Frame")}</button>,
    },
    {
      done: burned,
      title: noPrinter ? t("Burn the dots. Don't move the scrap until it's done.") : t("Burn the dots. Don't move the sheet until it's done."),
      body: (
        <>
          <div className="row">
            <button className="btn small go" disabled={!ready || !!busy || framing || running || !card} onClick={burn}>{running && !framing ? t("Burning…") : t("Burn")}</button>
            {running && !framing && <button className="btn small" onClick={() => stopLaser()}>{t("Stop")}</button>}
          </div>
          <div className="calibrate-settings">
            <Num label={t("Speed")} unit="mm/s" value={v.speed} min={1} step={50} onChange={(speed) => setBurn({ speed })} />
            <Num label={t("Interval")} unit="mm" value={v.interval} min={0.02} max={0.5} step={0.01} digits={3} onChange={(interval) => setBurn({ interval })} hint={t("The fill lines' spacing: smaller burns the dots and crosses darker")} />
            {fields.has("power") && (
              <Num label={t("Power")} unit="%" value={v.power} min={fields.range("power").min ?? 1} max={fields.range("power").max ?? 100} step={1} onChange={(power) => setBurn({ power })} />
            )}
            {fields.has("frequency") && (
              <Num label={t("Frequency")} unit="kHz" value={v.frequencyKhz} min={fields.range("frequency").min ?? 1} max={fields.range("frequency").max} step={fields.range("frequency").step ?? 5} onChange={(frequencyKhz) => setBurn({ frequencyKhz })} />
            )}
            {fields.has("qPulse") && (
              <Num label={t("Q-Pulse")} unit="ns" value={v.pulseNs} min={fields.range("qPulse").min ?? 1} max={fields.range("qPulse").max} step={fields.range("qPulse").step ?? 1} onChange={(pulseNs) => setBurn({ pulseNs })} />
            )}
          </div>
          <div className="muted-text">{t("Dots too faint or burned through? Change these and burn again on fresh scrap.")}</div>
        </>
      ),
    },
    {
      done: !!c,
      title: t("Measure the burn"),
      body: (
        <>
          <Segmented<Method> value={method} onChange={setMethod} options={[
            ["photo", t("Photo"), t("A phone photo of the sheet, and the top edge measured with a ruler")],
            ["scan", t("Flatbed scan"), t("A scanner keeps the sheet true to size: no ruler, and no phone angle")],
            ["ruler", t("Ruler only"), t("No photo or scanner: six lengths between the crosses, measured with a ruler")],
          ]} />
          {byRuler ? (
            <>
              <div>
                {t("With a steel ruler, measure between the four crosses, middle to middle: the four edges (about {across} across and {down} down) and both diagonals (about {diagonal}). The top-left cross is the one with the small square beside it.", { across: expected, down: tall, diagonal: diag })}
              </div>
              <div className="grid2">
                {([["top", t("Top edge"), expected], ["bottom", t("Bottom edge"), expected], ["left", t("Left edge"), tall], ["right", t("Right edge"), tall],
                  ["down", t("Top-left to bottom-right"), diag], ["up", t("Bottom-left to top-right"), diag]] as const).map(([key, label, want]) => (
                  <Num key={key} label={label} unit="mm" value={lengths[key]} min={0} step={0.1} blank={0} placeholder={about(want)} onChange={(x) => setLength(key, x)} />
                ))}
              </div>
              <div className="galvo-cal-note">
                {t("A ruler sees only the crosses, so this fixes the field's size and squareness but not a bulge between them. For that, use a photo or a scan.")}
              </div>
            </>
          ) : scanned ? (
            <>
              <div>
                {t("Lay the sheet face down on a flatbed scanner and scan the whole burn (300 or 600 DPI is plenty), then drop the scan on the picture. A scan is true to size, so there's nothing to measure.")}
              </div>
              <div className="grid2">
                <Num label={t("Resolution")} unit="DPI" value={dpi} min={0} step={1} digits={0} blank={0} spin={false}
                  placeholder={photo?.dpi ? String(Math.round(photo.dpi)) : t("from the file")} onChange={setDpi}
                  hint={t("The resolution the scan was made at; empty: the one the file says")} />
              </div>
            </>
          ) : (
            <>
              <div>
                {noSheet
                  ? t("With a steel ruler, measure the top edge (top-left cross, the one with the small square beside it, to the top-right cross) and the left edge (top-left cross to bottom-left cross), middle to middle. Both should be close to {length}.", { length: expected })
                  : t("With a steel ruler, measure the top edge: from the middle of the top-left cross (the one with the small square beside it) to the middle of the top-right cross. It should be close to {length}.", { length: expected })}
              </div>
              <div className="grid2">
                {/* 0 = not measured yet: an empty field with the length to expect */}
                <Num label={t("Top edge")} unit="mm" value={top} min={0} step={0.1} blank={0} placeholder={about(expected)} onChange={setTop} />
                {noSheet && <Num label={t("Left edge")} unit="mm" value={left} min={0} step={0.1} blank={0} placeholder={about(tall)} onChange={setLeft} />}
              </div>
              {!photo && (
                <div className="muted-text">
                  {t("Then take a photo of the whole sheet, from above, in even light without shadows or glare. Standing back a little and using the phone's 2× lens gives a straighter picture. Send it to this computer (AirDrop, email…) and drop it on the picture.")}
                </div>
              )}
              {noSheet && (
                <div className="galvo-cal-note">
                  {t("This photo has no printed sheet, so LaserDog straightened it with the burned crosses. That works, but the phone's angle can look like the laser's own distortion: for the most exact result, burn on the printed sheet.")}
                </div>
              )}
            </>
          )}
          {!byRuler && (
            <div className="row">
              {photo && <span className="muted-text" style={{ flex: 1 }}>{t("Found {found} of {total} dots.", { found: photo.read.dots.length, total: photo.read.dots.length + photo.read.missing.length })}</span>}
              <button className="btn small" onClick={choose}>{photo ? t("Another Photo…") : scanned ? t("Choose the Scan…") : t("Choose the Photo…")}</button>
            </div>
          )}
          {photo?.paper && !byRuler && <div className="galvo-cal-note">{t("This is the {paper} sheet, so LaserDog switched the paper size to it.", { paper: PAPERS.find(([x]) => x === photo.paper)?.[1] ?? "" })}</div>}
          {photoErr && !byRuler && <div className="galvo-cal-warn">{photoErr}</div>}
          {fitErr && <div className="galvo-cal-warn">{fitErr}</div>}
        </>
      ),
    },
    {
      done: saved,
      title: t("Save the calibration"),
      body: c && (
        <div className="galvo-cal-result">
          <div>
            {withBold(t("Without calibration the dots landed up to **{before}** from where they should (about {average} on average). With it, LaserDog expects them within **{after}**.", {
              before: fmtLen(c.beforeMaxMm, units), average: fmtLen(c.beforeRmsMm, units), after: fmtLen(Math.max(c.afterMaxMm, 0.05), units),
            }))}
          </div>
          <div className="muted-text">
            {c.scaleXPct >= 0 ? t("The field burned {x} too wide", { x: pct(c.scaleXPct) }) : t("The field burned {x} too narrow", { x: pct(c.scaleXPct) })}{" "}
            {c.scaleYPct >= 0 ? t("and {y} too tall.", { y: pct(c.scaleYPct) }) : t("and {y} too short.", { y: pct(c.scaleYPct) })}
            {!byRuler && " " + t("On the photo: green dots were close, yellow up to 1 mm off, red further.")}
          </div>
          <button className="btn small primary" disabled={saved} onClick={save}>{saved ? t("Saved ✓") : t("Save Calibration")}</button>
        </div>
      ),
    },
  ];

  return (
    <div className="calibrate-position galvo-lens">
      <div className="calibrate-bed galvo-lens-pic">{picture}</div>
      <CalSteps steps={steps}>
        {!ready && <p className="muted-text">{t("Connect to this laser first (Laser panel), then come back here.")}</p>}
        {err && <div className="warning">⚠ {err}</div>}
      </CalSteps>
    </div>
  );
}

/** The printed sheet with the burn in its box; with `ruler`, the one edge to measure. */
function SheetPicture({ card, ruler, left, six }: { card: CalCard | null; ruler?: boolean; left?: boolean; six?: boolean }) {
  if (!card) return <div className="galvo-cal-pic" />;
  const { n, hx, hy } = card.layout;
  const half = Math.max(hx, hy) + 18; // the box, roughly
  const ring = half + 12;
  const W = 2 * ring + 12;
  const c = W / 2;
  const sx = (2 * hx) / (n - 1);
  const sy = (2 * hy) / (n - 1);
  const at = (i: number, j: number) => [c - hx + i * sx, c - hy + j * sy];
  const shapes = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const [x, y] = at(i, j);
      const corner = (i === 0 || i === n - 1) && (j === 0 || j === n - 1);
      shapes.push(
        corner ? (
          <g key={`${i}-${j}`}>
            <rect x={x - 4} y={y - 0.6} width={8} height={1.2} />
            <rect x={x - 0.6} y={y - 4} width={1.2} height={8} />
          </g>
        ) : (
          <circle key={`${i}-${j}`} cx={x} cy={y} r={1.1} />
        ),
      );
    }
  const targets = [];
  const per = 13;
  for (let k = 0; k < per - 1; k++) {
    const t = -ring + (2 * ring * k) / (per - 1);
    targets.push([c + t, c - ring], [c + ring, c + t], [c - t, c + ring], [c - ring, c - t]);
  }
  const [x0, y0] = at(0, 0);
  const [x1] = at(n - 1, 0);
  return (
    <svg className="galvo-cal-pic" viewBox={`0 0 ${W} ${W}`}>
      <rect className="card" x={1} y={1} width={W - 2} height={W - 2} rx={2} />
      <g className="printed">
        {targets.map(([x, y], k) => <circle key={k} cx={x} cy={y} r={3} />)}
      </g>
      <rect className="box" x={c - half} y={c - half} width={2 * half} height={2 * half} />
      <g className="burn">
        {shapes}
        <rect x={c - hx + 0.5 * sx - 1.6} y={c - hy + 0.25 * sy - 1.6} width={3.2} height={3.2} />
      </g>
      {six && (
        <g className="ruler">
          {([[x0, y0, x1, y0], [x1, y0, x1, c + hy], [x1, c + hy, x0, c + hy], [x0, c + hy, x0, y0], [x0, y0, x1, c + hy], [x0, c + hy, x1, y0]] as const).map(([a, b, d, e], k) => (
            <line key={k} x1={a} y1={b} x2={d} y2={e} markerStart="url(#gc-a)" markerEnd="url(#gc-a)" />
          ))}
        </g>
      )}
      {ruler && !six && (
        <g className="ruler">
          <line x1={x0} y1={y0 - 8} x2={x1} y2={y0 - 8} markerStart="url(#gc-a)" markerEnd="url(#gc-a)" />
          <text x={(x0 + x1) / 2} y={y0 - 10}>{left ? t("Top") : t("Measure this")}</text>
          {left && (
            <>
              <line x1={x0 - 8} y1={y0} x2={x0 - 8} y2={c + hy} markerStart="url(#gc-a)" markerEnd="url(#gc-a)" />
              <text x={x0 - 10} y={c} transform={`rotate(-90 ${x0 - 10} ${c})`}>{t("Left")}</text>
            </>
          )}
        </g>
      )}
      <defs>
        <marker id="gc-a" viewBox="0 0 6 6" refX="3" refY="3" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M0,0 L6,3 L0,6 z" className="ruler-head" />
        </marker>
      </defs>
    </svg>
  );
}

