//! Finding things in xTool X1 camera photos (our own image processing):
//!
//! * the red measuring dot, as the difference between a photo with the dot on
//!   and one with it off at the same head position (the bed has red specks, so
//!   color alone isn't enough);
//! * bright round blobs — the X1's white bed dots and corner targets — which
//!   the UI matches to the markers it learned.
//!
//! Positions are in full-resolution image pixels.

use image::RgbImage;
use serde::Serialize;

/// Decode a camera JPEG.
pub fn decode(jpg: &[u8]) -> Result<RgbImage, String> {
    image::load_from_memory(jpg).map(|i| i.to_rgb8()).map_err(|e| format!("couldn't read the photo: {e}"))
}

/// The X1's head camera ("near") is mounted turned a quarter turn: the front of
/// the bed is on the photo's left. Turn the photo 90° counterclockwise so the
/// front is at the bottom, like the lid camera's photo, and re-save it as JPEG.
/// Straighten a photo onto the work field using a factory calibration grid: `grid` holds the
/// photo position (px) of every point of an `n` × `n` grid spaced evenly over a square field
/// `field_mm` wide, row by row from the top-left (xTool F2 Ultra `global_calib.json`: 23 × 23
/// over 220 mm). Returns a JPEG of the field at `ppm` pixels per mm, top-left = field (0, 0).
pub fn warp_grid(jpg: &[u8], grid: &[(f64, f64)], n: usize, field_mm: f64, ppm: f64) -> Result<Vec<u8>, String> {
    warp_grid_rect(jpg, grid, (n, n), field_mm / (n.max(2) - 1) as f64, (field_mm, field_mm), ppm)
}

/// The same for a `w` × `h` grid (row by row from the top-left), its points `pitch` mm apart,
/// straightened onto a `size` mm field (width, height) at `ppm` pixels a millimeter.
pub fn warp_grid_rect(jpg: &[u8], grid: &[(f64, f64)], (gw, gh): (usize, usize), pitch: f64, size: (f64, f64), ppm: f64) -> Result<Vec<u8>, String> {
    if gw < 2 || gh < 2 || grid.len() != gw * gh {
        return Err(format!("the camera calibration has {} points, not {}", grid.len(), gw * gh));
    }
    let src = image::load_from_memory(jpg).map_err(|e| format!("couldn't read the photo: {e}"))?.to_rgb8();
    let (sw, sh) = (src.width() as f64, src.height() as f64);
    let (ow, oh) = ((size.0 * ppm).round() as u32, (size.1 * ppm).round() as u32);
    let mut out = image::RgbImage::new(ow, oh);
    for v in 0..oh {
        for u in 0..ow {
            let (x, y) = ((u as f64 + 0.5) / ppm, (v as f64 + 0.5) / ppm);
            let (fi, fj) = ((x / pitch).clamp(0.0, (gw - 1) as f64 - 1e-9), (y / pitch).clamp(0.0, (gh - 1) as f64 - 1e-9));
            let (i, j) = (fi.floor() as usize, fj.floor() as usize);
            let (tx, ty) = (fi - i as f64, fj - j as f64);
            let p = |a: usize, b: usize| grid[b * gw + a];
            let (p00, p10, p01, p11) = (p(i, j), p(i + 1, j), p(i, j + 1), p(i + 1, j + 1));
            let ix = (p00.0 * (1.0 - tx) + p10.0 * tx) * (1.0 - ty) + (p01.0 * (1.0 - tx) + p11.0 * tx) * ty;
            let iy = (p00.1 * (1.0 - tx) + p10.1 * tx) * (1.0 - ty) + (p01.1 * (1.0 - tx) + p11.1 * tx) * ty;
            if ix < 0.0 || iy < 0.0 || ix >= sw - 1.0 || iy >= sh - 1.0 {
                continue;
            }
            // bilinear sample
            let (x0, y0) = (ix.floor() as u32, iy.floor() as u32);
            let (fx, fy) = (ix - x0 as f64, iy - y0 as f64);
            let c = |dx: u32, dy: u32| src.get_pixel(x0 + dx, y0 + dy).0;
            let (a, b, cc, d) = (c(0, 0), c(1, 0), c(0, 1), c(1, 1));
            let mut px = [0u8; 3];
            for k in 0..3 {
                let top = a[k] as f64 * (1.0 - fx) + b[k] as f64 * fx;
                let bot = cc[k] as f64 * (1.0 - fx) + d[k] as f64 * fx;
                px[k] = (top * (1.0 - fy) + bot * fy).round() as u8;
            }
            out.put_pixel(u, v, image::Rgb(px));
        }
    }
    let mut buf = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 88).encode_image(&out).map_err(|e| format!("couldn't save the photo: {e}"))?;
    Ok(buf)
}

/// A photo turned upside down (180°): for a camera that sees the field the other way round (the xTool F1, PiLight#104).
pub fn turn_half(jpg: &[u8]) -> Result<Vec<u8>, String> {
    let img = image::imageops::rotate180(&decode(jpg)?);
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 92)
        .encode_image(&img)
        .map_err(|e| format!("couldn't save the photo: {e}"))?;
    Ok(out)
}

pub fn upright_near(jpg: &[u8]) -> Result<Vec<u8>, String> {
    let img = image::imageops::rotate270(&decode(jpg)?);
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 92)
        .encode_image(&img)
        .map_err(|e| format!("couldn't save the photo: {e}"))?;
    Ok(out)
}

/// A bright, roughly round spot.
#[derive(Debug, Clone, Serialize)]
pub struct Blob {
    pub x: f64,
    pub y: f64,
    /// pixels (full resolution)
    pub area: f64,
    /// bounding-box size, px
    pub w: f64,
    pub h: f64,
    /// area / bounding-box area (a filled disc ≈ 0.785, a ring less)
    pub fill: f64,
}

/// Where the red dot is: the strongest red gain between `on` and `off`,
/// refined to a weighted centroid. None when there's no clear dot.
pub fn find_dot(on: &RgbImage, off: &RgbImage) -> Option<(f64, f64)> {
    find_dot_near(on, off, None).map(|(x, y, _)| (x, y))
}

/// `find_dot`, optionally only within `r` px of an expected position.
/// Also returns the strength (sum of red gain round the peak).
pub fn find_dot_near(on: &RgbImage, off: &RgbImage, near: Option<(f64, f64, f64)>) -> Option<(f64, f64, f64)> {
    let (w, h) = on.dimensions();
    if off.dimensions() != (w, h) {
        return None;
    }
    let score = |x: u32, y: u32| -> f32 {
        let p = on.get_pixel(x, y);
        let q = off.get_pixel(x, y);
        let dr = p[0] as f32 - q[0] as f32;
        let dg = p[1] as f32 - q[1] as f32;
        let db = p[2] as f32 - q[2] as f32;
        (dr - 0.5 * (dg + db)).max(0.0)
    };
    // coarse search on a 2-px grid for the strongest 9×9 neighborhood
    let mut s = vec![0f32; (w * h) as usize];
    for y in 0..h {
        for x in 0..w {
            s[(y * w + x) as usize] = score(x, y);
        }
    }
    let r = 4i64;
    let mut best = (0f32, 0i64, 0i64);
    let (ylo, yhi, xlo, xhi) = match near {
        Some((nx, ny, nr)) => (
            ((ny - nr) as i64).max(r), ((ny + nr) as i64).min(h as i64 - r),
            ((nx - nr) as i64).max(r), ((nx + nr) as i64).min(w as i64 - r),
        ),
        None => (r, h as i64 - r, r, w as i64 - r),
    };
    for y in (ylo..yhi.max(ylo)).step_by(2) {
        for x in (xlo..xhi.max(xlo)).step_by(2) {
            if s[(y * w as i64 + x) as usize] < 8.0 {
                continue;
            }
            let mut t = 0.0;
            for dy in -r..=r {
                for dx in -r..=r {
                    t += s[((y + dy) * w as i64 + x + dx) as usize];
                }
            }
            if t > best.0 {
                best = (t, x, y);
            }
        }
    }
    // a real dot is a few hundred to thousands; JPEG noise stays far below
    let min = if near.is_some() { 250.0 } else { 600.0 };
    if best.0 < min {
        return None;
    }
    let (cx, cy) = (best.1, best.2);
    let (mut sx, mut sy, mut sw) = (0f64, 0f64, 0f64);
    let rr = 12i64;
    for y in (cy - rr).max(0)..(cy + rr).min(h as i64) {
        for x in (cx - rr).max(0)..(cx + rr).min(w as i64) {
            let v = s[(y * w as i64 + x) as usize] as f64;
            if v > 4.0 {
                sx += v * x as f64;
                sy += v * y as f64;
                sw += v;
            }
        }
    }
    (sw > 0.0).then(|| (sx / sw, sy / sw, best.0 as f64))
}

/// Bright, near-white, compact blobs (candidate markers). Works on a 2×
/// downsample for speed; results are scaled back to full resolution.
pub fn bright_blobs(img: &RgbImage) -> Vec<Blob> {
    let (fw, fh) = img.dimensions();
    let (w, h) = (fw / 2, fh / 2);
    // luminance + whiteness at half size
    let mut lum = vec![0u8; (w * h) as usize];
    for y in 0..h {
        for x in 0..w {
            let mut acc = [0u32; 3];
            for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                let p = img.get_pixel(2 * x + dx, 2 * y + dy);
                for c in 0..3 {
                    acc[c] += p[c] as u32;
                }
            }
            let (r, g, b) = (acc[0] / 4, acc[1] / 4, acc[2] / 4);
            let mx = r.max(g).max(b);
            let mn = r.min(g).min(b);
            // white-ish: bright and not strongly colored
            lum[(y * w + x) as usize] = if mx - mn < 60 { ((r * 3 + g * 6 + b) / 10) as u8 } else { 0 };
        }
    }
    // local contrast: brighter than the surrounding 31×31 mean by a margin
    let integral = {
        let mut ii = vec![0u64; ((w + 1) * (h + 1)) as usize];
        for y in 0..h {
            let mut row = 0u64;
            for x in 0..w {
                row += lum[(y * w + x) as usize] as u64;
                ii[((y + 1) * (w + 1) + x + 1) as usize] = ii[(y * (w + 1) + x + 1) as usize] + row;
            }
        }
        ii
    };
    let box_mean = |x: u32, y: u32, r: u32| -> f64 {
        let (x0, y0) = (x.saturating_sub(r), y.saturating_sub(r));
        let (x1, y1) = ((x + r + 1).min(w), (y + r + 1).min(h));
        let at = |xx: u32, yy: u32| integral[(yy * (w + 1) + xx) as usize] as f64;
        (at(x1, y1) - at(x0, y1) - at(x1, y0) + at(x0, y0)) / ((x1 - x0) * (y1 - y0)) as f64
    };
    let mut on = vec![false; (w * h) as usize];
    for y in 0..h {
        for x in 0..w {
            let l = lum[(y * w + x) as usize] as f64;
            on[(y * w + x) as usize] = l > 110.0 && l > box_mean(x, y, 15) + 40.0;
        }
    }
    // connected components
    let mut seen = vec![false; (w * h) as usize];
    let mut out = Vec::new();
    let mut stack = Vec::new();
    for start in 0..(w * h) as usize {
        if !on[start] || seen[start] {
            continue;
        }
        seen[start] = true;
        stack.push(start);
        let (mut n, mut sx, mut sy) = (0f64, 0f64, 0f64);
        let (mut x0, mut y0, mut x1, mut y1) = (u32::MAX, u32::MAX, 0, 0);
        while let Some(i) = stack.pop() {
            let (x, y) = ((i as u32) % w, (i as u32) / w);
            n += 1.0;
            sx += x as f64;
            sy += y as f64;
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);
            for (dx, dy) in [(-1i32, 0i32), (1, 0), (0, -1), (0, 1)] {
                let (nx, ny) = (x as i32 + dx, y as i32 + dy);
                if nx < 0 || ny < 0 || nx >= w as i32 || ny >= h as i32 {
                    continue;
                }
                let j = (ny as u32 * w + nx as u32) as usize;
                if on[j] && !seen[j] {
                    seen[j] = true;
                    stack.push(j);
                }
            }
        }
        let (bw, bh) = ((x1 - x0 + 1) as f64, (y1 - y0 + 1) as f64);
        // compact, roughly round, not tiny specks or long glints
        if n < 12.0 || n > 4000.0 || bw / bh > 1.8 || bh / bw > 1.8 {
            continue;
        }
        out.push(Blob {
            x: (sx / n) * 2.0 + 0.5,
            y: (sy / n) * 2.0 + 0.5,
            area: n * 4.0,
            w: bw * 2.0,
            h: bh * 2.0,
            fill: n / (bw * bh),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn near_photo_turns_left_edge_to_bottom() {
        // 40×20, white on the left quarter (the bed front in a raw near photo)
        let img = RgbImage::from_fn(40, 20, |x, _| if x < 10 { image::Rgb([255, 255, 255]) } else { image::Rgb([0, 0, 0]) });
        let mut jpg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg, 95).encode_image(&img).unwrap();
        let up = decode(&upright_near(&jpg).unwrap()).unwrap();
        assert_eq!((up.width(), up.height()), (20, 40));
        assert!(up.get_pixel(10, 36)[0] > 200, "front should be at the bottom");
        assert!(up.get_pixel(10, 4)[0] < 50);
    }

    #[test]
    fn half_turn_puts_the_top_left_bottom_right() {
        // 40×20, white in the top-left corner only
        let img = RgbImage::from_fn(40, 20, |x, y| if x < 10 && y < 5 { image::Rgb([255, 255, 255]) } else { image::Rgb([0, 0, 0]) });
        let mut jpg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg, 95).encode_image(&img).unwrap();
        let t = decode(&turn_half(&jpg).unwrap()).unwrap();
        assert_eq!((t.width(), t.height()), (40, 20));
        assert!(t.get_pixel(35, 18)[0] > 200, "the top-left corner should be at the bottom right");
        assert!(t.get_pixel(4, 2)[0] < 50);
    }
}
