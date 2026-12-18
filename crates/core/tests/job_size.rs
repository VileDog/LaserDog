//! A job too big for the app is refused early, with the layer named.

use pilight_core::model::*;
use pilight_core::{generate, machine, ImageStore};

fn square_doc(passes: u32) -> Doc {
    let mut doc = Doc::default();
    doc.layers.push(Layer { id: "a".into(), name: "Deep".into(), mode: LayerMode::Line, passes, ..Default::default() });
    let sq = Path::new(vec![Pt::new(50.0, 50.0), Pt::new(60.0, 50.0), Pt::new(60.0, 60.0), Pt::new(50.0, 60.0)], true);
    doc.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "a".into(), name: "s".into(), paths: vec![sq] }));
    doc
}

#[test]
fn huge_jobs_are_refused_after_one_pass() {
    let m = machine::presets().remove(0);
    assert!(generate(&square_doc(100), &m, &ImageStore::new()).is_ok());
    let t = std::time::Instant::now();
    let e = generate(&square_doc(10_000_000), &m, &ImageStore::new()).err().expect("refused");
    assert!(e.contains("too big") && e.contains("\"Deep\"") && e.contains("10000000 passes"), "{e}");
    assert!(t.elapsed().as_secs() < 2, "should stop after the first pass");
}

/// A picture whose job has far more moves than fit in memory as a list.
fn relief(passes: u32, mm: f64) -> (Doc, ImageStore) {
    let mut doc = Doc::default();
    doc.layers.push(Layer { id: "a".into(), name: "Coin".into(), mode: LayerMode::Image, dither: Dither::Slices, passes, interval: 0.02, overscan: 0.0, ..Default::default() });
    doc.items.push(Item::Image(ImageItem {
        id: "p".into(), layer_id: "a".into(), name: "p".into(), image_id: "g".into(), x: 80.0, y: 80.0, w: mm, h: mm, brightness: 0.0, contrast: 0.0, gamma: 1.0, invert: false,
        black_point: 0.0, white_point: 1.0, sharpen: 0.0, sharpen_radius: 0.3, mask: vec![], rotation: 0.0, flip_x: false, flip_y: false,
    }));
    let data = (0..200 * 200).map(|i| if i % 4 < 2 { 0.0 } else { 1.0 }).collect();
    (doc, ImageStore::from([("g".to_string(), pilight_core::raster::GrayImage { w: 200, h: 200, data })]))
}

/// Lasers that take their jobs bit by bit take a relief the others can't; the window gets a share of it.
#[test]
fn big_reliefs_run_on_lasers_that_page_them() {
    let laser = |id: &str| machine::presets().into_iter().find(|m| m.id == id).unwrap();
    let (doc, images) = relief(200, 20.0);
    for id in ["xtool-f2ultra", "commarker-cox", "commarker-omni1"] {
        let m = laser(id);
        let out = generate(&doc, &m, &images).unwrap();
        assert!(out.stats.moves > 10_000_000 && out.preview_of == out.stats.moves, "{id}: {}", out.stats.moves);
        assert!((900_000..1_100_000).contains(&out.preview.len()) && out.listed_only && out.gcode.len() < 10_000_000, "{id}");
        assert!(out.gcode.lines().last().unwrap().contains("The laser gets them all"), "{id}");
        assert!((out.preview.last().unwrap()[6] as f64 / out.stats.time_s - 1.0).abs() < 1e-3, "{id}: the timeline is the whole job's");
        assert!(out.warnings.iter().all(|w| !w.contains("GRBL")), "{id}: {:?}", out.warnings);
    }
    // with cleaning between the slices too
    let mut clean = doc.clone();
    let Item::Image(im) = doc.items[0].clone() else { unreachable!() };
    clean.layers.push(Layer { id: "a~s".into(), mode: LayerMode::Fill, interval: 0.02, cleans: "a".into(), clean_every: 10, ..Default::default() });
    clean.items.push(Item::Vector(VectorItem { id: "p~s".into(), layer_id: "a~s".into(), name: String::new(), paths: vec![] }));
    clean.picture_outlines.insert("p~s".into(), im);
    for id in ["xtool-f2ultra", "commarker-cox", "commarker-omni1"] {
        let out = generate(&clean, &laser(id), &images).unwrap();
        assert_eq!(out.layer_ids.iter().filter(|l| *l == "a~s").count(), 20, "{id}");
        assert!(out.listed_only && out.warnings.iter().all(|w| !w.contains("GRBL")), "{id}: {:?}", out.warnings);
    }
    // one that needs its job whole says so
    let e = generate(&relief(2000, 20.0).0, &laser("xtool-d1pro"), &images).err().expect("refused");
    assert!(e.contains("too big") && e.contains("\"Coin\""), "{e}");
}

/// Galvo cards and the xTool F-series burn rows with no run-up, whatever the layer says; a G-code galvo keeps its own.
#[test]
fn mirrors_have_no_run_up() {
    let mut m = machine::presets().into_iter().find(|m| m.id == "commarker-cox").unwrap();
    let (mut doc, images) = relief(3, 20.0);
    doc.layers.push(Layer { id: "f".into(), mode: LayerMode::Fill, interval: 0.5, ..Default::default() });
    let sq = Path::new(vec![Pt::new(80.0, 80.0), Pt::new(100.0, 80.0), Pt::new(100.0, 100.0), Pt::new(80.0, 100.0)], true);
    doc.items.push(Item::Vector(VectorItem { id: "v".into(), layer_id: "f".into(), name: "v".into(), paths: vec![sq] }));
    for l in &mut doc.layers {
        (l.speed, l.overscan, l.overscan_pct) = (2000.0, 4.0, Some(2.5));
    }
    let reach = |m: &machine::Machine| {
        let job = pilight_core::plan::plan(&doc, m, &images).unwrap();
        assert_eq!(job.sections.len(), 2);
        job.sections.iter().flat_map(|s| s.moves.iter()).map(|v| (80.0 - v.x).max(v.x - 100.0)).fold(0.0, f64::max)
    };
    assert!(reach(&m) < 0.2, "{}", reach(&m));
    for id in ["xtool-f2ultra", "commarker-omni1"] {
        assert!(reach(&machine::presets().into_iter().find(|m| m.id == id).unwrap()) < 0.2, "{id}");
    }
    m.controller = machine::Controller::Grbl;
    assert!(reach(&m) < 0.2, "a galvo on a G-code controller: {}", reach(&m));
    // a gantry's head still gets its run-up
    m.motion = machine::Motion::Gantry;
    assert!((reach(&m) - 50.0).abs() < 0.2, "{}", reach(&m));
}
