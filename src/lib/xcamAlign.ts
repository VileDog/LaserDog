// xTool X1 camera alignment from its own bed markers (pure logic, no UI).
//
// One-time "learn": the red dot is photographed at known bed points, which
// fixes the camera (lens k1 + homography at bed level). The X1's markers —
// 4 white dots on the plate (0 mm) and 4 ring targets on the frame (32.4 mm) —
// are then found in a homed photo and remembered by where they *appear* on the
// bed plane. Every later photo re-fits the homography from the markers alone,
// so a bumped lid or camera is corrected without the red dot.
import { t as tr } from "./i18n";
import { applyH, bedToImage, calibrate, autoK1, distort, fitHomography, imageToBed, invert3, undistort, type CameraCalib } from "./camera";
import type { Pt } from "./types";

/** A bright blob found in a photo (from Rust `xcam::bright_blobs`). */
export interface Blob {
  x: number;
  y: number;
  area: number;
  w: number;
  h: number;
  fill: number;
}

/** A red-dot survey point: bed mm ↔ image px. */
export interface DotSeen {
  bedX: number;
  bedY: number;
  imgX: number;
  imgY: number;
}

/** A learned marker: its apparent position on the bed plane (mm). */
export interface Marker {
  kind: "dot" | "target";
  bed: Pt;
}

// targets near the photo's edges look oval through the wide lens
const round = (b: Blob) => Math.max(b.w, b.h) / Math.min(b.w, b.h) < 1.5;

/**
 * Pick the X1 markers from a photo's blobs (full-size photo, 3840×2160):
 * white plate dots are filled discs ~30 px; ring targets are ~50–60 px rings
 * with a small filled center.
 */
export function pickMarkers(blobs: Blob[]): { kind: Marker["kind"]; img: Pt }[] {
  const out: { kind: Marker["kind"]; img: Pt }[] = [];
  const rings = blobs.filter((b) => round(b) && b.fill < 0.5 && b.area > 600 && b.area < 2500 && b.w > 36 && b.w < 90);
  for (const r of rings) {
    const center = blobs.find((c) => c !== r && c.area < 600 && Math.hypot(c.x - r.x, c.y - r.y) < 8);
    out.push({ kind: "target", img: center ? { x: (center.x + r.x) / 2, y: (center.y + r.y) / 2 } : { x: r.x, y: r.y } });
  }
  for (const b of blobs) {
    if (!round(b) || b.fill < 0.6 || b.area < 450 || b.area > 1400 || b.w < 22 || b.w > 46) continue;
    if (out.some((m) => Math.hypot(m.img.x - b.x, m.img.y - b.y) < 20)) continue; // a ring's center
    out.push({ kind: "dot", img: { x: b.x, y: b.y } });
  }
  return out;
}

export type LearnResult =
  | { error: string }
  | { k1: number; h: CameraCalib["h"]; hInv: CameraCalib["hInv"]; rmsMm: number; maxMm: number; markers: Marker[] };

/** Fit the camera from the red-dot survey, then learn the markers in the homed photo. */
export function learnFromDots(dots: DotSeen[], blobs: Blob[], imageW: number, imageH: number, bedW: number, bedH: number): LearnResult {
  if (dots.length < 6) return { error: tr("The camera saw the red dot at only {length} spots (6 or more are needed). Is the lid closed and the bed clear?", { length: String(dots.length) }) };
  const seen = dots.map((d) => ({ x: d.imgX, y: d.imgY }));
  const bed = dots.map((d) => ({ x: d.bedX, y: d.bedY }));
  const k1 = autoK1(seen, bed, imageW, imageH);
  const fit = calibrate(seen, bed, k1, imageW, imageH);
  if (!(fit.rmsMm < 3)) return { error: tr("The calibration didn't fit (±{v} mm), so it wasn't saved. The red dot was probably hidden behind the head at some spots.", { v: String(fit.rmsMm.toFixed(0)) }) };
  const probe: CameraCalib = { machineId: "", source: "", label: "", imageW, imageH, k1, h: fit.h, hInv: fit.hInv, rmsMm: fit.rmsMm, maxMm: fit.maxMm, created: "" };
  // keep markers that land near the bed (the frame's rail holes etc. are further out)
  const markers = pickMarkers(blobs)
    .map((m) => ({ kind: m.kind, bed: imageToBed(probe, m.img) }))
    .filter((m) => m.bed.x > -80 && m.bed.y > -80 && m.bed.x < bedW + 80 && m.bed.y < bedH + 80);
  if (markers.length < 4) return { error: tr("Found only {length} of the X1's bed targets in the photo. Clear the bed (no honeycomb or grid) and try again.", { length: String(markers.length) }) };
  return { k1, h: fit.h, hInv: fit.hInv, rmsMm: fit.rmsMm, maxMm: fit.maxMm, markers };
}

export type RealignResult = { error: string } | { h: CameraCalib["h"]; hInv: CameraCalib["hInv"]; rmsMm: number; maxMm: number; matched: number };

/** Re-fit an aligned camera from the markers found in a new photo. */
export function realign(calib: CameraCalib, markers: Marker[], blobs: Blob[], searchPx = 70): RealignResult {
  const found = pickMarkers(blobs);
  const seen: Pt[] = [];
  const bed: Pt[] = [];
  for (const m of markers) {
    const p = bedToImage(calib, m.bed);
    let best: { d: number; img: Pt } | null = null;
    for (const f of found) {
      if (f.kind !== m.kind) continue;
      const d = Math.hypot(f.img.x - p.x, f.img.y - p.y);
      if (d < searchPx && (!best || d < best.d)) best = { d, img: f.img };
    }
    if (best) {
      seen.push(best.img);
      bed.push(m.bed);
    }
  }
  if (seen.length < 4) return { error: tr("Found only {length} of {length2} bed targets in the photo — is something covering them?", { length: String(seen.length), length2: String(markers.length) }) };
  const fit = calibrate(seen, bed, calib.k1, calib.imageW, calib.imageH);
  if (!(fit.rmsMm < 3)) return { error: tr("the bed targets didn't fit (±{v} mm)", { v: String(fit.rmsMm.toFixed(0)) }) };
  return { ...fit, matched: seen.length };
}

// ================================================================ X1 camera model
//
// The X1's 8 bed targets, measured once by the user with a ruler (center to
// center, mm), in a local frame: origin at the back-left white dot, x to the
// right, y to the front. White dots are on the plate (0 mm); the ring targets
// are on the frame, `ringHeight` above it.
export interface X1Targets {
  dotsW: number; // white dots, left ↔ right
  dotsH: number; // white dots, back ↔ front
  ringsW: number; // ring targets, left ↔ right
  ringsH: number; // ring targets, back ↔ front
  ringDx: number; // back-left ring is this far LEFT of the back-left dot
  ringDy: number; // …and this far BACK
  ringHeight: number;
}

/** The user's X1, measured 2026-11-30. */
export const X1_TARGETS_DEFAULT: X1Targets = { dotsW: 600, dotsH: 260, ringsW: 816, ringsH: 344, ringDx: 39, ringDy: 2, ringHeight: 32.4 };

type Corner = "bl" | "br" | "fl" | "fr";
const CORNERS: Corner[] = ["bl", "br", "fl", "fr"];

/** Local positions (mm) and heights of the 8 targets. */
export function x1Layout(t: X1Targets): { kind: "dot" | "target"; corner: Corner; p: Pt; z: number }[] {
  const rx = -t.ringDx, ry = -t.ringDy;
  const dot = (c: Corner): Pt => ({ x: c[1] === "r" ? t.dotsW : 0, y: c[0] === "f" ? t.dotsH : 0 });
  const ring = (c: Corner): Pt => ({ x: rx + (c[1] === "r" ? t.ringsW : 0), y: ry + (c[0] === "f" ? t.ringsH : 0) });
  return [
    ...CORNERS.map((c) => ({ kind: "dot" as const, corner: c, p: dot(c), z: 0 })),
    ...CORNERS.map((c) => ({ kind: "target" as const, corner: c, p: ring(c), z: t.ringHeight })),
  ];
}

/** Which corner each found marker is: the camera looks down at the bed's middle,
 * so a marker's quadrant of the photo gives its corner (works with one missing). */
export function cornersOf(found: { kind: "dot" | "target"; img: Pt }[], imageW = 3840, imageH = 2160): { kind: "dot" | "target"; corner: Corner; img: Pt }[] {
  const out: { kind: "dot" | "target"; corner: Corner; img: Pt }[] = [];
  for (const kind of ["dot", "target"] as const) {
    const byCorner = new Map<Corner, Pt[]>();
    for (const m of found.filter((f) => f.kind === kind)) {
      const c = ((m.img.y < imageH / 2 ? "b" : "f") + (m.img.x < imageW / 2 ? "l" : "r")) as Corner;
      byCorner.set(c, [...(byCorner.get(c) ?? []), m.img]);
    }
    // a corner with two candidates is ambiguous: leave it out
    for (const [c, pts] of byCorner) if (pts.length === 1) out.push({ kind, corner: c, img: pts[0] });
  }
  return out;
}

/**
 * Camera model: a point at height z above the plate is seen where the plate
 * point P' = N + (P − N)·C/(C − z) would be (N = the plate point straight under
 * the camera, C = camera height above the plate), and plate points map to the
 * undistorted image by a homography. `h`: undistorted px → local plate mm.
 */
export interface X1Model {
  k1: number;
  /** higher lens terms (fixed per model from the laser catalog; missing in fits saved before 2026-12-01) */
  k2?: number;
  k3?: number;
  h: CameraCalib["h"];
  nx: number;
  ny: number;
  camH: number;
  rmsMm: number;
  maxMm: number;
  /** how many of the 8 bed targets the fit used (missing in fits saved before 2026-12-01) */
  targetsFound?: number;
}

/** The X1 has 8 bed targets (4 white dots on the plate, 4 rings on the frame). */
export const X1_TARGET_COUNT = 8;

const lift = (p: Pt, z: number, nx: number, ny: number, camH: number): Pt => {
  const f = camH / (camH - z);
  return { x: nx + (p.x - nx) * f, y: ny + (p.y - ny) * f };
};

/** Small Nelder–Mead minimizer. */
function minimize(f: (v: number[]) => number, start: number[], step: number[], iters = 600): number[] {
  const n = start.length;
  let pts = [start, ...step.map((s, i) => start.map((v, j) => (i === j ? v + s : v)))];
  let vals = pts.map(f);
  for (let it = 0; it < iters; it++) {
    const order = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]);
    pts = order.map((i) => pts[i]);
    vals = order.map((i) => vals[i]);
    const c = Array.from({ length: n }, (_, j) => pts.slice(0, n).reduce((s, p) => s + p[j], 0) / n);
    const at = (t: number) => c.map((v, j) => v + t * (pts[n][j] - v));
    const r = at(-1), fr = f(r);
    if (fr < vals[0]) {
      const e = at(-2), fe = f(e);
      [pts[n], vals[n]] = fe < fr ? [e, fe] : [r, fr];
    } else if (fr < vals[n - 1]) {
      [pts[n], vals[n]] = [r, fr];
    } else {
      const k = at(0.5), fk = f(k);
      if (fk < vals[n]) [pts[n], vals[n]] = [k, fk];
      else {
        pts = pts.map((p) => p.map((v, j) => pts[0][j] + 0.5 * (v - pts[0][j])));
        vals = pts.map(f);
      }
    }
  }
  const best = vals.indexOf(Math.min(...vals));
  return pts[best];
}

/** A camera lens: radial terms k1, k2, k3 (see `distort`). */
export interface X1Lens {
  k1: number;
  k2?: number;
  k3?: number;
}

/** Fit the camera model to markers whose local positions/heights are known.
 * `lens`: keep this lens (else k1 is fitted, k2 = k3 = 0). */
export function fitX1Model(obs: { img: Pt; p: Pt; z: number }[], imageW: number, imageH: number, lens?: X1Lens): X1Model | null {
  if (obs.length < 6) return null;
  const k1Fixed = lens?.k1, k2 = lens?.k2 ?? 0, k3 = lens?.k3 ?? 0;
  const solve = (k1: number, nx: number, ny: number, camH: number) => {
    if (camH < 80 || camH > 3000) return null;
    const und = obs.map((o) => undistort(o.img, k1, imageW, imageH, k2, k3));
    const plate = obs.map((o) => lift(o.p, o.z, nx, ny, camH));
    try {
      const h = fitHomography(und, plate);
      const errs = und.map((u, i) => {
        const q = applyH(h, u);
        return Math.hypot(q.x - plate[i].x, q.y - plate[i].y);
      });
      return { h, errs };
    } catch {
      return null;
    }
  };
  const cost = (v: number[]) => {
    const r = solve(k1Fixed ?? v[0], v[1], v[2], v[3]);
    return r ? r.errs.reduce((s, e) => s + e * e, 0) : 1e12;
  };
  const cx = obs.reduce((s, o) => s + o.p.x, 0) / obs.length, cy = obs.reduce((s, o) => s + o.p.y, 0) / obs.length;
  let best: number[] | null = null, bestC = Infinity;
  for (const camH of [350, 600, 1000]) {
    for (const k1 of k1Fixed != null ? [k1Fixed] : [-0.3, -0.1, 0]) {
      const v = minimize(cost, [k1, cx, cy, camH], [0.05, 40, 40, 100]);
      const c = cost(v);
      if (c < bestC) [best, bestC] = [v, c];
    }
  }
  if (!best) return null;
  const k1 = k1Fixed ?? best[0];
  const r = solve(k1, best[1], best[2], best[3])!;
  return {
    k1, ...(k2 || k3 ? { k2, k3 } : {}), h: r.h, nx: best[1], ny: best[2], camH: best[3],
    rmsMm: Math.sqrt(r.errs.reduce((s, e) => s + e * e, 0) / r.errs.length), maxMm: Math.max(...r.errs),
  };
}

/** Image px → local mm on a plane `z` above the plate. */
export function x1ImageToLocal(m: X1Model, img: Pt, z: number, imageW: number, imageH: number): Pt {
  const pp = applyH(m.h, undistort(img, m.k1, imageW, imageH, m.k2, m.k3)); // where it'd be on the plate
  const f = (m.camH - z) / m.camH;
  return { x: m.nx + (pp.x - m.nx) * f, y: m.ny + (pp.y - m.ny) * f };
}

/** Rotation + translation taking local mm to laser mm: laser = R·local + t. */
export interface Placement {
  cos: number;
  sin: number;
  tx: number;
  ty: number;
}

/** Best rigid fit (no scale) of local points onto laser points. */
export function fitPlacement(local: Pt[], laser: Pt[]): Placement & { rmsMm: number; maxMm: number } {
  const n = local.length;
  const lc = { x: local.reduce((s, p) => s + p.x, 0) / n, y: local.reduce((s, p) => s + p.y, 0) / n };
  const mc = { x: laser.reduce((s, p) => s + p.x, 0) / n, y: laser.reduce((s, p) => s + p.y, 0) / n };
  let a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    const p = { x: local[i].x - lc.x, y: local[i].y - lc.y }, q = { x: laser[i].x - mc.x, y: laser[i].y - mc.y };
    a += p.x * q.x + p.y * q.y;
    b += p.x * q.y - p.y * q.x;
  }
  const ang = Math.atan2(b, a), cos = Math.cos(ang), sin = Math.sin(ang);
  const tx = mc.x - (cos * lc.x - sin * lc.y), ty = mc.y - (sin * lc.x + cos * lc.y);
  const errs = local.map((p, i) => Math.hypot(cos * p.x - sin * p.y + tx - laser[i].x, sin * p.x + cos * p.y + ty - laser[i].y));
  return { cos, sin, tx, ty, rmsMm: Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / n), maxMm: Math.max(...errs) };
}

/**
 * The image → laser-bed homography for material `z` mm thick: plate homography,
 * then the scaling about the camera's foot for that height, then the placement.
 */
export function x1CalibAt(m: X1Model, pl: Placement, z: number): { h: CameraCalib["h"]; hInv: CameraCalib["hInv"] } {
  const f = (m.camH - z) / m.camH;
  // local' = N + (local − N)·f  as a matrix
  const S: CameraCalib["h"] = [f, 0, m.nx * (1 - f), 0, f, m.ny * (1 - f), 0, 0, 1];
  const P: CameraCalib["h"] = [pl.cos, -pl.sin, pl.tx, pl.sin, pl.cos, pl.ty, 0, 0, 1];
  const h = mul3(P, mul3(S, m.h));
  return { h, hInv: invert3(h) };
}

function mul3(a: CameraCalib["h"], b: CameraCalib["h"]): CameraCalib["h"] {
  const r = new Array(9).fill(0) as unknown as CameraCalib["h"];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  const s = r[8];
  return r.map((v) => v / s) as unknown as CameraCalib["h"];
}

// ---------------------------------------------------------------- X1 learn / align

/** Where the user's X1 put the local frame (back-left white dot) on the laser
 * grid — a starting guess for predicting where the red dot will show. */
export const X1_PRIOR_PLACE: Placement = { cos: 1, sin: 0, tx: -71.0, ty: -7.0 };

/** Red-dot spots (laser mm, where the DOT lands: beam − offset) that the head
 * doesn't hide from the camera — the beam is at (34,110), (91,105), (150,100),
 * (62,130). Readings that disagree are dropped. */
export const X1_SURVEY: Pt[] = [{ x: -42.6, y: 60 }, { x: 14.4, y: 55 }, { x: 73.4, y: 50 }, { x: -14.6, y: 80 }];

/**
 * What PiLight knows about one xTool model's camera and red dot, measured on a
 * real machine. Lives on the model in the laser catalog (`laserCatalog.ts`);
 * models without one don't get automatic camera alignment or Measure.
 */
export interface XtoolProfile {
  /** the bed targets (ruler measurements) */
  targets: X1Targets;
  /** where the targets appear in a 3840×2160 photo (first guess) */
  priorImg: Record<string, Pt>;
  /** where the targets' frame sits on the laser grid (first guess) */
  priorPlace: Placement;
  /** red-dot spots the head doesn't hide (laser mm, where the dot lands) */
  survey: Pt[];
  /** the dot's error at bed level, added to the placement */
  dotCorrection: Pt;
  /** Measure: the empty bed's red-dot level is this far above (smaller V than) the bed focus V;
   * negative = below (see `BED_BELOW_FOCUS` in crates/xtool/src/v2.rs) */
  bedBelowFocus: number;
  /** the lid camera's lens, if measured (else k1 is fitted to the 8 targets alone) */
  lens?: X1Lens;
}

/** Everything PiLight keeps about an aligned X1 camera. */
export interface X1Calib {
  targets: X1Targets;
  model: X1Model;
  place: Placement;
  placeRmsMm: number;
}

/** Where the 8 targets appear in a 3840×2160 photo from the user's X1 (the
 * camera is fixed in the lid, so this is a good first guess on any X1). */
export const X1_PRIOR_IMG: Record<string, Pt> = {
  "dot-bl": { x: 739, y: 583 }, "dot-br": { x: 2698, y: 560 }, "dot-fl": { x: 723, y: 1421 }, "dot-fr": { x: 2703, y: 1436 },
  "target-bl": { x: 543, y: 547 }, "target-br": { x: 3316, y: 545 }, "target-fl": { x: 539, y: 1718 }, "target-fr": { x: 3315, y: 1724 },
};

/** Where a target at local position p, height z, should appear. */
export function x1PredictTarget(m: X1Model, p: Pt, z: number, imageW: number, imageH: number): Pt {
  return distort(applyH(invert3(m.h), lift(p, z, m.nx, m.ny, m.camH)), m.k1, imageW, imageH, m.k2, m.k3);
}

/** Fit the camera model to the X1's bed targets found in a homed photo.
 * `prev`: the last model, to predict where each target should be (a re-fit keeps its lens).
 * `lens`: the model's known lens (laser catalog), used for a first fit. */
export function x1ModelFromBlobs(blobs: Blob[], imageW: number, imageH: number, targets: X1Targets, prev?: X1Model, priorImg: Record<string, Pt> = X1_PRIOR_IMG, lens?: X1Lens): X1Model | { error: string } {
  const cands = pickMarkers(blobs);
  const lay = x1Layout(targets);
  const sx = imageW / 3840, sy = imageH / 2160;
  const radius = prev ? 90 * sx : 160 * sx;
  const obs: { img: Pt; p: Pt; z: number }[] = [];
  for (const l of lay) {
    const key = `${l.kind}-${l.corner}`;
    const want = prev ? x1PredictTarget(prev, l.p, l.z, imageW, imageH) : { x: priorImg[key].x * sx, y: priorImg[key].y * sy };
    let best: { d: number; img: Pt } | null = null;
    for (const c of cands) {
      if (c.kind !== l.kind) continue;
      const d = Math.hypot(c.img.x - want.x, c.img.y - want.y);
      if (d < radius && (!best || d < best.d)) best = { d, img: c.img };
    }
    if (best) obs.push({ img: best.img, p: l.p, z: l.z });
  }
  // a first fit has 12 unknowns: 7+ targets leave something to check; a re-fit keeps the lens (11)
  const need = prev ? 6 : 7;
  if (obs.length < need) return { error: tr("Found only {length} of the X1's 8 bed targets in the photo ({need} are needed). Clear the bed (no honeycomb or grid) and try again.", { length: String(obs.length), need: String(need) }) };
  const m = fitX1Model(obs, imageW, imageH, prev ? { k1: prev.k1, k2: prev.k2, k3: prev.k3 } : lens);
  if (!m) return { error: tr("Couldn't fit the camera to the bed targets.") };
  if (!(m.rmsMm < 2)) return { error: tr("The bed targets don't fit the measurements (±{v} mm). Check the target measurements.", { v: String(m.rmsMm.toFixed(1)) }) };
  return { ...m, targetsFound: obs.length };
}

/** The red-dot survey happens with the bed lowered (V 0), like the photos. */
export const X1_SURVEY_V = 0;

/** At bed level the X1's red dot lands a little off the offset the machine
 * reports (it's a triangulation dot shining in at an angle). Average of two
 * engraving tests on the user's X1, 2026-11-30: (0.6, 2.4) and (−0.3, 2.5) —
 * Y is steady, X scatters ±0.5 mm between calibrations. Applied to every X1. */
export const X1_DOT_CORRECTION: Pt = { x: 0.15, y: 2.45 };

/** Where a laser-bed point should appear in the photo, on a plane `z` mm above
 * the lowered plate (the bed raised by z). */
export function x1Predict(m: X1Model, pl: Placement, laser: Pt, imageW: number, imageH: number, z = 0): Pt {
  const dx = laser.x - pl.tx, dy = laser.y - pl.ty;
  const local = { x: pl.cos * dx + pl.sin * dy, y: -pl.sin * dx + pl.cos * dy };
  return x1PredictTarget(m, local, z, imageW, imageH);
}

/** Place the local frame on the laser grid from red-dot sightings taken with
 * the bed raised by `z` mm (the X1's axes are taken as parallel to its bed
 * targets: translation only). */
export function x1Place(m: X1Model, dots: DotSeen[], imageW: number, imageH: number, z = 0, dotCorrection: Pt = X1_DOT_CORRECTION): { place: Placement; rmsMm: number } | { error: string } {
  if (!dots.length) return { error: tr("The camera didn't see the red dot. Is the lid closed and the back-left of the bed clear?") };
  const all = dots.map((d) => {
    const local = x1ImageToLocal(m, { x: d.imgX, y: d.imgY }, z, imageW, imageH);
    return { local, laser: { x: d.bedX, y: d.bedY }, t: { x: d.bedX - local.x, y: d.bedY - local.y } };
  });
  // a spot where the head hid the dot gives a stray reading: keep the ones that agree
  const med = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
  const mx = med(all.map((p) => p.t.x)), my = med(all.map((p) => p.t.y));
  const pairs = all.filter((p) => Math.hypot(p.t.x - mx, p.t.y - my) < 3);
  if (pairs.length < 2) return { error: tr("The camera saw the red dot clearly at only {length} spot{s} (2 are needed). Is the lid closed and the back-left of the bed clear?", { length: String(pairs.length), s: String(pairs.length === 1 ? "" : "s") }) };
  const tx0 = pairs.reduce((s, p) => s + p.t.x, 0) / pairs.length;
  const ty0 = pairs.reduce((s, p) => s + p.t.y, 0) / pairs.length;
  const errs = pairs.map((p) => Math.hypot(p.local.x + tx0 - p.laser.x, p.local.y + ty0 - p.laser.y));
  const rmsMm = Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length);
  // the dot's known error at bed level (the model's profile)
  const tx = tx0 + (z === 0 ? dotCorrection.x : 0);
  const ty = ty0 + (z === 0 ? dotCorrection.y : 0);
  return { place: { cos: 1, sin: 0, tx, ty }, rmsMm };
}

/** The X1 lid camera's lens, fitted 2026-12-01 to two engraved 5×3 grids (6 mm plywood and
 * 1 mm card) together with the 8 bed targets. The targets alone can't pin the lens down (they
 * all sit at the edge of the photo): with k1 only, marks between the targets and the middle
 * read 1.5–2 mm toward the center (rms 1.6 mm). With this lens: rms ~0.75 mm, and a lens
 * fitted on either grid checked at 0.8–0.9 mm on the other. */
export const X1_LENS: X1Lens = { k1: 0.1295, k2: -1.0637, k3: 1.0451 };
