//! Plan PiLight's autosave (the current page's items) for a saved laser and print each picture
//! row's span and run-ups, plus the estimate. For checking what a job really does.
//! Usage: cargo run -p pilight-core --example plan_autosave -- <autosave.pilight> <machines.json> <machine id> [rows]
use pilight_core::machine::Machine;
use pilight_core::model::Doc;
use pilight_core::raster::{GrayImage, ImageStore};

#[path = "shared/mod.rs"]
mod shared;

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let save: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&a[1]).unwrap()).unwrap();
    let machines: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&a[2]).unwrap()).unwrap();
    let rows: usize = a.get(4).and_then(|s| s.parse().ok()).unwrap_or(6);
    let mj = machines["custom"].as_array().unwrap().iter().find(|m| m["id"] == a[3].as_str()).expect("machine id").clone();
    let m: Machine = serde_json::from_value(mj).unwrap();
    let doc: Doc = serde_json::from_value(save["doc"].clone()).unwrap();
    let mut store = ImageStore::new();
    for (id, url) in save["images"].as_object().unwrap() {
        let b64 = url.as_str().unwrap().split(',').nth(1).unwrap();
        let bytes = shared::base64_decode(b64);
        let img = image::load_from_memory(&bytes).unwrap().to_rgba8();
        // transparent → white, then gray (0 black … 1 white)
        let data = img
            .pixels()
            .map(|p| {
                let al = p[3] as f32 / 255.0;
                let g = (0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32) / 255.0;
                g * al + (1.0 - al)
            })
            .collect();
        store.insert(id.clone(), GrayImage { w: img.width() as usize, h: img.height() as usize, data });
    }
    let mut doc = doc;
    // optional: plan at another layer speed (PILIGHT_SPEED), and time the moves at other
    // accelerations (PILIGHT_ACCELS=2000,3000,…) to fit a laser's real timing
    if let Some(v) = std::env::var("PILIGHT_SPEED").ok().and_then(|v| v.parse::<f64>().ok()) {
        doc.layers.iter_mut().for_each(|l| l.speed = v);
    }
    let job = pilight_core::plan::plan(&doc, &m, &store).unwrap();
    for a in std::env::var("PILIGHT_ACCELS").unwrap_or_default().split(',').filter_map(|v| v.parse::<f64>().ok()) {
        let plain = Machine { model: String::new(), accel: a, ..m.clone() };
        println!("  motion at {a} mm/s²: {:.1} s", pilight_core::gcode::move_times(&job, &plain).iter().sum::<f64>());
    }
    println!("model {:?}, estimate {:.0} s", m.model, pilight_core::gcode::estimate(&job, &m).time_s);
    for s in &job.sections {
        println!("layer {} {:?} speed {} overscan {:.2}, {} moves", s.layer.name, s.layer.mode, s.layer.speed, s.layer.overscan, s.moves.len());
        // rows: runs of moves at one y
        let mut shown = 0;
        let mut i = 0;
        let moves = s.moves.list();
        while i < s.moves.len() && shown < rows {
            let y = moves[i].y;
            let mut j = i;
            while j < s.moves.len() && (moves[j].y - y).abs() < 1e-9 {
                j += 1;
            }
            let row = &moves[i..j];
            let burn: Vec<f64> = row.iter().filter(|mv| mv.power > 0.0).map(|mv| mv.x).collect();
            let xs: Vec<f64> = row.iter().map(|mv| mv.x).collect();
            let lo = xs.iter().cloned().fold(f64::MAX, f64::min);
            let hi = xs.iter().cloned().fold(f64::MIN, f64::max);
            if !burn.is_empty() {
                println!("  y {y:.2}: head {lo:.2}..{hi:.2}, {} moves", row.len());
                shown += 1;
            }
            i = j.max(i + 1);
        }
    }
}
