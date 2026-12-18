//! The outline of what a picture burns, for a Line or Fill sub-layer of an Image layer (src/lib/subLayers.ts): a
//! cleanup pass over a coin should cover the coin, not the white or see-through corners of its square picture.
//! The planner swaps such a sub-layer's stand-in outline (the picture's rectangle) for this one when the picture is
//! loaded; a picture with a mask keeps the mask.

use std::collections::{HashMap, VecDeque};

use crate::geom::polygon_area;
use crate::model::{Doc, ImageItem, Item, Path, Pt};
use crate::raster::{self, Adjust, GrayImage, ImageStore};

/// Gray at or above this (after the picture's adjustments) counts as white: nothing burns there
const WHITE: f32 = 0.98;
/// The grid the shape is found on: cells about this size (mm), and at most this many a side
const CELL_MM: f64 = 0.1;
const MAX_CELLS: usize = 1500;
/// Specks smaller than this (mm²) are left out
const MIN_AREA_MM2: f64 = 0.5;

/// The outer outlines of the area a picture burns, in design mm (turned and mirrored as the picture is). Holes
/// inside are filled: the area within the outline is covered whole. Empty when the picture burns nothing.
pub fn burn_outline(img: &GrayImage, im: &ImageItem) -> Vec<Path> {
    outline(img, im, WHITE, true)
}

/// The area one slice of a relief burns (`dither::slice`: pass `k` of `n`), in design mm: its holes are left open, as
/// what's higher there was finished before this slice, and nothing outside the picture's mask.
pub fn slice_outline(img: &GrayImage, im: &ImageItem, k: usize, n: usize) -> Vec<Path> {
    let paths = outline(img, im, WHITE.min(1.0 - k as f32 / n.max(1) as f32), false);
    if im.mask.is_empty() || paths.is_empty() {
        return paths;
    }
    let mask = im.mask.iter().map(|p| p.resolved(crate::plan::CURVE_TOL)).collect();
    crate::shapes::boolean(&[paths, mask], crate::shapes::BoolOp::Intersect)
}

fn outline(img: &GrayImage, im: &ImageItem, white: f32, fill_holes: bool) -> Vec<Path> {
    if img.w == 0 || img.h == 0 || im.w <= 0.0 || im.h <= 0.0 {
        return Vec::new();
    }
    let cols = img.w.min((im.w / CELL_MM).ceil() as usize).clamp(1, MAX_CELLS);
    let rows = img.h.min((im.h / CELL_MM).ceil() as usize).clamp(1, MAX_CELLS);
    let gray = raster::resample(img, cols, rows, &Adjust::of(im));
    // what burns, with the holes inside it filled: every cell the white border can't reach
    let mut outside = vec![false; cols * rows];
    let mut q = VecDeque::new();
    let reach = |x: usize, y: usize, outside: &mut Vec<bool>, q: &mut VecDeque<(usize, usize)>| {
        let i = y * cols + x;
        if !outside[i] && gray[i] >= white {
            outside[i] = true;
            q.push_back((x, y));
        }
    };
    for x in 0..cols {
        reach(x, 0, &mut outside, &mut q);
        reach(x, rows - 1, &mut outside, &mut q);
    }
    for y in 0..rows {
        reach(0, y, &mut outside, &mut q);
        reach(cols - 1, y, &mut outside, &mut q);
    }
    while let Some((x, y)) = q.pop_front() {
        if x > 0 {
            reach(x - 1, y, &mut outside, &mut q);
        }
        if x + 1 < cols {
            reach(x + 1, y, &mut outside, &mut q);
        }
        if y > 0 {
            reach(x, y - 1, &mut outside, &mut q);
        }
        if y + 1 < rows {
            reach(x, y + 1, &mut outside, &mut q);
        }
    }
    let solid: Vec<f32> = outside.iter().zip(&gray).map(|(&o, &g)| if o || (!fill_holes && g >= white) { 1.0 } else { 0.0 }).collect();

    let (sx, sy) = (im.w / cols as f64, im.h / rows as f64);
    let (cx, cy) = (im.x + im.w / 2.0, im.y + im.h / 2.0);
    let (s, c) = im.rotation.to_radians().sin_cos();
    let map = |px: f64, py: f64| {
        // in the picture's own frame, mirrored as it is, then turned about its center (clockwise on screen, y down)
        let u = if im.flip_x { im.w - px * sx } else { px * sx } - im.w / 2.0;
        let v = if im.flip_y { im.h - py * sy } else { py * sy } - im.h / 2.0;
        Pt::new(cx + u * c - v * s, cy + u * s + v * c)
    };
    let simplify = 0.6_f64.max(0.02 / sx.min(sy));
    crate::trace::trace(&solid, cols, rows, 0.5, simplify, map)
        .into_iter()
        .filter(|p| polygon_area(&p.pts).abs() >= MIN_AREA_MM2)
        .collect()
}

/// The design with each picture outline (`Doc::picture_outlines`: outline item id → its picture) traced from the
/// loaded picture; a picture that isn't loaded, or has a mask, keeps the outline it came with.
pub fn resolve(doc: &Doc, images: &ImageStore) -> Doc {
    let mut out = doc.clone();
    out.picture_outlines = HashMap::new();
    for it in out.items.iter_mut() {
        let Item::Vector(v) = it else { continue };
        let Some(im) = doc.picture_outlines.get(&v.id) else { continue };
        if !im.mask.is_empty() {
            continue;
        }
        if let Some(img) = images.get(&im.image_id) {
            v.paths = burn_outline(img, im);
        }
    }
    out.items.retain(|it| !matches!(it, Item::Vector(v) if v.paths.is_empty() && doc.picture_outlines.contains_key(&v.id)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picture(rotation: f64) -> ImageItem {
        serde_json::from_value(serde_json::json!({
            "id": "p", "layerId": "a", "imageId": "img", "x": 10.0, "y": 20.0, "w": 20.0, "h": 20.0, "rotation": rotation
        }))
        .unwrap()
    }

    /// A 200 px square picture: a dark disc of radius 80 px with a white spot in the middle, white corners
    fn coin() -> GrayImage {
        let n = 200;
        let mut data = vec![1.0f32; n * n];
        for y in 0..n {
            for x in 0..n {
                let d = ((x as f64 - 100.0).powi(2) + (y as f64 - 100.0).powi(2)).sqrt();
                if d < 80.0 && d > 10.0 {
                    data[y * n + x] = 0.3;
                }
            }
        }
        GrayImage { w: n, h: n, data }
    }

    #[test]
    fn a_round_picture_gives_a_round_outline_without_holes() {
        let p = burn_outline(&coin(), &picture(0.0));
        assert_eq!(p.len(), 1, "one outline, the spot inside filled");
        // radius 80 px of 200 on a 20 mm picture: 8 mm, centered at (20, 30)
        let area = polygon_area(&p[0].pts).abs();
        assert!((area - std::f64::consts::PI * 64.0).abs() < 4.0, "area {area}");
        for q in &p[0].pts {
            let r = ((q.x - 20.0).powi(2) + (q.y - 30.0).powi(2)).sqrt();
            assert!((r - 8.0).abs() < 0.3, "point {q:?} at {r} mm");
        }
    }

    #[test]
    fn a_slice_leaves_out_what_is_higher_and_what_is_masked() {
        // the disc is 70 % dark: slices 0 to 6 of 10 burn it, with the spot in its middle left open
        let area = |p: &[Path]| crate::shapes::boolean(&[p.to_vec()], crate::shapes::BoolOp::Union).iter().map(|p| polygon_area(&p.pts)).sum::<f64>().abs();
        let ring = std::f64::consts::PI * (64.0 - 1.0);
        let p = slice_outline(&coin(), &picture(0.0), 5, 10);
        assert!(p.len() == 2 && (area(&p) - ring).abs() < 4.0, "{} outlines, area {}", p.len(), area(&p));
        assert!(slice_outline(&coin(), &picture(0.0), 8, 10).is_empty(), "nothing is that dark");
        // masked to its left half
        let half = ImageItem { mask: vec![Path::new(vec![Pt::new(0.0, 0.0), Pt::new(20.0, 0.0), Pt::new(20.0, 60.0), Pt::new(0.0, 60.0)], true)], ..picture(0.0) };
        let p = slice_outline(&coin(), &half, 5, 10);
        assert!((area(&p) - ring / 2.0).abs() < 3.0, "area {}", area(&p));
        assert!(p.iter().flat_map(|p| &p.pts).all(|q| q.x < 20.01));
    }

    #[test]
    fn a_white_picture_burns_nothing_and_its_outline_is_dropped() {
        let white = GrayImage { w: 10, h: 10, data: vec![1.0; 100] };
        assert!(burn_outline(&white, &picture(0.0)).is_empty());
        let mut doc = Doc::default();
        doc.items.push(Item::Vector(crate::model::VectorItem { id: "p~s".into(), layer_id: "a~s".into(), name: String::new(), paths: vec![] }));
        doc.picture_outlines.insert("p~s".into(), picture(0.0));
        let mut store = ImageStore::new();
        store.insert("img".into(), white);
        assert!(resolve(&doc, &store).items.is_empty());
    }

    #[test]
    fn an_unloaded_picture_keeps_its_rectangle() {
        let mut doc = Doc::default();
        let sq = Path::new(vec![Pt::new(0.0, 0.0), Pt::new(1.0, 0.0), Pt::new(1.0, 1.0)], true);
        doc.items.push(Item::Vector(crate::model::VectorItem { id: "p~s".into(), layer_id: "a~s".into(), name: String::new(), paths: vec![sq] }));
        doc.picture_outlines.insert("p~s".into(), picture(0.0));
        let r = resolve(&doc, &ImageStore::new());
        assert!(matches!(&r.items[0], Item::Vector(v) if v.paths.len() == 1));
    }

    #[test]
    fn a_turned_picture_turns_its_outline() {
        // dark only in the left half: turned 90° clockwise (y down), it covers the top half
        let n = 100;
        let data = (0..n * n).map(|i| if i % n < 50 { 0.0 } else { 1.0 }).collect();
        let p = burn_outline(&GrayImage { w: n, h: n, data }, &picture(90.0));
        assert_eq!(p.len(), 1);
        let ys: Vec<f64> = p[0].pts.iter().map(|q| q.y).collect();
        let (lo, hi) = ys.iter().fold((f64::MAX, f64::MIN), |(a, b), &y| (a.min(y), b.max(y)));
        assert!((lo - 20.0).abs() < 0.2 && (hi - 30.0).abs() < 0.2, "y from {lo} to {hi}");
    }
}
