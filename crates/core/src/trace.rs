//! Bitmap → vector tracing (used for "Trace image" and for converting text
//! rendered by the UI into cut-ready outlines).

use std::collections::HashMap;

use crate::geom::{polygon_area, rdp_closed};
use crate::model::{Path, Pt};

/// Trace the dark regions (gray < threshold) of a bitmap into closed loops.
/// The result is in pixel units; `map` converts each pixel coordinate to mm.
pub fn trace(
    gray: &[f32],
    w: usize,
    h: usize,
    threshold: f32,
    simplify_px: f64,
    map: impl Fn(f64, f64) -> Pt,
) -> Vec<Path> {
    let inside = |x: i64, y: i64| -> bool {
        x >= 0 && y >= 0 && (x as usize) < w && (y as usize) < h && gray[y as usize * w + x as usize] < threshold
    };
    let vw = w + 1;
    let key = |x: usize, y: usize| y * vw + x;
    let mut out: HashMap<usize, Vec<usize>> = HashMap::new();
    let mut add = |a: usize, b: usize| out.entry(a).or_default().push(b);

    // Follow pixel cracks; each boundary edge is directed so loops close.
    for y in 0..h {
        for x in 0..w {
            let (xi, yi) = (x as i64, y as i64);
            if !inside(xi, yi) {
                continue;
            }
            if !inside(xi, yi - 1) {
                add(key(x + 1, y), key(x, y));
            }
            if !inside(xi - 1, yi) {
                add(key(x, y), key(x, y + 1));
            }
            if !inside(xi, yi + 1) {
                add(key(x, y + 1), key(x + 1, y + 1));
            }
            if !inside(xi + 1, yi) {
                add(key(x + 1, y + 1), key(x + 1, y));
            }
        }
    }

    let mut starts: Vec<usize> = out.keys().copied().collect();
    starts.sort_unstable();
    let mut paths = Vec::new();
    for s in starts {
        loop {
            let Some(first) = out.get_mut(&s).and_then(|v| v.pop()) else { break };
            let mut loop_keys = vec![s];
            let mut cur = first;
            let mut guard = 0usize;
            while cur != s && guard < 10_000_000 {
                loop_keys.push(cur);
                match out.get_mut(&cur).and_then(|v| v.pop()) {
                    Some(n) => cur = n,
                    None => break,
                }
                guard += 1;
            }
            // drop collinear vertices before simplifying
            let raw: Vec<Pt> = loop_keys.iter().map(|k| Pt::new((k % vw) as f64, (k / vw) as f64)).collect();
            let n = raw.len();
            let mut corners = Vec::with_capacity(n / 2);
            for i in 0..n {
                let a = raw[(i + n - 1) % n];
                let b = raw[i];
                let c = raw[(i + 1) % n];
                if (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) != 0.0 {
                    corners.push(b);
                }
            }
            if corners.len() < 3 || polygon_area(&corners).abs() < 2.0 {
                continue;
            }
            let simp = if simplify_px > 0.0 { rdp_closed(&corners, simplify_px) } else { corners };
            if simp.len() < 3 {
                continue;
            }
            paths.push(Path::new(simp.into_iter().map(|p| map(p.x, p.y)).collect(), true));
        }
    }
    paths
}

/// Trace the dark regions with curves: the edge is found between the pixels, from how dark they are on each side of it,
/// so it doesn't follow their steps, and sharp corners stay sharp. `close`: how near to stay to an edge with soft pixels, in
/// pixels ([`SMOOTH`] or [`EXACT`]); `finest`: details smaller than this, in pixels, needn't be kept.
pub fn curves(gray: &[f32], w: usize, h: usize, threshold: f32, close: f64, finest: f64, map: impl Fn(f64, f64) -> Pt) -> Vec<Path> {
    let at = |x: i64, y: i64| (x >= 0 && y >= 0 && x < w as i64 && y < h as i64).then(|| gray[y as usize * w + x as usize]);
    let dark = |x: i64, y: i64| at(x, y).is_some_and(|g| g < threshold);
    // each step along the pixels' edges has a dark pixel on its left (y down) and a light one on its right
    let step = |x: i64, y: i64, d: usize| -> Option<(i64, i64, i64, i64)> {
        let (l, r) = [((x, y - 1), (x, y)), ((x, y), (x - 1, y)), ((x - 1, y), (x - 1, y - 1)), ((x - 1, y - 1), (x, y - 1))][d];
        (dark(l.0, l.1) && !dark(r.0, r.1)).then_some((l.0, l.1, r.0, r.1))
    };
    const D: [(i64, i64); 4] = [(1, 0), (0, 1), (-1, 0), (0, -1)];
    let mut seen = vec![false; w * h]; // steps to the right, by the dark pixel above them: every loop has one
    let mut out = Vec::new();
    for y0 in 1..=h as i64 {
        for x0 in 0..w as i64 {
            if seen[(y0 - 1) as usize * w + x0 as usize] || step(x0, y0, 0).is_none() {
                continue;
            }
            let (mut x, mut y, mut d) = (x0, y0, 0);
            let (mut pts, mut area, mut even) = (Vec::new(), 0, 0);
            loop {
                let (ax, ay, bx, by) = step(x, y, d).expect("the edge goes on");
                if d == 0 {
                    seen[ay as usize * w + ax as usize] = true;
                }
                // where between the two pixels' centers it is as dark as the threshold; at the picture's edge, right there
                let t = match (at(ax, ay), at(bx, by)) {
                    (Some(a), Some(b)) => ((threshold - a) / (b - a).max(1e-6)).clamp(0.0, 1.0) as f64,
                    _ => 0.5,
                };
                even += usize::from((t - 0.5).abs() < 0.02);
                pts.push(Pt::new(ax as f64 + 0.5 + (bx - ax) as f64 * t, ay as f64 + 0.5 + (by - ay) as f64 * t));
                area += x * D[d].1 - y * D[d].0;
                x += D[d].0;
                y += D[d].1;
                if (x, y, d) == (x0, y0, 0) {
                    break;
                }
                // where dark pixels touch only at a corner, they stay apart
                d = [(d + 3) % 4, d, (d + 1) % 4].into_iter().find(|&n| step(x, y, n).is_some()).expect("the edge goes on");
                if (x, y, d) == (x0, y0, 0) {
                    break;
                }
            }
            if area.abs() < 4 {
                continue;
            }
            // only black and white: the edge is known to half a pixel at best
            let hard = even * 10 > pts.len() * 9;
            let tol = if hard { close.max(0.75) } else { close }.max(finest);
            if let Some(p) = curve(&pts, tol, hard, &map) {
                out.push(p);
            }
        }
    }
    out
}

/// How near curves stay to the edge, pixels: with few nodes, and as near as the pixels tell.
pub const SMOOTH: f64 = 0.5;
pub const EXACT: f64 = 0.12;

/// Is it (nearly) only black and white, such as pixel art or a QR code? Its edges are the pixels' own.
pub fn only_black_and_white(gray: &[f32]) -> bool {
    gray.iter().filter(|g| (0.02..0.98).contains(*g)).count() * 1000 < gray.len()
}

/// About how far apart the points are that curves are fitted to, pixels.
const EVERY: f64 = 0.8;

/// One outline as curves, from points about a pixel apart.
fn curve(raw: &[Pt], tol: f64, hard: bool, map: &impl Fn(f64, f64) -> Pt) -> Option<Path> {
    // points at even distances
    let n = raw.len();
    let total: f64 = (0..n).map(|i| raw[i].dist(raw[(i + 1) % n])).sum();
    let m = ((total / EVERY).round() as usize).max(8);
    let every = total / m as f64;
    if !(every > 1e-6) {
        return None;
    }
    let (mut p, mut i, mut from) = (Vec::with_capacity(m), 0, 0.0);
    for k in 0..m {
        let want = k as f64 * every;
        loop {
            let l = raw[i].dist(raw[(i + 1) % n]);
            if want <= from + l || i == n - 1 {
                let t = if l > 0.0 { ((want - from) / l).clamp(0.0, 1.0) } else { 0.0 };
                let (a, b) = (raw[i], raw[(i + 1) % n]);
                p.push(Pt::new(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t));
                break;
            }
            from += l;
            i += 1;
        }
    }
    let corners = corners(&p, every);
    let reach = ((tol * 8.0).clamp(4.0, 24.0) / every).round() as usize;
    let rounds = if hard { 12 } else { 3 };
    let chains: Vec<Vec<Pt>> = if corners.is_empty() {
        let mut c = even(&p, true, rounds);
        c.push(c[0]);
        vec![c]
    } else {
        (0..corners.len())
            .map(|k| {
                let ((a, pa), (b, pb)) = (corners[k], corners[(k + 1) % corners.len()]);
                let len = if b > a { b - a } else { b + m - a };
                // the points right at a corner are rounded off
                let mut c = vec![pa];
                c.extend((2..len.saturating_sub(1)).map(|j| p[(a + j) % m]));
                c.push(pb);
                // a straight side: nobody sees a bend this small, and the pixels' own unevenness is as much
                let (l, d) = (pa.dist(pb), (pb.x - pa.x, pb.y - pa.y));
                if l > 0.0 && c.iter().all(|q| ((q.x - pa.x) * d.1 - (q.y - pa.y) * d.0).abs() <= tol.max(if hard { 1.0 } else { 0.35 }) * l && (-l..=l * l + l).contains(&((q.x - pa.x) * d.0 + (q.y - pa.y) * d.1))) {
                    return vec![pa, pb];
                }
                even(&c, false, rounds)
            })
            .collect()
    };
    let (mut nodes, _) = crate::fit::nodes_of(&chains, true, corners.is_empty(), tol, reach)?;
    if nodes.len() < 2 {
        return None;
    }
    for q in &mut nodes {
        let to = |a: Pt| map(a.x, a.y);
        let o = to(Pt::new(q.x, q.y));
        (q.x, q.y, q.cin, q.out) = (o.x, o.y, q.cin.map(to), q.out.map(to));
    }
    // as fine as fitted curves elsewhere
    let (a, b) = (map(0.0, 0.0), map(1.0, 0.0));
    let pts = crate::model::flatten_nodes(&nodes, true, (a.dist(b) * tol * 0.5).min(0.02));
    let curved = nodes.iter().any(|q| q.cin.is_some() || q.out.is_some());
    (pts.len() > 2).then_some(Path { pts, closed: true, nodes: curved.then_some(nodes) })
}

/// The same points with their unevenness taken out, without shrinking what they go round (Taubin). Ends stay unless `ring`.
fn even(p: &[Pt], ring: bool, rounds: usize) -> Vec<Pt> {
    let (mut p, n) = (p.to_vec(), p.len());
    for f in [0.5, -0.53].repeat(rounds) {
        let was = p.clone();
        for i in if ring { 0..n } else { 1..n.saturating_sub(1).max(1) } {
            let (a, b) = (was[(i + n - 1) % n], was[(i + 1) % n]);
            p[i].x += f * ((a.x + b.x) / 2.0 - was[i].x);
            p[i].y += f * ((a.y + b.y) / 2.0 - was[i].y);
        }
    }
    p
}

/// The sharp corners of a ring of points: which point, and where the corner really is, as pixels round it off.
fn corners(p: &[Pt], every: f64) -> Vec<(usize, Pt)> {
    let n = p.len();
    let far = ((6.0 / every).round() as usize).min(n / 4).max(2);
    let turn = |i: usize, r: usize| {
        let (a, b, c) = (p[(i + n - r) % n], p[i], p[(i + r) % n]);
        let (u, v) = ((b.x - a.x, b.y - a.y), (c.x - b.x, c.y - b.y));
        (u.0 * v.1 - u.1 * v.0).atan2(u.0 * v.0 + u.1 * v.1).to_degrees().abs()
    };
    let turns: Vec<f64> = (0..n).map(|i| turn(i, far)).collect();
    // a corner turns as much close by; a small circle doesn't
    let is = |i: usize| turns[i] > 45.0 && turn(i, far.div_ceil(2)) > turns[i] * 0.7;
    let mut out: Vec<(usize, Pt)> = Vec::new();
    for i in 0..n {
        if !is(i) || (1..=far / 2).any(|k| turns[(i + k) % n] > turns[i] || turns[(i + n - k) % n] >= turns[i]) {
            continue;
        }
        // where the lines along both sides meet
        let side = |s: isize| {
            let q: Vec<Pt> = (2..=far as isize).map(|k| p[(i as isize + s * k).rem_euclid(n as isize) as usize]).collect();
            line(&q)
        };
        let ((a, u), (b, v)) = (side(-1), side(1));
        let det = u.0 * v.1 - u.1 * v.0;
        let mut at = p[i];
        if det.abs() > 0.3 {
            let t = ((b.x - a.x) * v.1 - (b.y - a.y) * v.0) / det;
            let q = Pt::new(a.x + u.0 * t, a.y + u.1 * t);
            if q.dist(p[i]) < 1.5 {
                at = q;
            }
        }
        out.push((i, at));
    }
    out
}

/// The line that fits points best: a point on it and its direction.
fn line(q: &[Pt]) -> (Pt, (f64, f64)) {
    let n = q.len() as f64;
    let c = Pt::new(q.iter().map(|p| p.x).sum::<f64>() / n, q.iter().map(|p| p.y).sum::<f64>() / n);
    let (mut xx, mut xy, mut yy) = (0.0, 0.0, 0.0);
    for p in q {
        let (x, y) = (p.x - c.x, p.y - c.y);
        xx += x * x;
        xy += x * y;
        yy += y * y;
    }
    let a = 0.5 * (2.0 * xy).atan2(xx - yy);
    (c, (a.cos(), a.sin()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn traces_square_with_hole() {
        let (w, h) = (20, 20);
        let mut g = vec![1.0f32; w * h];
        for y in 4..16 {
            for x in 4..16 {
                g[y * w + x] = 0.0;
            }
        }
        for y in 8..12 {
            for x in 8..12 {
                g[y * w + x] = 1.0;
            }
        }
        let p = trace(&g, w, h, 0.5, 0.5, |x, y| Pt::new(x, y));
        assert_eq!(p.len(), 2);
        assert!(p.iter().all(|q| q.pts.len() == 4));
    }

    /// A picture of `inside`, `soft` with smooth edges
    fn picture(n: usize, soft: bool, inside: impl Fn(f64, f64) -> bool) -> Vec<f32> {
        let k = if soft { 8 } else { 1 };
        let one = |x: usize, y: usize| {
            let c = (0..k * k).filter(|i| inside(x as f64 + ((i % k) as f64 + 0.5) / k as f64, y as f64 + ((i / k) as f64 + 0.5) / k as f64)).count();
            1.0 - c as f32 / (k * k) as f32
        };
        (0..n * n).map(|i| one(i % n, i / n)).collect()
    }
    fn traced(n: usize, soft: bool, inside: impl Fn(f64, f64) -> bool) -> Vec<Path> {
        curves(&picture(n, soft, inside), n, n, 0.5, SMOOTH, 0.0, Pt::new)
    }
    fn nodes(p: &Path) -> usize {
        p.nodes.as_ref().map_or(p.pts.len(), |n| n.len())
    }

    #[test]
    fn circles_are_round() {
        for (r, soft, off, most) in [(380.0, true, 0.5, 12), (380.0, false, 0.9, 24), (60.0, true, 0.5, 10), (60.0, false, 0.9, 16), (8.0, true, 0.4, 8), (8.0, false, 0.8, 10), (3.0, true, 0.4, 8)] {
            let n = (r * 2.0) as usize + 20;
            let c = n as f64 / 2.0 + 0.3;
            let l = traced(n, soft, |x, y| (x - c).hypot(y - c) < r);
            assert_eq!(l.len(), 1);
            let worst = l[0].pts.iter().map(|p| (p.dist(Pt::new(c, c)) - r).abs()).fold(0.0, f64::max);
            println!("circle {r} {soft}: {} nodes, {worst:.3} px off", nodes(&l[0]));
            assert!(worst < off && nodes(&l[0]) <= most, "{r} {soft}: {} nodes, {worst} off", nodes(&l[0]));
            // no steps: it never turns sharply
            assert!(l[0].nodes.as_ref().unwrap().iter().all(|q| q.smooth), "{r} {soft}");
        }
    }

    #[test]
    fn exact_is_nearer() {
        let g = picture(300, true, |x, y| (x - 150.3).hypot(y - 150.3) < 120.0);
        let l = curves(&g, 300, 300, 0.5, EXACT, 0.0, Pt::new);
        let worst = l[0].pts.iter().map(|p| (p.dist(Pt::new(150.3, 150.3)) - 120.0).abs()).fold(0.0, f64::max);
        assert!(l.len() == 1 && worst < 0.16 && nodes(&l[0]) < 50, "{worst} off, {} nodes", nodes(&l[0]));
        // straight sides are single lines there too
        let (s, c) = 8.5f64.to_radians().sin_cos();
        let l = curves(&picture(300, true, |x, y| { let (x, y) = (x - 150.2, y - 150.2); (x * c + y * s).abs() < 90.0 && (y * c - x * s).abs() < 30.0 }), 300, 300, 0.5, EXACT, 0.0, Pt::new);
        assert!(l.len() == 1 && nodes(&l[0]) == 4, "{} nodes", nodes(&l[0]));
        assert!(!only_black_and_white(&g) && only_black_and_white(&picture(300, false, |x, _| x < 100.0)));
    }

    #[test]
    fn corners_stay_sharp() {
        // squares, straight and turned
        for soft in [true, false] {
            for deg in [0.0f64, 7.0, 30.0, 45.0] {
                let (s, c) = deg.to_radians().sin_cos();
                let l = traced(300, soft, |x, y| { let (x, y) = (x - 150.2, y - 150.2); (x * c + y * s).abs() < 90.0 && (y * c - x * s).abs() < 90.0 });
                assert_eq!(l.len(), 1);
                let far = [(90.0, 90.0), (-90.0, 90.0), (-90.0, -90.0), (90.0, -90.0)].map(|(a, b): (f64, f64)| {
                    let q = Pt::new(150.2 + a * c - b * s, 150.2 + a * s + b * c);
                    l[0].pts.iter().map(|p| p.dist(q)).fold(f64::MAX, f64::min)
                }).into_iter().fold(0.0, f64::max);
                println!("square {deg} {soft}: {} nodes, corners {far:.3} px off", nodes(&l[0]));
                assert!(far < if soft { 0.4 } else { 1.0 } && nodes(&l[0]) <= if soft { 4 } else { 8 }, "{deg} {soft}: {} nodes, corner {far} off", nodes(&l[0]));
            }
        }
        // a picture dark up to its edge ends there
        let l = curves(&[0.0; 400], 20, 20, 0.5, SMOOTH, 0.0, Pt::new);
        assert!(l.len() == 1 && [(0.0, 0.0), (20.0, 20.0)].iter().all(|&(x, y)| l[0].pts.iter().any(|p| p.dist(Pt::new(x, y)) < 0.01)), "{:?}", l[0].pts);
    }

    #[test]
    fn holes_and_touching_dots() {
        let l = traced(100, true, |x, y| { let r = (x - 50.0).hypot(y - 50.0); (20.0..40.0).contains(&r) });
        assert_eq!(l.len(), 2);
        // two squares that touch at a corner stay two
        let l = traced(40, false, |x, y| (x < 20.0) == (y < 20.0) && x > 5.0 && y > 5.0 && x < 35.0 && y < 35.0);
        assert_eq!(l.len(), 2);
        assert!(traced(20, false, |x, y| (x - 5.5).abs() < 0.5 && (y - 5.5).abs() < 0.5).is_empty(), "a speck");
    }
}
