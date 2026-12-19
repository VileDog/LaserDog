//! A whole design, planned and saved as a Trocen `.ud5` file, then read back.

use pilight_core::model::*;
use pilight_core::output::Payload;
use pilight_core::ruida_job::{read5, split};
use pilight_core::{generate, machine, plan, plugin, ImageStore};

#[test]
fn a_design_becomes_a_ud5_file() {
    let m = machine::presets().into_iter().find(|m| m.id == "co2-trocen").unwrap();
    let rect = |x: f64, y: f64, w: f64, h: f64| Path::new(vec![Pt::new(x, y), Pt::new(x + w, y), Pt::new(x + w, y + h), Pt::new(x, y + h)], true);
    let mut doc = Doc::default();
    let layer = |id: &str, mode| Layer { id: id.into(), name: id.into(), mode, ..Default::default() };
    doc.layers.push(layer("fill", LayerMode::Fill));
    doc.layers.push(Layer { dither: Dither::Jarvis, ..layer("photo", LayerMode::Image) });
    doc.layers.push(Layer { air_assist: false, ..layer("cut", LayerMode::Line) });
    let vector = |id: &str, layer: &str, p| Item::Vector(VectorItem { id: id.into(), layer_id: layer.into(), name: id.into(), paths: vec![p] });
    doc.items.push(vector("1", "fill", rect(110.0, 110.0, 20.0, 10.0)));
    doc.items.push(Item::Image(ImageItem {
        id: "2".into(), layer_id: "photo".into(), name: "p".into(), image_id: "g".into(), x: 140.0, y: 110.0, w: 20.0, h: 10.0, brightness: 0.0, contrast: 0.0, gamma: 1.0, invert: false,
        black_point: 0.0, white_point: 1.0, sharpen: 0.0, sharpen_radius: 0.3, mask: vec![], rotation: 0.0, flip_x: false, flip_y: false,
    }));
    doc.items.push(vector("3", "cut", rect(100.0, 100.0, 70.0, 40.0)));
    let images = ImageStore::from([("g".to_string(), pilight_core::raster::GrayImage { w: 100, h: 50, data: (0..5000).map(|i| (i % 100) as f32 / 100.0).collect() })]);

    // what the app shows before saving
    assert!(generate(&doc, &m, &images).unwrap().warnings.iter().all(|w| !w.contains("GRBL")));
    let job = plan::plan(&doc, &m, &images).unwrap();
    let plugin = plugin::plugin_for(&m);
    assert_eq!((plugin.id(), plugin.file_ext()), ("trocen", "ud5"));
    let Payload::Binary(file) = plugin.emit(&job, &m).unwrap() else { panic!("not binary") };

    let plain: Vec<u8> = file.iter().map(|b| b ^ 0x7D).collect();
    let cmds = split(&plain);
    let of = |head: &[u8]| cmds.iter().filter(|c| c.starts_with(head)).copied().collect::<Vec<_>>();
    let size = of(&[0xE8, 0x18])[0];
    assert_eq!((read5(&size[2..]), read5(&size[7..])), (70_000, 40_000), "as large as the cut, with no run-ups past the rows");
    assert_eq!(of(&[0xCB, 1]).iter().map(|c| c[2]).filter(|v| *v < 5).collect::<Vec<_>>(), [1, 1, 0], "rows, rows, cut");
    assert_eq!(of(&[0xCB, 1]).iter().map(|c| c[2]).filter(|v| *v > 0x11).collect::<Vec<_>>(), [0x13, 0x13, 0x12], "air");

    // every move stays in the job, and the fill is its own size
    let (mut x, mut y, mut part) = (0, 0, 0);
    let mut boxes = [(i64::MAX, i64::MIN, i64::MAX, i64::MIN); 4];
    let rel = |b: &[u8]| { let v = (b[0] as i64) << 7 | b[1] as i64; if v > 8191 { v - 16384 } else { v } };
    for c in &cmds {
        match c[0] {
            0xCB if c[1] == 2 => {
                part += 1;
                continue;
            }
            0x80 | 0xA0 => (x, y) = (read5(&c[1..]), read5(&c[6..])),
            0x81 | 0xA1 => (x, y) = (x + rel(&c[1..]), y + rel(&c[3..])),
            0x82 | 0xA2 => x += rel(&c[1..]),
            0x83 | 0xA3 => y += rel(&c[1..]),
            _ => continue,
        }
        let b = &mut boxes[part];
        if part > 0 {
            *b = (b.0.min(x), b.1.max(x), b.2.min(y), b.3.max(y));
        }
    }
    let near = |a: i64, b: i64| (a - b).abs() <= 200;
    // X from the right: the fill, 110 to 130 from the left in a cut that ends at 170, is 40 to 60
    let f = boxes[1];
    assert!(near(f.0, 40_000) && near(f.1, 60_000) && near(f.2, 10_000) && near(f.3, 20_000), "{f:?}");
    let p = boxes[2];
    assert!(p.0 >= 9_800 && p.1 <= 30_200 && p.2 >= 9_800 && p.3 <= 20_200, "{p:?}");
    assert_eq!(boxes[3], (0, 70_000, 0, 40_000));
}
