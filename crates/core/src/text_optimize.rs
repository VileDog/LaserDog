//! Simplify editable font curves without flattening and refitting them.
use crate::model::{flatten_nodes, CurveNode, Path, Pt};

type Cubic = [Pt; 4];

fn point(n: CurveNode) -> Pt {
    Pt::new(n.x, n.y)
}
fn lerp(a: Pt, b: Pt, t: f64) -> Pt {
    Pt::new(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)
}
fn segment(a: CurveNode, b: CurveNode) -> Cubic {
    let (p, q) = (point(a), point(b));
    if a.out.is_none() && b.cin.is_none() {
        [p, lerp(p, q, 1.0 / 3.0), lerp(p, q, 2.0 / 3.0), q]
    } else {
        [p, a.out.unwrap_or(p), b.cin.unwrap_or(q), q]
    }
}
fn split(c: Cubic, t: f64) -> (Cubic, Cubic) {
    let (a, b, d) = (
        lerp(c[0], c[1], t),
        lerp(c[1], c[2], t),
        lerp(c[2], c[3], t),
    );
    let (e, f) = (lerp(a, b, t), lerp(b, d, t));
    let m = lerp(e, f, t);
    ([c[0], a, e, m], [m, f, d, c[3]])
}
fn control_error(a: Cubic, b: Cubic) -> f64 {
    a.iter().zip(b).map(|(p, q)| p.dist(q)).fold(0.0, f64::max)
}
fn tangent_join(left: Cubic, right: Cubic) -> bool {
    let a = (left[3].x - left[2].x, left[3].y - left[2].y);
    let b = (right[1].x - right[0].x, right[1].y - right[0].y);
    let scale = a.0.hypot(a.1) * b.0.hypot(b.1);
    scale > 1e-15 && (a.0 * b.0 + a.1 * b.1) / scale > 0.999999
}

/// A cubic lies in the convex hull of its controls. Comparing corresponding
/// controls after subdivision bounds the distance at every parameter value.
fn merge(left: Cubic, right: Cubic, straight: bool) -> Option<(Cubic, f64)> {
    let l = left[3].dist(left[2]);
    let r = right[0].dist(right[1]);
    let t = if straight {
        let chord = (right[3].x - left[0].x, right[3].y - left[0].y);
        let d = chord.0 * chord.0 + chord.1 * chord.1;
        if d < 1e-20 {
            return None;
        }
        ((left[3].x - left[0].x) * chord.0 + (left[3].y - left[0].y) * chord.1) / d
    } else if l + r > 1e-15 {
        l / (l + r)
    } else {
        return None;
    };
    if !(0.0001..0.9999).contains(&t) {
        return None;
    }
    let c = if straight {
        let (p, q) = (left[0], right[3]);
        [p, lerp(p, q, 1.0 / 3.0), lerp(p, q, 2.0 / 3.0), q]
    } else {
        [
            left[0],
            lerp(left[0], left[1], 1.0 / t),
            lerp(right[3], right[2], 1.0 / (1.0 - t)),
            right[3],
        ]
    };
    let (a, b) = split(c, t);
    Some((c, control_error(a, left).max(control_error(b, right))))
}

fn simplify(path: &Path, tolerance: f64) -> Path {
    let Some(mut nodes) = path.nodes.clone() else {
        return path.clone();
    };
    if !path.closed || nodes.len() < 3 {
        return path.clone();
    }
    // Error accumulated by each outgoing segment relative to the original.
    let mut errors = vec![0.0_f64; nodes.len()];
    let mut changed = true;
    while changed && nodes.len() > 2 {
        changed = false;
        for b in 0..nodes.len() {
            let n = nodes.len();
            let (a, c) = ((b + n - 1) % n, (b + 1) % n);
            let straight = nodes[a].out.is_none()
                && nodes[b].cin.is_none()
                && nodes[b].out.is_none()
                && nodes[c].cin.is_none();
            let (left, right) = (segment(nodes[a], nodes[b]), segment(nodes[b], nodes[c]));
            // Font outlines need not carry the editor's smooth flag.
            if !straight && !tangent_join(left, right) {
                continue;
            }
            let Some((curve, error)) = merge(left, right, straight) else {
                continue;
            };
            let total = error + errors[a].max(errors[b]);
            if !total.is_finite() || total > tolerance {
                continue;
            }
            nodes[a].out = if straight { None } else { Some(curve[1]) };
            nodes[c].cin = if straight { None } else { Some(curve[2]) };
            errors[a] = total;
            nodes.remove(b);
            errors.remove(b);
            changed = true;
            break;
        }
    }
    let pts = flatten_nodes(&nodes, true, 0.02);
    Path {
        pts,
        closed: true,
        nodes: Some(nodes),
    }
}

pub fn simplify_paths(paths: &[Path], tolerance: f64) -> Vec<Path> {
    paths.iter().map(|p| simplify(p, tolerance)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(p: Pt) -> CurveNode {
        CurveNode {
            x: p.x,
            y: p.y,
            ..Default::default()
        }
    }

    #[test]
    fn rejoins_subdivided_cubic_without_moving_curve() {
        let original = [
            Pt::new(0.0, 0.0),
            Pt::new(2.0, 4.0),
            Pt::new(7.0, 4.0),
            Pt::new(9.0, 0.0),
        ];
        let (l, r) = split(original, 0.3);
        let mut a = node(l[0]);
        a.out = Some(l[1]);
        let mut b = node(l[3]);
        b.cin = Some(l[2]);
        b.out = Some(r[1]);
        b.smooth = true;
        let mut c = node(r[3]);
        c.cin = Some(r[2]);
        let d = node(Pt::new(4.0, -3.0));
        let path = Path {
            pts: vec![],
            closed: true,
            nodes: Some(vec![a, b, c, d]),
        };
        let result = simplify(&path, 1e-8);
        let ns = result.nodes.unwrap();
        assert_eq!(ns.len(), 3);
        assert!(control_error(segment(ns[0], ns[1]), original) < 1e-8);
    }

    #[test]
    fn keeps_sharp_corners_and_distinct_curves() {
        let mut a = node(Pt::new(0.0, 0.0));
        a.out = Some(Pt::new(1.0, 3.0));
        let b = node(Pt::new(2.0, 0.0));
        let c = node(Pt::new(2.0, -2.0));
        let path = Path {
            pts: vec![],
            closed: true,
            nodes: Some(vec![a, b, c]),
        };
        assert_eq!(simplify(&path, 0.01).nodes.unwrap().len(), 3);
    }

    #[test]
    fn removes_collinear_nodes_across_closure() {
        let ns = vec![
            node(Pt::new(1.0, 0.0)),
            node(Pt::new(2.0, 0.0)),
            node(Pt::new(2.0, 2.0)),
            node(Pt::new(0.0, 2.0)),
            node(Pt::new(0.0, 0.0)),
        ];
        let p = Path {
            pts: vec![],
            closed: true,
            nodes: Some(ns),
        };
        assert_eq!(simplify(&p, 1e-8).nodes.unwrap().len(), 4);
    }
}
