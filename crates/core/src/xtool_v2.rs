//! xTool V2 job file (the `PROCESSING.zip` the X1 and other V2-firmware
//! machines run). Clean-room: the format here was read from a capture of
//! traffic between a third-party app and the user's own X1 (2026-11-30,
//! `captures/X1-PROTOCOL-NOTES.md` and `captures/x1-sample-job/`). Nothing is
//! taken from xTool's or any other app's code.
//!
//! The zip holds three members:
//!   motor_0.gc     gantry G-code with xTool's setup/auto-focus M-codes
//!   galvo_0.gc     galvo G-code (empty for gantry heads like the X1 CO2 head)
//!   task_multi.json segment list the firmware reads first
//!
//! Scope: only the X1-style **gantry** job (motion = Gantry) is built, because
//! that is the only V2 machine captured. Galvo V2 models (F1, F2, UV) use a
//! different job and are not built here.
//!
//! NOT yet validated on hardware. The frame geometry and coordinates are
//! understood; the opaque setup M-codes are reproduced verbatim from the one
//! capture, and the power/feed and auto-focus values are best-effort. First
//! real jobs must be low power on scrap — the machine's own button press is
//! still required to start, which is the backstop.

use crate::gcode::num;
use crate::machine::Machine;
use crate::plan::Job;

/// V-axis position that focuses on the empty bed when the machine's own
/// calibration can't be read (the user's X1: CO2 b 152.2 + delta −1.043).
/// V is measured downward from the top: a larger V puts the head lower.
pub const DEFAULT_BED_FOCUS_V: f64 = 151.157;

/// Where the head goes for the job.
#[derive(Debug, Clone, Copy)]
pub struct Focus {
    /// V that focuses on the empty bed (from the machine's `laser_force_measure.json`)
    pub bed_v: f64,
    /// material height, mm (the head is raised by this much)
    pub thickness: f64,
}

impl Default for Focus {
    fn default() -> Self {
        Self { bed_v: DEFAULT_BED_FOCUS_V, thickness: 0.0 }
    }
}

impl Focus {
    /// The V position for the job. Errors rather than send a head below the
    /// bed focus or above the top of its travel.
    pub fn v(&self) -> Result<f64, String> {
        if !(0.0..=80.0).contains(&self.thickness) {
            return Err(format!("Material height {:.1} mm is out of range (0–80 mm).", self.thickness));
        }
        let v = self.bed_v - self.thickness;
        if v < 0.0 {
            return Err("The material is too tall for the laser.".into());
        }
        Ok(v)
    }
}

/// CRC-32 (the standard zip/IEEE one) — needed for zip member headers.
pub fn crc32(data: &[u8]) -> u32 {
    let mut c: u32 = 0xFFFF_FFFF;
    for &b in data {
        c ^= b as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { (c >> 1) ^ 0xEDB8_8320 } else { c >> 1 };
        }
    }
    !c
}

/// Machine-coordinate bounding box of the cutting (laser-on) moves.
pub fn cut_bbox(job: &Job, m: &Machine) -> Option<(f64, f64, f64, f64)> {
    let mut b: Option<(f64, f64, f64, f64)> = None;
    for s in &job.sections {
        for mv in &s.moves {
            if mv.rapid || mv.power <= 0.0 {
                continue;
            }
            let (x, y) = m.to_machine(mv.x, mv.y);
            b = Some(match b {
                None => (x, y, x, y),
                Some((a, c, d, e)) => (a.min(x), c.min(y), d.max(x), e.max(y)),
            });
        }
    }
    b
}

/// Build `motor_0.gc` for a gantry V2 head (the X1 CO2 head in the capture).
pub fn x1_motor_gcode(job: &Job, m: &Machine, focus: Focus) -> Result<String, String> {
    let focus_v = focus.v()?;
    // the machine's own markers: "# JS001 55W HEAD", "# JS001 55W VECTOR START", "… VECTOR TAIL", "… TAIL"
    let watt_label = format!("JS001 {}W", m.watts.round() as i64);
    let (bx0, by0, bx1, by1) = cut_bbox(job, m).unwrap_or((0.0, 0.0, 0.0, 0.0));
    let max_power = job
        .sections
        .iter()
        .flat_map(|s| s.moves.iter())
        .filter(|mv| !mv.rapid)
        .map(|mv| mv.power)
        .fold(0.0_f64, f64::max);

    let mut g = String::new();
    // --- header comments the firmware parses ---
    g.push_str(&format!("# {watt_label} HEAD\n"));
    g.push_str("# WorkingInfo={\"head\":4}\n");
    // the kinds of block in the job: 1 vector cut, 2 fill, 3 image (as xTool Studio lists them)
    let mut modes: Vec<u8> = job.sections.iter().filter(|s| s.moves.iter().any(|mv| !mv.rapid && mv.power > 0.0))
        .map(|s| raster_kind(&s.layer).unwrap_or(1)).collect();
    modes.sort_unstable();
    modes.dedup();
    if modes.is_empty() {
        modes.push(1);
    }
    let modes: Vec<String> = modes.iter().map(|k| k.to_string()).collect();
    g.push_str(&format!("# WorkingInfo={{\"proc_mode\":[{}]}}\n", modes.join(",")));
    g.push_str(&format!("# WorkingInfo={{\"thickness\":{}}}\n", num(focus.thickness)));
    g.push_str(&format!(
        "# WorkingInfo={{\"process_bbox\":[{},{},{},{}]}}\n",
        num(bx0), num(by0), num(bx1), num(by1)
    ));
    g.push_str(&format!("# WorkingInfo={{\"max_power\":{}}}\n", (max_power * 100.0).round() as i64));
    // slowest cutting speed, mm/s (xTool Studio writes its slowest layer's)
    let min_speed = job.sections.iter().flat_map(|s| s.moves.iter()).filter(|mv| !mv.rapid && mv.power > 0.0)
        .map(|mv| mv.feed / 60.0).fold(f64::INFINITY, f64::min);
    let min_speed = if min_speed.is_finite() { min_speed.round().max(1.0) as i64 } else { 100 };
    g.push_str(&format!("# WorkingInfo={{\"min_speed\":{min_speed}}}\n"));
    // maxZ: the bed focus V, as in xTool Studio's and Bernie's jobs (not the job's V)
    g.push_str(&format!("# gc={{\"skipVAxis\":true,\"keys\":[\"x\",\"y\"],\"maxZ\":{},\"cameraYDir\":-1}}\n", num(focus.bed_v)));
    // --- setup block (verbatim from the capture; opaque xTool M-codes) ---
    for line in [
        "G90", "G1 F30000", "G0 F30000", "G20",
        "M4711 S2000", "M32 X1500 Y1500 U200", "M4708 A1", "M541 S0",
        "G0 X0 Y0 F30000", "M4710 S1", "M4642 S3300", "G4 P100", "M4641 S1", "G4 P2000",
    ] {
        g.push_str(line);
        g.push('\n');
    }
    g.push_str(&format!("G0 V{} F2400\n", num(focus_v)));
    for line in ["G0 F30000", "M4706 S0", "M15 S1000", "M4685 S1", "G4 P2000", "M4685 S0", "M15 S0"] {
        g.push_str(line);
        g.push('\n');
    }
    // --- motion: one block per layer, as xTool Studio writes them (recorded 2026-12-01) ---
    // Each block's `powerFactor` is its layer's power and each line's S is the power in tenths
    // of a percent (Studio: 60 % → S600; Bernie: 2 % → S20). Air assist is `M15 S0–1000` per
    // block (Studio: 100 % → S1000, 10 % → S100). Line layers are vector blocks (`M1002 P1`,
    // sharing one VECTOR TAIL); horizontal fills and images are raster blocks like Studio's
    // (`BITMAP START … BITMAP TAIL`, `M1002 P2` fill / `P3` image, modal G1 moves).
    let mut vector_open = false;
    let close_vector = |g: &mut String, open: &mut bool| {
        if *open {
            g.push_str(&format!("G0X0Y0\n# {watt_label} VECTOR TAIL\nG1 S0\n# motion_end\n"));
            *open = false;
        }
    };
    for s in &job.sections {
        let layer_max = s.moves.iter().filter(|mv| !mv.rapid && mv.power > 0.0).map(|mv| mv.power).fold(0.0_f64, f64::max);
        if layer_max <= 0.0 {
            // travel only (no burning): no block of its own
            for mv in &s.moves {
                let (x, y) = m.to_machine(mv.x, mv.y);
                g.push_str(&format!("G0X{}Y{}\n", num(x), num(y)));
            }
            continue;
        }
        let air = if s.layer.air_assist { (s.layer.air_level.clamp(0.0, 100.0) * 10.0).round() as i64 } else { 0 };
        if let Some(kind) = raster_kind(&s.layer) {
            close_vector(&mut g, &mut vector_open);
            write_raster_block(&mut g, s, m, &watt_label, kind, layer_max, air);
            continue;
        }
        g.push_str(&format!("# {} VECTOR START\n", watt_label));
        g.push_str(&format!(
            "# blockConfig={{\"powerFactor\":{},\"isVector\":true,\"useOffset\":false,\"offset\":{{\"x\":0,\"y\":0}}}}\n",
            num(layer_max)
        ));
        g.push_str(&format!("# motion_start\nM1002 P1\nM15 S{air}\nM4707 S0.5\n"));
        vector_open = true;
        for mv in &s.moves {
            let (x, y) = m.to_machine(mv.x, mv.y);
            if mv.rapid || mv.power <= 0.0 {
                g.push_str(&format!("G0X{}Y{}\n", num(x), num(y)));
            } else {
                let sv = (mv.power * m.s_max).round().max(1.0) as i64;
                g.push_str(&format!("G1X{}Y{}S{}F{}\n", num(x), num(y), sv, num(mv.feed)));
            }
        }
    }
    close_vector(&mut g, &mut vector_open);
    // --- tail (verbatim) ---
    g.push_str("# END\n");
    for line in ["G0 V0 F2400", "G0 F30000", "G0 X0 Y0 F30000", "G0 U0 F30000", "G1 S0", "M6", "M4641 S0"] {
        g.push_str(line);
        g.push('\n');
    }
    g.push_str(&format!("# {} TAIL\n", watt_label));
    Ok(g)
}

/// Raster blocks: 2 = fill (`FILL_VECTOR_ENGRAVING`), 3 = image (`BITMAP_ENGRAVING`). Only
/// horizontal scans: angled fills, crosshatch and offset fills stay vector blocks.
pub(crate) fn raster_kind(l: &crate::model::Layer) -> Option<u8> {
    use crate::model::LayerMode;
    match l.mode {
        // an angled picture is a vector block, like an angled fill
        LayerMode::Image if l.scan_angle.rem_euclid(180.0).abs() < 1e-6 && l.angle_step == 0.0 => Some(3),
        LayerMode::Image => None,
        LayerMode::Fill if l.scan_angle.rem_euclid(180.0).abs() < 1e-6 && !l.crosshatch && !l.offset_fill => Some(2),
        _ => None,
    }
}

/// The X1's raster run-up per side, mm, as xTool Studio writes it: 40 mm at 300 mm/s,
/// 93 mm at 484 mm/s, 139 mm at 600 mm/s (recorded 2026-12-01) — exactly v² / 2727 + 7.
/// (A first guess, v² / 2400 with no limit, asked for 417 mm at 1000 mm/s and the head swept the
/// whole bed; Studio caps raster speed at `X1_MAX_RASTER_SPEED` instead.)
pub fn x1_raster_overscan(speed_mm_s: f64) -> f64 {
    let v = speed_mm_s.min(X1_MAX_RASTER_SPEED);
    v * v / 2727.0 + 7.0
}

/// Fastest raster speed on the X1, mm/s: xTool Studio sent a 1000 mm/s image at 600 (F36000).
pub const X1_MAX_RASTER_SPEED: f64 = 600.0;

/// Backlash for right-to-left scan rows, mm, from Studio's `backlashValue` (and the shift it
/// applies): 0.32 at 300 mm/s, 0.3536 at 484, 0.465 at 600. Straight lines between those,
/// and the first one carried on below 300 mm/s.
fn x1_backlash(speed_mm_s: f64) -> f64 {
    let pts = [(300.0, 0.32), (484.0, 0.3536), (600.0, 0.465)];
    let v = speed_mm_s.min(X1_MAX_RASTER_SPEED);
    let seg = if v <= pts[1].0 { (pts[0], pts[1]) } else { (pts[1], pts[2]) };
    let ((v0, b0), (v1, b1)) = seg;
    (b0 + (b1 - b0) * (v - v0) / (v1 - v0)).max(0.0)
}

/// A layer as the X1 should run it: fill and image layers no faster than the X1 scans, with
/// its raster run-up.
pub fn x1_layer_for_job(l: &crate::model::Layer) -> crate::model::Layer {
    let mut l = l.clone();
    if raster_kind(&l).is_some() {
        // like xTool Studio: no faster than the X1 can scan, with its run-up for that speed
        l.speed = l.speed.min(X1_MAX_RASTER_SPEED);
        l.overscan = l.overscan.max(x1_raster_overscan(l.speed));
        l.overscan_auto = false;
    }
    l
}

/// The job kind for the task id (`<uuid>_LASER_PLANE_CO2_55W_<kind>`): the machine files
/// engraving jobs as GRAVE and cuts as CUTTING.
pub fn job_kind(job: &Job) -> &'static str {
    let kinds: Vec<u8> = job.sections.iter().filter_map(|s| raster_kind(&s.layer)).collect();
    if kinds.contains(&3) {
        "BITMAP_ENGRAVING"
    } else if kinds.contains(&2) {
        "FILL_VECTOR_ENGRAVING"
    } else {
        "VECTOR_CUTTING"
    }
}

/// One raster block in xTool Studio's form: modal `G1` moves (only what changes), gaps and
/// run-ups at scan speed with S0, right-to-left rows moved left by the backlash.
fn write_raster_block(g: &mut String, s: &crate::plan::Section, m: &Machine, watt_label: &str, kind: u8, layer_max: f64, air: i64) {
    use crate::model::Dither;
    let speed = s.layer.speed.max(1.0);
    let backlash = if s.layer.bidir { x1_backlash(speed) } else { 0.0 };
    let mode = if kind == 2 || s.layer.dither == Dither::Grayscale { "grayscale" } else { "Jarvis" };
    g.push_str(&format!("# {watt_label} BITMAP START\n"));
    g.push_str(&format!(
        "# blockConfig={{\"powerFactor\":{},\"isVector\":false,\"useOffset\":false,\"offset\":{{\"x\":0,\"y\":0}},\"bitmapMode\":\"{mode}\",\"density\":\"{:.4}\",\"power\":[0,100],\"backlashValue\":{}}}\n",
        num(layer_max),
        1.0 / s.layer.interval.max(0.01),
        num((backlash * 10000.0).round() / 10000.0)
    ));
    g.push_str(&format!("# motion_start\nM1002 P{kind}\nM15 S{air}\nM4707 S0\n"));
    let feed = s.moves.iter().find(|mv| !mv.rapid).map(|mv| mv.feed).unwrap_or(speed * 60.0);
    g.push_str(&format!("G1F{}S0\n", num(feed)));
    let (mut cx, mut cy, mut cs, mut cf) = (f64::NAN, f64::NAN, 0_i64, feed);
    let mut prev: Option<(f64, f64)> = None;
    for mv in &s.moves {
        let (x, y) = m.to_machine(mv.x, mv.y);
        if mv.rapid {
            g.push_str(&format!("G0X{}Y{}\n", num(x), num(y)));
            (cx, cy) = (x, y);
            prev = Some((x, y));
            continue;
        }
        // right-to-left along a row: Studio shifts those points left by the backlash
        let leftward = prev.is_some_and(|(px, py)| (py - y).abs() < 1e-6 && x < px - 1e-6);
        prev = Some((x, y));
        let x = if leftward { x - backlash } else { x };
        let sv = (mv.power * m.s_max).round() as i64;
        let mut line = String::from("G1");
        if !((x - cx).abs() < 5e-4) {
            line.push_str(&format!("X{}", num(x)));
        }
        if !((y - cy).abs() < 5e-4) {
            line.push_str(&format!("Y{}", num(y)));
        }
        if line.len() == 2 {
            continue; // no movement
        }
        if sv != cs {
            line.push_str(&format!("S{sv}"));
        }
        if (mv.feed - cf).abs() > 1e-6 {
            line.push_str(&format!("F{}", num(mv.feed)));
        }
        g.push_str(&line);
        g.push('\n');
        (cx, cy, cs, cf) = (x, y, sv, mv.feed);
    }
    g.push_str(&format!("# {watt_label} BITMAP TAIL\nG1 S0\n# motion_end\n"));
}

fn task_multi_json(motor_len: usize) -> String {
    format!(
        "{{\n  \"seg-0\": {{\n    \"cycle_num\": 1,\n    \"galvo_file_name\": \"galvo_0.gc\",\n    \"galvo_file_size\": 0,\n    \"mode\": \"MOTOR\",\n    \"motor_file_name\": \"motor_0.gc\",\n    \"motor_file_size\": {motor_len},\n    \"workhead\": \"CO2\"\n  }},\n  \"task_list\": [\n    \"seg-0\"\n  ],\n  \"task_total\": 1\n}}"
    )
}

/// One zip member, stored or (like xTool Studio's job files) deflated.
fn zip_member(name: &str, data: &[u8], deflate: bool, out: &mut Vec<u8>, central: &mut Vec<u8>, offset: u32) {
    let crc = crc32(data);
    let packed = if deflate && !data.is_empty() { miniz_oxide::deflate::compress_to_vec(data, 6) } else { data.to_vec() };
    let method: u16 = if deflate && !data.is_empty() { 8 } else { 0 };
    let n = name.len() as u16;
    let (csz, usz) = (packed.len() as u32, data.len() as u32);
    // local file header: version needed, flags, method, mod time, mod date (1980-01-01)
    out.extend_from_slice(&[0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0]);
    out.extend_from_slice(&method.to_le_bytes());
    out.extend_from_slice(&[0, 0, 0x21, 0]);
    out.extend_from_slice(&crc.to_le_bytes());
    out.extend_from_slice(&csz.to_le_bytes());
    out.extend_from_slice(&usz.to_le_bytes());
    out.extend_from_slice(&n.to_le_bytes());
    out.extend_from_slice(&[0, 0]); // extra len
    out.extend_from_slice(name.as_bytes());
    out.extend_from_slice(&packed);
    // central directory record: made by, needed, flags, method, mod time, mod date
    central.extend_from_slice(&[0x50, 0x4b, 0x01, 0x02, 20, 0, 20, 0, 0, 0]);
    central.extend_from_slice(&method.to_le_bytes());
    central.extend_from_slice(&[0, 0, 0x21, 0]);
    central.extend_from_slice(&crc.to_le_bytes());
    central.extend_from_slice(&csz.to_le_bytes());
    central.extend_from_slice(&usz.to_le_bytes());
    central.extend_from_slice(&n.to_le_bytes());
    central.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // extra/comment/disk/attrs
    central.extend_from_slice(&offset.to_le_bytes());
    central.extend_from_slice(name.as_bytes());
}

/// The X1's travel speed, mm/min: its jobs (Studio's and Bernie's) set `G0 F30000`.
pub const X1_TRAVEL_FEED: f64 = 30000.0;

/// The X1's fixed start and end of a job, seconds: air-nozzle check, focus moves, homing.
pub const X1_JOB_OVERHEAD_S: f64 = 15.0;

/// Running time of a job on an X1, seconds: PiLight's estimate (each move at its speed,
/// travel at `X1_TRAVEL_FEED`) plus the machine's fixed start and end. The X1 reports no
/// progress while it runs, so PiLight's progress bar times the job against this.
pub fn estimate_seconds(job: &Job, m: &Machine) -> f64 {
    crate::gcode::estimate(job, m).time_s + job_overhead_s(m)
}

/// A gantry xTool's fixed start and end of a job, seconds: the X1's 15, or the P-series' 30.
pub fn job_overhead_s(m: &Machine) -> f64 {
    if crate::xtool_p3::p_series_rules(m) { crate::xtool_p3::JOB_OVERHEAD_S } else { X1_JOB_OVERHEAD_S }
}

/// Build the complete `PROCESSING.zip` for a gantry V2 job.
pub fn build_job_zip(job: &Job, m: &Machine, focus: Focus) -> Result<Vec<u8>, String> {
    let motor = x1_motor_gcode(job, m, focus)?;
    let task = task_multi_json(motor.len());
    // deflated like xTool Studio's (its 295 KB image job uploaded as 25 KB)
    Ok(zip_of(&[("galvo_0.gc", b""), ("motor_0.gc", motor.as_bytes()), ("task_multi.json", task.as_bytes())], true))
}

/// The red-dot frame trace, laid out as xTool Studio sends it (`border.zip`, recorded
/// 2026-12-01): `galvo.gc` (empty) and `motor.gc` with one `WALKBORDER` block at power 0,
/// F6000. Studio uses its own offset frame (`useOffset`); here the offset is off (as in
/// PiLight's jobs, which burn exactly where the file says) and the head path is moved by the
/// red dot's offset instead: the dot sits behind and left of the beam (dot = beam − offset),
/// so the beam goes to path + offset and the dot traces `path` (design mm). Points the head
/// can't reach are clamped to the bed; `frame_reach` says whether any were.
/// Uploaded as `border.zip` and started on the machine's button (`type: FRAME`).
pub fn build_frame_zip(path: &[(f64, f64)], m: &Machine, focus: Focus, dot_offset: (f64, f64)) -> Result<Vec<u8>, String> {
    if path.len() < 2 {
        return Err("nothing to frame".into());
    }
    let v = focus.v()?;
    let watt = m.watts.round() as i64;
    let mut g = String::new();
    g.push_str(&format!("# JS001 {watt}W HEAD\n\n"));
    g.push_str(&format!("# gc={{\"skipVAxis\":true,\"keys\":[\"x\",\"y\"],\"maxZ\":{},\"cameraYDir\":-1}}\n", num(focus.bed_v)));
    for line in ["G90", "G1 F30000 ", "G0 F30000", "M4711 S2500", "M32 X2500 Y2500 U200", "M4708 A1", "M541 S0"] {
        g.push_str(line);
        g.push('\n');
    }
    g.push_str(&format!("G0 V{} F2400\nG0 F30000\nG0 U0 F30000\n\n", num(v)));
    g.push_str("# JS001 WALKBORDER VECTOR START\n");
    g.push_str(&format!(
        "# blockConfig={{\"powerFactor\":0,\"isVector\":true,\"useOffset\":false,\"offset\":{{\"x\":0,\"y\":0}}}}\n"
    ));
    g.push_str("# motion_start\n");
    let head = |px: f64, py: f64| {
        let (x, y) = m.to_machine(px, py);
        ((x + dot_offset.0).clamp(0.0, m.bed_w), (y + dot_offset.1).clamp(0.0, m.bed_h))
    };
    let (x0, y0) = head(path[0].0, path[0].1);
    g.push_str(&format!("G0X{}Y{}\n", num(x0), num(y0)));
    for (i, &(px, py)) in path.iter().enumerate().skip(1) {
        let (x, y) = head(px, py);
        if i == 1 {
            g.push_str(&format!("G1X{}Y{}S0F6000\n", num(x), num(y)));
        } else {
            g.push_str(&format!("G1X{}Y{}\n", num(x), num(y)));
        }
    }
    g.push_str(&format!("# JS001 {watt}W VECTOR TAIL\nG1 S0\n# motion_end\nG0 U0 F30000\nG1 S0\nM6\n# JS001 {watt}W TAIL\n"));
    Ok(zip_of(&[("galvo.gc", b""), ("motor.gc", g.as_bytes())], false))
}

/// Whether the red dot can reach every point of `path` (design mm): the head must go to
/// point + dot offset, which runs out of travel near the right and front edges.
pub fn frame_reach(path: &[(f64, f64)], m: &Machine, dot_offset: (f64, f64)) -> bool {
    path.iter().all(|&(px, py)| {
        let (x, y) = m.to_machine(px, py);
        let (hx, hy) = (x + dot_offset.0, y + dot_offset.1);
        (-0.01..=m.bed_w + 0.01).contains(&hx) && (-0.01..=m.bed_h + 0.01).contains(&hy)
    })
}

/// A zip of `members`, deflated or stored.
pub fn zip_of(members: &[(&str, &[u8])], deflate: bool) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in members {
        let offset = out.len() as u32;
        zip_member(name, data, deflate, &mut out, &mut central, offset);
    }
    let cd_offset = out.len() as u32;
    let cd_size = central.len() as u32;
    out.extend_from_slice(&central);
    // end of central directory
    out.extend_from_slice(&[0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0]);
    out.extend_from_slice(&(members.len() as u16).to_le_bytes()); // entries on disk
    out.extend_from_slice(&(members.len() as u16).to_le_bytes()); // total entries
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&[0, 0]); // comment len
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc32_standard_vector() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn zip_is_well_formed() {
        let m = crate::machine::presets().into_iter().find(|m| m.id == "xtool-x1").unwrap();
        let mut job = Job::default();
        let sec = crate::plan::Section {
            layer: crate::model::Layer::default(),
            depth: 0.0,
            repeat: 1,
            moves: vec![
                crate::plan::Mv { x: 10.0, y: 10.0, power: 0.0, feed: 30000.0, rapid: true },
                crate::plan::Mv { x: 40.0, y: 10.0, power: 0.2, feed: 6000.0, rapid: false },
                crate::plan::Mv { x: 40.0, y: 40.0, power: 0.2, feed: 6000.0, rapid: false },
            ].into(),
        };
        job.sections.push(sec);
        let zip = build_job_zip(&job, &m, Focus::default()).unwrap();
        assert_eq!(&zip[..4], &[0x50, 0x4b, 0x03, 0x04], "zip local header");
        assert_eq!(&zip[zip.len() - 22..zip.len() - 18], &[0x50, 0x4b, 0x05, 0x06], "zip EOCD");
        // read it back the way unzip does: central directory → each local header → data + CRC
        let u16le = |o: usize| u16::from_le_bytes([zip[o], zip[o + 1]]) as usize;
        let u32le = |o: usize| u32::from_le_bytes(zip[o..o + 4].try_into().unwrap()) as usize;
        let eocd = zip.len() - 22;
        let (count, mut cd) = (u16le(eocd + 10), u32le(eocd + 16));
        let mut names = Vec::new();
        for _ in 0..count {
            assert_eq!(&zip[cd..cd + 4], &[0x50, 0x4b, 0x01, 0x02], "central header");
            let (method, crc, csize, nlen) = (u16le(cd + 10), u32le(cd + 16), u32le(cd + 20), u16le(cd + 28));
            let extra = u16le(cd + 30) + u16le(cd + 32);
            let local = u32le(cd + 42);
            let name = std::str::from_utf8(&zip[cd + 46..cd + 46 + nlen]).unwrap().to_string();
            assert_eq!(&zip[local..local + 4], &[0x50, 0x4b, 0x03, 0x04], "local header for {name}");
            let (lnlen, lextra) = (u16le(local + 26), u16le(local + 28));
            assert_eq!(&zip[local + 30..local + 30 + lnlen], name.as_bytes(), "local name for {name}");
            let raw = &zip[local + 30 + lnlen + lextra..local + 30 + lnlen + lextra + csize];
            let data = if method == 8 { miniz_oxide::inflate::decompress_to_vec(raw).unwrap() } else { raw.to_vec() };
            let data = &data[..];
            assert_eq!(crc32(data) as usize, crc, "crc of {name}");
            names.push(name);
            cd += 46 + nlen + extra;
        }
        assert_eq!(names, ["galvo_0.gc", "motor_0.gc", "task_multi.json"]);
        let gc = x1_motor_gcode(&job, &m, Focus { bed_v: 151.157, thickness: 3.0 }).unwrap();
        assert!(gc.contains("G0 V148.157 F2400"), "head raised by the material height");
        assert!(gc.contains("\"thickness\":3"));
        assert!(gc.contains("G1X40Y10S200F6000"), "lines carry S in tenths of a percent:\n{gc}");
        assert!(gc.contains("\"powerFactor\":0.2,"), "the block sets the power:\n{gc}");
        assert!(gc.contains("process_bbox"), "header present");
    }

    #[test]
    fn each_layer_gets_its_own_power_and_air() {
        // like xTool Studio's two squares: 10 % and 30 % layers in one job
        let m = crate::machine::presets().into_iter().find(|m| m.id == "xtool-x1").unwrap();
        let sq = |x: f64, p: f64| {
            vec![
                crate::plan::Mv { x, y: 10.0, power: 0.0, feed: 30000.0, rapid: true },
                crate::plan::Mv { x: x + 10.0, y: 10.0, power: p, feed: 6000.0, rapid: false },
            ]
        };
        let low = crate::model::Layer { air_assist: true, air_level: 10.0, ..Default::default() };
        let high = crate::model::Layer { air_assist: false, ..Default::default() };
        let mut job = Job::default();
        job.sections.push(crate::plan::Section { layer: low, depth: 0.0, repeat: 1, moves: sq(10.0, 0.1).into() });
        job.sections.push(crate::plan::Section { layer: high, depth: 0.0, repeat: 1, moves: sq(40.0, 0.3).into() });
        let gc = x1_motor_gcode(&job, &m, Focus::default()).unwrap();
        assert!(gc.contains("\"max_power\":30"), "{gc}");
        assert_eq!(gc.matches("VECTOR START").count(), 2, "{gc}");
        assert_eq!(gc.matches("VECTOR TAIL").count(), 1, "{gc}");
        let first = gc.find("\"powerFactor\":0.1,").expect("10 % block");
        let second = gc.find("\"powerFactor\":0.3,").expect("30 % block");
        assert!(first < second);
        assert!(gc[first..second].contains("M15 S100\n"), "10 % air on the first layer:\n{gc}");
        assert!(gc[second..].contains("M15 S0\n"), "air off on the second:\n{gc}");
        assert!(gc.contains("G1X20Y10S100F6000") && gc.contains("G1X50Y10S300F6000"), "S per layer:\n{gc}");
    }

    #[test]
    fn frame_zip_like_studio() {
        let m = crate::machine::presets().into_iter().find(|m| m.id == "xtool-x1").unwrap();
        let path = [(214.931, 188.761), (267.477, 188.761), (267.477, 198.705), (214.931, 198.705), (214.931, 188.761)];
        let zip = build_frame_zip(&path, &m, Focus::default(), (76.599, 50.003)).unwrap();
        let text = String::from_utf8_lossy(&zip);
        assert!(text.contains("galvo.gc") && text.contains("motor.gc") && !text.contains("task_multi"));
        assert!(text.contains("# JS001 WALKBORDER VECTOR START"));
        assert!(text.contains("\"useOffset\":false"), "{text}");
        // the head runs at the path + the red dot's offset, so the dot traces the path
        assert!(text.contains("G0X291.53Y238.764\nG1X344.076Y238.764S0F6000\nG1X344.076Y248.708\n"), "{text}");
        assert!(frame_reach(&path, &m, (76.599, 50.003)));
        assert!(!frame_reach(&[(580.0, 10.0), (590.0, 10.0)], &m, (76.599, 50.003)), "beyond the right edge");
    }

    #[test]
    fn x1_runup_and_backlash_match_studio() {
        for (v, runup, back) in [(300.0, 40.0, 0.32), (484.0, 93.0, 0.3536), (600.0, 139.0, 0.465)] {
            assert!((x1_raster_overscan(v) - runup).abs() < 0.2, "{v}: {}", x1_raster_overscan(v));
            assert!((x1_backlash(v) - back).abs() < 1e-6, "{v}: {}", x1_backlash(v));
        }
        // faster than the X1 scans: as at 600 mm/s, like Studio
        assert_eq!(x1_raster_overscan(1000.0), x1_raster_overscan(600.0));
        let l = x1_layer_for_job(&crate::model::Layer { mode: crate::model::LayerMode::Image, speed: 1000.0, ..Default::default() });
        assert_eq!(l.speed, 600.0);
    }

    #[test]
    fn focus_limits() {
        assert_eq!(Focus::default().v().unwrap(), 151.157);
        assert!(Focus { bed_v: 151.0, thickness: -1.0 }.v().is_err());
        assert!(Focus { bed_v: 151.0, thickness: 90.0 }.v().is_err());
        assert!(Focus { bed_v: 40.0, thickness: 50.0 }.v().is_err());
    }
}
