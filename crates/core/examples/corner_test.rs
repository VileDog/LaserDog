//! Write an X1 job that marks a 10 mm circle with a cross at each corner of the
//! work area (25 mm in from the edges), the middle of each edge and the center
//! (a 3×3 grid), to check the lid camera away from the center.
//! Usage: cargo run -p pilight-core --example corner_test -- <out.zip> <thickness mm> [power 0-1] [feed mm/min] [marks]
//! `marks`: which to burn, e.g. `BR` or `BL,FR` (BL BR FL FR M BM FM LM RM; default all).
//! Or set `GRID=x0,x1,nx,y0,y1,ny` for an nx × ny grid of marks named `G<col><row>` instead
//! (e.g. on one sheet). `SEGMENTS` sets the circle's segments (default 72; fewer keeps the job
//! small: the X1 never armed an 18 KB job). The marks are also written to `<out.zip>.spots`.
use pilight_core::machine::presets;
use pilight_core::plan::{Job, Mv, Section};
use pilight_core::xtool_v2::{build_job_zip, Focus};

/// Mark centers, in laser mm: corners (back-left, back-right, front-left, front-right), the
/// center, and the middle of each edge (back, front, left, right).
pub const SPOTS: [(&str, f64, f64); 9] = [
    ("BL", 25.0, 25.0), ("BR", 590.0, 25.0), ("FL", 25.0, 295.0), ("FR", 590.0, 295.0), ("M", 307.5, 160.0),
    ("BM", 307.5, 25.0), ("FM", 307.5, 295.0), ("LM", 25.0, 160.0), ("RM", 590.0, 160.0),
];

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let out = a.get(1).expect("out.zip");
    let thickness: f64 = a.get(2).expect("thickness mm").parse().unwrap();
    let power: f64 = a.get(3).and_then(|s| s.parse().ok()).unwrap_or(0.02);
    let feed: f64 = a.get(4).and_then(|s| s.parse().ok()).unwrap_or(6000.0);
    let only: Option<Vec<String>> = a.get(5).map(|s| s.split(',').map(str::to_string).collect());
    let m = presets().into_iter().find(|m| m.id == "xtool-x1").unwrap();
    let mv = |x: f64, y: f64, on: bool| Mv { x, y, power: if on { power } else { 0.0 }, feed, rapid: !on };
    let mut moves = Vec::new();
    let segments: usize = std::env::var("SEGMENTS").ok().and_then(|s| s.parse().ok()).unwrap_or(72);
    let spots: Vec<(String, f64, f64)> = match std::env::var("GRID") {
        Ok(g) => {
            let v: Vec<f64> = g.split(',').map(|s| s.parse().unwrap()).collect();
            let (nx, ny) = (v[2] as usize, v[5] as usize);
            let at = |a: f64, b: f64, i: usize, n: usize| if n < 2 { (a + b) / 2.0 } else { a + (b - a) * i as f64 / (n - 1) as f64 };
            (0..ny).flat_map(|j| (0..nx).map(move |i| (i, j))).map(|(i, j)| (format!("G{}{}", i + 1, j + 1), at(v[0], v[1], i, nx), at(v[3], v[4], j, ny))).collect()
        }
        Err(_) => SPOTS.iter().map(|&(n, x, y)| (n.to_string(), x, y)).collect(),
    };
    let mut count = 0;
    let mut listed = String::new();
    for (name, cx, cy) in spots {
        if only.as_ref().is_some_and(|o| !o.iter().any(|n| *n == name)) {
            continue;
        }
        count += 1;
        listed.push_str(&format!("{name} {cx} {cy}\n"));
        let r = 5.0;
        moves.push(mv(cx + r, cy, false));
        for i in 1..=segments {
            let t = i as f64 / segments as f64 * std::f64::consts::TAU;
            moves.push(mv(cx + r * t.cos(), cy + r * t.sin(), true));
        }
        moves.push(mv(cx - 7.0, cy, false));
        moves.push(mv(cx + 7.0, cy, true));
        moves.push(mv(cx, cy - 7.0, false));
        moves.push(mv(cx, cy + 7.0, true));
    }
    let mut job = Job::default();
    job.sections.push(Section { layer: Default::default(), depth: 0.0, repeat: 1, moves: moves.into() });
    let focus = Focus { thickness, ..Default::default() };
    let zip = build_job_zip(&job, &m, focus).unwrap();
    std::fs::write(out, &zip).unwrap();
    std::fs::write(format!("{out}.spots"), listed).unwrap();
    println!("wrote {out}: {} bytes, {count} marks, power {power}, feed {feed}, material {thickness} mm", zip.len());
}
