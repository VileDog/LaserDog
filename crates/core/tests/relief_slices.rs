//! Relief ("3D slices"): each pass burns, on/off, only where the picture is darker than that
//! pass's level, so the darkest parts get the most passes and white gets none.

use pilight_core::model::*;
use pilight_core::raster::GrayImage;
use pilight_core::{generate, machine, ImageStore};

/// (burned mm, moves) for a 20 × 10 mm left-white, right-black ramp.
fn burn(dither: Dither, passes: u32) -> (f64, usize) {
    let (w, h) = (200, 100);
    let data = (0..w * h).map(|i| 1.0 - (i % w) as f32 / (w - 1) as f32).collect();
    let mut store = ImageStore::new();
    store.insert("i".into(), GrayImage { w, h, data });
    let mut doc = Doc::default();
    doc.layers.push(Layer { id: "a".into(), mode: LayerMode::Image, dither, passes, interval: 0.1, overscan: 0.0, ..Default::default() });
    doc.items.push(Item::Image(ImageItem {
        id: "1".into(),
        layer_id: "a".into(),
        name: "ramp".into(),
        image_id: "i".into(),
        x: 50.0, y: 50.0, w: 20.0, h: 10.0,
        brightness: 0.0, contrast: 0.0, gamma: 1.0, invert: false, black_point: 0.0, white_point: 1.0, sharpen: 0.0, sharpen_radius: 0.3, mask: vec![],
        rotation: 0.0, flip_x: false, flip_y: false,
    }));
    let st = generate(&doc, &machine::presets().remove(0), &store).unwrap().stats;
    (st.cut_mm, st.moves)
}

#[test]
fn slices_burn_deeper_where_darker() {
    // 100 rows; pass k of 4 burns the part darker than k/4: 20 + 15 + 10 + 5 mm a row
    let (mm, _) = burn(Dither::Slices, 4);
    assert!((mm - 5000.0).abs() < 150.0, "burned {mm} mm");
    // one slice is the whole non-white picture
    let (one, _) = burn(Dither::Slices, 1);
    assert!((one - 2000.0).abs() < 60.0, "burned {one} mm");
}

#[test]
fn slices_make_far_fewer_moves_than_grayscale() {
    // on/off runs instead of a power change at every dot
    let (_, sliced) = burn(Dither::Slices, 4);
    let (_, gray) = burn(Dither::Grayscale, 4);
    assert!(sliced * 20 < gray, "slices {sliced} moves, grayscale {gray}");
}

/// The ramp as a relief of `passes` slices with a cleaning sub-layer, as src/lib/subLayers.ts makes it.
fn cleaned(passes: u32, every: u32, whole: bool, z_step: f64) -> Vec<(String, f64, f64)> {
    let (w, h) = (200, 100);
    let data = (0..w * h).map(|i| 1.0 - (i % w) as f32 / (w - 1) as f32).collect();
    let mut store = ImageStore::new();
    store.insert("i".into(), GrayImage { w, h, data });
    let im: ImageItem = serde_json::from_value(serde_json::json!({ "id": "1", "layerId": "a", "imageId": "i", "x": 50.0, "y": 50.0, "w": 20.0, "h": 10.0 })).unwrap();
    let mut doc = Doc::default();
    doc.layers.push(Layer { id: "a".into(), mode: LayerMode::Image, dither: Dither::Slices, passes, interval: 0.1, z_step, ..Default::default() });
    doc.layers.push(Layer { id: "a~s".into(), mode: LayerMode::Fill, interval: 0.1, cleans: "a".into(), clean_every: every, clean_whole: whole, ..Default::default() });
    doc.items.push(Item::Image(im.clone()));
    doc.items.push(Item::Vector(VectorItem { id: "1~s".into(), layer_id: "a~s".into(), name: String::new(), paths: vec![] }));
    doc.picture_outlines.insert("1~s".into(), im);
    let mut m = machine::presets().into_iter().find(|m| m.id == "commarker-cox").unwrap();
    m.z_axis = true;
    let job = pilight_core::plan::plan(&doc, &m, &store).unwrap();
    let burned = |s: &pilight_core::plan::Section| {
        let (mut mm, mut at) = (0.0, Pt::new(0.0, 0.0));
        for mv in s.moves.list().iter() {
            let p = Pt::new(mv.x, mv.y);
            if mv.power > 0.0 {
                mm += p.dist(at);
            }
            at = p;
        }
        mm
    };
    job.sections.iter().map(|s| (s.layer.id.clone(), s.depth, burned(s))).collect()
}

#[test]
fn cleaning_runs_every_so_many_slices_and_after_the_last() {
    let order = |v: &[(String, f64, f64)]| v.iter().map(|s| s.0.as_str()).collect::<Vec<_>>().join(" ");
    let s = cleaned(5, 2, true, 0.0);
    assert_eq!(order(&s), "a a~s a a~s a a~s");
    // the whole picture (its white edge apart) each time: 100 rows of 20 mm
    for c in s.iter().filter(|s| s.0 == "a~s") {
        assert!((c.2 - 2000.0).abs() < 80.0, "{c:?}");
    }
    // only what was just burned: from the first slice since the last clean, 20, 12 and 4 mm wide
    let s = cleaned(5, 2, false, 0.0);
    let mm: Vec<f64> = s.iter().filter(|s| s.0 == "a~s").map(|s| s.2).collect();
    for (got, want) in mm.iter().zip([2000.0, 1200.0, 400.0]) {
        assert!((got - want).abs() < 80.0, "{mm:?}");
    }
    assert_eq!(order(&cleaned(4, 10, false, 0.0)), "a a~s", "more than there are slices: once, at the end");
}

#[test]
fn cleaning_stays_at_the_depth_the_slices_have_reached() {
    let s = cleaned(4, 2, false, 0.1);
    let at: Vec<(&str, i64)> = s.iter().map(|s| (s.0.as_str(), (s.1 * 10.0).round() as i64)).collect();
    assert_eq!(at, [("a", 0), ("a", 1), ("a~s", 1), ("a", 2), ("a", 3), ("a~s", 3)]);
}
