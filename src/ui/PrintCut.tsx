// Print & Cut as a workflow (the user, 2026-12-22): marks, print, find the marks, align, cut line, its settings, then frame and cut. One step is
// open at a time, the next one to do unless another is clicked. It stays a pane, since the design and the head are
// both needed meanwhile.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  addRegistrationMarks, alignToPrint, canMeasureHeight, clearCutPreview, connectOrSimulate, cutLineSet, dotFrames, exportArtworkSvg, findMarksInPhoto, finishPrintAndCut, frameCutLine, goNearMark2, lastSpots, makeCutLine, markPrinted, nextPrint, pickMarkInPhoto, previewCutLine, recordMark, resetPrintAndCut, setJig, setsOwnFocus,
  startCutLine, startsElsewhere, stopLaser, useLastSpots, useSelectedAsMarks,
} from "../lib/actions";
import { cameraReady, hasBedPhoto } from "../lib/cameraRuntime";
import { capsFor, linkCaps } from "../lib/caps";
import { simulating } from "../lib/connKinds";
import { t } from "../lib/i18n";
import { patchMachine } from "../lib/machineSettings";
import { cutAround, cutLayer, lengthError, marksOf, PRINT_CUT_STEPS, runFor, stepsDone, twoMarks, type CutLineOptions } from "../lib/printCut";
import { selectedItems, setState, useStore } from "../lib/store";
import { fmtLen } from "../lib/units";
import { CutLineSettings } from "./CutLineSettings";
import { Num, Section, Segmented, Toggle } from "./fields";
import { MaterialHeightBox } from "./HeightBox";
import { JogArrows, JogSteps } from "./JogPad";

export function PrintCutPane() {
  const machine = useStore((s) => s.machine);
  const camera = useStore((s) => !!s.machine && (capsFor(s.machine).camera !== "none" || !!s.cameraCalibs[s.machine.id]));
  return (
    <Section title={t("Print & Cut")}>
      {machine?.motion === "galvo" && !camera ? (
        <div className="muted-text">{t("A galvo laser has no moving head to find the printed marks with, so Print & Cut needs a camera over the work area. Line one up with Tools ▸ Calibrate Laser….")}</div>
      ) : (
        <PrintCutSteps />
      )}
    </Section>
  );
}

function PrintCutSteps() {
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const stored = useStore((s) => s.printCut);
  const sim = useStore(simulating);
  const busy = useStore((s) => !!s.progress?.running || !!s.upload || s.framing);
  const run = useMemo(() => runFor(doc, stored), [doc, stored]);
  const done = useMemo(() => stepsDone(doc, run), [doc, run]);
  // all done: the last step stays open, for the next print
  const now = done.includes(false) ? done.indexOf(false) : PRINT_CUT_STEPS - 1;
  // a step clicked open; the next thing done goes on by itself
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => setOpen(null), [now, run.marks]);
  const shown = open ?? now;

  const marks = useMemo(() => marksOf(doc), [doc]);
  const two = useMemo(() => twoMarks(selectedItems()), [doc, selection]);
  const inUse = !!two && run.marks === JSON.stringify(two.map((m) => m.map((i) => i.id)));

  const step = (i: number, title: string, body: ReactNode) => {
    // a later step waits for the ones before it
    const can = i <= now;
    return (
      <li key={i} className={shown === i ? "now" : done[i] ? "done" : ""}>
        <button className="pc-title" disabled={!can} aria-expanded={shown === i} onClick={() => setOpen(i)}>
          <span className="calibrate-num">{done[i] && shown !== i ? "✓" : i + 1}</span>{title}
        </button>
        {shown === i && <div className="pc-body">{body}</div>}
      </li>
    );
  };

  return (
    <div className="calibrate-steps print-cut">
      {sim && <div className="warning">{t("This is the virtual laser: nothing is really cut.")}</div>}
      <ol>
        {step(0, t("Mark the artwork"), (
          <>
            <div className="muted-text">{t("Two marks are printed with the artwork, so the laser can find the print. They are never engraved.")}</div>
            <div className="row">
              <button className={`btn small${marks ? "" : " primary"}`} onClick={addRegistrationMarks} title={t("Two marks round the selection (or everything), on a layer that isn't burned")}>{t("Add marks")}</button>
              <button className="btn small" onClick={useSelectedAsMarks} disabled={!two || inUse}
                title={inUse ? t("These two are the marks already") : t("Your artwork already has marks: select the two of them")}>{t("Use 2 selected")}</button>
            </div>
            <div className="muted-text">{marks ? t("The marks are numbered 1 and 2 on the design.") : t("If your artwork already has two marks, select both of them and press Use 2 selected.")}</div>
          </>
        ))}
        {step(1, t("Print it"), (
          <>
            <div className="muted-text">{t("Export the artwork with its marks and print it at 100 % (actual size), not fitted to the page.")}</div>
            <div className="row">
              <button className="btn small primary" onClick={exportArtworkSvg} title={t("Print this at 100 % with the marks")}>{t("Export SVG…")}</button>
              <button className="btn small" onClick={markPrinted}>{t("It's Printed")}</button>
            </div>
          </>
        ))}
        {step(2, t("Find the marks on the bed"), <FindMarks />)}
        {step(3, t("Align the cut"), <Align />)}
        {step(4, t("Cut line"), <CutLine />)}
        {step(5, t("Cut settings"), <CutSettings next={() => { cutLineSet(); setOpen(null); }} />)}
        {step(6, t("Frame, then cut"), <Cut />)}
      </ol>
      <div className="row">
        <button className="btn small" onClick={resetPrintAndCut} disabled={!doc.regMarks && !doc.cutLine} title={t("Forget the marks, the recorded positions and the cut line, to start again. The artwork stays where it is.")}>{t("Start Over")}</button>
        {!!cutLayer(doc) && (
          <button className="btn small" disabled={busy} onClick={finishPrintAndCut} title={t("No more prints to cut: remove the cut line and turn the layers it turned off on again")}>{t("Finished")}</button>
        )}
      </div>
    </div>
  );
}

const useRun = () => {
  const doc = useStore((s) => s.doc);
  const stored = useStore((s) => s.printCut);
  return { marks: marksOf(doc), run: runFor(doc, stored) };
};

function FindMarks() {
  const { run } = useRun();
  const connected = useStore((s) => s.connected);
  const hasPos = useStore((s) => s.connected && !!s.status?.hasPos);
  const dot = useStore((s) => !!s.machine && dotFrames(s.machine));
  const sim = useStore(simulating);
  const machine = useStore((s) => s.machine);
  const last = useMemo(lastSpots, [machine, sim]);
  const units = useStore((s) => s.units);
  // by the laser's camera, or a camera over the bed: some lasers' heads can't be moved from PiLight at all
  const ready = useStore(cameraReady);
  const photo = useStore((s) => s.cameraFrameSeq >= 0 && hasBedPhoto());
  const picking = useStore((s) => s.markPicking);
  // these focus for the material's height, and their photo is lined up for it (the user, 2026-12-23)
  const height = useStore((s) => setsOwnFocus(s) && (s.connected || hasBedPhoto()));
  const measures = useStore((s) => canMeasureHeight(s));
  const placing = useStore((s) => s.heightPicking);
  const measuring = useStore((s) => s.measuring);
  const moves = useStore((s) => s.connected && s.machine?.motion !== "galvo" && !linkCaps(s).noJog);
  const byHead = moves || (hasPos && machine?.motion !== "galvo");
  const camera = photo || ready;
  const [looking, setLooking] = useState(false);
  const look = async (what: () => Promise<void>) => { setLooking(true); try { await what(); } finally { setLooking(false); } };
  // another step was opened: a click on the canvas is a click again
  useEffect(() => () => setState({ markPicking: 0 }), []);
  const [size, setSize] = useState(10);
  useEffect(() => setSize(units === "in" ? 25.4 : 10), [units]);
  const line = (n: 1 | 2, found: boolean, wait: boolean) => (
    <div className="pc-step">
      <span className={found ? "" : "muted-text"}>{n === 1 ? t("Mark 1") : t("Mark 2")}{found && " ✓"}</span>
      <span className="row">
        {photo && <button className={`btn small${picking === n ? " on" : ""}`} disabled={looking} onClick={() => (picking === n ? setState({ markPicking: 0 }) : void look(() => pickMarkInPhoto(n)))} title={t("Then click the middle of this mark in the photo")}>{t("Pick in Photo")}</button>}
        {moves && n === 2 && !found && !wait && <button className="btn small" disabled={!hasPos} onClick={goNearMark2} title={t("Move the head about to where mark 2 should be (laser off)")}>{t("Go Near It")}</button>}
        {byHead && <button className={`btn small${!found && !wait && !camera ? " primary" : ""}`} disabled={!hasPos || wait} onClick={() => recordMark(n)} title={t("The laser is on this mark now")}>{found ? t("Record Again") : t("Record")}</button>}
      </span>
    </div>
  );
  return (
    <>
      {height && (
        <>
          <div className="muted-text">{measures ? t("Measure the material first, or type its height. The laser focuses for it, and the photo lines up better.") : t("Type the material's height first. The laser focuses for it, and the photo lines up better.")}</div>
          <MaterialHeightBox />
          {measuring ? <div className="muted-text"><span className="spinner" />{t("Measuring…")}</div> : placing && <div className="warning">{t("Click on the print, where the laser should measure. Esc cancels.")}</div>}
        </>
      )}
      {camera && (
        <>
          <div className="muted-text">{t("Put the print flat on the bed and let LaserDog find both marks in a photo. Don't move the print after that.")}</div>
          <div className="row">
            <button className={`btn small${run.m1 && run.m2 ? "" : " primary"}`} disabled={looking || measuring} onClick={() => void look(() => findMarksInPhoto())}>{looking ? <><span className="spinner" />{t("Looking…")}</> : photo ? t("Find in Photo") : t("Take Photo and Find Marks")}</button>
            {photo && ready && <button className="btn small" disabled={looking || measuring} onClick={() => void look(() => findMarksInPhoto(true))} title={t("The print has been moved since: take a new photo and look for the marks in it")}>{t("New Photo")}</button>}
          </div>
          {picking > 0 && <div className="warning">{picking === 1 ? t("Click the middle of mark 1 in the photo. Esc cancels.") : t("Click the middle of mark 2 in the photo. Esc cancels.")}</div>}
        </>
      )}
      {byHead && <div className="muted-text">{camera ? t("Or by the head: move it until the laser points at the middle of mark 1 and press Record, then do the same on mark 2.") : t("Put the print flat on the bed. Move the head until the laser points at the middle of mark 1 and press Record, then do the same on mark 2. Don't move the print after that.")}</div>}
      {byHead && dot && <div className="muted-text">{t("Use the red dot: LaserDog allows for its distance from the beam.")}</div>}
      {last && !run.m1 && (
        <div className="pc-step">
          <span className="muted-text">{t("Is the print where the last one was, for example in a jig?")}</span>
          <button className="btn small" onClick={useLastSpots} title={t("Mark 1 at X {x1}, Y {y1} and mark 2 at X {x2}, Y {y2}, as last recorded on this laser. The laser's zero has to be where it was then: home it first if it can", { x1: fmtLen(last.m1.x, units), y1: fmtLen(last.m1.y, units), x2: fmtLen(last.m2.x, units), y2: fmtLen(last.m2.y, units) })}>{t("Use Last Positions")}</button>
        </div>
      )}
      {connected && !byHead && !camera && <div className="warning">{t("LaserDog can't move this laser's head, so it needs a photo of the bed to find the marks. Line the camera up first with Tools ▸ Calibrate Laser….")}</div>}
      {!connected && !camera ? (
        <div className="row"><button className="btn small primary" onClick={() => void connectOrSimulate()} title={t("The marks are found by where the laser's head is, so it has to be connected. If it can't be reached, LaserDog uses the virtual laser.")}>{t("Connect to the Laser")}</button></div>
      ) : (
        <>
          {moves && !hasPos && <div className="warning">{t("The laser hasn't reported where the head is yet.")}</div>}
          {moves && <div className="jog"><JogArrows step={size} /><JogSteps step={size} setStep={setSize} /></div>}
          {(byHead || photo) && line(1, !!run.m1, false)}
          {(byHead || photo) && line(2, !!run.m2, !run.m1)}
        </>
      )}
    </>
  );
}

function Align() {
  const { marks, run } = useRun();
  const units = useStore((s) => s.units);
  const [scale, setScale] = useState(false);
  if (!marks || !run.m1 || !run.m2) return null;
  const err = lengthError(marks.p1, marks.p2, run.m1, run.m2), off = Math.abs(err), len = fmtLen(off, units);
  return (
    <>
      <div className="muted-text">{t("LaserDog moves and turns the design on screen until its marks lie where you found them.")}</div>
      <div className={off > 1 ? "warning" : "muted-text"}>
        {err >= 0
          ? off > 1 ? t("Marks measured {len} further apart than designed — check you're on the right marks.", { len }) : t("Marks measured {len} further apart than designed.", { len })
          : off > 1 ? t("Marks measured {len} closer together than designed — check you're on the right marks.", { len }) : t("Marks measured {len} closer together than designed.", { len })}
      </div>
      <Toggle label={t("Allow scale")} value={scale} onChange={setScale} hint={t("Stretch the cut to match if your printer shrinks or grows prints slightly")} />
      <div className="row"><button className="btn small primary" onClick={() => alignToPrint(run.m1!, run.m2!, scale)}>{t("Align cut to print")}</button></div>
    </>
  );
}

let lastLine: CutLineOptions = { distance: 0, corners: "round", holes: false };

/** The line to cut along, on a layer of its own that's only there for the cut. That layer's settings are the
 *  next step (the user, 2026-12-22). */
function CutLine() {
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const { run } = useRun();
  const [v, setV] = useState<CutLineOptions>(run.cut ?? lastLine);
  const [typing, setTyping] = useState<number | null>(null);
  const [none, setNone] = useState(false);
  const set = (p: Partial<CutLineOptions>) => { setTyping(null); setV((o) => (lastLine = { distance: o.distance, corners: o.corners, holes: o.holes, ...p })); };
  const layer = cutLayer(doc);
  const around = useMemo(() => cutAround(doc, selection), [doc, selection]);
  const picked = around.some((i) => selection.includes(i.id));
  const last = run.cut;
  // the line there is, is the one these settings make
  const same = !!layer && !!last && typing == null && last.distance === v.distance && last.corners === v.corners && last.holes === v.holes && !picked;
  // where it would go, on the design
  useEffect(() => {
    if (same) return clearCutPreview();
    let stale = false;
    void previewCutLine(typing == null ? v : { ...v, distance: typing }).then((r) => { if (!stale && r != null) setNone(!r); });
    return () => { stale = true; };
  }, [v, typing, around, same]);
  useEffect(() => clearCutPreview, []);
  return (
    <>
      <div className="muted-text">{picked ? t("The line goes round what's selected.") : t("The line goes round all the artwork. To cut round part of it, select that part.")}</div>
      <Num label={t("Offset")} unit="mm" pick="offset.distance" value={v.distance} step={0.5} onChange={(distance) => set({ distance })} onTyping={setTyping}
        hint={t("How far outside the artwork's edge to cut. 0 cuts right on the edge; less than 0 cuts inside it")} />
      {(typing ?? v.distance) !== 0 && (
        <div className="field">
          <span className="field-label">{t("Corners")}</span>
          <Segmented value={v.corners} onChange={(corners) => set({ corners })} options={[["round", t("Round")], ["bevel", t("Bevel"), t("Corners cut off straight")], ["sharp", t("Sharp")]]} />
        </div>
      )}
      <Toggle label={t("Cut holes too")} value={v.holes} onChange={(holes) => set({ holes })} hint={t("Also cut out the holes inside shapes, like the middle of an O")} />
      {none && !same && <div className="warning">{v.distance < 0 ? t("Nothing fits inside at this distance. Try a smaller one.") : t("There are no closed shapes or pictures to cut round.")}</div>}
      <div className="row">
        <button className={`btn small${layer ? "" : " primary"}`} disabled={same || none} onClick={() => void makeCutLine(v)}>{layer ? t("Update Cut Line") : t("Add Cut Line")}</button>
      </div>
    </>
  );
}

/** The cut line's layer settings, a step of their own so the last one stays short (the user, 2026-12-22). */
function CutSettings({ next }: { next: () => void }) {
  const layer = useStore((s) => cutLayer(s.doc));
  if (!layer) return <div className="muted-text">{t("Finished: the cut line is gone and your other layers are on again.")}</div>;
  return (
    <>
      <CutLineSettings layer={layer} />
      <div className="row"><button className="btn small primary" onClick={next}>{t("Next")}</button></div>
    </>
  );
}

function Cut() {
  const machine = useStore((s) => s.machine);
  const elsewhere = useStore((s) => startsElsewhere(s.machine));
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => !!s.progress?.running || !!s.upload);
  const framing = useStore((s) => s.framing);
  const sim = useStore(simulating);
  const { run } = useRun();
  const jig = !!machine?.printCut?.jig;
  const noFrame = !!machine && capsFor(machine).noFrame && !sim;
  return (
    <>
      <div className="muted-text">{run.finished
        ? t("Finished: the cut line is gone and your other layers are on again.")
        : run.cutDone && jig ? t("The cut is done. Put the next print in the same place and press Start, or press Finished to take the cut line off and turn your other layers on again.")
        : run.cutDone ? t("The cut is done. Press Next Print for another copy, or Finished to take the cut line off and turn your other layers on again.")
        : t("Frame and Start here use only the cut line: LaserDog turns every other layer off until you press Finished.")}</div>
      {!run.finished && elsewhere && machine && (
        <div className="pc-step">
          <span className="warning">{t("Print & Cut needs Start from set to Absolute, or the cut won't land on the print.")}</span>
          <button className="btn small" onClick={() => patchMachine({ startFrom: { ...machine.startFrom, mode: "absolute" } })}>{t("Use Absolute")}</button>
        </div>
      )}
      {!run.finished && <div className="row">
        <button className={`btn small${framing ? " on" : ""}`} disabled={!connected || noFrame || (running && !framing)} onClick={framing ? stopLaser : () => void frameCutLine()}>{framing ? t("Framing…") : t("Frame")}</button>
        <button className="btn small go" disabled={!connected || running || elsewhere} onClick={() => void startCutLine()}>{t("Start")}</button>
        <button className="btn small danger" disabled={!connected} onClick={stopLaser}>{t("Stop")}</button>
      </div>}
      <Toggle label={t("Material Aligned with a Jig")} value={jig} onChange={setJig}
        hint={t("Each print goes exactly where the last one was, for example in a jig, so its marks needn't be found again")} />
      {(!jig || run.finished) && (
        <div className="pc-step">
          <span className="muted-text">{t("Another copy of the same print?")}</span>
          <button className={`btn small${run.cutDone ? " primary" : ""}`} disabled={running || framing} onClick={() => void nextPrint()} title={t("Put the next print on the bed. The cut line and its settings are kept.")}>{t("Next Print")}</button>
        </div>
      )}
    </>
  );
}
