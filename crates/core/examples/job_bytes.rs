//! A fingerprint of every laser's job output, for checking that a refactor changes no bytes (docs/PLUGINS.md §5).
//!   cargo run -q -p pilight-core --example job_bytes -- target/catalog-machines.json > before.txt
//! (`npm run test-devices` writes the catalog's lasers to target/catalog-machines.json.) For each laser: the
//! generated output (machine code, estimate, preview, warnings) and the job file its session builds (X1 zip,
//! P-series bgcode, F2 Ultra .xf, BSL records, JCZ lists), as SHA-256s of one test design with line, fill and
//! picture layers.
use pilight_core::machine::Machine;
use pilight_core::plugin::JobFile;
use pilight_core::model::*;
use pilight_core::raster::GrayImage;
use pilight_core::{generate, plan, ImageStore};
use std::collections::BTreeMap;

fn sha(b: &[u8]) -> String {
    // FNV-1a, 64-bit (no hashing crate in core); with the length, plenty to tell two outputs apart
    let h = b.iter().fold(0xcbf29ce484222325u64, |h, &x| (h ^ x as u64).wrapping_mul(0x100000001b3));
    format!("{h:016x}/{}", b.len())
}

fn doc_for(m: &Machine) -> Doc {
    let (w, h) = (m.bed_w, m.bed_h);
    let at = |fx: f64, fy: f64| Pt::new(w * fx, h * fy);
    let mut doc = Doc::default();
    let layer = |id: &str, mode, speed: f64| Layer { id: id.into(), name: id.into(), mode, speed, passes: 1, interval: 0.2, ..Default::default() };
    doc.layers.push(Layer { power_max: 70.0, ..layer("line", LayerMode::Line, 20.0) });
    doc.layers.push(Layer { power_max: 40.0, overscan: 2.5, bidir: true, ..layer("fill", LayerMode::Fill, 800.0) });
    doc.layers.push(Layer { power_max: 30.0, dither: Dither::Threshold, ..layer("image", LayerMode::Image, 300.0) });
    let poly = |pts: Vec<Pt>| Path::new(pts, true);
    let v = |id: &str, layer: &str, paths: Vec<Path>| Item::Vector(VectorItem { id: id.into(), layer_id: layer.into(), name: id.into(), paths });
    doc.items.push(v("sq", "line", vec![poly(vec![at(0.1, 0.1), at(0.3, 0.1), at(0.3, 0.3), at(0.1, 0.3)])]));
    let circle: Vec<Pt> = (0..48).map(|i| {
        let a = i as f64 / 48.0 * std::f64::consts::TAU;
        at(0.5 + 0.08 * a.cos(), 0.5 + 0.08 * a.sin())
    }).collect();
    doc.items.push(v("ring", "line", vec![poly(circle.clone())]));
    doc.items.push(v("tri", "fill", vec![poly(vec![at(0.6, 0.15), at(0.85, 0.15), at(0.7, 0.35)])]));
    doc.items.push(Item::Image(ImageItem {
        id: "pic".into(), layer_id: "image".into(), name: "pic".into(), image_id: "g".into(),
        x: w * 0.15, y: h * 0.6, w: (w * 0.1).min(20.0), h: (h * 0.1).min(10.0),
        brightness: 0.0, contrast: 0.0, gamma: 1.0, invert: false, black_point: 0.0, white_point: 1.0, sharpen: 0.0,
        sharpen_radius: 0.3, mask: vec![], rotation: 0.0, flip_x: false, flip_y: false,
    }));
    doc
}

fn main() {
    let path = std::env::args().nth(1).expect("the catalog's lasers (target/catalog-machines.json)");
    let machines: Vec<BTreeMap<String, serde_json::Value>> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut store = ImageStore::new();
    store.insert("g".into(), GrayImage { w: 40, h: 20, data: (0..800).map(|i| ((i % 40) as f32) / 40.0).collect() });
    for raw in machines {
        let name = raw.get("name").and_then(|n| n.as_str()).unwrap_or("?").to_string();
        let m: Machine = match serde_json::from_value(serde_json::to_value(&raw).unwrap()) {
            Ok(m) => m,
            Err(e) => { println!("{name}: unreadable ({e})"); continue; }
        };
        let doc = doc_for(&m);
        let out = match generate(&doc, &m, &store) {
            Ok(o) => sha(serde_json::to_string(&o).unwrap().as_bytes()),
            Err(e) => format!("error {e}"),
        };
        // the job file its session sends, from its plug-in (before 2026-12-06 step 3: from each builder directly)
        let ctx = pilight_core::plugin::JobCtx { thickness: 3.0, bed_focus_v: Some(10.0), focus_z: Some(10.0) };
        let file = plan::plan(&doc, &m, &store).map(|job| match pilight_core::plugin::plugin_for(&m).job_file(&job, &m, &ctx) {
            Ok(JobFile::Upload(b)) => sha(&b),
            Ok(JobFile::Bsl(r)) => sha(&[r.start.concat(), r.moves.concat(), r.end.concat(), r.moves_us.iter().flat_map(|u| u.to_le_bytes()).collect()].concat()),
            Ok(JobFile::Jcz(l)) => sha(&[l.cmds.concat(), l.us.iter().flat_map(|u| u.to_le_bytes()).collect()].concat()),
            Err(_) => "-".into(),
        }).unwrap_or_else(|e| format!("error {e}"));
        println!("{name}: output {out} · job file {file}");
    }
}
