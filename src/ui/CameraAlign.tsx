import { CROSS_CURSOR } from "./cursors";
import { t } from "../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { autoK1, calibrate, type CameraCalib } from "../lib/camera";
import { findSquares, squareLayout } from "../lib/camSquares";
import { startJob, stopLaser } from "../lib/actions";
import { SQUARES_LAYER } from "../lib/alignSquares";
import { NET, PHOTO, XTOOL_CAM, cameraError, cameraSize, openCameraSizes, closeCamera, freshFrame, openDeviceId, setCameraSize, grabFrame, isNet, isStill, netUrl, snapNet, lastBlobs, listCameras, surveyXtool, loadPhoto, openCamera, refreshXtool, saveCalibs, snapXtool, sourceElement, updateOverlay } from "../lib/cameraRuntime";
import { sizeLabel, sizesFor } from "../lib/cameraSizes";
import { X1_SURVEY_V, x1CalibAt, x1ModelFromBlobs, x1Place, x1Predict } from "../lib/xcamAlign";
import { capsFor } from "../lib/caps";
import { Num, PopSelect } from "./fields";
import { commit, getState, setState, toast, useStore } from "../lib/store";
import type { Layer, Pt } from "../lib/types";
import { BurnFields } from "./CalibrateDialog";
import { Toggle } from "./fields";
import { bedUpY } from "../lib/coords";
import { fmtLenU } from "../lib/units";

type Step = "source" | "marks" | "click" | "result";

export function CameraAlign() {
  const openState = useStore((s) => s.cameraAlignOpen);
  const machine = useStore((s) => s.machine);
  const device = useStore((s) => s.cameraDevice);
  const xtoolCam = useStore((s) => capsFor(s.machine).camera === "head");
  const [snapping, setSnapping] = useState(false);
  const [learning, setLearning] = useState(false);
  /** what a long X1 task is doing right now (shown next to a spinner) */
  const [stage, setStage] = useState("");
  const hasMarkers = useStore((s) => !!(s.machine && s.cameraCalibs[s.machine.id]?.x1));
  // what PiLight knows about this model's camera (from the laser catalog)
  const profile = useStore((s) => capsFor(s.machine).cameraData);
  const [step, setStep] = useState<Step>("source");
  const [cams, setCams] = useState<{ id: string; label: string }[]>([]);
  const [err, setErr] = useState("");
  /** a network camera is picked: its address as typed */
  const [net, setNet] = useState(false);
  const [url, setUrl] = useState("");
  const [size, setSize] = useState<string>(cameraSize());
  const [, redraw] = useState(0);
  const [frame, setFrame] = useState<ImageData | null>(null);
  const [clicks, setClicks] = useState<Pt[]>([]);
  const [k1, setK1] = useState(0);
  const [autoLens, setAutoLens] = useState(true);
  // the squares, on the Calibrate dialog's page (its Camera tab puts them there)
  const squares = useStore((s) => s.doc.layers.find((l) => l.name === SQUARES_LAYER));
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => !!s.progress?.running);
  const progress = useStore((s) => (s.progress?.running && s.progress.total ? Math.floor((100 * s.progress.acked) / s.progress.total) : 0));
  const live = useRef<HTMLDivElement>(null);
  const pic = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<Pt | null>(null);

  // nine burned squares on a letter sheet in the bed's middle (camSquares.ts): found in the photo by themselves,
  // clicked only if they can't be
  const layout = machine ? squareLayout(machine.bedW, machine.bedH) : null;
  const bedMarks = layout?.centres ?? [];
  const N = bedMarks.length;

  useEffect(() => {
    if (!openState) return;
    setStep("source");
    setClicks([]);
    setFrame(null);
    setErr("");
    // an xTool X1 has its own camera PiLight knows: nothing to choose (other newer xTools: not learnt yet)
    if (capsFor(getState().machine).camera === "head") {
      closeCamera();
      setState({ cameraDevice: XTOOL_CAM });
      return;
    }
    if (getState().cameraDevice === XTOOL_CAM) setState({ cameraDevice: "" });
    const was = getState().cameraDevice;
    setNet(isNet(was));
    setUrl(isNet(was) ? was.slice(NET.length) : "");
    listCameras().then(setCams).catch(() => setCams([]));
    // the camera chosen before: its picture straight away
    const before = getState().cameraDevice;
    if (before && !isStill(before)) openCamera(before).then(() => setState({}), (e) => setErr(cameraError(e))).finally(() => { setSize(cameraSize()); redraw((n) => n + 1); });
  }, [openState]);

  // live preview element
  useEffect(() => {
    const el = sourceElement();
    const host = live.current;
    if (!host || !el || step !== "source") return;
    el.style.width = "100%";
    el.style.borderRadius = "8px";
    host.replaceChildren(el);
  });

  // draw the frozen frame + clicks
  useEffect(() => {
    const c = pic.current;
    if (!c || !frame) return;
    const g = c.getContext("2d")!;
    c.width = frame.width;
    c.height = frame.height;
    g.putImageData(frame, 0, 0);
    const r = Math.max(6, frame.width / 160);
    g.lineWidth = Math.max(2, frame.width / 600);
    clicks.forEach((p, i) => {
      g.strokeStyle = "#ff00aa";
      g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.moveTo(p.x - r * 2, p.y); g.lineTo(p.x + r * 2, p.y); g.moveTo(p.x, p.y - r * 2); g.lineTo(p.x, p.y + r * 2); g.stroke();
      g.fillStyle = "#ff00aa";
      g.font = `bold ${r * 2.4}px sans-serif`;
      g.fillText(String(i + 1), p.x + r * 1.6, p.y - r * 1.6);
    });
  }, [frame, clicks]);

  if (!openState || !machine) return null;
  const camSizes = openCameraSizes();
  const close = () => {
    if (getState().progress?.running) return toast(t("A job is running. Stop it first, then close."), "info");
    setState({ cameraAlignOpen: false });
  };
  const setLayer = (patch: Partial<Layer>) => {
    const doc = getState().doc;
    commit({ ...doc, layers: doc.layers.map((l) => (l.name === SQUARES_LAYER ? { ...l, ...patch } : l)) });
  };

  const useCamera = async (id: string) => {
    setErr("");
    setNet(isNet(id));
    if (id === NET) {
      // its address comes next
      closeCamera();
      setState({ cameraDevice: "" });
      return;
    }
    try {
      setState({ cameraDevice: id });
      if (id === XTOOL_CAM) {
        setSnapping(true);
        try {
          await snapXtool();
        } finally {
          setSnapping(false);
        }
      } else if (isNet(id)) {
        closeCamera();
        setSnapping(true);
        try {
          await snapNet(id);
        } catch (e) {
          setState({ cameraDevice: "" }); // not the last photo from another address
          throw e;
        } finally {
          setSnapping(false);
        }
      } else if (id === PHOTO) {
        closeCamera();
        const path = await open({ filters: [{ name: "Photo of the bed", extensions: ["jpg", "jpeg", "png"] }] });
        if (!path || Array.isArray(path)) return;
        await loadPhoto(path);
      } else {
        await openCamera(id);
        setCams(await listCameras()); // labels and ids appear after permission
        // before it, the list had no ids: keep the real one, or the alignment couldn't find its camera again
        setState({ cameraDevice: id || openDeviceId() });
      }
      setFrame(null);
      setHover(null);
      setClicks([]);
      setErr("");
      setState({});
    } catch (e) {
      setErr(cameraError(e));
    }
  };

  // the laser got another IP address: its camera hasn't moved, so the alignment still holds
  const saved = getState().cameraCalibs[machine.id];
  const movedCalib = !!saved && isNet(saved.source) && isNet(device) && saved.source !== device && sourceElement() instanceof HTMLImageElement ? saved : null;
  const keepAlignment = () => {
    if (!movedCalib) return;
    const f = grabFrame();
    if (!f || f.width !== movedCalib.imageW || f.height !== movedCalib.imageH) return setErr("This camera's picture has a different size, so it needs aligning again.");
    setState((s) => ({ cameraCalibs: { ...s.cameraCalibs, [machine.id]: { ...movedCalib, source: device } }, cameraOverlay: true }));
    saveCalibs();
    updateOverlay();
    toast("Saved the camera's new address.");
    close();
  };

  const capture = async () => {
    if (device === XTOOL_CAM || isNet(device)) {
      // the marks were just burned: take a fresh photo
      setSnapping(true);
      try {
        await (isNet(device) ? snapNet(device) : snapXtool());
      } catch (e) {
        setSnapping(false);
        return setErr(String(e).replace(/^Error: /, ""));
      }
      setSnapping(false);
    }
    // a camera over the bed: opened again if it was lost while the squares burned, and a picture from now
    if (device && !isStill(device)) {
      setSnapping(true);
      try {
        await openCamera(device);
        await freshFrame();
      } catch (e) {
        return setErr(e instanceof DOMException ? cameraError(e) : String(e).replace(/^Error: /, ""));
      } finally {
        setSnapping(false);
      }
    }
    const f = grabFrame();
    if (!f) return setErr(t("No image yet — pick a camera or a photo first."));
    setFrame(f);
    const found = layout ? findSquares(f, layout) : { error: "" };
    if ("error" in found) {
      setClicks([]);
      setErr(t("{error} Or click the squares' centres yourself.", { error: String(found.error) }));
      setStep("click");
    } else {
      setErr("");
      setClicks(found.centres);
      setStep("result");
    }
  };

  const toImage = (e: React.MouseEvent<HTMLCanvasElement>): Pt => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * frame!.width, y: ((e.clientY - r.top) / r.height) * frame!.height };
  };
  const onPicClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const p = toImage(e);
    // click near an existing mark moves it; otherwise place the next one
    const near = clicks.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) < frame!.width / 60);
    if (near >= 0) setClicks(clicks.map((q, i) => (i === near ? p : q)));
    else if (clicks.length < N) setClicks([...clicks, p]);
  };

  const result = (() => {
    if (clicks.length !== N || !frame) return null;
    try {
      const k = autoLens ? autoK1(clicks, bedMarks, frame.width, frame.height) : k1;
      return { k, ...calibrate(clicks, bedMarks, k, frame.width, frame.height) };
    } catch (e) {
      return { error: String(e).replace(/^Error: /, "") };
    }
  })();

  /** X1: one-time red-dot calibration, then learn the bed markers. */
  const learnX1 = async () => {
    setErr("");
    setLearning(true);
    try {
      // 1. homed photo → fit the camera to the 8 bed targets
      setStage(t("Taking a photo of the bed — the head homes and the lights come on…"));
      const img = await snapXtool();
      const W = img.naturalWidth, H = img.naturalHeight;
      if (!profile) return setErr(t("LaserDog doesn't know this model's bed targets yet, so it can't line the camera up by itself."));
      const targets = profile.targets;
      const model = x1ModelFromBlobs(lastBlobs, W, H, targets, undefined, profile.priorImg, profile.lens);
      if ("error" in model) return setErr(model.error);
      // 2. red dot at a few spots the head doesn't hide → place it on the laser grid
      const prior = getState().cameraCalibs[machine.id]?.x1?.place ?? profile.priorPlace;
      setStage(t("Finding the red dot at {length} spots at the back-left — the head moves, nothing is burned…", { length: String(profile.survey.length) }));
      const { dots, bedV } = await surveyXtool(profile.survey.map((laser) => ({ laser, img: x1Predict(model, prior, laser, W, H, X1_SURVEY_V) })));
      const placed = x1Place(model, dots, W, H, bedV, profile.dotCorrection);
      if ("error" in placed) return setErr(placed.error);
      const at = x1CalibAt(model, placed.place, getState().materialHeight);
      const calib: CameraCalib = {
        machineId: machine.id, source: XTOOL_CAM, label: t("xTool X1 camera"),
        imageW: W, imageH: H, k1: model.k1, k2: model.k2, k3: model.k3, h: at.h, hInv: at.hInv,
        rmsMm: model.rmsMm, maxMm: model.maxMm, created: new Date().toISOString(),
        x1: { targets, model, place: placed.place, placeRmsMm: placed.rmsMm },
      };
      // a fresh snap so the overlay shows the bed without the head in the way
      setStage(t("Taking a fresh photo of the bed…"));
      await snapXtool();
      setState((s) => ({ cameraCalibs: { ...s.cameraCalibs, [machine.id]: calib }, cameraOverlay: true, cameraDevice: XTOOL_CAM }));
      saveCalibs();
      updateOverlay();
      const u = getState().units, d = u === "in" ? 4 : 2;
      toast(t("Camera aligned: bed targets fit to {rmsMm}, red dot at {length} spots agrees to {rmsMm2}.", { rmsMm: String(fmtLenU(model.rmsMm, u, d)), length: String(dots.length), rmsMm2: String(fmtLenU(placed.rmsMm, u, d)) }));
      close();
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
    } finally {
      setLearning(false);
      setStage("");
    }
  };

  /** X1: take a photo and align from the learned markers. */
  const alignX1 = async () => {
    setErr("");
    setLearning(true);
    setStage(t("Taking a photo and lining it up with the bed targets…"));
    try {
      toast(await refreshXtool());
      close();
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
    } finally {
      setLearning(false);
      setStage("");
    }
  };

  const saveCalib = () => {
    if (!result || "error" in result || !frame) return;
    const calib: CameraCalib = {
      machineId: machine.id,
      source: device || PHOTO,
      label: device === XTOOL_CAM ? t("xTool X1 camera") : cams.find((c) => c.id === device)?.label ?? (device === PHOTO ? t("Photo") : isNet(device) ? t("Network camera") : t("Camera")),
      imageW: frame.width,
      imageH: frame.height,
      k1: result.k,
      h: result.h,
      hInv: result.hInv,
      rmsMm: result.rmsMm,
      maxMm: result.maxMm,
      created: new Date().toISOString(),
    };
    setState((s) => ({ cameraCalibs: { ...s.cameraCalibs, [machine.id]: calib }, cameraOverlay: true }));
    saveCalibs();
    updateOverlay();
    const u = getState().units, d = u === "in" ? 4 : 2;
    toast(t("Camera aligned — accuracy {rmsMm} (worst square {maxMm}).", { rmsMm: String(fmtLenU(result.rmsMm, u, d)), maxMm: String(fmtLenU(result.maxMm, u, d)) }));
    close();
  };

  const quality = result && !("error" in result) ? (result.maxMm < 0.5 ? "excellent" : result.maxMm < 1.2 ? "good" : "poor") : null;
  const nextMark = clicks.length < N ? bedMarks[clicks.length] : null;

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal camera-align">
        <header>
          <h2>{t("Align camera")}</h2>
          {!xtoolCam && <div className="steps">
            {(["source", "marks", "click", "result"] as Step[]).map((s, i) => (
              <span key={s} className={s === step ? "on" : ""}>{i + 1}. {{ source: t("Camera"), marks: t("Engrave squares"), click: t("Find squares"), result: t("Check") }[s]}</span>
            ))}
          </div>}
          <button className="icon-btn" disabled={running} onClick={close}>✕</button>
        </header>
        <div className="align-body">
          {step === "source" && (
            <>
              {xtoolCam ? (
                <div className="row"><b>{t("Camera:")}</b>{t("the X1's built-in workspace camera")}</div>
              ) : (
                <div className="row">
                  <PopSelect
                    className="grow"
                    value={net ? NET : device}
                    placeholder={t(t("Choose a camera…"))}
                    onChange={useCamera}
                    options={[...cams.map((c) => ({ value: c.id, label: c.label })), { value: NET, label: t("Network camera…") }, { value: PHOTO, label: t("Use a photo of the bed…") }]}
                  />
                  <button className="btn small" onClick={() => listCameras().then(setCams)}>↻</button>
                </div>
              )}
              {!xtoolCam && !net && device !== PHOTO && (
                <div className="row">
                  <span>{t("Picture size")}</span>
                  <PopSelect
                    className="auto"
                    value={size}
                    onChange={(v) => { setCameraSize(v); setSize(v); if (device) void useCamera(device).then(() => redraw((n) => n + 1)); }}
                    options={sizesFor(camSizes.max, size).map((v) => ({ value: v, label: sizeLabel(v) }))}
                  />
                  <span className="muted-text">{t("Smaller if the camera stops or isn't found. Align again after changing it.")}</span>
                </div>
              )}
              {!xtoolCam && !net && device !== PHOTO && (
                <div className="muted-text">
                  {t("If the picture misses part of the bed, try a 4:3 size: many cameras see more with it.")}
                  {camSizes.now && ` ${t("The camera's picture is now {w} × {h}.", { w: String(camSizes.now.w), h: String(camSizes.now.h) })}`}
                </div>
              )}
              {!xtoolCam && net && (
                <>
                  <div className="row">
                    <input className="grow" autoFocus value={url} placeholder="http://192.168.1.50/photo.jpg" onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && url.trim() && !snapping && void useCamera(NET + netUrl(url))} />
                    <button className="btn small" disabled={!url.trim() || snapping} onClick={() => useCamera(NET + netUrl(url))}>{snapping ? <span className="spinner" /> : t("Take a picture")}</button>
                  </div>
                  <div className="muted-text">{t("The web address of the camera's picture. Some lasers share their built-in camera this way over Wi-Fi: the laser's description in Add Laser gives the address if LaserDog knows it.")}</div>
                  {movedCalib && <button className="btn small" onClick={keepAlignment}>{t("Same camera, new address: keep the alignment")}</button>}
                </>
              )}
              {snapping && !net && <div className="muted-text busy-line"><span className="spinner" />{t("Taking a photo — the head homes and the lights come on. Keep the lid closed…")}</div>}
              {device === XTOOL_CAM && !snapping && learning && (
                <div className="muted-text busy-line"><span className="spinner" />{stage || t("Working…")}</div>
              )}
              {device === XTOOL_CAM && !snapping && (
                <div className="muted-text">
                  {learning
                    ? t("Calibrating takes about 2 minutes (lining up from the targets, about 15 seconds). Keep the lid closed.")
                    : hasMarkers
                      ? t("LaserDog knows this X1's bed targets: Align from targets takes a photo and lines it up. Calibrate again if the result looks off.")
                      : profile
                        ? t("Nothing to engrave: LaserDog photographs the X1's own bed targets and places them with its red dot (bare bed, no honeycomb or grid, lid closed). After that, every photo lines itself up.")
                        : t("LaserDog doesn't know this model's bed targets yet, so it can't line its camera up by itself.")}
                </div>
              )}
              <div className="live" ref={live}>{!sourceElement() && !snapping && !xtoolCam && <div className="muted-text">{t("Pick the camera mounted over your laser — or a photo taken from directly above the bed (a phone photo works).")}</div>}</div>
              {!xtoolCam && <div className="muted-text">{t("The camera must not move after alignment. Re-align if you bump it or change the lid height.")}</div>}
            </>
          )}
          {step === "marks" && (
            <div className="marks-help">
              <p><b>1.</b>{" "}{t("Lay a letter sheet (8.5 × 11 in) of black scratch paper landscape, close to the middle of the bed, and focus the laser on it.")}</p>
              <p><b>2.</b>{" "}{t("Check the settings suit your laser, then engrave the nine squares.")}</p>
              {squares && (
                <div className="calibrate-settings">
                  <BurnFields m={machine} layer={squares} setLayer={setLayer} />
                  <Num label={t("DPI")} value={Math.round(25.4 / squares.interval)} min={25} max={1000} step={10} digits={0} onChange={(v) => setLayer({ interval: 25.4 / v })} />
                </div>
              )}
              <div className="row">
                {running
                  ? <><button className="btn" onClick={() => stopLaser()}>{t("Stop")}</button><span className="spinner" />{progress} %</>
                  : <button className="btn go" disabled={!connected || !squares} onClick={() => startJob()}>{t("Run")}</button>}
                {!connected && <span className="muted-text">{t("Connect to the laser first, then calibrate it.")}</span>}
              </div>
              <p className="muted-text">{t("Already engraved the squares? Skip straight to the next step. LaserDog finds them in the picture by itself.")}</p>
              <svg viewBox={`0 0 ${machine.bedW} ${machine.bedH}`} className="bed-mini">
                <rect width={machine.bedW} height={machine.bedH} style={{ fill: "var(--bed)", stroke: "var(--grid-major)" }} />
                {layout && <rect x={layout.sheet.x} y={layout.sheet.y} width={layout.sheet.w} height={layout.sheet.h} style={{ fill: "#222", stroke: "var(--grid-major)" }} />}
                {layout && bedMarks.map((p, i) => (
                  <g key={i}>
                    <rect x={p.x - layout.size / 2} y={p.y - layout.size / 2} width={layout.size} height={layout.size} fill="#ff00aa" />
                    <text x={p.x + layout.size * 0.7} y={p.y + layout.size * 1.4} fill="#ff00aa" fontSize={Math.max(layout.size, machine.bedW / 30)}>{i + 1}</text>
                  </g>
                ))}
              </svg>
            </div>
          )}
          {step === "click" && frame && (
            <div className="click-wrap">
              <div className="click-guide">
                {nextMark ? (
                  <>{t("Click the centre of square")}{" "}<b>{clicks.length + 1}</b> <span className="muted-text">({getState().units === "in" ? t("{v}, {v2} in", { v: String((nextMark.x / 25.4).toFixed(2)), v2: String((bedUpY(nextMark.y) / 25.4).toFixed(2)) }) : t("{v}, {v2} mm", { v: String(nextMark.x.toFixed(0)), v2: String(bedUpY(nextMark.y).toFixed(0)) })}{" "}{t("on the bed)")}</span></>
                ) : (
                  <>{t("All")}{" "}{N}{" "}{t("squares placed — click near one to move it, or continue.")}</>
                )}
                <button className="link-btn" disabled={!clicks.length} onClick={() => setClicks(clicks.slice(0, -1))}>{t("Undo last")}</button>
              </div>
              <div className="pic-holder">
                <canvas ref={pic} className="pic" style={{ cursor: CROSS_CURSOR }} onClick={onPicClick} onMouseMove={(e) => setHover(toImage(e))} onMouseLeave={() => setHover(null)} />
                {hover && <Loupe frame={frame} at={hover} />}
              </div>
            </div>
          )}
          {step === "result" && result && (
            "error" in result ? (
              <div className="warning">⚠ {result.error}</div>
            ) : (
              <div className="result">
                <div className={`quality q-${quality}`}>{t("Accuracy:")}{" "}<b>{fmtLenU(result.rmsMm, getState().units, getState().units === "in" ? 4 : 2)}</b>{" "}{t("average, worst square")}{" "}{fmtLenU(result.maxMm, getState().units, getState().units === "in" ? 4 : 2)} — {quality}
                </div>
                {quality === "poor" && <div className="warning">{t("The squares don't fit well. Check that each one is on a square's centre, in order (1 →")}{" "}{N}{t(", row by row from the back left), and that the lens correction is on.")}</div>}
                <Toggle label={t("Correct lens distortion automatically")} value={autoLens} onChange={setAutoLens} />
                {!autoLens && (
                  <label className="field">
                    <span className="field-label">{t("Lens correction (barrel −, pincushion +):")}{" "}{k1.toFixed(3)}</span>
                    <input type="range" min={-0.4} max={0.3} step={0.005} value={k1} onChange={(e) => setK1(parseFloat(e.target.value))} />
                  </label>
                )}
                {autoLens && <div className="muted-text">{t("Lens correction found:")}{" "}{result.k.toFixed(3)}</div>}
              </div>
            )
          )}
          {err && <div className="warning">⚠ {err}</div>}
        </div>
        <footer>
          {step !== "source" && <button className="btn" disabled={running} onClick={() => setStep(step === "result" ? "click" : step === "click" ? "marks" : "source")}>{t("Back")}</button>}
          <span className="spacer" />
          {step === "source" && device === XTOOL_CAM && !!profile && (
            <>
              {hasMarkers && <button className="btn" disabled={learning || snapping} onClick={alignX1}>{t("Align from targets")}</button>}
              <button className={hasMarkers ? "btn" : "btn primary"} disabled={learning || snapping} onClick={learnX1}>{learning ? <><span className="spinner" />{t("Working…")}</> : hasMarkers ? t("Calibrate again") : t("Calibrate camera (once, ~2 min)")}</button>
            </>
          )}
          {step === "source" && device !== XTOOL_CAM && <button className="btn primary" disabled={!sourceElement() || snapping} onClick={() => setStep("marks")}>{t("Next")}</button>}
          {step === "marks" && <button className="btn primary" disabled={snapping || running} onClick={capture}>{snapping ? <><span className="spinner" />{t("Taking a photo…")}</> : t("Squares are engraved — take picture")}</button>}
          {step === "click" && (
            <>
              {device !== PHOTO && <button className="btn" disabled={snapping} onClick={capture}>{snapping ? <><span className="spinner" />{t("Taking a photo…")}</> : t("Retake")}</button>}
              <button className="btn primary" disabled={clicks.length !== N} onClick={() => setStep("result")}>{t("Check alignment")}</button>
            </>
          )}
          {step === "result" && <button className="btn go" disabled={!result || "error" in result} onClick={saveCalib}>{t("Save alignment")}</button>}
        </footer>
      </div>
    </div>
  );
}

/** 5× magnifier so mark centers can be hit precisely. */
const loupeCache = new WeakMap<ImageData, HTMLCanvasElement>();

function Loupe({ frame, at }: { frame: ImageData; at: Pt }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const g = c.getContext("2d")!;
    let src = loupeCache.get(frame);
    if (!src) {
      src = document.createElement("canvas");
      src.width = frame.width;
      src.height = frame.height;
      src.getContext("2d")!.putImageData(frame, 0, 0);
      loupeCache.set(frame, src);
    }
    const R = 24;
    g.imageSmoothingEnabled = false;
    g.clearRect(0, 0, 160, 160);
    g.drawImage(src, at.x - R, at.y - R, R * 2, R * 2, 0, 0, 160, 160);
    g.strokeStyle = "#ff00aa";
    g.beginPath(); g.moveTo(80, 60); g.lineTo(80, 100); g.moveTo(60, 80); g.lineTo(100, 80); g.stroke();
  }, [frame, at]);
  return <canvas ref={ref} width={160} height={160} className="loupe" />;
}
