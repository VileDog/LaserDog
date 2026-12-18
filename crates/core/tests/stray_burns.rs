//! Nothing burns on the way to where it should: every section of a job starts with a laser-off move, whatever the
//! laser did before it (review, 2026-12-12).

use pilight_core::bsl;
use pilight_core::galvo_rotary;
use pilight_core::jcz;
use pilight_core::machine::{self, Machine, RotaryKind, StartFrom, StartMode};
use pilight_core::model::*;
use pilight_core::plan::{self, Job};
use pilight_core::plugin::plugin_for;
use pilight_core::{generate, ImageStore};

fn preset(id: &str) -> Machine {
    machine::presets().into_iter().find(|m| m.id == id).unwrap()
}
fn layer(id: &str) -> Layer {
    Layer { id: id.into(), name: id.into(), ..Default::default() }
}
fn square(id: &str, layer: &str, x: f64, y: f64, s: f64) -> Item {
    Item::Vector(VectorItem {
        id: id.into(),
        layer_id: layer.into(),
        name: id.into(),
        paths: vec![Path::new(vec![Pt::new(x, y), Pt::new(x + s, y), Pt::new(x + s, y + s), Pt::new(x, y + s)], true)],
    })
}
fn doc(layers: Vec<Layer>, items: Vec<Item>) -> Doc {
    Doc { layers, items, ..Default::default() }
}
fn job(d: &Doc, m: &Machine) -> Job {
    plan::plan(d, m, &ImageStore::new()).unwrap()
}

/// The first G0 or G1 line of a job's G-code.
fn first_move(g: &str) -> &str {
    g.lines().find(|l| l.starts_with("G0") || l.starts_with("G1")).unwrap()
}

#[test]
fn a_shape_at_machine_zero_is_travelled_to_first() {
    let m = preset("diode-10w");
    let (x, y) = m.to_design(0.0, 0.0);
    let out = generate(&doc(vec![layer("a")], vec![square("1", "a", x, y - 20.0, 20.0)]), &m, &ImageStore::new()).unwrap();
    assert!(first_move(&out.gcode).starts_with("G0"), "{}", out.gcode);
}

#[test]
fn start_from_the_user_origin_or_the_head_travels_first() {
    for mode in [StartMode::User, StartMode::Current] {
        let mut m = preset("co2-60w");
        let (x, y) = m.to_design(0.0, 0.0);
        m.start_from = StartFrom { mode, anchor: 4, user_x: 200.0, user_y: 210.0, head_x: 200.0, head_y: 210.0, ..Default::default() };
        let (x, y) = (if x > 1.0 { x - 20.0 } else { x }, if y > 1.0 { y - 20.0 } else { y });
        let out = generate(&doc(vec![layer("a")], vec![square("1", "a", x, y, 20.0)]), &m, &ImageStore::new()).unwrap();
        assert!(first_move(&out.gcode).starts_with("G0"), "{}", out.gcode);
    }
}

#[test]
fn every_section_starts_with_a_travel() {
    // the same shape on three layers (lines, then a fill, then lines in Z steps)
    let mut m = preset("commarker-cox");
    m.z_axis = true;
    let fill = Layer { mode: LayerMode::Fill, ..layer("b") };
    let steps = Layer { passes: 3, z_step: 0.1, ..layer("c") };
    let its = ["a", "b", "c"].map(|l| square(l, l, m.bed_w / 2.0, m.bed_h / 2.0, 4.0)).to_vec();
    let j = job(&doc(vec![layer("a"), fill, steps], its), &m);
    assert!(j.sections.len() >= 5);
    for s in &j.sections {
        assert!(s.moves.first().unwrap().rapid, "layer {}", s.layer.id);
    }
}

#[test]
fn rotary_strips_hold_only_the_design() {
    // two line layers on the same square: the second one's first line used to run in from the field's middle
    let mut m = preset("commarker-cox");
    m.rotary.enabled = true;
    m.rotary.kind = RotaryKind::Chuck;
    m.rotary.object_diameter = 40.0;
    let d = |n: usize| {
        let ls = ["a", "b"][..n].to_vec();
        doc(ls.iter().map(|l| layer(l)).collect(), ls.iter().map(|l| square(l, l, 20.0, 20.0, 4.0)).collect())
    };
    let burned = |n: usize| -> f64 {
        galvo_rotary::strips(&job(&d(n), &m), &m)
            .iter()
            .flat_map(|st| st.job.sections.iter())
            .map(|s| {
                assert!(s.moves.first().unwrap().rapid);
                s.moves.list().windows(2).filter(|w| !w[1].rapid && w[1].power > 0.0).map(|w| (w[1].x - w[0].x).hypot(w[1].y - w[0].y)).sum::<f64>()
            })
            .sum()
    };
    assert!((burned(1) - 16.0).abs() < 1e-6, "{}", burned(1));
    assert!((burned(2) - 32.0).abs() < 1e-6, "{}", burned(2));
}

/// Whether a BSL move record burns: the second byte of the record is its kind; compared with a known jump.
fn bsl_burns(r: &[u8]) -> bool {
    r[1] != bsl::move_rec(false, 1, 0, 0, 0)[1]
}

#[test]
fn a_layer_at_no_power_leaves_no_line_from_the_center() {
    let zero = Layer { power_max: 0.0, ..layer("a") };
    let m = preset("commarker-cox");
    let d = doc(vec![zero, layer("b")], vec![square("1", "a", 20.0, 20.0, 4.0), square("2", "b", 20.0, 20.0, 4.0)]);
    let j = job(&d, &m);
    let r = bsl::encode_job(&j, &m);
    assert!(!bsl_burns(&r.moves[0]), "a jump comes first on a BSL card");
    let l = jcz::encode_job(&j, &m);
    let kinds: Vec<u16> = l.cmds.iter().map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    let (jump, mark) = (kinds.iter().position(|&k| k == 0x8001).unwrap(), kinds.iter().position(|&k| k == 0x8005).unwrap());
    assert!(jump < mark, "a jump comes first on a JCZ card");
}

#[test]
fn a_field_offset_still_gets_its_first_jump() {
    // the design's center isn't the card's when the field has an offset
    let mut m = preset("commarker-cox");
    m.galvo.offset_x = 3.0;
    let j = job(&doc(vec![layer("a")], vec![square("1", "a", m.bed_w / 2.0, m.bed_h / 2.0, 4.0)]), &m);
    assert!(!bsl_burns(&bsl::encode_job(&j, &m).moves[0]));
    let l = jcz::encode_job(&j, &m);
    let first = l.cmds.iter().map(|c| u16::from_le_bytes([c[0], c[1]])).find(|k| [0x8001, 0x8005].contains(k));
    assert_eq!(first, Some(0x8001));
}

#[test]
fn a_laser_whose_job_file_cant_turn_a_rotary_refuses_it() {
    let mut m = preset("xtool-x1");
    let d = doc(vec![layer("a")], vec![square("1", "a", 50.0, 50.0, 20.0)]);
    let p = plugin_for(&m);
    assert!(p.job_file(&job(&d, &m), &m, &Default::default()).is_ok());
    m.rotary.enabled = true;
    let e = p.job_file(&job(&d, &m), &m, &Default::default()).err().unwrap();
    assert!(e.contains("rotary"), "{e}");
    // the preview still draws, and says why
    let out = generate(&d, &m, &ImageStore::new()).unwrap();
    assert!(out.warnings.iter().any(|w| w.contains("rotary")), "{:?}", out.warnings);
    // a G-code laser turns it
    let mut g = preset("diode-10w");
    g.rotary.enabled = true;
    assert!(plugin_for(&g).no_rotary(&g).is_none());
}
