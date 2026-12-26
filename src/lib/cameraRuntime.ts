// Camera sources (USB camera via getUserMedia, or a photo of the bed), saved
// calibrations, and the bed-space overlay image drawn under the design.
import { t as tr } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { api, events, type XtoolPhoto } from "./api";
import { applyH, bedToImage, distort, invert3, sameShape, undistort, warpToBed, type CameraCalib } from "./camera";
import { brightness, type BedPicture } from "./findMarks";
import { X1_TARGET_COUNT, x1CalibAt, x1ModelFromBlobs, type Blob, type DotSeen } from "./xcamAlign";
import { CAMERA_SIZES, DEFAULT_SIZE, sizeOf, sizesToTry } from "./cameraSizes";
import type { Pt } from "./types";
import { getState, inTab, setState, tabLocal, toast } from "./store";
import { fmtLen } from "./units";
import { capsFor, linkCaps } from "./caps";

export const PHOTO = "photo";
/** the xTool X1's workspace camera (in the lid): a photo the laser takes on request */
export const XTOOL_CAM = "xtool-far";
/** the xTool F2 Ultra's camera: photos come straightened onto the field (factory calibration) */
export const XTOOL_FIELD = "xtool-field";
/** a camera with a web address (a laser that serves its camera's picture over Wi-Fi, a network camera): "net:" + address */
export const NET = "net:";
export const isNet = (id: string | undefined) => !!id?.startsWith(NET);
/** The address as typed, with http:// if it was left out. */
export const netUrl = (typed: string) => (/^https?:\/\//i.test(typed.trim()) ? typed.trim() : `http://${typed.trim()}`);

/** sources that are still photos rather than a live video stream */
export const isStill = (id: string | undefined) => isNet(id) || id === PHOTO || id === XTOOL_CAM || id === XTOOL_FIELD;

let stream: MediaStream | null = null;
let video: HTMLVideoElement | null = null;
let photo: HTMLImageElement | null = null;
/** bed-space overlay, drawn by the design canvas */
export let overlay: HTMLCanvasElement | null = null;
let liveTimer: ReturnType<typeof setInterval> | null = null;

export async function listCameras(): Promise<{ id: string; label: string }[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === "videoinput").map((d, i) => ({ id: d.deviceId, label: d.label || tr("Camera {v}", { v: String(i + 1) }) }));
}

/** the picture size a USB camera is asked for; smaller ones need less of the USB port */
let wanted = DEFAULT_SIZE;
export const cameraSize = () => wanted;
/** Ask for another size from the next opening on (saved with the calibrations). */
export function setCameraSize(size: string) {
  if (!CAMERA_SIZES.includes(size)) return;
  wanted = size;
  saveCalibs();
}

/** what the open camera was asked for, to keep using it instead of opening it again */
let openFor = "";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const streaming = () => !!video && !!stream?.getVideoTracks().some((t) => t.readyState === "live");

// one opening at a time: two at once would each find the camera in use
let opening: Promise<unknown> = Promise.resolve();
export function openCamera(deviceId: string): Promise<HTMLVideoElement> {
  const next = opening.catch(() => {}).then(() => openNow(deviceId));
  opening = next;
  return next;
}

async function openNow(deviceId: string): Promise<HTMLVideoElement> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error(tr("Camera access isn't available in this window."));
  const key = `${deviceId} ${wanted}`;
  // already open: closing it to open it again at once fails on Windows, where a webcam takes a moment to be let go
  if (deviceId && openFor === key && streaming()) {
    await video!.play().catch(() => {});
    return video!;
  }
  closeCamera();
  const got = await getStream(deviceId);
  const el = document.createElement("video");
  el.muted = true;
  el.playsInline = true;
  el.srcObject = got;
  stream = got;
  video = el;
  openFor = `${deviceId || (got.getVideoTracks()[0]?.getSettings().deviceId ?? "")} ${wanted}`;
  // the browser pauses a video that's taken off the page (the align window's next step), and its last picture would
  // then be used for every photo: keep it running for as long as it's the camera
  el.addEventListener("pause", () => { if (video === el) el.play().catch(() => {}); });
  // unplugged, or lost by the USB port: forget it, so the next photo opens it again
  got.getVideoTracks().forEach((t) => t.addEventListener("ended", () => { if (stream === got) closeCamera(); }));
  await el.play();
  if (!el.videoWidth) await Promise.race([new Promise((r) => el.addEventListener("loadedmetadata", r, { once: true })), wait(5000)]);
  return el;
}

/** The camera's stream: tried again while the camera is still being let go, then at smaller sizes. */
async function getStream(deviceId: string): Promise<MediaStream> {
  let last: unknown;
  for (const size of sizesToTry(wanted)) {
    const { w, h } = sizeOf(size);
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: w }, height: { ideal: h } },
          audio: false,
        });
      } catch (e) {
        last = e;
        const name = (e as DOMException)?.name;
        if (name !== "NotReadableError" && name !== "AbortError") throw e;
        await wait(700);
      }
    }
  }
  throw last;
}

/** The id of the camera that's open, as the system knows it ("" before the camera has been allowed). */
export const openDeviceId = () => stream?.getVideoTracks()[0]?.getSettings().deviceId ?? "";

/** The largest picture the open camera can give, and the one it gives now (null: none open, or it doesn't say). */
export function openCameraSizes(): { max: { w: number; h: number } | null; now: { w: number; h: number } | null } {
  const caps = stream?.getVideoTracks()[0]?.getCapabilities?.();
  const w = caps?.width?.max, h = caps?.height?.max;
  return { max: w && h ? { w, h } : null, now: video?.videoWidth ? { w: video.videoWidth, h: video.videoHeight } : null };
}

/** What went wrong with opening a camera, in words. */
export function cameraError(e: unknown): string {
  const name = (e as DOMException)?.name;
  if (name === "NotAllowedError") return tr("Camera access was refused. Allow LaserDog in System Settings → Privacy & Security → Camera, then try again.");
  if (name === "NotReadableError" || name === "AbortError") return tr("The camera is there, but it didn't start. Close other programs that use it, plug it straight into the computer (not the laser's USB hub), or choose a smaller picture size.");
  if (name === "NotFoundError" || name === "OverconstrainedError") return tr("The camera isn't available — is it plugged in?");
  return tr("Could not open the camera: {e}", { e: String(e) });
}

export function closeCamera() {
  const old = stream;
  stream = null;
  video = null;
  openFor = "";
  old?.getTracks().forEach((t) => t.stop());
}

/** Wait until the camera over the bed has a picture newer than now (nothing to wait for with a photo). */
export async function freshFrame(): Promise<void> {
  const el = sourceElement();
  if (!(el instanceof HTMLVideoElement)) return;
  if (el.paused) await el.play().catch(() => {});
  const from = el.currentTime;
  // two pictures on: the first may have been taken before this was asked for
  for (let i = 0, seen = from, n = 0; i < 60 && n < 2; i++) {
    await wait(50);
    if (el.currentTime > seen) { seen = el.currentTime; n++; }
  }
  if (el.currentTime === from) {
    closeCamera();
    throw new Error(tr("The camera stopped sending pictures. Check its cable, or choose a smaller picture size."));
  }
}

async function decodePhoto(path: string): Promise<HTMLImageElement> {
  const b64 = await api.readB64(path);
  const ext = path.split(".").pop()?.toLowerCase();
  const mime = ext === "png" ? "image/png" : ext === "heic" ? "image/heic" : "image/jpeg";
  const img = new Image();
  img.src = `data:${mime};base64,${b64}`;
  await img.decode();
  return img;
}

/** Take a photo with a network camera (`id`: "net:" + its address) and make it the current image. */
export async function snapNet(id: string): Promise<HTMLImageElement> {
  const tab = getState().tabId;
  const img = new Image();
  img.src = await api.cameraUrlPhoto(id.slice(NET.length));
  await img.decode();
  // the tab that asked, wherever it is now
  inTab(tab, () => { photo = img; });
  return img;
}

export async function loadPhoto(path: string): Promise<HTMLImageElement> {
  photo = await decodePhoto(path);
  return photo;
}

// The photo and the overlay made from it are the laser tab's (each tab its own laser and bed); the live camera is
// the computer's, one for all tabs. A photo the laser sends after its tab went to the back is put in that tab
// (`inTab`: the warp is done at once).
tabLocal({
  save: () => ({ photo, overlay, lastBlobs }),
  load: (v) => {
    photo = v?.photo ?? null;
    overlay = v?.overlay ?? null;
    lastBlobs = v?.lastBlobs ?? [];
  },
});

export const sourceElement = (): HTMLVideoElement | HTMLImageElement | null => (isStill(getState().cameraDevice) ? photo : video);

/** blobs (candidate markers) in the last xTool photo */
export let lastBlobs: Blob[] = [];

/** Wait for one Tauri event (with a timeout). */
function once<T>(sub: (f: (m: T) => void) => Promise<() => void>, ms: number, timeout: T): Promise<T> {
  return new Promise((resolve) => {
    let un: (() => void) | null = null;
    const timer = setTimeout(() => { un?.(); resolve(timeout); }, ms);
    sub((m) => { clearTimeout(timer); un?.(); resolve(m); }).then((u) => (un = u));
  });
}

function needXtool() {
  const s = getState();
  if (!s.connected || !linkCaps(s).tools) throw new Error(tr("Connect to the laser over the network first."));
}

/** Ask the xTool X1 for a fresh photo and make it the current image. Takes a
 * few seconds: the head homes and the lights come on (lid closed). */
export async function snapXtool(): Promise<HTMLImageElement> {
  needXtool();
  const tab = getState().tabId;
  closeCamera();
  // only the lid camera's photo (the head camera's close-ups arrive on the same event)
  const result = once<XtoolPhoto>((f) => events.photo((m) => { if (m.camera !== "near") f(m); }), 120_000, { camera: "far", path: null, error: tr("The laser didn't send a photo (timed out)."), blobs: [] });
  await api.xtoolCameraSnap(getState().session, "far");
  const m = await result;
  if (!m.path) throw new Error(m.error ?? tr("No photo."));
  const img = await decodePhoto(m.path);
  // the tab that asked, wherever it is now
  inTab(tab, () => {
    lastBlobs = m.blobs;
    photo = img;
  });
  return img;
}

// ---------------------------------------------------------------- xTool F2 Ultra camera

/** Take a photo with the F2 Ultra's camera. It arrives already straightened onto the field
 * (its factory calibration), so it lines up with the bed by scale alone: no aligning. */
export async function refreshXtoolField(): Promise<string> {
  needXtool();
  const m = getState().machine!;
  const tab = getState().tabId;
  // up to 2 minutes for the lid to be opened (P3), then the photo itself
  const result = once<XtoolPhoto>((f) => events.photo((p) => { if (p.camera === "field") f(p); }), 200_000, { camera: "field", path: null, error: tr("The laser didn't send a photo (timed out)."), blobs: [] });
  // the P3 straightens its photo for the material's thickness
  const height = getState().materialHeight || 0;
  await api.xtoolCameraSnap(getState().session, "main", height);
  const r = await result;
  if (!r.path) throw new Error(r.error ?? tr("No photo."));
  const img = await decodePhoto(r.path);
  heightAt.set(img, height);
  const ppm = img.naturalWidth / m.bedW; // the photo covers the field exactly
  const old = getState().cameraCalibs[m.id];
  const calib: CameraCalib = {
    machineId: m.id, source: XTOOL_FIELD, label: tr("Laser camera"),
    imageW: img.naturalWidth, imageH: img.naturalHeight, k1: 0,
    h: [1 / ppm, 0, 0, 0, 1 / ppm, 0, 0, 0, 1], hInv: [ppm, 0, 0, 0, ppm, 0, 0, 0, 1],
    rmsMm: 0, maxMm: 0, created: new Date().toISOString(),
    nudgeX: old?.source === XTOOL_FIELD ? old.nudgeX : 0, nudgeY: old?.source === XTOOL_FIELD ? old.nudgeY : 0,
  };
  // into the tab that asked (in the back now, maybe)
  inTab(tab, () => {
    photo = img;
    setState((s) => ({ cameraCalibs: { ...s.cameraCalibs, [m.id]: calib }, cameraOverlay: true, cameraDevice: XTOOL_FIELD }));
    saveCalibs();
    updateOverlay();
  });
  return tr("Photo updated.");
}

// ---------------------------------------------------------------- head camera (xTool X1 "near")

const setHeadCam = (patch: Partial<ReturnType<typeof getState>["headCam"]>) => setState((s) => ({ headCam: { ...s.headCam, ...patch } }));

/** Take a close-up with the head camera where the head is now (no homing). */
export async function headCamSnap() {
  needXtool();
  setHeadCam({ open: true, busy: true, at: tr("where the head is") });
  try {
    await api.xtoolCameraSnap(getState().session, "near");
  } catch (e) {
    setHeadCam({ busy: false });
    throw e;
  }
}

/** Move the head over a design point (laser off) and take a close-up there. */
export async function headCamLookAt(at: { x: number; y: number }) {
  needXtool();
  const m = getState().machine!;
  setHeadCam({ open: true, busy: true, picking: false, at: getState().units === "in" ? `at X ${(at.x / 25.4).toFixed(2)}, Y ${(at.y / 25.4).toFixed(2)} in` : `at X ${at.x.toFixed(0)}, Y ${at.y.toFixed(0)} mm` });
  try {
    await api.xtoolLookAt(getState().session, at, m);
  } catch (e) {
    setHeadCam({ busy: false });
    throw e;
  }
}

/** A head-camera photo arrived (or failed). */
export async function headCamPhoto(m: XtoolPhoto) {
  if (m.camera !== "near") return;
  if (!m.path) return setHeadCam({ busy: false });
  const b64 = await api.readB64(m.path);
  setHeadCam({ busy: false, src: `data:image/jpeg;base64,${b64}` });
}

/** Red-dot survey: put the dot at each laser point and look for it near the
 * expected image position. Returns where it was seen. */
export async function surveyXtool(points: { laser: Pt; img: Pt }[]): Promise<{ dots: DotSeen[]; bedV: number }> {
  needXtool();
  const m = getState().machine!;
  const result = once(events.learn, 300_000, { dots: [], error: tr("The calibration timed out."), bedV: 0 });
  await api.xtoolCameraLearn(getState().session, m, points.map((p) => [p.laser.x, p.laser.y, p.img.x, p.img.y]));
  const r = await result;
  if (r.error) throw new Error(r.error);
  return { dots: r.dots, bedV: r.bedV };
}

/** Take a new X1 photo, re-fit the camera from the bed targets (when learned),
 * and redraw the overlay. Returns a short note for the user.
 * The fit is only redone when all 8 targets are visible: material covering one
 * bends a re-fit by 1–2 mm (corner test 2026-12-01), while the saved fit stays
 * right, so with any target covered the saved alignment is kept as it is. */
export async function refreshXtool(): Promise<string> {
  const tab = getState().tabId;
  const img = await snapXtool();
  return inTab(tab, () => alignAndDraw(img)) ?? tr("Photo updated.");
}

/** The new X1 photo: re-aligned from the bed targets when they're all in view, then drawn (in its tab's state). */
function alignAndDraw(img: HTMLImageElement): string {
  const calib = currentCalib();
  let note = tr("Photo updated.");
  if (calib?.x1) {
    const m = x1ModelFromBlobs(lastBlobs, img.naturalWidth, img.naturalHeight, calib.x1.targets, calib.x1.model);
    const hidden = "error" in m ? 0 : X1_TARGET_COUNT - (m.targetsFound ?? 0);
    if ("error" in m) note = `Photo updated, but not re-aligned: ${m.error}`;
    else if (hidden > 0) {
      note = `Photo updated. ${hidden} of the ${X1_TARGET_COUNT} bed targets ${hidden === 1 ? "is" : "are"} covered, so LaserDog kept the saved camera alignment.`;
    } else {
      const next = { ...calib, x1: { ...calib.x1, model: m }, rmsMm: m.rmsMm, maxMm: m.maxMm };
      setState((s) => ({ cameraCalibs: { ...s.cameraCalibs, [calib.machineId]: next } }));
      saveCalibs();
      note = `Photo updated and aligned from the bed targets (±${fmtLen(+m.rmsMm.toFixed(1), getState().units)}).`;
    }
  }
  updateOverlay();
  return note;
}

export function sourceSize(): { w: number; h: number } | null {
  const s = sourceElement();
  if (!s) return null;
  return s instanceof HTMLVideoElement ? { w: s.videoWidth, h: s.videoHeight } : { w: s.naturalWidth, h: s.naturalHeight };
}

/** Current frame as pixels (live camera snapshot, or the photo). */
export function grabFrame(): ImageData | null {
  const s = sourceElement();
  const sz = sourceSize();
  if (!s || !sz || !sz.w) return null;
  const c = document.createElement("canvas");
  c.width = sz.w;
  c.height = sz.h;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(s, 0, 0);
  return g.getImageData(0, 0, sz.w, sz.h);
}

// ---------------------------------------------------------------- calibrations

export async function loadCalibs() {
  try {
    const raw = await invoke<string>("appdata_load", { name: "camera.json" });
    if (raw.trim()) {
      const v = JSON.parse(raw);
      if (CAMERA_SIZES.includes(v.size)) wanted = v.size;
      setState({ cameraCalibs: v.calibs ?? {}, cameraDevice: v.device ?? "" });
    }
  } catch (e) {
    toast(tr("Could not read camera settings: {e}", { e: String(e) }), "error");
  }
}

export function saveCalibs() {
  const s = getState();
  invoke("appdata_save", { name: "camera.json", json: JSON.stringify({ calibs: s.cameraCalibs, device: s.cameraDevice, size: wanted }) }).catch((e) =>
    toast(tr("Could not save camera settings: {e}", { e: String(e) }), "error"),
  );
}

export function currentCalib(): CameraCalib | null {
  const s = getState();
  return s.machine ? s.cameraCalibs[s.machine.id] ?? null : null;
}

// ---------------------------------------------------------------- overlay

/** Shift an image→bed homography by (dx, dy) mm on the bed. */
function nudged(h: CameraCalib["h"], dx: number, dy: number): { h: CameraCalib["h"]; hInv: CameraCalib["hInv"] } {
  // T·h with T = [1 0 dx; 0 1 dy; 0 0 1]
  const n = [h[0] + dx * h[6], h[1] + dx * h[7], h[2] + dx * h[8], h[3] + dy * h[6], h[4] + dy * h[7], h[5] + dy * h[8], h[6], h[7], h[8]] as CameraCalib["h"];
  return { h: n, hInv: invert3(n) };
}

/** The camera's alignment as it applies now: an X1's at the material height, with the fine-tune shift. */
function effectiveCalib(): CameraCalib | null {
  const s = getState();
  const saved = currentCalib();
  // an X1 camera follows the material height (its model knows the camera's height)
  const base = saved?.x1 ? { ...saved, k1: saved.x1.model.k1, k2: saved.x1.model.k2, k3: saved.x1.model.k3, ...x1CalibAt(saved.x1.model, saved.x1.place, s.materialHeight) } : saved;
  return base && (base.nudgeX || base.nudgeY) ? { ...base, ...nudged(base.h, base.nudgeX ?? 0, base.nudgeY ?? 0) } : base;
}

/** The current photo and how its pixels and the bed (mm) map to each other through the camera's alignment. */
export function photoMapping(): { frame: ImageData; toBed: (px: Pt) => Pt; toPx: (bed: Pt) => Pt } | null {
  const c = effectiveCalib();
  const frame = grabFrame();
  if (!c || !frame) return null;
  const [k1, k2, k3] = [c.k1 ?? 0, c.k2 ?? 0, c.k3 ?? 0];
  return {
    frame,
    toBed: (px) => applyH(c.h, undistort(px, k1, c.imageW, c.imageH, k2, k3)),
    toPx: (bed) => distort(applyH(c.hInv, bed), k1, c.imageW, c.imageH, k2, k3),
  };
}

/** The photo laid flat on the bed, as sharp as it was taken: to look for something in it. Null without a photo. */
export function bedPicture(): BedPicture | null {
  const c = effectiveCalib(), m = getState().machine, frame = grabFrame();
  if (!c || !m || !frame) return null;
  const a = bedToImage(c, { x: m.bedW / 2, y: m.bedH / 2 }), b = bedToImage(c, { x: m.bedW / 2 + 1, y: m.bedH / 2 });
  const own = Math.hypot(b.x - a.x, b.y - a.y) * (frame.width / c.imageW);
  // no more pixels than the photo has, nor than can be searched in a few seconds
  const ppm = Math.min(own, Math.sqrt(8e6 / (m.bedW * m.bedH)));
  return brightness(warpToBed(frame, c, m.bedW, m.bedH, ppm), ppm);
}

/** the material height each of the laser's own photos was taken for */
const heightAt = new WeakMap<HTMLElement, number>();
/** photos of a print that has been taken off the bed since (Print & Cut's Next Print) */
const before = new WeakSet<HTMLElement>();
/** What's on the bed changes now: the photo doesn't show it any more. */
export function photoIsOld() {
  const el = sourceElement();
  if (el && isStill(getState().cameraDevice)) before.add(el);
}

/** There's a photo that shows what's on this laser's bed (each new one is drawn: `cameraFrameSeq`). */
export function hasBedPhoto(): boolean {
  const el = overlay && currentCalib() ? sourceElement() : null;
  if (!el || before.has(el)) return false;
  // the P3 straightens each photo for the material height: measured since, the old one is a little off
  const at = heightAt.get(el), s = getState();
  return at == null || Math.abs(at - s.materialHeight) < 0.2 || s.machine?.options?.camera !== "lidOpen";
}

/** A photo can be taken now: by the laser's own camera over the network, or by a camera over the bed that's lined up. */
export function cameraReady(s: ReturnType<typeof getState>): boolean {
  const kind = capsFor(s.machine).camera, calib = s.machine ? s.cameraCalibs[s.machine.id] : undefined, tools = s.connected && !!linkCaps(s).tools;
  return kind === "field" ? tools : kind === "head" ? tools && !!calib?.x1 : !!calib;
}

/** Take a new picture with the laser's camera (its own straightened photo, the X1's, or the camera over the bed) and
 *  lay it under the design. A short note on what happened. */
export async function takePhoto(): Promise<string> {
  const s = getState();
  if (capsFor(s.machine).camera === "field") return refreshXtoolField();
  const calib = currentCalib();
  if (calib?.source === XTOOL_CAM) {
    setState({ cameraDevice: XTOOL_CAM });
    return refreshXtool();
  }
  if (calib && isNet(calib.source)) {
    const tab = s.tabId;
    const img = await snapNet(calib.source);
    if (img.naturalWidth !== calib.imageW || img.naturalHeight !== calib.imageH) throw new Error(tr("The camera's picture has a different size now. Align it again with Tools ▸ Calibrate Laser…."));
    inTab(tab, () => { setState({ cameraDevice: calib.source }); updateOverlay(); });
    return tr("Photo updated.");
  }
  if (calib && !isStill(calib.source)) {
    // the aligned camera, opened again if it was lost, and a picture from now
    setState({ cameraDevice: calib.source });
    try {
      await openSaved(calib);
    } catch (e) {
      throw new Error(cameraError(e));
    }
    await freshFrame();
    if (!sameShape(calib, sourceSize())) throw new Error(tr("The camera's picture has a different shape now, so the alignment doesn't fit. Align it again with Tools ▸ Calibrate Laser…."));
  }
  if (!updateOverlay()) throw new Error(calib?.source === PHOTO ? tr("Load a new photo with Align… to refresh a photo overlay.") : tr("The camera isn't available — is it plugged in?"));
  return tr("Photo updated.");
}

/** Re-warp the current frame into bed space. */
export function updateOverlay(): boolean {
  const s = getState();
  const calib = effectiveCalib();
  const m = s.machine;
  if (!calib || !m) return false;
  // a webcam that opened at another shape than it was lined up with: nothing rather than a picture in the wrong place
  if (sourceElement() instanceof HTMLVideoElement && !sameShape(calib, sourceSize())) return false;
  const frame = grabFrame();
  if (!frame) return false;
  const ppm = Math.min(3, 1600 / Math.max(m.bedW, m.bedH));
  const w = warpToBed(frame, calib, m.bedW, m.bedH, ppm);
  const c = overlay ?? document.createElement("canvas");
  c.width = w.width;
  c.height = w.height;
  c.getContext("2d")!.putImageData(new ImageData(w.data, w.width, w.height), 0, 0);
  overlay = c;
  setState((st) => ({ cameraFrameSeq: st.cameraFrameSeq + 1 }));
  return true;
}

export function setLive(on: boolean) {
  if (liveTimer) clearInterval(liveTimer);
  liveTimer = null;
  setState({ cameraLive: on });
  if (on) liveTimer = setInterval(() => updateOverlay(), 1000);
}

/** Open the camera this laser was aligned with. Its id can change (another USB port, cleared permissions): then the one
 *  with the same name, if there's just one. */
async function openSaved(calib: CameraCalib) {
  try {
    await openCamera(calib.source);
  } catch (e) {
    const name = (e as DOMException)?.name;
    if (name !== "OverconstrainedError" && name !== "NotFoundError") throw e;
    const same = (await listCameras()).filter((c) => c.id && c.label === calib.label);
    if (same.length !== 1) throw e;
    await openCamera(same[0].id);
    setState((s) => ({ cameraDevice: same[0].id, cameraCalibs: { ...s.cameraCalibs, [calib.machineId]: { ...calib, source: same[0].id } } }));
    saveCalibs();
  }
}

/** Start the saved camera for this machine (if any) and draw an overlay. */
export async function startSavedCamera() {
  const calib = currentCalib();
  // still photos aren't reopened automatically (the X1 would move to take one)
  if (!calib || isStill(calib.source)) return;
  try {
    await openSaved(calib);
    updateOverlay();
  } catch {
    /* camera not plugged in — the panel offers to retry */
  }
}
