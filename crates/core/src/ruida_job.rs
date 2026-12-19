//! Ruida job files (`.rd`): a planned job as the commands a Ruida controller runs, and a reader for them (tests, the
//! stand-in controller). PROTOTYPE, 2026-12-14: written from public descriptions of the format and from jobs RDWorks
//! saved; never run on a real Ruida.
//!
//! Sources (facts only, no code): EduTechWiki "Ruida", kkaempf/ruida, jnweiger/ruida-laser and MeerK40t's
//! `meerk40t/ruida` (MIT; its driver is used on an RDC6442S).
//!
//! The file is a list of commands, scrambled byte by byte (`crate::ruida`). A command byte has its top bit set, its
//! parameters are 7 bits a byte, most significant first. Lengths are µm in 5 bytes (absolute) or 2 (relative, ±8 mm),
//! powers 14 bits (16383 = 100 %), speeds µm/s in 5 bytes. Settings go by "part": a stretch of the job at one speed
//! and power (RDWorks: a layer). The head of the file describes every part, then each part's moves follow.
//!
//! Choices made for a first version:
//! - laser 1 and 2 get the same power, and minimum power = maximum (constant power, also in corners).
//! - fills and pictures along X or Y run in the controller's own scan modes, where it makes the run-ups itself, so
//!   PiLight plans none (`layer_for_job`). At other angles they run as cuts.
//! - grayscale pictures are refused: changing power on the move hasn't been worked out.
//! - positions are absolute from the controller's own zero (the corner it homes to).

use crate::machine::Machine;
use crate::model::{Dither, Layer, LayerMode};
use crate::plan::{Job, Mv, Section};
use crate::ruida::scramble;

/// The most parts a job may have (a part number is 7 bits; a few are kept spare).
pub const MAX_PARTS: usize = 120;
/// The longest relative move, µm (14 bits, signed).
const REL_MAX: i64 = 8191;

// ------------------------------------------------------------------ numbers

/// A length, time, speed or setting: 32 bits in 5 bytes of 7, signed as two's complement.
pub fn num5(v: i64) -> [u8; 5] {
    let v = v as i32 as u32;
    [(v >> 28) as u8 & 0x7F, (v >> 21) as u8 & 0x7F, (v >> 14) as u8 & 0x7F, (v >> 7) as u8 & 0x7F, v as u8 & 0x7F]
}

/// The other way.
pub fn read5(b: &[u8]) -> i64 {
    b.iter().take(5).fold(0u64, |a, &x| (a << 7) | (x & 0x7F) as u64) as u32 as i32 as i64
}

pub(crate) fn rel2(v: i64) -> [u8; 2] {
    let v = v as u16 & 0x3FFF;
    [(v >> 7) as u8, v as u8 & 0x7F]
}

fn read2(b: &[u8]) -> i64 {
    let v = ((b[0] as i64 & 0x7F) << 7) | (b[1] as i64 & 0x7F);
    if v > REL_MAX { v - 16384 } else { v }
}

fn power2(p: f64) -> [u8; 2] {
    let v = (p.clamp(0.0, 1.0) * 16383.0).round() as u16;
    [(v >> 7) as u8, v as u8 & 0x7F]
}

pub(crate) const fn um(mm: f64) -> f64 {
    mm * 1000.0
}

// ------------------------------------------------------------------ the job as parts

/// How the controller runs a part's moves.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Work {
    Cut,
    /// rows along X, run-ups by the controller
    ScanX,
    /// rows along Y
    ScanY,
}

pub(crate) struct Part {
    pub work: Work,
    /// µm/s
    pub speed: i64,
    pub power: f64,
    pub air: bool,
    /// rows run both ways
    pub two_way: bool,
    pub color: u32,
    /// machine µm, laser on
    pub moves: Vec<(i64, i64, bool)>,
}

fn color_bgr(hex: &str) -> u32 {
    let v = u32::from_str_radix(hex.trim_start_matches('#').get(..6).unwrap_or("0"), 16).unwrap_or(0);
    ((v & 0xFF) << 16) | (v & 0xFF00) | (v >> 16)
}

/// Whether this layer's rows are planned for the controller's own scan modes: straight along X or Y. Its run-ups are
/// then the controller's, and PiLight's would only be in the way.
pub fn scans(l: &Layer) -> bool {
    matches!(l.mode, LayerMode::Fill | LayerMode::Image)
        && !(l.mode == LayerMode::Fill && l.offset_fill)
        && (l.scan_angle.rem_euclid(90.0) < 1e-6 || 90.0 - l.scan_angle.rem_euclid(90.0) < 1e-6)
        && (l.angle_step.rem_euclid(90.0)).abs() < 1e-6
}

fn burns(mv: &Mv) -> bool {
    !mv.rapid && mv.power > 0.0
}

/// How a section's burning moves run: a stretch of rows along X, along Y, or neither (cut). A cross-hatched fill is
/// one stretch each way.
fn work_of(sec: &Section, from: (f64, f64)) -> Vec<(usize, Work)> {
    let cut = vec![(0, Work::Cut)];
    if !scans(&sec.layer) {
        return cut;
    }
    let mut out: Vec<(usize, Work)> = Vec::new();
    let mut pos = from;
    let mut off = 0; // where the laser-off moves before the next burn began
    let moves = &*sec.moves.list();
    for (i, mv) in moves.iter().enumerate() {
        if burns(mv) {
            let (dx, dy) = ((mv.x - pos.0).abs(), (mv.y - pos.1).abs());
            let w = if dy < 5e-4 && dx > dy {
                Work::ScanX
            } else if dx < 5e-4 && dy > dx {
                Work::ScanY
            } else if dx < 5e-4 && dy < 5e-4 {
                off = i + 1;
                pos = (mv.x, mv.y);
                continue;
            } else {
                return cut;
            };
            if out.last().map(|o| o.1) != Some(w) {
                out.push((if out.is_empty() { 0 } else { off }, w));
            }
            off = i + 1;
        }
        pos = (mv.x, mv.y);
    }
    // rows that keep changing direction aren't rows
    if out.is_empty() || out.len() > 2 * sec.layer.passes.max(1) as usize + 2 { cut } else { out }
}

/// The job as stretches at one speed and power. `laser` names the controller in what the user is told: TopWisdom's
/// and Trocen's files (`crate::topwisdom_job`, `crate::trocen_job`) are made of the same parts.
pub(crate) fn parts(job: &Job, m: &Machine, laser: &str) -> Result<Vec<Part>, String> {
    let mut out: Vec<Part> = Vec::new();
    let mut pos = (job.start.x, job.start.y);
    for sec in &job.sections {
        if sec.depth.abs() > 1e-9 {
            return Err(format!("Layer '{}' moves the focus (Z offset or step). PiLight can't move the Z of a {laser} yet: set them to 0.", sec.layer.name));
        }
        if sec.layer.mode == LayerMode::Image && sec.layer.dither == Dither::Grayscale {
            return Err(format!("Layer '{}' is a grayscale picture, which changes the power as it goes. PiLight can't do that on a {laser} yet: pick a dither instead.", sec.layer.name));
        }
        let air = sec.layer.air_assist;
        let color = color_bgr(&sec.layer.color);
        let works = work_of(sec, pos);
        let moves = &*sec.moves.list();
        for (k, &(a, work)) in works.iter().enumerate() {
            let end = works.get(k + 1).map_or(moves.len(), |w| w.0);
            let mut cur: Option<Part> = None;
            // laser-off moves waiting for the burn they lead to
            let mut lead: Vec<(i64, i64, bool)> = Vec::new();
            for mv in &moves[a..end] {
                let (x, y) = m.to_machine(mv.x, mv.y);
                if !x.is_finite() || !y.is_finite() {
                    return Err("The job has a position that isn't a number.".into());
                }
                let p = (um(x).round() as i64, um(y).round() as i64, burns(mv));
                if !p.2 {
                    lead.push(p);
                    continue;
                }
                // mm/min → µm/s
                let speed = (mv.feed * 1000.0 / 60.0).round() as i64;
                if speed <= 0 {
                    return Err(format!("Layer '{}' has no speed.", sec.layer.name));
                }
                if !cur.as_ref().is_some_and(|c| c.speed == speed && (c.power - mv.power).abs() < 1e-6) {
                    out.extend(cur.take());
                    cur = Some(Part { work, speed, power: mv.power, air, two_way: sec.layer.bidir, color, moves: Vec::new() });
                    if out.len() >= MAX_PARTS {
                        return Err(format!("This job changes power or speed more than {MAX_PARTS} times, too many for a {laser} job. Use fewer layers with their own settings."));
                    }
                }
                let c = cur.as_mut().unwrap();
                c.moves.append(&mut lead);
                c.moves.push(p);
            }
            out.extend(cur);
        }
        if let Some(l) = sec.moves.last() {
            pos = (l.x, l.y);
        }
    }
    // a part must begin by moving to its start: the head may have been left anywhere by the part before (the planner
    // starts each section with a laser-off move; a part split off inside a section starts where the last one ended)
    let mut at: Option<(i64, i64)> = None;
    for p in &mut out {
        if p.moves[0].2 {
            let (x, y) = at.ok_or("The job starts with the laser on.")?;
            p.moves.insert(0, (x, y, false));
        }
        at = p.moves.last().map(|m| (m.0, m.1));
    }
    if out.is_empty() {
        return Err("Nothing to burn.".into());
    }
    Ok(out)
}

#[derive(Clone, Copy)]
pub(crate) struct Box_ {
    pub x0: i64,
    pub y0: i64,
    pub x1: i64,
    pub y1: i64,
}

impl Box_ {
    pub const EMPTY: Box_ = Box_ { x0: i64::MAX, y0: i64::MAX, x1: i64::MIN, y1: i64::MIN };
    pub fn add(&mut self, x: i64, y: i64) {
        self.x0 = self.x0.min(x);
        self.y0 = self.y0.min(y);
        self.x1 = self.x1.max(x);
        self.y1 = self.y1.max(y);
    }
    fn of(moves: &[(i64, i64, bool)]) -> Box_ {
        moves.iter().fold(Box_::EMPTY, |mut b, m| {
            b.add(m.0, m.1);
            b
        })
    }
}

// ------------------------------------------------------------------ writing

/// The commands so far. Both controllers have the same eight moves, under different numbers: absolute, both axes, X
/// only, Y only, with the laser off from `.1[0]` and on from `.1[1]`.
pub(crate) struct Out(pub Vec<u8>, pub [u8; 2]);

impl Out {
    pub fn c(&mut self, b: &[u8]) -> &mut Self {
        self.0.extend_from_slice(b);
        self
    }
    pub fn xy(&mut self, cmd: &[u8], x: i64, y: i64) -> &mut Self {
        self.c(cmd).c(&num5(x)).c(&num5(y))
    }
    pub fn mv(&mut self, from: Option<(i64, i64)>, x: i64, y: i64, on: bool) {
        let d = from.map(|(a, b)| (x - a, y - b));
        match d {
            Some((0, 0)) => {}
            Some((dx, dy)) if dx.abs() <= REL_MAX && dy.abs() <= REL_MAX => {
                let base = self.1[on as usize];
                if dy == 0 {
                    self.c(&[base + 2]).c(&rel2(dx));
                } else if dx == 0 {
                    self.c(&[base + 3]).c(&rel2(dy));
                } else {
                    self.c(&[base + 1]).c(&rel2(dx)).c(&rel2(dy));
                }
            }
            _ => {
                self.xy(&[self.1[on as usize]], x, y);
            }
        }
    }
}

/// The job's commands, not scrambled.
pub fn commands(job: &Job, m: &Machine) -> Result<Vec<u8>, String> {
    let mut parts = parts(job, m, "Ruida")?;
    let boxes: Vec<Box_> = parts.iter().map(|p| Box_::of(&p.moves)).collect();
    let all = boxes.iter().fold(Box_::EMPTY, |mut a, b| {
        a.add(b.x0, b.y0);
        a.add(b.x1, b.y1);
        a
    });
    // a Ruida stops with an alarm when a job leaves its work area: say so here instead
    let slack = 10;
    if all.x0 < -slack || all.y0 < -slack || all.x1 > um(m.bed_w) as i64 + slack || all.y1 > um(m.bed_h) as i64 + slack {
        return Err("The job runs outside the laser's work area, which a Ruida refuses. Move the design in from the edge.".into());
    }
    // laser off to where the head goes when it's done: the last part's last move, as between its shapes
    if let (Some((x, y)), Some(p)) = (m.rest_at(job.start), parts.last_mut()) {
        let (x, y) = (um(x).round() as i64, um(y).round() as i64);
        if x >= 0 && y >= 0 && x <= um(m.bed_w) as i64 && y <= um(m.bed_h) as i64 {
            p.moves.push((x, y, false));
        }
    }
    let mut o = Out(Vec::with_capacity(parts.iter().map(|p| p.moves.len() * 5).sum::<usize>() + 2048), [0x88, 0xA8]);
    // absolute positions, from the controller's own zero
    o.c(&[0xD8, 0x10]).c(&[0xE6, 0x01]);
    o.c(&[0xF0]).c(&[0xF1, 0x02, 0x00]).c(&[0xD8, 0x00]);
    o.xy(&[0xE7, 0x06], 0, 0);
    o.xy(&[0xE7, 0x03], all.x0, all.y0).xy(&[0xE7, 0x07], all.x1, all.y1);
    o.xy(&[0xE7, 0x50], all.x0, all.y0).xy(&[0xE7, 0x51], all.x1, all.y1);
    // once, not an array
    o.c(&[0xE7, 0x04, 0, 1, 0, 1]).c(&[0; 10]).c(&[0xE7, 0x05, 0]);
    for (i, (p, b)) in parts.iter().zip(&boxes).enumerate() {
        let i = i as u8;
        o.c(&[0xC9, 0x04, i]).c(&num5(p.speed));
        for code in [0x31, 0x32, 0x41, 0x42] {
            o.c(&[0xC6, code, i]).c(&power2(p.power));
        }
        o.c(&[0xCA, 0x06, i]).c(&num5(p.color as i64));
        o.c(&[0xCA, 0x41, i, 0]);
        for (lo, hi) in [(0x52, 0x53), (0x61, 0x62)] {
            o.xy(&[0xE7, lo, i], b.x0, b.y0).xy(&[0xE7, hi, i], b.x1, b.y1);
        }
    }
    o.c(&[0xCA, 0x22, parts.len() as u8 - 1]);
    for k in [0x54, 0x55] {
        for axis in [0, 1] {
            o.c(&[0xE7, k, axis]).c(&num5(0));
        }
    }
    o.xy(&[0xF1, 0x03], 0, 0);
    o.c(&[0xEA, 0]).c(&[0xE7, 0x60, 0]);
    o.xy(&[0xE7, 0x13], all.x0, all.y0).xy(&[0xE7, 0x17], all.x1, all.y1);
    o.xy(&[0xE7, 0x23], 0, 0).c(&[0xE7, 0x24, 0]);
    o.c(&[0xE7, 0x08, 0, 1, 0, 1]).c(&[0; 10]);

    for (i, p) in parts.iter().enumerate() {
        let mode = match p.work {
            Work::Cut => 0,
            Work::ScanX => 1,
            Work::ScanY => 3,
        };
        o.c(&[0xCA, 0x01, mode]).c(&[0xCA, 0x02, i as u8]);
        o.c(&[0xCA, 0x01, 0x30]).c(&[0xCA, 0x01, 0x10]).c(&[0xCA, 0x01, if p.air { 0x13 } else { 0x12 }]);
        o.c(&[0xC9, 0x02]).c(&num5(p.speed));
        // laser on / off delays
        o.c(&[0xC6, 0x12]).c(&num5(0)).c(&[0xC6, 0x13]).c(&num5(0));
        for code in [0x01, 0x02, 0x21, 0x22] {
            o.c(&[0xC6, code]).c(&power2(p.power));
        }
        o.c(&[0xCA, 0x03, 0x0F]).c(&[0xCA, 0x10, 0]);
        // each part starts from an absolute position
        let mut from = None;
        for &(x, y, on) in &p.moves {
            o.mv(from, x, y, on);
            from = Some((x, y));
        }
    }
    o.c(&[0xEB]).c(&[0xE7, 0x00]).c(&[0xD7]);
    Ok(o.0)
}

/// The `.rd` file: the commands, scrambled for this laser (its key, `key_of`).
pub fn rd(job: &Job, m: &Machine) -> Result<Vec<u8>, String> {
    let key = crate::ruida::key_of(m).unwrap_or(crate::ruida::MAGICS[0]);
    Ok(commands(job, m)?.into_iter().map(|b| scramble(b, key)).collect())
}

// ------------------------------------------------------------------ reading

/// The commands in a stretch of unscrambled bytes.
pub fn split(data: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    let mut a = 0;
    for i in 1..=data.len() {
        if i == data.len() || data[i] >= 0x80 {
            out.push(&data[a..i]);
            a = i;
        }
    }
    out
}

/// What a job file does, as read back.
#[derive(Debug, Default, Clone)]
pub struct Read {
    pub parts: Vec<ReadPart>,
    /// it ends with the end-of-file command
    pub ended: bool,
    pub absolute: bool,
}

#[derive(Debug, Clone)]
pub struct ReadPart {
    pub mode: u8,
    pub air: bool,
    /// mm/s
    pub speed: f64,
    /// 0..1
    pub power: f64,
    /// machine mm, laser on
    pub moves: Vec<(f64, f64, bool)>,
}

/// Read a job's commands back (not scrambled): the moves and settings of each part.
pub fn read(data: &[u8]) -> Result<Read, String> {
    let mut r = Read::default();
    let (mut x, mut y) = (0i64, 0i64);
    let mut mode = 0;
    for c in split(data) {
        let need = |n: usize| if c.len() == n { Ok(()) } else { Err(format!("command {c:02x?} should be {n} bytes")) };
        let mm = |v: i64| v as f64 / 1000.0;
        match (c[0], c.get(1).copied()) {
            (0xE6, Some(1)) => r.absolute = true,
            (0xCA, Some(1)) => {
                need(3)?;
                match c[2] {
                    k @ 0..=3 => mode = k,
                    k @ (0x12 | 0x13) => {
                        if let Some(p) = r.parts.last_mut() {
                            p.air = k == 0x13;
                        }
                    }
                    _ => {}
                }
            }
            (0xCA, Some(2)) => {
                need(3)?;
                r.parts.push(ReadPart { mode, air: false, speed: 0.0, power: 0.0, moves: Vec::new() });
            }
            (0xC9, Some(2)) => {
                need(7)?;
                if let Some(p) = r.parts.last_mut() {
                    p.speed = mm(read5(&c[2..]));
                }
            }
            (0xC6, Some(2)) => {
                need(4)?;
                if let Some(p) = r.parts.last_mut() {
                    p.power = (((c[2] as u32) << 7) | c[3] as u32) as f64 / 16383.0;
                }
            }
            (b @ (0x88..=0x8B | 0xA8..=0xAB), _) => {
                match b & 3 {
                    0 => {
                        need(11)?;
                        (x, y) = (read5(&c[1..]), read5(&c[6..]));
                    }
                    1 => {
                        need(5)?;
                        (x, y) = (x + read2(&c[1..]), y + read2(&c[3..]));
                    }
                    2 => {
                        need(3)?;
                        x += read2(&c[1..]);
                    }
                    _ => {
                        need(3)?;
                        y += read2(&c[1..]);
                    }
                }
                r.parts.last_mut().ok_or("a move before any part")?.moves.push((mm(x), mm(y), b & 0x20 != 0));
            }
            (0xD7, _) => r.ended = true,
            _ => {}
        }
    }
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::machine::{presets, Controller, Origin};
    use crate::model::Pt;

    fn laser() -> Machine {
        let m = presets().into_iter().find(|m| m.controller == Controller::Ruida).unwrap();
        Machine { bed_w: 900.0, bed_h: 600.0, origin: Origin::RearRight, ..m }
    }
    fn mv(x: f64, y: f64, power: f64, mm_s: f64) -> Mv {
        Mv { x, y, power, feed: mm_s * 60.0, rapid: power < 0.0 }
    }
    fn rapid(x: f64, y: f64) -> Mv {
        Mv { x, y, power: 0.0, feed: 30000.0, rapid: true }
    }
    fn job(sections: Vec<(Layer, Vec<Mv>)>) -> Job {
        Job { sections: sections.into_iter().map(|(layer, moves)| Section { layer, moves: moves.into(), depth: 0.0, repeat: 1 }).collect(), start: Pt::new(900.0, 0.0) }
    }
    fn line() -> Layer {
        Layer { mode: LayerMode::Line, ..Default::default() }
    }

    #[test]
    fn goes_back_when_its_done() {
        use crate::machine::{FinishAt, StartFrom, StartMode};
        let j = job(vec![(line(), vec![rapid(700.0, 100.0), mv(750.0, 100.0, 0.5, 20.0)])]);
        let last = |m: &Machine| *read(&commands(&j, m).unwrap()).unwrap().parts.last().unwrap().moves.last().unwrap();
        let m = laser();
        assert_eq!(last(&m), (150.0, 100.0, true), "placed as on the design: as the laser's own settings say");
        let at = |on| Machine { finish_at: Some(FinishAt { on, x: 20.0, y: 30.0 }), ..m.clone() };
        assert_eq!(last(&at(true)), (20.0, 30.0, false));
        assert_eq!(last(&at(false)), (150.0, 100.0, true));
        let here = StartFrom { mode: StartMode::Current, head_x: 600.0, head_y: 200.0, ..Default::default() };
        let back = Machine { start_from: here, ..at(true) };
        assert_eq!(last(&back), (300.0, 200.0, false), "where the head was, not the finish position");
        // the box the controller checks and frames is still the design's
        let boxed = |m: &Machine| split(&commands(&j, m).unwrap()).into_iter().filter(|c| c[0] == 0xE7).map(<[u8]>::to_vec).collect::<Vec<_>>();
        assert_eq!(boxed(&back), boxed(&m));
    }

    #[test]
    fn numbers_go_there_and_back() {
        for v in [0, 1, -1, 127, 128, 8191, -8192, 900_000, -900_000, i32::MAX as i64, i32::MIN as i64] {
            let b = num5(v);
            assert!(b.iter().all(|x| x & 0x80 == 0));
            assert_eq!(read5(&b), v);
        }
        for v in [0, 1, -1, 8191, -8191, 64, -64] {
            assert_eq!(read2(&rel2(v)), v);
        }
        // as RDWorks writes them: 100 mm/s, 50 %
        assert_eq!(num5(100_000), [0, 0, 6, 13, 32]);
        assert_eq!(power2(1.0), [0x7F, 0x7F]);
    }

    #[test]
    fn a_square_reads_back_at_its_place() {
        let m = laser();
        let sq = vec![rapid(100.0, 100.0), mv(150.0, 100.0, 0.6, 20.0), mv(150.0, 105.0, 0.6, 20.0), mv(100.0, 105.0, 0.6, 20.0), mv(100.0, 100.0, 0.6, 20.0)];
        let r = read(&commands(&job(vec![(line(), sq)]), &m).unwrap()).unwrap();
        assert!(r.ended && r.absolute);
        assert_eq!(r.parts.len(), 1);
        let p = &r.parts[0];
        assert_eq!((p.mode, p.speed), (0, 20.0));
        assert!((p.power - 0.6).abs() < 1e-3);
        // X runs from the right on this laser: 100 mm from the left is 800
        assert_eq!(p.moves, vec![(800.0, 100.0, false), (750.0, 100.0, true), (750.0, 105.0, true), (800.0, 105.0, true), (800.0, 100.0, true)]);
    }

    #[test]
    fn each_speed_and_power_is_a_part_that_starts_laser_off() {
        let m = laser();
        let moves = vec![rapid(10.0, 10.0), mv(20.0, 10.0, 0.5, 20.0), mv(30.0, 10.0, 0.2, 20.0), mv(40.0, 10.0, 0.0, 20.0), mv(50.0, 10.0, 0.2, 20.0)].into();
        let r = read(&commands(&job(vec![(line(), moves)]), &m).unwrap()).unwrap();
        assert_eq!(r.parts.len(), 2);
        assert!(r.parts.iter().all(|p| !p.moves[0].2), "a part starts with the laser off");
        assert_eq!(r.parts[1].moves, vec![(880.0, 10.0, false), (870.0, 10.0, true), (860.0, 10.0, false), (850.0, 10.0, true)]);
    }

    #[test]
    fn rows_scan_and_angles_cut() {
        let m = laser();
        let fill = Layer { mode: LayerMode::Fill, scan_angle: 0.0, ..Default::default() };
        let rows = vec![rapid(10.0, 10.0), mv(60.0, 10.0, 0.5, 300.0), rapid(60.0, 10.1), mv(10.0, 10.1, 0.5, 300.0), rapid(10.0, 10.0), mv(10.0, 60.0, 0.5, 300.0), rapid(10.1, 60.0), mv(10.1, 10.0, 0.5, 300.0)];
        let r = read(&commands(&job(vec![(fill.clone(), rows)]), &m).unwrap()).unwrap();
        assert_eq!(r.parts.iter().map(|p| p.mode).collect::<Vec<_>>(), [1, 3], "a cross-hatch is X rows, then Y rows");
        assert!(r.parts.iter().all(|p| !p.moves[0].2));
        assert_eq!(r.parts.iter().map(|p| p.moves.iter().filter(|m| m.2).count()).collect::<Vec<_>>(), [2, 2], "every row burns once");
        let slanted = Layer { scan_angle: 45.0, ..fill };
        let r = read(&commands(&job(vec![(slanted, vec![rapid(10.0, 10.0), mv(20.0, 20.0, 0.5, 300.0)])]), &m).unwrap()).unwrap();
        assert_eq!(r.parts[0].mode, 0);
    }

    #[test]
    fn refuses_what_it_cannot_do() {
        let m = laser();
        let burn = || vec![rapid(10.0, 10.0), mv(20.0, 10.0, 0.5, 20.0)];
        let gray = Layer { mode: LayerMode::Image, dither: Dither::Grayscale, ..Default::default() };
        assert!(commands(&job(vec![(gray, burn())]), &m).unwrap_err().contains("grayscale"));
        let mut deep = job(vec![(line(), burn())]);
        deep.sections[0].depth = 1.0;
        assert!(commands(&deep, &m).unwrap_err().contains("focus"));
        assert!(commands(&job(vec![(line(), vec![rapid(-5.0, 10.0), mv(20.0, 10.0, 0.5, 20.0)])]), &m).unwrap_err().contains("work area"));
        assert!(commands(&job(vec![]), &m).is_err());
        let many = (0..200).map(|i| mv(i as f64 + 11.0, 10.0, 0.1 + (i % 2) as f64 * 0.1, 20.0));
        assert!(commands(&job(vec![(line(), std::iter::once(rapid(10.0, 10.0)).chain(many).collect())]), &m).unwrap_err().contains("times"));
        assert!(commands(&job(vec![(line(), vec![mv(20.0, 10.0, 0.5, 20.0)])]), &m).unwrap_err().contains("laser on"));
    }

    #[test]
    fn never_writes_a_setting() {
        // DA 01 changes the controller's own settings
        let m = laser();
        let c = commands(&job(vec![(line(), vec![rapid(10.0, 10.0), mv(20.0, 10.0, 0.5, 20.0)])]), &m).unwrap();
        assert!(split(&c).iter().all(|c| c[0] != 0xDA));
        assert!(split(&c).iter().all(|c| c[1..].iter().all(|b| b & 0x80 == 0)));
    }
}
