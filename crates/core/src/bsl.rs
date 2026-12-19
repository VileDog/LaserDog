//! BSL galvo cards ("SEA-LASER", Cypress 04B4:1004; the ComMarker COX): packets and jobs, clean-room
//! from our own USB recording of ComMarker Studio driving the user's COX (2026-12-02; notes in
//! `captures/COX-PROTOCOL-NOTES.md`). The USB transport is in `src-tauri/src/bsl_link.rs`.
//!
//! Packets: `fe ff | length u16 BE | seq | dir (00 out, 01 reply) | body | 00 | check`, check = low
//! byte of body's first two bytes + its last two (all 21,814 recorded packets fit). Commands and job
//! data go out on endpoint 0x02 as records `class | command | length u16 LE | data`; the status
//! channel (0x06) takes `aa <command> <data>` with seq 0x80. A move is `time µs | delay µs | X | Y`:
//! the card moves the mirrors to X, Y (0…65535, center 32768) in `time`, then waits `delay`, so
//! speed is sent as time. On a CO2 laser, frequency and power are pulse period and on-time in 48 MHz ticks; fiber
//! and MOPA sources take them in records of their own (`FiberSet`).

use crate::machine::{GalvoSettings, LaserKind, Machine};
use crate::plan::Job;

/// The card's clock, ticks per µs (Cypress FX2, 48 MHz).
pub const TICKS_PER_US: f64 = 48.0;
/// Field units per mm for a 140 mm work area (the only measurement so far: a 20 mm square spanned ~8470 units on
/// the user's COX). Other work areas scale from it (`k = this × 140 ÷ work width`).
pub const UNITS_PER_MM_140: f64 = 423.5;
/// Studio cuts marks into pieces of at most this many µs (2 mm at 1000 mm/s).
pub const PIECE_US: f64 = 2000.0;
/// The field center.
pub const CENTRE: u32 = 32768;

/// A packet with the card's framing around `body`.
pub fn packet(seq: u8, body: &[u8]) -> Vec<u8> {
    let len = body.len() + 8;
    let mut p = Vec::with_capacity(len);
    p.extend_from_slice(&[0xfe, 0xff]);
    p.extend_from_slice(&(len as u16).to_be_bytes());
    p.push(seq);
    p.push(0);
    p.extend_from_slice(body);
    p.push(0);
    p.push(check(body));
    p
}

/// The check byte: first two plus last two bytes of the body.
pub fn check(body: &[u8]) -> u8 {
    let n = body.len();
    let pick = |i: usize| *body.get(i).unwrap_or(&0) as u32;
    let s = if n >= 4 { pick(0) + pick(1) + pick(n - 2) + pick(n - 1) } else { body.iter().map(|&b| b as u32).sum() };
    (s & 0xff) as u8
}

/// A status-channel packet: `aa <command> <data>`, padded to 12 bytes, seq 0x80.
pub fn status_cmd(command: u8, data: &[u8]) -> Vec<u8> {
    let mut body = vec![0xaa, command];
    body.extend_from_slice(data);
    if body.len() < 12 {
        body.resize(12, 0);
    }
    packet(0x80, &body)
}

/// The status poll (sent ~10×/s idle, faster while working).
pub fn status_poll() -> Vec<u8> {
    status_cmd(0x05, &[])
}

/// What a status reply says. `state`: 1 idle, 3 ready, 4 running (recorded); `done`: the job's
/// moves have all run (the flag goes back to 1 at the end); `free`: room left in the card's buffer.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Status {
    pub state: u8,
    pub done: bool,
    pub free: u16,
}

/// Read a reply to `status_poll` (`fe ff 00 14 80 01 aa 05 …`).
pub fn parse_status(reply: &[u8]) -> Option<Status> {
    let d = reply.get(6..22)?;
    if reply[0..2] != [0xfe, 0xff] || d[0] != 0xaa || d[1] != 0x05 {
        return None;
    }
    Some(Status { state: d[4], done: d[12] == 1, free: u16::from_be_bytes([d[14], d[15]]) })
}

/// A command record.
pub fn record(class: u8, command: u8, data: &[u8]) -> Vec<u8> {
    let mut r = vec![class, command];
    r.extend_from_slice(&((data.len() + 4) as u16).to_le_bytes());
    r.extend_from_slice(data);
    r
}

fn u24(v: u32) -> [u8; 3] {
    let b = v.min(0xff_ffff).to_be_bytes();
    [b[1], b[2], b[3]]
}

/// A jump (laser off, 0x41) or mark (laser on, 0x45) to `x`, `y` taking `time_us`, then waiting `delay_us`.
pub fn move_rec(mark: bool, time_us: u32, delay_us: u32, x: u32, y: u32) -> Vec<u8> {
    let mut d = Vec::with_capacity(14);
    d.extend_from_slice(&(time_us.clamp(1, 0xffff) as u16).to_be_bytes());
    d.extend_from_slice(&(delay_us.min(0xffff) as u16).to_be_bytes());
    d.extend_from_slice(&u24(x));
    d.extend_from_slice(&u24(y));
    d.extend_from_slice(&[0; 4]);
    record(2, if mark { 0x45 } else { 0x41 }, &d)
}

/// The laser settings record (0x18): pulse period and on-time in 48 MHz ticks.
pub fn laser_rec(period_ticks: u32, on_ticks: u32) -> Vec<u8> {
    let mut d = vec![0u8; 26];
    d[0] = 1;
    d[4..6].copy_from_slice(&(period_ticks.min(0xffff) as u16).to_be_bytes());
    d[12..14].copy_from_slice(&(on_ticks.min(0xffff) as u16).to_be_bytes());
    record(2, 0x18, &d)
}

/// Period and on-time ticks for a frequency (kHz) and power (0…1). ComMarker Studio sent 10 % as 15 %
/// of the period and 20 % as 20 % (2026-12-02): read as 10 % + power / 2, so 100 % = 60 % (the
/// value its frame carries). Two points only: confirm with another recording. UV sources on BSL cards use it too, not
/// yet checked against their manufacturers' software (the user's choice, 2026-12-17).
pub fn pulse(freq_khz: f64, power: f64) -> (u32, u32) {
    let period = (TICKS_PER_US * 1000.0 / freq_khz.max(0.1)).round().max(1.0);
    let duty = if power <= 0.0 { 0.0 } else { 0.10 + 0.5 * power.clamp(0.0, 1.0) };
    (period as u32, (period * duty).round() as u32)
}

/// What a fiber or MOPA source is set to. These sources don't use the pulse on-time of `laser_rec`: power is a level
/// of its own. The record layouts are from a USB recording of a Gweike G2 (fiber, 2026-12-18) and, for MOPA, facts read
/// from schmnr/beambench (Gweike G3); mirecta/sealaser-galvo (G2) agrees with both. Works on a G2; MOPA not yet tried.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FiberSet {
    /// the pulse period, 48 MHz ticks
    pub period: u16,
    /// power, 0 (off) to 65535 (full)
    pub level: u16,
    /// MOPA: the pulse width, ns
    pub pulse_ns: Option<u16>,
}

impl FiberSet {
    pub fn new(freq_khz: f64, power: f64, pulse_ns: Option<f64>) -> FiberSet {
        FiberSet {
            period: (TICKS_PER_US * 1000.0 / freq_khz.max(0.1)).round().clamp(1.0, 65535.0) as u16,
            level: (power.clamp(0.0, 1.0) * 65535.0 + 1e-6) as u16,
            pulse_ns: pulse_ns.map(|ns| ns.round().clamp(1.0, 65535.0) as u16),
        }
    }

    /// Its records: frequency, power, then the settings a fiber source doesn't use, at 0. `width` is the pulse width
    /// the source has now: a new one is set with the source off, then it's switched on again.
    fn records(&self, width: &mut Option<u16>) -> Vec<Vec<u8>> {
        let [hi, lo] = self.period.to_be_bytes();
        let [level, fine] = self.level.to_be_bytes();
        // a MOPA source was recorded with the first byte only
        let fine = if self.pulse_ns.is_some() { 0 } else { fine };
        let mut v = vec![
            record(2, 0x13, &[hi, lo, 0, hi, lo, 0, 0, 0]),
            record(2, 0x14, &[level, fine, 1, 0, 0, 0x14]),
            record(2, 0x18, &[0; 26]),
            record(2, 0x1a, &[0; 16]),
        ];
        if let Some(ns) = self.pulse_ns.filter(|&ns| *width != Some(ns)) {
            let [hi, lo] = ns.to_be_bytes();
            v.extend([source_off(), record(2, 0x16, &[0xa5, 0x01, hi, lo]), source_on(true)]);
            *width = Some(ns);
        }
        v
    }
}

/// Whether the source takes `FiberSet`'s records, not `laser_rec`'s pulse.
fn is_fiber(m: &Machine) -> bool {
    matches!(m.kind, LaserKind::Fiber | LaserKind::Mopa)
}

/// The source on for a job: 1, then for a fiber or MOPA source its warm-up, 8000 µs (as recorded on both).
fn source_on(fiber: bool) -> Vec<u8> {
    record(2, 0x10, if fiber { &[1, 0, 0x1f, 0x40] } else { &[1, 0, 0, 0] })
}

fn source_off() -> Vec<u8> {
    record(2, 0x10, &[0; 4])
}

/// Where to aim the red pointer so it shows design point `p` (mm): its scale about the field's middle, then its
/// offset (mm; Y up, like the galvo offset and EZCAD's REDLIGHTOFFSETY). The pointer's mirror path differs a little
/// from the beam's; at 0 / 1 this changes nothing (lasers that frame with the beam itself).
pub fn red_dot(m: &Machine, p: (f64, f64)) -> (f64, f64) {
    let g = &m.galvo;
    let s = |v: f64| if v > 0.0 { v } else { 1.0 };
    let (cx, cy) = (m.bed_w / 2.0, m.bed_h / 2.0);
    (cx + (p.0 - cx) * s(g.red_dot_scale_x) + g.red_dot_offset_x, cy + (p.1 - cy) * s(g.red_dot_scale_y) - g.red_dot_offset_y)
}

/// Turns design mm (0…bed, top-left) into field units for a galvo laser.
pub struct Field {
    w: f64,
    h: f64,
    k: f64,
    g: GalvoSettings,
}

impl Field {
    pub fn new(m: &Machine) -> Field {
        // lens A is 140 mm; a bigger lens spreads the same units over more mm
        let k = UNITS_PER_MM_140 * 140.0 / m.bed_w.max(1.0);
        Field { w: m.bed_w, h: m.bed_h, k, g: m.galvo.clone() }
    }

    /// The same mapping for another card, with its own units per mm (JCZ: 65536 over the lens).
    pub fn with_units_per_mm(m: &Machine, k: f64) -> Field {
        Field { w: m.bed_w, h: m.bed_h, k, g: m.galvo.clone() }
    }

    /// Field units (first, second) for design point x, y (mm).
    pub fn units(&self, x: f64, y: f64) -> (u32, u32) {
        let (u, v) = self.units_f(x, y);
        let r = |t: f64| t.round().clamp(0.0, 65535.0) as u32;
        (r(u), r(v))
    }

    /// The same, not rounded or held to the card's range (for making a correction table).
    pub fn units_f(&self, x: f64, y: f64) -> (f64, f64) {
        let g = &self.g;
        let (a, s) = (g.angle.to_radians().cos(), g.angle.to_radians().sin());
        // PiLight's field calibration first (it was measured with the settings below in place)
        let (cx, cy) = match &g.correction {
            Some(c) => c.apply(x - self.w / 2.0, y - self.h / 2.0),
            None => (x - self.w / 2.0, y - self.h / 2.0),
        };
        let (dx, dy) = (cx + g.offset_x, -cy + g.offset_y);
        let (u, v) = (dx * a - dy * s, dx * s + dy * a);
        // galvo 1 drives X unless "galvo 2 is X"
        let (g1, g2) = if g.galvo2_is_x { (v, u) } else { (u, v) };
        let f = |val: f64, ax: &crate::machine::GalvoAxis| {
            let val = if ax.reverse { -val } else { val };
            CENTRE as f64 + val * self.k * ax.scale / 100.0
        };
        (f(g1, &g.galvo1), f(g2, &g.galvo2))
    }

    pub fn units_per_mm(&self) -> f64 {
        self.k
    }
}

/// The record lists for one job, in the order Studio sent them: start, moves, end. The end
/// records are sent once the card says the moves are done.
pub struct JobRecords {
    pub start: Vec<Vec<u8>>,
    pub moves: Vec<Vec<u8>>,
    /// total time of the moves, µs (for pacing and progress)
    pub moves_us: Vec<u32>,
    pub end: Vec<Vec<u8>>,
}

/// The laser-on delay, µs.
fn on_delay_rec(us: f64) -> Vec<u8> {
    let [hi, lo] = (us.round().clamp(0.0, 65535.0) as u16).to_be_bytes();
    record(2, 0x08, &[0, 0, hi, lo])
}

/// Sets one of the card's outputs (0…31) and leaves the others alone: a mask, then the levels, both little-endian.
/// In lasers with two sources one output picks the source. The layout is from the Mecpow X1's own software, read
/// 2026-12-18; its status-channel twin (`aa 22`) has the same mask and levels, as recorded on a Gweike G3 by
/// schmnr/beambench. Tried with PiLight on an X1: blue, and its fan on output 3.
fn output_rec(output: i32, high: bool) -> Option<Vec<u8>> {
    let mask = 1u32.checked_shl(u32::try_from(output).ok()?)?;
    let level = if high { mask } else { 0 };
    Some(record(2, 0x28, &[mask.to_le_bytes(), level.to_le_bytes()].concat()))
}

/// Whether a layer burns with the infrared source, on a laser whose card picks between two.
fn infrared(l: &crate::model::Layer, m: &Machine) -> bool {
    (0..32).contains(&m.galvo.source_output) && l.laser_source.eq_ignore_ascii_case("ir")
}

/// The field for one of the two sources: the infrared one has its own scales.
fn source_field(m: &Machine, ir: bool) -> Field {
    let mut f = Field::new(m);
    if ir {
        for (axis, scale) in [(&mut f.g.galvo1, m.galvo.ir_scale1), (&mut f.g.galvo2, m.galvo.ir_scale2)] {
            if scale > 0.0 {
                axis.scale = scale;
            }
        }
    }
    f
}

/// A list's pause, in half µs: 100 ms for a fiber source to come on, as recorded on the G2.
fn warm_up() -> Vec<u8> {
    record(0x0a, 0, &200_000u32.to_be_bytes())
}

/// The records before a job's settings, or (no machine) a frame's. `ir`: the first layer's source is the infrared one.
fn job_start(job: Option<&Machine>, ir: bool) -> Vec<Vec<u8>> {
    let mut v = vec![
        record(2, 0x12, &[job.is_none() as u8, 0]),
        record(2, 0x21, &[0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]),
        record(2, 0x1b, &[0; 8]),
    ];
    if let Some(m) = job {
        // which source fires, picked before it's switched on
        v.extend(output_rec(m.galvo.source_output, m.galvo.source_high != ir));
        v.extend(output_rec(m.galvo.job_output, true));
        v.push(source_on(is_fiber(m)));
        v.push(move_rec(false, 1, 100, CENTRE, CENTRE));
    }
    // the laser-on delay is known from the fiber and MOPA recordings only
    v.push(on_delay_rec(job.filter(|m| is_fiber(m)).map_or(0.0, |m| m.galvo.laser_on_delay)));
    v
}

/// Build a job: one laser setting per section (its layer's frequency and highest power), lines cut
/// into ≤ 2 ms pieces, jumps at the galvo jump speed, the galvo delays at corners and line ends.
/// Pictures with gray levels burn at one power per layer for now.
pub fn encode_job(job: &Job, m: &Machine) -> JobRecords {
    let (mut moves, mut times) = (Vec::new(), Vec::new());
    job_moves(job, m, &mut |r, us| {
        moves.push(r);
        times.push(us);
        true
    });
    JobRecords { start: before_moves(job, m), moves, moves_us: times, end: after_moves(m) }
}

/// The same job in packet bodies of at most `max_body` bytes, each with the µs of moves it carries, made as they're
/// taken; `out` says whether to go on.
pub fn job_bodies(job: &Job, m: &Machine, max_body: usize, out: &mut dyn FnMut(Vec<u8>, u64) -> bool) {
    let mut go = true;
    let mut body: Vec<u8> = Vec::new();
    let mut us = 0u64;
    let mut take = |r: &[u8], t: u32, go: &mut bool| {
        // an empty record closes the body: the start, the moves and the end each begin a packet
        if !body.is_empty() && (r.is_empty() || body.len() + r.len() > max_body) {
            *go = *go && out(std::mem::take(&mut body), std::mem::take(&mut us));
        }
        body.extend_from_slice(r);
        us += t as u64;
    };
    before_moves(job, m).iter().for_each(|r| take(r, 0, &mut go));
    take(&[], 0, &mut go);
    job_moves(job, m, &mut |r, us| {
        take(&r, us, &mut go);
        go
    });
    take(&[], 0, &mut go);
    after_moves(m).iter().for_each(|r| take(r, 0, &mut go));
    take(&[], 0, &mut go);
}

/// A section's frequency (kHz) and highest power (0…1); none when nothing in it burns.
fn section_laser(s: &crate::plan::Section, m: &Machine) -> Option<(f64, f64)> {
    let g = &m.galvo;
    let power = s.moves.max_power();
    let freq = s.layer.frequency_khz.clamp(g.min_freq_khz.max(0.1), g.max_freq_khz.max(g.min_freq_khz).max(0.1));
    (power > 0.0).then_some((freq, power))
}

/// The records that set the laser for a section, for its source; none when nothing in it burns. `width`: the MOPA
/// pulse width set so far in this job.
fn section_set(s: &crate::plan::Section, m: &Machine, width: &mut Option<u16>) -> Option<Vec<Vec<u8>>> {
    let (freq, power) = section_laser(s, m)?;
    Some(if is_fiber(m) {
        let ns = (m.kind == LaserKind::Mopa).then_some(s.layer.pulse_ns);
        FiberSet::new(freq, power, ns).records(width)
    } else {
        let (period, on) = pulse(freq, power);
        vec![laser_rec(period, on)]
    })
}

fn before_moves(job: &Job, m: &Machine) -> Vec<Vec<u8>> {
    let ir = job.sections.iter().find(|s| section_laser(s, m).is_some()).is_some_and(|s| infrared(&s.layer, m));
    let mut start = job_start(Some(m), ir);
    let first = job.sections.iter().find_map(|s| section_set(s, m, &mut None));
    if is_fiber(m) {
        start.extend(first.unwrap_or_else(|| FiberSet::new(20.0, 0.0, None).records(&mut None)));
        start.push(warm_up());
    } else {
        start.extend(first.unwrap_or_else(|| vec![laser_rec(pulse(20.0, 0.0).0, 0)]));
        start.push(record(2, 0x1a, &[0; 16]));
    }
    start
}

/// What ends a job, and a Stop: the end of its moves, back to the center, the source off.
pub fn after_moves(m: &Machine) -> Vec<Vec<u8>> {
    let mut v = vec![
        record(0x0a, 0, &[0, 0, 0, 0x64]),
        record(2, 0x05, &[]),
        move_rec(false, 5000, 200, CENTRE, CENTRE),
        source_off(),
    ];
    v.extend(output_rec(m.galvo.job_output, false));
    v.push(record(0x0a, 0, &[0, 0, 0, 2]));
    v
}

/// Each record of the job's moves with its µs; `out` says whether to go on.
fn job_moves(job: &Job, m: &Machine, out: &mut dyn FnMut(Vec<u8>, u32) -> bool) {
    let mut f = Field::new(m);
    let mut ir = false;
    let g = &m.galvo;
    let mut at = (job.start.x, job.start.y);
    // the header parks the beam at the card's own center, which isn't the design's where the field has an offset (or
    // the job starts from another point), so the first move always goes out, timed from there
    let mut parked = true;
    let mut first = true;
    let mut width = None;
    // the laser-on delay set so far (fiber and MOPA)
    let mut on_delay = m.galvo.laser_on_delay;
    let push = |f: &Field, mark: bool, t: f64, delay: f64, p: (f64, f64), out: &mut dyn FnMut(Vec<u8>, u32) -> bool| {
        let (x, y) = f.units(p.0, p.1);
        let t = t.round().clamp(1.0, 65535.0) as u32;
        out(move_rec(mark, t, delay.round().max(0.0) as u32, x, y), t + delay.round().max(0.0) as u32)
    };
    for s in &job.sections {
        let Some(set) = section_set(s, m, &mut width) else { continue };
        // the other source: off, switch, on, its settings, its warm-up, then back to the same point in its own field
        let switch = infrared(&s.layer, m) != ir;
        if switch {
            ir = !ir;
            f = source_field(m, ir);
        }
        // the first section's goes before the moves (`before_moves`)
        if !std::mem::take(&mut first) {
            let mut all = Vec::new();
            if switch {
                all.push(source_off());
                all.extend(output_rec(m.galvo.source_output, m.galvo.source_high != ir));
                all.push(source_on(is_fiber(m)));
            }
            all.extend(set);
            if !all.into_iter().all(|r| out(r, 0)) {
                return;
            }
            if switch && !(out(warm_up(), 100_000) && push(&f, false, 1000.0, g.max_jump_delay, at, out)) {
                return;
            }
        }
        // a layer with its own delays (the delay test)
        let g = &g.for_layer(&s.layer);
        if is_fiber(m) && g.laser_on_delay != on_delay {
            on_delay = g.laser_on_delay;
            if !out(on_delay_rec(on_delay), 0) {
                return;
            }
        }
        let mut moves = s.moves.iter().peekable();
        while let Some(mv) = moves.next() {
            let to = (mv.x, mv.y);
            let mut d = ((to.0 - at.0).powi(2) + (to.1 - at.1).powi(2)).sqrt();
            let burning = !mv.rapid && mv.power > 0.0;
            if parked && !burning {
                let (x, y) = f.units(to.0, to.1);
                d = (x as f64 - CENTRE as f64).hypot(y as f64 - CENTRE as f64) / f.units_per_mm();
            } else if d < 1e-6 {
                continue;
            }
            parked = false;
            if !burning {
                let t = d / g.jump_speed.max(1.0) * 1e6;
                let delay = if d > g.jump_distance_limit { g.max_jump_delay } else { g.min_jump_delay };
                if !push(&f, false, t, delay, to, out) {
                    return;
                }
            } else {
                let speed = (mv.feed / 60.0).max(0.1);
                let total = d / speed * 1e6;
                let pieces = (total / PIECE_US).ceil().max(1.0) as usize;
                // the delay after this line: a corner if the next move burns on, else the line's end
                let next_burns = moves.peek().is_some_and(|nx| !nx.rapid && nx.power > 0.0);
                let end_delay = if next_burns { g.polygon_delay } else { g.laser_off_delay };
                for k in 1..=pieces {
                    let r = k as f64 / pieces as f64;
                    let p = (at.0 + (to.0 - at.0) * r, at.1 + (to.1 - at.1) * r);
                    if !push(&f, true, total / pieces as f64, if k == pieces { end_delay } else { 0.0 }, p, out) {
                        return;
                    }
                }
            }
            at = to;
        }
    }
}

/// A frame: the closed path traced with jumps (laser off) at the frame speed, `loops` times.
pub fn encode_frame(path: &[(f64, f64)], m: &Machine, loops: usize) -> JobRecords {
    let f = Field::new(m);
    // the frame is the red pointer: aimed by its own offset and scale
    let red = |x: f64, y: f64| {
        let (x, y) = red_dot(m, (x, y));
        f.units(x, y)
    };
    let g = &m.galvo;
    let mut moves = Vec::new();
    let mut times = Vec::new();
    if path.len() >= 2 {
        for _ in 0..loops.max(1) {
            for w in path.windows(2) {
                let d = ((w[1].0 - w[0].0).powi(2) + (w[1].1 - w[0].1).powi(2)).sqrt();
                let total = d / g.frame_speed.max(1.0) * 1e6;
                let pieces = (total / 667.0).ceil().max(1.0) as usize;
                for k in 1..=pieces {
                    let r = k as f64 / pieces as f64;
                    let (x, y) = red(w[0].0 + (w[1].0 - w[0].0) * r, w[0].1 + (w[1].1 - w[0].1) * r);
                    let delay = if k == pieces { g.polygon_delay } else { 0.0 } as u32;
                    let t = (total / pieces as f64).round().max(1.0) as u32;
                    moves.push(move_rec(false, t, delay, x, y));
                    times.push(t + delay);
                }
            }
        }
    }
    let mut start = job_start(None, false);
    // the frame's laser setting as Studio sent it (the laser stays off: jumps only)
    start.push(laser_rec(4800, 2880));
    start.push(record(2, 0x1a, &[0; 16]));
    // to the start of the path before tracing
    if let Some(&(x0, y0)) = path.first() {
        let (x, y) = red(x0, y0);
        start.push(move_rec(false, 1000, 100, x, y));
    }
    let end = vec![record(0x0a, 0, &[0, 0, 0, 0x64]), record(2, 0x05, &[]), move_rec(false, 5000, 200, CENTRE, CENTRE)];
    JobRecords { start, moves, moves_us: times, end }
}

/// Body bytes per packet (Studio's packets were up to 506 bytes in all).
pub const MAX_BODY: usize = 498;

/// Pack records into packets of at most `max_body` bytes (Studio's were ≤ 506 bytes in all),
/// numbering them from `seq` (1…127, wrapping).
pub fn pack(records: &[Vec<u8>], seq: &mut u8, max_body: usize) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut body = Vec::new();
    for r in records {
        if !body.is_empty() && body.len() + r.len() > max_body {
            out.push(packet(next_seq(seq), &body));
            body.clear();
        }
        body.extend_from_slice(r);
    }
    if !body.is_empty() {
        out.push(packet(next_seq(seq), &body));
    }
    out
}

fn next_seq(seq: &mut u8) -> u8 {
    *seq = if *seq >= 0x7f { 1 } else { *seq + 1 };
    *seq
}

/// The status-channel commands Studio sent around a job (before, then after it finished).
/// `n` is Studio's running counter in its `aa c0` messages (the laser's screen, it seems).
pub fn before_job(n: u8) -> Vec<Vec<u8>> {
    vec![
        status_cmd(0xc0, &[0x0c, n, 0xa5, 0x5a, 0x05, 0x82, 0x05, 0xc2, 0x00, 0x01]),
        status_cmd(0xca, &[0, 0, 0, 0, 0, 0, 0x09, 0x60, 0, 0, 0x01, 0xe0, 0, 0, 0x01, 0xe0, 0, 0, 0x09, 0x60]),
        status_cmd(0x10, &[0, 1]),
        status_cmd(0x10, &[0, 3]),
        status_cmd(0x24, &[0, 0, 0, 0, 0x03, 0xe8]),
    ]
}

pub fn after_job(n: u8) -> Vec<Vec<u8>> {
    vec![
        status_cmd(0x2c, &[]),
        status_cmd(0x10, &[0, 1]),
        status_cmd(0xc0, &[0x0a, n, 0xa5, 0x5a, 0x03, 0x80, 0x02, 0x0a, 0x00, 0x00]),
        status_cmd(0xc0, &[0x0c, n.wrapping_add(1), 0xa5, 0x5a, 0x05, 0x82, 0x05, 0xc2, 0x00, 0x00]),
    ]
}

/// Studio's first messages after opening the card (status channel), then a jump to the center.
pub fn hello() -> Vec<Vec<u8>> {
    vec![status_cmd(0x10, &[0, 1]), status_cmd(0x34, &[]), status_cmd(0x10, &[0, 3]), status_cmd(0x10, &[0, 1]), status_cmd(0x2e, &[1])]
}

pub fn hello_jump() -> Vec<u8> {
    record(2, 0x41, &[0x27, 0x10, 0x00, 0x64, 0x00, 0x80, 0x00, 0x00, 0x80, 0x00, 0, 0, 0, 0])
}

// ------------------------------------------------------------------ auto focus (the COX)
//
// From the recording (2026-12-02, one Focus press): the head's distance sensor is a Modbus device the
// card relays to over the status channel (`aa c1 0c <n> <request>`, then `aa c1 04 <n>` fetches the
// answer). It read 225.600 mm; Studio sent one head move of 12,480 steps (15.6 mm: 800 steps/mm) and a
// 2000 wait, then read 210.000 mm and stopped. So the target is 210.0 mm and a positive move brings
// the head closer. A move away was never recorded, so PiLight only moves closer.

/// The distance Studio focused at (sensor reading, mm) on the 140 mm lens.
pub const FOCUS_TARGET_MM: f64 = 210.0;
/// Head motor steps per mm.
pub const Z_STEPS_PER_MM: f64 = 800.0;
/// Close enough, mm.
pub const FOCUS_TOLERANCE_MM: f64 = 0.2;
/// The longest move PiLight makes in one go, mm (the recorded one was 15.6).
pub const FOCUS_MAX_MOVE_MM: f64 = 60.0;

/// The sensor request Studio relayed: Modbus RTU, unit 1, read 2 input registers from 0.
const SENSOR_READ: [u8; 8] = [0x01, 0x04, 0x00, 0x00, 0x00, 0x02, 0x71, 0xcb];

/// Ask the distance sensor for a reading (`n`: Studio's running counter).
pub fn sensor_request(n: u8) -> Vec<u8> {
    let mut d = vec![0x0c, n];
    d.extend_from_slice(&SENSOR_READ);
    status_cmd(0xc1, &d)
}

/// Fetch the sensor's answer.
pub fn sensor_fetch(n: u8) -> Vec<u8> {
    status_cmd(0xc1, &[0x04, n])
}

/// Modbus CRC-16 (poly 0xA001, init 0xFFFF), sent low byte first.
pub fn modbus_crc(data: &[u8]) -> u16 {
    let mut crc: u16 = 0xffff;
    for &b in data {
        crc ^= b as u16;
        for _ in 0..8 {
            crc = if crc & 1 != 0 { (crc >> 1) ^ 0xa001 } else { crc >> 1 };
        }
    }
    crc
}

/// The distance in a fetched answer (`… aa c1 09 00 01 04 04 <value u32 BE µm> <crc> …`), mm.
pub fn parse_distance(reply: &[u8]) -> Option<f64> {
    let i = reply.windows(3).position(|w| w == [0x01, 0x04, 0x04])?;
    let frame = reply.get(i..i + 9)?;
    let crc = modbus_crc(&frame[..7]);
    if frame[7..9] != crc.to_le_bytes() {
        return None;
    }
    Some(u32::from_be_bytes([frame[3], frame[4], frame[5], frame[6]]) as f64 / 1000.0)
}

/// Move the head `mm` closer to the material (positive only: see above), then the 2000 wait Studio sent.
pub fn z_closer(mm: f64) -> Vec<u8> {
    z_down((mm.clamp(0.0, FOCUS_MAX_MOVE_MM) * Z_STEPS_PER_MM).round() as u16)
}

/// The same move in motor steps.
pub fn z_down(steps: u16) -> Vec<u8> {
    let mut d = vec![0u8; 24];
    d[8..10].copy_from_slice(&steps.to_be_bytes());
    // the rest as recorded: 07 d0, 27 10, ff 00 00 19 00 ff, 12 c0, 14 00
    d[10..24].copy_from_slice(&[0x07, 0xd0, 0x27, 0x10, 0xff, 0x00, 0x00, 0x19, 0x00, 0xff, 0x12, 0xc0, 0x14, 0x00]);
    [record(3, 0xa0, &d), record(0x0a, 0, &[0, 0, 0x07, 0xd0])].concat()
}

// ------------------------------------------------------------------ the rotary (any laser on this card)

/// The card's motor record (`03 a0`), as Studio sent it for Auto focus's Z move, aimed at the rotary: its data is
/// the direction (byte 0: 01 clockwise seen from the motor shaft's end, 00 counterclockwise; byte 1 changes
/// nothing), the rotary's steps (bytes 2–5, big-endian), Z's steps (6–9) and the speed values Studio sent. Found
/// 2026-12-09 on the user's ComMarker COX with a stepper on the rotary port, the user watching: 01 00 / 00 00
/// alternated went back and forth; 3200 steps = one turn of a 1/16-step motor, done in 0.6 s, the status's done flag
/// back to 1 when it stops. The count has no sign: a negative number (or bit 31) is read as a huge count and turns
/// on and on (a move of 0 steps stops it). Sent after `status_cmd(0x10, [0, 1])` and `[0, 3]`, as before the Z move.
/// Positive steps turn clockwise.
///
/// The speed bytes, timed on the same card (one turn each): 10–11 the start speed, steps/s (Studio's Z: 2000);
/// 12–13 the top speed, steps/s (10000; at 3000 a turn took 1.2 s, not 0.6 s); 14 the acceleration time (255, the
/// longest: any lower turned faster). Studio's Z values were too harsh for a rotary (the user), so a turn runs up to
/// `rotary_top` (a full turn of the roller / chuck in about 2.5 s, the user's choice) with the gentlest acceleration,
/// starting at `rotary_start`. Bytes 15–23 as Studio sent them (changing 15–19, 20–21, 22–23 changed nothing seen).
pub fn rotary_turn(steps: i64, steps_per_rotation: f64) -> Vec<u8> {
    let mut d = vec![0u8; 24];
    d[0] = (steps > 0) as u8;
    let n = steps.unsigned_abs().min(u32::MAX as u64) as u32;
    d[2..6].copy_from_slice(&n.to_be_bytes());
    d[10..24].copy_from_slice(&[0x07, 0xd0, 0x27, 0x10, 0xff, 0x00, 0x00, 0x19, 0x00, 0xff, 0x12, 0xc0, 0x14, 0x00]);
    let top = rotary_top(steps_per_rotation);
    d[10..12].copy_from_slice(&rotary_start(top).to_be_bytes());
    d[12..14].copy_from_slice(&top.to_be_bytes());
    [record(3, 0xa0, &d), record(0x0a, 0, &[0, 0, 0x07, 0xd0])].concat()
}

/// The rotary's top speed, steps a second, for one turn in about 2.5 s: timed on the COX's card, a 3200-step turn up
/// to 2370 steps/s from 500 took 1.5 s with its acceleration (÷ 1.35), and 1.5 s was still a bit fast (the user,
/// 2026-12-11), so ÷ 2.25 for 2.5 s.
pub fn rotary_top(steps_per_rotation: f64) -> u16 {
    (steps_per_rotation / 2.25).round().clamp(100.0, 10000.0) as u16
}
/// The speed a turn starts at, steps a second: a quarter of the top speed, at most 300 (it was 500, LightBurn's
/// rotary default, or half the top; the user, 2026-12-11: the turn still jolted, and the card's acceleration is
/// already at its gentlest, 255), so the motor eases in.
pub fn rotary_start(top: u16) -> u16 {
    300.min(top / 4).max(1)
}

/// The status commands sent before a motor record.
pub fn before_motor() -> [Vec<u8>; 2] {
    [status_cmd(0x10, &[0, 1]), status_cmd(0x10, &[0, 3])]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(s: &str) -> Vec<u8> {
        s.split_whitespace().map(|b| u8::from_str_radix(b, 16).unwrap()).collect()
    }

    #[test]
    fn packets_match_the_recording() {
        // command packets from the COX recording (2026-12-02), rebuilt byte for byte
        let jump = record(2, 0x41, &hex("27 10 00 64 00 80 00 00 80 00 00 00 00 00"));
        assert_eq!(packet(1, &jump), hex("fe ff 00 1a 01 00 02 41 12 00 27 10 00 64 00 80 00 00 80 00 00 00 00 00 00 43"));
        assert_eq!(jump, hello_jump());
        let tail = [record(0x0a, 0, &[0, 0, 0, 2]), record(0, 0, &[])].concat();
        assert_eq!(packet(4, &tail), hex("fe ff 00 14 04 00 0a 00 08 00 00 00 00 02 00 00 04 00 00 0e"));
        let start = [record(2, 0x12, &[0, 0]), record(2, 0x21, &hex("ff ff ff ff 00 00 00 00")), record(2, 0x1b, &[0; 8])].concat();
        assert_eq!(packet(0x0f, &start)[..], hex("fe ff 00 26 0f 00 02 12 06 00 00 00 02 21 0c 00 ff ff ff ff 00 00 00 00 02 1b 0c 00 00 00 00 00 00 00 00 00 00 14")[..]);
        // status channel
        assert_eq!(status_poll(), hex("fe ff 00 14 80 00 aa 05 00 00 00 00 00 00 00 00 00 00 00 af"));
        assert_eq!(before_job(0x0d)[0], hex("fe ff 00 14 80 00 aa c0 0c 0d a5 5a 05 82 05 c2 00 01 00 6b"));
        assert_eq!(before_job(0)[1], hex("fe ff 00 1e 80 00 aa ca 00 00 00 00 00 00 09 60 00 00 01 e0 00 00 01 e0 00 00 09 60 00 dd"));
        assert_eq!(before_job(0)[4], hex("fe ff 00 14 80 00 aa 24 00 00 00 00 03 e8 00 00 00 00 00 ce"));
    }

    #[test]
    fn moves_and_settings_match_the_recording() {
        assert_eq!(move_rec(true, 2000, 0, 0xa988, 0x6492), hex("02 45 12 00 07 d0 00 00 00 a9 88 00 64 92 00 00 00 00"));
        assert_eq!(move_rec(false, 5000, 200, CENTRE, CENTRE), hex("02 41 12 00 13 88 00 c8 00 80 00 00 80 00 00 00 00 00"));
        // burn 1: 20 kHz, 10 % → 2400 / 360; burn 2: 30 kHz, 20 % → 1600 / 320
        assert_eq!(pulse(20.0, 0.10), (2400, 360));
        assert_eq!(pulse(30.0, 0.20), (1600, 320));
        assert_eq!(laser_rec(2400, 360), hex("02 18 1e 00 01 00 00 00 09 60 00 00 00 00 00 00 01 68 00 00 00 00 00 00 00 00 00 00 00 00"));
    }

    #[test]
    fn focus_messages_match_the_recording() {
        assert_eq!(sensor_request(0x0a), hex("fe ff 00 14 80 00 aa c1 0c 0a 01 04 00 00 00 02 71 cb 00 a7"));
        assert_eq!(sensor_fetch(0x0b), hex("fe ff 00 14 80 00 aa c1 04 0b 00 00 00 00 00 00 00 00 00 6b"));
        assert_eq!(modbus_crc(&SENSOR_READ[..6]).to_le_bytes(), [0x71, 0xcb]);
        let r = hex("fe ff 00 16 80 01 aa c1 09 00 01 04 04 00 03 71 40 2e 24 00 00 8f");
        assert_eq!(parse_distance(&r), Some(225.6));
        let r = hex("fe ff 00 16 80 01 aa c1 09 00 01 04 04 00 03 34 50 1d 78 00 00 e3");
        assert_eq!(parse_distance(&r), Some(210.0));
        assert_eq!(parse_distance(&hex("fe ff 00 14 80 01 aa c1 00 00 00 00 00 00 00 00 00 00 00 6b")), None);
        // the recorded move: 15.6 mm closer = 12,480 steps, then wait 2000
        assert_eq!(packet(0x0a, &z_closer(15.6)), hex("fe ff 00 2c 0a 00 03 a0 1c 00 00 00 00 00 00 00 00 00 30 c0 07 d0 27 10 ff 00 00 19 00 ff 12 c0 14 00 0a 00 08 00 00 00 07 d0 00 7a"));
    }

    #[test]
    fn rotary_turns_as_tried_on_the_card() {
        // what turned the COX's rotary one turn clockwise, then counterclockwise, gently (500 → 2370 steps/s,
        // 1.5 s a turn of a 3200-step motor; 2026-12-09). Turns are slower now (2.5 s), so a rotary of 5333 steps a
        // turn gets the speed those 3200 steps had.
        // and the start speed it had then (500; now 300), put back before the packet's check byte
        let tried = |r: Vec<u8>| {
            let mut r = r;
            let at = r.windows(4).position(|w| w == [0x01, 0x2c, 0x09, 0x42]).expect("start and top speed");
            r[at..at + 2].copy_from_slice(&500u16.to_be_bytes());
            r
        };
        assert_eq!(packet(1, &tried(rotary_turn(3200, 5333.33))), hex("fe ff 00 2c 01 00 03 a0 1c 00 01 00 00 00 0c 80 00 00 00 00 01 f4 09 42 ff 00 00 19 00 ff 12 c0 14 00 0a 00 08 00 00 00 07 d0 00 7a"));
        assert_eq!(packet(1, &tried(rotary_turn(-3200, 5333.33))), hex("fe ff 00 2c 01 00 03 a0 1c 00 00 00 00 00 0c 80 00 00 00 00 01 f4 09 42 ff 00 00 19 00 ff 12 c0 14 00 0a 00 08 00 00 00 07 d0 00 7a"));
        // a slow rotary starts slower than it runs
        assert_eq!((rotary_top(400.0), rotary_start(rotary_top(400.0))), (178, 44));
    }

    #[test]
    fn status_replies() {
        let r = hex("fe ff 00 14 80 01 aa 05 00 00 04 00 00 00 00 00 00 00 00 00 7f b5");
        assert_eq!(parse_status(&r), Some(Status { state: 4, done: false, free: 0x7fb5 }));
        let r = hex("fe ff 00 14 80 01 aa 05 00 00 01 00 00 00 00 00 00 00 01 00 7f ff");
        assert_eq!(parse_status(&r).map(|s| s.done), Some(true));
    }

    #[test]
    fn field_correction_goes_before_the_units() {
        use crate::galvo_cal::FieldCorrection;
        let mut m = Machine { bed_w: 140.0, bed_h: 140.0, galvo: GalvoSettings::default(), ..Default::default() };
        let plain = Field::new(&m).units(100.0, 70.0);
        // a correction that sends everything 10 % further out left–right
        let mut px = vec![0.0; 10];
        let mut py = vec![0.0; 10];
        px[1] = 1.1 * 63.0;
        py[2] = 63.0;
        m.galvo.correction = Some(FieldCorrection { on: true, hx: 63.0, hy: 63.0, px, py, ..Default::default() });
        let corrected = Field::new(&m).units(100.0, 70.0);
        let k = UNITS_PER_MM_140;
        assert!(((corrected.0 as f64 - CENTRE as f64) - 1.1 * (plain.0 as f64 - CENTRE as f64)).abs() < 2.0);
        assert!(((plain.0 as f64 - CENTRE as f64) - 30.0 * k).abs() < 2.0);
        assert_eq!(corrected.1, plain.1);
        // switched off: as before
        m.galvo.correction.as_mut().unwrap().on = false;
        assert_eq!(Field::new(&m).units(100.0, 70.0), plain);
    }

    #[test]
    fn the_frame_follows_the_red_dot_settings() {
        let mut m = Machine { bed_w: 140.0, bed_h: 140.0, galvo: GalvoSettings::default(), ..Default::default() };
        // unset (0) and 1 change nothing
        assert_eq!(red_dot(&m, (100.0, 30.0)), (100.0, 30.0));
        m.galvo.red_dot_scale_x = 1.0;
        m.galvo.red_dot_scale_y = 1.0;
        let plain = encode_frame(&[(100.0, 70.0), (40.0, 70.0)], &m, 1);
        // 2 % wider, 1 mm right and 0.5 mm up (Y up, as EZCAD writes it)
        m.galvo.red_dot_scale_x = 1.02;
        m.galvo.red_dot_offset_x = 1.0;
        m.galvo.red_dot_offset_y = 0.5;
        assert!(close(red_dot(&m, (100.0, 70.0)), (70.0 + 30.0 * 1.02 + 1.0, 69.5)));
        let moved = encode_frame(&[(100.0, 70.0), (40.0, 70.0)], &m, 1);
        assert_ne!(plain.start, moved.start);
        // burns don't use it
        let f = Field::new(&m);
        m.galvo.red_dot_offset_x = 0.0;
        assert_eq!(f.units(100.0, 70.0), Field::new(&m).units(100.0, 70.0));
    }

    fn close(a: (f64, f64), b: (f64, f64)) -> bool {
        (a.0 - b.0).abs() < 1e-9 && (a.1 - b.1).abs() < 1e-9
    }

    #[test]
    fn a_20mm_square_at_1000mm_s() {
        use crate::plan::{Mv, Section};
        let m = Machine { bed_w: 140.0, bed_h: 140.0, galvo: GalvoSettings::default(), ..Default::default() };
        let pts = [(60.0, 60.0), (80.0, 60.0), (80.0, 80.0), (60.0, 80.0), (60.0, 60.0)];
        let mut moves = vec![Mv { x: 60.0, y: 60.0, power: 0.0, feed: 0.0, rapid: true }];
        moves.extend(pts[1..].iter().map(|&(x, y)| Mv { x, y, power: 0.1, feed: 60000.0, rapid: false }));
        let layer = crate::model::Layer { frequency_khz: 20.0, ..Default::default() };
        let job = Job { sections: vec![Section { layer, moves: moves.into(), depth: 0.0, repeat: 1 }], start: crate::model::Pt::new(70.0, 70.0) };
        let r = encode_job(&job, &m);
        // 4 sides × 10 pieces of 2 mm (2000 µs) + the jump in
        assert_eq!(r.moves.len(), 41);
        assert_eq!(&r.moves[1][4..6], &2000u16.to_be_bytes());
        // corners get the polygon delay (80), the last piece the laser-off delay (100)
        assert_eq!(&r.moves[10][6..8], &80u16.to_be_bytes());
        assert_eq!(&r.moves[40][6..8], &100u16.to_be_bytes());
        // the side is 20 mm = ~8470 units
        let x_of = |rec: &Vec<u8>| u32::from_be_bytes([0, rec[8], rec[9], rec[10]]);
        assert!(((x_of(&r.moves[10]) as f64 - x_of(&r.moves[0]) as f64).abs() - 8470.0).abs() < 2.0);
        // the laser setting for 20 kHz, 10 %
        assert!(r.start.contains(&laser_rec(2400, 360)));
        // packed like Studio: every packet ≤ 506 bytes and passes the check
        let mut seq = 0;
        for p in pack(&r.moves, &mut seq, 498) {
            assert!(p.len() <= 506);
            assert_eq!(p[p.len() - 1], check(&p[6..p.len() - 2]));
        }
    }

    /// A job of one 20 mm line per layer, each at `power`.
    fn lines(layers: &[(crate::model::Layer, f64)]) -> Job {
        use crate::plan::{Mv, Section};
        let moves = |power: f64| vec![Mv { x: 60.0, y: 60.0, power: 0.0, feed: 0.0, rapid: true }, Mv { x: 80.0, y: 60.0, power, feed: 60000.0, rapid: false }];
        Job { sections: layers.iter().map(|(l, p)| Section { layer: l.clone(), moves: moves(*p).into(), depth: 0.0, repeat: 1 }).collect(), start: crate::model::Pt::new(70.0, 70.0) }
    }
    fn at(khz: f64, ns: f64) -> crate::model::Layer {
        crate::model::Layer { frequency_khz: khz, pulse_ns: ns, ..Default::default() }
    }
    fn laser(kind: LaserKind) -> Machine {
        let galvo = GalvoSettings { min_freq_khz: 1.0, max_freq_khz: 4000.0, ..Default::default() };
        Machine { kind, bed_w: 140.0, bed_h: 140.0, galvo, ..Default::default() }
    }

    #[test]
    fn a_job_picks_its_source_before_switching_it_on() {
        let job = lines(&[(at(30.0, 200.0), 0.2)]);
        let mut m = laser(LaserKind::Fiber);
        let plain = encode_job(&job, &m);
        assert!(![plain.start.clone(), plain.moves.clone(), plain.end.clone()].concat().iter().any(|r| r[..2] == [2, 0x28]));
        assert!(m.galvo.source_high, "blue unless the user says otherwise");
        m.galvo.source_output = 2;
        for (high, want) in [(true, "02 28 0c 00 04 00 00 00 04 00 00 00"), (false, "02 28 0c 00 04 00 00 00 00 00 00 00")] {
            m.galvo.source_high = high;
            let mut r = encode_job(&job, &m);
            let at = r.start.iter().position(|r| *r == hex(want)).unwrap();
            assert!(at < r.start.iter().position(|r| r[..2] == [2, 0x10]).unwrap());
            // nothing else in the job changes
            r.start.remove(at);
            assert_eq!((&r.start, &r.moves, &r.end), (&plain.start, &plain.moves, &plain.end));
        }
        // not an output of the card: nothing is sent
        for output in [-1, 32, 1000] {
            m.galvo.source_output = output;
            assert_eq!(encode_job(&job, &m).start, plain.start);
        }
        // a frame never touches it: it runs with the source off
        assert!(!job_start(None, false).iter().any(|r| r[..2] == [2, 0x28]));
    }

    #[test]
    fn a_layer_can_burn_with_the_infrared_source() {
        let ir = |p: f64| (crate::model::Layer { laser_source: "ir".into(), ..at(30.0, 200.0) }, p);
        let blue = |p: f64| (at(30.0, 200.0), p);
        let mut m = laser(LaserKind::Fiber);
        let plain = encode_job(&lines(&[blue(0.2), ir(0.4)]), &m);
        // no source output: the layer's choice does nothing
        assert!(!plain.moves.iter().any(|r| r[..2] == [2, 0x28] || r[..2] == [2, 0x10]));
        (m.galvo.source_output, m.galvo.source_high) = (2, true);
        (m.galvo.galvo1.scale, m.galvo.ir_scale1) = (94.0, 89.0);
        let [high, low] = ["02 28 0c 00 04 00 00 00 04 00 00 00", "02 28 0c 00 04 00 00 00 00 00 00 00"].map(hex);
        // blue, infrared, blue: each switch with the source off, then its power and 100 ms before anything burns
        let r = encode_job(&lines(&[blue(0.2), ir(0.4), blue(0.2)]), &m);
        assert!(r.start.contains(&high) && !r.start.contains(&low));
        for (level, power) in [(&low, "02 14 0a 00 66 66 01 00 00 14"), (&high, "02 14 0a 00 33 33 01 00 00 14")] {
            let i = r.moves.iter().position(|r| r == level).unwrap();
            assert_eq!((&r.moves[i - 1], &r.moves[i + 1]), (&hex("02 10 08 00 00 00 00 00"), &hex("02 10 08 00 01 00 1f 40")));
            let next = |want: &[u8]| i + r.moves[i..].iter().position(|r| r == want).unwrap();
            let burn = i + r.moves[i..].iter().position(|r| r[1] == 0x45).unwrap();
            assert!(next(&hex(power)) < next(&hex("0a 00 08 00 00 03 0d 40")) && next(&hex("0a 00 08 00 00 03 0d 40")) < burn);
            // a jump first: the beam is at the old field's point
            assert!(r.moves[next(&hex("0a 00 08 00 00 03 0d 40")) + 1][1] == 0x41);
        }
        assert_eq!(r.moves.iter().filter(|r| r[..2] == [2, 0x28]).count(), 2);
        // the same point, 10 mm right of the middle, in each field
        let x = |ir: bool| source_field(&m, ir).units(80.0, 70.0).0 as f64 - CENTRE as f64;
        assert!((x(true) / x(false) - 89.0 / 94.0).abs() < 1e-3);
        // an infrared job starts on that source, with nothing to switch later
        let only = encode_job(&lines(&[ir(0.4), ir(0.2)]), &m);
        assert!(only.start.contains(&low) && !only.start.contains(&high));
        assert!(!only.moves.iter().any(|r| r[..2] == [2, 0x28]));
        // times and records still match
        assert_eq!(r.moves.len(), r.moves_us.len());
    }

    #[test]
    fn an_output_is_on_while_a_job_burns() {
        let job = lines(&[(at(30.0, 200.0), 0.2)]);
        let mut m = laser(LaserKind::Fiber);
        let plain = encode_job(&job, &m);
        m.galvo.job_output = 3;
        let mut r = encode_job(&job, &m);
        let on = r.start.iter().position(|r| *r == hex("02 28 0c 00 08 00 00 00 08 00 00 00")).unwrap();
        let off = r.end.iter().position(|r| *r == hex("02 28 0c 00 08 00 00 00 00 00 00 00")).unwrap();
        // on before the source, off after it; a Stop sends the same end
        assert!(on < r.start.iter().position(|r| r[..2] == [2, 0x10]).unwrap());
        assert!(off > r.end.iter().position(|r| r[..2] == [2, 0x10]).unwrap());
        assert_eq!(r.end, after_moves(&m));
        r.start.remove(on);
        r.end.remove(off);
        assert_eq!((&r.start, &r.moves, &r.end), (&plain.start, &plain.moves, &plain.end));
    }

    #[test]
    fn a_fiber_source_gets_its_power_as_a_level() {
        // what a G2 was sent for a 10 % burn at 30 kHz, as recorded (each record whole, copied from the recording)
        let mut g2 = laser(LaserKind::Fiber);
        g2.galvo.laser_on_delay = 50.0;
        let r = encode_job(&lines(&[(at(30.0, 200.0), 0.1)]), &g2);
        for want in [
            "021206000000",
            "02210c00ffffffff00000000",
            "021b0c000000000000000000",
            "0210080001001f40",
            "0208080000000032",
            "02140a00199901000014",
            "02181e000000000000000000000000000000000000000000000000000000",
            "02130c000640000640000000",
        ] {
            let want: Vec<u8> = (0..want.len()).step_by(2).map(|i| u8::from_str_radix(&want[i..i + 2], 16).unwrap()).collect();
            assert!(r.start.contains(&want), "{want:02x?} in {:02x?}", r.start);
        }
        assert_eq!(FiberSet::new(30.0, 0.2, None).level, 0x3333);
        // 40 % at 20 kHz, as another G2 was sent, with a 100 ms wait
        let mut m = laser(LaserKind::Fiber);
        m.galvo.laser_on_delay = 100.0;
        let r = encode_job(&lines(&[(at(20.0, 200.0), 0.4), (at(30.0, 200.0), 1.0)]), &m);
        for want in ["02 14 0a 00 66 66 01 00 00 14", "02 13 0c 00 09 60 00 09 60 00 00 00", "02 10 08 00 01 00 1f 40", "02 08 08 00 00 00 00 64", "0a 00 08 00 00 03 0d 40"] {
            assert!(r.start.contains(&hex(want)), "{want}");
        }
        // no CO2 pulse, no MOPA width
        let all = [r.start.clone(), r.moves.clone(), r.end.clone()].concat();
        assert!(all.iter().filter(|r| r[..2] == [2, 0x18]).all(|r| r[4..] == [0; 26]));
        assert!(!all.iter().any(|r| r[..2] == [2, 0x16]));
        // the second layer's, before its moves
        let power = r.moves.iter().position(|r| *r == hex("02 14 0a 00 ff ff 01 00 00 14")).unwrap();
        assert!(r.moves[..power].iter().any(|r| r[1] == 0x45) && r.moves[power..].iter().any(|r| r[1] == 0x45));
        // the source goes off after the moves
        assert!(r.end.contains(&hex("02 10 08 00 00 00 00 00")));
    }

    #[test]
    fn a_mopa_source_gets_its_pulse_width_with_the_source_off() {
        // 20 % at 30 kHz, 100 ns, as recorded on a G3
        let m = laser(LaserKind::Mopa);
        let r = encode_job(&lines(&[(at(30.0, 100.0), 0.2), (at(30.0, 100.0), 0.5), (at(400.0, 5.0), 0.2)]), &m);
        let pen = ["02 13 0c 00 06 40 00 06 40 00 00 00", "02 14 0a 00 33 00 01 00 00 14"].map(hex);
        assert!(r.start.windows(2).any(|w| w == pen));
        let width = ["02 10 08 00 00 00 00 00", "02 16 08 00 a5 01 00 64", "02 10 08 00 01 00 1f 40"].map(hex);
        assert!(r.start.windows(3).any(|w| w == width));
        // a layer's own laser-on delay (the delay test), then back to the laser's
        let own = crate::model::Layer { galvo_delays: Some(crate::model::GalvoDelays { laser_on: Some(150.0), laser_off: None, polygon: None }), ..at(30.0, 100.0) };
        let d = encode_job(&lines(&[(own, 0.2), (at(30.0, 100.0), 0.2)]), &m);
        let delays: Vec<_> = d.moves.iter().filter(|r| r[..2] == [2, 0x08]).cloned().collect();
        assert_eq!(delays, [hex("02 08 08 00 00 00 00 96"), hex("02 08 08 00 00 00 00 00")]);
        // a width is sent again only when it changes
        let widths: Vec<_> = r.moves.iter().filter(|r| r[..2] == [2, 0x16]).cloned().collect();
        assert_eq!(widths, [hex("02 16 08 00 a5 01 00 05")]);
    }

    #[test]
    fn co2_and_uv_keep_their_pulse() {
        for kind in [LaserKind::Co2, LaserKind::Uv] {
            let r = encode_job(&lines(&[(at(20.0, 200.0), 0.1)]), &laser(kind));
            let all = [r.start, r.moves, r.end].concat();
            assert!(all.contains(&laser_rec(2400, 360)) && all.contains(&hex("02 10 08 00 01 00 00 00")));
            assert!(!all.iter().any(|r| r[0] == 2 && [0x13, 0x14, 0x16].contains(&r[1])), "{kind:?}");
        }
    }

    #[test]
    fn a_layer_can_bring_its_own_delays() {
        use crate::plan::{Mv, Section};
        let m = Machine { bed_w: 140.0, bed_h: 140.0, galvo: GalvoSettings::default(), ..Default::default() };
        let pts = [(60.0, 60.0), (80.0, 60.0), (80.0, 80.0)];
        let sq = |dx: f64| {
            let mut v = vec![Mv { x: pts[0].0 + dx, y: pts[0].1, power: 0.0, feed: 0.0, rapid: true }];
            v.extend(pts[1..].iter().map(|&(x, y)| Mv { x: x + dx, y, power: 0.1, feed: 60000.0, rapid: false }));
            v
        };
        let plain = crate::model::Layer { frequency_khz: 20.0, ..Default::default() };
        let own = crate::model::Layer { galvo_delays: Some(crate::model::GalvoDelays { polygon: Some(300.0), laser_off: Some(250.0), laser_on: None }), ..plain.clone() };
        let job = Job { sections: vec![Section { layer: plain, moves: sq(0.0).into(), depth: 0.0, repeat: 1 }, Section { layer: own, moves: sq(-30.0).into(), depth: 0.0, repeat: 1 }], start: crate::model::Pt::new(70.0, 70.0) };
        let r = encode_job(&job, &m);
        let delay = |rec: &Vec<u8>| u16::from_be_bytes([rec[6], rec[7]]);
        let delays: Vec<u16> = r.moves.iter().filter(|rec| rec.len() > 8).map(delay).filter(|&d| d > 0).collect();
        // the laser's corner 80 and off 100, then the layer's 300 and 250 (jumps keep the laser's 200 / 400)
        assert!(delays.contains(&80) && delays.contains(&100) && delays.contains(&300) && delays.contains(&250), "{delays:?}");
        let i80 = delays.iter().position(|&d| d == 80).unwrap();
        let i300 = delays.iter().position(|&d| d == 300).unwrap();
        assert!(i80 < i300);
    }
}
