//! Plasma cutters on GRBL boards: the torch is a relay (M3 on, M5 off, or the cutter's own commands), so it's switched for every single cut, never by
//! S0, and each cut has its own pierce: travel high, down to the pierce height, torch on, wait, down to the cut height,
//! cut, torch off, up.
//!
//! PiLight only writes these jobs to a file; it doesn't run them (`src-tauri/src/connect.rs` refuses to connect).
use std::fmt::Write;

use serde::{Deserialize, Serialize};

use crate::gcode::num;
use crate::geom::polygon_area;
use crate::machine::{GcodeBlocks, LaserKind, Machine};
use crate::model::{Item, Layer, LayerMode, Path, Pt};
use crate::plan::{with_overcut, Builder, Job};

/// The line every plasma file starts with. The app never streams G-code that has it.
pub const MARK: &str = "; PiLight plasma job";

/// Which side of the drawn line the torch runs on.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    /// outside outlines, inside holes
    #[default]
    Auto,
    Outside,
    Inside,
    /// on the line
    On,
}

/// A layer's plasma settings; its speed is the layer's own.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlasmaCut {
    /// the full width the arc cuts away, mm
    pub kerf: f64,
    pub side: Side,
    /// torch height while it pierces, and the seconds it waits there
    pub pierce_height: f64,
    pub pierce_delay: f64,
    /// torch height while it cuts
    pub cut_height: f64,
    /// pierce this far out in the scrap, mm
    pub lead_in: f64,
    /// carry closed cuts on past their start, mm
    pub overcut: f64,
}

impl Default for PlasmaCut {
    fn default() -> Self {
        PlasmaCut { kerf: 1.8, side: Side::Auto, pierce_height: 1.0, pierce_delay: 1.0, cut_height: 0.1, lead_in: 2.0, overcut: 0.0 }
    }
}

/// The cutter's own plasma settings, the same for every layer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlasmaMachine {
    /// travel height, mm above the sheet
    pub safe_z: f64,
    /// from the pierce height to the cut height, mm/min
    pub plunge_feed: f64,
    /// find the sheet with a probe (G38.2) before every pierce
    pub probe: bool,
    /// how far the torch is pushed up before the switch trips, mm
    pub probe_offset: f64,
    /// mm/min, and how far down it looks (a Z position, mm below zero)
    pub probe_feed: f64,
    pub probe_depth: f64,
    /// what switches the torch, for a relay that isn't on the spindle output (both empty: M3 and M5)
    pub torch_on: String,
    pub torch_off: String,
}

impl Default for PlasmaMachine {
    fn default() -> Self {
        PlasmaMachine { safe_z: 8.0, plunge_feed: 60.0, probe: false, probe_offset: 3.0, probe_feed: 500.0, probe_depth: 30.0, torch_on: String::new(), torch_off: String::new() }
    }
}

pub fn is_plasma(m: &Machine) -> bool {
    m.kind == LaserKind::Plasma
}

/// A torch command as it goes into the file: capitals, one space between words.
fn command(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").to_uppercase()
}

/// Why the cutter's own torch commands can't be used. Only one of them, or the wrong one, would leave the torch lit.
fn check_torch(p: &PlasmaMachine) -> Result<(), String> {
    let (on, off) = (command(&p.torch_on), command(&p.torch_off));
    if on.is_empty() && off.is_empty() {
        return Ok(());
    }
    if on.is_empty() || off.is_empty() {
        return Err("Fill in both torch commands, on and off, or leave both empty for M3 and M5.".into());
    }
    let code = |c: &str| -> Option<u32> {
        let mut words = c.split(' ');
        let m = words.next()?.strip_prefix('M')?;
        let value = |w: &str| w.len() > 1 && matches!(w.as_bytes()[0], b'P' | b'S' | b'Q' | b'E') && w[1..].bytes().all(|b| b.is_ascii_digit() || b == b'.') && w[1..].parse::<f64>().is_ok();
        (m.bytes().all(|b| b.is_ascii_digit()) && words.all(value)).then(|| m.parse().ok()).flatten()
    };
    let (Some(a), Some(b)) = (code(&on), code(&off)) else {
        return Err("A torch command is one M code with its values, such as M8 or M64 P0.".into());
    };
    if on == off {
        return Err("The torch's on and off commands are the same.".into());
    }
    // these wait for the next move: the torch would light after the pierce, and go out on the way up
    if [a, b].iter().any(|c| matches!(c, 62 | 63)) {
        return Err("M62 and M63 only switch with the next move. Use M64 and M65 for the torch.".into());
    }
    let zero = on.split(' ').any(|w| w.strip_prefix('S').and_then(|v| v.parse::<f64>().ok()) == Some(0.0));
    if zero || matches!(a, 0..=2 | 5 | 9 | 30 | 65 | 107) || matches!(b, 0..=4 | 7 | 8 | 30 | 64) {
        return Err(format!("The torch commands look wrong: on is {on} and off is {off}."));
    }
    // a pair that switches two different things would leave the torch lit
    let pair = match a {
        3 | 4 => b == 5,
        7 | 8 => b == 9,
        64 => b == 65 && on.split(' ').skip(1).eq(off.split(' ').skip(1)),
        106 => b == 107 || off == "M106 S0",
        _ => true,
    };
    if !pair {
        return Err(format!("{off} doesn't turn off what {on} turns on."));
    }
    Ok(())
}

/// Why a layer can't be cut as it's set. A wrong height would drive the torch into the sheet, so no job is made.
pub fn check(layer: &Layer, items: &[&Item], m: &Machine) -> Result<(), String> {
    let (c, p, name) = (&layer.plasma, &m.plasma, &layer.name);
    if m.controller != crate::machine::Controller::Grbl || m.motion != crate::machine::Motion::Gantry {
        return Err("A plasma cutter needs a GRBL controller and a gantry. Change them in Device Settings.".into());
    }
    if layer.mode != LayerMode::Line || items.iter().any(|i| matches!(i, Item::Image(_))) {
        return Err(format!("Layer '{name}': a plasma cutter only cuts lines. Set the layer to Cut or Line, or turn its output off."));
    }
    if [c.kerf, c.pierce_height, c.pierce_delay, c.cut_height, c.lead_in, c.overcut, p.safe_z, p.plunge_feed, p.probe_offset, p.probe_feed, p.probe_depth, layer.speed].iter().any(|v| !v.is_finite()) {
        return Err(format!("Layer '{name}': one of the plasma settings isn't a number."));
    }
    if c.cut_height > c.pierce_height {
        return Err(format!("Layer '{name}': the pierce height has to be at least the cut height."));
    }
    if c.pierce_height >= p.safe_z {
        return Err(format!("Layer '{name}': the safe height has to be above the pierce height."));
    }
    if layer.speed * 60.0 < 1.0 || p.plunge_feed < 1.0 || c.kerf < 0.0 || c.pierce_delay < 0.0 || c.lead_in < 0.0 || c.overcut < 0.0 {
        return Err(format!("Layer '{name}': the speeds have to be above 0, and the kerf, delay, lead-in and overcut can't be negative."));
    }
    check_torch(p)?;
    if p.probe && (p.probe_feed < 1.0 || p.probe_depth <= 0.0 || p.probe_offset < 0.0) {
        return Err("The probe's speed and depth have to be above 0, and its switch offset can't be negative.".into());
    }
    Ok(())
}

/// One cut: the line the torch follows, and for a closed one whether its scrap is inside.
pub struct Cut {
    pub path: Path,
    pub scrap_inside: bool,
    /// the closed shape it comes from is inside this many others
    pub inside: usize,
}

fn to_segment(p: Pt, a: Pt, b: Pt) -> f64 {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let l2 = dx * dx + dy * dy;
    let t = if l2 > 0.0 { (((p.x - a.x) * dx + (p.y - a.y) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
    p.dist(Pt::new(a.x + t * dx, a.y + t * dy))
}

/// How near a point is to any of the cuts.
fn clearance(p: Pt, cuts: &[Cut]) -> f64 {
    cuts.iter()
        .flat_map(|c| {
            let n = c.path.pts.len();
            let last = if c.path.closed { n } else { n - 1 };
            (0..last).map(move |i| to_segment(p, c.path.pts[i], c.path.pts[(i + 1) % n]))
        })
        .fold(f64::INFINITY, f64::min)
}

/// Where a closed cut starts: the loop from there (first point again at the end) and the pierce point, with the lead
/// really used. The nearest start whose pierce point is clear of every cut; a shorter lead where nothing has room.
fn start_of(cut: &Cut, cuts: &[Cut], from: Pt, lead: f64) -> (Vec<Pt>, Option<Pt>, f64) {
    let pts = &cut.path.pts;
    let n = pts.len();
    // every corner, and the middle of each side long enough to take a lead there
    let mut starts: Vec<(usize, bool, Pt)> = Vec::with_capacity(n);
    for k in 0..n {
        let (a, b) = (pts[k], pts[(k + 1) % n]);
        starts.push((k, false, a));
        if a.dist(b) > 2.0 * lead.max(0.5) {
            starts.push((k, true, Pt::new((a.x + b.x) / 2.0, (a.y + b.y) / 2.0)));
        }
    }
    starts.sort_by(|a, b| a.2.dist(from).total_cmp(&b.2.dist(from)));
    let turn = polygon_area(pts).signum();
    let unit = |a: Pt, b: Pt| { let l = a.dist(b).max(1e-12); ((b.x - a.x) / l, (b.y - a.y) / l) };
    let pierce = |&(k, mid, at): &(usize, bool, Pt), lead: f64| {
        let next = unit(pts[k], pts[(k + 1) % n]);
        let prev = if mid { next } else { unit(pts[(k + n - 1) % n], pts[k]) };
        let (tx, ty) = (prev.0 + next.0, prev.1 + next.1);
        let l = tx.hypot(ty).max(1e-12);
        // square to the edge, away from the loop's inside (or into it)
        let s = if cut.scrap_inside { -turn } else { turn };
        Pt::new(at.x + s * ty / l * lead, at.y - s * tx / l * lead)
    };
    let run = |&(k, mid, at): &(usize, bool, Pt)| {
        let mut seq = Vec::with_capacity(n + 2);
        if mid {
            seq.push(at);
            seq.extend((1..=n).map(|i| pts[(k + i) % n]));
        } else {
            seq.extend((0..n).map(|i| pts[(k + i) % n]));
        }
        seq.push(at);
        seq
    };
    if lead > 0.0 {
        for share in [1.0, 0.5, 0.25] {
            let l = lead * share;
            if let Some(s) = starts.iter().find(|s| clearance(pierce(s, l), cuts) >= 0.9 * l) {
                return (run(s), Some(pierce(s, l)), l);
            }
        }
    }
    (run(&starts[0]), None, 0.0)
}

/// Plan a layer's cuts: moved for the kerf, holes before the shapes round them, each with its lead-in.
pub(crate) fn plan(b: &mut Builder, paths: &[Path], layer: &Layer, notes: &mut Vec<String>) {
    let s = &layer.plasma;
    let (cuts, said) = crate::kerf::for_plasma(paths, layer);
    notes.extend(said);
    let feed = layer.speed * 60.0;
    let mut left: Vec<usize> = (0..cuts.len()).collect();
    let (mut short, mut none) = (0, 0);
    while !left.is_empty() {
        // the deepest inside first, so nothing comes loose before its holes are cut; then the nearest
        let deepest = left.iter().map(|&i| cuts[i].inside).max().unwrap_or(0);
        let near = |i: usize| cuts[i].path.pts.iter().map(|p| p.dist(b.pos)).fold(f64::INFINITY, f64::min);
        let at = (0..left.len()).filter(|&k| cuts[left[k]].inside == deepest).min_by(|&x, &y| near(left[x]).total_cmp(&near(left[y]))).unwrap_or(0);
        let cut = &cuts[left.remove(at)];
        if !cut.path.closed {
            let pts = &cut.path.pts;
            let back = pts[pts.len() - 1].dist(b.pos) < pts[0].dist(b.pos);
            let seq: Vec<Pt> = if back { pts.iter().rev().copied().collect() } else { pts.clone() };
            b.pierce(seq[0]);
            seq[1..].iter().for_each(|q| b.cut(*q, 1.0, feed));
            continue;
        }
        let (mut seq, pierce, lead) = start_of(cut, &cuts, b.pos, s.lead_in);
        if s.lead_in > 0.0 {
            none += (lead == 0.0) as usize;
            short += (lead > 0.0 && lead < s.lead_in) as usize;
        }
        if s.overcut > 0.0 {
            seq = with_overcut(seq, s.overcut);
        }
        if let Some(p) = pierce {
            seq.insert(0, p);
        }
        b.pierce(seq[0]);
        seq[1..].iter().for_each(|q| b.cut(*q, 1.0, feed));
    }
    let name = &layer.name;
    if short > 0 {
        notes.push(format!("Layer '{name}': {short} cut(s) start with a shorter lead-in, as there's no room for all of it."));
    }
    if none > 0 {
        notes.push(format!("Layer '{name}': no room for a lead-in on {none} cut(s). The torch pierces right on the line there and will mark the edge."));
    }
}

/// Seconds the pierces add to a job: the delay and the way down to the cut height.
pub fn pierce_time_s(job: &Job, m: &Machine) -> f64 {
    job.sections
        .iter()
        .map(|s| {
            let c = &s.layer.plasma;
            let each = c.pierce_delay + (c.pierce_height - c.cut_height) / m.plasma.plunge_feed.max(1.0) * 60.0;
            s.moves.iter().filter(|mv| mv.rapid).count() as f64 * each
        })
        .sum()
}

/// The job as G-code. Z0 is the top of the sheet.
pub fn emit(job: &Job, m: &Machine) -> String {
    let p = &m.plasma;
    let mut out = String::new();
    let _ = writeln!(out, "{MARK} for {}", m.name.replace(['\n', '\r'], " "));
    // a board may switch an output of its own (M64) while moves are still waiting: G4 P0 lets them finish first
    let (on_cmd, off_cmd, shown) = match (command(&p.torch_on), command(&p.torch_off)) {
        (a, b) if a.is_empty() || b.is_empty() => (format!("M3 S{}", num(m.s_max)), "M5".to_string(), "M3 on, M5 off".to_string()),
        (a, b) => (format!("G4 P0\n{a}"), format!("G4 P0\n{b}"), format!("{a} on, {b} off")),
    };
    let _ = writeln!(out, "; Z0 is the top of the sheet. Torch: {shown}");
    let block = |out: &mut String, b: &str| GcodeBlocks::lines(b).iter().for_each(|l| { let _ = writeln!(out, "{l}"); });
    block(&mut out, &m.gcode.header);
    block(&mut out, &m.gcode.start);
    let _ = writeln!(out, "G21\nG90\nG17\n{off_cmd}");
    let up = format!("G0 Z{}", num(p.safe_z));
    let _ = writeln!(out, "{up}");
    let mut n = 0;
    for sec in &job.sections {
        let (l, c) = (&sec.layer, &sec.layer.plasma);
        let _ = writeln!(out, "; Layer '{}': {} mm/min, kerf {} mm, pierce {} mm for {} s, cut at {} mm", l.name.replace(['\n', '\r'], " "), num(l.speed * 60.0), num(c.kerf), num(c.pierce_height), num(c.pierce_delay), num(c.cut_height));
        let mut on = false;
        let mut feed = String::new();
        let mut last = (String::new(), String::new());
        let off = |out: &mut String| { let _ = writeln!(out, "{off_cmd}\n{up}"); };
        for mv in &sec.moves {
            let (x, y) = m.to_machine(mv.x, mv.y);
            if mv.rapid {
                if on {
                    off(&mut out);
                }
                n += 1;
                last = (num(x), num(y));
                let _ = writeln!(out, "; Cut {n}\nG0 X{} Y{}", last.0, last.1);
                if p.probe {
                    let _ = writeln!(out, "G38.2 Z-{} F{}\nG10 L20 P0 Z-{}", num(p.probe_depth), num(p.probe_feed), num(p.probe_offset));
                }
                let _ = writeln!(out, "G0 Z{}\n{on_cmd}", num(c.pierce_height));
                if c.pierce_delay > 0.0 {
                    let _ = writeln!(out, "G4 P{}", num(c.pierce_delay));
                }
                let _ = writeln!(out, "G1 Z{} F{}", num(c.cut_height), num(p.plunge_feed));
                on = true;
                feed.clear();
            } else {
                let f = num(mv.feed);
                let at = (num(x), num(y));
                // too short to show in the file
                if at == last {
                    continue;
                }
                let _ = write!(out, "G1 X{} Y{}", at.0, at.1);
                last = at;
                if f != feed {
                    let _ = write!(out, " F{f}");
                    feed = f;
                }
                out.push('\n');
            }
        }
        if on {
            off(&mut out);
        }
    }
    let _ = writeln!(out, "{off_cmd}");
    if m.gcode.end.trim().is_empty() {
        // stays at the safe height: the torch never goes down where there may be a cut part
        if let Some((x, y)) = m.rest_at(job.start) {
            let _ = writeln!(out, "G0 X{} Y{}", num(x), num(y));
        }
        out.push_str("M2\n");
    } else {
        block(&mut out, &m.gcode.end);
    }
    out
}
