// Checks camera alignment from burned squares (src/lib/camSquares.ts) on drawn photos: a laser's own straightened
// photo with the burn a little off (offset, scale, turn), a USB camera at an angle and a quarter turn, dark marks on
// light and light on black scratch paper, a honeycomb bed around the sheet, a galvo field.
// Run with `npm run test-camera` (bundled by esbuild, run by node).
import { CAMERA_SIZES, DEFAULT_SIZE, sizeLabel, sizeOf, sizesFor, sizesToTry } from "../src/lib/cameraSizes";
import { applyH, invert3, sameShape, type Mat3 } from "../src/lib/camera";
import { describeFit, findSquares, fitAffine, fitError, laserCorrection, originOnDesign, squareLayout, squarePaths, type SquareLayout } from "../src/lib/camSquares";
import { brightness, findMarkNear, findMarks } from "../src/lib/findMarks";
import { markPaths } from "../src/lib/printCut";
import type { Pt } from "../src/lib/types";

let failed = 0, checks = 0;
function check(ok: unknown, what: string) {
  checks++;
  if (!ok) { failed++; console.error(`✗ ${what}`); }
}

/** A photo: each pixel looks at the bed through `bedOfPx`; the burn is the layout moved by `burn` (where the laser
 *  really put it). Light: black scratch paper with light lines; else white paper with dark ones. A honeycomb outside
 *  the sheet. */
function photo(w: number, h: number, bedOfPx: Mat3, L: SquareLayout, burn: Mat3, light: boolean, seed = 1) {
  const data = new Uint8ClampedArray(w * h * 4);
  const paths = squarePaths(L).map((ps) => ps.map((p) => applyH(burn, p)));
  let r = seed;
  const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const b = applyH(bedOfPx, { x, y });
      const onSheet = b.x >= L.sheet.x && b.x <= L.sheet.x + L.sheet.w && b.y >= L.sheet.y && b.y <= L.sheet.y + L.sheet.h;
      let v: number;
      if (!onSheet) {
        // honeycomb: bright lines every 6 mm
        const hx = ((b.x % 6) + 6) % 6, hy = ((b.y % 5.2) + 5.2) % 5.2;
        v = hx < 0.5 || hy < 0.5 ? 170 : 70;
      } else {
        v = light ? 25 : 225;
        // filled squares (convex: inside every edge)
        const inside = paths.some((ps) => ps.every((a, i) => { const c = ps[(i + 1) % ps.length]; return (c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x) >= 0; }));
        if (inside) v = light ? 215 : 60;
      }
      v += (rnd() - 0.5) * 16;
      const i = (y * w + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  return { width: w, height: h, data };
}

const rot = (deg: number, about: Pt, sx = 1, sy = 1, dx = 0, dy = 0): Mat3 => {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  // q = about + R·S·(p − about) + d
  const a = c * sx, b = -s * sy, d = s * sx, e = c * sy;
  return [a, b, about.x - a * about.x - b * about.y + dx, d, e, about.y - d * about.x - e * about.y + dy, 0, 0, 1];
};

// ---- a laser's own straightened photo (Aliencell X1 bed, 2 px/mm to keep the check quick): the burn is off by
// 1.5 / −0.8 mm, 0.6 % / −0.4 % and 0.15°, and the fit finds it
{
  const bedW = 610, bedH = 465, ppm = 2;
  const L = squareLayout(bedW, bedH);
  const mid = { x: bedW / 2, y: bedH / 2 };
  const burn = rot(0.15, mid, 1.006, 0.996, 1.5, -0.8);
  const img = photo(bedW * ppm, bedH * ppm, [1 / ppm, 0, 0, 0, 1 / ppm, 0, 0, 0, 1], L, burn, true);
  const f = findSquares(img, L, (p) => ({ x: p.x * ppm, y: p.y * ppm }));
  check(!("error" in f), `field photo: the squares are found (${"error" in f ? f.error : ""})`);
  if (!("error" in f)) {
    check(f.light, "light marks on black scratch paper");
    const seen = f.centres.map((p) => ({ x: p.x / ppm, y: p.y / ppm }));
    const A = fitAffine(L.centres, seen)!;
    const d = describeFit(A, mid);
    check(Math.abs(d.dx - 1.5) < 0.1 && Math.abs(d.dy + 0.8) < 0.1, `offset found: ${d.dx.toFixed(2)}, ${d.dy.toFixed(2)} mm`);
    check(Math.abs(d.scaleX - 1.006) < 0.001 && Math.abs(d.scaleY - 0.996) < 0.001, `scale found: ${d.scaleX.toFixed(4)}, ${d.scaleY.toFixed(4)}`);
    check(Math.abs(d.turnDeg - 0.15) < 0.03, `turn found: ${d.turnDeg.toFixed(3)}°`);
    const e = fitError(A, L.centres, seen);
    // under half a pixel (0.5 mm here; the Aliencell's photo is 4 px/mm)
    check(e.maxMm < 0.3, `squares agree with the fit to ${e.maxMm.toFixed(3)} mm`);
  }
}

// ---- a USB camera over a 400 × 400 bed: at an angle, turned a quarter, dark burns on white paper, no idea where
// anything is beforehand; each square is found where it really is
{
  const bedW = 400, bedH = 400;
  const L = squareLayout(bedW, bedH);
  // picture px → bed mm: a quarter turn and some perspective
  const pxOfBed: Mat3 = [0.05, 3.2, 120, -3.1, 0.08, 1380, 0.00002, -0.00003, 1];
  const bedOfPx = invert3(pxOfBed);
  const img = photo(1500, 1400, bedOfPx, L, [1, 0, 0, 0, 1, 0, 0, 0, 1], false);
  const f = findSquares(img, L);
  check(!("error" in f), `USB camera: the squares are found turned and at an angle (${"error" in f ? f.error : ""})`);
  if (!("error" in f)) {
    check(!f.light, "dark marks on white paper");
    const want = L.centres.map((p) => applyH(pxOfBed, p));
    const worst = Math.max(...f.centres.map((p, i) => Math.hypot(p.x - want[i].x, p.y - want[i].y)));
    check(worst < 1.0, `in the layout's order, each within ${worst.toFixed(2)} px`);
  }
}

// ---- a galvo's 110 mm field: the grid fits inside it, straight-on camera
{
  const L = squareLayout(110, 110);
  check(L.centres.every((p) => p.x > 10 && p.x < 100 && p.y > 10 && p.y < 100) && L.size >= 4, `galvo field: squares inside the field (${L.spacingX} mm apart, ${L.size} mm)`);
  const ppm = 10;
  const img = photo(1100, 1100, [1 / ppm, 0, 0, 0, 1 / ppm, 0, 0, 0, 1], L, rot(0, { x: 55, y: 55 }, 1, 1, 0.3, 0.2), true);
  const f = findSquares(img, L);
  check(!("error" in f), `galvo field: found without knowing where (${"error" in f ? f.error : ""})`);
}

// ---- a letter sheet's layout on a big bed: everything on the sheet, with room to lay it a little off centre
{
  const L = squareLayout(600, 400);
  const inSheet = (p: Pt, m: number) => p.x - m > L.sheet.x && p.x + m < L.sheet.x + L.sheet.w && p.y - m > L.sheet.y && p.y + m < L.sheet.y + L.sheet.h;
  check([...L.centres, L.marker].every((p) => inSheet(p, L.size / 2 + 20)), "letter sheet: squares at least 20 mm inside its edges");
}

// ---- the laser's new Offset / Scale put the burn where it's drawn: a simulated laser that burns 1.2 % wide, 0.7 %
// short and 2 mm off, already carrying some correction, for every origin corner
{
  const bedW = 400, bedH = 300;
  const L = squareLayout(bedW, bedH);
  for (const origin of ["rearLeft", "frontLeft", "rearRight", "center"] as const) {
    const m0 = { origin, bedW, bedH, offsetX: 0.5, offsetY: -0.3, scaleXPct: 0.4, scaleYPct: -0.2 };
    const c = originOnDesign(m0);
    // where a laser with settings m burns design point d: its error is a stretch about the origin and a shift
    const burnAt = (m: typeof m0, d: Pt): Pt => {
      const sx = 1 + m.scaleXPct / 100, sy = 1 + m.scaleYPct / 100;
      const mx = sx * (d.x + m.offsetX - c.x), my = sy * (d.y + m.offsetY - c.y);
      return { x: c.x + 1.012 * mx + 2.0, y: c.y + 0.993 * my - 1.1 };
    };
    const r = laserCorrection(m0, L.centres, L.centres.map((d) => burnAt(m0, d)))!;
    const m1 = { ...m0, offsetX: r.offsetX, offsetY: r.offsetY, scaleXPct: r.scaleXPct, scaleYPct: r.scaleYPct };
    const worst = Math.max(...[{ x: 20, y: 20 }, { x: bedW - 20, y: bedH - 20 }, ...L.centres].map((d) => { const b = burnAt(m1, d); return Math.hypot(b.x - d.x, b.y - d.y); }));
    check(worst < 0.02, `${origin}: with the new settings the burn lands where drawn (worst ${worst.toFixed(3)} mm; offset ${r.offsetX}, ${r.offsetY}, scale ${r.scaleXPct} %, ${r.scaleYPct} %)`);
  }
}

// ---- a laser turned a little against the camera (the user's P3: 0.07°, its origin 450 mm from the sheet): no
// setting can undo a turn, but the burn must land where drawn at the squares' middle, not only at the origin
{
  const bedW = 915, bedH = 458;
  const L = squareLayout(bedW, bedH);
  for (const origin of ["rearLeft", "frontLeft", "rearRight", "center"] as const) {
    const m0 = { origin, bedW, bedH, offsetX: -0.76, offsetY: 17.5, scaleXPct: 0.419, scaleYPct: 0.337 };
    const c = originOnDesign(m0);
    const th = (0.07 * Math.PI) / 180;
    const burnAt = (m: typeof m0, d: Pt): Pt => {
      const sx = 1 + m.scaleXPct / 100, sy = 1 + m.scaleYPct / 100;
      const mx = sx * (d.x + m.offsetX - c.x), my = sy * (d.y + m.offsetY - c.y);
      const ux = 0.998 * mx, uy = 1.002 * my;
      return { x: c.x + Math.cos(th) * ux - Math.sin(th) * uy + 0.6, y: c.y + Math.sin(th) * ux + Math.cos(th) * uy - 0.4 };
    };
    const r = laserCorrection(m0, L.centres, L.centres.map((d) => burnAt(m0, d)))!;
    const m1 = { ...m0, offsetX: r.offsetX, offsetY: r.offsetY, scaleXPct: r.scaleXPct, scaleYPct: r.scaleYPct };
    const mid = L.centres[4], b = burnAt(m1, mid);
    const near = Math.max(...L.centres.map((d) => { const q = burnAt(m1, d); return Math.hypot(q.x - d.x, q.y - d.y); }));
    check(Math.hypot(b.x - mid.x, b.y - mid.y) < 0.01 && near < 0.2, `${origin}, turned 0.07°: lands where drawn at the sheet's middle (${Math.hypot(b.x - mid.x, b.y - mid.y).toFixed(3)} mm), within ${near.toFixed(2)} mm over the squares`);
  }
}

// ---- nothing burned: says so
{
  const L = squareLayout(400, 300);
  const blank = photo(400, 300, [1, 0, 0, 0, 1, 0, 0, 0, 1], { ...L, centres: [], marker: { x: -99, y: -99 } } as SquareLayout, [1, 0, 0, 0, 1, 0, 0, 0, 1], true);
  const f = findSquares(blank, L);
  check("error" in f, "a picture without squares: an error, not a guess");
}

// ---- the picture sizes a USB camera is asked for (issue 185)
{
  check(CAMERA_SIZES.includes("2592x1944") && sizeLabel("2592x1944") === "2592 × 1944 (4:3)" && sizeLabel(DEFAULT_SIZE) === "1920 × 1080 (16:9)", "camera sizes: 4:3 ones too");
  check(CAMERA_SIZES.every((s) => { const { w, h } = sizeOf(s); return sizeLabel(s).endsWith(Math.abs(w / h - 4 / 3) < 0.01 ? "(4:3)" : "(16:9)") && (w / h < 1.4 || Math.abs(w / h - 16 / 9) < 0.01); }), "camera sizes: each is named by its shape");
  const five = sizesFor({ w: 2592, h: 1944 }, DEFAULT_SIZE);
  check(five.includes("2592x1944") && five.includes("2560x1440") && !five.includes("3840x2160") && !five.includes("3264x2448"), "camera sizes: none larger than the camera has");
  check(sizesFor({ w: 640, h: 480 }, DEFAULT_SIZE).join() === "1920x1080,640x480" && sizesFor(null, DEFAULT_SIZE).length === CAMERA_SIZES.length, "camera sizes: the chosen one stays; all when the camera doesn't say");
  check(sizesToTry(DEFAULT_SIZE).join() === "1920x1080,1280x720,640x480", "camera sizes: 1920 × 1080 falls back as before");
  check(sizesToTry("2592x1944").join() === "2592x1944,2048x1536,1600x1200,640x480" && sizesToTry("640x480").join() === "640x480", "camera sizes: falls back to its own shape first");
}

// ---- a USB camera opened at another picture size: the alignment holds for the same shape only
{
  const c = { imageW: 1920, imageH: 1080 };
  check(sameShape(c, { w: 1280, h: 720 }) && sameShape(c, { w: 864, h: 480 }) && sameShape(c, null), "a smaller picture of the same shape keeps the alignment");
  check(!sameShape(c, { w: 640, h: 480 }) && !sameShape(c, { w: 1080, h: 1920 }), "a 4:3 or upright picture doesn't");
}

// ---- Print & Cut: the two printed marks, found in the laser's photo (an xTool P3's: 915 × 458 mm at 3 px/mm)
{
  const bedW = 915, bedH = 458, ppm = 3, W = bedW * ppm, H = bedH * ppm;
  const d1 = { x: 100, y: 100 }, d2 = { x: 280, y: 220 };
  /** the print lies turned by `deg` with its middle at `mid`, on honeycomb: paper, lines, text-like blobs, the marks */
  const print = (deg: number, mid: Pt, stroke: number, marks: Pt[], seed = 7) => {
    const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180), o = { x: 190, y: 160 };
    const toBed = (p: Pt): Pt => ({ x: mid.x + (p.x - o.x) * c - (p.y - o.y) * s, y: mid.y + (p.x - o.x) * s + (p.y - o.y) * c });
    let r = seed;
    const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const segs: [Pt, Pt, number][] = [];
    const add = (pts: Pt[], closed: boolean, w: number) => pts.forEach((p, i) => { const n = pts[i + 1] ?? (closed ? pts[0] : null); if (n) segs.push([toBed(p), toBed(n), w]); });
    for (const m of marks) for (const p of markPaths(m.x, m.y)) add(p.pts, p.closed, stroke);
    // artwork: circles, crosses and short strokes of about a mark's size
    for (let i = 0; i < 140; i++) {
      const p = { x: 112 + rnd() * 156, y: 112 + rnd() * 96 }, k = 1 + rnd() * 3, a = rnd() * 3;
      if (i % 3) add([{ x: p.x - k * Math.cos(a), y: p.y - k * Math.sin(a) }, { x: p.x + k * Math.cos(a), y: p.y + k * Math.sin(a) }], false, 0.4 + rnd());
      else add(Array.from({ length: 16 }, (_, j) => ({ x: p.x + k * Math.cos((j * Math.PI) / 8), y: p.y + k * Math.sin((j * Math.PI) / 8) })), true, 0.4);
    }
    // ink on a finer grid than the photo's, then averaged and blurred as a camera does
    const f = 3, ink = new Uint8Array(W * f * H * f);
    for (const [a, b, w] of segs) {
      const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * ppm * f * 1.5) + 1, R = Math.max(0, (w / 2) * ppm * f);
      for (let i = 0; i <= n; i++) {
        const x = (a.x + ((b.x - a.x) * i) / n) * ppm * f, y = (a.y + ((b.y - a.y) * i) / n) * ppm * f;
        for (let v = Math.floor(y - R); v <= y + R; v++) for (let u = Math.floor(x - R); u <= x + R; u++) if (u >= 0 && v >= 0 && u < W * f && v < H * f && Math.hypot(u + 0.5 - x, v + 0.5 - y) <= R + 0.5) ink[v * W * f + u] = 1;
      }
    }
    const v = new Float32Array(W * H), g = new Float32Array(W * H), data = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const bx = (x + 0.5) / ppm, by = (y + 0.5) / ppm;
        const px = o.x + (bx - mid.x) * c + (by - mid.y) * s, py = o.y - (bx - mid.x) * s + (by - mid.y) * c;
        if (px < 85 || py < 85 || px > 295 || py > 235) { v[y * W + x] = bx % 6 < 0.7 || (by + (Math.floor(bx / 6) % 2) * 3) % 6 < 0.7 ? 165 : 60; continue; }
        let k = 0;
        for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) k += ink[(y * f + j) * W * f + x * f + i];
        v[y * W + x] = 215 - (170 * k) / (f * f);
      }
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { let q = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) q += v[(y + j) * W + x + i]; g[y * W + x] = q / 9; }
    for (let i = 0; i < W * H; i++) { const q = g[i] + (rnd() - 0.5) * 14; data[4 * i] = data[4 * i + 1] = data[4 * i + 2] = q; data[4 * i + 3] = 255; }
    return { pic: brightness({ data, width: W, height: H }, ppm), at: toBed };
  };
  const mark = { paths: markPaths(0, 0), filled: false };
  const off = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
  for (const [deg, mid, stroke] of [[0, { x: 190, y: 160 }, 0.2], [3.4, { x: 420.3, y: 228.7 }, 0.2], [-38, { x: 600, y: 230 }, 0.1], [83, { x: 300, y: 225 }, 0.5]] as const) {
    const { pic, at } = print(deg, mid, stroke, [d1, d2]);
    const f = findMarks(pic, mark, mark, d1, d2);
    const e = "error" in f ? null : Math.max(off(f.m1, at(d1)), off(f.m2, at(d2)));
    check(e != null && e < 0.2, `marks, print turned ${deg}°, ${stroke} mm lines: ${e == null ? JSON.stringify(f) : `${e.toFixed(3)} mm off`}`);
    const click = { x: at(d1).x + 2.5, y: at(d1).y - 2 }, n = findMarkNear(pic, mark, click);
    check(n && off(n, at(d1)) < 0.2, `a click 3 mm off mark 1 finds its middle (${deg}°: ${n ? off(n, at(d1)).toFixed(3) : "nothing"})`);
    check(!findMarkNear(pic, mark, { x: 860, y: 40 }), `a click on the bare honeycomb finds no mark (${deg}°)`);
  }
  const none = findMarks(print(5, { x: 420, y: 230 }, 0.2, []).pic, mark, mark, d1, d2);
  check("error" in none && none.error === "none", `a print without marks: none, not a guess (${JSON.stringify(none)})`);
  const one = findMarks(print(5, { x: 420, y: 230 }, 0.2, [d1]).pic, mark, mark, d1, d2);
  check("error" in one && one.error === "none", `only one of the marks in the photo: none (${JSON.stringify(one)})`);
  const twice = findMarks(print(0, { x: 420, y: 230 }, 0.5, [d1, d2, { x: d1.x, y: d1.y + 25 }, { x: d2.x, y: d2.y + 10 }, { x: d1.x + 10, y: d1.y }, { x: d2.x + 10, y: d2.y }]).pic, mark, mark, d1, d2);
  check("error" in twice && twice.error === "several", `two pairs that fit: asks (${JSON.stringify(twice)})`);
}

console.log(failed ? `${failed} of ${checks} camera checks failed.` : `All ${checks} camera checks passed.`);
if (failed) process.exit(1);
