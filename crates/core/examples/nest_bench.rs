//! Times nesting on a few made-up sets and prints a fingerprint of each layout, to check that a change that should only
//! make it faster still packs the same: `cargo run --release -p pilight-core --example nest_bench`.
use pilight_core::model::{Path, Pt};
use pilight_core::nest::{nest, NestOptions, PackStyle};

fn blob(i: usize, n: usize, r: f64, wave: f64) -> Vec<Path> {
    vec![Path::new((0..n).map(|k| {
        let t = k as f64 / n as f64 * std::f64::consts::TAU;
        let rr = r * (1.0 + wave * (3.0 * t + i as f64).cos());
        Pt::new(rr * t.cos() * (1.0 + (i % 4) as f64 * 0.2), rr * t.sin())
    }).collect(), true)]
}

fn main() {
    let sets: Vec<(&str, Vec<Vec<Path>>)> = vec![
        ("12 shapes", (0..12).map(|i| blob(i, 120, 12.0 + (i % 5) as f64 * 5.0, 0.25)).collect()),
        ("60 shapes", (0..60).map(|i| blob(i, 80, 15.0 + (i % 7) as f64 * 4.0, 0.3)).collect()),
        ("60 the same", (0..60).map(|_| blob(1, 80, 20.0, 0.3)).collect()),
        ("200 small", (0..200).map(|i| blob(i, 40, 4.0 + (i % 6) as f64, 0.2)).collect()),
        ("8 detailed", (0..8).map(|i| blob(i, 4000, 30.0 + i as f64 * 3.0, 0.3)).collect()),
        ("too many", (0..90).map(|i| blob(i, 60, 22.0 + (i % 5) as f64 * 3.0, 0.3)).collect()),
    ];
    for (name, parts) in &sets {
        for style in [PackStyle::Keep, PackStyle::Right, PackStyle::Any] {
            let o = NestOptions { area_w: 430.0, area_h: 390.0, margin: 2.0, style, ..Default::default() };
            let mut best = f64::INFINITY;
            let mut print = 0u64;
            for _ in 0..3 {
                let t = std::time::Instant::now();
                let r = nest(parts, &o);
                best = best.min(t.elapsed().as_secs_f64());
                print = r.iter().flatten().flat_map(|p| [p.rotation, p.dx, p.dy]).fold(r.iter().flatten().count() as u64, |h, v| (h ^ v.to_bits()).wrapping_mul(0x100000001b3).rotate_left(17));
            }
            println!("{name:12} {:6} {:6.0} ms  {print:016x}", format!("{style:?}"), best * 1000.0);
        }
    }
}
