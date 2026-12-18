//! xTool F2 Ultra ("GS004") job files, clean-room from our own recording of xTool Studio
//! (2026-12-01, see `captures/F2U-PROTOCOL-NOTES.md`). The connection, pairing and upload are
//! the X1's (`xtool::v2`); the requests and the job file differ.
//!
//! A job is `tmp.xf`, a tar of `description.json` (per-layer settings), `motion.bgcode` (the
//! G-code, compressed: `encode_bgcode`), `border.gcode` (the frame) and `preview.jpg`. A frame on
//! its own is `tmpFrame.gcode`, plain text. Coordinates are galvo-field mm, S is power in tenths
//! of a percent and F is mm/min, as on the X1. Each layer burns with the MOPA ("red", `G22`, with
//! `G0H<pulse ns>` and `G0Q<kHz>`) or the diode ("blue", `G21`). Coordinates are the canvas's
//! own, 0–220 mm from the top-left of the field (checked 2026-12-01: a frame of a shape at the
//! canvas's center traced in the field's center; converting to the preset's center-origin frame
//! put a lower-left shape up-left of center).

use crate::machine::Machine;
use crate::plan::Job;
use crate::xtool_v2::estimate_seconds;

/// The F2 Ultra UV (machineType GS009): one UV source. From our recording of xTool Studio on the
/// user's (2026-12-03, `captures/F2U-PROTOCOL-NOTES.md`): marker `GS009-4`, each block `G22` /
/// `G90` / `G00Q<kHz>` (no pulse width), frames with `G21` at S117, `"light":"uv"`.
fn uv(m: &Machine) -> bool {
    matches!(m.kind, crate::machine::LaserKind::Uv)
}

/// The model code Studio writes in the markers (`# GS004-4 HEAD`): the laser's `machineType` plus "-4".
fn mark(m: &Machine) -> &'static str {
    if uv(m) { "GS009-4" } else { "GS004-4" }
}

/// The UV's pulse frequency for a layer (Studio's default 40 kHz when the layer has none).
fn uv_khz(l: &crate::model::Layer) -> f64 {
    if l.frequency_khz > 0.0 { l.frequency_khz.round() } else { 40.0 }
}

/// The frame's trace: the diode at 6.4 % (`S64`), 24 m/s (as Studio's); the UV's at 11.7 % (`S117`).
const FRAME_S: i64 = 64;
const FRAME_S_UV: i64 = 117;
const FRAME_F: f64 = 1_440_000.0;

fn num(v: f64) -> String {
    crate::gcode::num(v)
}

/// Whether a layer burns with the diode (else the MOPA).
fn diode(l: &crate::model::Layer) -> bool {
    l.laser_source.eq_ignore_ascii_case("diode")
}

/// Does the job move the laser's lift? Only where the device says the laser takes it (its `jobZ` option), with Motorized Z on.
pub fn steps_z(job: &Job, m: &Machine) -> bool {
    m.z_axis && m.motion == crate::machine::Motion::Galvo && m.option("jobZ") == "focus" && job.sections.iter().any(|s| s.depth.abs() > 1e-9)
}

/// How many times the job moves the lift, or why it can't. `focus_z` when it's known (at sending).
pub fn z_moves(job: &Job, focus_z: Option<f64>) -> Result<usize, String> {
    let (mut n, mut at) = (0, 0.0);
    for s in job.sections.iter().filter(|s| s.moves.burns()) {
        if s.depth.abs() > crate::galvo_z::MAX_DOWN_MM {
            return Err(format!(
                "Layer \"{}\" would move the focus {:.1} mm. PiLight stops at {:.0} mm in a job: use smaller steps, or step down less often.",
                s.layer.name, s.depth.abs(), crate::galvo_z::MAX_DOWN_MM
            ));
        }
        if focus_z.is_some_and(|z| z - s.depth < LOWEST_Z) {
            return Err(format!("Layer \"{}\" needs the head lower than it goes. Put something under the material, press Measure and try again.", s.layer.name));
        }
        if (s.depth - at).abs() > 1e-9 {
            n += 1;
            at = s.depth;
        }
    }
    Ok(n)
}

/// The lift never goes below this, mm, as the laser counts (the bare bed is in focus at 7.62).
const LOWEST_Z: f64 = 1.0;

/// A lift move, with the laser off. `focus_z` is what the laser reported when it focused (bigger is higher, as on thicker
/// material), and the height is given outright, never as a distance: if the laser counted from somewhere else, that
/// would send the head up, away from the material. Not recorded from Studio: the P2S's jobs move their head this way
/// (`G0 Z`). Untested on an F2 Ultra (2026-12-17).
fn z_line(g: &mut String, focus_z: Option<f64>, depth: f64) {
    match focus_z {
        Some(z) => g.push_str(&format!("G90\nG0 S0\nG0 Z{} F600\nG0 F180000\n", num(z - depth))),
        // shown or saved as text: the height is known when the job is sent
        None => g.push_str(&format!("# focus {} mm into the material\n", num(depth))),
    }
}

/// The job's G-code as text, laid out like xTool Studio's (setup, one block per layer, tail).
pub fn gs_motion_gcode(job: &Job, m: &Machine) -> String {
    let mut all = String::new();
    motion_gcode(job, m, None, &mut |g| {
        all.push_str(g);
        Ok(())
    })
    .expect("a String takes everything");
    all
}

/// The same, handed over in pieces of whole lines: a relief's runs to hundreds of megabytes.
fn motion_gcode(job: &Job, m: &Machine, focus_z: Option<f64>, out: &mut dyn FnMut(&str) -> Result<(), String>) -> Result<(), String> {
    use std::fmt::Write;
    const PIECE: usize = 1 << 16;
    let mark = mark(m);
    let mut g = String::with_capacity(PIECE + 256);
    g.push_str("# date=\n# version=1.10.15\n# algorithmVersion=\n");
    g.push_str(&format!("# gc={{\"size\":{{\"w\":{},\"h\":{}}}}}\n", num(m.bed_w), num(m.bed_h)));
    g.push_str("# gc={\"offset\":{\"x\":0,\"y\":0}}\n# gc={\"start\":{\"x\":0,\"y\":0.0000}}\n");
    g.push_str("# gc={\"keys\":[\"x\",\"y\"],\"rm\":1,\"is3DMode\":false}\n# timeConfig=\n");
    // setup, verbatim from Studio's job (opaque xTool codes)
    for line in [
        "G90", "G0 F3000", "G4P5", "G198 P85 \"M9401 D2 V500\"", "M9064 B3", "G198 P70 \"M9064 B3\"",
        "G198 P78 \"M9064 B3\"", "M9039 C2", "G198 P69 \"M9039 C2\"", "G198 P76 \"M9039 V50\"",
        "G198 P76 \"M9043 H1 I1 J1 K194 L1 M1\"", "G4P5",
    ] {
        g.push_str(line);
        g.push('\n');
    }
    g.push_str(&format!("# {mark} HEAD\nG0 F180000\nM4 S0\nG1 F180000\nG0 X0 Y0\n"));
    // Where the beam really is (the head above parks it at 0, 0) and where the planner thinks it is (its
    // start is the laser's own zero: the field's center on a galvo). A cut is drawn from the beam's real
    // place, so when the two differ the job jumps there first. Without this, a design starting exactly at
    // the center lost its first jump and burned a line from the corner (the UV, 2026-12-06).
    let mut real = (0.0_f64, 0.0_f64);
    let mut planned = (job.start.x, job.start.y);
    let steps = steps_z(job, m);
    // begins at the focus Measure found: a job stopped early may have left the head lower
    let mut depth = 0.0;
    if steps {
        z_line(&mut g, focus_z, depth);
    }
    for s in &job.sections {
        let layer_max = s.moves.max_power();
        if layer_max <= 0.0 {
            if let Some(mv) = s.moves.last() {
                planned = (mv.x, mv.y);
            }
            continue;
        }
        if steps && (s.depth - depth).abs() > 1e-9 {
            depth = s.depth;
            z_line(&mut g, focus_z, depth);
        }
        g.push_str(&format!("# {mark} VECTOR HEAD\n# motion_start\nG4P1\n"));
        if uv(m) {
            g.push_str(&format!("G22\nG90\nG0Q{}\n", num(uv_khz(&s.layer))));
        } else if diode(&s.layer) {
            g.push_str("G21\nG90\n");
        } else {
            g.push_str(&format!("G22\nG90\nG0H{}\nG0Q{}\n", num(s.layer.pulse_ns.round()), num(s.layer.frequency_khz.round())));
        }
        g.push_str("G4P1\nM523P40\n");
        g.push_str(&format!("# blockConfig={{\"powerFactor\":{},\"isVector\":true,\"crossDot\":false}}\n", num(layer_max)));
        let mut first_cut = true;
        for mv in &s.moves {
            let (x, y) = (mv.x, mv.y);
            if mv.rapid || mv.power <= 0.0 {
                g.push_str(&format!("G0X{}Y{}\n", num(x), num(y)));
            } else {
                if (real.0 - planned.0).abs() > 1e-6 || (real.1 - planned.1).abs() > 1e-6 {
                    g.push_str(&format!("G0X{}Y{}\n", num(planned.0), num(planned.1)));
                }
                let sv = (mv.power * m.s_max).round().max(1.0) as i64;
                // Studio puts S and F on the first cut of a block; repeating them is harmless
                let _ = first_cut;
                first_cut = false;
                let _ = writeln!(g, "G1X{}Y{}S{}F{}", num(x), num(y), sv, num(mv.feed));
            }
            if g.len() >= PIECE {
                out(&g)?;
                g.clear();
            }
            real = (x, y);
            planned = (x, y);
        }
        g.push_str(&format!("# {mark} VECTOR TAIL\n# motion_end\n"));
    }
    if depth != 0.0 {
        z_line(&mut g, focus_z, 0.0);
    }
    g.push_str(&format!("# END\n# {mark} TAIL\nG90\nG0 S0\nG1 F180000\nM536 U0\nM6 P1\n"));
    out(&g)
}

/// A frame trace round `path` (design mm, closed), as Studio's `tmpFrame.gcode`: the diode at
/// low power, very fast.
pub fn gs_frame_gcode(path: &[(f64, f64)], m: &Machine) -> String {
    let mark = mark(m);
    let frame_s = if uv(m) { FRAME_S_UV } else { FRAME_S };
    let mut g = format!("\n# {mark} HEAD\nG0 F180000\nM4 S0\nG1 F180000\nM114 S1\n\n\n# {mark} VECTOR HEAD\n# motion_start\n\nG21\nG90\n\n");
    g.push_str(&format!("# blockConfig={{\"powerFactor\":{},\"isVector\":true,\"crossDot\":false}}\n", num(frame_s as f64 / 1000.0)));
    for (i, &(px, py)) in path.iter().enumerate() {
        // a P-series frame has the laser's offset and scale in it, like its jobs
        let (x, y) = m.corrected(px, py);
        if i == 0 {
            g.push_str(&format!("G0X{}Y{}\n", num(x), num(y)));
        } else if i == 1 {
            g.push_str(&format!("G1X{}Y{}S{}F{}\n", num(x), num(y), frame_s, num(FRAME_F)));
        } else {
            g.push_str(&format!("G1X{}Y{}\n", num(x), num(y)));
        }
    }
    g.push_str(&format!("\n# {mark} VECTOR TAIL\n# motion_end\n# END\n# {mark} TAIL\nG90\nG0 S0\nG1 F180000\nM536 U0\nM6 P1\n\n"));
    g
}

/// Compress G-code text the way xTool's `.bgcode` is: characters become ASCII + 0xA0, digit
/// runs become packed decimal (two digits a byte; a whole part is padded with a leading 0, a
/// fraction with a trailing 0), and after `#` the rest of the line stays plain ASCII.
pub fn encode_bgcode(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    for (li, line) in text.split('\n').enumerate() {
        if li > 0 {
            out.push(b'\n');
        }
        let b = line.as_bytes();
        let mut i = 0;
        let mut after_point = false;
        while i < b.len() {
            let c = b[i];
            if c == b'#' {
                out.push(c + 0xA0);
                out.extend_from_slice(&b[i + 1..]);
                break;
            }
            if c.is_ascii_digit() {
                let start = i;
                while i < b.len() && b[i].is_ascii_digit() {
                    i += 1;
                }
                let mut digits = &b[start..i];
                if digits.len() % 2 == 1 && !after_point {
                    out.push(digits[0] - b'0');
                    digits = &digits[1..];
                }
                for pair in digits.chunks(2) {
                    out.push((pair[0] - b'0') << 4 | pair.get(1).map_or(0, |d| d - b'0'));
                }
                after_point = false;
                continue;
            }
            after_point = c == b'.';
            out.push(c.wrapping_add(0xA0));
            i += 1;
        }
    }
    out
}

/// Turn `.bgcode` back into text (for checks).
pub fn decode_bgcode(b: &[u8]) -> String {
    let mut s = String::new();
    for (li, line) in b.split(|&c| c == b'\n').enumerate() {
        if li > 0 {
            s.push('\n');
        }
        let mut comment = false;
        for &c in line {
            if comment {
                s.push(c as char);
            } else if c >= 0xA0 {
                let ch = (c - 0xA0) as char;
                s.push(ch);
                comment = ch == '#';
            } else {
                s.push_str(&format!("{:02x}", c));
            }
        }
    }
    s
}

/// The per-layer settings Studio lists in `description.json`.
fn description(job: &Job, m: &Machine) -> String {
    let mut params = Vec::new();
    let (mut red, mut blue) = (false, false);
    for (i, s) in job.sections.iter().enumerate() {
        let max = s.moves.max_power();
        if max <= 0.0 {
            continue;
        }
        if uv(m) {
            params.push(format!(
                "{{\"isFill\":{},\"processingType\":\"VECTOR_ENGRAVING\",\"processIgnore\":false,\"speed\":{},\"power\":{},\"repeat\":{},\"frequency\":{},\"materialType\":\"customize\",\"isCompoundPath\":false,\"mergeIdKey\":null,\"layer_id\":{},\"priority_id\":{}}}",
                s.layer.mode != crate::model::LayerMode::Line,
                num(s.layer.speed),
                num((max * 100.0 * 10.0).round() / 10.0),
                s.repeat.max(1),
                num(uv_khz(&s.layer)),
                i + 1,
                (i + 1) * 10 + 1
            ));
            continue;
        }
        let src = if diode(&s.layer) { "blue" } else { "red" };
        if src == "red" { red = true } else { blue = true }
        params.push(format!(
            "{{\"isFill\":{},\"processingType\":\"VECTOR_ENGRAVING\",\"processIgnore\":false,\"speed\":{},\"processingLightSource\":\"{src}\",\"power\":{},\"repeat\":{},\"pulseWidth\":{},\"mopaFrequency\":{},\"materialType\":\"customize\",\"isCompoundPath\":false,\"mergeIdKey\":null,\"layer_id\":{},\"priority_id\":{}}}",
            s.layer.mode != crate::model::LayerMode::Line,
            num(s.layer.speed),
            num((max * 100.0 * 10.0).round() / 10.0),
            s.repeat.max(1),
            num(s.layer.pulse_ns.round()),
            num(s.layer.frequency_khz.round()),
            i + 1,
            (i + 1) * 10 + 1
        ));
    }
    let light = if uv(m) { "uv" } else { match (red, blue) { (true, true) => "mixed", (false, true) => "blue", _ => "red" } };
    format!(
        "{{\"mode\":\"LASER_PLANE\",\"light\":\"{light}\",\"create_time\":\"\",\"axis\":\"\",\"processingParams\":[{}],\"material\":0,\"time\":\"{}\"}}",
        params.join(","),
        estimate_seconds_raw(job)
    )
}

fn estimate_seconds_raw(job: &Job) -> i64 {
    let mut t = 0.0;
    let mut at: Option<(f64, f64)> = None;
    for s in &job.sections {
        for mv in &s.moves {
            if let Some((x, y)) = at {
                let d = ((mv.x - x).powi(2) + (mv.y - y).powi(2)).sqrt();
                // the laser runs a repeated layer's pass that many times
                t += d / mv.feed.max(1.0) * 60.0 * s.repeat.max(1) as f64;
            }
            at = Some((mv.x, mv.y));
        }
    }
    let _ = estimate_seconds; // the X1's includes its own start/end time
    t.round() as i64
}

/// The job's outline for `border.gcode` (its bounding box).
fn job_outline(job: &Job) -> Vec<(f64, f64)> {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for s in &job.sections {
        for mv in s.moves.iter().filter(|mv| !mv.rapid && mv.power > 0.0) {
            x0 = x0.min(mv.x); y0 = y0.min(mv.y); x1 = x1.max(mv.x); y1 = y1.max(mv.y);
        }
    }
    if !x0.is_finite() {
        return vec![];
    }
    vec![(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]
}

/// A small white thumbnail for the laser's screen.
fn preview_jpg() -> Vec<u8> {
    let img = image::RgbImage::from_pixel(64, 64, image::Rgb([255, 255, 255]));
    let mut out = Vec::new();
    let _ = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80).encode_image(&img);
    out
}

/// The complete `tmp.xf` (a tar) for a job.
pub fn build_xf(job: &Job, m: &Machine, focus_z: Option<f64>) -> Result<Vec<u8>, String> {
    let mut out = std::io::Cursor::new(Vec::new());
    write_xf(job, m, focus_z, &mut out)?;
    Ok(out.into_inner())
}

/// `build_xf` into a file, as it's made.
pub fn write_xf(job: &Job, m: &Machine, focus_z: Option<f64>, out: &mut dyn crate::plugin::WriteSeek) -> Result<(), String> {
    let outline = job_outline(job);
    if outline.is_empty() {
        return Err("Nothing to burn.".into());
    }
    if steps_z(job, m) {
        if focus_z.is_none() {
            return Err("This job moves the focus, so PiLight has to know where the laser is focused now. Press Measure, then Start again.".into());
        }
        z_moves(job, focus_z)?;
    }
    let border = gs_frame_gcode(&outline, m);
    let full = |e: std::io::Error| match e.kind() {
        std::io::ErrorKind::StorageFull => "There isn't enough free disk space to build this job.".to_string(),
        _ => format!("The job file could not be written: {e}"),
    };
    tar_file(out, "preview.jpg", &preview_jpg()).map_err(full)?;
    tar_file(out, "border.gcode", border.as_bytes()).map_err(full)?;
    // its size goes in its header once it's known
    let at = out.stream_position().map_err(full)?;
    out.write_all(&[0u8; 512]).map_err(full)?;
    let mut size = 0u64;
    motion_gcode(job, m, focus_z, &mut |g| {
        let b = encode_bgcode(g);
        size += b.len() as u64;
        out.write_all(&b).map_err(full)
    })?;
    // the size field's 11 octal digits
    if size >= 1 << 33 {
        return Err("This job is too big for the laser's job file (8 GB). Use fewer slices or a wider line interval.".into());
    }
    out.write_all(&vec![0u8; (size.div_ceil(512) * 512 - size) as usize]).map_err(full)?;
    let end = out.stream_position().map_err(full)?;
    out.seek(std::io::SeekFrom::Start(at)).map_err(full)?;
    out.write_all(&tar_header("motion.bgcode", size)).map_err(full)?;
    out.seek(std::io::SeekFrom::Start(end)).map_err(full)?;
    tar_file(out, "description.json", description(job, m).as_bytes()).map_err(full)?;
    out.write_all(&[0u8; 1024]).map_err(full)?;
    out.flush().map_err(full)
}

fn tar_file(out: &mut dyn crate::plugin::WriteSeek, name: &str, data: &[u8]) -> std::io::Result<()> {
    out.write_all(&tar_header(name, data.len() as u64))?;
    out.write_all(data)?;
    out.write_all(&vec![0u8; data.len().div_ceil(512) * 512 - data.len()])
}

/// A plain ustar header.
fn tar_header(name: &str, size: u64) -> [u8; 512] {
    let mut h = [0u8; 512];
    h[..name.len()].copy_from_slice(name.as_bytes());
    let put = |h: &mut [u8; 512], at: usize, s: &str| h[at..at + s.len()].copy_from_slice(s.as_bytes());
    put(&mut h, 100, "000644 \0");
    put(&mut h, 108, "000765 \0");
    put(&mut h, 116, "000024 \0");
    put(&mut h, 124, &format!("{size:011o} "));
    put(&mut h, 136, &format!("{:011o} ", 0));
    h[156] = b'0';
    put(&mut h, 257, "ustar\0");
    put(&mut h, 263, "00");
    // checksum: the header's bytes with the checksum field as spaces
    h[148..156].copy_from_slice(b"        ");
    let sum: u32 = h.iter().map(|&b| b as u32).sum();
    put(&mut h, 148, &format!("{sum:06o}\0 "));
    h
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bgcode_matches_studio_bytes() {
        // lines from Studio's motion.bgcode (2026-12-01): X80.653 → F8 80 CE 65 30; F180000 → E6 18 00 00
        assert_eq!(encode_bgcode("G0X80.653Y94.047"), vec![0xE7, 0x00, 0xF8, 0x80, 0xCE, 0x65, 0x30, 0xF9, 0x94, 0xCE, 0x04, 0x70]);
        assert_eq!(encode_bgcode("G0 F180000"), vec![0xE7, 0x00, 0xC0, 0xE6, 0x18, 0x00, 0x00]);
        assert_eq!(encode_bgcode("M536 U0"), vec![0xED, 0x05, 0x36, 0xC0, 0xF5, 0x00]);
        assert_eq!(encode_bgcode("# GS004-4 HEAD"), [&[0xC3u8][..], b" GS004-4 HEAD"].concat());
        assert_eq!(decode_bgcode(&encode_bgcode("G1X104.047S10F1200")), "G01X0104.0470S10F1200");
    }

    #[test]
    fn xf_is_a_tar_with_studios_four_files() {
        let m = crate::machine::presets().into_iter().find(|m| m.id == "xtool-f2ultra").unwrap();
        let mut job = Job::default();
        let mut layer = crate::model::Layer::default();
        layer.pulse_ns = 200.0;
        layer.frequency_khz = 65.0;
        job.sections.push(crate::plan::Section {
            layer,
            depth: 0.0,
            repeat: 1,
            moves: vec![
                crate::plan::Mv { x: 80.0, y: 94.0, power: 0.0, feed: 30000.0, rapid: true },
                crate::plan::Mv { x: 90.0, y: 94.0, power: 0.01, feed: 1200.0, rapid: false },
            ].into(),
        });
        let xf = build_xf(&job, &m, None).unwrap();
        assert_eq!(&xf[257..262], b"ustar");
        for name in ["preview.jpg", "border.gcode", "motion.bgcode", "description.json"] {
            assert!(xf.windows(name.len()).any(|w| w == name.as_bytes()), "{name}");
        }
        let text = gs_motion_gcode(&job, &m);
        assert!(text.contains("G22\nG90\nG0H200\nG0Q65\n"), "{text}");
        // canvas coordinates as they are (0–220 from the top-left)
        assert!(text.contains("G1X90Y94S10F1200"), "{text}");
    }

    #[test]
    fn uv_job_and_frame_as_studio_wrote_them() {
        // Studio's job on the user's F2 Ultra UV (2026-12-03): 17 % at 100 mm/s, 40 kHz
        let m = crate::machine::presets().into_iter().find(|m| m.id == "xtool-f2ultra-uv").unwrap();
        let mut layer = crate::model::Layer::default();
        layer.frequency_khz = 40.0;
        layer.speed = 100.0;
        let mut job = Job::default();
        job.sections.push(crate::plan::Section {
            layer,
            depth: 0.0,
            repeat: 1,
            moves: vec![
                crate::plan::Mv { x: 99.379, y: 79.577, power: 0.0, feed: 30000.0, rapid: true },
                crate::plan::Mv { x: 106.586, y: 79.577, power: 0.17, feed: 6000.0, rapid: false },
            ].into(),
        });
        let text = gs_motion_gcode(&job, &m);
        assert!(text.contains("# gc={\"size\":{\"w\":200,\"h\":200}}"), "{text}");
        assert!(text.contains("# GS009-4 HEAD\n") && text.contains("# GS009-4 VECTOR HEAD\n") && !text.contains("GS004"), "{text}");
        assert!(text.contains("G22\nG90\nG0Q40\nG4P1\nM523P40\n") && !text.contains("G0H"), "{text}");
        assert!(text.contains("G1X106.586Y79.577S170F6000"), "{text}");
        // Studio wrote these lines with leading zeros (G00Q40, G01X0106.5860…); the packed bytes are the same numbers
        let d = description(&job, &m);
        assert!(d.contains("\"light\":\"uv\"") && d.contains("\"frequency\":40") && !d.contains("processingLightSource"), "{d}");
        // a design starting exactly at the field's center (the planner's start, so it plans no jump there) still
        // jumps there first: the job parks the beam at 0, 0 (the UV burned a line from the corner, 2026-12-06)
        let mut centered = job.clone();
        centered.start = crate::model::Pt::new(100.0, 100.0);
        centered.sections[0].moves = vec![
            crate::plan::Mv { x: 120.0, y: 100.0, power: 0.3, feed: 6000.0, rapid: false },
            crate::plan::Mv { x: 120.0, y: 120.0, power: 0.3, feed: 6000.0, rapid: false },
        ].into();
        let c = gs_motion_gcode(&centered, &m);
        assert!(c.contains("M523P40\n# blockConfig={\"powerFactor\":0.3,\"isVector\":true,\"crossDot\":false}\nG0X100Y100\nG1X120Y100S300F6000\nG1X120Y120S300F6000\n"), "{c}");
        assert_eq!(c.matches("G0X100Y100").count(), 1, "{c}");
        let f = gs_frame_gcode(&[(99.379, 79.577), (106.586, 79.577)], &m);
        assert!(f.contains("# GS009-4 HEAD") && f.contains("G21\nG90") && f.contains("S117F1440000") && f.contains("\"powerFactor\":0.117"), "{f}");
    }

    #[test]
    fn the_lift_steps_from_where_it_focused() {
        let mut m = crate::machine::presets().into_iter().find(|m| m.id == "xtool-f2ultra").unwrap();
        let job = |depths: &[f64]| Job {
            sections: depths.iter().map(|&depth| crate::plan::Section {
                layer: crate::model::Layer::default(),
                depth,
                repeat: 1,
                moves: vec![
                    crate::plan::Mv { x: 10.0, y: 10.0, power: 0.0, feed: 6000.0, rapid: true },
                    crate::plan::Mv { x: 20.0, y: 10.0, power: 0.5, feed: 6000.0, rapid: false },
                ].into(),
            }).collect(),
            start: crate::model::Pt::new(110.0, 110.0),
        };
        let text = |j: &Job, m: &Machine, z| { let mut t = String::new(); motion_gcode(j, m, z, &mut |g| { t.push_str(g); Ok(()) }).unwrap(); t };
        let heights = |t: &str| t.lines().filter(|l| l.contains('Z')).map(str::to_string).collect::<Vec<_>>();
        let deep = job(&[0.0, 0.0, 0.05, 0.1]);
        // not on a laser whose device doesn't say so, nor with Motorized Z off
        m.z_axis = true;
        assert!(!steps_z(&deep, &m) && heights(&text(&deep, &m, Some(9.6))).is_empty());
        m.options.insert("jobZ".into(), "focus".into());
        m.z_axis = false;
        assert!(!steps_z(&deep, &m));
        m.z_axis = true;
        // a job at one height is what it always was
        assert_eq!(text(&job(&[0.0, 0.0]), &m, None), text(&job(&[0.0, 0.0]), &m, Some(9.6)));
        // from the focus, down with the passes and back
        let t = text(&deep, &m, Some(9.6));
        assert_eq!(heights(&t), ["G0 Z9.6 F600", "G0 Z9.55 F600", "G0 Z9.5 F600", "G0 Z9.6 F600"]);
        // always between blocks, with the power at 0
        for (i, _) in t.match_indices("G0 Z") {
            assert!(t[..i].ends_with("G90\nG0 S0\n"));
            assert_eq!(t[..i].matches("# motion_start").count(), t[..i].matches("# motion_end").count());
        }
        assert!(heights(&text(&deep, &m, None)).is_empty(), "no made-up height in the text");
        assert_eq!(z_moves(&deep, None), Ok(2));
        assert!(build_xf(&deep, &m, Some(9.6)).is_ok());
        assert!(build_xf(&deep, &m, None).unwrap_err().contains("Measure"));
        assert!(build_xf(&job(&[0.0, 25.0]), &m, Some(40.0)).unwrap_err().contains("20 mm"));
        assert!(build_xf(&job(&[0.0, 8.0]), &m, Some(7.62)).unwrap_err().contains("lower than it goes"));
    }

    #[test]
    fn many_passes_are_one_pass_and_a_repeat_count() {
        use crate::model::*;
        let mut m = crate::machine::presets().into_iter().find(|m| m.id == "xtool-f2ultra").unwrap();
        // as its device sets it (src/lib/pidev/drivers.ts, profile f2-ultra)
        m.options.insert("passes".into(), "repeat".into());
        let sq = Path::new(vec![Pt::new(100.0, 100.0), Pt::new(110.0, 100.0), Pt::new(110.0, 110.0), Pt::new(100.0, 110.0)], true);
        let doc_with = |passes: u32| {
            let mut doc = Doc::default();
            doc.layers.push(Layer { id: "a".into(), mode: LayerMode::Fill, interval: 0.1, speed: 1000.0, passes, ..Default::default() });
            doc.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "a".into(), name: "sq".into(), paths: vec![sq.clone()] }));
            doc
        };
        let store = crate::raster::ImageStore::new();
        let one = crate::plan::plan(&doc_with(1), &m, &store).unwrap();
        let many = crate::plan::plan(&doc_with(256), &m, &store).unwrap();
        assert_eq!(many.sections.len(), 1);
        assert_eq!(many.sections[0].repeat, 256);
        assert_eq!(many.sections[0].moves.len(), one.sections[0].moves.len(), "the job holds one pass");
        assert_eq!(gs_motion_gcode(&many, &m), gs_motion_gcode(&one, &m));
        assert!(description(&many, &m).contains("\"repeat\":256,"), "{}", description(&many, &m));
        assert!(description(&one, &m).contains("\"repeat\":1,"));
        // the estimate counts every pass
        let (t1, t256) = (crate::gcode::estimate(&one, &m).time_s, crate::gcode::estimate(&many, &m).time_s);
        assert!((t256 - 256.0 * t1).abs() < 1e-6 * t256, "{t1} {t256}");
        let out = crate::generate(&doc_with(256), &m, &store).unwrap();
        assert!((out.preview.last().unwrap()[6] as f64 - out.stats.time_s).abs() < 1e-3 * out.stats.time_s);
        // an F2 Ultra saved before the option existed keeps every pass in the job
        let mut before = m.clone();
        before.options.remove("passes");
        assert!(crate::plan::plan(&doc_with(3), &before, &store).unwrap().sections.iter().all(|s| s.repeat == 1));
        // a laser that doesn't repeat layers itself still gets every pass
        let grbl = crate::machine::presets().remove(0);
        let g = crate::plan::plan(&doc_with(3), &grbl, &store).unwrap();
        assert!(g.sections.iter().all(|s| s.repeat == 1));
        let g1 = crate::plan::plan(&doc_with(1), &grbl, &store).unwrap();
        assert_eq!(g.sections[0].moves.len(), 3 * g1.sections[0].moves.len());
    }
}
