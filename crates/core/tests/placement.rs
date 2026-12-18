//! "Start From": absolute, current position and user origin, with 9 anchors.

use pilight_core::machine::{self, Machine, StartFrom, StartMode};
use pilight_core::model::*;
use pilight_core::{generate, ImageStore};

fn doc() -> Doc {
    let mut doc = Doc::default();
    doc.layers.push(Layer { id: "a".into(), ..Default::default() });
    doc.items.push(Item::Vector(VectorItem {
        id: "1".into(),
        layer_id: "a".into(),
        name: "r".into(),
        // 40 × 20 mm at (100, 50)
        paths: vec![Path::new(vec![Pt::new(100.0, 50.0), Pt::new(140.0, 50.0), Pt::new(140.0, 70.0), Pt::new(100.0, 70.0)], true)],
    }));
    doc
}

fn machine(sf: StartFrom) -> Machine {
    let mut m = machine::presets().remove(0);
    m.start_from = sf;
    m
}

fn bbox(m: &Machine) -> (f64, f64, f64, f64) {
    let b = generate(&doc(), m, &ImageStore::new()).unwrap().stats.bbox;
    (b.min_x, b.min_y, b.max_x, b.max_y)
}

fn close(a: (f64, f64, f64, f64), b: (f64, f64, f64, f64)) -> bool {
    (a.0 - b.0).abs() < 1e-6 && (a.1 - b.1).abs() < 1e-6 && (a.2 - b.2).abs() < 1e-6 && (a.3 - b.3).abs() < 1e-6
}

#[test]
fn absolute_leaves_the_job_alone() {
    let b = bbox(&machine(StartFrom { head_x: 5.0, head_y: 5.0, user_x: 9.0, user_y: 9.0, ..Default::default() }));
    assert!(close(b, (100.0, 50.0, 140.0, 70.0)), "{b:?}");
}

#[test]
fn current_position_moves_the_anchor_to_the_head() {
    // center anchor on the head at (200, 150)
    let sf = StartFrom { mode: StartMode::Current, anchor: 4, head_x: 200.0, head_y: 150.0, ..Default::default() };
    let b = bbox(&machine(sf));
    assert!(close(b, (180.0, 140.0, 220.0, 160.0)), "{b:?}");
    // top-left anchor
    let b = bbox(&machine(StartFrom { anchor: 0, ..sf }));
    assert!(close(b, (200.0, 150.0, 240.0, 170.0)), "{b:?}");
    // bottom-right anchor
    let b = bbox(&machine(StartFrom { anchor: 8, ..sf }));
    assert!(close(b, (160.0, 130.0, 200.0, 150.0)), "{b:?}");
}

#[test]
fn current_position_parks_back_at_the_head() {
    let sf = StartFrom { mode: StartMode::Current, anchor: 4, head_x: 200.0, head_y: 150.0, ..Default::default() };
    let m = machine(sf);
    let g = generate(&doc(), &m, &ImageStore::new()).unwrap().gcode;
    let (hx, hy) = m.to_machine(200.0, 150.0);
    let park = g.lines().rev().find(|l| l.starts_with("G0")).unwrap();
    assert_eq!(park, format!("G0 X{} Y{}", hx, hy));
}

#[test]
fn the_head_goes_back_after_a_job() {
    use pilight_core::machine::FinishAt;
    let park = |m: &Machine| {
        let g = generate(&doc(), m, &ImageStore::new()).unwrap().gcode;
        let tail = g.rsplit("M5\n").next().unwrap().to_string();
        assert!(tail.ends_with("M2\n"), "{tail}");
        tail.lines().find(|l| l.starts_with("G0")).map(str::to_string)
    };
    let to = |m: &Machine, x: f64, y: f64| { let (x, y) = m.to_machine(x, y); Some(format!("G0 X{x} Y{y}")) };
    // User origin: where the head was before the job, or the origin when that isn't known
    let user = StartFrom { mode: StartMode::User, anchor: 4, user_x: 100.0, user_y: 100.0, head_x: 60.0, head_y: 70.0, head_known: true };
    let m = machine(user);
    assert_eq!(park(&m), to(&m, 60.0, 70.0));
    let m = machine(StartFrom { head_known: false, ..user });
    assert_eq!(park(&m), to(&m, 100.0, 100.0));
    // Absolute: the laser's zero, its finish position, or where the job ended
    let m = machine(StartFrom::default());
    assert_eq!(park(&m).as_deref(), Some("G0 X0 Y0"));
    let at = |on, x| Machine { finish_at: Some(FinishAt { on, x, y: 25.0 }), ..m.clone() };
    assert_eq!(park(&at(true, 12.5)).as_deref(), Some("G0 X12.5 Y25"));
    assert_eq!(park(&at(true, 9999.0)), Some(format!("G0 X{} Y25", m.bed_w)), "never past the edge");
    assert_eq!(park(&at(false, 12.5)), None);
    // a finish position is for jobs placed as on the design only
    let cur = Machine { start_from: StartFrom { mode: StartMode::Current, ..user }, ..at(true, 12.5) };
    assert_eq!(park(&cur), to(&cur, 60.0, 70.0));
}

#[test]
fn user_origin_ignores_the_head() {
    let sf = StartFrom { mode: StartMode::User, anchor: 6, user_x: 10.0, user_y: 300.0, head_x: 999.0, head_y: 999.0, ..Default::default() };
    let b = bbox(&machine(sf));
    assert!(close(b, (10.0, 280.0, 50.0, 300.0)), "{b:?}");
}

#[test]
fn a_frames_guides_do_not_move_the_job() {
    // a jig from (90, 40), 100 × 60 mm, round the 40 × 20 mm job at (100, 50)
    let with_jig = |guide: bool, burns: bool| {
        let mut d = doc();
        d.layers[0].enabled = burns;
        d.layers.push(Layer { id: "jig".into(), guide, ..Default::default() });
        d.items.push(Item::Vector(VectorItem {
            id: "2".into(),
            layer_id: "jig".into(),
            name: "jig".into(),
            paths: vec![Path::new(vec![Pt::new(90.0, 40.0), Pt::new(190.0, 40.0), Pt::new(190.0, 100.0), Pt::new(90.0, 100.0)], true)],
        }));
        d
    };
    let sf = StartFrom { mode: StartMode::Current, anchor: 4, head_x: 200.0, head_y: 150.0, ..Default::default() };
    for sf in [sf, StartFrom { mode: StartMode::User, user_x: 200.0, user_y: 150.0, ..sf }] {
        let frame = |d: &Doc| {
            let b = generate(d, &machine(sf), &ImageStore::new()).unwrap().stats.bbox;
            (b.min_x, b.min_y, b.max_x, b.max_y)
        };
        // the job alone: its middle on the head
        assert!(close(bbox(&machine(sf)), (180.0, 140.0, 220.0, 160.0)));
        // framed with the jig: the job stays there, and the jig goes round it as drawn
        assert!(close(frame(&with_jig(true, true)), (170.0, 130.0, 270.0, 190.0)), "{:?}", frame(&with_jig(true, true)));
        // an ordinary layer counts, and so does a guide with nothing else to place
        assert!(close(frame(&with_jig(false, true)), (150.0, 120.0, 250.0, 180.0)));
        assert!(close(frame(&with_jig(true, false)), (150.0, 120.0, 250.0, 180.0)));
    }
}

#[test]
fn fill_overscan_does_not_shift_the_anchor() {
    let mut d = doc();
    d.layers[0].mode = LayerMode::Fill;
    d.layers[0].overscan = 5.0;
    let sf = StartFrom { mode: StartMode::Current, anchor: 0, head_x: 0.0, head_y: 0.0, ..Default::default() };
    let out = generate(&d, &machine(sf), &ImageStore::new()).unwrap();
    // the burned area starts at the head; only laser-off overscan reaches past it
    let burned_min_x = out.preview.iter().filter(|s| s[4] > 0.0).map(|s| s[0].min(s[2])).fold(f32::INFINITY, f32::min);
    assert!(burned_min_x.abs() < 1e-3, "{burned_min_x}");
}

#[test]
fn hull_wraps_what_burns() {
    use pilight_core::geom::convex_hull;
    // a triangle with a point inside it: the inside point isn't on the hull
    let h = convex_hull(vec![Pt::new(0.0, 0.0), Pt::new(10.0, 0.0), Pt::new(5.0, 8.0), Pt::new(5.0, 3.0), Pt::new(10.0, 0.0)]);
    assert_eq!(h.len(), 3);
    assert!(!h.contains(&[5.0, 3.0]));
    // a circle job: the hull hugs the circle, not its bounding box
    let mut d = Doc::default();
    d.layers.push(Layer { id: "a".into(), ..Default::default() });
    let circle = Path::new((0..90).map(|k| { let t = k as f64 / 90.0 * std::f64::consts::TAU; Pt::new(200.0 + 50.0 * t.cos(), 200.0 + 50.0 * t.sin()) }).collect(), true);
    d.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "a".into(), name: "c".into(), paths: vec![circle] }));
    let out = generate(&d, &machine::presets().remove(0), &ImageStore::new()).unwrap();
    assert!(out.hull.len() > 40);
    assert!(out.hull.iter().all(|p| ((p[0] - 200.0).hypot(p[1] - 200.0) - 50.0).abs() < 0.01));
    // clockwise on screen (y down): positive shoelace sum
    let n = out.hull.len();
    let area: f64 = (0..n).map(|i| { let (a, b) = (out.hull[i], out.hull[(i + 1) % n]); a[0] * b[1] - b[0] * a[1] }).sum::<f64>() / 2.0;
    assert!(area > 0.0 && (area - std::f64::consts::PI * 2500.0).abs() / (std::f64::consts::PI * 2500.0) < 0.01, "area {area}");
}
