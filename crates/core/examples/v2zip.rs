//! Write the X1 job zip PiLight would build for a 30×30 mm square (diagnostics).
use pilight_core::machine::presets;
use pilight_core::plan::{Job, Mv, Section};
fn main() {
    let out = std::env::args().nth(1).unwrap();
    let m = presets().into_iter().find(|m| m.id == "xtool-x1").unwrap();
    let mv = |x: f64, y: f64, p: f64, r: bool| Mv { x, y, power: p, feed: 6000.0, rapid: r };
    let mut job = Job::default();
    job.sections.push(Section { layer: Default::default(), depth: 0.0, repeat: 1, moves: vec![
        mv(250.0, 100.0, 0.0, true), mv(280.0, 100.0, 0.02, false), mv(280.0, 130.0, 0.02, false),
        mv(250.0, 130.0, 0.02, false), mv(250.0, 100.0, 0.02, false)].into() });
    std::fs::write(&out, pilight_core::xtool_v2::build_job_zip(&job, &m, Default::default()).unwrap()).unwrap();
}
