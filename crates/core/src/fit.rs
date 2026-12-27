//! Polyline → smooth Bézier curves (Schneider, "An Algorithm for
//! Automatically Fitting Digitized Curves", Graphics Gems 1990), with corner
//! detection so sharp corners stay sharp and straight runs stay straight.

use crate::model::{flatten_nodes, CurveNode, Path, Pt};

#[derive(Clone, Copy, Debug)]
pub struct FitOptions {
    /// maximum distance the curve may stray from the input, mm
    pub tolerance: f64,
    /// turns sharper than this (degrees) are kept as corners
    pub corner_angle: f64,
}

impl Default for FitOptions {
    fn default() -> Self {
        FitOptions { tolerance: 0.05, corner_angle: 50.0 }
    }
}

type V = (f64, f64);
fn sub(a: Pt, b: Pt) -> V {
    (a.x - b.x, a.y - b.y)
}
fn add(a: Pt, v: V, k: f64) -> Pt {
    Pt::new(a.x + v.0 * k, a.y + v.1 * k)
}
fn dot(a: V, b: V) -> f64 {
    a.0 * b.0 + a.1 * b.1
}
fn len(v: V) -> f64 {
    v.0.hypot(v.1)
}
fn norm(v: V) -> V {
    let l = len(v);
    if l < 1e-15 { (0.0, 0.0) } else { (v.0 / l, v.1 / l) }
}
fn neg(v: V) -> V {
    (-v.0, -v.1)
}

type Bez = [Pt; 4];

fn bez_at(b: &Bez, t: f64) -> Pt {
    let mt = 1.0 - t;
    let (a, c, d, e) = (mt * mt * mt, 3.0 * mt * mt * t, 3.0 * mt * t * t, t * t * t);
    Pt::new(a * b[0].x + c * b[1].x + d * b[2].x + e * b[3].x, a * b[0].y + c * b[1].y + d * b[2].y + e * b[3].y)
}

/// Newton step for the parameter of the closest point on `b` to `p`.
fn newton(b: &Bez, p: Pt, u: f64) -> f64 {
    let q = bez_at(b, u);
    // first and second derivatives
    let q1 = [sub(b[1], b[0]), sub(b[2], b[1]), sub(b[3], b[2])].map(|v| (v.0 * 3.0, v.1 * 3.0));
    let q2 = [(q1[1].0 - q1[0].0, q1[1].1 - q1[0].1), (q1[2].0 - q1[1].0, q1[2].1 - q1[1].1)].map(|v| (v.0 * 2.0, v.1 * 2.0));
    let mt = 1.0 - u;
    let d1 = (mt * mt * q1[0].0 + 2.0 * mt * u * q1[1].0 + u * u * q1[2].0, mt * mt * q1[0].1 + 2.0 * mt * u * q1[1].1 + u * u * q1[2].1);
    let d2 = (mt * q2[0].0 + u * q2[1].0, mt * q2[0].1 + u * q2[1].1);
    let diff = sub(q, p);
    let num = dot(diff, d1);
    let den = dot(d1, d1) + dot(diff, d2);
    if den.abs() < 1e-12 { u } else { (u - num / den).clamp(0.0, 1.0) }
}

fn chord_params(d: &[Pt]) -> Vec<f64> {
    let mut u = vec![0.0; d.len()];
    for i in 1..d.len() {
        u[i] = u[i - 1] + d[i].dist(d[i - 1]);
    }
    let total = u[u.len() - 1].max(1e-15);
    u.iter_mut().for_each(|x| *x /= total);
    u
}

/// Least-squares cubic through `d` with fixed end tangents.
fn generate(d: &[Pt], u: &[f64], t1: V, t2: V) -> Bez {
    let (first, last) = (d[0], d[d.len() - 1]);
    let (mut c00, mut c01, mut c11, mut x0, mut x1) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for (i, &ui) in u.iter().enumerate() {
        let mt = 1.0 - ui;
        let (b0, b1, b2, b3) = (mt * mt * mt, 3.0 * ui * mt * mt, 3.0 * ui * ui * mt, ui * ui * ui);
        let a1 = (t1.0 * b1, t1.1 * b1);
        let a2 = (t2.0 * b2, t2.1 * b2);
        c00 += dot(a1, a1);
        c01 += dot(a1, a2);
        c11 += dot(a2, a2);
        let tmp = (
            d[i].x - (first.x * (b0 + b1) + last.x * (b2 + b3)),
            d[i].y - (first.y * (b0 + b1) + last.y * (b2 + b3)),
        );
        x0 += dot(a1, tmp);
        x1 += dot(a2, tmp);
    }
    let det = c00 * c11 - c01 * c01;
    let (mut al, mut ar) = if det.abs() > 1e-12 { ((x0 * c11 - x1 * c01) / det, (c00 * x1 - c01 * x0) / det) } else { (0.0, 0.0) };
    let seg = first.dist(last);
    let eps = 1e-6 * seg;
    if al < eps || ar < eps {
        al = seg / 3.0;
        ar = seg / 3.0;
    }
    [first, add(first, t1, al), add(last, t2, ar), last]
}

/// Largest squared distance from the data to the curve, and where.
fn max_err(d: &[Pt], b: &Bez, u: &[f64]) -> (f64, usize) {
    let mut best = (0.0, d.len() / 2);
    for i in 1..d.len() - 1 {
        let e = len(sub(bez_at(b, u[i]), d[i]));
        let e2 = e * e;
        if e2 >= best.0 {
            best = (e2, i);
        }
    }
    best
}

/// A fitted curve and the range of data points it covers (inclusive).
type Fitted = (Bez, usize, usize);

/// One cubic for d[i0..=i1] with fixed end tangents, refined by Newton
/// reparameterisation; returns it if it stays within `tol` of every point.
fn try_single(d: &[Pt], t1: V, t2: V, tol: f64) -> Option<Bez> {
    let mut u = chord_params(d);
    let mut b = generate(d, &u, t1, t2);
    for _ in 0..8 {
        if max_err(d, &b, &u).0 < tol * tol {
            return Some(b);
        }
        u = u.iter().enumerate().map(|(i, &ui)| newton(&b, d[i], ui)).collect();
        b = generate(d, &u, t1, t2);
    }
    (max_err(d, &b, &u).0 < tol * tol).then_some(b)
}

/// Greedily merge neighboring curves while one cubic still fits their data.
fn merge_pass(chain: &[Pt], fitted: &mut Vec<Fitted>, tol: f64) {
    let mut changed = true;
    while changed && fitted.len() > 1 {
        changed = false;
        let mut k = 0;
        while k + 1 < fitted.len() {
            let (a, a0, _) = fitted[k];
            let (b, _, b1) = fitted[k + 1];
            let t1 = norm(sub(a[1], a[0]));
            let t2 = norm(sub(b[2], b[3]));
            if len(t1) > 0.5 && len(t2) > 0.5 && b1 > a0 + 1 {
                if let Some(m) = try_single(&chain[a0..=b1], t1, t2, tol) {
                    fitted[k] = (m, a0, b1);
                    fitted.remove(k + 1);
                    changed = true;
                    continue;
                }
            }
            k += 1;
        }
    }
}

/// `reach`: how many points to each side a direction in the middle is taken from.
#[allow(clippy::too_many_arguments)]
fn fit_range(d: &[Pt], base: usize, t1: V, t2: V, tol: f64, reach: usize, out: &mut Vec<Fitted>, depth: usize) {
    let n = d.len();
    if n == 2 {
        let dist = d[0].dist(d[1]) / 3.0;
        out.push(([d[0], add(d[0], t1, dist), add(d[1], t2, dist), d[1]], base, base + 1));
        return;
    }
    let mut u = chord_params(d);
    let mut b = generate(d, &u, t1, t2);
    let (mut e, mut split) = max_err(d, &b, &u);
    let tol2 = tol * tol;
    if e < tol2 {
        out.push((b, base, base + n - 1));
        return;
    }
    if e < tol2 * 16.0 {
        for _ in 0..6 {
            u = u.iter().enumerate().map(|(i, &ui)| newton(&b, d[i], ui)).collect();
            b = generate(d, &u, t1, t2);
            let r = max_err(d, &b, &u);
            e = r.0;
            split = r.1;
            if e < tol2 {
                out.push((b, base, base + n - 1));
                return;
            }
        }
    }
    if depth > 40 {
        out.push((b, base, base + n - 1));
        return;
    }
    let split = split.clamp(1, n - 2);
    let r = reach.min(split).min(n - 1 - split);
    let tc = norm(sub(d[split - r], d[split + r]));
    let tc = if len(tc) < 0.5 { norm(sub(d[split - 1], d[split])) } else { tc };
    fit_range(&d[..=split], base, t1, tc, tol, reach, out, depth + 1);
    fit_range(&d[split..], base + split, neg(tc), t2, tol, reach, out, depth + 1);
}

/// Insert points so no gap exceeds `step` (errors are only measured at data points).
fn densify(pts: &[Pt], step: f64) -> Vec<Pt> {
    let mut out = vec![pts[0]];
    for w in pts.windows(2) {
        let n = (w[0].dist(w[1]) / step).ceil().max(1.0) as usize;
        for k in 1..=n {
            let t = k as f64 / n as f64;
            out.push(Pt::new(w[0].x + (w[1].x - w[0].x) * t, w[0].y + (w[1].y - w[0].y) * t));
        }
    }
    out.dedup_by(|a, b| a.dist(*b) < 1e-9);
    out
}

/// Taubin λ|μ smoothing (removes pixel / sampling noise without shrinking
/// curves). Points flagged in `fixed` (corners, open ends) don't move.
fn taubin(p: &mut [Pt], fixed: &[bool], closed: bool, iterations: usize) {
    let n = p.len();
    if n < 3 {
        return;
    }
    for it in 0..iterations * 2 {
        let f = if it % 2 == 0 { 0.5 } else { -0.53 };
        let prev = p.to_vec();
        for i in 0..n {
            if fixed[i] || (!closed && (i == 0 || i == n - 1)) {
                continue;
            }
            let (a, b) = (prev[(i + n - 1) % n], prev[(i + 1) % n]);
            p[i].x += f * ((a.x + b.x) / 2.0 - prev[i].x);
            p[i].y += f * ((a.y + b.y) / 2.0 - prev[i].y);
        }
    }
}

/// Indices of corners: points where the direction over a short window turns
/// by more than `angle` degrees (non-maximum suppressed).
fn corners(p: &[Pt], closed: bool, window: f64, angle: f64) -> Vec<usize> {
    let n = p.len();
    let idx = |i: isize| -> Option<usize> {
        if closed { Some(i.rem_euclid(n as isize) as usize) } else if i >= 0 && (i as usize) < n { Some(i as usize) } else { None }
    };
    // walk along the polyline until `window` mm away
    let reach = |i: usize, dir: isize| -> Option<usize> {
        let mut j = i as isize;
        let mut acc = 0.0;
        for _ in 0..n {
            let a = idx(j)?;
            let b = idx(j + dir)?;
            acc += p[a].dist(p[b]);
            j += dir;
            if acc >= window {
                return Some(b);
            }
        }
        idx(j)
    };
    let mut turn = vec![0.0f64; n];
    for i in 0..n {
        let (Some(a), Some(b)) = (reach(i, -1), reach(i, 1)) else { continue };
        let (v1, v2) = (norm(sub(p[i], p[a])), norm(sub(p[b], p[i])));
        if len(v1) < 0.5 || len(v2) < 0.5 {
            continue;
        }
        turn[i] = dot(v1, v2).clamp(-1.0, 1.0).acos().to_degrees();
    }
    let mut out = Vec::new();
    for i in 0..n {
        if turn[i] < angle {
            continue;
        }
        // keep only the sharpest point within the window
        let mut is_max = true;
        for d in [-1isize, 1] {
            let mut j = i as isize;
            let mut acc = 0.0;
            loop {
                let (Some(a), Some(b)) = (idx(j), idx(j + d)) else { break };
                acc += p[a].dist(p[b]);
                if acc > window || b == i {
                    break;
                }
                if turn[b] > turn[i] || (turn[b] == turn[i] && b < i) {
                    is_max = false;
                    break;
                }
                j += d;
            }
        }
        if is_max {
            out.push(i);
        }
    }
    out
}

/// Fit one polyline. Returns Bézier nodes (corners have independent handles).
pub fn fit_polyline(pts: &[Pt], closed: bool, o: FitOptions) -> Option<(Vec<CurveNode>, bool)> {
    let mut src: Vec<Pt> = pts.to_vec();
    src.dedup_by(|a, b| a.dist(*b) < 1e-9);
    if closed && src.len() > 2 && src[0].dist(src[src.len() - 1]) < 1e-9 {
        src.pop();
    }
    if src.len() < 3 {
        return None;
    }
    let tol = o.tolerance.max(1e-4);
    let mut ring = src.clone();
    if closed {
        ring.push(src[0]);
    }
    let d = densify(&ring, tol * 2.0);
    let mut dd: Vec<Pt> = if closed { d[..d.len() - 1].to_vec() } else { d.clone() };
    let window = (tol * 6.0).max(0.25);
    let mut cs = corners(&dd, closed, window, o.corner_angle);
    if !closed {
        cs.retain(|&i| i != 0 && i != dd.len() - 1);
    }
    // smooth away sampling noise (pixel staircases from tracing), corners pinned
    let mut fixed = vec![false; dd.len()];
    cs.iter().for_each(|&i| fixed[i] = true);
    taubin(&mut dd, &fixed, closed, 4);
    let dd = &dd[..];
    // segments between corners (a closed path with no corner is split at 0 but kept smooth)
    let chains: Vec<Vec<Pt>> = if closed {
        if cs.is_empty() {
            let mut c = dd.to_vec();
            c.push(dd[0]);
            vec![c]
        } else {
            (0..cs.len())
                .map(|k| {
                    let (a, b) = (cs[k], cs[(k + 1) % cs.len()]);
                    let mut c = Vec::new();
                    let mut i = a;
                    loop {
                        c.push(dd[i]);
                        if i == b && c.len() > 1 {
                            break;
                        }
                        i = (i + 1) % dd.len();
                        if c.len() > dd.len() + 1 {
                            break;
                        }
                    }
                    c
                })
                .collect()
        }
    } else {
        let mut bounds = vec![0];
        bounds.extend(cs.iter().copied());
        bounds.push(dd.len() - 1);
        bounds.windows(2).map(|w| dd[w[0]..=w[1]].to_vec()).collect()
    };
    nodes_of(&chains, closed, closed && cs.is_empty(), tol, 1)
}

/// The Bézier nodes along `chains`, the pieces between corners. `smooth_loop`: one piece, back to where it starts, with
/// no corner there. `reach`: how many points directions are taken from, more where the points themselves are uneven.
pub(crate) fn nodes_of(chains: &[Vec<Pt>], closed: bool, smooth_loop: bool, tol: f64, reach: usize) -> Option<(Vec<CurveNode>, bool)> {
    let mut beziers: Vec<(Bez, bool)> = Vec::new(); // (curve, ends at a corner)
    for (ci, chain) in chains.iter().enumerate() {
        if chain.len() < 2 {
            continue;
        }
        let (t1, t2) = if smooth_loop {
            let (n, r) = (chain.len() - 1, reach.min((chain.len() - 1) / 2).max(1));
            let t = norm(sub(chain[r], chain[n - r]));
            (t, neg(t))
        } else {
            let (n, r) = (chain.len() - 1, reach.min(chain.len() - 1));
            (norm(sub(chain[r], chain[0])), norm(sub(chain[n - r], chain[n])))
        };
        let mut fitted = Vec::new();
        fit_range(chain, 0, t1, t2, tol, reach, &mut fitted, 0);
        merge_pass(chain, &mut fitted, tol);
        let last = fitted.len();
        for (k, (b, _, _)) in fitted.into_iter().enumerate() {
            let at_corner = k + 1 == last && !smooth_loop && (closed || ci + 1 < chains.len());
            beziers.push((b, at_corner));
        }
    }
    if beziers.is_empty() {
        return None;
    }
    // straight segments: drop handles that sit on the chord
    let straight = |b: &Bez| {
        let chord = sub(b[3], b[0]);
        let l = len(chord);
        if l < 1e-9 {
            return true;
        }
        let off = |p: Pt| ((p.x - b[0].x) * chord.1 - (p.y - b[0].y) * chord.0).abs() / l;
        let along = |p: Pt| dot(sub(p, b[0]), chord) / (l * l);
        off(b[1]) <= tol * 0.5 && off(b[2]) <= tol * 0.5 && (0.0..=1.0).contains(&along(b[1])) && (0.0..=1.0).contains(&along(b[2]))
    };
    let first_corner = !smooth_loop && closed;
    let mut nodes = vec![CurveNode { x: beziers[0].0[0].x, y: beziers[0].0[0].y, cin: None, out: None, smooth: !first_corner && closed }];
    for (b, at_corner) in &beziers {
        let s = straight(b);
        if !s {
            nodes.last_mut().unwrap().out = Some(b[1]);
        }
        nodes.push(CurveNode { x: b[3].x, y: b[3].y, cin: if s { None } else { Some(b[2]) }, out: None, smooth: !at_corner });
    }
    if closed {
        // the last node is the first one again: merge
        let last = nodes.pop().unwrap();
        nodes[0].cin = last.cin;
        nodes[0].smooth = last.smooth || smooth_loop;
    }
    // merge consecutive straight segments that line up (one long edge, not several)
    let mut i = 0;
    while nodes.len() > 3 && i < nodes.len() {
        let n = nodes.len();
        let (a, b, c) = ((i + n - 1) % n, i, (i + 1) % n);
        let interior = closed || (i > 0 && i < n - 1);
        let straight_in = nodes[a].out.is_none() && nodes[b].cin.is_none();
        let straight_out = nodes[b].out.is_none() && nodes[c].cin.is_none();
        if interior && straight_in && straight_out {
            let (pa, pb, pc) = (Pt::new(nodes[a].x, nodes[a].y), Pt::new(nodes[b].x, nodes[b].y), Pt::new(nodes[c].x, nodes[c].y));
            let chord = sub(pc, pa);
            let l = len(chord);
            let off = if l < 1e-12 { 0.0 } else { ((pb.x - pa.x) * chord.1 - (pb.y - pa.y) * chord.0).abs() / l };
            if off <= tol * 0.5 && dot(sub(pb, pa), chord) > 0.0 && dot(sub(pc, pb), chord) > 0.0 {
                nodes.remove(b);
                continue;
            }
        }
        i += 1;
    }
    if !closed {
        nodes[0].smooth = false;
        nodes.last_mut().unwrap().smooth = false;
    }
    Some((nodes, closed))
}

/// Fit every path; paths that can't be fitted are returned unchanged.
pub fn fit_paths(paths: &[Path], o: FitOptions) -> Vec<Path> {
    paths
        .iter()
        .map(|p| {
            let src = p.resolved(o.tolerance * 0.25);
            match fit_polyline(&src.pts, p.closed, o) {
                Some((nodes, closed)) => {
                    let curved = nodes.iter().any(|n| n.cin.is_some() || n.out.is_some());
                    let pts = flatten_nodes(&nodes, closed, 0.02);
                    Path { pts, closed, nodes: curved.then_some(nodes) }
                }
                None => p.clone(),
            }
        })
        .collect()
}

fn point_segment_distance(p: Pt, a: Pt, b: Pt) -> f64 {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let d = dx * dx + dy * dy;
    if d <= 1e-24 { return p.dist(a); }
    let t = (((p.x - a.x) * dx + (p.y - a.y) * dy) / d).clamp(0.0, 1.0);
    p.dist(Pt::new(a.x + t * dx, a.y + t * dy))
}

// A segment inside the tolerance capsule of one target segment is wholly inside it.
// Subdivide when it spans several capsules. Exhausting the work budget rejects the fit.
fn segment_near(a: Pt, b: Pt, target: &[(Pt, Pt)], tol: f64, depth: u8, budget: &mut usize) -> bool {
    if *budget < target.len() { return false; }
    *budget -= target.len();
    if target.iter().any(|&(c, d)| point_segment_distance(a, c, d) <= tol && point_segment_distance(b, c, d) <= tol) {
        return true;
    }
    if depth >= 16 { return false; }
    let m = Pt::new((a.x + b.x) * 0.5, (a.y + b.y) * 0.5);
    segment_near(a, m, target, tol, depth + 1, budget) && segment_near(m, b, target, tol, depth + 1, budget)
}

fn segments(pts: &[Pt], closed: bool) -> Vec<(Pt, Pt)> {
    let mut out: Vec<_> = pts.windows(2).map(|w| (w[0], w[1])).collect();
    if closed && pts.len() > 2 { out.push((pts[pts.len() - 1], pts[0])); }
    out
}

/// Smooth the supplied editable anchors without adding nodes. The caller supplies the
/// optimized paths. Paths that cannot be verified within the work budget are retained.
pub fn smooth_paths(paths: &[Path], tolerance: f64, strength: f64, corner_angle: f64) -> Vec<Path> {
    if !tolerance.is_finite() || tolerance <= 0.0 || !strength.is_finite() || strength <= 0.0 || !corner_angle.is_finite() {
        return paths.to_vec();
    }
    paths.iter().map(|p| {
        let flat_tol = (tolerance * 0.1).max(1e-8);
        let src = p.resolved(flat_tol);
        if src.pts.len() < 3 || src.pts.len() > 12000 || src.pts.iter().any(|q| !q.x.is_finite() || !q.y.is_finite()) { return p.clone(); }
        let anchors: Vec<CurveNode> = p.nodes.clone().unwrap_or_else(|| src.pts.iter().map(|q| CurveNode { x: q.x, y: q.y, ..Default::default() }).collect());
        if anchors.len() < 3 { return p.clone(); }
        let n = anchors.len();
        let original = segments(&src.pts, p.closed);
        for attempt in 0..5 {
            let amount = strength.clamp(0.0, 1.0) * 0.5_f64.powi(attempt);
            let mut nodes = anchors.clone();
            let mut changed = false;
            for i in 0..n {
                if !p.closed && (i == 0 || i == n - 1) { continue; }
                let prev = anchors[(i + n - 1) % n];
                let cur = anchors[i];
                let next = anchors[(i + 1) % n];
                let (a, b, c) = (Pt::new(prev.x, prev.y), Pt::new(cur.x, cur.y), Pt::new(next.x, next.y));
                let (l, r) = (a.dist(b), b.dist(c));
                let chord = sub(c, a);
                let chord_len = len(chord);
                if l < 1e-12 || r < 1e-12 || chord_len < 1e-12 { continue; }
                let turn = dot(norm(sub(b, a)), norm(sub(c, b))).clamp(-1.0, 1.0).acos().to_degrees();
                if turn >= corner_angle.clamp(1.0, 180.0) || (turn < 1e-7 && cur.cin.is_none() && cur.out.is_none()) { continue; }
                let tangent = norm(chord);
                let t = (dot(sub(b, a), chord) / (chord_len * chord_len)).clamp(0.0, 1.0);
                let projected = add(a, chord, t);
                let distance = b.dist(projected);
                let shift = (amount * 0.5).min(tolerance * 0.25 / distance.max(1e-15));
                let moved = Pt::new(b.x + (projected.x - b.x) * shift, b.y + (projected.y - b.y) * shift);
                let blend_handle = |old: Option<Pt>, desired: Pt| {
                    let old = old.map(|h| Pt::new(h.x + moved.x - b.x, h.y + moved.y - b.y)).unwrap_or(moved);
                    Some(Pt::new(old.x + (desired.x - old.x) * amount, old.y + (desired.y - old.y) * amount))
                };
                nodes[i].x = moved.x; nodes[i].y = moved.y;
                nodes[i].cin = blend_handle(cur.cin, add(moved, tangent, -l / 3.0));
                nodes[i].out = blend_handle(cur.out, add(moved, tangent, r / 3.0));
                nodes[i].smooth = true;
                changed = true;
            }
            if !changed { return p.clone(); }
            let pts = flatten_nodes(&nodes, p.closed, flat_tol);
            let candidate = segments(&pts, p.closed);
            let mut budget = 12_000_000;
            let limit = tolerance * 0.8;
            let close = !candidate.is_empty() && original.iter().all(|&(a, b)| segment_near(a, b, &candidate, limit, 0, &mut budget))
                && candidate.iter().all(|&(a, b)| segment_near(a, b, &original, limit, 0, &mut budget));
            if close { return Path { pts, closed: p.closed, nodes: Some(nodes) }; }
        }
        p.clone()
    }).collect()
}

#[cfg(test)]
mod smoothing_tests {
    use super::*;

    #[test]
    fn smoothing_is_optional_and_keeps_open_ends() {
        let pts: Vec<_> = (0..21).map(|i| Pt::new(i as f64 * 0.2, if i % 2 == 0 { 0.0 } else { 0.03 })).collect();
        let p = Path { pts: pts.clone(), closed: false, nodes: None };
        assert!(smooth_paths(&[p.clone()], 0.15, 0.0, 80.0)[0].nodes.is_none());
        let result = smooth_paths(&[p], 0.15, 0.8, 80.0).remove(0);
        let nodes = result.nodes.expect("a smooth fit");
        assert_eq!(nodes.len(), pts.len());
        assert_eq!(Pt::new(nodes[0].x, nodes[0].y), pts[0]);
        let last = nodes.last().unwrap();
        assert_eq!(Pt::new(last.x, last.y), *pts.last().unwrap());
    }

    #[test]
    fn smoothing_preserves_sharp_corners() {
        let p = Path { closed: true, nodes: None, pts: vec![
            Pt::new(0.0, 0.0), Pt::new(2.0, 0.0), Pt::new(2.0, 2.0), Pt::new(0.0, 2.0),
        ] };
        let result = smooth_paths(&[p.clone()], 0.1, 1.0, 50.0).remove(0);
        assert_eq!(result.pts, p.pts);
    }

    #[test]
    fn rejects_distant_segments() {
        let target = [(Pt::new(0.0, 0.0), Pt::new(1.0, 0.0))];
        assert!(!segment_near(Pt::new(0.0, 2.0), Pt::new(1.0, 2.0), &target, 0.1, 0, &mut 1000));
    }
}
