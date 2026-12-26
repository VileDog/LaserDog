//! Nothing outside the work area goes to the laser or counts in the time (the user, 2026-12-18).
use pilight_core::machine::{self, Machine, Rotary, StartMode};
use pilight_core::model::*;
use pilight_core::raster::{GrayImage, ImageStore};
use pilight_core::{generate, Output};

fn preset(id: &str) -> Machine {
    machine::presets().into_iter().find(|m| m.id == id).unwrap()
}
fn layer(mode: LayerMode) -> Layer {
    Layer { id: "a".into(), mode, speed: 50.0, interval: 0.5, overscan: 0.0, overscan_pct: None, dot_width: 0.0, ..Default::default() }
}
fn rect(x: f64, y: f64, w: f64, h: f64) -> Item {
    let pts = vec![Pt::new(x, y), Pt::new(x + w, y), Pt::new(x + w, y + h), Pt::new(x, y + h)];
    Item::Vector(VectorItem { id: format!("r{x},{y}"), layer_id: "a".into(), name: "r".into(), paths: vec![Path::new(pts, true)] })
}
fn picture(x: f64, y: f64, w: f64, h: f64, rotation: f64) -> Item {
    serde_json::from_value(serde_json::json!({"kind": "image", "id": "p", "layerId": "a", "name": "p", "src": "p", "imageId": "p",
        "x": x, "y": y, "w": w, "h": h, "rotation": rotation}))
    .unwrap()
}
fn job(m: &Machine, l: &Layer, items: Vec<Item>) -> Output {
    let mut d = Doc::default();
    d.layers.push(l.clone());
    d.items = items;
    let mut st = ImageStore::new();
    st.insert("p".into(), GrayImage { w: 20, h: 20, data: vec![0.0; 400] });
    generate(&d, m, &st).unwrap()
}
fn on_bed(o: &Output, m: &Machine) {
    let b = &o.stats.bbox;
    assert!(b.min_x >= -0.01 && b.min_y >= -0.01 && b.max_x <= m.bed_w + 0.01 && b.max_y <= m.bed_h + 0.01, "{b:?}");
}
fn same(a: &Output, b: &Output, by: f64) {
    let (a, b) = (a.stats.cut_mm, b.stats.cut_mm);
    assert!(a > 0.0 && (a - b).abs() <= by * b, "{a} vs {b}");
}

#[test]
fn a_line_stops_at_the_edge() {
    let m = preset("co2-60w");
    let l = layer(LayerMode::Line);
    // 30 of 40 mm stick out to the right; the side inside and two stretches of 10 are left
    let o = job(&m, &l, vec![rect(m.bed_w - 10.0, 50.0, 40.0, 20.0)]);
    assert!((o.stats.cut_mm - 40.0).abs() < 1e-6, "{}", o.stats.cut_mm);
    on_bed(&o, &m);
    assert!(o.off_bed.unwrap().contains("outside the work area"));
    // tabs, dashes, overcut, lead-in and wobble stop there too
    for l in [
        Layer { tabs: true, tab_count: 4, tab_size: 1.0, ..l.clone() },
        Layer { perforate: true, perf_cut: 2.0, perf_skip: 1.0, ..l.clone() },
        Layer { overcut: 5.0, lead_in: 3.0, lead_out: true, ..l.clone() },
        Layer { wobble: true, wobble_size: 1.0, wobble_step: 0.5, ..l.clone() },
    ] {
        for (x, y) in [(-20.0, 50.0), (m.bed_w - 10.0, -10.0), (50.0, m.bed_h - 10.0)] {
            let o = job(&m, &l, vec![rect(x, y, 40.0, 20.0)]);
            assert!(o.stats.cut_mm > 5.0);
            on_bed(&o, &m);
        }
    }
    // a frame round the whole work area has nothing inside it
    assert_eq!(job(&m, &l, vec![rect(-5.0, -5.0, m.bed_w + 10.0, m.bed_h + 10.0)]).stats.cut_mm, 0.0);
}

#[test]
fn outside_shapes_take_no_time() {
    for id in ["co2-60w", "xtool-x1", "fiber-30w"] {
        let m = preset(id);
        for mode in [LayerMode::Line, LayerMode::Fill, LayerMode::Image] {
            let l = layer(mode);
            let item = |x: f64, y: f64| if mode == LayerMode::Image { picture(x, y, 10.0, 10.0, 0.0) } else { rect(x, y, 10.0, 10.0) };
            let one = job(&m, &l, vec![item(20.0, 20.0)]);
            // off the bed, and off it but touching each edge
            for (x, y) in [(m.bed_w + 5.0, 20.0), (m.bed_w, 20.0), (-10.0, 20.0), (20.0, -10.0), (20.0, m.bed_h)] {
                let o = job(&m, &l, vec![item(20.0, 20.0), item(x, y)]);
                assert_eq!(o.stats.time_s, one.stats.time_s, "{id} {mode:?} {x},{y}");
                assert!(o.off_bed == one.off_bed);
            }
        }
    }
    // a shape right up to the edges from inside is whole, and nothing is said
    let m = preset("co2-60w");
    let o = job(&m, &layer(LayerMode::Line), vec![rect(0.0, 0.0, m.bed_w, m.bed_h)]);
    assert!((o.stats.cut_mm - 2.0 * (m.bed_w + m.bed_h)).abs() < 1e-6 && o.off_bed.is_none());
}

#[test]
fn fills_and_pictures_cover_only_whats_inside() {
    let m = preset("co2-60w");
    let x = m.bed_w - 20.0;
    let fill = layer(LayerMode::Fill);
    for l in [
        fill.clone(),
        Layer { scan_angle: 30.0, crosshatch: true, ..fill.clone() },
        Layer { offset_fill: true, ..fill.clone() },
        Layer { fill_individually: true, ..fill.clone() },
    ] {
        let o = job(&m, &l, vec![rect(x, 50.0, 60.0, 20.0)]);
        same(&o, &job(&m, &l, vec![rect(x, 50.0, 20.0, 20.0)]), 0.02);
        on_bed(&o, &m);
        assert!(o.off_bed.is_some());
    }
    let image = layer(LayerMode::Image);
    for angle in [0.0, 30.0, 90.0] {
        let l = Layer { scan_angle: angle, ..image.clone() };
        let o = job(&m, &l, vec![picture(x, 50.0, 60.0, 20.0, 0.0)]);
        same(&o, &job(&m, &l, vec![picture(x, 50.0, 20.0, 20.0, 0.0)]), 0.06);
        on_bed(&o, &m);
        // a turned picture, half of it out
        on_bed(&job(&m, &l, vec![picture(m.bed_w - 15.0, -15.0, 30.0, 30.0, 25.0)]), &m);
    }
    // a masked picture keeps its mask; a mask wholly outside leaves nothing
    let masked = |x0: f64| {
        let Item::Image(mut p) = picture(x, 50.0, 60.0, 20.0, 0.0) else { panic!() };
        let Item::Vector(v) = rect(x0, 55.0, 20.0, 10.0) else { panic!() };
        p.mask = v.paths;
        job(&m, &image, vec![Item::Image(p)])
    };
    let o = masked(m.bed_w - 10.0);
    on_bed(&o, &m);
    assert!((o.stats.cut_mm - 10.0 * 20.0).abs() < 25.0, "{}", o.stats.cut_mm);
    assert_eq!(masked(m.bed_w + 5.0).stats.cut_mm, 0.0);
}

#[test]
fn a_rotary_has_no_edge_round_the_object() {
    let mut m = preset("co2-60w");
    m.rotary = Rotary { enabled: true, ..Rotary::default() };
    let l = layer(LayerMode::Line);
    let o = job(&m, &l, vec![rect(50.0, m.bed_h - 10.0, 20.0, 40.0)]);
    assert!((o.stats.cut_mm - 120.0).abs() < 1e-6 && o.off_bed.is_none(), "{} {:?}", o.stats.cut_mm, o.off_bed);
    let o = job(&m, &l, vec![rect(m.bed_w - 10.0, m.bed_h - 10.0, 20.0, 40.0)]);
    assert!((o.stats.cut_mm - 60.0).abs() < 1e-6, "only past the object's end: {}", o.stats.cut_mm);
    let o = job(&m, &layer(LayerMode::Fill), vec![rect(m.bed_w - 10.0, m.bed_h - 10.0, 20.0, 40.0)]);
    assert!((o.stats.cut_mm - 800.0).abs() < 25.0, "{}", o.stats.cut_mm);
}

#[test]
fn a_job_started_elsewhere_is_cut_where_it_was_drawn() {
    let mut m = preset("co2-60w");
    m.start_from.mode = StartMode::User;
    (m.start_from.user_x, m.start_from.user_y) = (100.0, 100.0);
    let o = job(&m, &layer(LayerMode::Line), vec![rect(m.bed_w - 10.0, 50.0, 40.0, 20.0)]);
    assert!((o.stats.cut_mm - 40.0).abs() < 1e-6, "{}", o.stats.cut_mm);
}

/// PiLight#179: a design inside the work area, on a 500 × 300 Ruida, that the preview showed outside it.
#[test]
fn only_start_from_moves_the_job_off_the_drawing() {
    use pilight_core::machine::{Origin, StartFrom};
    for origin in [Origin::RearRight, Origin::RearLeft, Origin::FrontLeft] {
        let mut m = Machine { bed_w: 500.0, bed_h: 300.0, origin, ..preset("co2-ruida") };
        let run = |m: &Machine| job(m, &layer(LayerMode::Line), vec![rect(100.0, 50.0, 200.0, 150.0)]);
        let o = run(&m);
        let b = &o.stats.bbox;
        assert_eq!((b.min_x, b.min_y, b.max_x, b.max_y), (100.0, 50.0, 300.0, 200.0), "{origin:?}");
        assert!(o.off_bed.is_none());
        // the head parked in the rear right corner: the job's lower-left corner goes there
        m.start_from = StartFrom { mode: StartMode::Current, head_x: 500.0, head_y: 0.0, head_known: true, ..Default::default() };
        let o = run(&m);
        assert_eq!((o.stats.bbox.min_x, o.stats.bbox.max_y), (500.0, 0.0), "{origin:?}");
        // and it says why, rather than to move a design that's well inside
        for w in [o.off_bed.unwrap(), o.warnings[0].clone()] {
            assert!(w.contains("Current position") && !w.contains("Move the design"), "{w}");
        }
    }
}
