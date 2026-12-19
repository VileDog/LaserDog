// Camera ↔ bed alignment.
//
// Model: an image pixel is first corrected for radial lens distortion
// (single coefficient k1, about the image center), then mapped to bed
// millimeters with a planar homography H (image → bed). H is fitted by least
// squares to clicked alignment marks, so with 5 marks we can also report how
// well the model fits (RMS error in mm).
import { t } from "./i18n";
import type { Pt } from "./types";

export type Mat3 = [number, number, number, number, number, number, number, number, number];

export interface CameraCalib {
  machineId: string;
  /** "photo", a browser camera deviceId, or "net:" and a network camera's address */
  source: string;
  label: string;
  imageW: number;
  imageH: number;
  /** radial distortion: x_d = x_u · (1 + k1·r² + k2·r⁴ + k3·r⁶), r normalized to the half-diagonal */
  k1: number;
  /** higher lens terms (xTool X1's lid camera; missing = 0) */
  k2?: number;
  k3?: number;
  /** undistorted image px → bed mm */
  h: Mat3;
  /** bed mm → undistorted image px */
  hInv: Mat3;
  rmsMm: number;
  maxMm: number;
  created: string;
  /** xTool X1: the bed markers learned with the red dot; photos re-align from them */
  markers?: { kind: "dot" | "target"; bed: Pt }[];
  /** fine-tune: shift the camera image this far on the bed (mm, + = right / toward the front) */
  nudgeX?: number;
  nudgeY?: number;
  /** xTool X1: camera model fitted to its bed targets (h/hInv follow the material height) */
  x1?: import("./xcamAlign").X1Calib;
}

// ---------------------------------------------------------------- 3×3 helpers

export function applyH(h: Mat3, p: Pt): Pt {
  const w = h[6] * p.x + h[7] * p.y + h[8];
  return { x: (h[0] * p.x + h[1] * p.y + h[2]) / w, y: (h[3] * p.x + h[4] * p.y + h[5]) / w };
}

export function invert3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-15) throw new Error("singular matrix");
  const k = 1 / det;
  return [A * k, -(b * i - c * h) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, -(a * f - c * d) * k, C * k, -(a * h - b * g) * k, (a * e - b * d) * k];
}

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) throw new Error(t("The marks are too close together or in a line — spread them out."));
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** Similarity transform that centers points and scales them to ~√2 (for conditioning). */
function normalizer(ps: Pt[]): Mat3 {
  const cx = ps.reduce((s, p) => s + p.x, 0) / ps.length;
  const cy = ps.reduce((s, p) => s + p.y, 0) / ps.length;
  const d = ps.reduce((s, p) => s + Math.hypot(p.x - cx, p.y - cy), 0) / ps.length || 1;
  const k = Math.SQRT2 / d;
  return [k, 0, -k * cx, 0, k, -k * cy, 0, 0, 1];
}

export function mul(a: Mat3, b: Mat3): Mat3 {
  const r = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r;
}

/** Least-squares homography mapping src[i] → dst[i] (≥ 4 pairs). */
export function fitHomography(src: Pt[], dst: Pt[]): Mat3 {
  if (src.length < 4 || src.length !== dst.length) throw new Error(t("Need at least 4 matching points."));
  const Ts = normalizer(src), Td = normalizer(dst);
  const s = src.map((p) => applyH(Ts, p)), d = dst.map((p) => applyH(Td, p));
  // h33 = 1; normal equations of the 2n×8 linear system
  const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0));
  const Atb = new Array(8).fill(0);
  const add = (row: number[], v: number) => {
    for (let i = 0; i < 8; i++) {
      Atb[i] += row[i] * v;
      for (let j = 0; j < 8; j++) AtA[i][j] += row[i] * row[j];
    }
  };
  s.forEach((p, i) => {
    const q = d[i];
    add([p.x, p.y, 1, 0, 0, 0, -q.x * p.x, -q.x * p.y], q.x);
    add([0, 0, 0, p.x, p.y, 1, -q.y * p.x, -q.y * p.y], q.y);
  });
  const h = solve(AtA, Atb);
  const Hn: Mat3 = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  const H = mul(invert3(Td), mul(Hn, Ts));
  return H.map((v) => v / H[8]) as Mat3;
}

// ---------------------------------------------------------------- lens distortion

const halfDiag = (w: number, h: number) => Math.hypot(w, h) / 2;

/** Undistorted → distorted image px. */
export function distort(p: Pt, k1: number, w: number, h: number, k2 = 0, k3 = 0): Pt {
  if (!k1 && !k2 && !k3) return p;
  const R = halfDiag(w, h), cx = w / 2, cy = h / 2;
  const x = (p.x - cx) / R, y = (p.y - cy) / R;
  const r2 = x * x + y * y;
  const f = 1 + r2 * (k1 + r2 * (k2 + r2 * k3));
  return { x: cx + x * f * R, y: cy + y * f * R };
}

/** Distorted (as seen) → undistorted image px: solves r_d = r·(1 + k1·r² + k2·r⁴ + k3·r⁶) for r
 * (Newton's method; a plain fixed-point loop doesn't settle near the corners with k2/k3). */
export function undistort(p: Pt, k1: number, w: number, h: number, k2 = 0, k3 = 0): Pt {
  if (!k1 && !k2 && !k3) return p;
  const R = halfDiag(w, h), cx = w / 2, cy = h / 2;
  const xd = (p.x - cx) / R, yd = (p.y - cy) / R;
  const rd = Math.hypot(xd, yd);
  if (rd < 1e-12) return p;
  let r = rd;
  for (let i = 0; i < 30; i++) {
    const r2 = r * r;
    const g = r * (1 + r2 * (k1 + r2 * (k2 + r2 * k3))) - rd;
    const dg = 1 + r2 * (3 * k1 + r2 * (5 * k2 + r2 * 7 * k3));
    if (dg <= 1e-6) break; // past where the lens model folds over: keep the last good r
    const step = g / dg;
    r -= step;
    if (Math.abs(step) < 1e-12) break;
  }
  const s = r / rd;
  return { x: cx + xd * s * R, y: cy + yd * s * R };
}

// ---------------------------------------------------------------- calibration

/** Fit a calibration from clicked image points (as seen) and their bed positions. */
export function calibrate(seen: Pt[], bed: Pt[], k1: number, imageW: number, imageH: number): { h: Mat3; hInv: Mat3; rmsMm: number; maxMm: number } {
  const und = seen.map((p) => undistort(p, k1, imageW, imageH));
  const h = fitHomography(und, bed);
  const hInv = invert3(h);
  const errs = und.map((p, i) => {
    const q = applyH(h, p);
    return Math.hypot(q.x - bed[i].x, q.y - bed[i].y);
  });
  return { h, hInv, rmsMm: Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length), maxMm: Math.max(...errs) };
}

/** Image px (as seen) → bed mm. */
export const imageToBed = (c: CameraCalib, p: Pt) => applyH(c.h, undistort(p, c.k1, c.imageW, c.imageH, c.k2, c.k3));
/** Bed mm → image px (as seen). */
export const bedToImage = (c: CameraCalib, p: Pt) => distort(applyH(c.hInv, p), c.k1, c.imageW, c.imageH, c.k2, c.k3);

/** Standard alignment mark positions (5 marks), in bed mm. */
export function markPositions(bedW: number, bedH: number): Pt[] {
  const ix = bedW * 0.15, iy = bedH * 0.15;
  return [
    { x: ix, y: iy },
    { x: bedW - ix, y: iy },
    { x: bedW - ix, y: bedH - iy },
    { x: ix, y: bedH - iy },
    { x: bedW / 2, y: bedH / 2 },
  ];
}

/**
 * Warp a camera frame into bed space: returns RGBA pixels covering the bed at
 * `ppm` pixels per mm (transparent where the camera can't see).
 */
export function warpToBed(frame: { data: Uint8ClampedArray; width: number; height: number }, c: CameraCalib, bedW: number, bedH: number, ppm: number) {
  const W = Math.max(1, Math.round(bedW * ppm)), H = Math.max(1, Math.round(bedH * ppm));
  const out = new Uint8ClampedArray(W * H * 4);
  const sx = frame.width / c.imageW, sy = frame.height / c.imageH; // frame may differ in resolution
  const fw = frame.width, fh = frame.height, src = frame.data;
  for (let v = 0; v < H; v++) {
    for (let u = 0; u < W; u++) {
      const img = bedToImage(c, { x: (u + 0.5) / ppm, y: (v + 0.5) / ppm });
      const x = img.x * sx - 0.5, y = img.y * sy - 0.5;
      if (!(x >= 0 && y >= 0 && x < fw - 1 && y < fh - 1)) continue;
      const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
      const i00 = (y0 * fw + x0) * 4, i10 = i00 + 4, i01 = i00 + fw * 4, i11 = i01 + 4;
      const o = (v * W + u) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const a = src[i00 + ch] * (1 - fx) + src[i10 + ch] * fx;
        const b = src[i01 + ch] * (1 - fx) + src[i11 + ch] * fx;
        out[o + ch] = a * (1 - fy) + b * fy;
      }
      out[o + 3] = 255;
    }
  }
  return { data: out, width: W, height: H };
}

/** The alignment fits the same picture at another size, but not one of another shape (4:3 instead of 16:9): webcams cut
 *  the sides off for those, and the design would be lined up in the wrong place. */
export const sameShape = (c: Pick<CameraCalib, "imageW" | "imageH">, sz: { w: number; h: number } | null) =>
  !sz?.w || Math.abs((sz.w / sz.h) / (c.imageW / c.imageH) - 1) < 0.02;

/**
 * Estimate the lens coefficient k1 from the clicked marks by minimizing the
 * fit error (5 marks over-determine the 8-parameter homography, so lens
 * curvature shows up as residual error).
 */
export function autoK1(seen: Pt[], bed: Pt[], imageW: number, imageH: number): number {
  const err = (k: number) => {
    try {
      return calibrate(seen, bed, k, imageW, imageH).rmsMm;
    } catch {
      return Infinity;
    }
  };
  let lo = -0.45, hi = 0.35;
  const g = (Math.sqrt(5) - 1) / 2;
  let a = hi - g * (hi - lo), b = lo + g * (hi - lo);
  let fa = err(a), fb = err(b);
  for (let i = 0; i < 60; i++) {
    if (fa < fb) { hi = b; b = a; fb = fa; a = hi - g * (hi - lo); fa = err(a); }
    else { lo = a; a = b; fa = fb; b = lo + g * (hi - lo); fb = err(b); }
  }
  const k = (lo + hi) / 2;
  return err(k) <= err(0) ? Math.round(k * 1000) / 1000 : 0;
}
