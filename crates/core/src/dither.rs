//! Dithering. Input is gray (0 black … 1 white); output is burn intensity
//! (0 = no burn … 1 = full burn).

use crate::model::Dither;

type Kernel = (&'static [(i32, i32, f32)], f32);

const FLOYD: Kernel = (&[(1, 0, 7.0), (-1, 1, 3.0), (0, 1, 5.0), (1, 1, 1.0)], 16.0);
const ATKINSON: Kernel = (&[(1, 0, 1.0), (2, 0, 1.0), (-1, 1, 1.0), (0, 1, 1.0), (1, 1, 1.0), (0, 2, 1.0)], 8.0);
const JARVIS: Kernel = (
    &[
        (1, 0, 7.0), (2, 0, 5.0),
        (-2, 1, 3.0), (-1, 1, 5.0), (0, 1, 7.0), (1, 1, 5.0), (2, 1, 3.0),
        (-2, 2, 1.0), (-1, 2, 3.0), (0, 2, 5.0), (1, 2, 3.0), (2, 2, 1.0),
    ],
    48.0,
);
const STUCKI: Kernel = (
    &[
        (1, 0, 8.0), (2, 0, 4.0),
        (-2, 1, 2.0), (-1, 1, 4.0), (0, 1, 8.0), (1, 1, 4.0), (2, 1, 2.0),
        (-2, 2, 1.0), (-1, 2, 2.0), (0, 2, 4.0), (1, 2, 2.0), (2, 2, 1.0),
    ],
    42.0,
);

fn bayer8(x: usize, y: usize) -> f32 {
    let (x, y) = (x as u32 & 7, y as u32 & 7);
    let xc = x ^ y;
    let mut v = 0u32;
    let mut mask = 4u32;
    for _ in 0..3 {
        v = (v << 1) | ((xc & mask) != 0) as u32;
        v = (v << 1) | ((y & mask) != 0) as u32;
        mask >>= 1;
    }
    (v as f32 + 0.5) / 64.0
}

fn diffuse(gray: &[f32], w: usize, h: usize, k: Kernel) -> Vec<f32> {
    let mut buf = gray.to_vec();
    let mut out = vec![0.0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            let old = buf[i];
            let new = if old < 0.5 { 0.0 } else { 1.0 };
            out[i] = 1.0 - new;
            let err = old - new;
            for &(dx, dy, wt) in k.0 {
                let nx = x as i32 + dx;
                let ny = y as i32 + dy;
                if nx >= 0 && (nx as usize) < w && (ny as usize) < h {
                    buf[ny as usize * w + nx as usize] += err * wt / k.1;
                }
            }
        }
    }
    out
}

pub fn dither(gray: &[f32], w: usize, h: usize, mode: Dither) -> Vec<f32> {
    match mode {
        // slices: the darkness, cut into one on/off picture per pass by `slice` (plan.rs)
        Dither::Grayscale | Dither::Slices => gray.iter().map(|g| 1.0 - g).collect(),
        Dither::Threshold => gray.iter().map(|&g| if g < 0.5 { 1.0 } else { 0.0 }).collect(),
        Dither::Ordered => (0..w * h)
            .map(|i| if gray[i] < bayer8(i % w, i / w) { 1.0 } else { 0.0 })
            .collect(),
        Dither::Floyd => diffuse(gray, w, h, FLOYD),
        Dither::Atkinson => diffuse(gray, w, h, ATKINSON),
        Dither::Jarvis => diffuse(gray, w, h, JARVIS),
        // VileDog Labs' Norton White Tile recipe: stretch contrast by 12%, then
        // use Jarvis–Judice–Ninke error diffusion. Keep this in the core so the
        // preview and the generated laser moves use the same treatment.
        Dither::Norton => {
            let higher_contrast: Vec<f32> = gray.iter()
                .map(|&v| ((v - 0.5) * 1.12 + 0.5).clamp(0.0, 1.0))
                .collect();
            diffuse(&higher_contrast, w, h, JARVIS)
        }
        Dither::Stucki => diffuse(gray, w, h, STUCKI),
        // default screen when called without settings: 6-pixel cells at 45°
        Dither::Halftone => halftone(gray, w, h, 6.0, 45.0),
    }
}

/// One relief slice of a darkness map (`Slices`): pass `k` of `n` burns where the darkness is above k / n.
/// Near-white (under half a gray level) never burns; black burns in every pass.
pub fn slice(dark: &[f32], k: usize, n: usize) -> Vec<f32> {
    let n = n.max(1) as f32;
    let level = (k as f32 / n).max(0.5 / 255.0);
    dark.iter().map(|&d| if d > level { 1.0 } else { 0.0 }).collect()
}

/// Newsprint halftone on a grid of `cell` pixels, turned `angle_deg`.
///
/// Each cell's average darkness d sets its dot: below half, a round black dot
/// of area d at the cell center; above half, round white holes of area 1 − d
/// at the cell corners — so the dots join smoothly into a checkerboard at 50 %.
pub fn halftone(gray: &[f32], w: usize, h: usize, cell: f64, angle_deg: f64) -> Vec<f32> {
    use std::collections::HashMap;
    let cell = cell.max(1.0);
    let (s, c) = (-angle_deg).to_radians().sin_cos();
    // pixel center → position in cell units on the turned grid
    let uv = |x: usize, y: usize| {
        let (px, py) = (x as f64 + 0.5, y as f64 + 0.5);
        ((px * c - py * s) / cell, (px * s + py * c) / cell)
    };
    let mut acc: HashMap<(i64, i64), (f64, u32)> = HashMap::new();
    for y in 0..h {
        for x in 0..w {
            let (u, v) = uv(x, y);
            let e = acc.entry((u.floor() as i64, v.floor() as i64)).or_insert((0.0, 0));
            e.0 += 1.0 - gray[y * w + x] as f64;
            e.1 += 1;
        }
    }
    let inv_pi = 1.0 / std::f64::consts::PI;
    let mut out = vec![0.0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let (u, v) = uv(x, y);
            let (cu, cv) = (u.floor(), v.floor());
            let (sum, n) = acc[&(cu as i64, cv as i64)];
            let d = (sum / n as f64).clamp(0.0, 1.0);
            let (fu, fv) = (u - cu, v - cv);
            let on = if d <= 0.5 {
                // black dot: area d of the cell
                let r = (d * inv_pi).sqrt();
                (fu - 0.5).hypot(fv - 0.5) < r
            } else {
                // white holes at the corners: area 1 − d
                let r = ((1.0 - d) * inv_pi).sqrt();
                fu.min(1.0 - fu).hypot(fv.min(1.0 - fv)) >= r
            };
            out[y * w + x] = if on { 1.0 } else { 0.0 };
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mid_gray_dithers_to_about_half() {
        let g = vec![0.5f32; 64 * 64];
        for m in [Dither::Floyd, Dither::Jarvis, Dither::Stucki, Dither::Ordered, Dither::Halftone] {
            let d = dither(&g, 64, 64, m);
            let on = d.iter().filter(|v| **v > 0.5).count() as f32 / d.len() as f32;
            assert!((on - 0.5).abs() < 0.08, "{m:?} gave {on}");
        }
    }
    #[test]
    fn halftone_tracks_tone_across_the_range() {
        for &angle in &[0.0, 45.0, 15.0] {
            for k in 1..10 {
                let dark = k as f32 / 10.0;
                let g = vec![1.0 - dark; 160 * 160];
                let d = halftone(&g, 160, 160, 10.0, angle);
                let on = d.iter().filter(|v| **v > 0.5).count() as f32 / d.len() as f32;
                assert!((on - dark).abs() < 0.06, "angle {angle}: {dark} dark gave {on}");
            }
        }
        let white = halftone(&vec![1.0; 50 * 50], 50, 50, 5.0, 30.0);
        assert!(white.iter().all(|v| *v == 0.0));
        let black = halftone(&vec![0.0; 50 * 50], 50, 50, 5.0, 30.0);
        assert!(black.iter().all(|v| *v == 1.0));
    }

    #[test]
    fn halftone_makes_one_dot_per_cell() {
        // light gray, square screen: separate dots, one per 10 px cell
        let d = halftone(&vec![0.8; 100 * 100], 100, 100, 10.0, 0.0);
        let mut seen = vec![false; d.len()];
        let mut dots = 0;
        for start in 0..d.len() {
            if d[start] < 0.5 || seen[start] {
                continue;
            }
            dots += 1;
            let mut st = vec![start];
            while let Some(i) = st.pop() {
                if seen[i] || d[i] < 0.5 {
                    continue;
                }
                seen[i] = true;
                let (x, y) = (i % 100, i / 100);
                if x > 0 { st.push(i - 1) }
                if x < 99 { st.push(i + 1) }
                if y > 0 { st.push(i - 100) }
                if y < 99 { st.push(i + 100) }
            }
        }
        assert_eq!(dots, 100);
    }

    #[test]
    fn bayer_is_permutation() {
        let mut seen = [false; 64];
        for y in 0..8 {
            for x in 0..8 {
                seen[(bayer8(x, y) * 64.0) as usize] = true;
            }
        }
        assert!(seen.iter().all(|s| *s));
    }
}
