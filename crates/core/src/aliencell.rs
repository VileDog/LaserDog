//! Aliencell's own job files (the X1 on Wi-Fi), as Aliencell Space 1.7.8 writes them (recorded 2026-12-08, see
//! CLAUDE.md "Aliencell's own protocol"). A job is an `.al` file: a zip of `al_info.json` (where the work is and its
//! size), `work.gcode` (the job, relative to its start corner), `border.gcode` (its frame) and three pictures. A
//! frame alone is `border.gcode`. The laser moves to the start corner itself (ExecFile / WalkBorder say where).
//!
//! Coordinates are the design's (rear-left origin, Y toward the front): the laser reported the burned square's
//! G-code `Y36.771` as its Y growing, and homes to the rear left.

use image::{Rgba, RgbaImage};

use crate::gcode::num;
use crate::machine::Machine;
use crate::plan::Job;

/// What Aliencell Space put before the moves (setup the firmware expects; only `M4` / `S` are known for sure).
const WORK_START: &[&str] = &["G00 G17 G40 G21 G54 G90", "G91", "M888S1", "M4L15", "M106S500", "M108S300", "M8S130", "G4P800", "M4S0"];
/// …and after them: beam off, back to absolute, air and fans off after 30 s, park and home.
const WORK_END: &[&str] = &[
    "M4S0", "M888S0", "G90", "M5", "M400", "DISABLE_LID_DETECTION", "M9", "M107T30", "M109T30", "G0Z0", "G0X0Y0", "G28", "M2",
];
/// The frame's speed, mm/min (Aliencell Space's).
const FRAME_FEED: f64 = 9000.0;
/// Aliencell Space draws its pictures at this many pixels per mm (1729 px for the 610 mm bed).
const PX_PER_MM: f64 = 1729.0 / 610.0;

/// Where a job (or frame) sits on the bed, design mm.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

impl Bounds {
    pub fn width(&self) -> f64 {
        self.x1 - self.x0
    }
    pub fn height(&self) -> f64 {
        self.y1 - self.y0
    }
    fn of(points: impl Iterator<Item = (f64, f64)>) -> Option<Bounds> {
        let mut b: Option<Bounds> = None;
        for (x, y) in points {
            b = Some(match b {
                None => Bounds { x0: x, y0: y, x1: x, y1: y },
                Some(b) => Bounds { x0: b.x0.min(x), y0: b.y0.min(y), x1: b.x1.max(x), y1: b.y1.max(y) },
            });
        }
        b
    }
}

/// Every point the head goes to while the job runs (the moves' ends; the first move starts at the corner).
fn points(job: &Job, m: &Machine) -> Vec<(f64, f64)> {
    job.sections.iter().flat_map(|s| s.moves.iter().map(|v| m.to_machine(v.x, v.y))).collect()
}

/// The box a job's moves stay in.
pub fn job_bounds(job: &Job, m: &Machine) -> Option<Bounds> {
    Bounds::of(points(job, m).into_iter())
}

/// The box round a frame's path.
pub fn path_bounds(path: &[(f64, f64)], m: &Machine) -> Option<Bounds> {
    Bounds::of(path.iter().map(|&(x, y)| m.to_machine(x, y)))
}

/// Rounded to the 0.001 mm the file is written in, so steps add up to exactly where the head should be.
fn milli(v: f64) -> i64 {
    (v * 1000.0).round() as i64
}

fn mm(v: i64) -> String {
    num(v as f64 / 1000.0)
}

/// `work.gcode`: the job's moves relative to `b`'s corner (where the laser puts the head first), power in tenths
/// of a percent of `S` (Aliencell Space's S273 was 27.3 %), feed in mm/min, written only when they change.
pub fn work_gcode(job: &Job, m: &Machine, b: &Bounds) -> String {
    let mut out: Vec<String> = WORK_START.iter().map(|s| s.to_string()).collect();
    let (mut px, mut py) = (milli(b.x0), milli(b.y0));
    let (mut feed, mut power) = (-1.0, -1.0);
    for s in &job.sections {
        for v in &s.moves {
            let (x, y) = m.to_machine(v.x, v.y);
            let (nx, ny) = (milli(x), milli(y));
            let (dx, dy) = (nx - px, ny - py);
            if dx == 0 && dy == 0 {
                continue;
            }
            let mut l = String::from(if v.rapid { "G0" } else { "G1" });
            if dx != 0 {
                l += &format!("X{}", mm(dx));
            }
            if dy != 0 {
                l += &format!("Y{}", mm(dy));
            }
            if !v.rapid {
                let s_val = (v.power.clamp(0.0, 1.0) * 1000.0).round();
                if s_val != power {
                    l += &format!("S{}", s_val as i64);
                    power = s_val;
                }
                if v.feed != feed {
                    l += &format!("F{}", num(v.feed));
                    feed = v.feed;
                }
            }
            out.push(l);
            (px, py) = (nx, ny);
        }
    }
    out.extend(WORK_END.iter().map(|s| s.to_string()));
    out.join("\n") + "\n"
}

/// `border.gcode`: the box traced from its corner, beam off.
pub fn border_gcode(b: &Bounds) -> String {
    let (w, h) = (mm(milli(b.width())), mm(milli(b.height())));
    let f = num(FRAME_FEED);
    format!("G00 G17 G40 G21 G54 G90\nG91\nG1X{w}F{f}\nG1Y{h}F{f}\nG1X-{w}F{f}\nG1Y-{h}F{f}\nG90\nM2\n")
}

/// How long the moves take at their feeds, milliseconds (no acceleration: the laser shows it as the job's time).
fn duration_ms(job: &Job, m: &Machine, b: &Bounds) -> u64 {
    let (mut x, mut y) = (b.x0, b.y0);
    let mut s = 0.0;
    for v in job.sections.iter().flat_map(|s| s.moves.iter()) {
        let (nx, ny) = m.to_machine(v.x, v.y);
        let feed = if v.feed > 0.0 { v.feed } else { m.max_rate.max(1.0) };
        s += ((nx - x).hypot(ny - y)) / feed * 60.0;
        (x, y) = (nx, ny);
    }
    (s * 1000.0).round() as u64
}

/// `al_info.json`: the fields Aliencell Space wrote, filled in for this job.
pub fn al_info(job: &Job, m: &Machine, b: &Bounds, now: (&str, &str), version: &str) -> String {
    let cuts = job.sections.iter().flat_map(|s| s.moves.iter()).filter(|v| !v.rapid && v.power > 0.0);
    let (mut pmin, mut pmax, mut smin, mut smax) = (f64::MAX, 0.0f64, f64::MAX, 0.0f64);
    for v in cuts {
        let p = (v.power * 1000.0).round();
        pmin = pmin.min(p);
        pmax = pmax.max(p);
        smin = smin.min(v.feed / 60.0);
        smax = smax.max(v.feed / 60.0);
    }
    if pmax == 0.0 {
        (pmin, smin) = (0.0, 0.0);
    }
    let j = serde_json::json!({
        "header": {
            "date": now.0, "format": "tar", "software_product": "PiLight", "software_version": version,
            "time": now.1, "version": 3,
        },
        "laser": { "model": m.model, "power": m.watts },
        "machine": { "height": m.bed_h, "model": "X1", "width": m.bed_w },
        "material": { "angle": 0, "category": "", "diameter": 0, "name": "Unknown Material", "thickness": 0 },
        "work": {
            "cross_laser_offset_with_start_x": 0, "cross_laser_offset_with_start_y": 0,
            "duration_time": duration_ms(job, m, b),
            "has_cutting": false, "has_engraving": true,
            "height": b.height(), "width": b.width(),
            "left_overscan_distance": 0, "right_overscan_distance": 0,
            "legal_start_x": 0, "legal_start_y": 0,
            "legal_end_x": (m.bed_w - b.width()).max(0.0), "legal_end_y": (m.bed_h - b.height()).max(0.0),
            "location_x": b.x1, "location_y": b.y1,
            "max_cutting_power": 0, "max_cutting_speed": 0, "min_cutting_power": 0, "min_cutting_speed": 0,
            "max_engraving_power": pmax, "min_engraving_power": pmin,
            "max_engraving_speed": smax, "min_engraving_speed": smin,
            "mode": 1, "origin_type": 1, "start_a": 0,
            "start_x": b.x0, "start_y": b.y0,
        },
    });
    serde_json::to_string_pretty(&j).unwrap_or_default()
}

/// The job's burned lines drawn in black on a see-through picture `w` × `h`, design point (x, y) at
/// `((x − ox) · k, (y − oy) · k)`.
fn draw(job: &Job, m: &Machine, w: u32, h: u32, ox: f64, oy: f64, k: f64) -> Vec<u8> {
    let mut img = RgbaImage::new(w.max(1), h.max(1));
    let ink = Rgba([0, 0, 0, 255]);
    for s in &job.sections {
        let mut prev: Option<(f64, f64)> = None;
        for v in &s.moves {
            let (x, y) = m.to_machine(v.x, v.y);
            let p = ((x - ox) * k, (y - oy) * k);
            if let (Some(a), false, true) = (prev, v.rapid, v.power > 0.0) {
                let n = ((p.0 - a.0).abs().max((p.1 - a.1).abs()).ceil() as usize).max(1);
                for i in 0..=n {
                    let t = i as f64 / n as f64;
                    let (px, py) = (a.0 + (p.0 - a.0) * t, a.1 + (p.1 - a.1) * t);
                    if px >= 0.0 && py >= 0.0 && (px as u32) < img.width() && (py as u32) < img.height() {
                        img.put_pixel(px as u32, py as u32, ink);
                    }
                }
            }
            prev = Some(p);
        }
    }
    let mut out = Vec::new();
    let _ = image::DynamicImage::ImageRgba8(img).write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png);
    out
}

/// The `.al` job file. `now` is the date and time ("2026-12-08", "09:52:28"), `version` PiLight's.
pub fn build_al(job: &Job, m: &Machine, now: (&str, &str), version: &str) -> Result<Vec<u8>, String> {
    let b = job_bounds(job, m).ok_or("Nothing to burn.")?;
    if b.x0 < -0.5 || b.y0 < -0.5 || b.x1 > m.bed_w + 0.5 || b.y1 > m.bed_h + 0.5 {
        return Err(format!(
            "The job runs off the work area ({}–{} × {}–{} mm on a {} × {} mm bed). Move it in, or turn overscan down.",
            num(b.x0), num(b.x1), num(b.y0), num(b.y1), num(m.bed_w), num(m.bed_h)
        ));
    }
    let k = PX_PER_MM;
    let platform = draw(job, m, (m.bed_w * k).round() as u32, (m.bed_h * k).round() as u32, 0.0, 0.0, k);
    let border = draw(job, m, (b.width() * k).ceil() as u32 + 1, (b.height() * k).ceil() as u32 + 1, b.x0, b.y0, k);
    let fit = (333.0 / b.width().max(0.1)).min(222.0 / b.height().max(0.1));
    let (ox, oy) = (b.x0 - (333.0 / fit - b.width()) / 2.0, b.y0 - (222.0 / fit - b.height()) / 2.0);
    let preview = draw(job, m, 333, 222, ox, oy, fit);
    let info = al_info(job, m, &b, now, version);
    let work = work_gcode(job, m, &b);
    let frame = border_gcode(&b);
    Ok(crate::xtool_v2::zip_of(
        &[
            ("al_info.json", info.as_bytes()),
            ("platform.png", &platform),
            ("border.png", &border),
            ("preview_333x222.png", &preview),
            ("work.gcode", work.as_bytes()),
            ("border.gcode", frame.as_bytes()),
        ],
        true,
    ))
}

/// Where the bed is in the laser's two straightened camera pictures (`/photo/left_out.jpg` and `right_out.jpg`,
/// 3200 × 2200 each, flat, turned 90° to the bed: picture X runs toward the bed's rear, picture Y toward its right).
/// Each maps bed mm (rear-left origin, Y toward the front) to picture pixels: (u, v) = (a + b·x + c·y, d + e·x + f·y).
/// Fitted 2026-12-08 on the user's X1 from four 20 mm squares burned at (200, 120), (260, 330) (left camera) and
/// (400, 120), (500, 330) (right camera), within ~1 pixel (0.17 mm): 6.45 pixels per mm. The left picture covers bed
/// X −8…332, the right 292…633; PiLight joins them at `PHOTO_JOIN_X`. Aliencell's own stitch (`combined.jpg`) is not
/// used: it leaves bed X ≈ 296–329 out (seen 2026-12-08), and its printed ruler isn't the bed's scale.
pub const PHOTO_LEFT: ([f64; 3], [f64; 3]) = ([3090.48857, 0.01778, -6.41279], [52.19854, 6.45499, 0.01746]);
pub const PHOTO_RIGHT: ([f64; 3], [f64; 3]) = ([3094.0633, 0.00321, -6.41826], [-1881.5, 6.45, 0.0]);
pub const PHOTO_JOIN_X: f64 = 312.0;

/// Which picture (false = left, true = right) shows bed point (x, y) mm, and where in it.
pub fn bed_to_photo(x: f64, y: f64) -> (bool, (f64, f64)) {
    let right = x >= PHOTO_JOIN_X;
    let c = if right { &PHOTO_RIGHT } else { &PHOTO_LEFT };
    let f = |k: &[f64; 3]| k[0] + k[1] * x + k[2] * y;
    (right, (f(&c.0), f(&c.1)))
}

/// One picture from the laser laid over the whole work area (bed_w × bed_h mm at `ppm` pixels per mm), as a JPEG: for
/// an Aliencell with one camera (the E1), whose picture hasn't been fitted to burned squares yet.
pub fn photo_over_bed(one: &[u8], bed_w: f64, bed_h: f64, ppm: f64) -> Result<Vec<u8>, String> {
    let img = image::load_from_memory(one).map_err(|e| format!("couldn't read the photo: {e}"))?.to_rgb8();
    let (ow, oh) = ((bed_w * ppm).round().max(1.0) as u32, (bed_h * ppm).round().max(1.0) as u32);
    let out = image::imageops::resize(&img, ow, oh, image::imageops::FilterType::Triangle);
    let mut buf = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 88)
        .encode_image(&out)
        .map_err(|e| format!("couldn't save the photo: {e}"))?;
    Ok(buf)
}

/// The laser's two camera pictures joined, cut and scaled to the work area (bed_w × bed_h mm at `ppm` pixels per
/// mm), as a JPEG: what the Camera panel lays over the bed.
pub fn photos_to_bed(left: &[u8], right: &[u8], bed_w: f64, bed_h: f64, ppm: f64) -> Result<Vec<u8>, String> {
    let load = |b: &[u8]| image::load_from_memory(b).map(|i| i.to_rgb8()).map_err(|e| format!("couldn't read the photo: {e}"));
    let pics = [load(left)?, load(right)?];
    let (ow, oh) = ((bed_w * ppm).round() as u32, (bed_h * ppm).round() as u32);
    let mut out = image::RgbImage::new(ow, oh);
    for v in 0..oh {
        for u in 0..ow {
            let (r, (ix, iy)) = bed_to_photo((u as f64 + 0.5) / ppm, (v as f64 + 0.5) / ppm);
            let src = &pics[r as usize];
            if ix < 0.0 || iy < 0.0 || ix >= src.width() as f64 - 1.0 || iy >= src.height() as f64 - 1.0 {
                continue;
            }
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
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 88)
        .encode_image(&out)
        .map_err(|e| format!("couldn't save the photo: {e}"))?;
    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_photo_covers_the_e1_bed() {
        let mut src = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut src).encode_image(&image::RgbImage::from_pixel(64, 48, image::Rgb([200, 100, 50]))).unwrap();
        let out = image::load_from_memory(&photo_over_bed(&src, 305.0, 305.0, 4.0).unwrap()).unwrap();
        assert_eq!((out.width(), out.height()), (1220, 1220));
    }
    use crate::machine::Origin;
    use crate::plan::{Mv, Section};

    fn x1() -> Machine {
        Machine { bed_w: 610.0, bed_h: 465.0, origin: Origin::RearLeft, model: "X1-PW20-01".into(), watts: 20.0, ..Machine::default() }
    }

    /// Aliencell Space's square (recorded 2026-12-08): 47.033 × 36.771 mm at (251.981, 239.341), 27.3 %, 400 mm/s.
    fn square() -> Job {
        let (x, y, w, h) = (251.981293, 239.34111, 47.032715, 36.771011);
        let mv = |x, y, rapid| Mv { x, y, power: if rapid { 0.0 } else { 0.273 }, feed: if rapid { 6000.0 } else { 24000.0 }, rapid };
        Job {
            sections: vec![Section {
                layer: Default::default(),
                moves: vec![mv(x, y, true), mv(x + w, y, false), mv(x + w, y + h, false), mv(x, y + h, false), mv(x, y, false)].into(),
                depth: 0.0,
                repeat: 1,
            }],
            start: Default::default(),
        }
    }

    #[test]
    fn writes_the_square_as_aliencell_space_did() {
        let (job, m) = (square(), x1());
        let b = job_bounds(&job, &m).unwrap();
        assert!((b.x0 - 251.981293).abs() < 1e-9 && (b.y1 - 276.112121).abs() < 1e-5);
        let g = work_gcode(&job, &m, &b);
        // the recorded file, less the first line's P3000Q2000 (meaning unknown)
        let recorded = "G00 G17 G40 G21 G54 G90\nG91\nM888S1\nM4L15\nM106S500\nM108S300\nM8S130\nG4P800\nM4S0\n\
            G1X47.033S273F24000\nY36.771\nX-47.033\nY-36.771\n\
            M4S0\nM888S0\nG90\nM5\nM400\nDISABLE_LID_DETECTION\nM9\nM107T30\nM109T30\nG0Z0\nG0X0Y0\nG28\nM2\n";
        let ours = g.replace("G1Y36.771", "Y36.771").replace("G1X-47.033", "X-47.033").replace("G1Y-36.771", "Y-36.771");
        assert_eq!(ours, recorded);
        let recorded_border = "G00 G17 G40 G21 G54 G90\nG91\nG1X47.033F9000\nG1Y36.771F9000\nG1X-47.033F9000\nG1Y-36.771F9000\nG90\nM2\n";
        assert_eq!(border_gcode(&b), recorded_border);
    }

    #[test]
    fn relative_steps_add_up_to_where_the_head_should_be() {
        let m = x1();
        let mut moves = vec![Mv { x: 10.0, y: 10.0, power: 0.0, feed: 6000.0, rapid: true }];
        for i in 1..=1000 {
            moves.push(Mv { x: 10.0 + i as f64 * 0.1234567, y: 10.0 + (i % 7) as f64 * 0.3333333, power: 0.5, feed: 3000.0, rapid: false });
        }
        let last = *moves.last().unwrap();
        let job = Job { sections: vec![Section { layer: Default::default(), moves: moves.into(), depth: 0.0, repeat: 1 }], start: Default::default() };
        let b = job_bounds(&job, &m).unwrap();
        let g = work_gcode(&job, &m, &b);
        let (mut x, mut y) = (b.x0, b.y0);
        for l in g.lines().filter(|l| l.starts_with("G0X") || l.starts_with("G0Y") || l.starts_with("G1X") || l.starts_with("G1Y")) {
            let val = |c: char| -> f64 {
                l.find(c).map(|i| l[i + 1..].split(|ch: char| ch.is_ascii_alphabetic()).next().unwrap().parse().unwrap()).unwrap_or(0.0)
            };
            x += val('X');
            y += val('Y');
        }
        assert!((x - last.x).abs() < 0.0006 && (y - last.y).abs() < 0.0006, "{x} {y} vs {} {}", last.x, last.y);
    }

    #[test]
    fn the_job_file_holds_what_the_laser_reads() {
        let (job, m) = (square(), x1());
        let zip = build_al(&job, &m, ("2026-12-08", "09:52:28"), "0.13.0").unwrap();
        assert_eq!(&zip[..4], b"PK\x03\x04");
        for name in ["al_info.json", "platform.png", "border.png", "preview_333x222.png", "work.gcode", "border.gcode"] {
            assert!(zip.windows(name.len()).any(|w| w == name.as_bytes()), "{name}");
        }
        let b = job_bounds(&job, &m).unwrap();
        let info: serde_json::Value = serde_json::from_str(&al_info(&job, &m, &b, ("d", "t"), "v")).unwrap();
        assert_eq!(info["work"]["max_engraving_power"], 273.0);
        assert_eq!(info["work"]["max_engraving_speed"], 400.0);
        assert!((info["work"]["legal_end_x"].as_f64().unwrap() - 562.967285).abs() < 1e-5);
        assert!((info["work"]["location_y"].as_f64().unwrap() - 276.112121).abs() < 1e-5);
    }

    #[test]
    fn refuses_a_job_off_the_bed() {
        let mut job = square();
        let mut far = job.sections[0].moves.list().into_owned();
        far[2].x = 700.0;
        job.sections[0].moves = far.into();
        assert!(build_al(&job, &x1(), ("d", "t"), "v").unwrap_err().contains("off the work area"));
    }

    #[test]
    fn the_photo_mapping_finds_the_burned_squares() {
        // where the 20 mm squares' edges were measured in each picture (2026-12-08): bed corner → (u, v)
        let seen = [
            ((200.0, 120.0), false, (2325.0, 1346.0)),
            ((220.0, 140.0), false, (2196.0, 1474.0)),
            ((260.0, 330.0), false, (980.0, 1736.0)),
            ((280.0, 350.0), false, (850.0, 1866.0)),
            ((400.0, 120.0), true, (2325.0, 699.0)),
            ((420.0, 140.0), true, (2197.0, 827.0)),
            ((500.0, 330.0), true, (978.0, 1343.0)),
            ((520.0, 350.0), true, (849.0, 1473.0)),
        ];
        for ((x, y), right, (pu, pv)) in seen {
            let (r, (u, v)) = bed_to_photo(x, y);
            assert!(r == right && (u - pu).abs() < 2.0 && (v - pv).abs() < 2.0, "{x},{y}: {u},{v} not {pu},{pv}");
        }
        // every point of the bed is in one of the pictures (3200 × 2200)
        for (x, y) in [(0.0, 0.0), (311.9, 0.0), (312.0, 465.0), (610.0, 465.0), (0.0, 465.0), (610.0, 0.0)] {
            let (_, (u, v)) = bed_to_photo(x, y);
            assert!((0.0..3200.0).contains(&u) && (0.0..2200.0).contains(&v), "{x},{y}: {u},{v}");
        }
    }

    /// `PILIGHT_ALIENCELL_PHOTOS=<folder with left_out.jpg and right_out.jpg> cargo test -p pilight-core --lib
    /// cut_a_photo -- --ignored`: writes the joined photo cut to the X1's work area there (bed.jpg), to check by eye.
    #[test]
    #[ignore]
    fn cut_a_photo() {
        let d = std::path::PathBuf::from(std::env::var("PILIGHT_ALIENCELL_PHOTOS").unwrap());
        let rd = |n: &str| std::fs::read(d.join(n)).unwrap();
        let out = photos_to_bed(&rd("left_out.jpg"), &rd("right_out.jpg"), 610.0, 465.0, 2.0).unwrap();
        std::fs::write(d.join("bed.jpg"), out).unwrap();
    }
}
