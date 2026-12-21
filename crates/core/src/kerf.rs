//! Kerf compensation on Cut layers: the beam runs the layer's Kerf offset out on the waste side (half the width it
//! burns away, entered as it is, like LightBurn's: the user, 2026-12-15), so parts come out the size they're drawn. Outlines grow, holes (shapes inside another on the same layer) shrink, a part inside a hole grows again. A negative
//! one goes the other way: outlines shrink and holes grow (the user, 2026-12-15). Only the job changes, never the design.
use crate::geom::{path_bbox, polygon_area, BBox};
use crate::model::{Layer, LayerMode, Path, Pt};
use crate::plasma::{Cut, Side};
use crate::shapes::{boolean, offset, BoolOp};

/// Ends this near each other (mm) make an open line a closed shape here.
const ENDS_MEET: f64 = 0.01;

/// Whether this layer's lines are moved for the kerf.
pub fn applies(l: &Layer) -> bool {
    l.mode == LayerMode::Line && l.cut && l.kerf_offset != 0.0
}

/// A closed shape something else may lie in.
struct Loop {
    pts: Vec<Pt>,
    bb: BBox,
    area: f64,
}

impl Loop {
    fn new(p: &Path) -> Option<Loop> {
        let area = polygon_area(&p.pts).abs();
        (p.closed && p.pts.len() >= 3 && area > 1e-6).then(|| Loop { pts: p.pts.clone(), bb: path_bbox(p), area })
    }
    /// the same shape drawn twice
    fn same(&self, o: &Loop) -> bool {
        let near = |a: f64, b: f64| (a - b).abs() < 1e-3;
        near(self.bb.min_x, o.bb.min_x) && near(self.bb.min_y, o.bb.min_y) && near(self.bb.max_x, o.bb.max_x) && near(self.bb.max_y, o.bb.max_y)
            && (self.area - o.area).abs() < 1e-3 * self.area.max(1.0)
    }
    fn holds(&self, o: &Loop) -> bool {
        if self.area <= o.area || !self.bb.contains(&o.bb) || self.same(o) {
            return false;
        }
        // a few points spread round it; on the edge counts as inside
        let step = (o.pts.len() / 12).max(1);
        o.pts.iter().step_by(step).all(|q| inside(&self.pts, *q))
    }
}

/// Whether a point lies in a loop or on its edge.
fn inside(poly: &[Pt], p: Pt) -> bool {
    let mut odd = false;
    for i in 0..poly.len() {
        let (a, b) = (poly[i], poly[(i + 1) % poly.len()]);
        let (dx, dy) = (b.x - a.x, b.y - a.y);
        let l2 = dx * dx + dy * dy;
        let t = if l2 > 0.0 { (((p.x - a.x) * dx + (p.y - a.y) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
        if (a.x + t * dx - p.x).hypot(a.y + t * dy - p.y) < 1e-4 {
            return true;
        }
        if (a.y > p.y) != (b.y > p.y) && p.x < a.x + (p.y - a.y) * dx / dy {
            odd = !odd;
        }
    }
    odd
}

fn closed(p: Path) -> Path {
    if p.closed || p.pts.len() < 4 || p.pts[0].dist(p.pts[p.pts.len() - 1]) > ENDS_MEET {
        return p;
    }
    let mut pts = p.pts;
    pts.pop();
    Path::new(pts, true)
}

/// A layer's closed shapes, each once: what tells a hole from an outline. Only the layer's own count, as in LightBurn:
/// holes on a layer of their own move the way the number says, so they're given a negative one (the user's finger-joint
/// boxes: outline +0.125, slots on another layer -0.124).
struct Nesting(Vec<Loop>);

impl Nesting {
    fn of(paths: &[Path]) -> Nesting {
        let mut all: Vec<Loop> = Vec::new();
        for l in paths.iter().filter_map(Loop::new) {
            if !all.iter().any(|a| a.same(&l)) {
                all.push(l);
            }
        }
        Nesting(all)
    }
    /// how many other shapes it's inside
    fn depth(&self, l: &Loop) -> usize {
        self.0.iter().filter(|o| o.holds(l)).count()
    }
}

/// The offset sometimes leaves a spike: a line of no width, out to the drawn shape and straight back. Cutting it would
/// nick the part (a plasma cut of 2026-12-19 had two, 0.9 mm deep).
fn without_spikes(mut pts: Vec<Pt>) -> Vec<Pt> {
    let mut i = 0;
    let mut clean = 0;
    while pts.len() >= 3 && clean < pts.len() {
        let n = pts.len();
        i %= n;
        let (a, q, c) = (pts[(i + n - 1) % n], pts[i], pts[(i + 1) % n]);
        let (u, v) = ((q.x - a.x, q.y - a.y), (c.x - q.x, c.y - q.y));
        let (lu, lv) = (u.0.hypot(u.1), v.0.hypot(v.1));
        if lu < 1e-6 || lv < 1e-6 || (u.0 * v.0 + u.1 * v.1) / (lu * lv) < -0.99999 {
            pts.remove(i);
            // the point before it may be a spike now
            i = (i + n - 1) % n;
            clean = 0;
        } else {
            i += 1;
            clean += 1;
        }
    }
    pts
}

/// One shape moved by `d` (positive grows), going round the way it was drawn and starting as near as can be to where
/// it did, so cut direction and tabs stay as they were.
fn moved(p: &Path, d: f64, round: bool) -> Vec<Path> {
    let sign = polygon_area(&p.pts).signum();
    offset(std::slice::from_ref(p), d, round)
        .into_iter()
        .map(|q| Path::new(without_spikes(if round { crate::geom::rdp_closed(&q.pts, 0.005) } else { q.pts }), true))
        .filter(|q| q.pts.len() >= 3 && polygon_area(&q.pts).abs() > 1e-6)
        .map(|mut q| {
            if polygon_area(&q.pts).signum() != sign {
                q.pts.reverse();
            }
            let near = (0..q.pts.len()).min_by(|&a, &b| q.pts[a].dist(p.pts[0]).total_cmp(&q.pts[b].dist(p.pts[0]))).unwrap_or(0);
            q.pts.rotate_left(near);
            q
        })
        .collect()
}

fn area(ps: &[Path]) -> f64 {
    boolean(&[ps.to_vec()], BoolOp::Union).iter().map(|p| polygon_area(&p.pts)).sum::<f64>().abs()
}

/// A layer's lines moved by its kerf offset to the waste side, and what couldn't be done for the user to know.
pub fn compensate(paths: &[Path], layer: &Layer) -> (Vec<Path>, Vec<String>) {
    let (cuts, notes) = cuts(paths, &layer.name, layer.kerf_offset, Side::Auto, false);
    (cuts.into_iter().map(|c| c.path).collect(), notes)
}

/// A plasma layer's cuts: half its kerf to the side it asks for, each shape once, going round so that the good edge (on
/// the right of a torch's swirl) is on the part.
pub fn for_plasma(paths: &[Path], layer: &Layer) -> (Vec<Cut>, Vec<String>) {
    let mut once: Vec<Path> = Vec::new();
    let mut loops: Vec<Loop> = Vec::new();
    let mut twice = 0;
    for p in paths.iter().cloned().map(closed) {
        if let Some(l) = Loop::new(&p) {
            if loops.iter().any(|o| o.same(&l)) {
                twice += 1;
                continue;
            }
            loops.push(l);
        }
        once.push(p);
    }
    let s = &layer.plasma;
    let (mut cuts, mut notes) = cuts(&once, &layer.name, if s.side == Side::On { 0.0 } else { s.kerf / 2.0 }, s.side, true);
    for c in cuts.iter_mut().filter(|c| c.path.closed) {
        // in the design's coordinates (Y down) a positive area goes round clockwise as seen from above
        if (signed(&c.path.pts) > 0.0) == c.scrap_inside {
            c.path.pts.reverse();
        }
    }
    if twice > 0 {
        notes.push(format!("Layer '{}': {twice} shape(s) are drawn twice and cut once.", layer.name));
    }
    (cuts, notes)
}

/// Shoelace area; positive = clockwise as seen on screen.
fn signed(p: &[Pt]) -> f64 {
    (0..p.len()).map(|i| { let (q, r) = (p[i], p[(i + 1) % p.len()]); q.x * r.y - r.x * q.y }).sum::<f64>() / 2.0
}

fn cuts(paths: &[Path], name: &str, d: f64, side: Side, round: bool) -> (Vec<Cut>, Vec<String>) {
    let paths: Vec<Path> = paths.iter().cloned().map(closed).collect();
    let nesting = Nesting::of(&paths);
    let mut out = Vec::new();
    // each closed shape as it will be cut, and whether it shrinks (a hole; with a negative offset an outline)
    let mut cuts: Vec<(Vec<Path>, Loop, BBox, bool)> = Vec::new();
    let (mut open, mut lost, mut narrow) = (0, 0, 0);
    for p in paths {
        let Some(l) = Loop::new(&p) else {
            open += 1;
            out.push(Cut { path: p, scrap_inside: false, inside: 0 });
            continue;
        };
        let inside = nesting.depth(&l);
        let hole = match side {
            Side::Outside => false,
            Side::Inside => true,
            Side::Auto | Side::On => inside % 2 == 1,
        };
        if d == 0.0 {
            out.push(Cut { path: p, scrap_inside: hole, inside });
            continue;
        }
        let by = if hole { -d } else { d };
        let moved = moved(&p, by, round);
        if moved.is_empty() {
            lost += 1;
            out.push(Cut { path: p, scrap_inside: hole, inside });
            continue;
        }
        // moved back again it's the same shape, unless part of it was too narrow for the offset and closed up
        if (area(&offset(&moved, -by, false)) - area(std::slice::from_ref(&p))).abs() > 10.0 * d * d + 1e-3 * l.area.min(10.0) {
            narrow += 1;
        }
        out.extend(moved.iter().cloned().map(|path| Cut { path, scrap_inside: hole, inside }));
        let mut bb = BBox::empty();
        moved.iter().flat_map(|m| &m.pts).for_each(|q| bb.add(*q));
        cuts.push((moved, l, bb, by < 0.0));
    }
    let mut notes = Vec::new();
    let shapes = |n: usize| if n == 1 { "1 shape".to_string() } else { format!("{n} shapes") };
    if lost > 0 {
        notes.push(format!("Layer '{name}': {} too small for the kerf offset, cut along the drawn line.", if lost == 1 { "1 shape is".to_string() } else { format!("{lost} shapes are") }));
    }
    if narrow > 0 {
        notes.push(format!("Layer '{name}': {} a slot or gap too narrow for the kerf offset. That part isn't cut as drawn.", if narrow == 1 { "1 shape has".to_string() } else { format!("{narrow} shapes have") }));
    }
    if too_close(&cuts) {
        notes.push(format!("Layer '{name}': some shapes touch, overlap or are too close together for the kerf offset, so they can't all come out the size they're drawn. Move them apart."));
    }
    if open > 0 && d != 0.0 {
        notes.push(format!("Layer '{name}': the kerf offset only works on closed shapes. {} with open ends cut as drawn.", shapes(open)));
    }
    (out, notes)
}

/// Whether one cut runs into another: two growing shapes side by side (outlines), or one growing in a shrinking one
/// reaching its edge (a part in a hole; with a negative offset a hole and its outline).
fn too_close(cuts: &[(Vec<Path>, Loop, BBox, bool)]) -> bool {
    let meet = |a: &BBox, b: &BBox| a.min_x < b.max_x && b.min_x < a.max_x && a.min_y < b.max_y && b.min_y < a.max_y;
    // left to right, so only neighbors are compared
    let mut order: Vec<usize> = (0..cuts.len()).collect();
    order.sort_by(|&a, &b| cuts[a].2.min_x.total_cmp(&cuts[b].2.min_x));
    for (k, &i) in order.iter().enumerate() {
        for &j in &order[k + 1..] {
            let ((a, la, ba, ha), (b, lb, bb, hb)) = (&cuts[i], &cuts[j]);
            if bb.min_x >= ba.max_x {
                break;
            }
            if !meet(ba, bb) || la.same(lb) {
                continue;
            }
            let hit = match (ha, hb) {
                // one inside the other with something between isn't a neighbor
                (false, false) if !la.holds(lb) && !lb.holds(la) => area(&boolean(&[a.clone(), b.clone()], BoolOp::Intersect)),
                (true, false) if la.holds(lb) => area(&boolean(&[b.clone(), a.clone()], BoolOp::Subtract)),
                (false, true) if lb.holds(la) => area(&boolean(&[a.clone(), b.clone()], BoolOp::Subtract)),
                _ => 0.0,
            };
            if hit > 1e-4 {
                return true;
            }
        }
    }
    false
}
