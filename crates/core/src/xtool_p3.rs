//! xTool P-series (P3, and the P2 / P2S, which the user says work the same way) job files,
//! clean-room from our own recording of xTool Studio burning a square on the user's P3
//! (2026-12-02, report 2026-12-02-d1320662 in PiLight-reports).
//!
//! The connection, pairing and upload are the F2 Ultra's (`xtool::v2` `gs_*`); the job is a
//! single `tmp.bgcode`: G-code packed like the F2 Ultra's `motion.bgcode` (`encode_bgcode`),
//! with `# P100` markers, the P3's setup codes, and `WorkingInfo` comments. It's uploaded as
//! fileType "bin" with mode `LIFTING_PLATFORM_PROCESS`; the laser's button starts it.
//! Coordinates are the canvas's own: mm from the top-left of the 915 × 458 bed (checked
//! 2026-12-02: Studio's square, centered at 500.7, 209.6 in its job, shows at 501, 207 in the
//! P3's own 3 px/mm camera photo). S is power in tenths of a percent, F is mm/min.
//!
//! Focus: the lift (`V`, mm) raises the bed toward the head. Studio's Measure (same recording)
//! reads the head's IR distance sensor, raises the bed to 1.5 mm short, reads again and puts the
//! job at `V = V now + distance − 142.3`: the material's surface 142.3 mm from the sensor. A
//! material height `h` focuses at `V = 179.85 − h` (`lift_for_height`): PiLight's Measure focused
//! 5.95 mm plywood (calipers) at V 173.9 (2026-12-02). The black bed slats read about 1.6 mm farther
//! than wood (Studio's bare-bed readings gave 181.5), so the constant comes from the wood.

use crate::machine::Machine;
use crate::plan::Job;
use crate::xtool_gs::encode_bgcode;

fn num(v: f64) -> String {
    crate::gcode::num(v)
}

/// The IR sensor's distance to the material's surface when it's in focus (40 mm lens), mm.
pub const FOCUS_DISTANCE: f64 = 142.3;
/// The lift position that would focus on a 0 mm surface, mm: measured focus 173.9 + 5.95 mm plywood
/// by calipers (the user's P3, 2026-12-02).
pub const BED_FOCUS_V: f64 = 179.85;
/// Measure stops the bed this far short of focus, then reads again (as Studio does).
pub const APPROACH_MARGIN: f64 = 1.5;

/// How far past `BED_FOCUS_V` a measured focus may be, mm. Thin material on the slats reads below the 0 mm the wood gave:
/// Studio focused a sheet under 1 mm at V 181.0 (first reading 181.2; the user's P3, 2026-12-16), bare slats 181.5.
/// Farther is a hole or off the bed.
pub const MOST_BELOW: f64 = 2.0;

/// The lift position that focuses on material `height` mm thick; a little below 0 when Measure found it there.
pub fn lift_for_height(height: f64) -> f64 {
    BED_FOCUS_V - height.max(-MOST_BELOW)
}

/// The height a job is written for: what's shown (never below 0), or at 0 the focus Measure found below it.
pub fn job_height(shown: f64, measured_lift: Option<f64>) -> f64 {
    match measured_lift {
        Some(v) if shown < 0.05 && v > BED_FOCUS_V => BED_FOCUS_V - v,
        _ => shown.max(0.0),
    }
}

/// The material height a focused lift position means (0 for the bare bed).
pub fn height_for_lift(v: f64) -> f64 {
    (BED_FOCUS_V - v).max(0.0)
}

/// Where the lift should be for focus, from where it is and the sensor's reading there.
pub fn focus_lift(v_now: f64, distance: f64) -> f64 {
    v_now + distance - FOCUS_DISTANCE
}

/// The lift the lid camera's photo is made for: near the bottom, where the bed is once the laser has started. xTool
/// Studio's photo was taken there (recorded 2026-12-02). With the bed left up by Measure or a job the picture is
/// off by about 20 mm (the user's P3, 2026-12-23).
pub const PHOTO_LIFT: f64 = 30.0;

/// Where to lower the bed for a photo, from where it is; None when it's low enough. Never raises it.
pub fn photo_lift(v_now: f64) -> Option<f64> {
    (v_now > PHOTO_LIFT + 0.5).then_some(PHOTO_LIFT)
}

/// The lift to frame at: where the bed is, or, if a photo lowered it, back up to where it was before the photo, but
/// never above the focus for the material height (`focus`), which is as far as the job itself raises it.
pub fn frame_lift(v_now: f64, before_photo: Option<f64>, focus: f64) -> f64 {
    match before_photo {
        Some(v) if (v_now - PHOTO_LIFT).abs() < 1.0 => v.min(focus).max(v_now),
        _ => v_now,
    }
}

/// The P3's fixed start and end of a job, seconds (bed to focus, setup moves, going home): two
/// runs of one picture (2026-12-02) took 28 s and 31 s longer than their motion estimates.
pub const JOB_OVERHEAD_S: f64 = 30.0;
/// The P3's accelerations for the estimate, mm/s²: lines (420, `vectorAccel` in Studio's P3 job
/// header; not yet checked against a real job) and fill / picture rows. Studio's header says 3200
/// for rows, but one picture timed on the P3 (2026-12-02, `plan_autosave` with PILIGHT_SPEED /
/// PILIGHT_ACCELS) fits 2700: 300 mm/s took 1:44 (estimate 1:46), 500 mm/s 2:14 (estimate 2:10).
pub const VECTOR_ACCEL: f64 = 420.0;
pub const BITMAP_ACCEL: f64 = 2700.0;

/// The acceleration the P3 runs a layer at.
pub fn accel_for(layer: &crate::model::Layer) -> f64 {
    if crate::xtool_v2::raster_kind(layer).is_some() { BITMAP_ACCEL } else { VECTOR_ACCEL }
}

/// Lasers that run by xTool Studio's P-series rules (P2, P2S, P3): their run-ups, accelerations per layer
/// and start / end time. Their device's driver profile sets the `rasterRules` option (docs/PIDEV.md §6.3).
pub fn p_series_rules(m: &Machine) -> bool {
    m.option("rasterRules") == "pSeries"
}

/// Studio's run-up past each end of a picture row was 8.798 mm at 300 mm/s (P3, 2026-12-02
/// recording, every one of 287 rows). That fits both v² / (2 · 5115) (a steady acceleration) and
/// 2.93 % of the speed (LightBurn-style, the user's suggestion). Only one speed is recorded, so the
/// minimum is the longer of the two until a second recording settles it.
pub const RASTER_RUNUP_ACCEL: f64 = 5115.0;
/// 8.798 mm at 300 mm/s as a share of the speed, %.
pub const RASTER_RUNUP_PCT: f64 = 8.798 / 300.0 * 100.0;

/// Run-up at each end of a scan line, mm (at least 1).
pub fn raster_overscan(speed: f64) -> f64 {
    let v = speed.max(0.0);
    (v * v / (2.0 * RASTER_RUNUP_ACCEL)).max(v * RASTER_RUNUP_PCT / 100.0).max(1.0)
}

/// A layer as the P3 burns it: fills and pictures get the P3's own run-ups.
pub fn p3_layer_for_job(l: &crate::model::Layer) -> crate::model::Layer {
    let mut l = l.clone();
    if crate::xtool_v2::raster_kind(&l).is_some() {
        // Studio's run-up is the minimum; the layer's value can be longer
        l.overscan = l.overscan.max(raster_overscan(l.speed));
        l.overscan_auto = false;
    }
    l
}

/// The power value for a move (tenths of a percent with `s_max` 1000).
fn s_value(mv: &crate::plan::Mv, m: &Machine) -> i64 {
    if mv.rapid || mv.power <= 0.0 { 0 } else { (mv.power * m.s_max).round().max(1.0) as i64 }
}

/// A fill or picture layer as Studio writes it (2026-12-02 recording): a `BITMAP` block in which
/// every move after the first is a modal `G1` (only what changes), run-ups and row changes
/// included, with the laser at `S0`; the speed is set once.
fn write_bitmap_block(g: &mut String, s: &crate::plan::Section, m: &Machine, lift: f64, layer_max: f64, air: i64) {
    use crate::model::Dither;
    let mode = if crate::xtool_v2::raster_kind(&s.layer) == Some(2) || s.layer.dither == Dither::Grayscale { "grayscale" } else { "Jarvis" };
    g.push_str("# P100 BITMAP HEAD\nG4 P0.1\nM32X1960Y500\nM540X350000Y200000\n# motion_start\n");
    g.push_str(&format!(
        "# blockConfig={{\"powerFactor\":{},\"density\":\"{:.2}\",\"power\":[0,100],\"bitmapMode\":\"{mode}\",\"useOffset\":true,\"offset\":{{}},\"isVector\":false}}\n",
        num((layer_max * 1000.0).round() / 1000.0),
        1.0 / s.layer.interval.max(0.01)
    ));
    g.push_str(&format!("M2519S2T0\nM2627 S1\nG0 V{} F2400\nG0 F30000\nM32X1960Y1000\nM540X200000Y200000\nM15 S{air}\nM2509 B1\n", num(lift)));
    let feed = s.moves.iter().find(|mv| !mv.rapid).map(|mv| mv.feed).unwrap_or(s.layer.speed * 60.0);
    g.push_str(&format!("G1F{}S0\n", num(feed)));
    let mut moves = s.moves.iter();
    let Some(first) = moves.next() else { return };
    let (mut x, mut y) = m.corrected(first.x, first.y);
    let mut sv = 0i64;
    g.push_str(&format!("G0X{}Y{}\nG0Z40\n", num(x), num(y)));
    for mv in moves {
        let (nx, ny) = m.corrected(mv.x, mv.y);
        let mut line = String::from("G1");
        if (nx - x).abs() > 1e-6 {
            line.push_str(&format!("X{}", num(nx)));
        }
        if (ny - y).abs() > 1e-6 {
            line.push_str(&format!("Y{}", num(ny)));
        }
        let s_now = s_value(&mv, m);
        if line.len() == 2 {
            continue;
        }
        if s_now != sv {
            line.push_str(&format!("S{s_now}"));
            sv = s_now;
        }
        g.push_str(&line);
        g.push('\n');
        (x, y) = (nx, ny);
    }
    g.push_str("# P100 BITMAP TAIL\n# motion_end\n");
}

/// Studio's per-block setup lines after `# motion_start` (opaque xTool codes, verbatim).
const BLOCK_SETUP: &[&str] = &["M2519S1T0", "M2627 S1"];

/// The job as text, laid out like xTool Studio's.
pub fn p3_gcode(job: &Job, m: &Machine, height: f64) -> String {
    let lift = lift_for_height(height);
    let burning: Vec<&crate::plan::Section> = job
        .sections
        .iter()
        .filter(|s| s.moves.iter().any(|mv| !mv.rapid && mv.power > 0.0))
        .collect();
    let first = burning.first();
    let speed = first.map(|s| s.layer.speed).unwrap_or(100.0);
    let power = first
        .map(|s| s.moves.iter().filter(|mv| !mv.rapid).map(|mv| mv.power).fold(0.0_f64, f64::max) * 100.0)
        .unwrap_or(0.0);

    let mut g = String::new();
    g.push_str("# date=\n# version=1.10.15\n# algorithmVersion=\n");
    g.push_str(&format!("# gc={{\"size\":{{\"w\":{},\"h\":{}}}}}\n", num(m.bed_w), num(m.bed_h)));
    g.push_str("# gc={\"offset\":{\"x\":0,\"y\":0}}\n# gc={\"start\":{\"x\":0,\"y\":0.0000}}\n");
    g.push_str("# gc={\"keys\":[\"x\",\"y\"],\"rm\":1,\"is3DMode\":false}\n");
    g.push_str("# timeConfig={\"vectorAccel\":420,\"bitmapAccel\":3200,\"thresholdAngle\":174}\n");
    g.push_str("G90\nG0 F3000\n# P100 HEAD\n#co2 laser\nM2518S2\n");
    g.push_str("# WorkingInfo={\"mode\":\"LIFTING_PLATFORM_PROCESS\"}\n# WorkingInfo={\"material\":0}\n");
    g.push_str("# WorkingInfo={\"focalLen\":40}\n");
    g.push_str(&format!("# WorkingInfo={{\"speed\":{}}}\n# WorkingInfo={{\"power\":{}}}\n", num(speed.round()), num(power.round())));
    for line in [
        "M9064 B4", "G198 P70 \"M9064 B4\"", "G198 P78 \"M9064 B4\"", "M9039 C2", "G198 P69 \"M9039 C2\"",
        "G198 P76 \"M9039 V50\"", "G198 P76 \"M9043 H5 I5 J5 K194 L5 M5\"", "M32X1960Y500",
    ] {
        g.push_str(line);
        g.push('\n');
    }
    g.push_str(&format!("G0 V{} F2400\n", num(lift)));
    for line in [
        "G4 P1", "G0 F30000", "G0 X0 Y0", "G0 U0", "M4 S0", "G1 F1000", "M19 S1", "M18 S0", "M541 S1",
    ] {
        g.push_str(line);
        g.push('\n');
    }
    for s in &burning {
        let layer_max = s.moves.iter().filter(|mv| !mv.rapid && mv.power > 0.0).map(|mv| mv.power).fold(0.0_f64, f64::max);
        let air = if s.layer.air_assist { (s.layer.air_level.clamp(0.0, 100.0) * 10.0).round() as i64 } else { 0 };
        if crate::xtool_v2::raster_kind(&s.layer).is_some() {
            write_bitmap_block(&mut g, s, m, lift, layer_max, air);
            continue;
        }
        g.push_str("# P100 VECTOR HEAD\nG4 P0.1\nG90\nM32X1960Y500\nM540X350000Y200000\n# motion_start\n");
        g.push_str(&format!(
            "# blockConfig={{\"powerFactor\":{},\"isVector\":true,\"useOffset\":true,\"offset\":{{}}}}\n",
            num((layer_max * 1000.0).round() / 1000.0)
        ));
        for l in BLOCK_SETUP {
            g.push_str(l);
            g.push('\n');
        }
        g.push_str(&format!("G0 V{} F2400\nG0 F30000\nM32X1960Y1000\nM540X200000Y200000\nM15 S{air}\nM2509 B1\n", num(lift)));
        let mut z_set = false;
        let mut sf: Option<(i64, f64)> = None;
        for mv in &s.moves {
            let (x, y) = m.corrected(mv.x, mv.y);
            if mv.rapid || mv.power <= 0.0 {
                g.push_str(&format!("G0X{}Y{}\n", num(x), num(y)));
                if !z_set {
                    // Studio's focus-lens move after the first travel, then the travel again
                    g.push_str(&format!("G0Z40\nG0X{}Y{}\n", num(x), num(y)));
                    z_set = true;
                }
            } else {
                let sv = (mv.power * m.s_max).round().max(1.0) as i64;
                let mut line = format!("G1X{}Y{}", num(x), num(y));
                if sf != Some((sv, mv.feed)) {
                    line.push_str(&format!("S{}F{}", sv, num(mv.feed)));
                    sf = Some((sv, mv.feed));
                }
                g.push_str(&line);
                g.push('\n');
            }
        }
        g.push_str("# P100 VECTOR TAIL\n# motion_end\n");
    }
    g.push_str("# END\n# P100 TAIL\nG4 P0.1\nG90\nG0 S0\nM3 S0\nG0 Z0\nG0 X0 Y0 F30000\nG0 U0 F12000\nG0 F10000\nG1 F10000\nM109 S0\nM6 P1");
    g
}

/// The P2S's focus: xTool Studio's job moves the head's Z to its lens's focal length (`G0Z22`, WorkingInfo focalLen
/// 22) after the first travel, with no bed lift (recorded 2026-12-17 on a P2S). How Z follows the material isn't
/// known yet: Studio measured the spot with the IR sensor first (3.0) and the material's thickness wasn't noted, so
/// every job uses 22 for now.
pub const P2S_FOCAL_Z: f64 = 22.0;

/// A P2 / P2S job as text, laid out line for line as xTool Studio 1.11.13 wrote one for a P2S (recorded 2026-12-17:
/// a line rectangle at 100 mm/s, 5 %): `# P2s` markers, mode `LASER_PLANE`, its own setup codes, focus by `G0Z`.
/// Fills and pictures go as lines in vector blocks (no P2S picture block has been recorded; plain lines burned fine
/// on the P3). S is power in tenths of a percent, F mm/min, coordinates the canvas's (top-left).
pub fn p2s_gcode(job: &Job, m: &Machine) -> String {
    let burning: Vec<&crate::plan::Section> = job
        .sections
        .iter()
        .filter(|s| s.moves.iter().any(|mv| !mv.rapid && mv.power > 0.0))
        .collect();
    let first = burning.first();
    let speed = first.map(|s| s.layer.speed).unwrap_or(100.0);
    let power = first
        .map(|s| s.moves.iter().filter(|mv| !mv.rapid).map(|mv| mv.power).fold(0.0_f64, f64::max) * 100.0)
        .unwrap_or(0.0);
    let z = num(P2S_FOCAL_Z);

    let mut g = String::new();
    g.push_str("# date=\n# version=1.11.13\n# algorithmVersion=\n");
    g.push_str(&format!("# gc={{\"size\":{{\"w\":{},\"h\":{}}}}}\n", num(m.bed_w), num(m.bed_h)));
    g.push_str("# gc={\"offset\":{\"x\":0,\"y\":0}}\n# gc={\"start\":{\"x\":0,\"y\":0.0000}}\n");
    g.push_str("# gc={\"keys\":[\"x\",\"y\"],\"rm\":1,\"is3DMode\":false}\n");
    g.push_str("# timeConfig={\"vectorAccel\":420,\"bitmapAccel\":3200,\"thresholdAngle\":174}\n");
    g.push_str("G90\nG0 F3000\n# P2s HEAD\n");
    g.push_str("# WorkingInfo={\"mode\":\"LASER_PLANE\"}\n# WorkingInfo={\"material\":0}\n");
    g.push_str(&format!("# WorkingInfo={{\"focalLen\":{z}}}\n"));
    g.push_str(&format!("# WorkingInfo={{\"speed\":{}}}\n# WorkingInfo={{\"power\":{}}}\n", num(speed.round()), num(power.round())));
    for line in [
        "M9064 B3", "G198 P70 \"M9064 B3\"", "G198 P78 \"M9064 B3\"", "M9039 C2", "G198 P69 \"M9039 C2\"",
        "G198 P76 \"M9039 V50\"", "G198 P76 \"M9043 H4 I4 J4 K194 L4 M4\"", "M32X3200", "G0 F9600", "G0 X0 Y0", "M4 S0",
        "G1 F1000", "M19 S1", "M18 S0",
    ] {
        g.push_str(line);
        g.push('\n');
    }
    for s in &burning {
        let layer_max = s.moves.iter().filter(|mv| !mv.rapid && mv.power > 0.0).map(|mv| mv.power).fold(0.0_f64, f64::max);
        let air = if s.layer.air_assist { (s.layer.air_level.clamp(0.0, 100.0) * 10.0).round() as i64 } else { 0 };
        g.push_str("# P2s VECTOR HEAD\nG4 P0.1\nG90\n# motion_start\n");
        // Studio's own spacing: a space after each colon and one at the end
        g.push_str(&format!("# blockConfig={{\"powerFactor\": {}, \"isVector\": true}} \n", num((layer_max * 1000.0).round() / 1000.0)));
        g.push_str(&format!("M117S1\nM2519S1T0\nM15 S{air}\n"));
        let mut z_set = false;
        let mut sf: Option<(i64, f64)> = None;
        for mv in &s.moves {
            let (x, y) = m.corrected(mv.x, mv.y);
            if mv.rapid || mv.power <= 0.0 {
                g.push_str(&format!("G0X{}Y{}\n", num(x), num(y)));
                if !z_set {
                    // the focus move after the first travel, then the travel again, as Studio writes it
                    g.push_str(&format!("G0Z{z}\nG0X{}Y{}\n", num(x), num(y)));
                    z_set = true;
                }
            } else {
                let sv = (mv.power * m.s_max).round().max(1.0) as i64;
                let mut line = format!("G1X{}Y{}", num(x), num(y));
                if sf != Some((sv, mv.feed)) {
                    line.push_str(&format!("S{}F{}", sv, num(mv.feed)));
                    sf = Some((sv, mv.feed));
                }
                g.push_str(&line);
                g.push('\n');
            }
        }
        g.push_str("# P2s VECTOR TAIL\n# motion_end\n");
    }
    g.push_str("# END\n# P2s TAIL\nG90\nG0 S0\nM3 S0\nG0 Z0\nG0 X0 Y0\nG0 U0\nG0 F10000\nG1 F10000\nG4 P0.1\nM109 S0\nM6 P1\n");
    g
}

/// A frame as xTool Studio sends one (2026-12-16): plain text, a job's vector block with the laser and its air off,
/// through `path` with the bed at `lift`. Points off the bed are held at its edge (true if any was).
pub fn p3_frame_gcode(path: &[(f64, f64)], m: &Machine, lift: f64) -> Result<(String, bool), String> {
    let mut held = false;
    let mut pts: Vec<(f64, f64)> = vec![];
    for &(x, y) in path {
        let (x, y) = m.corrected(x, y);
        if !x.is_finite() || !y.is_finite() {
            return Err("the outline has a point that isn't a number".into());
        }
        let p = (x.clamp(0.0, m.bed_w), y.clamp(0.0, m.bed_h));
        held |= (p.0 - x).abs() > 0.01 || (p.1 - y).abs() > 0.01;
        pts.push(p);
    }
    if pts.len() < 2 {
        return Err("there's nothing to trace".into());
    }
    if !lift.is_finite() {
        return Err("the laser didn't say where its bed is".into());
    }
    let mut g = format!("{FRAME_HEAD}G0 V{v} F2400{FRAME_SETUP}G0 V{v} F2400{FRAME_START}", v = num(lift));
    let (x, y) = pts[0];
    g.push_str(&format!("G0X{x}Y{y}\nG0Z0.000\nG0X{x}Y{y}\n", x = num(x), y = num(y)));
    for (i, &(x, y)) in pts[1..].iter().enumerate() {
        g.push_str(&format!("G1X{}Y{}{}\n", num(x), num(y), if i == 0 { "S0F6000" } else { "" }));
    }
    g.push_str(FRAME_END);
    Ok((g, held))
}

// Studio's frame file around the two lift moves and the outline, verbatim.
const FRAME_HEAD: &str = "\r\n# P100 HEAD\r\n\r\n#co2 laser\nM2518S2\n  \r\n# WorkingInfo={\"mode\":\"LIFTING_PLATFORM_PROCESS\"}\r\n# WorkingInfo={\"material\":0}\r\n# WorkingInfo={\"focalLen\":40}\r\n# WorkingInfo={\"speed\":100}\r\n# WorkingInfo={\"power\":3}\r\n\r\n\r\n\r\nM32X19600Y500\r\n\r\n";
const FRAME_SETUP: &str = "\r\nG4 P1\r\nG0 F30000\r\nG0 X0 Y0\r\nG0 U0\r\n\r\nM4 S0\r\nG1 F1000\r\nM19 S1\r\nM18 S0\r\nM541 S1\r\n\r\n\r\n\n\n\r\n# P100 VECTOR HEAD\r\n\r\nG4 P0.1\r\nG90\r\nM32X19600Y500\r\nM540X350000Y200000\r\n# motion_start\r\n\n# blockConfig={\"powerFactor\":0,\"isVector\":true,\"useOffset\":true,\"offset\":{}}\nM2519S1T0\nM2627 S1.0\n";
const FRAME_START: &str = "\nG0 F30000\n\nM32X19600Y1000\nM540X200000Y200000\n\n\nM15 S0\nM2509 B0\n  \n";
const FRAME_END: &str = "# P100 VECTOR TAIL\r\n# motion_end\r\n# END\r\n# P100 TAIL\r\nG4 P0.1\r\nG90\r\n\r\nG0 S0\r\nM3 S0\r\n\r\nG0 Z0\r\nG0 X0 Y0 F30000\r\n\r\nG0 U0 F12000\r\n\r\nG0 F10000\r\nG1 F10000\r\nM109 S0\r\n\r\nM6 P1\r\n\n";

/// The complete `tmp.bgcode` for a job.
pub fn build_bgcode(job: &Job, m: &Machine, height: f64) -> Result<Vec<u8>, String> {
    if !job.sections.iter().any(|s| s.moves.iter().any(|mv| !mv.rapid && mv.power > 0.0)) {
        return Err("Nothing to burn.".into());
    }
    let text = if m.option("gcodeStyle") == "p2s" { p2s_gcode(job, m) } else { p3_gcode(job, m, height) };
    Ok(encode_bgcode(&text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xtool_gs::decode_bgcode;

    #[test]
    fn the_bed_goes_down_for_a_photo_and_back_for_the_frame() {
        assert_eq!(photo_lift(174.8), Some(30.0));
        assert_eq!(photo_lift(30.0), None);
        assert_eq!(photo_lift(12.0), None, "never raised for a photo");
        // measured, photo, frame: back to where Measure left it
        assert_eq!(frame_lift(30.0, Some(173.4), lift_for_height(5.0)), 173.4);
        // thicker material since: only as far up as its own focus
        assert_eq!(frame_lift(30.0, Some(179.0), lift_for_height(20.0)), lift_for_height(20.0));
        // no photo lowered it, or it has been moved since: it stays where it is
        assert_eq!(frame_lift(30.0, None, 179.0), 30.0);
        assert_eq!(frame_lift(120.0, Some(173.4), 179.0), 120.0);
    }

    #[test]
    fn frames_like_studio_with_the_laser_off() {
        let m = Machine { bed_w: 915.0, bed_h: 458.0, ..Default::default() };
        let (a, b, c, d) = (367.117, 168.437, 423.02, 226.238);
        let (g, held) = p3_frame_gcode(&[(a, b), (c, b), (c, d), (a, d), (a, b)], &m, 181.0).unwrap();
        assert!(!held);
        assert!(g.contains("G0X367.117Y168.437\nG0Z0.000\nG0X367.117Y168.437\nG1X423.02Y168.437S0F6000\nG1X423.02Y226.238\nG1X367.117Y226.238\nG1X367.117Y168.437\n# P100 VECTOR TAIL"));
        // PILIGHT_P3_FRAME = Studio's own file, out of the recording (never in git): the same to the byte
        if let Ok(f) = std::env::var("PILIGHT_P3_FRAME") {
            assert_eq!(g, std::fs::read_to_string(f).unwrap());
        }
        // whatever the outline and the laser's settings: no power on any move, and never off the bed
        let odd = Machine { offset_x: -30.0, scale_y_pct: 5.0, ..m };
        let (g, held) = p3_frame_gcode(&[(-5.0, 10.0), (2000.0, 10.0), (50.0, 900.0)], &odd, 100.0).unwrap();
        assert!(held);
        for l in g.lines().map(str::trim).filter(|l| l.starts_with('G') || l.starts_with("M3 ") || l.starts_with("M4 ") || l.starts_with("M15")) {
            if let Some((_, s)) = l.split_once('S') {
                assert!(s.starts_with('0') && !s[1..].starts_with(|c: char| c.is_ascii_digit() || c == '.'), "{l}");
            }
            if let Some((x, y)) = l.split_once('X').and_then(|(_, r)| r.split_once('Y')) {
                let n = |s: &str| s.trim().chars().take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-').collect::<String>().parse::<f64>().unwrap();
                assert!((0.0..=915.0).contains(&n(x)) && (0.0..=458.0).contains(&n(y)), "{l}");
            }
        }
        assert!(g.contains("M2509 B0") && g.contains("G0 V100 F2400"));
        assert!(p3_frame_gcode(&[(1.0, 1.0)], &odd, 100.0).is_err());
        assert!(p3_frame_gcode(&[(f64::NAN, 1.0), (1.0, 1.0)], &odd, 100.0).is_err());
    }

    #[test]
    fn packs_like_studio() {
        // lines from Studio's own P3 job, packed and unpacked (the unpacker shows padded digits)
        let b = encode_bgcode("G198 P70 \"M9064 B4\"\nG1X506.383Y204.95S100F6000\n# P100 HEAD");
        assert_eq!(&b[..3], &[0xE7, 0x01, 0x98]);
        assert_eq!(decode_bgcode(&b), "G0198 P70 \"M9064 B04\"\nG01X0506.3830Y0204.95S0100F6000\n# P100 HEAD");
    }

    #[test]
    fn studios_measure_gives_studios_lift() {
        // Studio, 2026-12-02: at V 173.4 the sensor read 143.7 over the plywood; its job used V 174.8
        let v = focus_lift(173.4000091552734, 143.69999694824219);
        assert!((v - 174.80000594824220).abs() < 1e-6, "{v}");
        // the first, coarse reading: V 30, 287.2 → 174.9, approached to 173.4
        assert!((focus_lift(30.0, 287.2) - APPROACH_MARGIN - 173.4).abs() < 0.01);
        assert!((lift_for_height(height_for_lift(v)) - v).abs() < 1e-9);
        assert_eq!(lift_for_height(-3.0), BED_FOCUS_V + MOST_BELOW);
    }

    #[test]
    fn thin_material_focuses_where_studio_does() {
        // Studio, 2026-12-16, a sheet under 1 mm: V 30 read 293.5, V 179.7 read 143.6; its jobs used V 181
        assert!(focus_lift(30.0, 293.5) < BED_FOCUS_V + MOST_BELOW, "Measure goes on");
        let v = focus_lift(179.7, 143.6);
        assert!((lift_for_height(job_height(height_for_lift(v), Some(v))) - 181.0).abs() < 1e-6);
        // a thickness typed since, or thicker material, is what counts
        assert_eq!(job_height(3.0, Some(v)), 3.0);
        assert_eq!(job_height(0.0, Some(173.9)), 0.0);
        assert_eq!(job_height(0.0, None), 0.0);
    }

    #[test]
    fn shorter_run_ups_than_the_x1() {
        assert!((raster_overscan(300.0) - 8.798).abs() < 0.001, "Studio's run-up at 300 mm/s");
        assert!((raster_overscan(100.0) - 2.933).abs() < 0.001, "the % rule is longer when slow");
        assert!((raster_overscan(500.0) - 24.438).abs() < 0.01, "the v² rule is longer when fast");
        assert!(raster_overscan(300.0) < crate::xtool_v2::x1_raster_overscan(300.0) / 2.0);
        let mut m = Machine { model: "P3".into(), ..Default::default() };
        assert!(!p_series_rules(&m), "the model's name decides nothing");
        m.options.insert("rasterRules".into(), "pSeries".into());
        assert!(p_series_rules(&m));
    }

    #[test]
    fn a_square_job() {
        let layer = crate::model::Layer { speed: 100.0, ..Default::default() };
        let mv = |x: f64, y: f64, rapid: bool| crate::plan::Mv { x, y, rapid, power: if rapid { 0.0 } else { 0.1 }, feed: 6000.0 };
        let job = Job {
            sections: vec![crate::plan::Section {
                layer,
                moves: vec![mv(494.92, 204.95, true), mv(506.383, 204.95, false), mv(506.383, 214.236, false), mv(494.92, 214.236, false), mv(494.92, 204.95, false)].into(),
                depth: 0.0,
                repeat: 1,
            }],
            ..Default::default()
        };
        let m = Machine { bed_w: 915.0, bed_h: 458.0, s_max: 1000.0, ..Default::default() };
        let g = p3_gcode(&job, &m, 5.05);
        assert!(g.contains("# gc={\"size\":{\"w\":915,\"h\":458}}"), "{g}");
        assert!(g.contains("G0X494.92Y204.95\nG0Z40\nG0X494.92Y204.95\nG1X506.383Y204.95S100F6000\nG1X506.383Y214.236\n"), "{g}");
        assert!(g.contains("# WorkingInfo={\"power\":10}"), "{g}");
        assert_eq!(g.matches("G0 V174.8 F2400\n").count(), 2, "lift for 6.7 mm, in the header and the block: {g}");
        assert!(build_bgcode(&job, &m, 0.0).is_ok());
    }

    /// xTool Studio's P2S job for a line rectangle at 100 mm/s, 5 % (recorded 2026-12-17), from its header on.
    #[test]
    fn a_p2s_job_is_studios() {
        let layer = crate::model::Layer { speed: 100.0, air_assist: true, air_level: 6.4, ..Default::default() };
        let mv = |x: f64, y: f64, rapid: bool| crate::plan::Mv { x, y, rapid, power: if rapid { 0.0 } else { 0.05 }, feed: 6000.0 };
        let job = Job {
            sections: vec![crate::plan::Section {
                layer,
                moves: vec![mv(224.108, 85.307, true), mv(249.004, 85.307, false), mv(249.004, 118.324, false), mv(224.108, 118.324, false), mv(224.108, 85.307, false)].into(),
                depth: 0.0,
                repeat: 1,
            }],
            ..Default::default()
        };
        let mut m = Machine { bed_w: 600.0, bed_h: 305.0, s_max: 1000.0, ..Default::default() };
        m.options.insert("gcodeStyle".into(), "p2s".into());
        let studio = "G90\nG0 F3000\n# P2s HEAD\n# WorkingInfo={\"mode\":\"LASER_PLANE\"}\n# WorkingInfo={\"material\":0}\n\
# WorkingInfo={\"focalLen\":22}\n# WorkingInfo={\"speed\":100}\n# WorkingInfo={\"power\":5}\nM9064 B3\nG198 P70 \"M9064 B3\"\n\
G198 P78 \"M9064 B3\"\nM9039 C2\nG198 P69 \"M9039 C2\"\nG198 P76 \"M9039 V50\"\nG198 P76 \"M9043 H4 I4 J4 K194 L4 M4\"\nM32X3200\n\
G0 F9600\nG0 X0 Y0\nM4 S0\nG1 F1000\nM19 S1\nM18 S0\n# P2s VECTOR HEAD\nG4 P0.1\nG90\n# motion_start\n\
# blockConfig={\"powerFactor\": 0.05, \"isVector\": true} \nM117S1\nM2519S1T0\nM15 S64\nG0X224.108Y85.307\nG0Z22\n\
G0X224.108Y85.307\nG1X249.004Y85.307S50F6000\nG1X249.004Y118.324\nG1X224.108Y118.324\nG1X224.108Y85.307\n# P2s VECTOR TAIL\n\
# motion_end\n# END\n# P2s TAIL\nG90\nG0 S0\nM3 S0\nG0 Z0\nG0 X0 Y0\nG0 U0\nG0 F10000\nG1 F10000\nG4 P0.1\nM109 S0\nM6 P1\n";
        let ours = decode_bgcode(&build_bgcode(&job, &m, 3.0).unwrap());
        assert!(ours.starts_with("# date=\n# version=1.11.13\n"), "{ours}");
        assert!(ours.contains("# gc={\"size\":{\"w\":600,\"h\":305}}"), "{ours}");
        // decoded numbers come out padded ("G00"), so look for the packed form
        let from = ours.find("G90\nG00 F3000").unwrap();
        assert_eq!(decode_bgcode(&encode_bgcode(studio)), ours[from..]);
        // no bed lift anywhere: the P2S focuses with the head
        assert!(!ours.contains("G00 V"), "{ours}");
    }
}
