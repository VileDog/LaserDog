//! How full nesting gets each page when the parts take several: `cargo run --release -p pilight-core --example nest_pages`.
use pilight_core::model::{Path, Pt};
use pilight_core::nest::{nest, NestOptions, PackStyle};
use std::time::Instant;

fn poly(pts: &[(f64, f64)], s: f64) -> Vec<Path> {
    vec![Path::new(pts.iter().map(|p| Pt::new(p.0 * s, p.1 * s)).collect(), true)]
}

/// A two-headed arrow, 25 × 15.5 mm.
fn arrow(s: f64) -> Vec<Path> {
    poly(&[(0.0, 7.75), (7.5, 0.0), (7.5, 4.6), (17.5, 4.6), (17.5, 0.0), (25.0, 7.75), (17.5, 15.5), (17.5, 10.9), (7.5, 10.9), (7.5, 15.5)], s)
}

fn mixed(i: usize) -> Vec<Path> {
    let s = 0.7 + (i * 7 % 5) as f64 * 0.15;
    match i % 4 {
        0 => arrow(s * 1.3),
        1 => poly(&(0..10).map(|k| { let (r, a) = (if k % 2 == 0 { 15.0 } else { 6.5 }, k as f64 * 0.6283); (r * a.sin(), -r * a.cos()) }).collect::<Vec<_>>(), s),
        2 => poly(&(0..40).map(|k| { let t = k as f64 * 0.15708; (9.0 * t.cos(), 9.0 * t.sin()) }).collect::<Vec<_>>(), s),
        _ => poly(&[(0.0, 0.0), (24.0, 0.0), (24.0, 6.0), (6.0, 6.0), (6.0, 18.0), (0.0, 18.0)], s),
    }
}

fn area(p: &[Path]) -> f64 {
    let q = &p[0].pts;
    (0..q.len()).map(|i| { let (a, b) = (q[i], q[(i + 1) % q.len()]); a.x * b.y - b.x * a.y }).sum::<f64>().abs() / 2.0
}

fn main() {
    let arrows: Vec<_> = (0..116).map(|i| arrow(if i < 8 { 1.8 } else { 1.0 })).collect();
    for (name, parts, margin) in [("arrows", arrows.clone(), 0.5), ("arrows, 2 mm apart", arrows, 2.0), ("a mix", (0..120).map(mixed).collect(), 1.0)] {
        for style in [PackStyle::Any, PackStyle::Right, PackStyle::Keep] {
            let o = NestOptions { area_w: 106.0, area_h: 106.0, margin, style, fill: true };
            let mut left = parts.clone();
            let t = Instant::now();
            let mut pages = Vec::new();
            while !left.is_empty() {
                let r = nest(&left, &o);
                let on: f64 = left.iter().zip(&r).filter(|(_, p)| p.is_some()).map(|(p, _)| area(p)).sum();
                let n = r.iter().flatten().count();
                if n == 0 { break }
                pages.push(format!("{n} ({:.0}%)", on / 112.36));
                left = left.into_iter().zip(&r).filter(|(_, p)| p.is_none()).map(|(p, _)| p).collect();
            }
            println!("{name}, {style:?}: {} pages in {:.1} s: {}", pages.len(), t.elapsed().as_secs_f64(), pages.join(", "));
        }
    }
}
