//! How big a saved design's job is on a saved laser, and what each step takes: time, and (with `/usr/bin/time -l`) memory.
//! Usage: cargo run --release -p pilight-core --example big_job -- <project.pilight> <machines.json> <machine id> [plan|generate|file|card] [out file]
use pilight_core::machine::Machine;
use pilight_core::model::Doc;
use pilight_core::raster::{GrayImage, ImageStore};

#[path = "shared/mod.rs"]
mod shared;

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let save: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&a[1]).unwrap()).unwrap();
    let machines: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&a[2]).unwrap()).unwrap();
    let mj = machines["custom"].as_array().unwrap().iter().find(|m| m["id"] == a[3].as_str()).expect("machine id").clone();
    let m: Machine = serde_json::from_value(mj).unwrap();
    let doc: Doc = serde_json::from_value(save["doc"].clone()).unwrap();
    let mut store = ImageStore::new();
    for (id, url) in save["images"].as_object().unwrap() {
        let img = image::load_from_memory(&shared::base64_decode(url.as_str().unwrap().split(',').nth(1).unwrap())).unwrap().to_rgba8();
        let data = img
            .pixels()
            .map(|p| {
                let al = p[3] as f32 / 255.0;
                (0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32) / 255.0 * al + (1.0 - al)
            })
            .collect();
        store.insert(id.clone(), GrayImage { w: img.width() as usize, h: img.height() as usize, data });
    }
    drop((save, machines));
    let what = a.get(4).map_or("plan", |s| s.as_str());
    let t = std::time::Instant::now();
    if what == "generate" {
        let o = pilight_core::generate(&doc, &m, &store).unwrap();
        println!("generate {:.1} s: {:?}, code {} bytes, preview {} moves, hull {}", t.elapsed().as_secs_f64(), o.stats, o.gcode.len(), o.preview.len(), o.hull.len());
        println!("{:?}", o.warnings);
        return;
    }
    let job = pilight_core::plan::plan(&doc, &m, &store).unwrap();
    let n: usize = job.sections.iter().map(|s| s.moves.len()).sum();
    println!("plan {:.1} s: {} sections, {n} moves", t.elapsed().as_secs_f64(), job.sections.len());
    let plugin = pilight_core::plugin::plugin_for(&m);
    let t = std::time::Instant::now();
    if what == "file" {
        // as the app makes it: straight into a file where the laser's driver can, else whole
        let path = a.get(5).expect("out file");
        let mut out = std::io::BufWriter::new(std::fs::File::create(path).unwrap());
        match plugin.write_job(&job, &m, &Default::default(), &mut out) {
            Some(r) => r.unwrap(),
            None => {
                let pilight_core::plugin::JobFile::Upload(f) = plugin.job_file(&job, &m, &Default::default()).unwrap() else { return };
                std::io::Write::write_all(&mut out, &f).unwrap();
            }
        }
        drop(out);
        println!("job file {:.1} s: {} bytes", t.elapsed().as_secs_f64(), std::fs::metadata(path).unwrap().len());
    }
    if what == "card" {
        let (mut sent, mut us) = (0, 0);
        plugin.card_job(&job, &m, &mut |b, t| { sent += b.len(); us += t; true }).unwrap();
        println!("card {:.1} s: {sent} bytes, {:.0} s of motion", t.elapsed().as_secs_f64(), us as f64 / 1e6);
    }
}
