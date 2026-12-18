//! X1 test job: outline squares, one layer each, to check per-layer power and air
//! assist against xTool Studio's. Usage:
//!   cargo run -p pilight-core --example x1_layers_test -- <out.zip> <thickness> <x,y,size,power%,air%,speed mm/s>...
//! (air% 0 = air assist off)
use pilight_core::machine::presets;
use pilight_core::model::Layer;
use pilight_core::plan::{Job, Mv, Section};
use pilight_core::xtool_v2::{build_job_zip, x1_motor_gcode, Focus};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let out = &a[1];
    let thickness: f64 = a[2].parse().unwrap();
    let m = presets().into_iter().find(|m| m.id == "xtool-x1").unwrap();
    let mut job = Job::default();
    for spec in &a[3..] {
        let v: Vec<f64> = spec.split(',').map(|s| s.parse().unwrap()).collect();
        let (x, y, size, power, air, speed) = (v[0], v[1], v[2], v[3] / 100.0, v[4], v[5] * 60.0);
        let layer = Layer { air_assist: air > 0.0, air_level: air, ..Default::default() };
        let corners = [(x + size, y), (x + size, y + size), (x, y + size), (x, y)];
        let mut moves = vec![Mv { x, y, power: 0.0, feed: 30000.0, rapid: true }];
        moves.extend(corners.iter().map(|&(cx, cy)| Mv { x: cx, y: cy, power, feed: speed, rapid: false }));
        job.sections.push(Section { layer, depth: 0.0, repeat: 1, moves: moves.into() });
    }
    let focus = Focus { thickness, ..Default::default() };
    std::fs::write(out, build_job_zip(&job, &m, focus).unwrap()).unwrap();
    print!("{}", x1_motor_gcode(&job, &m, focus).unwrap());
}
