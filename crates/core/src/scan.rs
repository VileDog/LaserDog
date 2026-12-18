//! Pictures: the rows they're scanned in, and their moves, made a few rows at a time.

use std::sync::Arc;

use crate::dither::dither;
use crate::geom::{rotate, BBox};
use crate::model::{Dither, ImageItem, Layer, Path, Pt};
use crate::plan::{mask_row, row_segments, Builder, Mv, CURVE_TOL, MAX_RASTER_PIXELS};
use crate::raster::{resample, Adjust, ImageStore};

/// What a picture keeps from one pass of its layer to the next, so a coin's hundreds of passes don't each prepare it
/// again (2026-12-16: that was most of a coin job's time).
#[derive(Clone)]
pub(crate) enum Kept {
    Nothing,
    /// the picture at the line interval, not turned yet: each pass scans at its own angle
    Picture(Arc<Vec<f32>>),
    /// what burns, before relief slicing: every pass scans at the same angle
    Burn(Arc<Vec<f32>>),
}

impl Kept {
    fn len(&self) -> usize {
        match self {
            Kept::Nothing => 0,
            Kept::Picture(v) | Kept::Burn(v) => v.len(),
        }
    }
}

/// The rows a picture is scanned in, on the machine's scan axes. Unrotated pictures map 1:1; rotated / mirrored ones are
/// resampled in their own frame first (`lc` × `lr`), then bilinearly sampled onto horizontal scan lines over their
/// bounding box (white outside the picture).
struct Grid<'a> {
    im: &'a ImageItem,
    lc: usize,
    lr: usize,
    cols: usize,
    rows: usize,
    x0: f64,
    y0: f64,
    px_w: f64,
    px_h: f64,
    plain: bool,
}

impl<'a> Grid<'a> {
    fn new(im: &'a ImageItem, iv: f64) -> Result<Self, String> {
        let too_big = |c: usize, r: usize| format!("'{}' is {c}×{r} dots at this interval — increase the line interval", im.name);
        let lc = ((im.w / iv).round() as usize).max(1);
        let lr = ((im.h / iv).round() as usize).max(1);
        if lc * lr > MAX_RASTER_PIXELS {
            return Err(too_big(lc, lr));
        }
        let rot = im.rotation.rem_euclid(360.0);
        if (rot < 1e-9 || (360.0 - rot) < 1e-9) && !im.flip_x && !im.flip_y {
            return Ok(Grid { im, lc, lr, cols: lc, rows: lr, x0: im.x, y0: im.y, px_w: im.w / lc as f64, px_h: im.h / lr as f64, plain: true });
        }
        let (s, c) = im.rotation.to_radians().sin_cos();
        let (cx, cy) = (im.x + im.w / 2.0, im.y + im.h / 2.0);
        let (hw, hh) = (im.w / 2.0, im.h / 2.0);
        // rotated corners → bounding box
        let mut bb = BBox::empty();
        for (lx, ly) in [(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)] {
            bb.add(Pt::new(cx + lx * c - ly * s, cy + lx * s + ly * c));
        }
        let cols = (((bb.max_x - bb.min_x) / iv).ceil() as usize).max(1);
        let rows = (((bb.max_y - bb.min_y) / iv).ceil() as usize).max(1);
        if cols * rows > MAX_RASTER_PIXELS {
            return Err(too_big(cols, rows));
        }
        Ok(Grid { im, lc, lr, cols, rows, x0: bb.min_x, y0: bb.min_y, px_w: iv, px_h: iv, plain: false })
    }

    /// Scan line `r` of `local` (the picture at the line interval, `lc` × `lr`), in gray.
    fn gray_row(&self, local: &[f32], r: usize, out: &mut [f32]) {
        let (lc, lr, im) = (self.lc, self.lr, self.im);
        if self.plain {
            out.copy_from_slice(&local[r * lc..(r + 1) * lc]);
            return;
        }
        let (s, c) = im.rotation.to_radians().sin_cos();
        let (cx, cy) = (im.x + im.w / 2.0, im.y + im.h / 2.0);
        let (hw, hh) = (im.w / 2.0, im.h / 2.0);
        let (sx, sy) = (lc as f64 / im.w, lr as f64 / im.h);
        let wy = self.y0 + (r as f64 + 0.5) * self.px_h - cy;
        for (col, o) in out.iter_mut().enumerate() {
            let wx = self.x0 + (col as f64 + 0.5) * self.px_w - cx;
            // world → image frame (inverse rotation), then mirror
            let mut u = wx * c + wy * s;
            let mut v = -wx * s + wy * c;
            if im.flip_x {
                u = -u;
            }
            if im.flip_y {
                v = -v;
            }
            if u.abs() > hw || v.abs() > hh {
                *o = 1.0;
                continue;
            }
            let gx = ((u + hw) * sx - 0.5).clamp(0.0, (lc - 1) as f64);
            let gy = ((v + hh) * sy - 0.5).clamp(0.0, (lr - 1) as f64);
            let (x0i, y0i) = (gx.floor() as usize, gy.floor() as usize);
            let (x1i, y1i) = ((x0i + 1).min(lc - 1), (y0i + 1).min(lr - 1));
            let (fx, fy) = ((gx - x0i as f64) as f32, (gy - y0i as f64) as f32);
            let at = |x: usize, y: usize| local[y * lc + x];
            let top = at(x0i, y0i) * (1.0 - fx) + at(x1i, y0i) * fx;
            let bot = at(x0i, y1i) * (1.0 - fx) + at(x1i, y1i) * fx;
            *o = top * (1.0 - fy) + bot * fy;
        }
    }

    /// The whole picture as it burns on this grid, before relief slicing and the mask: for dithers and sharpening that
    /// look at neighboring rows, and to keep when every pass is the same.
    fn burn(&self, local: &[f32], layer: &Layer, iv: f64) -> Vec<f32> {
        let mut gray = vec![1.0f32; self.cols * self.rows];
        let each = self.cols * lines_at_once(self.cols, self.rows);
        let parts: Vec<std::sync::Mutex<&mut [f32]>> = gray.chunks_mut(each).map(std::sync::Mutex::new).collect();
        crate::nest::in_parallel(parts.len(), |i| {
            let mut part = parts[i].lock().unwrap();
            for (k, row) in part.chunks_mut(self.cols).enumerate() {
                self.gray_row(local, i * each / self.cols + k, row);
            }
            Some(())
        });
        drop(parts);
        // sharpen on the grid the laser will actually scan
        let im = self.im;
        let gray = if im.sharpen > 0.0 {
            crate::raster::unsharp(&gray, self.cols, self.rows, im.sharpen_radius.max(0.01) / iv, im.sharpen)
        } else {
            gray
        };
        // dither on the final (possibly rotated) grid, so patterns stay crisp at any angle
        if layer.dither == Dither::Halftone {
            crate::dither::halftone(&gray, self.cols, self.rows, layer.halftone_cell / iv, layer.halftone_angle)
        } else {
            dither(&gray, self.cols, self.rows, layer.dither)
        }
    }
}

/// How many scan lines one core takes at a time: small enough to share the work evenly, and a small picture in one go.
fn lines_at_once(cols: usize, rows: usize) -> usize {
    (rows / 100).max(60_000 / cols.max(1)).max(1)
}

/// One pass of a picture: its moves are made from the prepared picture each time they're read (`run`), a few rows at a
/// time, so a relief of hundreds of slices is never all in memory.
#[derive(Clone)]
pub(crate) struct PictureScan {
    /// the picture as scanned: turned back by the scan angle
    im: ImageItem,
    layer: Layer,
    /// shared by all the passes that use it
    src: Kept,
    /// (this pass, passes), used by relief slices
    slice: (usize, usize),
    /// the point the scan is turned about and by how many degrees; none when the rows lie flat
    turn: Option<(Pt, f64)>,
    /// where the beam is before this pass, whether the section has moved to its start yet, and the travel speed
    from: (Pt, bool, f64),
}

fn turned(p: Pt, c: Pt, deg: f64) -> Pt {
    let q = rotate(Pt::new(p.x - c.x, p.y - c.y), deg);
    Pt::new(q.x + c.x, q.y + c.y)
}

/// Each row burns by itself, whatever the rows next to it hold: no need for the whole turned picture at once.
fn by_row(im: &ImageItem, layer: &Layer) -> bool {
    im.sharpen <= 0.0 && matches!(layer.dither, Dither::Slices | Dither::Grayscale | Dither::Threshold)
}

fn interval(layer: &Layer) -> f64 {
    layer.interval.max(0.01)
}

impl PictureScan {
    /// A picture scanned at `angle` degrees: turned back about its center by the angle, scanned in rows as usual, and
    /// the moves turned forward again (the same way round as fill scan lines). `kept`: what the pass before left, and
    /// what this one leaves for the next.
    pub fn new(im: &ImageItem, layer: &Layer, images: &ImageStore, slice: (usize, usize), angle: f64, from: (Pt, bool, f64), kept: &mut Kept) -> Result<Self, String> {
        let angle = angle.rem_euclid(360.0);
        let (im, turn) = if angle.abs() < 1e-9 || (360.0 - angle).abs() < 1e-9 {
            (im.clone(), None)
        } else {
            let c = Pt::new(im.x + im.w / 2.0, im.y + im.h / 2.0);
            let mask = im
                .mask
                .iter()
                .map(|p| {
                    let r = p.resolved(CURVE_TOL);
                    Path { pts: r.pts.iter().map(|q| turned(*q, c, -angle)).collect(), closed: r.closed, nodes: None }
                })
                .collect();
            (ImageItem { rotation: im.rotation - angle, mask, ..im.clone() }, Some((c, angle)))
        };
        let img = images.get(&im.image_id).ok_or_else(|| format!("image '{}' is not loaded", im.name))?;
        let iv = interval(layer);
        let grid = Grid::new(&im, iv)?;
        let (last, same_angle) = (slice.0 + 1 >= slice.1, layer.angle_step == 0.0);
        let src = match std::mem::replace(kept, Kept::Nothing) {
            Kept::Nothing => Kept::Picture(Arc::new(resample(img, grid.lc, grid.lr, &Adjust::of(&im)))),
            k => k,
        };
        let src = match src {
            Kept::Picture(local) if same_angle && !(by_row(&im, layer) && last) => Kept::Burn(Arc::new(grid.burn(&local, layer, iv))),
            k => k,
        };
        if !last {
            *kept = src.clone();
        }
        Ok(PictureScan { im, layer: layer.clone(), src, slice, turn, from })
    }

    /// Dots of prepared picture it holds (the passes that share it count it once each).
    pub fn holds(&self) -> usize {
        self.src.len()
    }

    pub fn run(&self) -> ScanRun<'_> {
        ScanRun::new(self)
    }
}

/// A pass being read: `more` makes the next rows' moves, `moves` holds them.
pub(crate) struct ScanRun<'a> {
    scan: &'a PictureScan,
    grid: Grid<'a>,
    /// the whole pass as it burns, for dithers that look at neighboring rows when every pass has its own angle
    whole: Option<Vec<f32>>,
    /// nothing burns outside the shape (applied after dithering, so its edge stays crisp)
    mask: Vec<Vec<Pt>>,
    row: usize,
    flip: bool,
    b: Builder,
}

/// Dots prepared at a time: enough to keep all the cores busy, few enough to take little memory.
const DOTS_AT_ONCE: usize = 4_000_000;

impl<'a> ScanRun<'a> {
    fn new(scan: &'a PictureScan) -> Self {
        let iv = interval(&scan.layer);
        let grid = Grid::new(&scan.im, iv).expect("checked when the pass was planned");
        let whole = match &scan.src {
            Kept::Picture(local) if !by_row(&scan.im, &scan.layer) => Some(grid.burn(local, &scan.layer, iv)),
            _ => None,
        };
        let mask = scan.im.mask.iter().filter(|p| p.closed && p.pts.len() >= 3).map(|p| p.resolved(CURVE_TOL).pts).collect();
        let (at, placed, rapid_feed) = scan.from;
        let pos = scan.turn.map_or(at, |(c, deg)| turned(at, c, -deg));
        ScanRun { scan, grid, whole, mask, row: 0, flip: false, b: Builder::at(pos, placed, rapid_feed) }
    }

    pub fn moves(&self) -> &[Mv] {
        &self.b.moves
    }

    /// The next rows' moves (maybe none, if nothing burns there); false when the pass is done.
    pub fn more(&mut self) -> bool {
        self.b.moves.clear();
        let Grid { cols, rows, x0, y0, px_w, px_h, .. } = self.grid;
        if self.row >= rows {
            return false;
        }
        let (layer, slice, grid, whole, mask, src) = (&self.scan.layer, self.scan.slice, &self.grid, &self.whole, &self.mask, &self.scan.src);
        let (pmin, pmax) = (layer.power_min / 100.0, layer.power_max / 100.0);
        let gs = layer.dither == Dither::Grayscale;
        let pw = |v: f32| -> f64 {
            let v = v as f64;
            let p = if gs {
                if v < 0.004 { 0.0 } else { pmin + v * (pmax - pmin) }
            } else {
                v * pmax
            };
            (p * 255.0).round() / 255.0
        };
        let x_at = |c: usize| x0 + c as f64 * px_w;
        let feed = layer.speed * 60.0;
        let ov = layer.overscan.max(0.0);
        let near = (2.0 * ov + 4.0 * px_h).max(5.0);
        let dot = if gs { 0.0 } else { layer.dot_width.max(0.0) };
        let row_burns = |r: usize, gray: &mut [f32]| {
            let cells = r * cols..(r + 1) * cols;
            let mut row = match (whole, src) {
                (Some(w), _) => w[cells].to_vec(),
                (None, Kept::Burn(w)) => w[cells].to_vec(),
                (None, Kept::Picture(local)) => {
                    grid.gray_row(local, r, gray);
                    dither(gray, cols, 1, layer.dither)
                }
                (None, Kept::Nothing) => unreachable!("the picture was prepared when the pass was planned"),
            };
            if layer.dither == Dither::Slices {
                row = crate::dither::slice(&row, slice.0, slice.1);
            }
            if !mask.is_empty() {
                mask_row(&mut row, y0 + (r as f64 + 0.5) * px_h, x0, px_w, mask);
            }
            row_segments(&row, &pw, &x_at, dot)
        };
        // these rows are worked out on all the cores, then turned into moves in order
        let from = self.row;
        let to = (from + (DOTS_AT_ONCE / cols.max(1)).max(1)).min(rows);
        let at_once = lines_at_once(cols, rows).min((to - from).div_ceil(16)).max(60_000 / cols.max(1)).max(1);
        let burns = crate::nest::in_parallel((to - from).div_ceil(at_once), |i| {
            let mut gray = vec![1.0f32; cols];
            let first = from + i * at_once;
            Some((first..(first + at_once).min(to)).map(|r| (r, row_burns(r, &mut gray))).filter(|(_, s)| !s.is_empty()).collect::<Vec<_>>())
        });
        self.row = to;
        let b = &mut self.b;
        for (r, segs) in burns.into_iter().flatten().flatten() {
            let y = y0 + (r as f64 + 0.5) * px_h;
            let (start, end) = (segs[0].0, segs[segs.len() - 1].1);
            let rev = layer.bidir && self.flip;
            if !rev {
                b.travel(Pt::new(start - ov, y), feed, near);
                for &(a, z, p) in &segs {
                    b.cut(Pt::new(a, y), 0.0, feed);
                    b.cut(Pt::new(z, y), p, feed);
                }
                b.cut(Pt::new(end + ov, y), 0.0, feed);
            } else {
                b.travel(Pt::new(end + ov, y), feed, near);
                for &(a, z, p) in segs.iter().rev() {
                    b.cut(Pt::new(z, y), 0.0, feed);
                    b.cut(Pt::new(a, y), p, feed);
                }
                b.cut(Pt::new(start - ov, y), 0.0, feed);
            }
            self.flip = !self.flip;
        }
        if let Some((c, deg)) = self.scan.turn {
            for mv in &mut b.moves {
                let p = turned(Pt::new(mv.x, mv.y), c, deg);
                (mv.x, mv.y) = (p.x, p.y);
            }
        }
        true
    }
}

