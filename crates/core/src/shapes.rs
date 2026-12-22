//! Shape operations: boolean (union / subtract / intersect / exclude) and
//! offset (outset / inset), built on the pure-Rust iOverlay engine.

use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::float::simplify::SimplifyShape;
use i_overlay::float::single::SingleFloatOverlay;
use i_overlay::mesh::float::outline::offset::OutlineOffset;
use i_overlay::mesh::float::style::{LineJoin, OutlineStyle};
use serde::{Deserialize, Serialize};

use crate::geom::{polygon_area, rdp_closed};
use crate::model::{Path, Pt};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum BoolOp {
    Union,
    Subtract,
    Intersect,
    Exclude,
}

type Contour = Vec<[f64; 2]>;

fn contours(paths: &[Path]) -> Vec<Contour> {
    paths
        .iter()
        .filter(|p| p.closed)
        .map(|p| p.resolved(0.01))
        .filter(|p| p.pts.len() >= 3)
        .map(|p| p.pts.iter().map(|q| [q.x, q.y]).collect())
        .collect()
}

fn to_paths(shapes: Vec<Vec<Contour>>) -> Vec<Path> {
    shapes
        .into_iter()
        .flatten()
        .filter(|c| c.len() >= 3)
        .map(|c| Path::new(c.into_iter().map(|[x, y]| Pt::new(x, y)).collect(), true))
        .collect()
}

fn flat(shapes: Vec<Vec<Contour>>) -> Vec<Contour> {
    shapes.into_iter().flatten().collect()
}

/// Combine objects. `items[0]` is the subject; for `Subtract` every other
/// object is cut out of it, otherwise the operation is applied left to right.
/// Each object is read with the even-odd rule so holes in letters survive.
pub fn boolean(items: &[Vec<Path>], op: BoolOp) -> Vec<Path> {
    let mut iter = items.iter().map(|p| contours(p)).filter(|c| !c.is_empty());
    let Some(first) = iter.next() else { return Vec::new() };
    let mut acc: Vec<Contour> = flat(first.simplify_shape(FillRule::EvenOdd));
    for next in iter {
        let rule = match op {
            BoolOp::Union => OverlayRule::Union,
            BoolOp::Subtract => OverlayRule::Difference,
            BoolOp::Intersect => OverlayRule::Intersect,
            BoolOp::Exclude => OverlayRule::Xor,
        };
        acc = flat(acc.overlay(&next, rule, FillRule::EvenOdd));
    }
    to_paths(vec![acc])
}

/// Weld overlapping text outlines and fit the result to fewer editable nodes.
/// Keep the original geometry when fitting does not reduce the node count.
pub fn optimize_text(paths: &[Path], tolerance: f64) -> Vec<Path> {
    if paths.is_empty() || paths.iter().any(|p| !p.closed) {
        return paths.to_vec();
    }
    let tol = tolerance.clamp(0.002, 0.05);
    let count = |ps: &[Path]| ps.iter().map(|p| p.nodes.as_ref().map_or(p.pts.len(), Vec::len)).sum::<usize>();
    let options = crate::fit::FitOptions { tolerance: tol, corner_angle: 35.0 };
    let mut best = paths.to_vec();
    for (i, p) in paths.iter().enumerate() {
        let fitted = crate::fit::fit_paths(std::slice::from_ref(p), options);
        if count(&fitted) < count(std::slice::from_ref(p)) {
            best[i] = fitted[0].clone();
        }
    }
    // Font outlines use opposite winding for counters. Non-zero fill preserves
    // those holes while merging overlapping letters.
    let contours: Vec<Contour> = paths.iter().map(|p| p.resolved(tol * 0.25))
        .filter(|p| p.pts.len() >= 3)
        .map(|p| p.pts.iter().map(|q| [q.x, q.y]).collect()).collect();
    if !contours.is_empty() {
        let welded = to_paths(contours.simplify_shape(FillRule::NonZero));
        if !welded.is_empty() {
            let fitted = crate::fit::fit_paths(&welded, options);
            if welded.len() < paths.len() || count(&fitted) < count(&best) {
                best = fitted;
            }
        }
    }
    best
}

/// Offset closed shapes by `distance` mm (positive grows, negative shrinks).
pub fn offset(paths: &[Path], distance: f64, round: bool) -> Vec<Path> {
    let cs = contours(paths);
    if cs.is_empty() || distance == 0.0 {
        return paths.to_vec();
    }
    let shapes = cs.simplify_shape(FillRule::EvenOdd);
    let join = if round { LineJoin::Round(0.05) } else { LineJoin::Miter(0.05 * std::f64::consts::PI) };
    let style = OutlineStyle::new(distance).line_join(join);
    to_paths(shapes.outline(&style))
}

/// How an offset turns a corner.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Corners {
    Round,
    Bevel,
    Sharp,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OffsetOptions {
    /// mm, more than 0
    pub distance: f64,
    pub outward: bool,
    pub inward: bool,
    pub corners: Corners,
    /// leave out holes, and objects lying wholly inside another one
    pub outer_only: bool,
}

/// One object's offsets (empty: not asked for, or nothing left).
#[derive(Clone, Debug, Default, Serialize)]
pub struct OffsetItem {
    pub outward: Vec<Path>,
    pub inward: Vec<Path>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OffsetResult {
    pub items: Vec<OffsetItem>,
    /// there are holes or objects inside others, so `outer_only` makes a difference
    pub has_inner: bool,
}

/// How far a simplified offset may stray from the exact one, mm: far under any laser's spot.
const OFFSET_TOL: f64 = 0.005;

fn bounds(cs: &[Contour]) -> [f64; 4] {
    cs.iter().flatten().fold([f64::MAX, f64::MAX, f64::MIN, f64::MIN], |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])])
}

fn total_area(cs: &[Contour]) -> f64 {
    cs.iter().map(|c| polygon_area(&c.iter().map(|p| Pt::new(p[0], p[1])).collect::<Vec<_>>())).sum::<f64>().abs()
}

/// Offset several objects, each on its own, for the Offset form.
pub fn offset_items(items: &[Vec<Path>], o: &OffsetOptions) -> OffsetResult {
    let shapes: Vec<Vec<Vec<Contour>>> = items.iter().map(|p| contours(p).simplify_shape(FillRule::EvenOdd)).collect();
    // each object with its holes filled in
    let filled: Vec<Vec<Contour>> = shapes
        .iter()
        .map(|s| flat(s.iter().filter_map(|x| x.first().cloned()).collect::<Vec<Contour>>().simplify_shape(FillRule::NonZero)))
        .collect();
    let boxes: Vec<[f64; 4]> = filled.iter().map(|f| bounds(f)).collect();
    let areas: Vec<f64> = filled.iter().map(|f| total_area(f)).collect();
    let inside = |i: usize| {
        !filled[i].is_empty()
            && (0..filled.len()).any(|j| {
                let (a, b) = (boxes[i], boxes[j]);
                j != i
                    && areas[j] > areas[i]
                    && a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3]
                    && total_area(&flat(filled[i].overlay(&filled[j], OverlayRule::Difference, FillRule::NonZero))) < areas[i] * 1e-6
            })
    };
    let within: Vec<bool> = (0..items.len()).map(inside).collect();
    let has_inner = within.iter().any(|w| *w) || shapes.iter().flatten().any(|s| s.len() > 1);
    let join = || match o.corners {
        Corners::Round => {
            // segments short enough to stay within the tolerance at any size
            let step = 2.0 * (1.0 - (OFFSET_TOL / o.distance.max(OFFSET_TOL)).min(1.0)).acos();
            LineJoin::Round(step.clamp(0.01, 0.4))
        }
        Corners::Bevel => LineJoin::Bevel,
        Corners::Sharp => LineJoin::Miter(0.05 * std::f64::consts::PI),
    };
    let go = |i: usize, d: f64| -> Vec<Path> {
        let style = OutlineStyle::new(d).line_join(join());
        let out = if o.outer_only {
            filled[i].simplify_shape(FillRule::NonZero).outline(&style)
        } else {
            shapes[i].outline(&style)
        };
        to_paths(out)
            .into_iter()
            .map(|p| Path::new(rdp_closed(&p.pts, OFFSET_TOL), true))
            .filter(|p| p.pts.len() >= 3 && polygon_area(&p.pts).abs() > 1e-4)
            .collect()
    };
    let items = (0..items.len())
        .map(|i| {
            if shapes[i].is_empty() || !(o.distance > 0.0) || (o.outer_only && within[i]) {
                return OffsetItem::default();
            }
            OffsetItem {
                outward: if o.outward { go(i, o.distance) } else { vec![] },
                inward: if o.inward { go(i, -o.distance) } else { vec![] },
            }
        })
        .collect();
    OffsetResult { items, has_inner }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sq(x: f64, y: f64, s: f64) -> Path {
        Path::new(vec![Pt::new(x, y), Pt::new(x + s, y), Pt::new(x + s, y + s), Pt::new(x, y + s)], true)
    }
    fn area(p: &[Path]) -> f64 {
        p.iter().map(|q| polygon_area(&q.pts)).sum::<f64>().abs()
    }

    #[test]
    fn union_and_subtract() {
        let a = vec![sq(0.0, 0.0, 10.0)];
        let b = vec![sq(5.0, 5.0, 10.0)];
        assert!((area(&boolean(&[a.clone(), b.clone()], BoolOp::Union)) - 175.0).abs() < 1e-6);
        assert!((area(&boolean(&[a.clone(), b.clone()], BoolOp::Subtract)) - 75.0).abs() < 1e-6);
        assert!((area(&boolean(&[a, b], BoolOp::Intersect)) - 25.0).abs() < 1e-6);
    }

    #[test]
    fn optimize_text_welds_overlaps_and_keeps_counters() {
        let overlap = optimize_text(&[sq(0.0, 0.0, 10.0), sq(5.0, 5.0, 10.0)], 0.01);
        assert_eq!(overlap.len(), 1);
        assert!((area(&overlap) - 175.0).abs() < 0.1);
        let outer = sq(0.0, 0.0, 20.0);
        let mut hole = sq(5.0, 5.0, 10.0);
        hole.pts.reverse();
        let result = optimize_text(&[outer, hole], 0.01);
        assert_eq!(result.len(), 2);
        assert!((area(&result) - 300.0).abs() < 0.1);
    }

    #[test]
    fn kerf_offset_grows_outline_and_shrinks_slots() {
        // 20×20 panel with a 5×5 slot; +0.5 mm → outline 21×21, slot 4×4
        let panel = vec![sq(0.0, 0.0, 20.0), sq(7.5, 7.5, 5.0)];
        let out = offset(&panel, 0.5, false);
        assert_eq!(out.len(), 2);
        let mut areas: Vec<f64> = out.iter().map(|p| polygon_area(&p.pts).abs()).collect();
        areas.sort_by(|a, b| a.partial_cmp(b).unwrap());
        assert!((areas[0] - 16.0).abs() < 0.2, "slot {}", areas[0]);
        assert!((areas[1] - 441.0).abs() < 0.5, "outline {}", areas[1]);
    }

    #[test]
    fn offset_grows_and_shrinks() {
        let a = vec![sq(0.0, 0.0, 10.0)];
        let out = offset(&a, 1.0, false);
        assert!((area(&out) - 144.0).abs() < 0.5, "{}", area(&out));
        let inn = offset(&a, -1.0, false);
        assert!((area(&inn) - 64.0).abs() < 0.5, "{}", area(&inn));
    }

    fn opts(distance: f64, outward: bool, inward: bool, corners: Corners, outer_only: bool) -> OffsetOptions {
        OffsetOptions { distance, outward, inward, corners, outer_only }
    }

    #[test]
    fn offsets_both_ways_with_each_corner() {
        let a = [vec![sq(0.0, 0.0, 10.0)]];
        // the corners: full squares, cut across, or quarter circles
        let pi = std::f64::consts::PI;
        for (c, extra) in [(Corners::Sharp, 4.0), (Corners::Bevel, 2.0), (Corners::Round, pi)] {
            let r = offset_items(&a, &opts(1.0, true, true, c, false));
            assert!((area(&r.items[0].outward) - 140.0 - extra).abs() < 0.05, "{c:?} {}", area(&r.items[0].outward));
            assert!((area(&r.items[0].inward) - 64.0).abs() < 0.05, "{c:?} {}", area(&r.items[0].inward));
            assert!(!r.has_inner);
        }
        let one = offset_items(&a, &opts(1.0, true, false, Corners::Sharp, false));
        assert!(one.items[0].inward.is_empty() && one.items[0].outward[0].pts.len() == 4);
        // further in than there is room: nothing inside, the outside still there
        let r = offset_items(&a, &opts(6.0, true, true, Corners::Round, false));
        assert!(r.items[0].inward.is_empty() && !r.items[0].outward.is_empty());
    }

    #[test]
    fn outer_outlines_only_leaves_out_holes_and_what_lies_inside() {
        let ring = vec![sq(0.0, 0.0, 20.0), sq(5.0, 5.0, 10.0)];
        let r = offset_items(&[ring.clone()], &opts(1.0, true, false, Corners::Sharp, false));
        assert!(r.has_inner && r.items[0].outward.len() == 2);
        let r = offset_items(&[ring], &opts(1.0, true, false, Corners::Sharp, true));
        assert!(r.items[0].outward.len() == 1 && (area(&r.items[0].outward) - 484.0).abs() < 0.1);
        // separate objects: one inside another is left out, one beside it or only overlapping isn't
        let objs = [vec![sq(5.0, 5.0, 4.0)], vec![sq(0.0, 0.0, 20.0)], vec![sq(18.0, 0.0, 6.0)]];
        let r = offset_items(&objs, &opts(1.0, true, false, Corners::Sharp, true));
        assert!(r.has_inner && r.items[0].outward.is_empty() && !r.items[1].outward.is_empty() && !r.items[2].outward.is_empty());
        // two the same: neither counts as inside the other
        let r = offset_items(&[vec![sq(0.0, 0.0, 5.0)], vec![sq(0.0, 0.0, 5.0)]], &opts(1.0, true, false, Corners::Sharp, true));
        assert!(!r.has_inner && r.items.iter().all(|i| !i.outward.is_empty()));
    }

    #[test]
    fn an_offset_keeps_few_points_and_its_shape() {
        // a circle drawn with far more points than it needs
        let n = 4000;
        let c = Path::new((0..n).map(|i| { let a = i as f64 / n as f64 * std::f64::consts::TAU; Pt::new(20.0 * a.cos(), 20.0 * a.sin()) }).collect(), true);
        let r = offset_items(&[vec![c]], &opts(2.0, true, false, Corners::Round, false));
        let p = &r.items[0].outward[0].pts;
        assert!(p.len() < 400, "{}", p.len());
        assert!(p.iter().all(|q| (q.x.hypot(q.y) - 22.0).abs() < 0.02));
        // lines and open paths have no inside: nothing made
        let open = Path::new(vec![Pt::new(0.0, 0.0), Pt::new(9.0, 0.0)], false);
        assert!(offset_items(&[vec![open]], &opts(1.0, true, true, Corners::Round, false)).items[0].outward.is_empty());
    }
}
