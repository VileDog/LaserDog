//! Nesting: pack parts by their real outlines into the smallest rectangle.
//!
//! Each part is rasterized (conservatively: every cell its outline touches is
//! taken, and holes are filled so nothing is placed inside a part) at the angles
//! the packing style allows. A layout drops the parts one by one into a strip of
//! some width, each at the angle and spot that keeps its bottom edge highest (then
//! furthest left). Many layouts are tried (strip widths, orders, sets of angles);
//! the one whose rectangle has the smallest area wins, the squarer one when two
//! are as good. The grid leaves more room than asked, so the best few layouts are then
//! closed up with the real outlines (`close_up`): the gap is exactly the margin.
//! When not all parts fit, what sticks out then is taken off, and the room that's left is filled with the parts left
//! over, as long as any goes in (`top_up`).
//! Nothing is random: the same parts always pack the same way.
//!
//! The grid is kept as bits, so a part is tried at 64 places across at a time, and a
//! layout is given up as soon as it can't win. `examples/nest_bench.rs` times it and
//! shows whether a change still packs the same.

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

use serde::{Deserialize, Serialize};

use crate::model::{Path, Pt};

/// Which way parts may be turned.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum PackStyle {
    /// any angle: along each part's own tightest box, and every 15° from there
    #[default]
    Any,
    /// 0, 90, 180 and 270°
    Right,
    /// as they are
    Keep,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NestOptions {
    /// the room there is (the work area), mm; the packed rectangle is never bigger
    pub area_w: f64,
    pub area_h: f64,
    /// the least distance between any two parts' outlines, mm (0 = touching)
    pub margin: f64,
    pub style: PackStyle,
    /// the parts with no room here go onto further pages: use as much of this one as possible (or else, get as many
    /// parts in as possible)
    pub fill: bool,
}

impl Default for NestOptions {
    fn default() -> Self {
        Self { area_w: 400.0, area_h: 400.0, margin: 2.0, style: PackStyle::Any, fill: false }
    }
}

/// Rotate the part by `rotation` degrees about its bounding-box center, then move it by (dx, dy).
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    pub rotation: f64,
    pub dx: f64,
    pub dy: f64,
}

/// A part as runs of filled cells per row.
struct Mask {
    w: usize,
    h: usize,
    rows: Vec<Vec<(usize, usize)>>,
    /// where cell (0, 0)'s corner is, in the rotated part's coordinates
    ox: f64,
    oy: f64,
    cells: usize,
}

fn rot(p: Pt, c: Pt, deg: f64) -> Pt {
    let (s, co) = deg.to_radians().sin_cos();
    let (x, y) = (p.x - c.x, p.y - c.y);
    Pt::new(c.x + x * co - y * s, c.y + x * s + y * co)
}

fn center(paths: &[Path]) -> Option<Pt> {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for q in paths.iter().flat_map(|p| p.pts.iter()) {
        x0 = x0.min(q.x);
        y0 = y0.min(q.y);
        x1 = x1.max(q.x);
        y1 = y1.max(q.y);
    }
    (x0 <= x1).then(|| Pt::new((x0 + x1) / 2.0, (y0 + y1) / 2.0))
}

/// Rasterize paths (already rotated) into a filled, hole-free mask, grown by `grow` cells.
fn mask(paths: &[Path], res: f64, grow: usize) -> Option<Mask> {
    let pts = || paths.iter().flat_map(|p| p.pts.iter());
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for q in pts() {
        x0 = x0.min(q.x);
        y0 = y0.min(q.y);
        x1 = x1.max(q.x);
        y1 = y1.max(q.y);
    }
    if x0 > x1 {
        return None;
    }
    // one spare cell all round for the outline, plus the growth
    let pad = 1 + grow;
    let ox = x0 - pad as f64 * res;
    let oy = y0 - pad as f64 * res;
    let w = ((x1 - x0) / res).ceil() as usize + 1 + 2 * pad;
    let h = ((y1 - y0) / res).ceil() as usize + 1 + 2 * pad;
    let mut g = vec![false; w * h];
    let cell = |x: f64, y: f64| (((x - ox) / res).floor() as isize, ((y - oy) / res).floor() as isize);

    // interior: even-odd scanlines through the cell centers
    let mut xs: Vec<f64> = Vec::new();
    for r in 0..h {
        let yc = oy + (r as f64 + 0.5) * res;
        xs.clear();
        for p in paths.iter().filter(|p| p.closed && p.pts.len() >= 3) {
            let n = p.pts.len();
            for i in 0..n {
                let (a, b) = (p.pts[i], p.pts[(i + 1) % n]);
                if (a.y <= yc && b.y > yc) || (b.y <= yc && a.y > yc) {
                    xs.push(a.x + (yc - a.y) * (b.x - a.x) / (b.y - a.y));
                }
            }
        }
        xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        for pair in xs.chunks_exact(2) {
            let c0 = (((pair[0] - ox) / res) - 0.5).ceil().max(0.0) as usize;
            let c1 = (((pair[1] - ox) / res) - 0.5).floor().min(w as f64 - 1.0);
            if c1 < 0.0 {
                continue;
            }
            for c in c0..=(c1 as usize) {
                g[r * w + c] = true;
            }
        }
    }
    // outline: every cell a segment passes through, and its neighbors
    for p in paths {
        let n = p.pts.len();
        let segs = if p.closed { n } else { n.saturating_sub(1) };
        for i in 0..segs {
            let (a, b) = (p.pts[i], p.pts[(i + 1) % n]);
            let steps = ((a.dist(b) / (res * 0.4)).ceil() as usize).max(1);
            for k in 0..=steps {
                let t = k as f64 / steps as f64;
                let (cx, cy) = cell(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
                for dy in -1..=1 {
                    for dx in -1..=1 {
                        let (x, y) = (cx + dx, cy + dy);
                        if x >= 0 && y >= 0 && (x as usize) < w && (y as usize) < h {
                            g[y as usize * w + x as usize] = true;
                        }
                    }
                }
            }
        }
    }
    // fill holes: anything the outside can't reach is part of the part
    let mut outside = vec![false; w * h];
    let mut stack: Vec<usize> = Vec::new();
    for x in 0..w {
        stack.push(x);
        stack.push((h - 1) * w + x);
    }
    for y in 0..h {
        stack.push(y * w);
        stack.push(y * w + w - 1);
    }
    while let Some(i) = stack.pop() {
        if outside[i] || g[i] {
            continue;
        }
        outside[i] = true;
        let (x, y) = (i % w, i / w);
        if x > 0 { stack.push(i - 1) }
        if x + 1 < w { stack.push(i + 1) }
        if y > 0 { stack.push(i - w) }
        if y + 1 < h { stack.push(i + w) }
    }
    let mut g: Vec<bool> = outside.iter().map(|o| !o).collect();
    // grow by `grow` cells (round brush) for spacing
    if grow > 0 {
        let src = g.clone();
        let r2 = (grow * grow) as isize + grow as isize; // a touch rounder than a true disc
        let offs: Vec<(isize, isize)> = (-(grow as isize)..=grow as isize)
            .flat_map(|dy| (-(grow as isize)..=grow as isize).map(move |dx| (dx, dy)))
            .filter(|(dx, dy)| dx * dx + dy * dy <= r2)
            .collect();
        for y in 0..h {
            for x in 0..w {
                if !src[y * w + x] {
                    continue;
                }
                // only the edge of the shape needs stamping
                let edge = x == 0 || y == 0 || x + 1 == w || y + 1 == h
                    || !src[y * w + x - 1] || !src[y * w + x + 1] || !src[(y - 1) * w + x] || !src[(y + 1) * w + x];
                if !edge {
                    continue;
                }
                for &(dx, dy) in &offs {
                    let (nx, ny) = (x as isize + dx, y as isize + dy);
                    if nx >= 0 && ny >= 0 && (nx as usize) < w && (ny as usize) < h {
                        g[ny as usize * w + nx as usize] = true;
                    }
                }
            }
        }
    }
    // trim empty border rows / columns
    let (mut cx0, mut cy0, mut cx1, mut cy1) = (w, h, 0, 0);
    for y in 0..h {
        for x in 0..w {
            if g[y * w + x] {
                cx0 = cx0.min(x);
                cy0 = cy0.min(y);
                cx1 = cx1.max(x);
                cy1 = cy1.max(y);
            }
        }
    }
    if cx0 > cx1 {
        return None;
    }
    let (mw, mh) = (cx1 - cx0 + 1, cy1 - cy0 + 1);
    let mut rows = Vec::with_capacity(mh);
    let mut cells = 0;
    for y in cy0..=cy1 {
        let mut runs = Vec::new();
        let mut x = cx0;
        while x <= cx1 {
            if g[y * w + x] {
                let s = x;
                while x <= cx1 && g[y * w + x] {
                    x += 1;
                }
                runs.push((s - cx0, x - cx0));
                cells += x - s;
            } else {
                x += 1;
            }
        }
        rows.push(runs);
    }
    Some(Mask { w: mw, h: mh, rows, ox: ox + cx0 as f64 * res, oy: oy + cy0 as f64 * res, cells })
}

/// Which cells of the strip are taken: a row of bits each, starting `pad` bits in (so shifting can't lose any).
struct Sheet {
    w: usize,
    h: usize,
    pad: usize,
    words: usize,
    occ: Vec<u64>,
    /// rows with anything in them
    any: Vec<bool>,
}

impl Sheet {
    fn new(w: usize, h: usize, pad: usize) -> Self {
        let words = (w + pad) / 64 + 1;
        Self { w, h, pad, words, occ: vec![0; words * h], any: vec![false; h] }
    }
    fn place(&mut self, m: &Mask, x: usize, y: usize) {
        for (r, runs) in m.rows.iter().enumerate() {
            let row = &mut self.occ[(y + r) * self.words..(y + r + 1) * self.words];
            for &(a, b) in runs {
                for c in x + a + self.pad..x + b + self.pad {
                    row[c / 64] |= 1 << (c % 64);
                }
                self.any[y + r] = true;
            }
        }
    }
}

/// `to` |= `from` moved down by `by` bits.
fn or_down(to: &mut [u64], from: &[u64], by: usize) {
    let (skip, bits) = (by / 64, by % 64);
    for i in 0..to.len().min(from.len().saturating_sub(skip)) {
        let lo = from[i + skip] >> bits;
        let hi = if bits > 0 && i + skip + 1 < from.len() { from[i + skip + 1] << (64 - bits) } else { 0 };
        to[i] |= lo | hi;
    }
}

/// A part at one angle.
struct Cand {
    rot: f64,
    solid: Mask,
    grown: Mask,
    /// the grown mask's runs (row, from, to), the widest first, then from all over: the soonest to rule places out
    tests: Vec<(usize, usize, usize)>,
    /// parts with the same masks at this angle share this number
    same: usize,
    /// its exact box there (min x, min y, width, height)
    bx: (f64, f64, f64, f64),
}

/// One way to lay the parts out: a strip width (cells), the order to place them in, and the angles allowed.
struct Trial<'a> {
    width: usize,
    order: &'a [usize],
    set: &'a [Vec<usize>],
    /// how many times over the area counts: plainer angles win when it makes no real difference
    weight: f64,
}

#[derive(Clone)]
struct Layout {
    placed: Vec<Option<(usize, Placement)>>,
    /// what the parts left out are worth together; 0 = all are in
    missed: usize,
    score: f64,
}

fn turned(part: &[Path], c: Pt, deg: f64) -> Vec<Path> {
    part.iter().map(|p| Path::new(p.pts.iter().map(|&q| rot(q, c, deg)).collect(), p.closed)).collect()
}

fn bounds(pts: impl Iterator<Item = Pt>) -> (f64, f64, f64, f64) {
    let b = pts.fold((f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY), |b, q| (b.0.min(q.x), b.1.min(q.y), b.2.max(q.x), b.3.max(q.y)));
    (b.0, b.1, b.2 - b.0, b.3 - b.1)
}

/// The turn (0 up to 90°) that gives the part its smallest box: one side of its hull lies along that box.
fn tightest_angle(part: &[Path]) -> f64 {
    let mut pts: Vec<Pt> = part.iter().flat_map(|p| p.pts.iter().copied()).collect();
    pts.sort_by(|a, b| (a.x, a.y).partial_cmp(&(b.x, b.y)).unwrap());
    let mut hull: Vec<Pt> = Vec::new();
    for pass in 0..2 {
        let start = hull.len();
        for k in 0..pts.len() {
            let q = if pass == 0 { pts[k] } else { pts[pts.len() - 1 - k] };
            while hull.len() >= start + 2 {
                let (a, b) = (hull[hull.len() - 2], hull[hull.len() - 1]);
                if (b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x) > 0.0 { break }
                hull.pop();
            }
            hull.push(q);
        }
        hull.pop();
    }
    let area = |deg: f64| { let b = bounds(hull.iter().map(|&q| rot(q, Pt::new(0.0, 0.0), deg))); b.2 * b.3 };
    let mut best = (area(0.0) * 0.999, 0.0); // straight already: leave it
    for i in 0..hull.len() {
        let (a, b) = (hull[i], hull[(i + 1) % hull.len()]);
        let deg = (-(b.y - a.y).atan2(b.x - a.x).to_degrees()).rem_euclid(90.0);
        let v = area(deg);
        if v < best.0 { best = (v, deg) }
    }
    best.1
}

/// Place each part (a list of flattened paths) so that together they take the smallest rectangle, whose top-left corner
/// is about 0, 0; None = no room for it.
pub fn nest(parts: &[Vec<Path>], o: &NestOptions) -> Vec<Option<Placement>> {
    match Packer::new(parts, o, 1.0) {
        Some(p) => p.placements(p.first().as_ref().map(|(l, ..)| l)),
        None => vec![None; parts.len()],
    }
}

/// Look for better layouts than `from` (or else `nest`'s own) until `go` says no, calling `better` with each one found
/// (from any thread, one at a time). What it finds depends on how long it runs.
pub fn improve(parts: &[Vec<Path>], o: &NestOptions, from: Option<&[Option<Placement>]>, go: impl Fn() -> bool + Sync, better: impl Fn(Vec<Option<Placement>>) + Sync) {
    if let Some(p) = Packer::new(parts, o, 1.0) {
        p.search(from, &go, &better);
    }
}

/// The parts made ready to lay out: their masks at each angle, and the orders and sets of angles to try.
struct Packer<'a> {
    parts: &'a [Vec<Path>],
    o: &'a NestOptions,
    gap: f64,
    /// the parts with an outline: which, and the point they turn about
    centers: Vec<(usize, Pt)>,
    cands: Vec<Vec<Cand>>,
    kinds: usize,
    /// all the parts' boxes together, mm²
    total: f64,
    res: f64,
    grow: usize,
    sets: Vec<Vec<Vec<usize>>>,
    orders: Vec<Vec<usize>>,
    shapes: std::sync::Mutex<Vec<Vec<Option<Outline>>>>,
    /// what leaving each part out counts for: 1, or its area (0.1 mm²) when the page is to be as full as possible
    worth: Vec<usize>,
}

/// What a layout was made with, to start changing it from.
#[derive(Clone)]
struct Plan {
    order: Vec<usize>,
    /// the angles each part may have
    set: Vec<Vec<usize>>,
    width: usize,
}

/// The best layout, what it was made with, and the room on the grid it was found in (cells).
type Found = (Layout, Plan, (usize, usize));

impl<'a> Packer<'a> {
/// `fine`: how many times smaller than usual the grid's cells are.
fn new(parts: &'a [Vec<Path>], o: &'a NestOptions, fine: f64) -> Option<Self> {
    if o.area_w <= 0.0 || o.area_h <= 0.0 {
        return None;
    }
    let gap = o.margin.max(0.0);
    let centers: Vec<(usize, Pt)> = parts.iter().enumerate().filter_map(|(i, p)| center(p).map(|c| (i, c))).collect();
    if centers.is_empty() {
        return None;
    }
    // the angles to try, and the sets of them a layout may use: the plainest first
    let angles: Vec<Vec<f64>> = centers.iter().map(|&(i, _)| match o.style {
        PackStyle::Keep => vec![0.0],
        PackStyle::Right => (0..4).map(|k| k as f64 * 90.0).collect(),
        PackStyle::Any => {
            let base = tightest_angle(&parts[i]);
            (0..4).map(|k| k as f64 * 90.0).chain((0..4).map(|k| base + k as f64 * 90.0))
                .chain((0..24).filter(|k| k % 6 != 0).map(|k| (base + k as f64 * 15.0) % 360.0)).collect()
        }
    }).collect();
    let set_sizes: &[std::ops::Range<usize>] = match o.style {
        PackStyle::Keep => &[0..1],
        PackStyle::Right => &[0..1, 0..4],
        PackStyle::Any => &[0..1, 0..4, 4..8, 4..26],
    };
    // a grid cell: fine beside the parts, however big the work area is
    let boxes: Vec<(f64, f64)> = centers.iter().zip(&angles).map(|(&(i, c), a)| {
        let deg = if a.len() > 8 { a[4] } else { 0.0 };
        let b = bounds(turned(&parts[i], c, deg).iter().flat_map(|p| p.pts.iter().copied()));
        (b.2 + gap, b.3 + gap)
    }).collect();
    let total: f64 = boxes.iter().map(|b| b.0 * b.1).sum();
    let res = (total.min(o.area_w * o.area_h).sqrt() / 400.0).clamp(0.1, 2.0) / fine;
    let grow = (gap / res).ceil() as usize;

    let work: Vec<(usize, f64)> = angles.iter().enumerate().flat_map(|(k, a)| a.iter().map(move |&d| (k, d))).collect();
    let made = in_parallel(work.len(), |w| {
        let (k, deg) = work[w];
        let (i, c) = centers[k];
        let rp = turned(&parts[i], c, deg);
        let bx = bounds(rp.iter().flat_map(|p| p.pts.iter().copied()));
        let (solid, grown) = (mask(&rp, res, 0)?, mask(&rp, res, grow)?);
        let mut tests: Vec<(usize, usize, usize)> = grown.rows.iter().enumerate().flat_map(|(r, runs)| runs.iter().map(move |&(a, b)| (r, a, b))).collect();
        tests.sort_by_key(|t| (t.0 as u32).reverse_bits());
        if let Some(widest) = (0..tests.len()).max_by_key(|&i| tests[i].2 - tests[i].1) {
            tests.swap(0, widest);
        }
        Some(Cand { rot: deg % 360.0, solid, grown, tests, same: 0, bx })
    });
    let mut made = made.into_iter();
    let mut cands: Vec<Vec<Cand>> = angles.iter().map(|a| made.by_ref().take(a.len()).flatten().collect()).collect();

    let mut kinds = std::collections::HashMap::new();
    for c in cands.iter_mut().flatten() {
        let n = kinds.len();
        c.same = *kinds.entry((c.solid.rows.clone(), c.grown.rows.clone())).or_insert(n);
    }
    let kinds = kinds.len();

    // which angles each set allows, and the orders: biggest first, longest first
    let sets: Vec<Vec<Vec<usize>>> = set_sizes.iter().map(|r| cands.iter().map(|c| r.clone().filter(|&k| k < c.len()).collect()).collect()).collect();
    let order_by = |key: &dyn Fn(usize) -> f64| {
        let mut v: Vec<usize> = (0..cands.len()).filter(|&k| !cands[k].is_empty()).collect();
        v.sort_by(|&a, &b| key(b).partial_cmp(&key(a)).unwrap());
        v
    };
    let mut orders = vec![order_by(&|k| cands[k][0].solid.cells as f64), order_by(&|k| boxes[k].0.max(boxes[k].1))];
    orders.dedup();
    let shapes = std::sync::Mutex::new(cands.iter().map(|c| c.iter().map(|_| None).collect()).collect());
    // (from a grid of its own, so it's the same however fine this one is)
    let worth = centers.iter().zip(&boxes).map(|(&(i, _), b)| {
        if !o.fill { return 1 }
        let res = (b.0.max(b.1) / 200.0).max(0.01);
        mask(&parts[i], res, 0).map_or(1, |m| ((m.cells as f64 * res * res * 10.0) as usize).max(1))
    }).collect();
    Some(Self { parts, o, gap, centers, cands, kinds, total, res, grow, sets, orders, shapes, worth })
}

/// The quick answer: a fixed list of layouts, always the same for the same parts.
fn first(&self) -> Option<Found> {
    let Self { o, gap, cands, kinds, total, res, grow, sets, orders, .. } = self;
    let (gap, kinds, total, res, grow) = (*gap, *kinds, *total, *res, *grow);
    // With slack first: the grid rounds sizes up, so parts that just fit the work area would be refused. Closing up
    // takes that out again, and what's still too big then doesn't count.
    let across = (cands.len() as f64).sqrt().ceil() as usize;
    let mut win: Option<Found> = None;
    for slack in [4 * across + 4, 2 * across + 4, across + 4, 4, 0] {
        let (full_w, full_h) = ((o.area_w / res).floor() as usize + slack, (o.area_h / res).floor() as usize + slack);
        let mut trials = Vec::new();
        for (si, set) in sets.iter().enumerate() {
            // from the narrowest strip the parts fit in to all of them in a row
            let least = cands.iter().enumerate().filter_map(|(k, c)| set[k].iter().map(|&j| c[j].solid.w).min()).filter(|&w| w <= full_w).max().unwrap_or(1);
            let row: usize = cands.iter().enumerate().filter_map(|(k, c)| set[k].iter().map(|&j| c[j].solid.w + grow).max()).sum();
            let ideal = total.sqrt() / res;
            let mut widths: Vec<usize> = (0..20).map(|k| (ideal * 0.5 * 1.1f64.powi(k)) as usize).chain([least, row, full_w]).map(|w| w.clamp(least.min(full_w), row.max(least).min(full_w))).collect();
            widths.sort_unstable();
            widths.dedup();
            for order in orders {
                for &width in &widths {
                    trials.push(Trial { width, order, set, weight: 1.0 + 0.002 * si as f64 });
                }
            }
        }
        // the best whole layout so far, so hopeless ones stop early. Only those within `CLOSE` of it are looked at
        // below, and they never stop early, so the result is always the same
        let best = Best { score: AtomicU64::new(f64::INFINITY.to_bits()), missed: AtomicUsize::new(usize::MAX), near: NEAR };
        // the likeliest first (squarish ones), to have something good to beat early on
        let mut first: Vec<usize> = (0..trials.len()).collect();
        first.sort_by_key(|&t| (trials[t].width as f64 - total.sqrt() / res).abs() as usize);
        let found = in_parallel(trials.len(), |n| {
            let t = first[n];
            let l = lay_out(&trials[t], cands, &self.worth, kinds, full_h, res, gap, &best)?;
            best.missed.fetch_min(l.missed, Ordering::Relaxed);
            if l.missed == 0 {
                best.score.fetch_min(l.score.to_bits(), Ordering::Relaxed); // positive numbers' bits sort as the numbers do
            }
            Some((l, trials[t].weight, t))
        });
        // fewest parts left over, then the smallest; the first of equals
        let mut found: Vec<(Layout, f64, usize)> = found.into_iter().flatten().collect();
        found.sort_by(|a, b| (a.0.missed, a.0.score, a.2).partial_cmp(&(b.0.missed, b.0.score, b.2)).unwrap());
        let Some((missed, score)) = found.first().map(|(l, ..)| (l.missed, l.score)) else { continue };
        // with parts left over, any near the fullest: filling up may well turn them round
        found.retain(|(l, ..)| if missed == 0 { l.missed == 0 && l.score <= score * CLOSE } else { l.missed as f64 <= missed as f64 * NEAR });
        found.truncate(16);
        // each closed up both ways round
        let closed = in_parallel(found.len() * 2, |n| {
            let (l, weight, t) = &found[n / 2];
            self.close(l, *weight, n % 2 == 1).map(|l| (self.top_up(l, *weight, n % 2 == 1), *t))
        });
        for (l, t) in closed.into_iter().flatten() {
            if win.as_ref().map_or(true, |(w, ..)| (l.missed, l.score) < (w.missed, w.score)) {
                let t = &trials[t];
                win = Some((l, Plan { order: t.order.to_vec(), set: t.set.to_vec(), width: t.width }, (full_w, full_h)));
            }
        }
        if win.as_ref().is_some_and(|(w, ..)| w.missed == 0) {
            break;
        }
    }
    win
}

/// Fill the room a closed-up layout leaves with the parts it left out, the biggest first, as long as any goes in.
fn top_up(&self, mut l: Layout, weight: f64, left_first: bool) -> Layout {
    let every = self.sets.last().unwrap();
    // a cell over the top and left edges, where the masks stick out past the outlines, and some over the others: what
    // is too far out after closing up is taken off again
    let (w, h) = ((self.o.area_w / self.res) as usize + 5, (self.o.area_h / self.res) as usize + 5);
    let pad = self.cands.iter().flatten().map(|c| c.grown.w - c.solid.w.min(c.grown.w)).max().unwrap_or(0);
    let mut left: Vec<usize> = (0..self.cands.len()).filter(|&k| !self.cands[k].is_empty()).collect();
    left.sort_by_key(|&k| std::cmp::Reverse(self.cands[k][0].solid.cells));
    while l.missed > 0 {
        let mut sheet = Sheet::new(w, h, pad);
        for (k, p) in l.placed.iter().enumerate() {
            let Some((ci, p)) = p else { continue };
            let m = &self.cands[k][*ci].solid;
            let cell = |v: f64, most: usize| ((v / self.res).round() + 1.0).clamp(0.0, most as f64) as usize;
            sheet.place(m, cell(p.dx + m.ox, w.saturating_sub(m.w)), cell(p.dy + m.oy, h.saturating_sub(m.h)));
        }
        let (mut blocked, mut smear) = (vec![0u64; sheet.words], vec![0u64; sheet.words]);
        let mut from = vec![0; self.kinds];
        let mut more = l.clone();
        for &k in left.iter().filter(|&&k| l.placed[k].is_none()) {
            let Some((x, y, ci)) = lowest_fit(&sheet, &self.cands[k], &every[k], &mut from, &mut blocked, &mut smear) else { continue };
            let c = &self.cands[k][ci];
            sheet.place(&c.solid, x, y);
            let at = |v: usize| (v as f64 - 1.0) * self.res;
            more.placed[k] = Some((ci, Placement { rotation: c.rot, dx: at(x) - c.solid.ox, dy: at(y) - c.solid.oy }));
            more.missed -= self.worth[k];
        }
        if more.missed == l.missed { break }
        match self.close(&more, weight, left_first) {
            Some(c) if c.missed < l.missed => l = c,
            _ => break,
        }
    }
    l
}

/// The layout with its parts moved together until their real outlines are the gap apart, without those that still stick
/// out; None if it's nothing then.
fn close(&self, l: &Layout, weight: f64, left_first: bool) -> Option<Layout> {
    let mut at: Vec<(usize, Outline, (f64, f64))> = Vec::new();
    for (k, p) in l.placed.iter().enumerate() {
        let Some((ci, p)) = p else { continue };
        let known = self.shapes.lock().unwrap()[k][*ci].clone();
        let shape = known.unwrap_or_else(|| {
            let made = Outline::new(&turned(&self.parts[self.centers[k].0], self.centers[k].1, self.cands[k][*ci].rot));
            self.shapes.lock().unwrap()[k][*ci] = Some(made.clone());
            made
        });
        at.push((k, shape, (p.dx, p.dy)));
    }
    close_up(&mut at, self.gap, left_first);
    let round = |at: &[(usize, Outline, (f64, f64))]| at.iter().fold((f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY), |u, (_, s, d)| {
        (u.0.min(s.bx.0 + d.0), u.1.min(s.bx.1 + d.1), u.2.max(s.bx.2 + d.0), u.3.max(s.bx.3 + d.1))
    });
    let all = round(&at);
    let (mut placed, mut missed) = (l.placed.clone(), l.missed);
    at.retain(|(k, s, d)| {
        let on = s.bx.2 + d.0 - all.0 <= self.o.area_w + 1e-3 && s.bx.3 + d.1 - all.1 <= self.o.area_h + 1e-3;
        if !on {
            placed[*k] = None;
            missed += self.worth[*k];
        }
        on
    });
    if at.is_empty() {
        return None;
    }
    let used = round(&at);
    for (k, _, d) in &at {
        if let Some((_, p)) = &mut placed[*k] {
            (p.dx, p.dy) = *d;
        }
    }
    Some(Layout { placed, missed, score: score_of(used, self.gap, weight) })
}

/// A layout from its placements; None if a part is at an angle it can't have here.
fn known(&self, at: &[Option<Placement>]) -> Option<Layout> {
    let mut used = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    let mut placed = Vec::new();
    for (k, (i, _)) in self.centers.iter().enumerate() {
        let Some(p) = at.get(*i).copied().flatten() else { placed.push(None); continue };
        let ci = self.cands[k].iter().position(|c| (c.rot - p.rotation).abs() < 1e-6)?;
        let b = self.cands[k][ci].bx;
        used = (used.0.min(b.0 + p.dx), used.1.min(b.1 + p.dy), used.2.max(b.0 + b.2 + p.dx), used.3.max(b.1 + b.3 + p.dy));
        placed.push(Some((ci, p)));
    }
    let missed = self.left_out(&placed);
    placed.iter().any(|p| p.is_some()).then(|| Layout { placed, missed, score: score_of(used, self.gap, 1.0) })
}

fn left_out(&self, placed: &[Option<(usize, Placement)>]) -> usize {
    placed.iter().zip(&self.worth).filter(|(p, _)| p.is_none()).map(|(_, w)| w).sum()
}

fn placements(&self, l: Option<&Layout>) -> Vec<Option<Placement>> {
    let mut out = vec![None; self.parts.len()];
    for (k, p) in l.iter().flat_map(|l| l.placed.iter().enumerate()) {
        out[self.centers[k].0] = p.map(|(_, p)| p);
    }
    out
}

/// Two ways at once, on all cores but one: most `squeeze` the best layout, the rest `shuffle` the order it's laid out in.
fn search(&self, from: Option<&[Option<Placement>]>, go: &(impl Fn() -> bool + Sync), better: &(impl Fn(Vec<Option<Placement>>) + Sync)) {
    let Some((mut l, mut plan, room)) = self.first() else { return };
    if self.cands.len() < 2 {
        return;
    }
    let nothing = Best { score: AtomicU64::new(f64::INFINITY.to_bits()), missed: AtomicUsize::new(usize::MAX), near: 1.0 };
    let t = Trial { width: plan.width, order: &plan.order, set: &plan.set, weight: 1.0 };
    let Some(loose) = lay_out(&t, &self.cands, &self.worth, self.kinds, room.1, self.res, self.gap, &nothing) else { return };
    // the coarse grid leaves more room than asked, which is most of what's left to gain with many parts
    let Some(fine) = Packer::new(self.parts, self.o, 3.0) else { return };
    // with parts left over, the layout was filled up since: on from that, not from what it was made of
    let topped = l.missed > 0;
    let loose = if topped { l.clone() } else { loose };
    l.score = self.close(&l, 1.0, false).map_or(l.score, |c| c.score.min(l.score)); // without the set's weight
    plan.set = self.settled(&plan.set, &loose);
    let mut top = Top { layout: l, loose, plan };
    if let Some(l) = from.and_then(|f| self.known(f)).filter(|l| (l.missed, l.score) < (top.layout.missed, top.layout.score)) {
        top.loose = l.clone();
        top.layout = l;
    }
    let grids = [self, &fine].map(|g| {
        let bits: Vec<Vec<(Bits, Bits)>> = g.cands.iter().map(|c| c.iter().map(|c| (Bits::new(&c.solid), Bits::new(&c.grown))).collect()).collect();
        let slack = 2 * (g.cands.len() as f64).sqrt().ceil() as usize;
        (g, bits, ((g.o.area_w / g.res) as usize + slack, (g.o.area_h / g.res) as usize + slack))
    });
    // what's closed up already is a little too close for the grid: eased apart there, to go on from
    if topped || from.is_some() {
        let (g, bits, _) = &grids[1];
        let mut spots = g.spots(&top.loose);
        let (w, h) = g.extent(&spots);
        if g.part_them(&mut spots, (w + w / 80, h + h / 80), bits, g.sets.last().unwrap(), 100, &mut Dice(7), go) {
            top.loose = g.from_spots(&spots);
        }
    }
    let top = std::sync::Mutex::new(top);
    let walkers = std::thread::available_parallelism().map_or(2, |c| c.get()).saturating_sub(1).max(1);
    in_parallel(walkers, |who| {
        let dice = Dice(0x9E37_79B9_7F4A_7C15u64.wrapping_mul(who as u64 + 1));
        // the likeliest to help first, for computers with few cores; no one way is best for every set of parts
        if who % 4 == 3 || self.cands.len() > 800 {
            self.shuffle(dice, room, &top, go, better);
        } else {
            let (g, bits, room) = &grids[(who % 4 != 1) as usize];
            g.squeeze(dice, if who % 8 < 4 { 60 } else { 200 }, *room, bits, &top, go, better);
        }
        None::<()>
    });
}

/// Close a layout from the grid up, and keep and report it if it's the best yet.
fn offer(&self, l: &Layout, plan: Option<&Plan>, top: &std::sync::Mutex<Top>, better: &(impl Fn(Vec<Option<Placement>>) + Sync)) {
    for left_first in [false, true] {
        let Some(c) = self.close(l, 1.0, left_first) else { continue };
        let mut b = top.lock().unwrap();
        if c.missed < b.layout.missed || (c.missed == b.layout.missed && c.score < b.layout.score * 0.9999) {
            better(self.placements(Some(&c)));
            // (what was taken off again isn't in)
            b.loose = if c.missed == l.missed { l.clone() } else { c.clone() };
            b.layout = c;
            if let Some(p) = plan { b.plan = p.clone() }
        }
    }
}

/// Change what the layout is made with a little at a time (simulated annealing): another order, another angle for a part,
/// a wider or narrower strip.
fn shuffle(&self, mut dice: Dice, (full_w, full_h): (usize, usize), top: &std::sync::Mutex<Top>, go: &(impl Fn() -> bool + Sync), better: &(impl Fn(Vec<Option<Placement>>) + Sync)) {
    let every = self.sets.last().unwrap();
    let n = self.cands.len();
    for lap in 0u32.. {
        let mut now = top.lock().unwrap().plan.clone();
        let mut at = (usize::MAX, f64::INFINITY);
        let steps = (n * 10).max(200) << lap.min(4);
        for step in 0..steps {
            if !go() { return }
            let heat = 0.02 * 0.02f64.powf(step as f64 / steps as f64);
            let mut next = now.clone();
            for _ in 0..if step > 0 { 1 + dice.below(2) } else { 0 } {
                let (a, b) = (dice.below(next.order.len()), dice.below(next.order.len()));
                match dice.below(20) {
                    0..=7 => next.order.swap(a, b),
                    8..=13 => { let k = next.order.remove(a); next.order.insert(b, k) }
                    14..=17 => { let k = next.order[a]; next.set[k] = every[k].clone() }
                    _ => next.width = (next.width as f64 * (0.92 + 0.16 * dice.part())).round().clamp(1.0, full_w as f64) as usize,
                }
            }
            // how much worse it may be and still be taken: settled first, so a hopeless one stops early
            let most = at.1 * (1.0 - heat * dice.part().max(1e-9).ln());
            let limit = Best { score: AtomicU64::new((most / (CLOSE + 0.02)).to_bits()), missed: AtomicUsize::new(at.0), near: 1.0 };
            let t = Trial { width: next.width, order: &next.order, set: &next.set, weight: 1.0 };
            let Some(l) = lay_out(&t, &self.cands, &self.worth, self.kinds, full_h, self.res, self.gap, &limit) else { continue };
            if l.missed == at.0 && l.score > most { continue }
            at = (l.missed, l.score);
            next.set = self.settled(&next.set, &l);
            now = next;
            let best = { let b = top.lock().unwrap(); (b.layout.missed, b.layout.score) };
            if l.missed < best.0 || (l.missed == best.0 && l.score <= best.1 * CLOSE) {
                self.offer(&l, Some(&now), top, better);
            }
        }
    }
}

/// Make the rectangle a little smaller (or put one more part in), which makes parts overlap, and move those about until
/// none do.
fn squeeze(&self, mut dice: Dice, patience: usize, room: (usize, usize), bits: &[Vec<(Bits, Bits)>], top: &std::sync::Mutex<Top>, go: &(impl Fn() -> bool + Sync), better: &(impl Fn(Vec<Option<Placement>>) + Sync)) {
    let every = self.sets.last().unwrap();
    let mut now = self.spots(&top.lock().unwrap().loose);
    let mut failed = 0;
    let mut fresh = false;
    while go() {
        // when this way leads nowhere, on from the best any core has, or all over again, so they don't all end up in the
        // same dead end; now and then from the best anyway
        if failed > 6 || (!fresh && dice.below(8) == 0) {
            now = self.spots(&top.lock().unwrap().loose);
            fresh = failed > 6 && dice.below(2) == 0;
            failed = 0;
            if fresh {
                let (w, h) = self.extent(&now);
                let more = 1.04 + 0.1 * dice.part();
                let wide = ((w * h) as f64 * more * (0.7 + 0.7 * dice.part())).sqrt().min(room.0 as f64);
                let size = (wide as usize, ((w * h) as f64 * more / wide).min(room.1 as f64) as usize);
                let mut next = now.clone();
                for (k, s) in next.iter_mut().enumerate() {
                    if s.is_some() { *s = Some((every[k][dice.below(every[k].len())], dice.below(size.0), dice.below(size.1))) }
                }
                if self.part_them(&mut next, size, bits, every, patience, &mut dice, go) { now = next } else { fresh = false }
            }
        }
        let mut next = now.clone();
        let (w, h) = self.extent(&now);
        let left: Vec<usize> = (0..now.len()).filter(|&k| now[k].is_none() && every[k].iter().any(|&c| bits[k][c].0.w <= room.0 && bits[k][c].0.h <= room.1)).collect();
        let size = if now.iter().any(|s| s.is_none()) {
            if left.is_empty() { return }
            // one more part, the smaller ones first
            let k = (0..3).map(|_| left[dice.below(left.len())]).min_by_key(|&k| self.cands[k][every[k][0]].solid.cells).unwrap();
            let c = every[k][dice.below(every[k].len())];
            next[k] = Some((c, dice.below(room.0), dice.below(room.1)));
            room
        } else {
            let less = [0.03, 0.015, 0.007, 0.003][(failed / 2).min(3)] * (0.5 + dice.part());
            let wide = ((w as f64 * (1.0 + 0.12 * (dice.part() - 0.5) * dice.part())).round() as usize).clamp(1, room.0);
            let tall = ((w * h) as f64 * (1.0 - less) / wide as f64).floor() as usize;
            (wide, tall.clamp(1, room.1))
        };
        // stuck: two parts trade places too
        if failed > 2 {
            let (a, b) = (dice.below(next.len()), dice.below(next.len()));
            if let (Some(p), Some(q)) = (next[a], next[b]) {
                next[a] = Some((p.0, q.1, q.2));
                next[b] = Some((q.0, p.1, p.2));
            }
        }
        for s in next.iter_mut().flatten() {
            (s.1, s.2) = ((s.1 * size.0) / w.max(1), (s.2 * size.1) / h.max(1));
        }
        if !self.part_them(&mut next, size, bits, every, patience, &mut dice, go) {
            failed += 1;
            continue;
        }
        failed = 0;
        now = next;
        let l = self.from_spots(&now);
        let best = { let b = top.lock().unwrap(); (b.layout.missed, b.layout.score) };
        if l.missed < best.0 || (l.missed == best.0 && l.score <= best.1 * CLOSE) {
            self.offer(&l, None, top, better);
        }
    }
}

/// Move overlapping parts about in a rectangle `size` (cells) until none overlap; false if that doesn't come off. Pairs
/// that stay overlapped count for more and more, so it doesn't settle where nothing helps (guided local search).
fn part_them(&self, spots: &mut [Option<Spot>], size: (usize, usize), bits: &[Vec<(Bits, Bits)>], every: &[Vec<usize>], patience: usize, dice: &mut Dice, go: &(impl Fn() -> bool + Sync)) -> bool {
    let n = spots.len();
    let fits = |k: usize, c: usize| bits[k][c].0.w <= size.0 && bits[k][c].0.h <= size.1;
    let inside = |k: usize, c: usize, x: isize, y: isize| -> Spot {
        let b = &bits[k][c].0;
        (c, x.clamp(0, (size.0 - b.w) as isize) as usize, y.clamp(0, (size.1 - b.h) as isize) as usize)
    };
    for k in 0..n {
        let Some(s) = spots[k] else { continue };
        let Some(c) = (if fits(k, s.0) { Some(s.0) } else { every[k].iter().copied().find(|&c| fits(k, c)) }) else { return false };
        spots[k] = Some(inside(k, c, s.1 as isize, s.2 as isize));
    }
    let mut heavy = vec![1.0f32; n * n];
    let over = |spots: &[Option<Spot>], k: usize, j: usize, s: Spot| -> u32 {
        let Some(o) = spots[j] else { return 0 };
        bits[k][s.0].1.over(&bits[j][o.0].0, s, o, (bits[k][s.0].1.w - bits[k][s.0].0.w) / 2)
    };
    let mut least = (u64::MAX, 0);
    for round in 0..patience * 6 {
        if !go() { return false }
        let mut order: Vec<usize> = (0..n).filter(|&k| spots[k].is_some()).collect();
        for i in (1..order.len()).rev() { order.swap(i, dice.below(i + 1)) }
        for &k in &order {
            // how bad a place is for part k; stops counting at `most`
            let cost = |s: Spot, most: f32| {
                let mut sum = 0.0;
                for j in 0..n {
                    if j == k { continue }
                    let v = over(spots, k, j, s);
                    if v > 0 {
                        sum += (v as f32 + 4.0) * heavy[k * n + j];
                        if sum >= most { return f32::INFINITY }
                    }
                }
                sum
            };
            let at = spots[k].unwrap();
            let mut best = (cost(at, f32::INFINITY), at);
            if best.0 == 0.0 { continue }
            // from where it is, and from the best of some places all over
            let mut far = (f32::INFINITY, at);
            for t in 0..24 {
                let c = if t % 2 == 0 { at.0 } else { every[k][dice.below(every[k].len())] };
                if !fits(k, c) { continue }
                let s = if t % 4 < 2 {
                    (c, dice.below(size.0 - bits[k][c].0.w + 1), dice.below(size.1 - bits[k][c].0.h + 1))
                } else {
                    let reach = bits[k][c].0.w.max(bits[k][c].0.h) / 2 + 2;
                    inside(k, c, at.1 as isize + dice.below(2 * reach) as isize - reach as isize, at.2 as isize + dice.below(2 * reach) as isize - reach as isize)
                };
                let v = cost(s, far.0);
                if v < far.0 { far = (v, s) }
            }
            for mut p in [best, far] {
                let mut step = 8isize;
                while step > 0 && p.0 > 0.0 {
                    let mut moved = false;
                    for (dx, dy) in [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (-1, 1), (1, -1)] {
                        let s = inside(k, p.1 .0, p.1 .1 as isize + dx * step, p.1 .2 as isize + dy * step);
                        let v = cost(s, p.0);
                        if v < p.0 { p = (v, s); moved = true }
                    }
                    if !moved { step /= 2 }
                }
                if p.0 < best.0 { best = p }
            }
            spots[k] = Some(best.1);
        }
        let mut all = 0u64;
        for a in 0..n {
            let Some(s) = spots[a] else { continue };
            for b in a + 1..n {
                let v = over(spots, a, b, s).max(spots[b].map_or(0, |t| over(spots, b, a, t)));
                all += v as u64;
                let now = heavy[a * n + b];
                let now = if v > 0 { (now * (1.1 + 0.5 * (v as f32 / 60.0).min(1.0))).min(1e6) } else { (now * 0.97).max(1.0) };
                (heavy[a * n + b], heavy[b * n + a]) = (now, now);
            }
        }
        if all == 0 { return true }
        if all < least.0 { least = (all, round) }
        if round - least.1 > patience { return false }
    }
    false
}

/// Where a layout's parts are on the grid.
fn spots(&self, l: &Layout) -> Vec<Option<Spot>> {
    l.placed.iter().enumerate().map(|(k, p)| p.map(|(ci, p)| {
        let m = &self.cands[k][ci].solid;
        (ci, ((p.dx + m.ox) / self.res).round().max(0.0) as usize, ((p.dy + m.oy) / self.res).round().max(0.0) as usize)
    })).collect()
}

fn from_spots(&self, spots: &[Option<Spot>]) -> Layout {
    let mut used = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    let placed: Vec<_> = spots.iter().enumerate().map(|(k, s)| s.map(|(ci, x, y)| {
        let c = &self.cands[k][ci];
        let p = Placement { rotation: c.rot, dx: x as f64 * self.res - c.solid.ox, dy: y as f64 * self.res - c.solid.oy };
        let (bx, by) = (c.bx.0 + p.dx, c.bx.1 + p.dy);
        used = (used.0.min(bx), used.1.min(by), used.2.max(bx + c.bx.2), used.3.max(by + c.bx.3));
        (ci, p)
    })).collect();
    Layout { missed: self.left_out(&placed), placed, score: score_of(used, self.gap, 1.0) }
}

/// The cells the parts reach to, across and down.
fn extent(&self, spots: &[Option<Spot>]) -> (usize, usize) {
    spots.iter().enumerate().filter_map(|(k, s)| s.map(|(c, x, y)| (x + self.cands[k][c].solid.w, y + self.cands[k][c].solid.h))).fold((0, 0), |a, b| (a.0.max(b.0), a.1.max(b.1)))
}

/// The angles the layout gave the parts, as the only ones they may have (a part left over keeps its choice).
fn settled(&self, set: &[Vec<usize>], l: &Layout) -> Vec<Vec<usize>> {
    set.iter().zip(&l.placed).map(|(s, p)| p.map_or_else(|| s.clone(), |(ci, _)| vec![ci])).collect()
}
}

/// A part's place on the grid: which of its angles, and the cell its solid mask's corner is on.
type Spot = (usize, usize, usize);

/// The best layout yet, how it was before its parts were closed up, and what `shuffle` goes on from.
struct Top {
    layout: Layout,
    loose: Layout,
    plan: Plan,
}

/// A mask as rows of bits.
struct Bits {
    w: usize,
    h: usize,
    words: usize,
    rows: Vec<u64>,
}

impl Bits {
    fn new(m: &Mask) -> Self {
        let words = m.w.div_ceil(64);
        let mut rows = vec![0; words * m.h];
        for (r, runs) in m.rows.iter().enumerate() {
            for c in runs.iter().flat_map(|&(a, b)| a..b) {
                rows[r * words + c / 64] |= 1 << (c % 64);
            }
        }
        Self { w: m.w, h: m.h, words, rows }
    }
    /// How many cells of this grown mask, its part at `me`, are on the solid mask `it` at `at`.
    fn over(&self, it: &Bits, me: Spot, at: Spot, grow: usize) -> u32 {
        let (x, y) = (at.1 as isize - me.1 as isize + grow as isize, at.2 as isize - me.2 as isize + grow as isize);
        let (from, to) = (y.max(0), (y + it.h as isize).min(self.h as isize));
        if from >= to || x >= self.w as isize || x + it.w as isize <= 0 { return 0 }
        let mut n = 0;
        for r in from..to {
            let mine = &self.rows[r as usize * self.words..][..self.words];
            let its = &it.rows[(r - y) as usize * it.words..][..it.words];
            // both from the column where they first meet
            let (mut a, mut b) = (x.max(0) as usize, (-x).max(0) as usize);
            while a < self.w && b < it.w {
                n += (word(mine, a) & word(its, b)).count_ones();
                a += 64;
                b += 64;
            }
        }
        n
    }
}

/// 64 bits of a row from bit `at` on.
fn word(row: &[u64], at: usize) -> u64 {
    let (i, b) = (at / 64, at % 64);
    let hi = if b > 0 && i + 1 < row.len() { row[i + 1] << (64 - b) } else { 0 };
    row[i] >> b | hi
}

/// Random numbers that are the same each time (xorshift).
struct Dice(u64);

impl Dice {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() >> 16) as usize % n.max(1)
    }
    /// 0 up to 1
    fn part(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
}

/// How near the best a layout must be, on the grid, to be closed up and compared exactly.
const CLOSE: f64 = 1.08;

/// With parts left over: how many times as much as the fullest layout one may leave out and still be filled up.
const NEAR: f64 = 1.1;

/// How good a layout is (less is better): its area with the gap counted in, so a long row isn't "smaller" than a block
/// of the same parts; a block wins a near tie.
fn score_of(u: (f64, f64, f64, f64), gap: f64, weight: f64) -> f64 {
    let (w, h) = (u.2 - u.0 + gap, u.3 - u.1 + gap);
    w * h * weight * (1.0 + 0.004 * (w.max(h) / w.min(h).max(1e-6) - 1.0).min(5.0))
}

/// A turned part's real outline: its sides, in a tree of boxes round ever shorter stretches of it.
#[derive(Clone)]
struct Outline {
    segs: std::sync::Arc<Vec<(Pt, Pt)>>,
    tree: std::sync::Arc<Vec<Stretch>>,
    /// min x, min y, max x, max y
    bx: (f64, f64, f64, f64),
}

/// The sides `from..to` and the box round them. Unless it's a short one, its two halves are the next stretch and `other`.
struct Stretch {
    from: usize,
    to: usize,
    other: usize,
    bx: (f64, f64, f64, f64),
}

impl Outline {
    fn new(paths: &[Path]) -> Self {
        let mut segs = Vec::new();
        for p in paths.iter().filter(|p| !p.pts.is_empty()) {
            segs.extend(p.pts.windows(2).map(|w| (w[0], w[1])));
            if p.closed || p.pts.len() == 1 {
                segs.push((p.pts[p.pts.len() - 1], p.pts[0]));
            }
        }
        let mut tree = Vec::new();
        Self::split(&segs, 0, segs.len(), &mut tree);
        Self { bx: tree[0].bx, segs: std::sync::Arc::new(segs), tree: std::sync::Arc::new(tree) }
    }
    fn split(segs: &[(Pt, Pt)], from: usize, to: usize, tree: &mut Vec<Stretch>) {
        let b = bounds(segs[from..to].iter().flat_map(|s| [s.0, s.1]));
        let me = tree.len();
        tree.push(Stretch { from, to, other: 0, bx: (b.0, b.1, b.0 + b.2, b.1 + b.3) });
        if to - from > 6 {
            let mid = (from + to) / 2;
            Self::split(segs, from, mid, tree);
            tree[me].other = tree.len();
            Self::split(segs, mid, to, tree);
        }
    }
}

/// Where the line across at `q` runs through everything within `r` of the segment a–b: (from, to) along it.
/// Points are (along, across).
fn through(q: f64, a: (f64, f64), b: (f64, f64), r: f64) -> Option<(f64, f64)> {
    let mut hit: Option<(f64, f64)> = None;
    let mut add = |s: f64| hit = Some(hit.map_or((s, s), |h| (h.0.min(s), h.1.max(s))));
    for c in [a, b] {
        let d = r * r - (q - c.1) * (q - c.1);
        if d > 0.0 {
            add(c.0 - d.sqrt());
            add(c.0 + d.sqrt());
        }
    }
    let (ds, dq) = (b.0 - a.0, b.1 - a.1);
    let len = ds.hypot(dq);
    if len > 0.0 && dq != 0.0 {
        for side in [-r, r] {
            let (os, oq) = (-dq / len * side, ds / len * side);
            let u = (q - a.1 - oq) / dq;
            if (0.0..=1.0).contains(&u) {
                add(a.0 + os + u * ds);
            }
        }
    }
    hit
}

/// Which way a part slides. Points become (along, across), along growing the way it slides.
#[derive(Clone, Copy)]
struct Way {
    up: bool,
    gap: f64,
}

impl Way {
    fn turn(self, p: Pt, d: (f64, f64)) -> (f64, f64) {
        if self.up { (-(p.y + d.1), p.x + d.0) } else { (-(p.x + d.0), p.y + d.1) }
    }
    /// a box: (along from, to, across from, to)
    fn boxed(self, b: (f64, f64, f64, f64), d: (f64, f64)) -> (f64, f64, f64, f64) {
        if self.up { (-(b.3 + d.1), -(b.1 + d.1), b.0 + d.0, b.2 + d.0) } else { (-(b.2 + d.0), -(b.0 + d.0), b.1 + d.1, b.3 + d.1) }
    }
    /// How far what's in the first box can at least go before it meets what's in the second; None if it never does.
    fn least(self, me: (f64, f64, f64, f64), it: (f64, f64, f64, f64)) -> Option<f64> {
        // a hair of slack: the boxes' sums round differently from the points'
        let gap = self.gap + 1e-9;
        (it.1 + gap >= me.0 && it.3 + gap >= me.2 && it.2 - gap <= me.3).then_some(it.0 - gap - me.1)
    }
    /// Cut `room` down to how far the stretch `m` of `me` can go before it's at the gap from the stretch `n` of `it`.
    fn meet(self, (me, d, m): (&Outline, (f64, f64), usize), (it, od, n): (&Outline, (f64, f64), usize), room: &mut f64) {
        let (a, b) = (&me.tree[m], &it.tree[n]);
        let kids = |t: &Stretch, i: usize| if t.other == 0 { None } else { Some([i + 1, t.other]) };
        // the longer one in two, the half in front first
        let halve_me = match (a.other, b.other) {
            (0, 0) => return self.touch((&me.segs[a.from..a.to], d), (&it.segs[b.from..b.to], od), room),
            (0, _) => false,
            (_, 0) => true,
            _ => a.to - a.from >= b.to - b.from,
        };
        let pairs = if halve_me { kids(a, m).unwrap().map(|k| (k, n)) } else { kids(b, n).unwrap().map(|k| (m, k)) };
        let mut next = pairs.map(|(x, y)| (self.least(self.boxed(me.tree[x].bx, d), self.boxed(it.tree[y].bx, od)).unwrap_or(f64::INFINITY), x, y));
        if next[1].0 < next[0].0 {
            next.swap(0, 1);
        }
        for (least, x, y) in next {
            if least < *room {
                self.meet((me, d, x), (it, od, y), room);
            }
        }
    }
    /// The first time two outlines come within the gap, it's a corner of one and a side of the other.
    fn touch(self, (mine, d): (&[(Pt, Pt)], (f64, f64)), (its, od): (&[(Pt, Pt)], (f64, f64)), room: &mut f64) {
        for s in mine {
            let (a, b) = (self.turn(s.0, d), self.turn(s.1, d));
            for t in its {
                let (p, q) = (self.turn(t.0, od), self.turn(t.1, od));
                for v in [a, b] {
                    if let Some((near, _)) = through(v.1, p, q, self.gap) {
                        if near >= v.0 { *room = room.min(near - v.0) }
                    }
                }
                for v in [p, q] {
                    if let Some((_, far)) = through(v.1, a, b, self.gap) {
                        if far <= v.0 { *room = room.min(v.0 - far) }
                    }
                }
            }
        }
    }
}

/// How far part `i` can slide up (or left) before it's at the gap from another part, or at the edge.
fn slide(at: &[(usize, Outline, (f64, f64))], i: usize, gap: f64, up: bool) -> f64 {
    let way = Way { up, gap };
    let (_, me, d) = &at[i];
    let mine = way.boxed(me.bx, *d);
    let mut room = -mine.1; // to the edge
    for (j, (_, other, od)) in at.iter().enumerate() {
        if j != i && way.least(mine, way.boxed(other.bx, *od)).is_some_and(|l| l < room) {
            way.meet((me, *d, 0), (other, *od, 0), &mut room);
        }
    }
    room
}

/// Slide every part up and left until its real outline is the gap away from another's, or at the edge.
fn close_up(at: &mut [(usize, Outline, (f64, f64))], gap: f64, left_first: bool) {
    // parts that touch are a hair apart (10 nm), so they can still slide along each other
    let gap = gap.max(1e-5);
    const HAIR: f64 = 1e-7;
    for round in 0..40 {
        let mut most: f64 = 0.0;
        for turn in 0..2 {
            let up = (turn == 0) != left_first;
            // the furthest ahead go first, making room for the rest
            let mut order: Vec<usize> = (0..at.len()).collect();
            let ahead = |i: usize| if up { at[i].1.bx.1 + at[i].2.1 } else { at[i].1.bx.0 + at[i].2.0 };
            order.sort_by(|&a, &b| ahead(a).partial_cmp(&ahead(b)).unwrap());
            for i in order {
                let by = slide(at, i, gap, up) - HAIR;
                if by > 0.0 {
                    if up { at[i].2.1 -= by } else { at[i].2.0 -= by }
                    most = most.max(by);
                }
            }
        }
        if most < 1e-3 && round > 0 {
            break;
        }
    }
}

/// Run `n` jobs over the computer's cores; results in order.
pub(crate) fn in_parallel<T: Send>(n: usize, f: impl Fn(usize) -> Option<T> + Sync) -> Vec<Option<T>> {
    let next = AtomicUsize::new(0);
    let threads = std::thread::available_parallelism().map_or(4, |c| c.get()).min(n.max(1));
    let mut out: Vec<Option<T>> = (0..n).map(|_| None).collect();
    let parts: Vec<Vec<(usize, Option<T>)>> = std::thread::scope(|s| {
        let hs: Vec<_> = (0..threads).map(|_| s.spawn(|| {
            let mut mine = Vec::new();
            loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                if i >= n { return mine }
                mine.push((i, f(i)));
            }
        })).collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    });
    for (i, v) in parts.into_iter().flatten() {
        out[i] = v;
    }
    out
}

/// The best layout so far, over all the cores: its score if every part fits, and the fewest parts left over.
struct Best {
    score: AtomicU64,
    missed: AtomicUsize,
    /// how many times as much may be left out
    near: f64,
}

/// One layout on the grid; None if it can't come near `best`.
fn lay_out(t: &Trial, cands: &[Vec<Cand>], worth: &[usize], kinds: usize, full_h: usize, res: f64, gap: f64, best: &Best) -> Option<Layout> {
    let pad = cands.iter().flatten().map(|c| c.grown.w - c.solid.w.min(c.grown.w)).max().unwrap_or(0);
    let mut sheet = Sheet::new(t.width, full_h, pad);
    let mut blocked = vec![0u64; sheet.words];
    let mut smear = vec![0u64; sheet.words];
    // how far down there's surely no room for a part with the same masks: the strip only fills up
    let mut from = vec![0; kinds];
    let mut placed = vec![None; cands.len()];
    let mut missed = 0;
    let mut used = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &k in t.order {
        let Some((x, y, ci)) = lowest_fit(&sheet, &cands[k], &t.set[k], &mut from, &mut blocked, &mut smear) else {
            missed += worth[k];
            if missed as f64 > best.missed.load(Ordering::Relaxed) as f64 * best.near {
                return None;
            }
            continue;
        };
        let c = &cands[k][ci];
        sheet.place(&c.solid, x, y);
        // the solid mask's corner lands on cell (x, y)
        let p = Placement { rotation: c.rot, dx: x as f64 * res - c.solid.ox, dy: y as f64 * res - c.solid.oy };
        let (bx, by) = (c.bx.0 + p.dx, c.bx.1 + p.dy);
        used = (used.0.min(bx), used.1.min(by), used.2.max(bx + c.bx.2), used.3.max(by + c.bx.3));
        placed[k] = Some((ci, p));
        // the area only grows (its shape penalty may shrink, so that's left out here)
        if (used.2 - used.0 + gap) * (used.3 - used.1 + gap) * t.weight > f64::from_bits(best.score.load(Ordering::Relaxed)) * (CLOSE + 0.02) {
            return None;
        }
    }
    if placed.iter().all(|p| p.is_none()) {
        return None;
    }
    Some(Layout { placed, missed, score: score_of(used, gap, t.weight) })
}

/// Where the part's bottom edge is highest, then furthest left, of the angles it may have: (x, y, which angle).
fn lowest_fit(sheet: &Sheet, part: &[Cand], set: &[usize], from: &mut [usize], blocked: &mut [u64], smear: &mut [u64]) -> Option<(usize, usize, usize)> {
    let mut spot: Option<(usize, usize, usize, usize)> = None; // (bottom, x, cand, y)
    for &ci in set {
        let c = &part[ci];
        let lowest = spot.map_or(sheet.h, |b| b.0);
        if let Some((x, y)) = first_fit(sheet, c, lowest, &mut from[c.same], blocked, smear) {
            let bottom = y + c.solid.h;
            if spot.map_or(true, |b| (bottom, x) < (b.0, b.1)) {
                spot = Some((bottom, x, ci, y));
            }
        }
    }
    spot.map(|(_, x, ci, y)| (x, y, ci))
}

/// First spot (bottom edge no lower than `lowest`) where the grown mask is clear of other parts and the solid mask is on
/// the sheet: the gap only matters between parts, so the grown one may hang over the edge. Nothing above `from` is free.
fn first_fit(sheet: &Sheet, c: &Cand, lowest: usize, from: &mut usize, blocked: &mut [u64], smear: &mut [u64]) -> Option<(usize, usize)> {
    let deep = sheet.h.min(lowest);
    if c.solid.w > sheet.w || c.solid.h > deep {
        return None;
    }
    // the grown mask is the solid one plus g cells all round (same grid)
    let g = c.grown.w.saturating_sub(c.solid.w) / 2;
    let spots = sheet.w - c.solid.w + 1; // places across
    let words = spots.div_ceil(64);
    let past = if spots % 64 == 0 { 0 } else { !0 << (spots % 64) };
    let blocked = &mut blocked[..words];
    'rows: while *from <= deep - c.solid.h {
        let y = *from;
        blocked.fill(0);
        blocked[words - 1] = past;
        for &(r, a, b) in &c.tests {
            let Some(yy) = (y + r).checked_sub(g).filter(|&yy| yy < sheet.h && sheet.any[yy]) else { continue };
            // a taken cell rules out every place where this run would cover it
            smear.copy_from_slice(&sheet.occ[yy * sheet.words..(yy + 1) * sheet.words]);
            let mut have = 1;
            while have < b - a {
                let by = have.min(b - a - have);
                smear_down(smear, by);
                have += by;
            }
            or_down(blocked, smear, sheet.pad + a - g);
            if blocked.iter().all(|&w| w == !0) {
                *from += 1;
                continue 'rows;
            }
        }
        let i = blocked.iter().position(|&w| w != !0).unwrap();
        return Some((i * 64 + blocked[i].trailing_ones() as usize, y));
    }
    None
}

/// Every bit also `by` places down.
fn smear_down(row: &mut [u64], by: usize) {
    let (skip, bits) = (by / 64, by % 64);
    for i in 0..row.len() - skip.min(row.len()) {
        let lo = row[i + skip] >> bits;
        let hi = if bits > 0 && i + skip + 1 < row.len() { row[i + skip + 1] << (64 - bits) } else { 0 };
        row[i] |= lo | hi;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The slow way to the same answer: every place, cell by cell.
    fn plain_fit(s: &Sheet, c: &Cand) -> Option<(usize, usize)> {
        let g = (c.grown.w - c.solid.w) as isize / 2;
        let taken = |x: isize, y: isize| {
            x >= 0 && y >= 0 && x < s.w as isize && y < s.h as isize && {
                let i = x as usize + s.pad;
                s.occ[y as usize * s.words + i / 64] >> (i % 64) & 1 == 1
            }
        };
        let (down, over) = (s.h.checked_sub(c.solid.h)?, s.w.checked_sub(c.solid.w)?);
        (0..=down).flat_map(|y| (0..=over).map(move |x| (x, y))).find(|&(x, y)| {
            c.tests.iter().all(|&(r, a, b)| (a..b).all(|q| !taken(x as isize + q as isize - g, y as isize + r as isize - g)))
        })
    }

    #[test]
    fn the_quick_search_finds_the_same_spot_as_trying_every_cell() {
        let cand = |i: usize| {
            let (n, r) = ([4, 30, 3][i % 3], 6.0 + (i * 7 % 23) as f64);
            let p = [Path::new((0..n).map(|k| {
                let t = k as f64 / n as f64 * std::f64::consts::TAU + i as f64;
                Pt::new(r * 1.7 * t.cos(), r * t.sin())
            }).collect(), true)];
            let (solid, grown) = (mask(&p, 0.5, 0).unwrap(), mask(&p, 0.5, 3).unwrap());
            let tests = grown.rows.iter().enumerate().flat_map(|(r, runs)| runs.iter().map(move |&(a, b)| (r, a, b))).collect();
            Cand { rot: 0.0, solid, grown, tests, same: 0, bx: (0.0, 0.0, 0.0, 0.0) }
        };
        for w in [130, 192, 263, 389] {
            let mut sheet = Sheet::new(w, 220, 6);
            let (mut a, mut b) = (vec![0; sheet.words], vec![0; sheet.words]);
            let mut placed = 0;
            for i in 0..40 {
                let c = cand(i);
                let got = first_fit(&sheet, &c, sheet.h, &mut 0, &mut a, &mut b);
                assert_eq!(got, plain_fit(&sheet, &c), "part {i} in a strip {w} wide");
                if let Some((x, y)) = got { sheet.place(&c.solid, x, y); placed += 1 }
            }
            assert!(placed > 5);
        }
    }
}
