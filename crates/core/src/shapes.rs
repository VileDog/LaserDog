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

pub fn optimize_geometry(paths: &[Path], tolerance: f64, curves: bool, corner_angle: f64) -> Vec<Path> {
    crate::text_optimize::optimize_geometry(paths, tolerance, curves, corner_angle)
}

pub fn optimize_and_smooth(paths: &[Path], tolerance: f64, curves: bool, corner_angle: f64, strength: f64, smooth_angle: f64) -> Vec<Path> {
    // Always use the same optimization settings, regardless of the smoothing toggle.
    let optimized = optimize_geometry(paths, tolerance, curves, corner_angle);
    if strength <= 0.0 { return optimized; }
    // Smoothing and its deviation check operate on the optimized geometry.
    crate::fit::smooth_paths(&optimized, tolerance, strength, smooth_angle)
}

#[cfg(test)]
mod optimization_order_tests {
    use super::*;

    #[test]
    fn smoothing_uses_the_same_optimized_geometry() {
        let paths = vec![Path {
            closed: false,
            nodes: None,
            pts: (0..21).map(|i| Pt::new(i as f64 * 0.2, if i % 2 == 0 { 0.0 } else { 0.03 })).collect(),
        }];
        let optimized = optimize_geometry(&paths, 0.15, true, 15.0);
        let plain = optimize_and_smooth(&paths, 0.15, true, 15.0, 0.0, 80.0);
        assert_eq!(plain[0].pts, optimized[0].pts);
        let expected = crate::fit::smooth_paths(&optimized, 0.15, 0.8, 80.0);
        let actual = optimize_and_smooth(&paths, 0.15, true, 15.0, 0.8, 80.0);
        assert_eq!(actual[0].pts, expected[0].pts);
        assert_eq!(actual[0].nodes.as_ref().map(Vec::len), expected[0].nodes.as_ref().map(Vec::len));
    }
}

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

/// Union closed paths and keep just their outer outlines, excluding holes and nested inner shapes.
fn outer_edges(paths: &[Path]) -> Vec<Path> {
    let mut cs = contours(paths);
    for c in cs.iter_mut() {
        let n = c.len();
        let turn: f64 = (0..n).map(|i| c[i][0] * c[(i + 1) % n][1] - c[(i + 1) % n][0] * c[i][1]).sum();
        if turn < 0.0 { c.reverse(); }
    }
    for _ in 0..2 {
        cs = cs.simplify_shape(FillRule::NonZero).into_iter().filter_map(|s| s.into_iter().next()).collect();
    }
    to_paths(vec![cs])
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

/// Preserve native curves unless contours actually need welding.
pub fn optimize_text(paths: &[Path], tolerance: f64) -> Vec<Path> {
    if paths.is_empty() || paths.iter().any(|p| !p.closed) {
        return paths.to_vec();
    }
    let tol = if tolerance.is_finite() { tolerance.clamp(0.0005, 0.01) } else { return paths.to_vec() };
    let polys: Vec<Path> = paths.iter().map(|p| p.resolved(tol * 0.125)).collect();
    let bounds: Vec<_> = polys.iter().map(|p| {
        p.pts.iter().fold((f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY),
            |(x0, y0, x1, y1), q| (x0.min(q.x), y0.min(q.y), x1.max(q.x), y1.max(q.y)))
    }).collect();
    // Keep unrelated letters out of the polygon boolean operation.
    let mut visited = vec![false; paths.len()];
    let mut result = Vec::new();
    for start in 0..paths.len() {
        if visited[start] { continue; }
        visited[start] = true;
        let mut group = vec![start];
        let mut cursor = 0;
        while cursor < group.len() {
            let a = bounds[group[cursor]];
            for (j, b) in bounds.iter().enumerate() {
                if !visited[j] && a.0 <= b.2 && b.0 <= a.2 && a.1 <= b.3 && b.1 <= a.3 {
                    visited[j] = true;
                    group.push(j);
                }
            }
            cursor += 1;
        }
        let originals: Vec<Path> = group.iter().map(|&i| paths[i].clone()).collect();
        let cs: Vec<Contour> = group.iter().filter_map(|&i| {
            (polys[i].pts.len() >= 3).then(|| polys[i].pts.iter().map(|p| [p.x, p.y]).collect())
        }).collect();
        let welded = if cs.len() > 1 { to_paths(cs.simplify_shape(FillRule::NonZero)) } else { Vec::new() };
        let signed_area = |ps: &[Path]| ps.iter().map(|p| polygon_area(&p.pts)).sum::<f64>().abs();
        let original_area = group.iter().map(|&i| polygon_area(&polys[i].pts)).sum::<f64>().abs();
        let area_changed = (original_area - signed_area(&welded)).abs() > (original_area * 1e-7).max(tol * tol);
        // A union can change area without changing the number of contours.
        // Counters alone retain their area and their original Béziers.
        if !welded.is_empty() && (welded.len() < cs.len() || area_changed) {
            // The general-purpose fitter densifies polylines. Bound its work
            // for very large lettering and retain the precise polygon union.
            let length: f64 = welded.iter().map(crate::geom::path_length).sum();
            if length / tol > 40_000.0 {
                result.extend(welded);
                continue;
            }
            let options = crate::fit::FitOptions { tolerance: tol * 0.5, corner_angle: 35.0 };
            let fitted = crate::fit::fit_paths(&welded, options);
            if text_boundaries_close(&welded, &fitted, tol * 0.75) {
                result.extend(fitted);
            } else {
                result.extend(welded);
            }
        } else {
            result.extend(crate::text_optimize::simplify_paths(&originals, tol));
        }
    }
    result
}

/// Check both directions against the polygon boolean result. The sample
/// spacing and flattening tolerance leave room inside the requested error.
fn text_boundaries_close(a: &[Path], b: &[Path], tolerance: f64) -> bool {
    if a.len() != b.len() || tolerance <= 0.0 { return false; }
    let flatten = |ps: &[Path]| -> Vec<Vec<Pt>> {
        ps.iter().map(|p| p.resolved(tolerance * 0.0625).pts).collect()
    };
    let (a, b) = (flatten(a), flatten(b));
    let mut budget = 200_000usize;
    let mut directed = |from: &[Vec<Pt>], to: &[Vec<Pt>]| {
        let mut edges = Vec::new();
        for line in to {
            for i in 0..line.len() { edges.push((line[i], line[(i + 1) % line.len()])); }
        }
        let Some(tree) = EdgeTree::build(edges) else { return false };
        for line in from {
            for i in 0..line.len() {
                let (p, q) = (line[i], line[(i + 1) % line.len()]);
                let steps = (p.dist(q) / (tolerance * 0.25)).ceil().max(1.0) as usize;
                if steps > budget { return false; }
                budget -= steps;
                for k in 0..steps {
                    let t = k as f64 / steps as f64;
                    let s = Pt::new(p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t);
                    if tree.distance(s, f64::INFINITY) > tolerance * 0.75 { return false; }
                }
            }
        }
        true
    };
    directed(&a, &b) && directed(&b, &a)
}

/// Bounding boxes accelerate distance queries against flattened contours.
struct EdgeTree {
    bounds: (f64, f64, f64, f64),
    children: Option<Box<(EdgeTree, EdgeTree)>>,
    edges: Vec<(Pt, Pt)>,
}

impl EdgeTree {
    fn build(mut edges: Vec<(Pt, Pt)>) -> Option<Self> {
        if edges.is_empty() { return None; }
        let bounds = edges.iter().fold((f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY),
            |(x0, y0, x1, y1), &(a, b)| (x0.min(a.x).min(b.x), y0.min(a.y).min(b.y),
                x1.max(a.x).max(b.x), y1.max(a.y).max(b.y)));
        if edges.len() <= 8 { return Some(Self { bounds, children: None, edges }); }
        let x_axis = bounds.2 - bounds.0 >= bounds.3 - bounds.1;
        edges.sort_by(|(a, b), (c, d)| {
            let mid = |p: &Pt, q: &Pt| if x_axis { p.x + q.x } else { p.y + q.y };
            mid(a, b).total_cmp(&mid(c, d))
        });
        let right = edges.split_off(edges.len() / 2);
        let children = Box::new((Self::build(edges)?, Self::build(right)?));
        Some(Self { bounds, children: Some(children), edges: Vec::new() })
    }

    fn box_distance(&self, p: Pt) -> f64 {
        let (x0, y0, x1, y1) = self.bounds;
        (p.x - p.x.clamp(x0, x1)).hypot(p.y - p.y.clamp(y0, y1))
    }

    fn distance(&self, p: Pt, mut best: f64) -> f64 {
        if self.box_distance(p) >= best { return best; }
        if let Some(children) = &self.children {
            let (a, b) = (&children.0, &children.1);
            let (near, far) = if a.box_distance(p) < b.box_distance(p) { (a, b) } else { (b, a) };
            best = near.distance(p, best);
            return far.distance(p, best);
        }
        for &(a, b) in &self.edges {
            let (dx, dy) = (b.x - a.x, b.y - a.y);
            let d = dx * dx + dy * dy;
            let t = if d > 0.0 { (((p.x - a.x) * dx + (p.y - a.y) * dy) / d).clamp(0.0, 1.0) } else { 0.0 };
            best = best.min(p.dist(Pt::new(a.x + t * dx, a.y + t * dy)));
        }
        best
    }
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

/// One cut line round everything these objects cover, `distance` mm outside their edge (negative: inside; 0: on it), for
/// Print & Cut. Objects that touch, or whose lines would cross, are cut out together. `holes`: cut the holes inside too.
pub fn cut_line(items: &[Vec<Path>], distance: f64, corners: Corners, holes: bool) -> Vec<Path> {
    let edges = |ps: Vec<Path>| if holes { ps } else { outer_edges(&ps) };
    let joined = edges(if holes { boolean(items, BoolOp::Union) } else { items.concat() });
    let tidy = |ps: Vec<Path>| -> Vec<Path> {
        ps.into_iter()
            .map(|p| Path::new(rdp_closed(&p.pts, OFFSET_TOL), true))
            .filter(|p| p.pts.len() >= 3 && polygon_area(&p.pts).abs() > 1e-4)
            .collect()
    };
    if distance.abs() < 1e-6 {
        return tidy(joined);
    }
    let o = OffsetOptions { distance: distance.abs(), outward: distance > 0.0, inward: distance < 0.0, corners, outer_only: false };
    let r = offset_items(&[joined], &o).items.remove(0);
    // lines that meet round a gap would leave the gap as a hole
    tidy(edges(if distance > 0.0 { r.outward } else { r.inward }))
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
    fn cut_line_goes_round_everything() {
        let two = [vec![sq(0.0, 0.0, 10.0)], vec![sq(12.0, 0.0, 10.0)]];
        // on the edge: each its own; 2 mm out they meet and become one
        assert_eq!(cut_line(&two, 0.0, Corners::Round, false).len(), 2);
        assert!((area(&cut_line(&two, 0.0, Corners::Round, false)) - 200.0).abs() < 1e-6);
        let one = cut_line(&two, 2.0, Corners::Sharp, false);
        assert_eq!(one.len(), 1);
        assert!((area(&one) - 26.0 * 14.0).abs() < 0.1, "{}", area(&one));
        // inside: 1 mm in on every side
        assert!((area(&cut_line(&two, -1.0, Corners::Sharp, false)) - 128.0).abs() < 0.1);
        assert!(cut_line(&two, -6.0, Corners::Sharp, false).is_empty());
        // a ring: its hole only when asked for, and shapes round a gap leave no line in it
        let ring = [vec![sq(0.0, 0.0, 20.0), sq(5.0, 5.0, 10.0)]];
        assert_eq!(cut_line(&ring, 1.0, Corners::Round, false).len(), 1);
        assert_eq!(cut_line(&ring, 1.0, Corners::Round, true).len(), 2);
        assert_eq!(cut_line(&ring, 0.0, Corners::Round, true).len(), 2);
        let r = |x: f64, y: f64, w: f64, h: f64| vec![Path::new(vec![Pt::new(x, y), Pt::new(x + w, y), Pt::new(x + w, y + h), Pt::new(x, y + h)], true)];
        let frame = [r(0.0, 0.0, 30.0, 4.0), r(0.0, 26.0, 30.0, 4.0), r(0.0, 5.0, 4.0, 20.0), r(26.0, 5.0, 4.0, 20.0)];
        assert_eq!(cut_line(&frame, 1.0, Corners::Round, false).len(), 1);
        // open lines have no inside to cut round
        assert!(cut_line(&[vec![Path::new(vec![Pt::new(0.0, 0.0), Pt::new(5.0, 5.0)], false)]], 1.0, Corners::Round, false).is_empty());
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
    fn optimize_keeps_native_curves_in_separate_letters() {
        use crate::model::CurveNode;
        let n = |x, y| CurveNode { x, y, ..Default::default() };
        let mut a = n(0.0, 0.0);
        a.out = Some(Pt::new(0.0, 4.0));
        let mut b = n(4.0, 0.0);
        b.cin = Some(Pt::new(4.0, 4.0));
        let p = Path { pts: vec![], closed: true, nodes: Some(vec![a, b, n(2.0, -2.0)]) };
        let result = optimize_text(&[p.clone(), sq(10.0, 0.0, 2.0)], 0.001);
        let nodes = result[0].nodes.as_ref().unwrap();
        assert_eq!(nodes[0].out, a.out);
        assert_eq!(nodes[1].cin, b.cin);
    }

    #[test]
    fn boundary_check_rejects_displaced_contours() {
        assert!(text_boundaries_close(&[sq(0.0, 0.0, 1.0)], &[sq(0.0, 0.0, 1.0)], 0.01));
        assert!(!text_boundaries_close(&[sq(0.0, 0.0, 1.0)], &[sq(0.02, 0.0, 1.0)], 0.01));
    }

    #[test]
    fn optimize_preserves_curves_in_a_letter_counter() {
        use crate::model::CurveNode;
        let circle = |r: f64, sign: f64| {
            let k = 0.5522847498307936;
            let coords = [(1.0, 0.0), (0.0, 1.0), (-1.0, 0.0), (0.0, -1.0)];
            let nodes = coords.iter().map(|&(x, y)| {
                let p = |x: f64, y: f64| Pt::new(x * r * sign, y * r);
                CurveNode {
                    x: x * r * sign, y: y * r,
                    cin: Some(p(x + k * y, y - k * x)),
                    out: Some(p(x - k * y, y + k * x)),
                    smooth: true,
                }
            }).collect::<Vec<_>>();
            Path { pts: vec![], closed: true, nodes: Some(nodes) }
        };
        let outer = circle(10.0, 1.0);
        let hole = circle(5.0, -1.0);
        let result = optimize_text(&[outer.clone(), hole.clone()], 0.001);
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].nodes.as_ref().unwrap()[0].out, outer.nodes.as_ref().unwrap()[0].out);
        assert_eq!(result[1].nodes.as_ref().unwrap()[0].out, hole.nodes.as_ref().unwrap()[0].out);
    }

    #[test]
    fn optimize_welds_overlapping_curved_contours() {
        use crate::model::CurveNode;
        let circle = |cx: f64| {
            let k = 0.5522847498307936;
            let nodes = [(1.0, 0.0), (0.0, 1.0), (-1.0, 0.0), (0.0, -1.0)]
                .iter().map(|&(x, y)| CurveNode {
                    x: cx + x * 5.0, y: y * 5.0,
                    cin: Some(Pt::new(cx + (x + k * y) * 5.0, (y - k * x) * 5.0)),
                    out: Some(Pt::new(cx + (x - k * y) * 5.0, (y + k * x) * 5.0)),
                    smooth: true,
                }).collect();
            Path { pts: vec![], closed: true, nodes: Some(nodes) }
        };
        let result = optimize_text(&[circle(0.0), circle(6.0)], 0.01);
        assert_eq!(result.len(), 1);
        assert!(result[0].nodes.is_some(), "expected a fitted curve for this overlap");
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
