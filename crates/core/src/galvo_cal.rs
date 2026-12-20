//! Galvo field calibration anyone can run (built 2026-12-03).
//!
//! 1. PiLight makes a sheet to print on paper ([`Sheet`], [`sheet_pdf`]): a square ring of black
//!    targets around an empty gray box. The printer, not the laser, puts the targets there, so they
//!    show the phone camera's own angle and lens bending.
//! 2. The laser burns a grid of small filled dots inside the box, a cross at each corner and a small
//!    square near the top-left cross ([`Layout`]), with no correction.
//! 3. The user measures the top edge (cross center to cross center) with a ruler and drops in a phone
//!    photo of the sheet. [`read_photo`] fits the camera to the printed targets (homography plus a
//!    radial lens term), then finds the crosses, the square and the dots and maps them onto the sheet.
//!    How the sheet lay in the laser doesn't matter: [`landed`] levels the top edge and centers the
//!    crosses; the ruler reading gives the absolute size (printers can scale a page a little).
//! 4. [`fit`] turns that into a [`FieldCorrection`]: a cubic polynomial (scale per axis, skew,
//!    trapezoid, bulge…) plus a small grid for what's left. [`FieldCorrection::apply`] maps a design
//!    point to the point to send so the laser lands on it; galvo drivers use it before turning mm
//!    into their own units (`bsl::Field::units`), so it is machine-neutral.

use serde::{Deserialize, Serialize};

use crate::model::{Path, Pt};

/// Terms of the cubic: 1, u, v, u², uv, v², u³, u²v, uv², v³.
const TERMS: usize = 10;

fn mono(u: f64, v: f64) -> [f64; TERMS] {
    [1.0, u, v, u * u, u * v, v * v, u * u * u, u * u * v, u * v * v, v * v * v]
}

/// A laser's field correction, saved with its galvo settings. Coordinates are mm from the field
/// center, design orientation (x right, y down).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FieldCorrection {
    /// not looked at any more: a calibration is always used (the user, 2026-12-20). Still written, for older PiLights
    pub on: bool,
    /// half the calibrated area, mm (the polynomial works in −1…1 over it)
    pub hx: f64,
    pub hy: f64,
    /// polynomial: where to send (mm) for a wanted point (u, v)
    pub px: Vec<f64>,
    pub py: Vec<f64>,
    /// what the polynomial leaves, on an n × n grid over the calibrated area (mm, row by row from the top-left)
    pub n: usize,
    pub gx: Vec<f64>,
    pub gy: Vec<f64>,
    /// for the Advanced tab: when, how far off the dots were before, what's left after the fit
    pub date: String,
    pub before_max_mm: f64,
    pub before_rms_mm: f64,
    pub after_max_mm: f64,
    pub after_rms_mm: f64,
    /// how much bigger (+) or smaller (−) than asked the field burned, left to right and top to bottom
    pub scale_x_pct: f64,
    pub scale_y_pct: f64,
    /// dots used
    pub dots: usize,
    /// the galvo settings it was made with (written by the UI; a change means calibrating again)
    pub basis: String,
}

impl FieldCorrection {
    pub fn usable(&self) -> bool {
        self.px.len() == TERMS && self.py.len() == TERMS && self.hx > 0.0 && self.hy > 0.0
    }

    /// The point to send (mm from the field center) so the laser lands on `(x, y)`.
    pub fn apply(&self, x: f64, y: f64) -> (f64, f64) {
        if !self.usable() {
            return (x, y);
        }
        let (u, v) = (x / self.hx, y / self.hy);
        let m = mono(u, v);
        let mut ox: f64 = m.iter().zip(&self.px).map(|(a, b)| a * b).sum();
        let mut oy: f64 = m.iter().zip(&self.py).map(|(a, b)| a * b).sum();
        if self.n >= 2 && self.gx.len() == self.n * self.n && self.gy.len() == self.n * self.n {
            let (dx, dy) = self.grid_at(u, v);
            ox += dx;
            oy += dy;
        }
        (ox, oy)
    }

    /// The leftover grid, bilinear; beyond the calibrated area its edge values carry on.
    fn grid_at(&self, u: f64, v: f64) -> (f64, f64) {
        let n = self.n;
        let f = |t: f64| ((t + 1.0) / 2.0 * (n - 1) as f64).clamp(0.0, (n - 1) as f64);
        let (fx, fy) = (f(u), f(v));
        let (i0, j0) = ((fx.floor() as usize).min(n - 2), (fy.floor() as usize).min(n - 2));
        let (tx, ty) = (fx - i0 as f64, fy - j0 as f64);
        let at = |g: &Vec<f64>| {
            let q = |i: usize, j: usize| g[j * n + i];
            (q(i0, j0) * (1.0 - tx) + q(i0 + 1, j0) * tx) * (1.0 - ty) + (q(i0, j0 + 1) * (1.0 - tx) + q(i0 + 1, j0 + 1) * tx) * ty
        };
        (at(&self.gx), at(&self.gy))
    }
}

// ------------------------------------------------------------------ the printed sheet

/// Printed target radius, mm.
pub const TARGET_R: f64 = 3.0;
/// About this far apart along the ring, mm.
const TARGET_STEP: f64 = 15.0;

/// The sheet to print: a square ring of targets (side `ring`, `per_side` on each side, corners
/// shared) whose top-left target sits at (`ox`, `oy`) on the page (mm from the page's top-left),
/// around a clear box of half-size `box_half` in its middle.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    pub paper_w: f64,
    pub paper_h: f64,
    pub ring: f64,
    pub per_side: usize,
    pub ox: f64,
    pub oy: f64,
    pub box_half: f64,
}

/// The paper sizes the sheet comes in (`Sheet::for_paper`).
pub const PAPERS: [&str; 4] = ["a4", "letter", "a3", "tabloid"];

impl Sheet {
    /// "a4", "letter", "a3", "tabloid" (anything else: A4), portrait.
    pub fn for_paper(name: &str) -> Sheet {
        let (w, h): (f64, f64) = match name {
            "letter" => (215.9, 279.4),
            "a3" => (297.0, 420.0),
            "tabloid" => (279.4, 431.8),
            _ => (210.0, 297.0),
        };
        // printers leave ~5 mm blank; the targets' own radius and a little more
        let ring = (w.min(h) - 2.0 * 12.0).floor();
        let per_side = (ring / TARGET_STEP).round() as usize + 1;
        Sheet { paper_w: w, paper_h: h, ring, per_side, ox: (w - ring) / 2.0, oy: (h - ring) / 2.0 + 8.0, box_half: ring / 2.0 - TARGET_R - 6.0 }
    }

    /// The targets in ring mm (0…ring, y down), clockwise from the top-left one.
    pub fn targets(&self) -> Vec<(f64, f64)> {
        let (s, k) = (self.ring, self.per_side - 1);
        let step = s / k as f64;
        let mut v = Vec::with_capacity(4 * k);
        for i in 0..k {
            v.push((i as f64 * step, 0.0));
        }
        for i in 0..k {
            v.push((s, i as f64 * step));
        }
        for i in 0..k {
            v.push((s - i as f64 * step, s));
        }
        for i in 0..k {
            v.push((0.0, s - i as f64 * step));
        }
        v
    }
}

/// The sheet as a one-page PDF (vector: prints sharp at any printer resolution).
pub fn sheet_pdf(sheet: &Sheet, paper_name: &str) -> Vec<u8> {
    let pt = |mm: f64| mm * 72.0 / 25.4;
    let (pw, ph) = (pt(sheet.paper_w), pt(sheet.paper_h));
    // page mm (y down) → PDF points (y up)
    let at = |x: f64, y: f64| (pt(x), ph - pt(y));
    let mut c = String::new();
    // the clear box, light gray (too light for the photo reader to take as a mark)
    let mid = (sheet.ox + sheet.ring / 2.0, sheet.oy + sheet.ring / 2.0);
    let b = sheet.box_half;
    let (bx, by) = at(mid.0 - b, mid.1 + b);
    c.push_str(&format!("0.82 G 0.6 w [4 4] 0 d {bx:.2} {by:.2} {:.2} {:.2} re S [] 0 d\n", pt(2.0 * b), pt(2.0 * b)));
    // the targets, black discs
    c.push_str("0 g\n");
    let k = 0.552_284_75 * pt(TARGET_R);
    let r = pt(TARGET_R);
    for (x, y) in sheet.targets() {
        let (cx, cy) = at(sheet.ox + x, sheet.oy + y);
        c.push_str(&format!(
            "{:.3} {:.3} m {:.3} {:.3} {:.3} {:.3} {:.3} {:.3} c {:.3} {:.3} {:.3} {:.3} {:.3} {:.3} c {:.3} {:.3} {:.3} {:.3} {:.3} {:.3} c {:.3} {:.3} {:.3} {:.3} {:.3} {:.3} c f\n",
            cx + r, cy,
            cx + r, cy + k, cx + k, cy + r, cx, cy + r,
            cx - k, cy + r, cx - r, cy + k, cx - r, cy,
            cx - r, cy - k, cx - k, cy - r, cx, cy - r,
            cx + k, cy - r, cx + r, cy - k, cx + r, cy
        ));
    }
    // words above the ring
    let text = |c: &mut String, size: f64, y_mm: f64, s: &str| {
        let (x, y) = at(sheet.ox, y_mm);
        c.push_str(&format!("BT /F1 {size} Tf {x:.2} {y:.2} Td ({s}) Tj ET\n"));
    };
    text(&mut c, 13.0, sheet.oy - 26.0, "PiLight field calibration sheet");
    text(&mut c, 9.0, sheet.oy - 19.0, &format!("Print at 100 % (Actual Size), not Fit to Page. Paper: {}.", paper_name.to_uppercase()));
    text(&mut c, 9.0, sheet.oy - 13.5, "In the laser: Frame, move the sheet until the frame sits inside the gray box, then Burn.");
    let objs = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {pw:.2} {ph:.2}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"),
        format!("<< /Length {} >>\nstream\n{}endstream", c.len(), c),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
    ];
    let mut out = b"%PDF-1.4\n".to_vec();
    let mut offs = Vec::new();
    for (i, o) in objs.iter().enumerate() {
        offs.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", i + 1, o).as_bytes());
    }
    let xref = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1).as_bytes());
    for o in offs {
        out.extend_from_slice(format!("{o:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objs.len() + 1).as_bytes());
    out
}

/// The sheet's picture, dots per inch.
const PICTURE_DPI: f64 = 300.0;

/// The sheet as a PNG, for programs that drop a PDF's drawing (Word does; issue 75). It says its own resolution, so
/// it prints the right size at 100 %. No words on it: the dialog has them.
pub fn sheet_png(sheet: &Sheet) -> Result<Vec<u8>, String> {
    let k = PICTURE_DPI / 25.4;
    let (w, h) = ((sheet.paper_w * k).round() as u32, (sheet.paper_h * k).round() as u32);
    let mut img = image::GrayImage::from_pixel(w, h, image::Luma([255]));
    // the clear box, dashed light gray
    let mid = (sheet.ox + sheet.ring / 2.0, sheet.oy + sheet.ring / 2.0);
    let b = sheet.box_half;
    let steps = (2.0 * b * k) as i64;
    for i in 0..=steps {
        let t = i as f64 / k;
        if (t / 1.5) as i64 % 2 == 1 {
            continue;
        }
        for (x, y) in [(mid.0 - b + t, mid.1 - b), (mid.0 - b + t, mid.1 + b), (mid.0 - b, mid.1 - b + t), (mid.0 + b, mid.1 - b + t)] {
            let (px, py) = ((x * k) as u32, (y * k) as u32);
            for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                if px + dx < w && py + dy < h {
                    img.put_pixel(px + dx, py + dy, image::Luma([209]));
                }
            }
        }
    }
    // the targets, black discs with smooth edges
    let r = TARGET_R * k;
    for (x, y) in sheet.targets() {
        let (cx, cy) = ((sheet.ox + x) * k, (sheet.oy + y) * k);
        for py in (cy - r - 1.0).floor() as u32..=(cy + r + 1.0).ceil() as u32 {
            for px in (cx - r - 1.0).floor() as u32..=(cx + r + 1.0).ceil() as u32 {
                let d = (px as f64 + 0.5 - cx).hypot(py as f64 + 0.5 - cy);
                let ink = (r - d + 0.5).clamp(0.0, 1.0);
                if ink > 0.0 && px < w && py < h {
                    img.put_pixel(px, py, image::Luma([(255.0 * (1.0 - ink)).round() as u8]));
                }
            }
        }
    }
    let mut png = std::io::Cursor::new(Vec::new());
    img.write_to(&mut png, image::ImageFormat::Png).map_err(|e| e.to_string())?;
    let mut png = png.into_inner();
    // its resolution, right after the header (8 bytes of signature + the 25-byte IHDR chunk)
    let mut chunk = b"pHYs".to_vec();
    let per_m = (PICTURE_DPI / 0.0254).round() as u32;
    chunk.extend_from_slice(&per_m.to_be_bytes());
    chunk.extend_from_slice(&per_m.to_be_bytes());
    chunk.push(1);
    let crc = crate::xtool_v2::crc32(&chunk);
    let mut all = 9u32.to_be_bytes().to_vec();
    all.extend_from_slice(&chunk);
    all.extend_from_slice(&crc.to_be_bytes());
    png.splice(33..33, all);
    Ok(png)
}

// ------------------------------------------------------------------ the burned grid

/// Dot radius, cross arm (center to tip), cross bar width, square side, fill line spacing (mm).
pub const DOT_R: f64 = 0.75;
pub const CROSS_ARM: f64 = 4.0;
pub const CROSS_BAR: f64 = 1.0;
pub const SQUARE: f64 = 3.0;
/// The fill lines' spacing unless the user sets one (Interval in the lens test, the user 2026-12-10).
pub const HATCH: f64 = 0.12;
/// Room left around the burn inside the sheet's box, for placing the sheet by hand (mm).
const SLACK: f64 = 8.0;

/// Where the burned grid goes in a field.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    /// dots per row / column (corners are crosses)
    pub n: usize,
    /// half the grid's width / height, mm
    pub hx: f64,
    pub hy: f64,
    /// field center, design mm
    pub cx: f64,
    pub cy: f64,
}

impl Layout {
    /// 90 % of the field, as far as the sheet's box allows; 9 × 9 (11 × 11 over 200 mm).
    pub fn on_sheet(w: f64, h: f64, sheet: &Sheet) -> Layout {
        let most = sheet.box_half - SLACK - CROSS_ARM;
        let (hx, hy) = ((0.45 * w).min(most), (0.45 * h).min(most));
        Layout { n: if 2.0 * hx.max(hy) > 200.0 { 11 } else { 9 }, hx, hy, cx: w / 2.0, cy: h / 2.0 }
    }

    /// The sheet covers less than the usual 90 % of the field.
    pub fn short_of(&self, w: f64, h: f64) -> bool {
        self.hx < 0.45 * w - 0.01 || self.hy < 0.45 * h - 0.01
    }

    pub fn spacing(&self) -> (f64, f64) {
        (2.0 * self.hx / (self.n - 1) as f64, 2.0 * self.hy / (self.n - 1) as f64)
    }

    /// Grid point (i right, j down), mm from the center.
    pub fn node(&self, i: usize, j: usize) -> (f64, f64) {
        let (sx, sy) = self.spacing();
        (-self.hx + sx * i as f64, -self.hy + sy * j as f64)
    }

    pub fn is_corner(&self, i: usize, j: usize) -> bool {
        (i == 0 || i == self.n - 1) && (j == 0 || j == self.n - 1)
    }

    /// The orientation square's center: in the top-left cell, halfway along and a quarter down.
    pub fn marker(&self) -> (f64, f64) {
        let (sx, sy) = self.spacing();
        (-self.hx + 0.5 * sx, -self.hy + 0.25 * sy)
    }

    /// The burn's shapes, design mm: dots as rings filling a disc, crosses and the square as hatched lines.
    pub fn paths(&self) -> Vec<Path> {
        self.paths_at(HATCH)
    }

    /// As `paths`, with the fill lines `hatch` mm apart (0.02 to 0.5).
    pub fn paths_at(&self, hatch: f64) -> Vec<Path> {
        let hatch = if hatch.is_finite() { hatch.clamp(0.02, 0.5) } else { HATCH };
        let mut out = Vec::new();
        let at = |p: (f64, f64)| (p.0 + self.cx, p.1 + self.cy);
        let line = |a: (f64, f64), b: (f64, f64)| Path::new(vec![Pt::new(a.0, a.1), Pt::new(b.0, b.1)], false);
        for j in 0..self.n {
            for i in 0..self.n {
                let (x, y) = at(self.node(i, j));
                if self.is_corner(i, j) {
                    let k = (CROSS_BAR / hatch).round() as i32;
                    for s in 0..=k {
                        let o = -CROSS_BAR / 2.0 + CROSS_BAR * s as f64 / k as f64;
                        out.push(line((x - CROSS_ARM, y + o), (x + CROSS_ARM, y + o)));
                        out.push(line((x + o, y - CROSS_ARM), (x + o, y + CROSS_ARM)));
                    }
                } else {
                    let mut r = DOT_R;
                    while r > 0.05 {
                        let pts = (0..32).map(|k| {
                            let a = k as f64 / 32.0 * std::f64::consts::TAU;
                            Pt::new(x + r * a.cos(), y + r * a.sin())
                        });
                        out.push(Path::new(pts.collect(), true));
                        r -= hatch;
                    }
                }
            }
        }
        let (mx, my) = at(self.marker());
        let k = (SQUARE / hatch).round() as i32;
        for s in 0..=k {
            let o = -SQUARE / 2.0 + SQUARE * s as f64 / k as f64;
            out.push(line((mx - SQUARE / 2.0, my + o), (mx + SQUARE / 2.0, my + o)));
        }
        out
    }

    /// The burn's outline (for framing), design mm, closed.
    pub fn outline(&self) -> Vec<(f64, f64)> {
        let (x0, y0, x1, y1) = (self.cx - self.hx - CROSS_ARM, self.cy - self.hy - CROSS_ARM, self.cx + self.hx + CROSS_ARM, self.cy + self.hy + CROSS_ARM);
        vec![(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]
    }
}

// ------------------------------------------------------------------ maths

/// Gauss–Newton with a little damping, numeric derivatives.
fn least_squares(f: &dyn Fn(&[f64]) -> Vec<f64>, mut p: Vec<f64>, iters: usize) -> Vec<f64> {
    let n = p.len();
    for _ in 0..iters {
        let r0 = f(&p);
        let mut jt = vec![vec![0.0; r0.len()]; n];
        for k in 0..n {
            let mut q = p.clone();
            let h = 1e-6 * p[k].abs().max(1.0);
            q[k] += h;
            let r1 = f(&q);
            for (i, v) in r1.iter().enumerate() {
                jt[k][i] = (v - r0[i]) / h;
            }
        }
        let mut a = vec![vec![0.0; n]; n];
        let mut b = vec![0.0; n];
        for x in 0..n {
            for y in 0..n {
                a[x][y] = jt[x].iter().zip(&jt[y]).map(|(s, t)| s * t).sum();
            }
            a[x][x] *= 1.0 + 1e-6;
            b[x] = -jt[x].iter().zip(&r0).map(|(s, t)| s * t).sum::<f64>();
        }
        let Some(step) = solve(a, b) else { break };
        let size: f64 = step.iter().map(|s| s * s).sum::<f64>().sqrt();
        for k in 0..n {
            p[k] += step[k];
        }
        if size < 1e-10 {
            break;
        }
    }
    p
}

/// Solve a·x = b (Gaussian elimination with partial pivoting).
fn solve(mut a: Vec<Vec<f64>>, mut b: Vec<f64>) -> Option<Vec<f64>> {
    let n = b.len();
    for c in 0..n {
        let piv = (c..n).max_by(|&i, &j| a[i][c].abs().total_cmp(&a[j][c].abs()))?;
        if a[piv][c].abs() < 1e-12 {
            return None;
        }
        a.swap(c, piv);
        b.swap(c, piv);
        for r in c + 1..n {
            let f = a[r][c] / a[c][c];
            if f != 0.0 {
                for k in c..n {
                    a[r][k] -= f * a[c][k];
                }
                b[r] -= f * b[c];
            }
        }
    }
    let mut x = vec![0.0; n];
    for r in (0..n).rev() {
        let s: f64 = (r + 1..n).map(|k| a[r][k] * x[k]).sum();
        x[r] = (b[r] - s) / a[r][r];
    }
    Some(x)
}

pub type Homography = [f64; 9];

/// The homography taking `src` points to `dst` (4 or more pairs; least squares beyond 4).
pub fn homography(src: &[(f64, f64)], dst: &[(f64, f64)]) -> Option<Homography> {
    if src.len() < 4 || src.len() != dst.len() {
        return None;
    }
    let norm = |p: &[(f64, f64)]| {
        let (mx, my) = (p.iter().map(|q| q.0).sum::<f64>() / p.len() as f64, p.iter().map(|q| q.1).sum::<f64>() / p.len() as f64);
        let s = p.iter().map(|q| ((q.0 - mx).powi(2) + (q.1 - my).powi(2)).sqrt()).sum::<f64>() / p.len() as f64;
        let s = if s > 1e-12 { std::f64::consts::SQRT_2 / s } else { 1.0 };
        (mx, my, s)
    };
    let (sx, sy, ss) = norm(src);
    let (dx, dy, ds) = norm(dst);
    let mut a = vec![vec![0.0; 8]; 8];
    let mut b = vec![0.0; 8];
    let mut add = |row: [f64; 8], rhs: f64| {
        for i in 0..8 {
            for j in 0..8 {
                a[i][j] += row[i] * row[j];
            }
            b[i] += row[i] * rhs;
        }
    };
    for (s, d) in src.iter().zip(dst) {
        let (x, y) = ((s.0 - sx) * ss, (s.1 - sy) * ss);
        let (u, v) = ((d.0 - dx) * ds, (d.1 - dy) * ds);
        add([x, y, 1.0, 0.0, 0.0, 0.0, -u * x, -u * y], u);
        add([0.0, 0.0, 0.0, x, y, 1.0, -v * x, -v * y], v);
    }
    let h = solve(a, b)?;
    let hn = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1.0];
    let ts = [ss, 0.0, -ss * sx, 0.0, ss, -ss * sy, 0.0, 0.0, 1.0];
    let td_inv = [1.0 / ds, 0.0, dx, 0.0, 1.0 / ds, dy, 0.0, 0.0, 1.0];
    let m = mul(&td_inv, &mul(&hn, &ts));
    Some(m.map(|v| v / m[8]))
}

fn mul(a: &Homography, b: &Homography) -> Homography {
    let mut c = [0.0; 9];
    for i in 0..3 {
        for j in 0..3 {
            c[i * 3 + j] = (0..3).map(|k| a[i * 3 + k] * b[k * 3 + j]).sum();
        }
    }
    c
}

pub fn apply_h(h: &Homography, p: (f64, f64)) -> (f64, f64) {
    let w = h[6] * p.0 + h[7] * p.1 + h[8];
    ((h[0] * p.0 + h[1] * p.1 + h[2]) / w, (h[3] * p.0 + h[4] * p.1 + h[5]) / w)
}

fn dist(a: (f64, f64), b: (f64, f64)) -> f64 {
    ((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)).sqrt()
}

// ------------------------------------------------------------------ the camera

/// A photo's pixels → sheet mm (ring coordinates): undo the lens (one radial term about the
/// picture's middle), then a homography.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Camera {
    /// picture middle and half its diagonal, px
    pub cx: f64,
    pub cy: f64,
    pub d: f64,
    pub k1: f64,
    /// undistorted, normalized picture point → ring mm
    pub h: Homography,
}

impl Camera {
    fn straight(&self, p: (f64, f64)) -> (f64, f64) {
        let (x, y) = ((p.0 - self.cx) / self.d, (p.1 - self.cy) / self.d);
        let f = 1.0 + self.k1 * (x * x + y * y);
        (x * f, y * f)
    }

    pub fn to_sheet(&self, p: (f64, f64)) -> (f64, f64) {
        apply_h(&self.h, self.straight(p))
    }
}

/// Fit the camera to printed targets seen at `px` (pixels) that are really at `mm` (ring mm).
/// Returns the camera and how far the targets miss after the fit (rms, mm).
fn fit_camera(px: &[(f64, f64)], mm: &[(f64, f64)], w: f64, h: f64) -> Option<(Camera, f64)> {
    let base = Camera { cx: w / 2.0, cy: h / 2.0, d: (w * w + h * h).sqrt() / 2.0, k1: 0.0, h: [0.0; 9] };
    let norm: Vec<(f64, f64)> = px.iter().map(|p| base.straight(*p)).collect();
    let h0 = homography(&norm, mm)?;
    let cam_of = |p: &[f64]| Camera { k1: p[8], h: [p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], 1.0], ..base };
    let resid = |p: &[f64]| -> Vec<f64> {
        let c = cam_of(p);
        let mut r = Vec::with_capacity(px.len() * 2);
        for (a, b) in px.iter().zip(mm) {
            let s = c.to_sheet(*a);
            r.push(s.0 - b.0);
            r.push(s.1 - b.1);
        }
        r
    };
    let mut p0: Vec<f64> = h0[..8].to_vec();
    p0.push(0.0);
    let p = least_squares(&resid, p0, 40);
    let r = resid(&p);
    let rms = (r.iter().map(|v| v * v).sum::<f64>() / (r.len() / 2).max(1) as f64).sqrt();
    Some((cam_of(&p), rms))
}

// ------------------------------------------------------------------ reading the photo

/// A dot found in the photo: grid place (i right, j down), its middle in photo pixels and on the sheet (mm).
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PhotoDot {
    pub i: usize,
    pub j: usize,
    pub x: f64,
    pub y: f64,
    pub sx: f64,
    pub sy: f64,
}

/// What the photo reader found (photo pixels as decoded, no EXIF turning; sheet mm).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PhotoRead {
    pub width: u32,
    pub height: u32,
    /// straightened by the printed sheet (false: by the burned crosses only, less exact; needs the left edge too)
    pub sheet: bool,
    /// the printed targets found, px
    pub printed: Vec<(f64, f64)>,
    /// how well the camera fit them, mm rms
    pub camera_rms_mm: f64,
    /// the burned crosses on the sheet (TL, TR, BR, BL), mm
    pub corners: [(f64, f64); 4],
    /// every grid place found, corners included
    pub dots: Vec<PhotoDot>,
    /// grid places with no dot found
    pub missing: Vec<(usize, usize)>,
    /// a flatbed scan at a known DPI: the sheet mm are real mm, so no ruler reading is needed
    #[serde(default)]
    pub scan: bool,
}

struct Comp {
    area: usize,
    w: f64,
    wx: f64,
    wy: f64,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
    border: bool,
}

impl Comp {
    fn center(&self) -> (f64, f64) {
        (self.wx / self.w, self.wy / self.w)
    }
    fn bw(&self) -> f64 {
        (self.x1 - self.x0 + 1) as f64
    }
    fn bh(&self) -> f64 {
        (self.y1 - self.y0 + 1) as f64
    }
    fn fill(&self) -> f64 {
        self.area as f64 / (self.bw() * self.bh())
    }
    fn aspect(&self) -> f64 {
        self.bw() / self.bh()
    }
    fn solid(&self) -> bool {
        !self.border && self.fill() > 0.45 && (0.4..=2.5).contains(&self.aspect())
    }
}

/// The longest side photos are worked on at (bigger ones are shrunk by a whole factor first).
const MAX_SIDE: usize = 3200;

/// Dark (or, with `bright`, light) patches against the local brightness (paper shading, uneven light): the patches, a label
/// per pixel (patch index + 1), the working size and the shrink factor.
fn patches(img: &image::DynamicImage, bright: bool) -> Patches {
    patches_closed(img, bright, None)
}

/// As `patches`, with `close`: gaps inside a mark up to about twice `close` px wide filled first (dilate, then
/// erode). For paper burned through
/// where a cross's arms cross: its middle then shows what's behind the paper and the cross falls apart into arms
/// (the Omni 1 on thin paper, 2026-12-10).
fn patches_closed(img: &image::DynamicImage, bright: bool, close: Option<usize>) -> Patches {
    let luma = img.to_luma8();
    let (w0, h0) = (luma.width() as usize, luma.height() as usize);
    let k = w0.max(h0).div_ceil(MAX_SIDE).max(1);
    let (w, h) = (w0 / k, h0 / k);
    let mut g = vec![0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let mut s = 0u32;
            for dy in 0..k {
                for dx in 0..k {
                    s += luma.get_pixel((x * k + dx) as u32, (y * k + dy) as u32).0[0] as u32;
                }
            }
            g[y * w + x] = s as f32 / (k * k) as f32;
        }
    }
    let r = (w.max(h) / 40).max(8);
    let mut ii = vec![0f64; (w + 1) * (h + 1)];
    for y in 0..h {
        let mut row = 0.0;
        for x in 0..w {
            row += g[y * w + x] as f64;
            ii[(y + 1) * (w + 1) + x + 1] = ii[y * (w + 1) + x + 1] + row;
        }
    }
    let mut weight = vec![0f32; w * h];
    for y in 0..h {
        let (ya, yb) = (y.saturating_sub(r), (y + r + 1).min(h));
        for x in 0..w {
            let (xa, xb) = (x.saturating_sub(r), (x + r + 1).min(w));
            let s = ii[yb * (w + 1) + xb] - ii[ya * (w + 1) + xb] - ii[yb * (w + 1) + xa] + ii[ya * (w + 1) + xa];
            let mean = (s / ((yb - ya) * (xb - xa)) as f64) as f32;
            let v = g[y * w + x];
            // the last try (`close`) also takes fainter marks: a light burn on thin paper
            let (ratio, gap) = if close.is_some() { (0.95, 5.0) } else { (0.80, 12.0) };
            if !bright && v < mean * ratio && mean - v > gap {
                weight[y * w + x] = mean - v;
            } else if bright && v > mean * 1.20 && v - mean > 12.0 {
                weight[y * w + x] = v - mean;
            }
        }
    }
    drop(ii);
    if let Some(r) = close {
        close_gaps(&mut weight, w, h, r, !bright);
    }
    let mut label = vec![0u32; w * h];
    let mut comps: Vec<Comp> = Vec::new();
    let mut stack = Vec::new();
    for start in 0..w * h {
        if weight[start] <= 0.0 || label[start] != 0 {
            continue;
        }
        let id = comps.len() as u32 + 1;
        let mut c = Comp { area: 0, w: 0.0, wx: 0.0, wy: 0.0, x0: usize::MAX, y0: usize::MAX, x1: 0, y1: 0, border: false };
        label[start] = id;
        stack.push(start);
        while let Some(p) = stack.pop() {
            let (x, y) = (p % w, p / w);
            let wt = weight[p] as f64;
            c.area += 1;
            c.w += wt;
            c.wx += wt * (x as f64 + 0.5) * k as f64;
            c.wy += wt * (y as f64 + 0.5) * k as f64;
            c.x0 = c.x0.min(x);
            c.y0 = c.y0.min(y);
            c.x1 = c.x1.max(x);
            c.y1 = c.y1.max(y);
            if x == 0 || y == 0 || x == w - 1 || y == h - 1 {
                c.border = true;
            }
            for dy in -1i32..=1 {
                for dx in -1i32..=1 {
                    let (nx, ny) = (x as i32 + dx, y as i32 + dy);
                    if nx < 0 || ny < 0 || nx >= w as i32 || ny >= h as i32 {
                        continue;
                    }
                    let q = ny as usize * w + nx as usize;
                    if weight[q] > 0.0 && label[q] == 0 {
                        label[q] = id;
                        stack.push(q);
                    }
                }
            }
        }
        comps.push(c);
    }
    // middles weighted by contrast with the mark's own surroundings (a ring just outside it), so a
    // paper edge or shading nearby doesn't pull them
    for (n, c) in comps.iter_mut().enumerate() {
        if c.area < 4 {
            continue;
        }
        let id = n as u32 + 1;
        let (xa, ya, xb, yb) = (c.x0.saturating_sub(2), c.y0.saturating_sub(2), (c.x1 + 2).min(w - 1), (c.y1 + 2).min(h - 1));
        let (mut sum, mut cnt) = (0.0f64, 0usize);
        for y in ya..=yb {
            for x in xa..=xb {
                let edge = x < c.x0 || x > c.x1 || y < c.y0 || y > c.y1;
                if edge && label[y * w + x] != id {
                    sum += g[y * w + x] as f64;
                    cnt += 1;
                }
            }
        }
        if cnt == 0 {
            continue;
        }
        let bg = sum / cnt as f64;
        let (mut sw, mut sx, mut sy) = (0.0, 0.0, 0.0);
        for y in c.y0.saturating_sub(1)..=(c.y1 + 1).min(h - 1) {
            for x in c.x0.saturating_sub(1)..=(c.x1 + 1).min(w - 1) {
                // the mark's pixels and the soft edge just around them
                let near = label[y * w + x] == id || (x > 0 && label[y * w + x - 1] == id) || (x + 1 < w && label[y * w + x + 1] == id) || (y > 0 && label[(y - 1) * w + x] == id) || (y + 1 < h && label[(y + 1) * w + x] == id);
                if !near || (label[y * w + x] != 0 && label[y * w + x] != id) {
                    continue;
                }
                let v = g[y * w + x] as f64;
                let wt = if bright { v - bg } else { bg - v }.max(0.0);
                sw += wt;
                sx += wt * (x as f64 + 0.5) * k as f64;
                sy += wt * (y as f64 + 0.5) * k as f64;
            }
        }
        if sw > 0.0 {
            c.w = sw;
            c.wx = sx;
            c.wy = sy;
        }
    }
    (comps, label, w, h, k)
}

/// One pass of a square (2·`r` + 1) max filter (`any`: dilate) or min filter (erode), rows then columns.
fn square_filter(src: &[bool], w: usize, h: usize, r: usize, any: bool) -> Vec<bool> {
    let pick = |it: &mut dyn Iterator<Item = bool>| { let mut n = 0; let mut on = 0; for v in it { n += 1; on += v as usize; } if any { on > 0 } else { on == n } };
    let mut rows = vec![false; w * h];
    for y in 0..h {
        for x in 0..w {
            let (a, b) = (x.saturating_sub(r), (x + r).min(w - 1));
            rows[y * w + x] = pick(&mut (a..=b).map(|xx| src[y * w + xx]));
        }
    }
    let mut out = vec![false; w * h];
    for y in 0..h {
        let (a, b) = (y.saturating_sub(r), (y + r).min(h - 1));
        for x in 0..w {
            out[y * w + x] = pick(&mut (a..=b).map(|yy| rows[yy * w + x]));
        }
    }
    out
}

/// Fill gaps up to about 2·`r` px wide inside marks (a closing), then cut solid blocks (the small square) off the
/// thin arms they touch (what survives an opening, with a one-pixel cut round it), so a cross burned against the
/// square still reads as a cross. Filled pixels get a small weight, so they join a mark without pulling its middle.
fn close_gaps(weight: &mut [f32], w: usize, h: usize, r: usize, unthread: bool) {
    let on: Vec<bool> = weight.iter().map(|&v| v > 0.0).collect();
    let closed = square_filter(&square_filter(&on, w, h, r, true), w, h, r, false);
    for (i, &c) in closed.iter().enumerate() {
        if c && weight[i] <= 0.0 {
            weight[i] = 1.0;
        }
    }
    // thin threads of faint paper texture between marks go (an opening of 2 px): they joined a cross to the dot
    // below it on a faint burn (IMG_6594, the user 2026-12-10), and four dots then passed for the crosses
    // (not on light marks: their cut-off is the usual one, so no such texture, and it would cut a ragged arm again)
    let kept = if unthread { square_filter(&square_filter(&closed, w, h, 2, false), w, h, 2, true) } else { closed };
    for i in 0..w * h {
        if !kept[i] {
            weight[i] = 0.0;
        }
    }
    let closed = kept;
    let solid = square_filter(&square_filter(&closed, w, h, r, false), w, h, r, true);
    // a cut two pixels wide (the marks are joined 8 ways, so one pixel would leak at the corners)
    let near = square_filter(&solid, w, h, 2, true);
    for i in 0..w * h {
        if closed[i] && !solid[i] && near[i] {
            weight[i] = 0.0;
        }
    }
}

/// Find the printed targets, fit the camera, then find the burned crosses, square and dots.
pub fn read_photo(img: &image::DynamicImage, sheet: &Sheet, layout: &Layout) -> Result<PhotoRead, String> {
    let (w0, h0) = (img.width() as f64, img.height() as f64);
    if w0 < 400.0 || h0 < 400.0 {
        return Err("The photo is too small: take it with the phone's normal camera.".into());
    }
    let dark = patches(img, false);

    // the printed ring straightens the photo; with no sheet in it, the burned crosses do (less exact)
    let ring = find_ring(&dark.0, sheet, (w0, h0));
    if let Err(e) = &ring {
        if e != NO_SHEET {
            return Err(e.clone());
        }
    }
    let (cam, rms, seen_px, printed) = match ring {
        Ok((c, r, s, p)) => (Some(c), r, s, p),
        Err(_) => (None, 0.0, Vec::new(), Vec::new()),
    };
    let zone = cam.map(|_| ((sheet.ring / 2.0, sheet.ring / 2.0), sheet.box_half + 2.0));
    let (corners, dots, missing) = read_marks(img, &dark, &printed, cam.as_ref(), zone, layout)?;
    Ok(PhotoRead { width: w0 as u32, height: h0 as u32, sheet: cam.is_some(), printed: seen_px, camera_rms_mm: rms, corners, dots, missing, scan: false })
}

type Patches = (Vec<Comp>, Vec<u32>, usize, usize, usize);

/// The burn as dark marks (white paper) or light ones (black scratch paper laid in the box), whichever reads.
fn read_marks(img: &image::DynamicImage, dark: &Patches, printed: &[usize], cam: Option<&Camera>, zone: Option<((f64, f64), f64)>, layout: &Layout) -> Result<Burn, String> {
    let size = (img.width() as f64, img.height() as f64);
    match read_burn(&dark.0, &dark.1, dark.2, size, printed, cam, zone, layout) {
        Ok(r) if r.2.is_empty() => Ok(r),
        first => {
            let (bc, bl, bw, _, _) = patches(img, true);
            let light = read_burn(&bc, &bl, bw, size, &[], cam, zone, layout);
            match (first, light) {
                (Ok(a), Ok(b)) => Ok(if b.2.len() < a.2.len() { b } else { a }),
                (Ok(a), Err(_)) => Ok(a),
                (Err(_), Ok(b)) => Ok(b),
                (Err(a), Err(b)) => {
                    // last try: gaps filled, dark marks (a cross burned through in the middle)...
                    let closed = patches_closed(img, false, Some((dark.2.max(dark.3) / 150).max(3)));
                    let c = match read_burn(&closed.0, &closed.1, closed.2, size, printed, cam, zone, layout) {
                        Ok(r) => return Ok(r),
                        Err(c) => c,
                    };
                    // ...then light ones (a cross whose arm came apart into flecks: the COX on black card, 2026-12-13).
                    // Tiny gaps first: bigger ones also join the specks round a burn
                    let mut best: Option<Burn> = None;
                    for r in 1..=(dark.2.max(dark.3) / 430).max(3) {
                        let p = patches_closed(img, true, Some(r));
                        if let Ok(r) = read_burn(&p.0, &p.1, p.2, size, &[], cam, zone, layout) {
                            if best.as_ref().is_none_or(|b| r.2.len() < b.2.len()) {
                                best = Some(r);
                            }
                            if best.as_ref().is_some_and(|b| b.2.is_empty()) {
                                break;
                            }
                        }
                    }
                    best.ok_or_else(|| [a, b, c].into_iter().max_by_key(|e| stage(e)).unwrap())
                }
            }
        }
    }
}

/// A flatbed scan made at `dpi`: no camera angle and no lens, so its pixels are millimetres (25.4 / dpi) in both
/// directions and no ruler reading is needed. The burn can be on the printed sheet (any size: its targets are only
/// told apart from the burn), plain paper or black scratch paper.
pub fn read_scan(img: &image::DynamicImage, layout: &Layout, dpi: f64) -> Result<PhotoRead, String> {
    let (w0, h0) = (img.width() as f64, img.height() as f64);
    if !(50.0..=4800.0).contains(&dpi) {
        return Err("Type the resolution the scan was made at (DPI: often 300 or 600).".into());
    }
    let mm = 25.4 / dpi;
    if w0.min(h0) * mm < 2.0 * layout.hx.max(layout.hy) {
        return Err(format!("At {dpi:.0} DPI this scan is only {:.0} × {:.0} mm, smaller than the burn: check the DPI, and scan the whole burn.", w0 * mm, h0 * mm));
    }
    // pixels straight to mm (y down, as on the sheet)
    let cam = Camera { cx: 0.0, cy: 0.0, d: 1.0, k1: 0.0, h: [mm, 0.0, 0.0, 0.0, mm, 0.0, 0.0, 0.0, 1.0] };
    let dark = patches(img, false);
    let printed = PAPERS.iter().find_map(|p| find_ring(&dark.0, &Sheet::for_paper(p), (w0, h0)).ok()).map(|r| r.3).unwrap_or_default();
    let (corners, dots, missing) = read_marks(img, &dark, &printed, Some(&cam), None, layout)?;
    Ok(PhotoRead { width: w0 as u32, height: h0 as u32, sheet: true, printed: Vec::new(), camera_rms_mm: 0.0, corners, dots, missing, scan: true })
}

/// Which of these papers' printed sheet is in the photo, if any: for a photo whose sheet wasn't found with the paper
/// chosen (a sheet printed on another day, when PiLight had another paper size). Each size has its own number of
/// targets around the ring, so one can't pass for another.
pub fn paper_in_photo<'a>(img: &image::DynamicImage, papers: &[&'a str]) -> Option<&'a str> {
    let (comps, ..) = patches(img, false);
    let size = (img.width() as f64, img.height() as f64);
    papers.iter().copied().find(|p| find_ring(&comps, &Sheet::for_paper(p), size).is_ok())
}

/// The printed ring: the camera fitted to it, how well (mm rms), the targets seen (px) and their patches.
fn find_ring(comps: &[Comp], sheet: &Sheet, size: (f64, f64)) -> Result<(Camera, f64, Vec<(f64, f64)>, Vec<usize>), String> {
    let (w0, h0) = size;
    // --- the printed ring: the biggest solid patches, of about one size
    let want = 4 * (sheet.per_side - 1);
    let mut solid: Vec<usize> = (0..comps.len()).filter(|&i| comps[i].solid() && comps[i].area >= 30).collect();
    solid.sort_by(|&a, &b| comps[b].area.cmp(&comps[a].area));
    let top: Vec<usize> = solid.iter().take(want).copied().collect();
    let mut areas: Vec<usize> = top.iter().map(|&i| comps[i].area).collect();
    areas.sort();
    let median = *areas.get(areas.len() / 2).ok_or(NO_SHEET)? as f64;
    let printed: Vec<usize> = solid.iter().copied().take(want + want / 2).filter(|&i| (0.45 * median..=2.2 * median).contains(&(comps[i].area as f64))).collect();
    if printed.len() < want * 3 / 4 {
        return Err(NO_SHEET.into());
    }
    let pc: Vec<(f64, f64)> = printed.iter().map(|&i| comps[i].center()).collect();
    // its four corners: the biggest quadrilateral among them
    let quad = biggest_quad(&pc).ok_or(NO_SHEET)?;
    let mut q: Vec<(f64, f64)> = quad.iter().map(|&i| pc[i]).collect();
    let (mx, my) = (q.iter().map(|p| p.0).sum::<f64>() / 4.0, q.iter().map(|p| p.1).sum::<f64>() / 4.0);
    q.sort_by(|a, b| (a.1 - my).atan2(a.0 - mx).total_cmp(&(b.1 - my).atan2(b.0 - mx)));
    // (the ring is square, so any corner can be its "top-left": the sheet's own turn is dropped later)
    let s = sheet.ring;
    let rough = homography(&q, &[(0.0, 0.0), (s, 0.0), (s, s), (0.0, s)]).ok_or(NO_SHEET)?;
    let targets = sheet.targets();
    let step = s / (sheet.per_side - 1) as f64;
    let mut seen_px = Vec::new();
    let mut seen_mm = Vec::new();
    for t in &targets {
        if let Some((d, p)) = pc.iter().map(|p| (dist(apply_h(&rough, *p), *t), *p)).min_by(|a, b| a.0.total_cmp(&b.0)) {
            if d < 0.35 * step {
                seen_px.push(p);
                seen_mm.push(*t);
            }
        }
    }
    if seen_px.len() < want * 3 / 4 {
        return Err(NO_SHEET.into());
    }
    let (cam, rms) = fit_camera(&seen_px, &seen_mm, w0, h0).ok_or(NO_SHEET)?;
    if rms > 0.3 {
        return Err(format!(
            "The printed targets don't line up in this photo ({rms:.1} mm out): the sheet may not be lying flat, or the photo is blurred. Take another from a little further back (the 2× lens helps), with the sheet flat."
        ));
    }
    Ok((cam, rms, seen_px, printed))
}

/// No printed sheet: a camera that puts the four crosses (any order) on the grid's corners, in mm.
fn crosses_camera(px: &[(f64, f64); 4], size: (f64, f64), layout: &Layout) -> Option<Camera> {
    let (w0, h0) = size;
    let base = Camera { cx: w0 / 2.0, cy: h0 / 2.0, d: (w0 * w0 + h0 * h0).sqrt() / 2.0, k1: 0.0, h: [0.0; 9] };
    let mut p: Vec<(f64, f64)> = px.to_vec();
    let (mx, my) = (p.iter().map(|q| q.0).sum::<f64>() / 4.0, p.iter().map(|q| q.1).sum::<f64>() / 4.0);
    p.sort_by(|a, b| (a.1 - my).atan2(a.0 - mx).total_cmp(&(b.1 - my).atan2(b.0 - mx)));
    let n = layout.n;
    let nominal = [layout.node(0, 0), layout.node(n - 1, 0), layout.node(n - 1, n - 1), layout.node(0, n - 1)];
    let norm: Vec<(f64, f64)> = p.iter().map(|q| base.straight(*q)).collect();
    Some(Camera { h: homography(&norm, &nominal)?, ..base })
}

/// How far a failed read got (to report the more useful of two).
fn stage(e: &str) -> u8 {
    if e.contains("mirrored") {
        3
    } else if e.contains("square") {
        2
    } else {
        1
    }
}

type Burn = ([(f64, f64); 4], Vec<PhotoDot>, Vec<(usize, usize)>);

/// Find the burned crosses, square and dots among `comps` (one kind of mark: dark or light),
/// mapped onto the sheet with the fitted camera.
#[allow(clippy::too_many_arguments)]
/// With no camera (no printed sheet), the four crosses straighten the photo themselves: they are taken
/// as the grid's corners, so the laser's own skew / trapezoid and the phone's lens can't be told apart.
fn read_burn(comps: &[Comp], label: &[u32], w: usize, size: (f64, f64), printed: &[usize], cam: Option<&Camera>, zone: Option<((f64, f64), f64)>, layout: &Layout) -> Result<Burn, String> {
    let (w0, h0) = size;
    let in_box = |p: (f64, f64)| zone.is_none_or(|(mid, half)| (p.0 - mid.0).abs() < half && (p.1 - mid.1).abs() < half);

    // --- the burned crosses: open in their bounding box's corners, solid in the middle
    // (works at any turn: the photo and the sheet can lie any way round)
    let is_cross = |id: usize, c: &Comp| -> bool {
        if c.border || c.area < 40 || !(0.3..=3.0).contains(&c.aspect()) {
            return false;
        }
        let k = (w0 as usize).max(h0 as usize).div_ceil(MAX_SIDE).max(1) as f64;
        let (mx, my) = (c.wx / c.w / k - 0.5, c.wy / c.w / k - 0.5);
        let (mut sxx, mut syy, mut sxy, mut rmax) = (0.0, 0.0, 0.0, 0.0f64);
        for y in c.y0..=c.y1 {
            for x in c.x0..=c.x1 {
                if label[y * w + x] == id as u32 + 1 {
                    let (dx, dy) = (x as f64 - mx, y as f64 - my);
                    sxx += dx * dx;
                    syy += dy * dy;
                    sxy += dx * dy;
                    rmax = rmax.max((dx * dx + dy * dy).sqrt());
                }
            }
        }
        // a plus sign covers little of the circle it reaches, spreads equally both ways, and is solid in the middle
        let spread = c.area as f64 / (std::f64::consts::PI * (rmax + 0.5).powi(2));
        let (t, d) = (sxx + syy, ((sxx - syy).powi(2) + 4.0 * sxy * sxy).sqrt());
        let even = (t - d) / (t + d).max(1e-9);
        let (cx, cy) = (mx.round() as usize, my.round() as usize);
        let solid_middle = cy < label.len() / w && label[cy * w + cx] == id as u32 + 1;
        (0.12..=0.48).contains(&spread) && even > 0.6 && solid_middle
    };
    let mut crosses: Vec<usize> = (0..comps.len()).filter(|&i| is_cross(i, &comps[i]) && cam.is_none_or(|c| in_box(c.to_sheet(comps[i].center())))).collect();
    crosses.sort_by(|&a, &b| comps[b].area.cmp(&comps[a].area));
    let pick: Vec<usize> = crosses.iter().take(8).copied().collect();
    let dotlike: Vec<f64> = comps
        .iter()
        .enumerate()
        .filter(|(i, c)| !printed.contains(i) && !crosses.contains(i) && c.solid() && cam.is_none_or(|k| in_box(k.to_sheet(c.center()))))
        .map(|(_, c)| c.area as f64)
        .collect();
    let mut best: Option<[usize; 4]> = None;
    let mut best_score = 0.0;
    for a in 0..pick.len() {
        for b in a + 1..pick.len() {
            for c in b + 1..pick.len() {
                for d in c + 1..pick.len() {
                    let ids = [pick[a], pick[b], pick[c], pick[d]];
                    let ar = ids.map(|i| comps[i].area as f64);
                    let (lo, hi) = (ar.iter().cloned().fold(f64::MAX, f64::min), ar.iter().cloned().fold(0.0, f64::max));
                    if hi > 3.0 * lo {
                        continue;
                    }
                    // dots with specks on them can pass for crosses, and four of them then read as "mirrored" (a cross
                    // whose arm came apart: the COX, 2026-12-13). Real crosses are far bigger than the dots, so with
                    // many solid marks about their size, these are dots (the printed targets are bigger still)
                    if dotlike.iter().filter(|&&v| v > 0.5 * lo && v < 1.5 * hi).count() >= 8 {
                        continue;
                    }
                    let score = lo + ar.iter().sum::<f64>() * 0.01;
                    if score > best_score {
                        best_score = score;
                        best = Some(ids);
                    }
                }
            }
        }
    }
    let Some(ids) = best else {
        return Err(format!(
            "PiLight found only {} of the four burned crosses. If the burn is faint, burn a new sheet with a little more power.",
            crosses.len().min(3)
        ));
    };
    let cross_area = ids.iter().map(|&i| comps[i].area as f64).sum::<f64>() / 4.0;
    let cam = match cam {
        Some(c) => *c,
        None => crosses_camera(&ids.map(|i| comps[i].center()), size, layout).ok_or("The crosses are in a line: take the photo again.")?,
    };
    let mut cs: Vec<(f64, f64)> = ids.iter().map(|&i| cam.to_sheet(comps[i].center())).collect();
    let (cmx, cmy) = (cs.iter().map(|p| p.0).sum::<f64>() / 4.0, cs.iter().map(|p| p.1).sum::<f64>() / 4.0);
    // clockwise on the sheet (y down)
    cs.sort_by(|a, b| (a.1 - cmy).atan2(a.0 - cmx).total_cmp(&(b.1 - cmy).atan2(b.0 - cmx)));

    // --- the burned square: solid, smaller than a cross, about ½ × ¼ of a cell from one of them
    let (gsx, gsy) = layout.spacing();
    let want_mm = ((0.5 * gsx).powi(2) + (0.25 * gsy).powi(2)).sqrt();
    let mut marker: Option<((f64, f64), f64)> = None;
    for (i, c) in comps.iter().enumerate() {
        if ids.contains(&i) || printed.contains(&i) || !c.solid() {
            continue;
        }
        if !(0.15 * cross_area..=1.5 * cross_area).contains(&(c.area as f64)) {
            continue;
        }
        let p = cam.to_sheet(c.center());
        if !in_box(p) {
            continue;
        }
        let near = cs.iter().map(|q| dist(p, *q)).fold(f64::MAX, f64::min);
        let miss = (near - want_mm).abs();
        if miss < 0.4 * want_mm && marker.is_none_or(|m| miss < m.1) {
            marker = Some((p, miss));
        }
    }
    let Some((mk, _)) = marker else {
        return Err("PiLight found the crosses but not the small burned square near the top-left one. Take the photo again, a little closer.".into());
    };
    let tl = (0..4).min_by(|&a, &b| dist(cs[a], mk).total_cmp(&dist(cs[b], mk))).unwrap();
    let (c0, n1, opp, n2) = (cs[tl], cs[(tl + 1) % 4], cs[(tl + 2) % 4], cs[(tl + 3) % 4]);
    let along = |e: (f64, f64)| ((mk.0 - c0.0) * (e.0 - c0.0) + (mk.1 - c0.1) * (e.1 - c0.1)) / dist(c0, e).powi(2);
    if along(n2) > along(n1) {
        return Err("The burn came out mirrored. Check “Reverse direction” and “Mirror that moves X” in the Advanced settings, frame to check, then burn a new sheet.".into());
    }
    let corners = [c0, n1, opp, n2];
    let n = layout.n;
    let nominal = [layout.node(0, 0), layout.node(n - 1, 0), layout.node(n - 1, n - 1), layout.node(0, n - 1)];
    let to_nom = homography(&corners, &nominal).ok_or("The crosses are in a line: take the photo again.")?;

    // --- the dots: each grid place takes the nearest solid small patch within a third of a cell
    let cand: Vec<((f64, f64), (f64, f64), (f64, f64))> = comps
        .iter()
        .enumerate()
        .filter(|(i, c)| !ids.contains(i) && !printed.contains(i) && c.solid() && (0.015 * cross_area..=0.45 * cross_area).contains(&(c.area as f64)))
        .map(|(_, c)| {
            let sh = cam.to_sheet(c.center());
            (apply_h(&to_nom, sh), c.center(), sh)
        })
        .collect();
    let reach = 0.33 * gsx.min(gsy);
    let mut dots = Vec::new();
    let mut missing = Vec::new();
    let px_of = |i: usize| comps[ids[i]].center();
    for j in 0..n {
        for i in 0..n {
            if layout.is_corner(i, j) {
                let k = match (i == 0, j == 0) {
                    (true, true) => 0,
                    (false, true) => 1,
                    (false, false) => 2,
                    (true, false) => 3,
                };
                // the cross's pixel position: the one whose sheet point is this corner
                let id = (0..4).min_by(|&a, &b| dist(cam.to_sheet(px_of(a)), corners[k]).total_cmp(&dist(cam.to_sheet(px_of(b)), corners[k]))).unwrap();
                let p = px_of(id);
                dots.push(PhotoDot { i, j, x: p.0, y: p.1, sx: corners[k].0, sy: corners[k].1 });
                continue;
            }
            let p = layout.node(i, j);
            match cand.iter().map(|(nom, px, sh)| (dist(*nom, p), *px, *sh)).min_by(|a, b| a.0.total_cmp(&b.0)) {
                Some((d, px, sh)) if d < reach => dots.push(PhotoDot { i, j, x: px.0, y: px.1, sx: sh.0, sy: sh.1 }),
                _ => missing.push((i, j)),
            }
        }
    }
    Ok((corners, dots, missing))
}

const NO_SHEET: &str = "PiLight couldn't find the printed sheet's black targets in this photo. Get the whole sheet in the picture, flat, in even light without shadows or glare.";

/// The four points spanning the largest quadrilateral (by its area), as indices.
fn biggest_quad(p: &[(f64, f64)]) -> Option<[usize; 4]> {
    if p.len() < 4 {
        return None;
    }
    // only points on the outside can be corners: keep the hull
    let hull = hull(p);
    let h = &hull;
    let area = |a: (f64, f64), b: (f64, f64), c: (f64, f64), d: (f64, f64)| {
        0.5 * ((a.0 * b.1 - b.0 * a.1) + (b.0 * c.1 - c.0 * b.1) + (c.0 * d.1 - d.0 * c.1) + (d.0 * a.1 - a.0 * d.1)).abs()
    };
    let mut best = None;
    let mut most = 0.0;
    for a in 0..h.len() {
        for b in a + 1..h.len() {
            for c in b + 1..h.len() {
                for d in c + 1..h.len() {
                    let v = area(p[h[a]], p[h[b]], p[h[c]], p[h[d]]);
                    if v > most {
                        most = v;
                        best = Some([h[a], h[b], h[c], h[d]]);
                    }
                }
            }
        }
    }
    best
}

/// Convex hull (indices, in order round it).
fn hull(p: &[(f64, f64)]) -> Vec<usize> {
    let mut idx: Vec<usize> = (0..p.len()).collect();
    idx.sort_by(|&a, &b| p[a].0.total_cmp(&p[b].0).then(p[a].1.total_cmp(&p[b].1)));
    let cross = |o: usize, a: usize, b: usize| (p[a].0 - p[o].0) * (p[b].1 - p[o].1) - (p[a].1 - p[o].1) * (p[b].0 - p[o].0);
    let mut lower: Vec<usize> = Vec::new();
    for &i in &idx {
        while lower.len() >= 2 && cross(lower[lower.len() - 2], lower[lower.len() - 1], i) <= 0.0 {
            lower.pop();
        }
        lower.push(i);
    }
    let mut upper: Vec<usize> = Vec::new();
    for &i in idx.iter().rev() {
        while upper.len() >= 2 && cross(upper[upper.len() - 2], upper[upper.len() - 1], i) <= 0.0 {
            upper.pop();
        }
        upper.push(i);
    }
    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

/// Open a photo file's bytes (JPEG, PNG…; HEIC needs turning into JPEG first).
/// The resolution a scan says it was made at (JPEG's JFIF header or PNG's pHYs chunk), in DPI. None when it doesn't say.
pub fn image_dpi(bytes: &[u8]) -> Option<f64> {
    let u16be = |i: usize| bytes.get(i..i + 2).map(|b| u16::from_be_bytes([b[0], b[1]]) as f64);
    let u32be = |i: usize| bytes.get(i..i + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as f64);
    let dpi = if bytes.starts_with(&[0xFF, 0xD8]) && bytes.get(6..11) == Some(b"JFIF\0") {
        match bytes.get(13)? {
            1 => u16be(14)?,
            2 => u16be(14)? * 2.54,
            _ => return None,
        }
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        // chunks: length, type, data, crc
        let mut i = 8;
        loop {
            let len = u32be(i)? as usize;
            let kind = bytes.get(i + 4..i + 8)?;
            if kind == b"pHYs" && bytes.get(i + 16) == Some(&1) {
                break u32be(i + 8)? * 0.0254;
            }
            if kind == b"IDAT" || kind == b"IEND" {
                return None;
            }
            i += 12 + len;
        }
    } else {
        return None;
    };
    // 72 / 96 are what apps write when they don't know
    (dpi >= 100.0 && dpi <= 4800.0).then_some(dpi)
}

pub fn load_photo(bytes: &[u8]) -> Result<image::DynamicImage, String> {
    image::load_from_memory(bytes).map_err(|_| "PiLight can't open that photo. Use a JPEG or PNG (on an iPhone: Settings ▸ Camera ▸ Formats ▸ Most Compatible).".to_string())
}

/// A smaller JPEG of the photo for the dialog (same orientation as the reader's pixels), and its size.
pub fn preview_jpeg(img: &image::DynamicImage, max_side: u32) -> (Vec<u8>, u32, u32) {
    let small = img.thumbnail(max_side, max_side).to_rgb8();
    let (w, h) = (small.width(), small.height());
    let mut out = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 82);
    let _ = enc.encode_image(&small);
    (out, w, h)
}

// ------------------------------------------------------------------ the fit

/// One grid place after the fit: where it was asked to burn, where it landed (mm from the center).
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CalPoint {
    pub i: usize,
    pub j: usize,
    pub asked: (f64, f64),
    pub landed: (f64, f64),
}

/// For a laser whose sizes really are that far off (a JCZ laser burned 30 mm for 25, 2026-12).
const SCALE_FIRST: &str = "If it's right, do the Scale test first, then burn the dots again.";

/// Where each dot landed, mm from the crosses' middle with the top edge level, sized by the
/// ruler reading (`top`: top-left cross to top-right cross). Photos without the printed sheet also
/// need `left` (top-left cross to bottom-left cross): the crosses alone don't show the field's shape.
pub fn landed(layout: &Layout, read: &PhotoRead, top: f64, left: Option<f64>) -> Result<Vec<CalPoint>, String> {
    let c = read.corners;
    let on_sheet = dist(c[0], c[1]);
    let asked = 2.0 * layout.hx;
    // a scan's mm are real: no ruler reading, but a scan that's well off the burn's size (more than a laser is
    // ever off) has the wrong DPI
    let top = if read.scan {
        if (on_sheet / asked - 1.0).abs() > 0.05 {
            return Err(format!("At this DPI the crosses are {on_sheet:.0} mm apart, but they should be about {asked:.0} mm: check the DPI the scan was made at. {SCALE_FIRST}"));
        }
        on_sheet
    } else {
        top
    };
    if !(top > 0.0) {
        return Err("Type the top measurement first.".into());
    }
    if (top / asked - 1.0).abs() > 0.1 {
        return Err(format!("The top measurement should be close to {asked:.0} mm (the photo suggests about {on_sheet:.0} mm): check it and try again. {SCALE_FIRST}"));
    }
    let (mx, my) = (c.iter().map(|p| p.0).sum::<f64>() / 4.0, c.iter().map(|p| p.1).sum::<f64>() / 4.0);
    let (ex, ey) = ((c[1].0 - c[0].0) / on_sheet, (c[1].1 - c[0].1) / on_sheet);
    let k = top / on_sheet;
    let ky = if read.sheet {
        k
    } else {
        let left = left.filter(|v| *v > 0.0).ok_or("This photo has no printed sheet: type the left edge too.")?;
        let tall = 2.0 * layout.hy;
        if (left / tall - 1.0).abs() > 0.1 {
            return Err(format!("The left measurement should be close to {tall:.0} mm: check it and try again. {SCALE_FIRST}"));
        }
        // the crosses' height in this frame (top edge level)
        let down = |p: (f64, f64)| -(p.0 - c[0].0) * ey + (p.1 - c[0].1) * ex;
        left / down(c[3]).abs()
    };
    let place = |p: (f64, f64)| {
        let (x, y) = (p.0 - mx, p.1 - my);
        (k * (x * ex + y * ey), ky * (-x * ey + y * ex))
    };
    Ok(read.dots.iter().map(|d| CalPoint { i: d.i, j: d.j, asked: layout.node(d.i, d.j), landed: place((d.sx, d.sy)) }).collect())
}

/// A ruler's six lengths between the burned crosses, mm: the four edges and both diagonals.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RulerLengths {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
    /// top-left cross to bottom-right cross
    pub down: f64,
    /// bottom-left cross to top-right cross
    pub up: f64,
}

/// No photo: where the crosses landed from a ruler's six lengths (top edge level, mm from their middle), and every
/// grid point placed by the shape they make. Gets the scale and squareness right, not the bulge between the crosses.
pub fn ruler_points(layout: &Layout, r: &RulerLengths) -> Result<Vec<CalPoint>, String> {
    let n = layout.n - 1;
    let asked = [layout.node(0, 0), layout.node(n, 0), layout.node(n, n), layout.node(0, n)];
    let pairs = [(0, 1, r.top, "top"), (1, 2, r.right, "right"), (2, 3, r.bottom, "bottom"), (3, 0, r.left, "left"), (0, 2, r.down, "top-left to bottom-right"), (3, 1, r.up, "bottom-left to top-right")];
    for (a, b, v, name) in pairs {
        let want = dist(asked[a], asked[b]);
        if !(v > 0.0) {
            return Err(format!("Type the {name} measurement too."));
        }
        if (v / want - 1.0).abs() > 0.1 {
            return Err(format!("The {name} measurement should be close to {want:.0} mm: check it and try again. {SCALE_FIRST}"));
        }
    }
    // top-left cross at 0, top-right on the x axis: the top length and the other two crosses are unknown
    let at = |p: &[f64]| [(0.0, 0.0), (p[0], 0.0), (p[1], p[2]), (p[3], p[4])];
    let resid = |p: &[f64]| pairs.iter().map(|&(a, b, v, _)| dist(at(p)[a], at(p)[b]) - v).collect::<Vec<_>>();
    let (w, h) = (2.0 * layout.hx, 2.0 * layout.hy);
    let p = least_squares(&resid, vec![r.top, w, h, 0.0, h], 30);
    // four sides and two diagonals of a flat shape agree with each other; lengths that don't were misread
    let worst = resid(&p).iter().fold(0.0f64, |m, e| m.max(e.abs()));
    if worst > 0.5 {
        return Err(format!("These lengths don't fit together (they disagree by about {worst:.1} mm): measure again, crosses' centers to centers."));
    }
    let c = at(&p);
    let (mx, my) = (c.iter().map(|q| q.0).sum::<f64>() / 4.0, c.iter().map(|q| q.1).sum::<f64>() / 4.0);
    let landed: Vec<(f64, f64)> = c.iter().map(|q| (q.0 - mx, q.1 - my)).collect();
    let hm = homography(&asked, &landed).ok_or("These lengths don't make a field shape: measure again.")?;
    let mut pts = Vec::new();
    for j in 0..layout.n {
        for i in 0..layout.n {
            let a = layout.node(i, j);
            pts.push(CalPoint { i, j, asked: a, landed: apply_h(&hm, a) });
        }
    }
    Ok(pts)
}

/// Fit the correction to where the dots landed. Needs most of the grid.
pub fn fit(layout: &Layout, pts: &[CalPoint]) -> Result<FieldCorrection, String> {
    let need = layout.n * layout.n * 7 / 10;
    if pts.len() < need {
        return Err(format!("PiLight found only {} of the {} dots. Take the photo again, closer and in even light.", pts.len(), layout.n * layout.n));
    }
    let (hx, hy) = (layout.hx, layout.hy);
    let mut a = vec![vec![0.0; TERMS]; TERMS];
    let mut bx = vec![0.0; TERMS];
    let mut by = vec![0.0; TERMS];
    for p in pts {
        let m = mono(p.landed.0 / hx, p.landed.1 / hy);
        for r in 0..TERMS {
            for c in 0..TERMS {
                a[r][c] += m[r] * m[c];
            }
            bx[r] += m[r] * p.asked.0;
            by[r] += m[r] * p.asked.1;
        }
    }
    let px = solve(a.clone(), bx).ok_or("The dots don't fit a field shape.")?;
    let py = solve(a, by).ok_or("The dots don't fit a field shape.")?;
    let poly = |q: (f64, f64)| {
        let m = mono(q.0 / hx, q.1 / hy);
        (m.iter().zip(&px).map(|(a, b)| a * b).sum::<f64>(), m.iter().zip(&py).map(|(a, b)| a * b).sum::<f64>())
    };
    let n = layout.n;
    let mut gx = vec![f64::NAN; n * n];
    let mut gy = vec![f64::NAN; n * n];
    let mut before = Vec::new();
    let mut after = Vec::new();
    for p in pts {
        let s = poly(p.landed);
        gx[p.j * n + p.i] = p.asked.0 - s.0;
        gy[p.j * n + p.i] = p.asked.1 - s.1;
        before.push(dist(p.asked, p.landed));
        after.push(dist(p.asked, s));
    }
    let smooth = |g: &Vec<f64>| {
        let mut out = vec![0.0; n * n];
        for j in 0..n {
            for i in 0..n {
                let mut nb = Vec::new();
                for (di, dj) in [(-1i32, 0i32), (1, 0), (0, -1), (0, 1)] {
                    let (a, b) = (i as i32 + di, j as i32 + dj);
                    if a >= 0 && b >= 0 && a < n as i32 && b < n as i32 {
                        let v = g[b as usize * n + a as usize];
                        if v.is_finite() {
                            nb.push(v);
                        }
                    }
                }
                let avg = if nb.is_empty() { 0.0 } else { nb.iter().sum::<f64>() / nb.len() as f64 };
                let v = g[j * n + i];
                out[j * n + i] = if v.is_finite() { 0.5 * v + 0.5 * avg } else { avg };
            }
        }
        out
    };
    let (gx, gy) = (smooth(&gx), smooth(&gy));
    let rms = |v: &[f64]| (v.iter().map(|e| e * e).sum::<f64>() / v.len().max(1) as f64).sqrt();
    let max = |v: &[f64]| v.iter().cloned().fold(0.0, f64::max);
    let (j00, j01, j10, j11) = (px[1] / hx, px[2] / hy, py[1] / hx, py[2] / hy);
    let det = j00 * j11 - j01 * j10;
    let (i00, i10, i01, i11) = (j11 / det, -j10 / det, -j01 / det, j00 / det);
    let scale_x = (i00 * i00 + i10 * i10).sqrt();
    let scale_y = (i01 * i01 + i11 * i11).sqrt();
    Ok(FieldCorrection {
        on: true,
        hx,
        hy,
        px,
        py,
        n,
        gx,
        gy,
        date: String::new(),
        before_max_mm: max(&before),
        before_rms_mm: rms(&before),
        after_max_mm: max(&after),
        after_rms_mm: rms(&after),
        scale_x_pct: (scale_x - 1.0) * 100.0,
        scale_y_pct: (scale_y - 1.0) * 100.0,
        dots: pts.len(),
        basis: String::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A made-up laser: 2 % wide, 1.5 % short, bulging out left–right and pinched top–bottom
    /// (about 1 mm at the corners). Symmetric, so its corners stay level and centered.
    fn laser(c: (f64, f64)) -> (f64, f64) {
        (1.02 * c.0 + 4e-6 * c.0 * c.1 * c.1, 0.985 * c.1 - 3e-6 * c.1 * c.0 * c.0)
    }

    /// How the made-up phone sees the sheet: ring mm → undistorted normalized point (`g`), then the
    /// lens bends it (`k1`, the same model the reader fits) onto pixels.
    struct Phone {
        g: Homography,
        w: u32,
        h: u32,
        cam: Camera,
    }

    impl Phone {
        fn d(&self) -> f64 {
            ((self.w as f64).powi(2) + (self.h as f64).powi(2)).sqrt() / 2.0
        }
        /// pixel → ring mm (for drawing: each pixel asks what's on the sheet there)
        fn to_sheet(&self, p: (f64, f64)) -> (f64, f64) {
            self.cam.to_sheet(p)
        }
        /// ring mm → pixel (rough: for bounding boxes only; ignores the lens, plus margin)
        fn rough_px(&self, s: (f64, f64)) -> (f64, f64) {
            let q = apply_h(&self.g, s);
            (q.0 * self.d() + self.w as f64 / 2.0, q.1 * self.d() + self.h as f64 / 2.0)
        }
    }

    fn invert(h: &Homography) -> Homography {
        let [a, b, c, d, e, f, g, hh, i] = *h;
        let m = [e * i - f * hh, c * hh - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * hh - e * g, b * g - a * hh, a * e - b * d];
        m.map(|v| v / m[8])
    }

    /// The phone: ~9 px/mm, turned 12°, tilted, with barrel distortion.
    fn phone() -> Phone {
        phone_for(&Sheet::for_paper("a4"))
    }

    /// The phone over a sheet of this paper (the A4 ring at the same size in the picture as ever, bigger papers further back).
    fn phone_for(sheet: &Sheet) -> Phone {
        let (w, h) = (2400u32, 2300u32);
        let d = ((w as f64).powi(2) + (h as f64).powi(2)).sqrt() / 2.0;
        let (s, a) = (8.5 / d * 186.0 / sheet.ring, 12f64.to_radians());
        let mut g = [s * a.cos(), -s * a.sin(), 0.0, s * a.sin(), s * a.cos(), 0.0, 0.0006, -0.0004, 1.0];
        // the ring's middle in the picture's middle
        let c = apply_h(&g, (sheet.ring / 2.0, sheet.ring / 2.0));
        for k in 0..3 {
            g[k] -= c.0 * g[6 + k];
            g[3 + k] -= c.1 * g[6 + k];
        }
        let k1 = 0.04;
        let cam = Camera { cx: w as f64 / 2.0, cy: h as f64 / 2.0, d, k1, h: invert(&g) };
        Phone { g, w, h, cam }
    }

    /// Draw the printed sheet with the burn on it, the burn turned by `turn`° and shifted on the sheet.
    /// `black`: burned on black scratch paper laid in the box (light marks on dark).
    fn photo(sheet: &Sheet, layout: &Layout, cam: &Phone, mirrored: bool, turn: f64) -> image::DynamicImage {
        photo_on(sheet, layout, cam, mirrored, turn, false, true)
    }

    fn photo_on(sheet: &Sheet, layout: &Layout, cam: &Phone, mirrored: bool, turn: f64, black: bool, ring: bool) -> image::DynamicImage {
        let mut img = image::GrayImage::from_pixel(cam.w, cam.h, image::Luma([228]));
        let mid = sheet.ring / 2.0;
        if black {
            // a piece of scratch paper a little smaller than the box, laid 4° off square
            let (c4, s4) = (4f64.to_radians().cos(), 4f64.to_radians().sin());
            let half = sheet.box_half - 5.0;
            for py in 0..cam.h {
                for px in 0..cam.w {
                    let q = cam.to_sheet((px as f64 + 0.5, py as f64 + 0.5));
                    let (dx, dy) = (q.0 - mid, q.1 - mid);
                    if (dx * c4 + dy * s4).abs() <= half && (-dx * s4 + dy * c4).abs() <= half {
                        img.put_pixel(px, py, image::Luma([32]));
                    }
                }
            }
        }
        let mark: u8 = if black { 200 } else { 55 };
        type Shape = (f64, f64, f64, Box<dyn Fn(f64, f64) -> bool>, u8);
        let mut shapes: Vec<Shape> = Vec::new();
        for t in sheet.targets().into_iter().filter(|_| ring) {
            shapes.push((t.0, t.1, TARGET_R, Box::new(move |x, y| (x - t.0).powi(2) + (y - t.1).powi(2) <= TARGET_R * TARGET_R), 20));
        }
        let (ca, sa) = (turn.to_radians().cos(), turn.to_radians().sin());
        let on_sheet = move |p: (f64, f64)| {
            let p = if mirrored { (p.1, p.0) } else { p };
            let a = laser(p);
            (mid + 3.0 + a.0 * ca - a.1 * sa, mid - 2.0 + a.0 * sa + a.1 * ca)
        };
        // the burned shapes are small: drawn upright around their (moved) middles
        let n = layout.n;
        for j in 0..n {
            for i in 0..n {
                let c = on_sheet(layout.node(i, j));
                if layout.is_corner(i, j) {
                    let f = move |x: f64, y: f64| {
                        let (dx, dy) = (x - c.0, y - c.1);
                        let (u, v) = ((dx * ca + dy * sa).abs(), (-dx * sa + dy * ca).abs());
                        (u <= CROSS_ARM && v <= CROSS_BAR / 2.0) || (v <= CROSS_ARM && u <= CROSS_BAR / 2.0)
                    };
                    shapes.push((c.0, c.1, CROSS_ARM * 1.5, Box::new(f), mark));
                } else {
                    shapes.push((c.0, c.1, DOT_R, Box::new(move |x, y| (x - c.0).powi(2) + (y - c.1).powi(2) <= DOT_R * DOT_R), mark));
                }
            }
        }
        let m = on_sheet(layout.marker());
        shapes.push((m.0, m.1, SQUARE, Box::new(move |x, y| (x - m.0).abs() <= SQUARE / 2.0 && (y - m.1).abs() <= SQUARE / 2.0), mark));
        for (cx, cy, r, inside, ink) in &shapes {
            let bb = [(-r, -r), (*r, -r), (*r, *r), (-r, *r)].map(|(a, b)| cam.rough_px((cx + a, cy + b)));
            let pad = 90.0;
            let (x0, x1) = (bb.iter().map(|p| p.0).fold(f64::MAX, f64::min) - pad, bb.iter().map(|p| p.0).fold(f64::MIN, f64::max) + pad);
            let (y0, y1) = (bb.iter().map(|p| p.1).fold(f64::MAX, f64::min) - pad, bb.iter().map(|p| p.1).fold(f64::MIN, f64::max) + pad);
            for py in (y0.max(0.0) as u32)..(y1.min(cam.h as f64 - 1.0).max(0.0) as u32) {
                for px in (x0.max(0.0) as u32)..(x1.min(cam.w as f64 - 1.0).max(0.0) as u32) {
                    let mut hits = 0;
                    for sy in 0..3 {
                        for sx in 0..3 {
                            let q = cam.to_sheet((px as f64 + (sx as f64 + 0.5) / 3.0, py as f64 + (sy as f64 + 0.5) / 3.0));
                            if inside(q.0, q.1) {
                                hits += 1;
                            }
                        }
                    }
                    if hits > 0 {
                        let old = img.get_pixel(px, py).0[0] as f64;
                        let v = old + (*ink as f64 - old) * hits as f64 / 9.0;
                        img.put_pixel(px, py, image::Luma([v.round() as u8]));
                    }
                }
            }
        }
        image::DynamicImage::ImageLuma8(img)
    }

    fn setup() -> (Sheet, Layout) {
        let sheet = Sheet::for_paper("a4");
        (sheet, Layout::on_sheet(140.0, 140.0, &sheet))
    }

    #[test]
    fn fits_from_a_ruler() {
        let layout = Layout::on_sheet(110.0, 110.0, &Sheet::for_paper("a4"));
        let n = layout.n - 1;
        let c = [layout.node(0, 0), layout.node(n, 0), layout.node(n, n), layout.node(0, n)].map(laser);
        let r = RulerLengths { top: dist(c[0], c[1]), right: dist(c[1], c[2]), bottom: dist(c[2], c[3]), left: dist(c[3], c[0]), down: dist(c[0], c[2]), up: dist(c[3], c[1]) };
        let pts = ruler_points(&layout, &r).unwrap();
        assert_eq!(pts.len(), layout.n * layout.n);
        let fc = fit(&layout, &pts).unwrap();
        // the scale the crosses show (this laser also bulges between them, which a ruler can't see)
        let (sx, sy) = ((r.top + r.bottom) / 4.0 / layout.hx - 1.0, (r.left + r.right) / 4.0 / layout.hy - 1.0);
        assert!((fc.scale_x_pct - 100.0 * sx).abs() < 0.15, "{} {}", fc.scale_x_pct, 100.0 * sx);
        assert!((fc.scale_y_pct - 100.0 * sy).abs() < 0.15, "{} {}", fc.scale_y_pct, 100.0 * sy);
        assert!(fc.scale_x_pct > 1.5 && fc.scale_y_pct < -1.0);
        assert!(fc.after_max_mm < 0.1 && fc.before_max_mm > 0.5, "{} {}", fc.before_max_mm, fc.after_max_mm);
        // a misread length
        let e = ruler_points(&layout, &RulerLengths { down: r.down + 3.0, ..r }).unwrap_err();
        assert!(e.contains("don't fit together"), "{e}");
        let e = ruler_points(&layout, &RulerLengths { left: 0.0, ..r }).unwrap_err();
        assert!(e.contains("left"), "{e}");
        let e = ruler_points(&layout, &RulerLengths { top: r.top * 1.2, ..r }).unwrap_err();
        assert!(e.contains("top measurement should be close"), "{e}");
    }

    #[test]
    fn homography_round_trip() {
        let src = [(0.0, 0.0), (10.0, 0.0), (10.0, 5.0), (0.0, 5.0)];
        let dst = [(3.0, 4.0), (40.0, 6.0), (38.0, 30.0), (1.0, 25.0)];
        let h = homography(&src, &dst).unwrap();
        for (s, d) in src.iter().zip(&dst) {
            assert!(dist(apply_h(&h, *s), *d) < 1e-6);
        }
    }

    #[test]
    fn sheet_and_layout() {
        let (sheet, l) = setup();
        assert_eq!((sheet.ring, sheet.per_side), (186.0, 13));
        assert_eq!(sheet.targets().len(), 48);
        assert_eq!(l.n, 9);
        assert_eq!(l.node(0, 0), (-63.0, -63.0));
        assert!(!l.short_of(140.0, 140.0));
        // a 200 mm lens is bigger than A4's box
        assert!(Layout::on_sheet(200.0, 200.0, &sheet).short_of(200.0, 200.0));
        assert!(!Layout::on_sheet(200.0, 200.0, &Sheet::for_paper("a3")).short_of(200.0, 200.0));
        for p in &l.paths() {
            for q in &p.pts {
                assert!(q.x > 0.0 && q.x < 140.0 && q.y > 0.0 && q.y < 140.0);
            }
        }
        let pdf = sheet_pdf(&sheet, "a4");
        let doc = lopdf::Document::load_mem(&pdf).expect("a readable PDF");
        assert_eq!(doc.get_pages().len(), 1);
    }

    #[test]
    fn the_sheets_picture_is_the_sheet() {
        for paper in PAPERS {
            let sheet = Sheet::for_paper(paper);
            let png = sheet_png(&sheet).unwrap();
            let img = image::load_from_memory(&png).expect("a readable PNG");
            assert_eq!(paper_in_photo(&img, &PAPERS), Some(paper));
            assert!((img.width() as f64 * 25.4 / 300.0 - sheet.paper_w).abs() < 0.1);
            let dpi = image_dpi(&png).expect("says its resolution");
            assert!((dpi - 300.0).abs() < 0.1, "{dpi}");
        }
    }

    #[test]
    fn reads_a_photo_and_corrects_the_field() {
        let (sheet, layout) = setup();
        let cam = phone();
        let img = photo(&sheet, &layout, &cam, false, 7.0);
        let read = read_photo(&img, &sheet, &layout).expect("photo read");
        assert!(read.missing.is_empty(), "missing {:?}", read.missing);
        assert!(read.camera_rms_mm < 0.05, "camera {}", read.camera_rms_mm);
        let n = layout.n;
        let top = dist(laser(layout.node(0, 0)), laser(layout.node(n - 1, 0)));
        let pts = landed(&layout, &read, top, None).unwrap();
        for p in &pts {
            let want = laser(p.asked);
            assert!(dist(p.landed, want) < 0.06, "dot {},{}: {:?} vs {:?}", p.i, p.j, p.landed, want);
        }
        let corr = fit(&layout, &pts).unwrap();
        assert!(corr.before_max_mm > 1.5, "{}", corr.before_max_mm);
        assert!((corr.scale_x_pct - 2.0).abs() < 0.3 && (corr.scale_y_pct + 1.5).abs() < 0.3, "{} {}", corr.scale_x_pct, corr.scale_y_pct);
        let mut worst: f64 = 0.0;
        for k in 0..=24 {
            for m in 0..=24 {
                let want = (-60.0 + 5.0 * k as f64, -60.0 + 5.0 * m as f64);
                worst = worst.max(dist(laser(corr.apply(want.0, want.1)), want));
            }
        }
        assert!(worst < 0.08, "worst {worst}");
        // one an older PiLight had switched off is used too
        let off = FieldCorrection { on: false, ..corr.clone() };
        assert_eq!(off.apply(10.0, -20.0), corr.apply(10.0, -20.0));
        // a ruler reading far from what was asked is questioned
        assert!(landed(&layout, &read, 100.0, None).is_err());
    }

    #[test]
    fn any_way_round() {
        let (sheet, layout) = setup();
        for turn in [15.0, 90.0, -170.0] {
            let read = read_photo(&photo(&sheet, &layout, &phone(), false, turn), &sheet, &layout).unwrap_or_else(|e| panic!("{turn}°: {e}"));
            assert!(read.missing.is_empty(), "{turn}°: missing {:?}", read.missing);
            let n = layout.n;
            let top = dist(laser(layout.node(0, 0)), laser(layout.node(n - 1, 0)));
            for p in landed(&layout, &read, top, None).unwrap() {
                assert!(dist(p.landed, laser(p.asked)) < 0.06, "{turn}°: dot {},{}", p.i, p.j);
            }
        }
    }

    /// The COX on black card, 2026-12-13: an arm of one cross came apart, and four dots with specks on them passed for
    /// the crosses, so a good burn was called mirrored.
    #[test]
    fn a_cross_whose_arm_came_apart() {
        let (sheet, layout) = setup();
        let cam = phone();
        let mut img = photo_on(&sheet, &layout, &cam, false, 0.0, true, false).to_luma8();
        let mid = sheet.ring / 2.0;
        let n = layout.n - 1;
        // where `photo_on` draws a grid place (turn 0)
        let at = |i: usize, j: usize| {
            let a = laser(layout.node(i, j));
            (mid + 3.0 + a.0, mid - 2.0 + a.1)
        };
        let (br, specks) = (at(n, n), [at(2, 3), at(5, 2), at(3, 6), at(6, 5)]);
        for py in 0..cam.h {
            for px in 0..cam.w {
                let q = cam.to_sheet((px as f64 + 0.5, py as f64 + 0.5));
                // a thin cut across the lower arm, just under the middle
                if (q.0 - br.0).abs() < CROSS_BAR && (q.1 - br.1 - CROSS_BAR * 0.9).abs() < 0.12 {
                    img.put_pixel(px, py, image::Luma([32]));
                }
                // dots with whiskers: small crosses to the reader
                for s in specks {
                    let (dx, dy) = ((q.0 - s.0).abs(), (q.1 - s.1).abs());
                    if (dx < 0.25 && dy < DOT_R * 1.7) || (dy < 0.25 && dx < DOT_R * 1.7) {
                        img.put_pixel(px, py, image::Luma([200]));
                    }
                }
            }
        }
        let read = read_photo(&image::DynamicImage::ImageLuma8(img), &sheet, &layout).unwrap_or_else(|e| panic!("{e}"));
        assert!(read.missing.is_empty(), "missing {:?}", read.missing);
    }

    #[test]
    fn black_scratch_paper() {
        let (sheet, layout) = setup();
        let read = read_photo(&photo_on(&sheet, &layout, &phone(), false, 7.0, true, true), &sheet, &layout).expect("photo read");
        assert!(read.missing.is_empty(), "missing {:?}", read.missing);
        let n = layout.n;
        let top = dist(laser(layout.node(0, 0)), laser(layout.node(n - 1, 0)));
        for p in landed(&layout, &read, top, None).unwrap() {
            assert!(dist(p.landed, laser(p.asked)) < 0.06, "dot {},{}: {:?} vs {:?}", p.i, p.j, p.landed, laser(p.asked));
        }
        let e = read_photo(&photo_on(&sheet, &layout, &phone(), true, 0.0, true, true), &sheet, &layout).unwrap_err();
        assert!(e.contains("mirrored"), "{e}");
    }

    #[test]
    fn no_printed_sheet() {
        // black scratch paper on its own: straightened by the crosses, needs the left edge too
        let (sheet, layout) = setup();
        let read = read_photo(&photo_on(&sheet, &layout, &phone(), false, 7.0, true, false), &sheet, &layout).expect("photo read");
        assert!(!read.sheet);
        assert!(read.missing.is_empty(), "missing {:?}", read.missing);
        let n = layout.n;
        let top = dist(laser(layout.node(0, 0)), laser(layout.node(n - 1, 0)));
        let left = dist(laser(layout.node(0, 0)), laser(layout.node(0, n - 1)));
        assert!(landed(&layout, &read, top, None).is_err());
        let pts = landed(&layout, &read, top, Some(left)).unwrap();
        // the corners are where the ruler says; between them the phone's tilt and lens remain (here up to a few mm)
        for k in [0, n - 1] {
            let p = pts.iter().find(|p| p.i == k && p.j == 0).unwrap();
            assert!(dist(p.landed, laser(p.asked)) < 0.05, "corner {k}: {:?} vs {:?}", p.landed, laser(p.asked));
        }
        assert!(fit(&layout, &pts).is_ok());
    }

    #[test]
    fn reads_a_scans_dpi() {
        let mut jpg = vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 16];
        jpg.extend_from_slice(b"JFIF\0\x01\x01\x01\x02\x58\x02\x58\0\0");
        assert_eq!(image_dpi(&jpg), Some(600.0));
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.extend_from_slice(&[0, 0, 0, 13]);
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&[0; 13 + 4]);
        png.extend_from_slice(&[0, 0, 0, 9]);
        png.extend_from_slice(b"pHYs");
        png.extend_from_slice(&11811u32.to_be_bytes());
        png.extend_from_slice(&11811u32.to_be_bytes());
        png.extend_from_slice(&[1, 0, 0, 0, 0]);
        assert!((image_dpi(&png).unwrap() - 300.0).abs() < 0.1);
        jpg[13] = 0;
        assert_eq!(image_dpi(&jpg), None);
        assert_eq!(image_dpi(b"nothing"), None);
    }

    /// A flatbed scanner at `dpi`, the sheet laid `turn`° off square: pixels are mm, no tilt, no lens.
    fn scanner(sheet: &Sheet, dpi: f64, turn: f64) -> Phone {
        let side = sheet.ring + 30.0;
        let (w, h) = ((side * dpi / 25.4) as u32, (side * dpi / 25.4) as u32);
        let d = ((w as f64).powi(2) + (h as f64).powi(2)).sqrt() / 2.0;
        let (m, a, mid) = (d * 25.4 / dpi, turn.to_radians(), sheet.ring / 2.0);
        // normalized picture point → ring mm, and back
        let h_ = [m * a.cos(), -m * a.sin(), mid, m * a.sin(), m * a.cos(), mid, 0.0, 0.0, 1.0];
        let cam = Camera { cx: w as f64 / 2.0, cy: h as f64 / 2.0, d, k1: 0.0, h: h_ };
        Phone { g: invert(&h_), w, h, cam }
    }

    #[test]
    fn reads_a_scan_with_no_ruler() {
        let (sheet, layout) = setup();
        for (ring, black) in [(true, false), (false, false), (true, true)] {
            let img = photo_on(&sheet, &layout, &scanner(&sheet, 300.0, 5.0), false, 7.0, black, ring);
            let read = read_scan(&img, &layout, 300.0).expect("scan read");
            assert!(read.scan && read.sheet && read.missing.is_empty(), "ring {ring} black {black}: missing {:?}", read.missing);
            // no ruler: the top reading is ignored
            let pts = landed(&layout, &read, 0.0, None).unwrap();
            for p in &pts {
                let want = laser(p.asked);
                assert!(dist(p.landed, want) < 0.1, "dot {},{}: {:?} vs {:?}", p.i, p.j, p.landed, want);
            }
            let corr = fit(&layout, &pts).unwrap();
            assert!((corr.scale_x_pct - 2.0).abs() < 0.3 && (corr.scale_y_pct + 1.5).abs() < 0.3, "{} {}", corr.scale_x_pct, corr.scale_y_pct);
        }
        // the wrong DPI: the crosses come out the wrong distance apart
        let img = photo_on(&sheet, &layout, &scanner(&sheet, 300.0, 0.0), false, 0.0, false, true);
        let read = read_scan(&img, &layout, 330.0).expect("scan read");
        assert!(landed(&layout, &read, 0.0, None).unwrap_err().contains("DPI"));
        assert!(read_scan(&img, &layout, 1200.0).unwrap_err().contains("smaller than the burn"));
    }

    #[test]
    fn finds_the_paper_the_sheet_was_printed_on() {
        for paper in PAPERS {
            let sheet = Sheet::for_paper(paper);
            let layout = Layout::on_sheet(110.0, 110.0, &sheet);
            let img = photo(&sheet, &layout, &phone_for(&sheet), false, 7.0);
            let others: Vec<&str> = PAPERS.iter().copied().filter(|p| *p != paper).collect();
            assert_eq!(paper_in_photo(&img, &others), None, "{paper} passed for another size");
            assert_eq!(paper_in_photo(&img, &PAPERS), Some(paper), "{paper} not found");
            // read with another paper chosen, it's not taken for a sheet
            let wrong = Sheet::for_paper(others[0]);
            assert!(read_photo(&img, &wrong, &Layout::on_sheet(110.0, 110.0, &wrong)).map_or(true, |r| !r.sheet));
        }
    }

    #[test]
    fn notices_a_mirrored_burn() {
        let (sheet, layout) = setup();
        let e = read_photo(&photo(&sheet, &layout, &phone(), true, 0.0), &sheet, &layout).unwrap_err();
        assert!(e.contains("mirrored"), "{e}");
    }

    /// A made-up phone photo (or scan) for trying the dialog without a laser (A4 sheet; `PILIGHT_CAL_FIELD` = the laser's
    /// lens field in mm, 140 if not set):
    /// `PILIGHT_CAL_SAMPLE=/path/sample.png cargo test --release -p pilight-core write_sample_photo -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn write_sample_photo() {
        let out = std::env::var("PILIGHT_CAL_SAMPLE").expect("PILIGHT_CAL_SAMPLE=<file.png>");
        let field = std::env::var("PILIGHT_CAL_FIELD").ok().and_then(|f| f.parse().ok()).unwrap_or(140.0);
        let sheet = Sheet::for_paper("a4");
        let layout = Layout::on_sheet(field, field, &sheet);
        // `PILIGHT_CAL_SCAN_DPI`: a flatbed scan at that resolution instead (the PNG doesn't say its DPI)
        if let Some(dpi) = std::env::var("PILIGHT_CAL_SCAN_DPI").ok().and_then(|d| d.parse::<f64>().ok()) {
            let img = photo_on(&sheet, &layout, &scanner(&sheet, dpi, 3.0), false, 7.0, false, true);
            img.save(&out).unwrap();
            let r = read_scan(&img, &layout, dpi).unwrap();
            assert!(r.scan && r.missing.is_empty());
            return;
        }
        let img = photo(&sheet, &layout, &phone(), false, 7.0);
        img.save(&out).unwrap();
        let r = read_photo(&img, &sheet, &layout).unwrap();
        assert!(r.sheet && r.missing.is_empty());
        let n = layout.n;
        println!("Top {:.2} mm", dist(laser(layout.node(0, 0)), laser(layout.node(n - 1, 0))));
    }
}
