// Camera alignment from burned squares (the user, 2026-12-08): nine small filled squares of known size on a sheet of letter paper
// laid landscape near the middle of the bed (black scratch paper works best: thin, and the burn shows light on black).
// PiLight finds the squares in a photo by itself, either way round (light marks on dark, dark on light), and fits
// the camera to them: a USB camera or a phone photo gets its full mapping (lens and homography, camera.ts); a laser
// whose own camera straightens its photo (fieldCam) gets an offset, a scale and a turn that later photos keep.
// A small square beside the top-left one tells which way round the sheet is in the picture.
import { t as tr } from "./i18n";
import type { Layer, Machine, Pt } from "./types";
import { applyH, type Mat3 } from "./camera";

/** US letter, landscape (mm). */
export const SHEET = { w: 279.4, h: 215.9 };

export interface SquareLayout {
  /** the squares' centres on the bed (mm), row by row from the back left: 0 1 2 / 3 4 5 / 6 7 8 */
  centres: Pt[];
  /** each square's side (mm) */
  size: number;
  /** from one square's centre to the next (mm) */
  spacingX: number;
  spacingY: number;
  /** the small square beside the top-left one: which way round the sheet is */
  marker: Pt;
  markerSize: number;
  /** where the sheet goes (bed mm, top-left corner and size): its middle on the bed's middle */
  sheet: { x: number; y: number; w: number; h: number };
}

/** The squares for this bed: a 3 × 3 grid within a letter sheet in its middle, or within 80 % of a smaller work area
 *  (a galvo's field). */
export function squareLayout(bedW: number, bedH: number): SquareLayout {
  const cx = bedW / 2, cy = bedH / 2;
  const uw = Math.min(SHEET.w - 60, bedW * 0.8), uh = Math.min(SHEET.h - 60, bedH * 0.8);
  const spacingX = Math.max(5, Math.floor(uw / 2 / 5) * 5), spacingY = Math.max(5, Math.floor(uh / 2 / 5) * 5);
  // 8 mm at most (the user, 2026-12-08: 20 mm filled squares took ~8 minutes on a diode; only their middles are used),
  // still 12 px across on the P3's 3 px/mm photo after the finder halves it
  const size = Math.max(4, Math.min(8, Math.round(Math.min(spacingX, spacingY) * 0.3)));
  const centres: Pt[] = [];
  for (let r = -1; r <= 1; r++) for (let c = -1; c <= 1; c++) centres.push({ x: cx + c * spacingX, y: cy + r * spacingY });
  // well under 0.6 of a square's size (it burns bigger than drawn), or the finder takes it for a neighbour and the
  // square for honeycomb (`alone`)
  const markerSize = Math.max(2, Math.round(size * 0.375 * 10) / 10);
  return {
    centres, size, spacingX, spacingY,
    // at least 3 mm of bare paper between it and the square, so a blurry photo doesn't join them
    marker: { x: centres[0].x + size / 2 + Math.max(3, size * 0.45) + markerSize / 2, y: centres[0].y },
    markerSize,
    sheet: { x: cx - SHEET.w / 2, y: cy - SHEET.h / 2, w: SHEET.w, h: SHEET.h },
  };
}

/** The squares' outlines (closed paths, bed mm), burned filled (an outline a fraction of a pixel wide in the photo
 *  breaks up): the nine, then the marker. */
export function squarePaths(L: SquareLayout): Pt[][] {
  return [...L.centres.map((c) => squareAt(c, L.size)), squareAt(L.marker, L.markerSize)];
}

const squareAt = (c: Pt, s: number): Pt[] => [
  { x: c.x - s / 2, y: c.y - s / 2 }, { x: c.x + s / 2, y: c.y - s / 2 }, { x: c.x + s / 2, y: c.y + s / 2 }, { x: c.x - s / 2, y: c.y + s / 2 },
];

/** A first burn for the squares on black scratch paper: filled, one shape at a time, 150 DPI (0.17 mm lines: the P3
 *  read them fine and the grid took ~2 min instead of 4 at 0.1 mm, the user, 2026-12-08), 15 % at 450 mm/s,
 *  one pass, on every laser (the user, 2026-12-08: the P3's settings are a fair start anywhere; at worst the power
 *  needs a nudge). No air assist: marks on paper don't need it. Galvo sources keep a pulse frequency. The layer can be changed before burning. */
export function squareBurn(m: Pick<Machine, "kind" | "motion">): Partial<Layer> {
  const burn: Partial<Layer> = { mode: "fill", fillIndividually: true, interval: 25.4 / 150, speed: 450, powerMax: 15, powerMin: 15, airAssist: false };
  switch (m.kind) {
    case "fiber":
    case "mopa": return { ...burn, frequencyKhz: 30 };
    case "uv": return { ...burn, frequencyKhz: 40 };
    default: return burn;
  }
}

// ---------------------------------------------------------------- finding the squares

/** An RGBA picture (ImageData or the like). */
export interface Img { width: number; height: number; data: Uint8ClampedArray | Uint8Array }

interface Comp {
  n: number;
  cx: number;
  cy: number;
  /** the larger side of its box (px) */
  size: number;
  /** pixels ÷ box area */
  fill: number;
  aspect: number;
}

export interface FoundSquares {
  /** where each square's centre is in the picture (px), in layout order */
  centres: Pt[];
  /** the burn shows light on dark (scratch paper) */
  light: boolean;
}

/** The picture in grey, made smaller (whole pixels per cell) so a big phone photo stays quick. */
function grey(img: Img, f: number) {
  const w = Math.floor(img.width / f), h = Math.floor(img.height / f);
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let dy = 0; dy < f; dy++)
        for (let dx = 0; dx < f; dx++) {
          const i = ((y * f + dy) * img.width + x * f + dx) * 4;
          s += 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
        }
      g[y * w + x] = s / (f * f);
    }
  return { g, w, h };
}

/** Marks that stand out from the brightness around them (uneven light, paper shading), as connected patches. */
export function patches(g: Float32Array, w: number, h: number, light: boolean, radius: number): Comp[] {
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += g[y * w + x];
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row;
    }
  }
  const diff = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius), y1 = Math.min(h, y + radius + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(w, x + radius + 1);
      const sum = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
      diff[y * w + x] = (g[y * w + x] - sum / ((x1 - x0) * (y1 - y0))) * (light ? 1 : -1);
    }
  }
  // how much the picture varies by itself: marks must stand well above it
  const sample: number[] = [];
  for (let i = 0; i < diff.length; i += 13) sample.push(Math.abs(diff[i]));
  sample.sort((a, b) => a - b);
  const t = Math.min(80, Math.max(25, 4 * sample[Math.floor(sample.length / 2)]));
  // a patch starts where a mark stands out clearly (2) and takes in fainter pixels joined to it (1): a ring burned a
  // little faint in one corner stays whole (the user's P3, 2026-12-08: one square's frame was cut in half)
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < diff.length; i++) mask[i] = diff[i] > t ? 2 : diff[i] > t / 2 ? 1 : 0;
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const out: Comp[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 2 || seen[start]) continue;
    let top = 0, n = 0, sx = 0, sy = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    stack[top++] = start;
    seen[start] = 1;
    while (top) {
      const i = stack[--top];
      const x = i % w, y = (i - x) / w;
      n++; sx += x; sy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of nb) if (j >= 0 && mask[j] && !seen[j]) { seen[j] = 1; stack[top++] = j; }
    }
    if (n < 6) continue;
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const cx = sx / n, cy = sy / n;
    out.push({ n, cx, cy, size: Math.max(bw, bh), fill: n / (bw * bh), aspect: Math.max(bw, bh) / Math.min(bw, bh) });
  }
  return out;
}

const nearest = (cs: Comp[], p: Pt, tol: number, ok: (c: Comp) => boolean): Comp | undefined => {
  let best: Comp | undefined, bd = tol;
  for (const c of cs) {
    if (!ok(c)) continue;
    const d = Math.hypot(c.cx - p.x, c.cy - p.y);
    if (d < bd) { bd = d; best = c; }
  }
  return best;
};

/** The nine squares among the patches: around each square-looking patch as the middle one, the others where the
 *  grid puts them (any quarter turn; then an affine fit for a camera at an angle), and the marker that says which
 *  corner is the back left. With `prior` (bed mm → picture px, the laser's own straightened photo) each square is
 *  looked for where it should be. */
function grid(cs: Comp[], L: SquareLayout, prior?: (p: Pt) => Pt): Pt[] | null {
  // a filled square or a square's frame, any turn (a square at 45° fills half its box), alone: honeycomb cells have
  // neighbours of the same size close by (the marker burns bigger than drawn: 6 px beside a 13 px square on the P3)
  const squareish = (c: Comp) => c.fill > 0.42 && c.aspect < 1.7 && c.size >= 8 && alone(c);
  const alone = (c: Comp) => !cs.some((o) => o !== c && o.size > 0.6 * c.size && o.size < 2.5 * c.size && Math.hypot(o.cx - c.cx, o.cy - c.cy) < 1.6 * c.size);
  const mid = L.centres[4];
  if (prior) {
    const k = Math.hypot(...((): [number, number] => { const a = prior(mid), b = prior({ x: mid.x + 1, y: mid.y }); return [b.x - a.x, b.y - a.y]; })());
    const tol = 0.35 * Math.min(L.spacingX, L.spacingY) * k;
    const ok = (c: Comp) => squareish(c) && c.size > 0.6 * L.size * k && c.size < 1.6 * L.size * k;
    const got = L.centres.map((p) => nearest(cs, prior(p), tol, ok));
    return got.every(Boolean) ? got.map((c) => ({ x: c!.cx, y: c!.cy })) : null;
  }
  let best: { pts: Pt[]; err: number } | null = null;
  const sq = cs.filter(squareish);
  for (const c of sq) {
    const k = c.size / L.size; // px per mm, from its own size
    const ok = (o: Comp) => squareish(o) && o.size > 0.7 * c.size && o.size < 1.4 * c.size;
    for (let q = 0; q < 4; q++) {
      const [co, si] = [[1, 0], [0, 1], [-1, 0], [0, -1]][q];
      const at = (p: Pt): Pt => {
        const dx = (p.x - mid.x) * k, dy = (p.y - mid.y) * k;
        return { x: c.cx + co * dx - si * dy, y: c.cy + si * dx + co * dy };
      };
      const tol = 0.4 * Math.min(L.spacingX, L.spacingY) * k;
      const first = L.centres.map((p) => nearest(sq, at(p), tol, ok));
      const idx = first.map((f, i) => (f ? i : -1)).filter((i) => i >= 0);
      if (idx.length < 5) continue;
      // a camera at an angle: fit the grid to what was found, then look again close by
      const A = fitAffine(idx.map((i) => L.centres[i]), idx.map((i) => ({ x: first[i]!.cx, y: first[i]!.cy })));
      if (!A) continue;
      const tight = 0.25 * Math.min(L.spacingX, L.spacingY) * k;
      const got = L.centres.map((p) => nearest(sq, applyH(A, p), tight, ok));
      if (!got.every(Boolean)) continue;
      const pts = got.map((g) => ({ x: g!.cx, y: g!.cy }));
      const A2 = fitAffine(L.centres, pts)!;
      // the marker beside the back-left square says this is the right way round
      const mk = nearest(cs, applyH(A2, L.marker), 0.5 * L.size * k, (o) => !got.includes(o) && o.size > 0.3 * L.markerSize * k && o.size < 2.5 * L.markerSize * k);
      if (!mk) continue;
      const err = pts.reduce((s, p, i) => s + Math.hypot(applyH(A2, L.centres[i]).x - p.x, applyH(A2, L.centres[i]).y - p.y), 0);
      if (!best || err < best.err) best = { pts, err };
    }
  }
  return best?.pts ?? null;
}

/** Find the nine burned squares in a photo, light on dark or dark on light. */
export function findSquares(img: Img, L: SquareLayout, prior?: (bed: Pt) => Pt): FoundSquares | { error: string } {
  const f = Math.max(1, Math.ceil(Math.max(img.width, img.height) / 2000));
  const { g, w, h } = grey(img, f);
  // the brightness around a mark, over a box well larger than a square (a square that fills the box hides itself)
  const radius = Math.max(8, Math.round(Math.min(w, h) / 8));
  const small = prior ? (p: Pt) => { const q = prior(p); return { x: (q.x + 0.5) / f - 0.5, y: (q.y + 0.5) / f - 0.5 }; } : undefined;
  let counted = 0;
  for (const light of [true, false]) {
    const cs = patches(g, w, h, light, radius);
    counted = Math.max(counted, cs.filter((c) => c.fill > 0.42 && c.aspect < 1.7 && c.size >= 8).length);
    const pts = grid(cs, L, small);
    // back to the full picture's pixels
    if (pts) return { light, centres: pts.map((p) => ({ x: (p.x + 0.5) * f - 0.5, y: (p.y + 0.5) * f - 0.5 })) };
  }
  return {
    error: counted
      ? tr("LaserDog couldn't find all nine burned squares and the small one beside the top-left square. Make sure the whole sheet is in the picture, evenly lit, then take it again. If the squares are faint, burn them again with a little more power.")
      : tr("LaserDog couldn't see any burned squares in the picture. Check that the squares burned, then take it again."),
  };
}

// ---------------------------------------------------------------- fits

/** Least-squares affine map src → dst (≥ 3 pairs), as a 3 × 3 matrix; null if the points are in a line. */
export function fitAffine(src: Pt[], dst: Pt[]): Mat3 | null {
  if (src.length < 3) return null;
  // normal equations for [a b c] (x) and [d e f] (y), sharing the 3 × 3 matrix of sums
  let sxx = 0, sxy = 0, sx = 0, syy = 0, sy = 0, n = 0;
  const bx = [0, 0, 0], by = [0, 0, 0];
  src.forEach((p, i) => {
    const q = dst[i];
    sxx += p.x * p.x; sxy += p.x * p.y; sx += p.x; syy += p.y * p.y; sy += p.y; n++;
    bx[0] += p.x * q.x; bx[1] += p.y * q.x; bx[2] += q.x;
    by[0] += p.x * q.y; by[1] += p.y * q.y; by[2] += q.y;
  });
  const M = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]];
  const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(M);
  if (Math.abs(D) < 1e-9) return null;
  const solve3 = (b: number[]) => [0, 1, 2].map((k) => det(M.map((row, r) => row.map((v, c) => (c === k ? b[r] : v)))) / D);
  const [a, b2, c] = solve3(bx), [d, e, f2] = solve3(by);
  return [a, b2, c, d, e, f2, 0, 0, 1];
}

/** What a bed correction does, about a point (the sheet's middle): its shift, scale and turn. */
export function describeFit(A: Mat3, about: Pt): { dx: number; dy: number; scaleX: number; scaleY: number; turnDeg: number } {
  const p = applyH(A, about);
  return {
    dx: p.x - about.x, dy: p.y - about.y,
    scaleX: Math.hypot(A[0], A[3]), scaleY: Math.hypot(A[1], A[4]),
    turnDeg: (Math.atan2(A[3], A[0]) * 180) / Math.PI,
  };
}

/** How far each square lands from where it was burned after the fit (mm): average (RMS) and worst. */
export function fitError(A: Mat3, src: Pt[], dst: Pt[]): { rmsMm: number; maxMm: number } {
  const e = src.map((p, i) => { const q = applyH(A, p); return Math.hypot(q.x - dst[i].x, q.y - dst[i].y); });
  return { rmsMm: Math.sqrt(e.reduce((s, v) => s + v * v, 0) / e.length), maxMm: Math.max(...e) };
}

// ---------------------------------------------------------------- the laser's own correction

/** Where the machine's origin is on the design (the point its Scale stretches about). */
export function originOnDesign(m: Pick<Machine, "origin" | "bedW" | "bedH">): Pt {
  switch (m.origin) {
    case "frontLeft": return { x: 0, y: m.bedH };
    case "rearRight": return { x: m.bedW, y: 0 };
    case "center": return { x: m.bedW / 2, y: m.bedH / 2 };
    default: return { x: 0, y: 0 };
  }
}

/** The laser's Offset X / Y and Scale X / Y that put the burn where it's drawn, from where squares drawn at `drawn`
 *  burned (`burned`, design mm, through a camera that's true to the bed) with the laser's settings at the time.
 *  The burn's turn can't be corrected (no setting for it): it's reported, and the shift is made exact at the squares'
 *  middle. Null if the fit fails. */
export function laserCorrection(
  m: Pick<Machine, "origin" | "bedW" | "bedH" | "offsetX" | "offsetY" | "scaleXPct" | "scaleYPct">,
  drawn: Pt[],
  burned: Pt[],
): { offsetX: number; offsetY: number; scaleXPct: number; scaleYPct: number; turnDeg: number; rmsMm: number; maxMm: number } | null {
  const A = fitAffine(drawn, burned);
  if (!A) return null;
  // the laser's job now: machine = s ⊙ R(d + o − c); it burns at A(d). With a = A's scale on each axis, the new
  // s' = s / a and o' = a ⊙ o − (A(c) − c) burn d at d (the turn left out)
  const c = originOnDesign(m);
  const ac = applyH(A, c);
  const ax = A[0], ay = A[4];
  const o = { x: m.offsetX ?? 0, y: m.offsetY ?? 0 };
  const sx = 1 + (m.scaleXPct ?? 0) / 100, sy = 1 + (m.scaleYPct ?? 0) / 100;
  const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
  // The turn (A's off-diagonal terms) has no setting, so the shift is chosen to be exact at the squares' middle, where
  // the user works, not at the laser's origin: there a 0.07° turn became 0.5 mm in Y across the P3's 450 mm to the
  // sheet (the user, 2026-12-08: "X perfect, Y 0.4 mm higher"). With L = A's linear part and D = diag(a):
  //   o' = D · L⁻¹ · (m − A(c) + L·o) − m + c   (the old a⊙o − (A(c) − c) when there's no turn)
  const mid = drawn.reduce((s, p) => ({ x: s.x + p.x / drawn.length, y: s.y + p.y / drawn.length }), { x: 0, y: 0 });
  const det = A[0] * A[4] - A[1] * A[3];
  if (Math.abs(det) < 1e-9) return null;
  const v = { x: mid.x - ac.x + A[0] * o.x + A[1] * o.y, y: mid.y - ac.y + A[3] * o.x + A[4] * o.y };
  const li = { x: (A[4] * v.x - A[1] * v.y) / det, y: (-A[3] * v.x + A[0] * v.y) / det };
  return {
    offsetX: round(ax * li.x - mid.x + c.x, 2),
    offsetY: round(ay * li.y - mid.y + c.y, 2),
    scaleXPct: round((sx / ax - 1) * 100, 3),
    scaleYPct: round((sy / ay - 1) * 100, 3),
    turnDeg: describeFit(A, drawn[Math.floor(drawn.length / 2)]).turnDeg,
    ...fitError(A, drawn, burned),
  };
}
