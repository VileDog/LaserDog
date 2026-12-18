//! How much better nesting gets the longer it runs: `cargo run --release -p pilight-core --example nest_improve [seconds]`.
use pilight_core::model::{Path, Pt};
use pilight_core::nest::{improve, nest, NestOptions, PackStyle, Placement};
use std::sync::Mutex;
use std::time::Instant;

fn poly(pts: &[(f64, f64)], s: f64) -> Vec<Path> {
    vec![Path::new(pts.iter().map(|p| Pt::new(p.0 * s, p.1 * s)).collect(), true)]
}

/// Decorations: stars, trees, hearts, bells (roughly), canes and rings.
fn ornament(i: usize) -> Vec<Path> {
    let s = 0.7 + (i * 7 % 5) as f64 * 0.15;
    let round = |n: usize, f: &dyn Fn(f64) -> (f64, f64)| (0..n).map(|k| f(k as f64 / n as f64 * std::f64::consts::TAU)).collect::<Vec<_>>();
    match i % 6 {
        0 => poly(&(0..10).map(|k| { let (r, a) = (if k % 2 == 0 { 30.0 } else { 13.0 }, k as f64 * 0.6283); (r * a.sin(), -r * a.cos()) }).collect::<Vec<_>>(), s),
        1 => poly(&[(0.0, -40.0), (14.0, -18.0), (8.0, -18.0), (22.0, 4.0), (14.0, 4.0), (30.0, 28.0), (5.0, 28.0), (5.0, 38.0), (-5.0, 38.0), (-5.0, 28.0), (-30.0, 28.0), (-14.0, 4.0), (-22.0, 4.0), (-8.0, -18.0), (-14.0, -18.0)], s),
        2 => poly(&round(60, &|t| (1.7 * 16.0 * t.sin().powi(3), -1.7 * (13.0 * t.cos() - 5.0 * (2.0 * t).cos() - 2.0 * (3.0 * t).cos() - (4.0 * t).cos()))), s),
        3 => poly(&[(-6.0, -30.0), (6.0, -30.0), (14.0, -20.0), (17.0, 8.0), (27.0, 20.0), (27.0, 25.0), (-27.0, 25.0), (-27.0, 20.0), (-17.0, 8.0), (-14.0, -20.0)], s),
        4 => poly(&[(-5.0, 40.0), (5.0, 40.0), (5.0, -20.0), (12.0, -28.0), (20.0, -20.0), (20.0, -10.0), (30.0, -10.0), (30.0, -24.0), (18.0, -38.0), (4.0, -38.0), (-5.0, -26.0)], s),
        _ => poly(&round(48, &|t| (22.0 * t.cos(), 22.0 * t.sin())), s),
    }
}

fn size(parts: &[Vec<Path>], r: &[Option<Placement>]) -> (f64, f64, usize) {
    let mut b = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for (part, p) in parts.iter().zip(r) {
        let Some(p) = p else { continue };
        let pts: Vec<Pt> = part.iter().flat_map(|q| q.pts.iter().copied()).collect();
        let e = pts.iter().fold((f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY), |b, q| (b.0.min(q.x), b.1.min(q.y), b.2.max(q.x), b.3.max(q.y)));
        let (cx, cy, (s, c)) = ((e.0 + e.2) / 2.0, (e.1 + e.3) / 2.0, p.rotation.to_radians().sin_cos());
        for q in pts {
            let (x, y) = (cx + (q.x - cx) * c - (q.y - cy) * s + p.dx, cy + (q.x - cx) * s + (q.y - cy) * c + p.dy);
            b = (b.0.min(x), b.1.min(y), b.2.max(x), b.3.max(y));
        }
    }
    (b.2 - b.0, b.3 - b.1, r.iter().flatten().count())
}

fn main() {
    let secs: f64 = std::env::args().nth(1).and_then(|a| a.parse().ok()).unwrap_or(20.0);
    let only: Option<usize> = std::env::args().nth(2).and_then(|a| a.parse().ok());
    for (n, style, area) in [(12, PackStyle::Any, 600.0), (30, PackStyle::Any, 600.0), (30, PackStyle::Keep, 600.0), (80, PackStyle::Any, 900.0), (60, PackStyle::Any, 330.0)] {
        if only.is_some_and(|o| o != n) { continue }
        let parts: Vec<_> = (0..n).map(ornament).collect();
        let o = NestOptions { area_w: area, area_h: area, margin: 2.0, style, ..Default::default() };
        let (w, h, fit) = size(&parts, &nest(&parts, &o));
        let was = w * h;
        println!("{n} parts, {style:?}, {area} mm: {w:.0} × {h:.0}, {fit} fit");
        let t = Instant::now();
        let last = Mutex::new((0.0, 0.0, 0, 0.0, 0));
        improve(&parts, &o, None, || t.elapsed().as_secs_f64() < secs, |r| {
            let (w, h, fit) = size(&parts, &r);
            let mut l = last.lock().unwrap();
            let at = t.elapsed().as_secs_f64();
            for mark in [1.0, 3.0, 10.0] {
                if l.3 < mark && at >= mark && l.4 > 0 { println!("   by {mark:2.0} s: {:.1}% smaller, {} fit", (1.0 - l.0 * l.1 / was) * 100.0, l.2) }
            }
            *l = (w, h, fit, at, l.4 + 1);
        });
        let l = last.lock().unwrap();
        println!("   end: {:.0} × {:.0}, {:.1}% smaller, {} fit; {} steps, the last after {:.1} s", l.0, l.1, (1.0 - l.0 * l.1 / was) * 100.0, l.2, l.4, l.3);
    }
}
