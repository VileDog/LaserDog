//! Planner and job-file findings 16–19 of the review of 2026-12-12.

use pilight_core::bsl;
use pilight_core::machine::{self, Machine, StartFrom, StartMode};
use pilight_core::model::*;
use pilight_core::plan::{self, Job};
use pilight_core::{generate, xtool_gs, xtool_p3, ImageStore};

fn preset(id: &str) -> Machine {
    machine::presets().into_iter().find(|m| m.id == id).unwrap()
}
fn p3() -> Machine {
    let mut m = preset("xtool-p2");
    (m.bed_w, m.bed_h) = (915.0, 458.0);
    m.options.insert("rasterRules".into(), "pSeries".into());
    m.options.insert("jobFormat".into(), "gcode".into());
    m
}
fn rect(x: f64, y: f64, w: f64, h: f64) -> Item {
    Item::Vector(VectorItem {
        id: "1".into(),
        layer_id: "f".into(),
        name: "r".into(),
        paths: vec![Path::new(vec![Pt::new(x, y), Pt::new(x + w, y), Pt::new(x + w, y + h), Pt::new(x, y + h)], true)],
    })
}
fn fill(outline: bool) -> Layer {
    Layer {
        id: "f".into(), name: "f".into(), mode: LayerMode::Fill, speed: 300.0, power_max: 20.0, interval: 0.5,
        outline, outline_speed: 10.0, outline_power: 80.0, ..Default::default()
    }
}
fn doc(l: Layer, it: Item) -> Doc {
    Doc { layers: vec![l], items: vec![it], ..Default::default() }
}
fn job(d: &Doc, m: &Machine) -> Job {
    plan::plan(d, m, &ImageStore::new()).unwrap()
}

// 16 ------------------------------------------------------------------------------------------------

#[test]
fn p_series_outline_runs_at_its_own_speed_and_power() {
    let g = xtool_p3::p3_gcode(&job(&doc(fill(true), rect(200.0, 100.0, 10.0, 10.0)), &p3()), &p3(), 0.0);
    assert_eq!((g.matches("BITMAP HEAD").count(), g.matches("VECTOR HEAD").count()), (1, 1), "{g}");
    let (raster, line) = g.split_once("VECTOR HEAD").unwrap();
    assert!(raster.contains("G1F18000S0") && raster.contains("S200") && !raster.contains("S800"), "{raster}");
    assert!(line.contains("S800F600"), "{line}");
}

#[test]
fn bsl_fill_keeps_its_power_when_the_outline_is_stronger() {
    let mut m = preset("fiber-30w");
    m.controller = machine::Controller::Bsl;
    // the laser records (pulse period and on time) the job sends
    let lasers = |outline| {
        let r = bsl::encode_job(&job(&doc(fill(outline), rect(40.0, 40.0, 10.0, 10.0)), &m), &m);
        (r.start, r.moves)
    };
    let (plain, _) = lasers(false);
    let (with, _) = lasers(true);
    assert_eq!(plain, with, "the fill starts with the fill's own power");
}

#[test]
fn every_pass_outlines_after_its_fill() {
    let l = Layer { passes: 3, ..fill(true) };
    let j = job(&doc(l, rect(200.0, 100.0, 10.0, 10.0)), &preset("co2-60w"));
    let modes: Vec<_> = j.sections.iter().map(|s| s.layer.mode == LayerMode::Line).collect();
    assert_eq!(modes, [false, true, false, true, false, true]);
    // each section burns at its own layer's settings only, and keeps the layer's id
    for s in &j.sections {
        assert_eq!(s.layer.id, "f");
        assert!(s.moves.iter().filter(|v| v.power > 0.0).all(|v| (v.power * 100.0 - s.layer.power_max).abs() < 1e-9 && (v.feed / 60.0 - s.layer.speed).abs() < 1e-9));
    }
}

// 17 ------------------------------------------------------------------------------------------------

#[test]
fn overscan_past_the_edge_is_warned_about() {
    let m = preset("co2-60w");
    let warn = |over: f64, x: f64| {
        let l = Layer { overscan: over, overscan_pct: None, ..fill(false) };
        generate(&doc(l, rect(x, 100.0, 20.0, 10.0)), &m, &ImageStore::new()).unwrap()
    };
    let o = warn(8.0, 2.0);
    assert!(o.off_bed.as_ref().is_some_and(|w| w.contains("6.0 mm past the edge")), "{:?}", o.off_bed);
    assert!(o.warnings.contains(o.off_bed.as_ref().unwrap()));
    assert!(warn(8.0, m.bed_w - 21.0).off_bed.is_some(), "the far edge too");
    assert!(warn(8.0, 50.0).off_bed.is_none());
    assert!(warn(1.0, 2.0).off_bed.is_none());
    // the design itself off the bed still says so
    assert!(warn(0.0, -5.0).off_bed.unwrap().contains("outside the work area"));
}

#[test]
fn a_galvo_has_no_rail_to_run_off() {
    let l = Layer { overscan: 8.0, overscan_pct: None, ..fill(false) };
    assert!(generate(&doc(l, rect(2.0, 50.0, 20.0, 10.0)), &preset("fiber-30w"), &ImageStore::new()).unwrap().off_bed.is_none());
}

// 18 ------------------------------------------------------------------------------------------------

fn extent(g: &str) -> (f64, f64, f64, f64) {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    let num = |l: &str, c: char| l.split_once(c).and_then(|(_, r)| r.split(|c: char| c.is_ascii_alphabetic()).next()?.parse::<f64>().ok());
    for l in g.lines().filter(|l| l.starts_with("G1X") || l.starts_with("G1Y")) {
        if let Some(x) = num(l, 'X') { (x0, x1) = (x0.min(x), x1.max(x)); }
        if let Some(y) = num(l, 'Y') { (y0, y1) = (y0.min(y), y1.max(y)); }
    }
    (x0, y0, x1, y1)
}

#[test]
fn p_series_jobs_and_frames_have_the_lasers_offset_and_scale() {
    let mut m = p3();
    let cut = Layer { mode: LayerMode::Line, ..fill(false) };
    (m.offset_x, m.offset_y, m.scale_x_pct, m.scale_y_pct) = (1.0, -2.0, 10.0, -10.0);
    let want = (201.0 * 1.1, 98.0 * 0.9, 211.0 * 1.1, 108.0 * 0.9);
    let near = |a: (f64, f64, f64, f64)| [(a.0, want.0), (a.1, want.1), (a.2, want.2), (a.3, want.3)].iter().all(|(a, b)| (a - b).abs() < 0.01);
    let a = extent(&xtool_p3::p3_gcode(&job(&doc(cut, rect(200.0, 100.0, 10.0, 10.0)), &m), &m, 0.0));
    assert!(near(a), "{a:?} {want:?}");
    let a = extent(&xtool_gs::gs_frame_gcode(&[(200.0, 100.0), (210.0, 100.0), (210.0, 110.0), (200.0, 110.0), (200.0, 100.0)], &m));
    assert!(near(a), "{a:?} {want:?}");
    // a fill's rows too: exactly the plain job's, moved and stretched
    let d = doc(fill(false), rect(200.0, 100.0, 10.0, 10.0));
    let plain = extent(&xtool_p3::p3_gcode(&job(&d, &p3()), &p3(), 0.0));
    let a = extent(&xtool_p3::p3_gcode(&job(&d, &m), &m, 0.0));
    assert!((a.0 - (plain.0 + 1.0) * 1.1).abs() < 0.01 && (a.3 - (plain.3 - 2.0) * 0.9).abs() < 0.01, "{a:?} {plain:?}");
    // none set: the design's own coordinates, whatever the origin
    for o in [machine::Origin::RearLeft, machine::Origin::FrontLeft, machine::Origin::RearRight, machine::Origin::Center] {
        let (x, y) = Machine { origin: o, ..p3() }.corrected(200.0, 100.0);
        assert!((x - 200.0).abs() < 1e-9 && (y - 100.0).abs() < 1e-9);
    }
}

// 19 ------------------------------------------------------------------------------------------------

#[test]
fn start_from_on_a_rotary_uses_the_corner_picked_on_the_design() {
    for (id, front_to_back) in [("co2-60w", false), ("commarker-cox", true)] {
        for anchor in 0..9u8 {
            let mut m = preset(id);
            m.rotary.enabled = true;
            m.rotary.front_to_back = front_to_back;
            m.start_from = StartFrom { mode: StartMode::User, anchor, user_x: 300.0, user_y: 200.0, ..Default::default() };
            let (x, y, w, h) = (50.0, 30.0, 40.0, 20.0);
            let cut = Layer { mode: LayerMode::Line, ..fill(false) };
            let j = job(&doc(cut, rect(x, y, w, h)), &m);
            let pts: Vec<_> = j.sections[0].moves.iter().map(|v| (v.x, v.y)).collect();
            let lo = pts.iter().fold((f64::MAX, f64::MAX), |a, p| (a.0.min(p.0), a.1.min(p.1)));
            // the picked point on the design, from the job's corner; an object lying front to back has the design
            // turned like the job (design (x, y) → (y, −x))
            let (px, py) = (w * (anchor % 3) as f64 / 2.0, h * (anchor / 3) as f64 / 2.0);
            let at = if front_to_back { (lo.0 + py, lo.1 + w - px) } else { (lo.0 + px, lo.1 + py) };
            assert!((at.0 - 300.0).abs() < 1e-6 && (at.1 - 200.0).abs() < 1e-6, "{id}, anchor {anchor}: {at:?}");
        }
    }
}
