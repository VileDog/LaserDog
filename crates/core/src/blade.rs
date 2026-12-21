//! Blade cutters (vinyl cutters and drag knives): a swivel blade whose tip trails a little behind the point the head
//! moves, so each sharp corner gets a small arc round it that swings the tip to the new direction (the user, 2026-12-21,
//! PiLight#38). Closed shapes can carry on past their start (overcut) so they come away cleanly, and a layer can add a
//! weeding box round its shapes.
//!
//! PiLight only writes these jobs to a file, as HPGL (.plt) for stock vinyl cutters or G-code for GRBL conversions; it
//! doesn't run them (`src-tauri/src/connect.rs` refuses to connect).
use std::fmt::Write;

use serde::{Deserialize, Serialize};

use crate::gcode::num;
use crate::geom::{path_bbox, BBox};
use crate::machine::{GcodeBlocks, LaserKind, Machine};
use crate::model::{Item, Layer, LayerMode, Path, Pt};
use crate::plan::{with_overcut, Builder, Job};

/// The line every blade G-code file starts with. The app never streams G-code that has it.
pub const MARK: &str = "; PiLight blade cutter job";

/// A layer's blade settings; its speed is the layer's own.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BladeCut {
    /// how far the blade's tip trails behind its pivot, mm (0 for a fixed knife)
    pub offset: f64,
    /// carry closed cuts on past their start, mm
    pub overcut: f64,
    /// corners sharper than this (degrees of turn) get the swivel arc; gentler ones are cut straight on
    pub corner_angle: f64,
    /// a rectangle round the layer's shapes, cut last, to weed inside
    pub weed_box: bool,
    /// how far the weeding box is from the shapes, mm
    pub weed_margin: f64,
}

impl Default for BladeCut {
    fn default() -> Self {
        BladeCut { offset: 0.25, overcut: 1.0, corner_angle: 10.0, weed_box: false, weed_margin: 5.0 }
    }
}

/// What the cutter takes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BladeFormat {
    /// HPGL, as most vinyl cutters take (.plt)
    #[default]
    Hpgl,
    /// G-code for a GRBL board
    Gcode,
}

/// The cutter's own settings, the same for every layer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BladeMachine {
    pub format: BladeFormat,
    /// HPGL: cutting force (FS), 0 = leave it as set on the cutter
    pub force: f64,
    /// G-code: the Z the blade cuts at and travels at, and how fast it goes down (mm/min)
    pub z_down: f64,
    pub z_up: f64,
    pub plunge_feed: f64,
    /// G-code: what lowers and lifts the blade when it's on a servo or solenoid, not Z (both empty: use Z)
    pub down_cmd: String,
    pub up_cmd: String,
}

impl Default for BladeMachine {
    fn default() -> Self {
        BladeMachine { format: BladeFormat::Hpgl, force: 0.0, z_down: 0.0, z_up: 3.0, plunge_feed: 300.0, down_cmd: String::new(), up_cmd: String::new() }
    }
}

pub fn is_blade(m: &Machine) -> bool {
    m.kind == LaserKind::Blade
}

/// HPGL plotter units: 40 to the mm.
const PER_MM: f64 = 40.0;

/// Why a layer can't be cut as it's set.
pub fn check(layer: &Layer, items: &[&Item], m: &Machine) -> Result<(), String> {
    let (c, p, name) = (&layer.blade, &m.blade, &layer.name);
    if m.motion != crate::machine::Motion::Gantry {
        return Err("A blade cutter needs a gantry. Change it in Device Settings.".into());
    }
    if p.format == BladeFormat::Gcode && m.controller != crate::machine::Controller::Grbl {
        return Err("G-code for a blade cutter needs a GRBL controller. Change it in Device Settings, or save HPGL.".into());
    }
    if layer.mode != LayerMode::Line || items.iter().any(|i| matches!(i, Item::Image(_))) {
        return Err(format!("Layer '{name}': a blade cutter only cuts lines. Set the layer to Cut, or turn its output off."));
    }
    if [c.offset, c.overcut, c.corner_angle, c.weed_margin, p.force, p.z_down, p.z_up, p.plunge_feed, layer.speed].iter().any(|v| !v.is_finite()) {
        return Err(format!("Layer '{name}': one of the blade settings isn't a number."));
    }
    if c.offset < 0.0 || c.offset > 5.0 || c.overcut < 0.0 || c.weed_margin < 0.0 || !(0.0..=180.0).contains(&c.corner_angle) {
        return Err(format!("Layer '{name}': the blade offset has to be 0 to 5 mm, the corner angle 0 to 180°, and the overcut and weeding margin can't be negative."));
    }
    if layer.speed * 60.0 < 1.0 {
        return Err(format!("Layer '{name}': the speed has to be above 0."));
    }
    if p.format == BladeFormat::Gcode {
        let (down, up) = (p.down_cmd.trim(), p.up_cmd.trim());
        if down.is_empty() != up.is_empty() {
            return Err("Fill in both blade commands, down and up, or leave both empty to use Z.".into());
        }
        if down.is_empty() && (p.z_up <= p.z_down || p.plunge_feed < 1.0) {
            return Err("The blade's travel height has to be above its cutting height, and its plunge speed above 0.".into());
        }
        if !down.is_empty() && down.eq_ignore_ascii_case(up) {
            return Err("The blade's down and up commands are the same.".into());
        }
    }
    Ok(())
}

fn unit(a: Pt, b: Pt) -> Option<(f64, f64)> {
    let l = a.dist(b);
    (l > 1e-9).then(|| ((b.x - a.x) / l, (b.y - a.y) / l))
}

/// The line the pivot follows so the trailing tip cuts `pts`: every point pushed `r` on along the way it's cut, and
/// at a corner turning more than `min_turn` (radians) an arc of radius `r` round it that swings the blade round.
pub fn swivel(pts: &[Pt], r: f64, min_turn: f64) -> Vec<Pt> {
    // without repeats, which have no direction
    let mut p: Vec<Pt> = Vec::with_capacity(pts.len());
    for &q in pts {
        if p.last().map_or(true, |l: &Pt| l.dist(q) > 1e-9) {
            p.push(q);
        }
    }
    if p.len() < 2 || r <= 0.0 {
        return p;
    }
    let at = |q: Pt, d: (f64, f64)| Pt::new(q.x + r * d.0, q.y + r * d.1);
    let dirs: Vec<(f64, f64)> = p.windows(2).filter_map(|w| unit(w[0], w[1])).collect();
    let mut out = vec![at(p[0], dirs[0])];
    for i in 0..dirs.len() {
        let corner = p[i + 1];
        out.push(at(corner, dirs[i]));
        let Some(&next) = dirs.get(i + 1) else { break };
        let (a0, a1) = (dirs[i].1.atan2(dirs[i].0), next.1.atan2(next.0));
        let mut turn = a1 - a0;
        while turn > std::f64::consts::PI {
            turn -= 2.0 * std::f64::consts::PI;
        }
        while turn < -std::f64::consts::PI {
            turn += 2.0 * std::f64::consts::PI;
        }
        if turn.abs() > min_turn {
            // about every 10°, round the corner the short way
            let steps = (turn.abs() / 10f64.to_radians()).ceil().max(1.0) as usize;
            for k in 1..steps {
                let a = a0 + turn * k as f64 / steps as f64;
                out.push(Pt::new(corner.x + r * a.cos(), corner.y + r * a.sin()));
            }
        }
        out.push(at(corner, next));
    }
    out
}

/// How many of the other shapes' boxes hold this one's: shapes inside others are cut first, so the vinyl round them
/// hasn't been loosened yet.
fn depth(i: usize, boxes: &[BBox]) -> usize {
    let b = &boxes[i];
    boxes
        .iter()
        .enumerate()
        .filter(|&(j, o)| j != i && o.min_x <= b.min_x && o.min_y <= b.min_y && o.max_x >= b.max_x && o.max_y >= b.max_y && (o.max_x - o.min_x) * (o.max_y - o.min_y) > (b.max_x - b.min_x) * (b.max_y - b.min_y))
        .count()
}

/// Plan a layer's cuts: the deepest inside first, then the nearest, each a cut of its own (the blade lifts between),
/// and the weeding box last.
pub(crate) fn plan(b: &mut Builder, paths: &[Path], layer: &Layer) {
    let s = &layer.blade;
    let feed = layer.speed * 60.0;
    let mut cuts: Vec<Path> = paths.to_vec();
    let boxes: Vec<BBox> = cuts.iter().map(path_bbox).collect();
    let depths: Vec<usize> = (0..cuts.len()).map(|i| depth(i, &boxes)).collect();
    let mut left: Vec<usize> = (0..cuts.len()).collect();
    let min_turn = s.corner_angle.to_radians();
    while !left.is_empty() {
        let deepest = left.iter().map(|&i| depths[i]).max().unwrap_or(0);
        let near = |i: usize| cuts[i].pts.iter().map(|p| p.dist(b.pos)).fold(f64::INFINITY, f64::min);
        let k = (0..left.len()).filter(|&k| depths[left[k]] == deepest).min_by(|&x, &y| near(left[x]).total_cmp(&near(left[y]))).unwrap_or(0);
        let path = std::mem::take(&mut cuts[left.remove(k)]);
        let seq = if path.closed {
            // start at the corner nearest the head, round and back to it, then on past it
            let n = path.pts.len();
            let at = (0..n).min_by(|&x, &y| path.pts[x].dist(b.pos).total_cmp(&path.pts[y].dist(b.pos))).unwrap_or(0);
            let mut seq: Vec<Pt> = (0..=n).map(|i| path.pts[(at + i) % n]).collect();
            if s.overcut > 0.0 {
                seq = with_overcut(seq, s.overcut);
            }
            seq
        } else {
            let back = path.pts[path.pts.len() - 1].dist(b.pos) < path.pts[0].dist(b.pos);
            if back { path.pts.iter().rev().copied().collect() } else { path.pts.clone() }
        };
        cut(b, &swivel(&seq, s.offset, min_turn), feed);
    }
    if s.weed_box && !paths.is_empty() {
        let mut bb = BBox::empty();
        paths.iter().flat_map(|p| &p.pts).for_each(|q| bb.add(*q));
        let m = s.weed_margin;
        let (x0, y0, x1, y1) = (bb.min_x - m, bb.min_y - m, bb.max_x + m, bb.max_y + m);
        let mut seq = vec![Pt::new(x0, y0), Pt::new(x1, y0), Pt::new(x1, y1), Pt::new(x0, y1), Pt::new(x0, y0)];
        if s.overcut > 0.0 {
            seq = with_overcut(seq, s.overcut);
        }
        cut(b, &swivel(&seq, s.offset, min_turn), feed);
    }
}

fn cut(b: &mut Builder, seq: &[Pt], feed: f64) {
    if seq.len() < 2 {
        return;
    }
    b.pierce(seq[0]);
    seq[1..].iter().for_each(|q| b.cut(*q, 1.0, feed));
}

/// The job as HPGL (`Hpgl`) or G-code (`Gcode`). G-code's Z0 is wherever the blade was zeroed.
pub fn emit(job: &Job, m: &Machine) -> String {
    match m.blade.format {
        BladeFormat::Hpgl => hpgl(job, m),
        BladeFormat::Gcode => gcode(job, m),
    }
}

fn hpgl(job: &Job, m: &Machine) -> String {
    let p = &m.blade;
    let mut out = String::from("IN;PA;SP1;");
    if p.force > 0.0 {
        let _ = write!(out, "FS{};", num(p.force));
    }
    let u = |v: f64| (v * PER_MM).round() as i64;
    for sec in &job.sections {
        // HPGL speed is in cm/s
        let _ = write!(out, "VS{};", num((sec.layer.speed / 10.0).max(0.1)));
        let mut down = false;
        let mut last = (i64::MIN, i64::MIN);
        for mv in &sec.moves {
            let (x, y) = m.to_machine(mv.x, mv.y);
            let at = (u(x), u(y));
            if mv.rapid {
                let _ = write!(out, "PU{},{};", at.0, at.1);
                down = false;
            } else if at != last {
                if !down {
                    out.push_str("PD");
                    down = true;
                } else {
                    // one PD per cut, its points one after another
                    out.pop();
                    out.push(',');
                }
                let _ = write!(out, "{},{};", at.0, at.1);
            }
            last = at;
        }
    }
    out.push_str("PU;SP0;\n");
    out
}

fn gcode(job: &Job, m: &Machine) -> String {
    let p = &m.blade;
    let mut out = String::new();
    let _ = writeln!(out, "{MARK} for {}", m.name.replace(['\n', '\r'], " "));
    let servo = !p.down_cmd.trim().is_empty();
    let (down, up) = if servo {
        (p.down_cmd.trim().to_uppercase(), p.up_cmd.trim().to_uppercase())
    } else {
        (format!("G1 Z{} F{}", num(p.z_down), num(p.plunge_feed)), format!("G0 Z{}", num(p.z_up)))
    };
    let block = |out: &mut String, b: &str| GcodeBlocks::lines(b).iter().for_each(|l| { let _ = writeln!(out, "{l}"); });
    block(&mut out, &m.gcode.header);
    block(&mut out, &m.gcode.start);
    let _ = writeln!(out, "G21\nG90\nG17\n{up}");
    for sec in &job.sections {
        let l = &sec.layer;
        let _ = writeln!(out, "; Layer '{}': {} mm/min, blade offset {} mm", l.name.replace(['\n', '\r'], " "), num(l.speed * 60.0), num(l.blade.offset));
        let mut is_down = false;
        let mut feed = String::new();
        let mut last = (String::new(), String::new());
        for mv in &sec.moves {
            let (x, y) = m.to_machine(mv.x, mv.y);
            let at = (num(x), num(y));
            if mv.rapid {
                if is_down {
                    let _ = writeln!(out, "{up}");
                    is_down = false;
                }
                let _ = writeln!(out, "G0 X{} Y{}", at.0, at.1);
                last = at;
                continue;
            }
            if at == last {
                continue;
            }
            if !is_down {
                let _ = writeln!(out, "{down}");
                is_down = true;
                feed.clear();
            }
            let f = num(mv.feed);
            let _ = write!(out, "G1 X{} Y{}", at.0, at.1);
            if f != feed {
                let _ = write!(out, " F{f}");
                feed = f;
            }
            out.push('\n');
            last = at;
        }
        if is_down {
            let _ = writeln!(out, "{up}");
        }
    }
    if m.gcode.end.trim().is_empty() {
        if let Some((x, y)) = m.rest_at(job.start) {
            let _ = writeln!(out, "G0 X{} Y{}", num(x), num(y));
        }
        out.push_str("M2\n");
    } else {
        block(&mut out, &m.gcode.end);
    }
    out
}
