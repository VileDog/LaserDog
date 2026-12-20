//! JCZ (BJJCZ "USBLMCV4", 9588:9899; EZCAD-class) galvo cards: commands, job lists and frames, for any laser on
//! this card. Nothing here is about a particular laser: everything a laser differs in (field, lens corrections,
//! speeds, delays, frequency range, mirror order, source) comes from its settings (`Machine.galvo`, `kind`).
//! The card's protocol: clean-room from our own USB recording of EZCAD driving a JCZ card (the user's ComMarker
//! Omni 1, 2026-12-04, `captures/omni1.pcapng`, notes in `captures/OMNI1-PROTOCOL-NOTES.md`); the fiber / MOPA
//! source commands from the published EZCAD command list.
//!
//! Two kinds of message, both little-endian 16-bit words on bulk OUT 0x02, answers on IN 0x88:
//! - a **command**: 12 bytes, `op, a, b, c, d, e`, answered with 8 bytes whose last word is the status;
//! - a **list**: 3072 bytes = 256 list commands of the same 12-byte shape (`0x80xx` ops), padded with
//!   0x8002. The card runs lists from its queue; one is sent only while status bit 0x20 is set.

use crate::machine::Machine;
use crate::plan::Job;

/// The field's middle, in card units (both axes 0…65535).
pub const CENTRE: u16 = 0x8000;
/// List commands per list.
pub const LIST_LEN: usize = 256;

/// Status word bits (last word of every answer).
pub const ST_READY: u16 = 0x20;
pub const ST_BUSY: u16 = 0x04;

/// Speed words per (mm/s × card units per mm): 500 / 1000 / 3000 / 4000 mm/s went as 279 / 558 /
/// 1675 / 2233 on the 150 mm lens (436.9 units/mm).
pub const SPEED_PER_UNIT: f64 = 0.001_277_8;

/// UV sources: the 0x800b word EZCAD sent with every burn in the recording (never varied there, so how it maps to
/// a setting isn't known yet).
pub const Q_WORD: u16 = 0x0190;

/// JCZ fiber and MOPA sources (from the published EZCAD / LMC command list, not a recording; the user's choice,
/// 2026-12-05): power as the mark current (0x8012, 0–4095 = 0–100 %), the frequency as the Q-switch period
/// (0x801b, 20000 ÷ kHz), a MOPA's pulse width in ns (0x8026), and the master oscillator switched on before a
/// burn and off after it (card command 0x33). UV keeps what the Omni 1 recording sent (0x800a / 0x801e / 0x800b).
pub fn is_fiber(m: &Machine) -> bool {
    matches!(m.kind, crate::machine::LaserKind::Fiber | crate::machine::LaserKind::Mopa)
}
pub const OP_FIBER_MO: u16 = 0x33;
/// Master oscillator on (before a fiber burn) or off (after it, on Stop, on disconnect).
pub fn fiber_mo(on: bool) -> [u8; 12] {
    cmd(OP_FIBER_MO, [on as u16, 0, 0, 0, 0])
}
/// Mark current word: 0..1 of full power → 0–4095.
pub fn power_word(p: f64) -> u16 {
    (p.clamp(0.0, 1.0) * 4095.0).round() as u16
}
/// Q-switch period word for fiber sources: 20000 ÷ kHz.
pub fn qswitch_word(khz: f64) -> u16 {
    (2e4 / khz.max(0.1)).round().clamp(1.0, 65535.0) as u16
}

/// The card's timing values, from the laser's own galvo settings (a manufacturer's EZCAD `markcfg` fills them, or the
/// card defaults).
#[derive(Clone, Copy, PartialEq)]
pub struct Timing {
    pub on_delay: u16,
    pub off_delay: u16,
    pub polygon_delay: u16,
    pub jump_delay: u16,
    pub end_delay: u16,
}

impl Timing {
    /// The words for the laser's delays (µs in its settings). Laser on / off go in µs; polygon, end and jump
    /// delays in 10 µs steps (LightBurn's defaults for the Omni 1, 300 / 100 / 100 / 300 / 85 µs, went out as
    /// 300 / 100 / 10 / 30 / 8). One jump delay per list: the long one, as recorded.
    pub fn of(m: &Machine) -> Timing {
        Timing::of_galvo(&m.galvo)
    }

    pub fn of_galvo(g: &crate::machine::GalvoSettings) -> Timing {
        let w = |v: f64| v.round().clamp(0.0, 65535.0) as u16;
        let tens = |v: f64| (v / 10.0).floor().clamp(0.0, 65535.0) as u16;
        Timing {
            on_delay: w(g.laser_on_delay),
            off_delay: w(g.laser_off_delay),
            polygon_delay: tens(g.polygon_delay),
            jump_delay: tens(g.max_jump_delay.max(g.min_jump_delay)),
            end_delay: tens(g.end_delay),
        }
    }
}

/// One 12-byte command or list command.
pub fn cmd(op: u16, a: [u16; 5]) -> [u8; 12] {
    let mut b = [0u8; 12];
    b[..2].copy_from_slice(&op.to_le_bytes());
    for (i, v) in a.iter().enumerate() {
        b[2 + i * 2..4 + i * 2].copy_from_slice(&v.to_le_bytes());
    }
    b
}

pub fn c0(op: u16) -> [u8; 12] {
    cmd(op, [0; 5])
}

/// The status word of an 8-byte answer.
pub fn status(reply: &[u8]) -> Option<u16> {
    (reply.len() >= 8).then(|| u16::from_le_bytes([reply[6], reply[7]]))
}

/// Position from a 0x0c answer.
pub fn position(reply: &[u8]) -> Option<(u16, u16)> {
    (reply.len() >= 8).then(|| (u16::from_le_bytes([reply[2], reply[3]]), u16::from_le_bytes([reply[4], reply[5]])))
}

// ---- commands (op numbers as recorded)
pub const OP_START: u16 = 0x05; // run the queued lists
pub const OP_POS: u16 = 0x0c; // read the position
pub const OP_GOTO: u16 = 0x0d; // set the position
pub const OP_RESET_LIST: u16 = 0x12;
pub const OP_LAST_LIST: u16 = 0x16; // no more lists after these
pub const OP_STOP: u16 = 0x1f; // stop the running lists (ends the frame)
pub const OP_LIST_SENT: u16 = 0x19;
pub const OP_PORT: u16 = 0x21; // output port: 0x0100 = red pointer on
pub const OP_STATUS: u16 = 0x07; // polled with 0x25 about every 4 ms
pub const OP_STATUS2: u16 = 0x25;
pub const RED: u16 = 0x0100;

/// What the manufacturer's software sent on connect (after reading the card's identity), in order.
pub fn hello() -> Vec<[u8; 12]> {
    vec![
        c0(0x09),
        cmd(0x07, [1, 0, 0, 0, 0]),
        c0(0x09),
        c0(0x03),
        c0(0x07),
        c0(0x09),
        c0(0x66),
        c0(0x66),
        c0(0x03),
        cmd(0x40, [1, 0, 0, 0, 0]),
        c0(0x15),
        c0(0x04),
        c0(0x16),
        cmd(0x1b, [1, 0, 0, 0, 0]),
        cmd(0x17, [1, 0, 0, 0, 0]),
        cmd(0x1c, [1, 0, 0, 0, 0]),
        cmd(0x1d, [0x07d0, 0x14, 1, 0, 0]),
        cmd(0x1a, [0xc8, 0, 0, 0, 0]),
        cmd(0x1e, [0xfa, 0, 0, 0, 0]),
        cmd(0x06, [0xfa, 0, 0, 0, 0]),
        c0(0x23),
        cmd(0x2e, [0x0ffb, 1, 0x0199, 0x64, 0]),
        cmd(0x32, [0, 0x6d, 0x03e8, 0x18, 0]),
        c0(OP_PORT),
        c0(0x3a),
        c0(0x3a),
        cmd(OP_GOTO, [CENTRE, CENTRE, 0, 0, 0]),
    ]
}

/// Before a job's lists: red pointer on (frame) or off (burn), new list, set the position to where
/// the card says it is, plus one (as recorded).
pub fn before_lists(red: bool) -> Vec<[u8; 12]> {
    vec![cmd(OP_PORT, [if red { RED } else { 0 }, 0, 0, 0, 0]), c0(OP_RESET_LIST), c0(OP_POS)]
}

pub fn goto_after(pos: (u16, u16)) -> [u8; 12] {
    cmd(OP_GOTO, [pos.0.wrapping_add(1), pos.1.wrapping_add(1), 0, 0, 0])
}

// ---- the extra axis (a rotary on the card's motor port)
//
// Not recorded: from the open-source LMC drivers (galvoplotter, meerk40t), not yet tried on a laser. Both send
// SetAxisMotionParam (0x26: min speed, max speed), SetAxisOriginParam (0x27: acceleration time), then MoveAxisTo
// (0x29) and wait while status bit 0x40 is set. MoveAxisTo's first word is the position's low 16 bits; galvoplotter
// puts the high bits in the second word with bit 31 as the sign (−5 → 0x80000005), meerk40t calls the second word
// "invert". For positions within ±65535 both read the same: the size in the first word, 0x8000 in the second for
// a negative one. The position is the axis's own (absolute), so PiLight keeps track of where it sent it.
pub const OP_AXIS_SPEED: u16 = 0x26;
pub const OP_AXIS_ACCEL: u16 = 0x27;
pub const OP_AXIS_MOVE: u16 = 0x29;
pub const OP_AXIS_POS: u16 = 0x2a;
/// status bit: the axis is moving
pub const ST_AXIS: u16 = 0x40;

/// Move the rotary to `pos` (motor steps from where it was when PiLight connected), at speeds for a full turn of
/// the roller / chuck in about 2.5 s, as on BSL cards: speed, acceleration, move. The card's axis turns the other
/// way from a BSL card's for the same sign, so the position is sent negated: on the Omni 1 with rollers, an "F"
/// came out right only with Reverse on until this (the user, 2026-12-10); now Reverse means the same on both cards.
pub fn rotary_move(pos: i64, steps_per_rotation: f64) -> Result<[[u8; 12]; 3], String> {
    let pos = -pos;
    let size = pos.unsigned_abs();
    if size > 0x7fff_ffff {
        return Err("The rotary would have to turn too far for the card.".into());
    }
    let word = if pos < 0 { size as u32 | 0x8000_0000 } else { size as u32 };
    let top = crate::bsl::rotary_top(steps_per_rotation);
    let start = crate::bsl::rotary_start(top);
    Ok([
        cmd(OP_AXIS_SPEED, [start, top, 0, 0, 0]),
        cmd(OP_AXIS_ACCEL, [100, 0, 0, 0, 0]),
        cmd(OP_AXIS_MOVE, [word as u16, (word >> 16) as u16, 0, 0, 0]),
    ])
}

/// After a burn finished, as recorded.
pub fn after_burn() -> Vec<[u8; 12]> {
    vec![cmd(0x1d, [0x07d0, 0x14, 1, 0, 0]), c0(OP_PORT), c0(OP_PORT)]
}

/// Card units per mm: 65536 over the lens's field (`field_size`, else the work area's width).
pub fn units_per_mm(m: &Machine) -> f64 {
    let f = if m.galvo.field_size > 0.0 { m.galvo.field_size } else { m.bed_w };
    65536.0 / f.max(1.0)
}

/// Design point (mm) → card units: PiLight's mapping (offset, turn, which mirror, directions, scale,
/// PiLight's own field calibration), then the manufacturer's lens correction table if loaded.
pub fn to_units(f: &crate::bsl::Field, m: &Machine, p: (f64, f64)) -> (u16, u16) {
    let (x, y) = f.units(p.0, p.1);
    // the manufacturer's table, in the card's mirror order, its offsets taken away (how LightBurn reads it: worked out
    // 2026-12-04 from the same 140 mm square burned with no table, PiLight's earlier readings and LightBurn's,
    // which this matches within 1 mm; added, or in X / Y order, it bent the square instead of straightening it)
    let (x, y) = match &m.galvo.cor {
        Some(c) => c.apply(x as f64, y as f64),
        None => (x as f64, y as f64),
    };
    (x.round().clamp(0.0, 65535.0) as u16, y.round().clamp(0.0, 65535.0) as u16)
}

pub fn speed_word(mm_s: f64, k: f64) -> u16 {
    (mm_s * k * SPEED_PER_UNIT).round().clamp(1.0, 65535.0) as u16
}

/// Pulse period in 0.1 µs: 30 kHz → 333, 40 kHz → 250.
pub fn period_word(khz: f64) -> u16 {
    (1e4 / khz.max(0.1)).round().clamp(1.0, 65535.0) as u16
}

fn dist(a: (u16, u16), b: (u16, u16)) -> u16 {
    let (dx, dy) = (a.0 as f64 - b.0 as f64, a.1 as f64 - b.1 as f64);
    (dx.hypot(dy)).floor().min(65535.0) as u16
}

/// List commands, kept with where the beam ends and the µs they take.
pub struct Lists {
    pub cmds: Vec<[u8; 12]>,
    /// µs of motion per list command (0 for settings)
    pub us: Vec<u32>,
}

impl Lists {
    fn push(&mut self, c: [u8; 12], us: f64) {
        self.cmds.push(c);
        self.us.push(us.round().max(0.0) as u32);
    }

    /// Cut into 3072-byte lists (the last padded with 0x8002), with the µs in each.
    pub fn packed(&self) -> Vec<(Vec<u8>, u64)> {
        let mut out = Vec::new();
        for (cs, ts) in self.cmds.chunks(LIST_LEN).zip(self.us.chunks(LIST_LEN)) {
            let mut b = Vec::with_capacity(LIST_LEN * 12);
            for c in cs {
                b.extend_from_slice(c);
            }
            while b.len() < LIST_LEN * 12 {
                b.extend_from_slice(&cmd(0x8002, [0; 5]));
            }
            out.push((b, ts.iter().map(|&t| t as u64).sum()));
        }
        out
    }

    /// Full lists only (256 commands each, no padding), taken from the front; the rest stays for later.
    /// Frames need this: the card ends a job at the padding (0x8002), so a padded frame list stopped the
    /// frame after one list (seen on the Omni 1, 2026-12-04).
    pub fn take_full(&mut self) -> Vec<Vec<u8>> {
        let n = self.cmds.len() / LIST_LEN * LIST_LEN;
        let out = self.cmds[..n].chunks(LIST_LEN).map(|cs| cs.concat()).collect();
        self.cmds.drain(..n);
        self.us.drain(..n);
        out
    }

    pub fn total_us(&self) -> u64 {
        self.us.iter().map(|&t| t as u64).sum()
    }
}

/// Where a job's commands go as they're made.
struct Sink<'a, 'b> {
    out: &'a mut Take<'b>,
    go: bool,
}

impl Sink<'_, '_> {
    fn push(&mut self, c: [u8; 12], us: f64) {
        self.go = self.go && (self.out)(c, us);
    }
}

/// What a fiber / MOPA burn sets besides speed and frequency: the power word and (MOPA) the pulse width, ns.
#[derive(Clone, Copy, PartialEq)]
struct FiberSet {
    power: u16,
    pulse_ns: Option<u16>,
}

/// The settings sent at the start of a burn and again when a layer's speed, frequency or (fiber) power changes.
fn settings(l: &mut Sink, t: &Timing, khz: f64, mark_speed: u16, jump_speed: u16, fiber: Option<FiberSet>) {
    if let Some(f) = fiber {
        l.push(cmd(0x801b, [qswitch_word(khz), 0, 0, 0, 0]), 0.0);
        l.push(cmd(0x8012, [f.power, 0, 0, 0, 0]), 0.0);
        if let Some(ns) = f.pulse_ns {
            l.push(cmd(0x8026, [ns, 0, 0, 0, 0]), 0.0);
        }
    } else {
        let p = period_word(khz);
        // the second word pair: a fifth of the period both times (333 → 67, 250 → 50)
        let w = ((p as f64) * 0.2).round() as u16;
        l.push(cmd(0x800a, [p, 0, 0, 0, 0]), 0.0);
        l.push(cmd(0x801e, [w, w, 0, 0, 0]), 0.0);
        l.push(cmd(0x800b, [Q_WORD, 0, 0, 0, 0]), 0.0);
    }
    l.push(cmd(0x8006, [jump_speed, 0, 0, 0, 0]), 0.0);
    l.push(cmd(0x800c, [mark_speed, 0, 0, 0, 0]), 0.0);
    l.push(cmd(0x8007, [t.on_delay, 0, 0, 0, 0]), 0.0);
    l.push(cmd(0x8008, [t.off_delay, 0, 0, 0, 0]), 0.0);
    l.push(cmd(0x800f, [t.polygon_delay, 0, 0, 0, 0]), 0.0);
    l.push(cmd(0x800d, [t.jump_delay, 0, 0, 0, 0]), 0.0);
}

/// Longest single move, card units (the length word is 16 bits; with a field calibration lines are
/// cut finer so they bend with it).
fn max_piece(m: &Machine, k: f64) -> f64 {
    if m.galvo.correction.is_some() || m.galvo.cor.is_some() { k } else { 30000.0 }
}

/// A burn: a setting block per layer (speed and frequency; for fiber and MOPA also the power, per move, and the
/// pulse width), jumps and marks as the manufacturer's software wrote them, then back to the middle.
pub fn encode_job(job: &Job, m: &Machine) -> Lists {
    let mut l = Lists { cmds: vec![], us: vec![] };
    job_commands(job, m, &mut |c, us| {
        l.push(c, us);
        true
    });
    l
}

/// The same job as the card takes it, one 3072-byte list at a time with its µs of motion (the last padded, as
/// `Lists::packed`), made as they're taken; `out` says whether to go on.
pub fn job_lists(job: &Job, m: &Machine, out: &mut dyn FnMut(Vec<u8>, u64) -> bool) {
    let mut l = Lists { cmds: Vec::with_capacity(LIST_LEN), us: Vec::with_capacity(LIST_LEN) };
    let mut go = true;
    let mut hand = |l: &mut Lists| {
        let more = l.packed().into_iter().all(|(b, us)| out(b, us));
        l.cmds.clear();
        l.us.clear();
        more
    };
    job_commands(job, m, &mut |c, us| {
        l.push(c, us);
        if l.cmds.len() == LIST_LEN {
            go = hand(&mut l);
        }
        go
    });
    if go {
        hand(&mut l);
    }
}

/// Takes a list command and its µs; says whether to go on.
type Take<'a> = dyn FnMut([u8; 12], f64) -> bool + 'a;

fn job_commands(job: &Job, m: &Machine, out: &mut Take) {
    let fiber = is_fiber(m);
    let fiber_set = |layer: &crate::model::Layer, power: f64| {
        fiber.then(|| FiberSet {
            power: power_word(power),
            pulse_ns: (m.kind == crate::machine::LaserKind::Mopa).then(|| layer.pulse_ns.round().clamp(1.0, 65535.0) as u16),
        })
    };
    let f = crate::bsl::Field::with_units_per_mm(m, units_per_mm(m));
    let k = units_per_mm(m);
    let g = &m.galvo;
    let mut t = Timing::of(m);
    let jump = speed_word(g.jump_speed, k);
    let jump_mm_s = g.jump_speed.max(1.0);
    let mut l = Sink { out, go: true };
    l.push(cmd(0x8051, [0; 5]), 0.0);
    let mut at = (CENTRE, CENTRE);
    let mut at_mm = (m.bed_w / 2.0, m.bed_h / 2.0);
    // the beam starts at the card's own center, which isn't the design's where the field has an offset: the first move
    // always goes out
    let mut parked = true;
    let mut marking = false;
    let mut last_set: Option<(u16, u16, Option<FiberSet>)> = None;
    let unit = |p: (f64, f64)| to_units(&f, m, p);
    for s in &job.sections {
        if !s.moves.burns() {
            continue;
        }
        let khz = s.layer.frequency_khz.clamp(g.min_freq_khz.max(1.0), g.max_freq_khz.max(g.min_freq_khz).max(1.0));
        // a layer with its own delays (the delay test): the last line ends with the old ones, the settings go again
        let ts = Timing::of_galvo(&g.for_layer(&s.layer));
        if ts != t {
            if marking {
                l.push(cmd(0x8004, [t.end_delay, 0, 0, 0, 0]), t.end_delay as f64 * 10.0);
                marking = false;
            }
            t = ts;
            last_set = None;
        }
        for mv in &s.moves {
            if !l.go {
                return;
            }
            let to_mm = (mv.x, mv.y);
            let d_mm = (to_mm.0 - at_mm.0).hypot(to_mm.1 - at_mm.1);
            let burn = !mv.rapid && mv.power > 0.0;
            if d_mm < 1e-6 && (burn || !parked) {
                continue;
            }
            parked = false;
            if burn {
                let speed = (mv.feed / 60.0).max(0.1);
                let set = (period_word(khz), speed_word(speed, k), fiber_set(&s.layer, mv.power));
                if last_set != Some(set) {
                    if marking {
                        l.push(cmd(0x8004, [t.end_delay, 0, 0, 0, 0]), t.end_delay as f64 * 10.0);
                        marking = false;
                    }
                    settings(&mut l, &t, khz, set.1, jump, set.2);
                    last_set = Some(set);
                }
                let pieces = (d_mm * k / max_piece(m, k)).ceil().max(1.0) as usize;
                for i in 1..=pieces {
                    let r = i as f64 / pieces as f64;
                    let p = unit((at_mm.0 + (to_mm.0 - at_mm.0) * r, at_mm.1 + (to_mm.1 - at_mm.1) * r));
                    let flag = if marking { 0x8000 } else { 0 };
                    l.push(cmd(0x8005, [p.0, p.1, flag, dist(at, p), 0]), d_mm / pieces as f64 / speed * 1e6);
                    at = p;
                    marking = true;
                }
            } else {
                if last_set.is_none() {
                    // the settings go first, with the speed of this layer's first burned line
                    let first = s.moves.iter().find(|mv| !mv.rapid && mv.power > 0.0);
                    let speed = first.map(|mv| mv.feed / 60.0).unwrap_or(s.layer.speed).max(0.1);
                    let fs = fiber_set(&s.layer, first.map(|mv| mv.power).unwrap_or(0.0));
                    settings(&mut l, &t, khz, speed_word(speed, k), jump, fs);
                    last_set = Some((period_word(khz), speed_word(speed, k), fs));
                }
                if marking {
                    l.push(cmd(0x8004, [t.end_delay, 0, 0, 0, 0]), t.end_delay as f64 * 10.0);
                    marking = false;
                }
                let p = unit(to_mm);
                for (q, us) in jumps(at, p, jump_mm_s, k) {
                    l.push(cmd(0x8001, [q.0, q.1, 0, dist(at, q), 0]), us);
                    at = q;
                }
            }
            at_mm = to_mm;
        }
    }
    if marking {
        l.push(cmd(0x8004, [t.end_delay, 0, 0, 0, 0]), t.end_delay as f64 * 10.0);
    }
    for (q, us) in jumps(at, (CENTRE, CENTRE), jump_mm_s, k) {
        l.push(cmd(0x8001, [q.0, q.1, 0, dist(at, q), 0]), us);
        at = q;
    }
}

/// A jump cut into pieces the 16-bit length word can carry.
fn jumps(from: (u16, u16), to: (u16, u16), mm_s: f64, k: f64) -> Vec<((u16, u16), f64)> {
    let d = dist(from, to) as f64;
    let n = (d / 30000.0).ceil().max(1.0) as usize;
    (1..=n)
        .map(|i| {
            let r = i as f64 / n as f64;
            let q = ((from.0 as f64 + (to.0 as f64 - from.0 as f64) * r).round() as u16, (from.1 as f64 + (to.1 as f64 - from.1 as f64) * r).round() as u16);
            (q, d / n as f64 / k / mm_s * 1e6)
        })
        .collect()
}

/// The frame (red light, or the laser at low power on the Omni 1): the header, then the closed path traced with jumps, `loops` times.
pub fn frame_header(m: &Machine) -> Lists {
    let s = speed_word(m.galvo.frame_speed, units_per_mm(m));
    let mut l = Lists { cmds: vec![], us: vec![] };
    l.push(cmd(0x8051, [0; 5]), 0.0);
    l.push(cmd(0x8006, [s, 0, 0, 0, 0]), 0.0);
    l.push(cmd(0x800c, [s, 0, 0, 0, 0]), 0.0);
    for op in [0x8007, 0x8008, 0x800f, 0x800d] {
        l.push(cmd(op, [0; 5]), 0.0);
    }
    l
}

/// `loops` turns of the frame path from `from` (where the beam is), as jump list commands; returns
/// them and where the beam ends.
pub fn frame_loops(l: &mut Lists, path: &[(f64, f64)], m: &Machine, from: (u16, u16), loops: usize) -> (u16, u16) {
    let f = crate::bsl::Field::with_units_per_mm(m, units_per_mm(m));
    let k = units_per_mm(m);
    let mm_s = m.galvo.frame_speed.max(1.0);
    let mut at = from;
    // the frame is the red pointer (on the Omni 1 the beam itself, with the red-dot settings left at 0 / 1)
    let pts: Vec<(u16, u16)> = path
        .iter()
        .map(|&p| to_units(&f, m, crate::bsl::red_dot(m, p)))
        .collect();
    for _ in 0..loops.max(1) {
        for &p in &pts {
            if p == at {
                continue;
            }
            for (q, us) in jumps(at, p, mm_s, k) {
                l.push(cmd(0x8001, [q.0, q.1, 0, dist(at, q), 0]), us);
                at = q;
            }
        }
    }
    at
}

/// The list that ends a frame: back to the middle at the frame speed.
pub fn frame_end(m: &Machine, from: (u16, u16)) -> Lists {
    let s = speed_word(m.galvo.frame_speed, units_per_mm(m));
    let mut l = Lists { cmds: vec![], us: vec![] };
    l.push(cmd(0x8051, [0; 5]), 0.0);
    l.push(cmd(0x8006, [s, 0, 0, 0, 0]), 0.0);
    l.push(cmd(0x800d, [0x20, 0, 0, 0, 0]), 0.0);
    l.push(cmd(0x8001, [CENTRE, CENTRE, 0, dist(from, (CENTRE, CENTRE)), 0]), 0.0);
    l
}

// ---- the manufacturer's files (EZCAD): `markcfg<N>` settings and the `.cor` lens correction

/// A lens correction table ("JCZ_COR_2_1"): the units per mm it was made for, then 65 × 65 offsets
/// (card units) on a grid every 1024 units over the whole 0…65535 range, in the card's mirror order (first number
/// = first mirror's word, along each row). Applied by taking the offset away, as LightBurn does.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CorTable {
    pub units_per_mm: f64,
    pub dx: Vec<i32>,
    pub dy: Vec<i32>,
}

pub const COR_N: usize = 65;

impl CorTable {
    pub fn parse(b: &[u8]) -> Result<CorTable, String> {
        if b.len() < 0x24 + COR_N * COR_N * 8 || !b.starts_with(b"JCZ_COR_2") {
            return Err("This isn't an EZCAD lens correction file (.cor) PiLight knows.".into());
        }
        let k = f64::from_le_bytes(b[0x1c..0x24].try_into().unwrap());
        let (mut dx, mut dy) = (Vec::with_capacity(COR_N * COR_N), Vec::with_capacity(COR_N * COR_N));
        for i in 0..COR_N * COR_N {
            let o = 0x24 + i * 8;
            dx.push(i32::from_le_bytes(b[o..o + 4].try_into().unwrap()));
            dy.push(i32::from_le_bytes(b[o + 4..o + 8].try_into().unwrap()));
        }
        if !(k.is_finite() && k > 1.0) {
            return Err("The lens correction file's scale doesn't make sense.".into());
        }
        Ok(CorTable { units_per_mm: k, dx, dy })
    }

    /// The lens field this table was made for, mm.
    pub fn field_mm(&self) -> f64 {
        65536.0 / self.units_per_mm
    }

    /// The file EZCAD and LightBurn read: "JCZ_COR_2_1", the units per mm at 0x1c, the 65 × 65 offset pairs, and the
    /// four bytes every manufacturer's file seen ends with (7).
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut b = b"JCZ_COR_2_1".to_vec();
        b.resize(0x1c, 0);
        b.extend_from_slice(&self.units_per_mm.to_le_bytes());
        for i in 0..COR_N * COR_N {
            b.extend_from_slice(&self.dx[i].to_le_bytes());
            b.extend_from_slice(&self.dy[i].to_le_bytes());
        }
        b.extend_from_slice(&7u32.to_le_bytes());
        b
    }

    /// Card units with the correction applied: the table's offsets (bilinear between the grid's points) taken
    /// away, first number from the first mirror's word.
    pub fn apply(&self, u: f64, v: f64) -> (f64, f64) {
        let step = 65536.0 / (COR_N - 1) as f64;
        let (fu, fv) = ((u / step).clamp(0.0, (COR_N - 1) as f64), (v / step).clamp(0.0, (COR_N - 1) as f64));
        let (i, j) = ((fu.floor() as usize).min(COR_N - 2), (fv.floor() as usize).min(COR_N - 2));
        let (a, b) = (fu - i as f64, fv - j as f64);
        let at = |t: &Vec<i32>, i: usize, j: usize| t[j * COR_N + i] as f64;
        let lerp = |t: &Vec<i32>| {
            at(t, i, j) * (1.0 - a) * (1.0 - b) + at(t, i + 1, j) * a * (1.0 - b) + at(t, i, j + 1) * (1.0 - a) * b + at(t, i + 1, j + 1) * a * b
        };
        (u - lerp(&self.dx), v - lerp(&self.dy))
    }
}

/// PiLight's field calibration (and the manufacturer's table, if loaded) as one lens correction table, for EZCAD or
/// LightBurn on the same laser: at each grid point, the offset that turns where the laser's settings alone would aim
/// into where PiLight aims. It assumes the other program has the same field settings (offset, turn, mirror order,
/// directions, scale) as this laser in PiLight. Beyond the calibrated area the correction's edge shift carries on.
pub fn cor_with_calibration(m: &Machine) -> Result<CorTable, String> {
    let Some(c) = m.galvo.correction.as_ref().filter(|c| c.usable()) else {
        // only a correction file: saved as it is
        return m.galvo.cor.clone().ok_or_else(|| "This laser has no lens calibration to save.".into());
    };
    let k = units_per_mm(m);
    let mut plain_m = m.clone();
    plain_m.galvo.correction = None;
    let plain = crate::bsl::Field::with_units_per_mm(&plain_m, k);
    let cal = crate::bsl::Field::with_units_per_mm(m, k);
    // the settings alone are a straight (affine) map: undo it to find the design point for a grid point
    let o = plain.units_f(0.0, 0.0);
    let ex = { let p = plain.units_f(1.0, 0.0); (p.0 - o.0, p.1 - o.1) };
    let ey = { let p = plain.units_f(0.0, 1.0); (p.0 - o.0, p.1 - o.1) };
    let det = ex.0 * ey.1 - ey.0 * ex.1;
    if det.abs() < 1e-9 {
        return Err("This laser's field settings don't make sense (a scale of 0?).".into());
    }
    let (cx, cy) = (m.bed_w / 2.0, m.bed_h / 2.0);
    let step = 65536.0 / (COR_N - 1) as f64;
    let (mut dx, mut dy) = (Vec::with_capacity(COR_N * COR_N), Vec::with_capacity(COR_N * COR_N));
    for j in 0..COR_N {
        for i in 0..COR_N {
            let n = (i as f64 * step, j as f64 * step);
            let (a, b) = (n.0 - o.0, n.1 - o.1);
            let p = ((a * ey.1 - b * ey.0) / det, (b * ex.0 - a * ex.1) / det);
            let pc = (p.0.clamp(cx - c.hx, cx + c.hx), p.1.clamp(cy - c.hy, cy + c.hy));
            let (f, q, r) = (cal.units_f(pc.0, pc.1), plain.units_f(p.0, p.1), plain.units_f(pc.0, pc.1));
            let aim = (f.0 + q.0 - r.0, f.1 + q.1 - r.1);
            let aim = match &m.galvo.cor {
                Some(t) => t.apply(aim.0, aim.1),
                None => aim,
            };
            dx.push((n.0 - aim.0).round() as i32);
            dy.push((n.1 - aim.1).round() as i32);
        }
    }
    Ok(CorTable { units_per_mm: k, dx, dy })
}

/// What PiLight takes from a manufacturer's `markcfg` file (`[LMC_CFG]`, INI text).
#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkCfg {
    pub field_size: f64,
    pub offset_x: f64,
    pub offset_y: f64,
    pub angle: f64,
    /// GALVOX: 1 = the second mirror moves X
    pub galvo2_is_x: bool,
    pub reverse: [bool; 2],
    pub scale: [f64; 2],
    pub bulge: [f64; 2],
    pub skew: [f64; 2],
    pub trapezoid: [f64; 2],
    pub min_freq_khz: f64,
    pub max_freq_khz: f64,
    pub red_speed: f64,
    pub red_offset: (f64, f64),
    pub red_scale: (f64, f64),
    pub max_speed: f64,
    pub tickle: bool,
    pub fpk: bool,
    /// the correction file it names (just the file name; manufacturers' paths are their own computers')
    pub cor_name: Option<String>,
}

impl MarkCfg {
    pub fn parse(text: &str) -> Result<MarkCfg, String> {
        let mut kv = std::collections::HashMap::new();
        for line in text.lines() {
            if let Some((k, v)) = line.trim().split_once('=') {
                kv.insert(k.trim().to_ascii_uppercase(), v.trim().to_string());
            }
        }
        let num = |k: &str| kv.get(k).and_then(|v| v.parse::<f64>().ok());
        let f = num("FIELDSIZE").filter(|v| *v > 0.0).ok_or("This doesn't look like an EZCAD markcfg file (no FIELDSIZE).")?;
        let flag = |k: &str| num(k).map(|v| v != 0.0).unwrap_or(false);
        let two = |k: &str, d: f64| [num(&format!("{k}0")).unwrap_or(d), num(&format!("{k}1")).unwrap_or(d)];
        let cor_name = if flag("ENABLECORFILE") {
            kv.get("CORFILE").map(|p| p.rsplit(['/', '\\']).next().unwrap_or("").to_string()).filter(|n| !n.is_empty())
        } else {
            None
        };
        Ok(MarkCfg {
            field_size: f,
            offset_x: num("FIELDOFFSETX").unwrap_or(0.0),
            offset_y: num("FIELDOFFSETY").unwrap_or(0.0),
            angle: num("FIELDANGLE").unwrap_or(0.0),
            galvo2_is_x: num("GALVOX").unwrap_or(0.0) == 1.0,
            reverse: [flag("GALVONEGATE0"), flag("GALVONEGATE1")],
            scale: two("GALVOASPECT", 100.0),
            bulge: two("GALVODISTOR", 1.0),
            skew: two("GALVOHORVER", 1.0),
            trapezoid: two("GALVOTRAPEDISTOR", 1.0),
            min_freq_khz: num("MINPWMFREQ").unwrap_or(1000.0) / 1000.0,
            max_freq_khz: num("MAXPWMFREQ").unwrap_or(40000.0) / 1000.0,
            red_speed: num("REDLIGHTSPEED").unwrap_or(3000.0),
            red_offset: (num("REDLIGHTOFFSETX").unwrap_or(0.0), num("REDLIGHTOFFSETY").unwrap_or(0.0)),
            red_scale: (num("REDLIGHTSCALE").unwrap_or(1.0), num("REDLIGHTSCALEY").unwrap_or(1.0)),
            max_speed: num("MAXSPEED").unwrap_or(10000.0),
            tickle: flag("ENPWMTICK"),
            fpk: flag("ENFPK"),
            cor_name,
        })
    }

    /// Put these into a laser's galvo settings (and the correction table, if read).
    pub fn apply(&self, g: &mut crate::machine::GalvoSettings, cor: Option<CorTable>) {
        g.field_size = self.field_size;
        g.offset_x = self.offset_x;
        g.offset_y = self.offset_y;
        g.angle = self.angle;
        g.galvo2_is_x = self.galvo2_is_x;
        for (i, a) in [&mut g.galvo1, &mut g.galvo2].into_iter().enumerate() {
            a.reverse = self.reverse[i];
            a.scale = self.scale[i];
            a.bulge = self.bulge[i];
            a.skew = self.skew[i];
            a.trapezoid = self.trapezoid[i];
        }
        g.min_freq_khz = self.min_freq_khz;
        g.max_freq_khz = self.max_freq_khz;
        g.frame_speed = self.red_speed;
        g.max_speed = self.max_speed;
        g.red_dot_offset_x = self.red_offset.0;
        g.red_dot_offset_y = self.red_offset.1;
        g.red_dot_scale_x = self.red_scale.0;
        g.red_dot_scale_y = self.red_scale.1;
        g.tickle = self.tickle;
        g.fpk = self.fpk;
        g.cor = cor;
    }
}

/// EZCAD.CFG's work area (WORKSPACEWIDTH / HEIGHT), if it has one.
pub fn workspace(ezcad_cfg: &str) -> Option<(f64, f64)> {
    let get = |k: &str| ezcad_cfg.lines().find_map(|l| l.trim().strip_prefix(k).and_then(|v| v.trim().parse::<f64>().ok()));
    Some((get("WORKSPACEWIDTH=")?, get("WORKSPACEHEIGHT=")?)).filter(|(w, h)| *w > 0.0 && *h > 0.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::machine::{presets, GalvoSettings};
    use crate::plan::{Job, Mv, Section};

    /// The Omni 1 as the EZCAD used for the recording had it: a 150 mm field, no lens correction (the
    /// manufacturer's own file says 165 mm for that lens; the preset has that).
    fn omni() -> Machine {
        let mut m = presets().into_iter().find(|m| m.id == "commarker-omni1").unwrap();
        assert_eq!(m.galvo.field_size, 165.0);
        m.galvo.field_size = 150.0;
        m
    }

    fn hex(c: &[u8]) -> String {
        c.iter().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn words_as_recorded() {
        let k = 65536.0 / 150.0;
        assert_eq!([500.0, 1000.0, 3000.0, 4000.0].map(|s| speed_word(s, k)), [279, 558, 1675, 2233]);
        assert_eq!(period_word(30.0), 333);
        assert_eq!(period_word(40.0), 250);
        assert_eq!(hex(&cmd(0x1d, [0x07d0, 0x14, 1, 0, 0])), "1d00d0071400010000000000");
        assert_eq!(status(&[0, 0, 0x20, 0x8c, 9, 0, 0x20, 2]), Some(0x0220));
        // the rotary: speeds for 2.5 s a turn, acceleration, then the position (sign in bit 31)
        let [speed, accel, go] = rotary_move(-3200, 3200.0).unwrap();
        assert_eq!(speed, cmd(0x26, [300, 1422, 0, 0, 0]));
        assert_eq!(accel, cmd(0x27, [100, 0, 0, 0, 0]));
        assert_eq!(go, cmd(0x29, [3200, 0, 0, 0, 0]));
        assert_eq!(rotary_move(5, 3200.0).unwrap()[2], cmd(0x29, [5, 0x8000, 0, 0, 0]));
        assert_eq!(rotary_move(-70000, 3200.0).unwrap()[2], cmd(0x29, [0x1170, 1, 0, 0, 0]));
        assert_eq!(position(&[0, 0, 0xef, 0x6e, 0xf8, 0x72, 0x20, 2]), Some((0x6eef, 0x72f8)));
        assert_eq!(hex(&goto_after((0x6eef, 0x72f8))), "0d00f06ef972000000000000");
    }

    /// The recorded 20 mm square at 500 mm/s, 30 kHz: the same list, command for command, once the
    /// field puts the square's corners where the software did (word 2 = X, as the preset has it).
    #[test]
    fn square_burn_as_recorded() {
        let m = omni();
        // a 20 mm square in the middle of the 150 mm field, traced the way the recording went
        let (a, b) = (65.0, 85.0);
        let pts = [(a, a), (a, b), (b, b), (b, a), (a, a)];
        let mut moves = vec![Mv { x: pts[0].0, y: pts[0].1, rapid: true, power: 0.0, feed: 30000.0 }];
        for p in &pts[1..] {
            moves.push(Mv { x: p.0, y: p.1, rapid: false, power: 0.5, feed: 500.0 * 60.0 });
        }
        let mut layer = crate::model::Layer::default();
        layer.frequency_khz = 30.0;
        let job = Job { sections: vec![Section { layer, moves: moves.into(), depth: 0.0, repeat: 1 }], ..Default::default() };
        let l = encode_job(&job, &m);
        let got: Vec<String> = l.cmds.iter().map(|c| hex(c)).collect();
        let want = [
            "518000000000000000000000",
            "0a804d010000000000000000",
            "1e8043004300000000000000",
            "0b8090010000000000000000",
            "0680b9080000000000000000",
            "0c8017010000000000000000",
            "07802c010000000000000000",
            "088064000000000000000000",
            "0f800a000000000000000000",
            "0d8008000000000000000000",
        ];
        assert_eq!(&got[..want.len()], &want);
        // then a jump to one corner, four marks (the first without the "continuing" flag), the end
        // delay and the jump home
        let tail = &got[want.len()..];
        assert_eq!(tail.len(), 7, "{tail:?}");
        assert!(tail[0].starts_with("0180") && tail[0].ends_with("22180000"), "{}", tail[0]);
        assert!(tail[1].starts_with("0580") && tail[1].ends_with("000022220000"), "{}", tail[1]);
        for t in &tail[2..5] {
            assert!(t.starts_with("0580") && t.ends_with("008022220000"), "{t}");
        }
        assert_eq!(tail[5], "04801e000000000000000000");
        assert_eq!(tail[6], "018000800080000022180000");
        // the corners are the recorded ones (0x6eef / 0x9111)
        let corners: std::collections::BTreeSet<String> = tail[1..5].iter().map(|t| t[4..12].to_string()).collect();
        assert_eq!(corners.into_iter().collect::<Vec<_>>(), ["11911191", "1191ef6e", "ef6e1191", "ef6eef6e"]);
        // packed into one padded 3072-byte list
        let p = l.packed();
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].0.len(), 3072);
        assert_eq!(hex(&p[0].0[3060..]), "028000000000000000000000");
        let _ = GalvoSettings::default();
    }

    /// Fiber and MOPA (the published command list): Q-switch period, mark current and (MOPA) pulse width
    /// instead of the UV's recorded words, sent as the layer asks.
    #[test]
    fn mopa_sets_power_frequency_and_pulse() {
        let mut m = omni();
        m.kind = crate::machine::LaserKind::Mopa;
        let (a, b) = (65.0, 85.0);
        let mut moves = vec![Mv { x: a, y: a, rapid: true, power: 0.0, feed: 30000.0 }];
        moves.push(Mv { x: b, y: a, rapid: false, power: 0.8, feed: 1000.0 * 60.0 });
        moves.push(Mv { x: b, y: b, rapid: false, power: 0.1, feed: 1000.0 * 60.0 });
        let mut layer = crate::model::Layer::default();
        layer.frequency_khz = 40.0;
        layer.pulse_ns = 100.0;
        let job = Job { sections: vec![Section { layer, moves: moves.into(), depth: 0.0, repeat: 1 }], ..Default::default() };
        let words = |m: &Machine, op: u16| -> Vec<u16> {
            encode_job(&job, m).cmds.iter().filter(|c| u16::from_le_bytes([c[0], c[1]]) == op).map(|c| u16::from_le_bytes([c[2], c[3]])).collect()
        };
        assert_eq!(words(&m, 0x801b), vec![500, 500]); // 20000 / 40 kHz, in both blocks (one per power)
        assert_eq!(words(&m, 0x8012), vec![3276, 410]); // 80 % and 10 %, as asked
        assert_eq!(words(&m, 0x8026), vec![100, 100]);
        assert!(words(&m, 0x800a).is_empty() && words(&m, 0x800b).is_empty());
        m.kind = crate::machine::LaserKind::Fiber;
        assert!(words(&m, 0x8026).is_empty(), "a Q-switched fiber source has no pulse width setting");
        assert_eq!(fiber_mo(true)[..4], [0x33, 0, 1, 0]);
    }

    #[test]
    fn frame_as_recorded() {
        let m = omni();
        let mut l = frame_header(&m);
        let at = frame_loops(&mut l, &[(65.0, 65.0), (65.0, 85.0), (85.0, 85.0), (85.0, 65.0), (65.0, 65.0)], &m, (CENTRE, CENTRE), 2);
        let got: Vec<String> = l.cmds.iter().map(|c| hex(c)).collect();
        assert_eq!(got[0], "518000000000000000000000");
        assert_eq!(got[1], "06808b060000000000000000");
        assert_eq!(got[2], "0c808b060000000000000000");
        assert_eq!(got[3..7], ["078000000000000000000000", "088000000000000000000000", "0f8000000000000000000000", "0d8000000000000000000000"]);
        assert!(got[7].ends_with("000022180000"), "{}", got[7]);
        assert!(got[8..].iter().all(|g| g.starts_with("0180") && g.ends_with("000022220000")), "{got:?}");
        let e = frame_end(&m, at);
        assert_eq!(hex(&e.cmds[2]), "0d8020000000000000000000");
        // frames go out as full lists only, never padded
        let mut l = frame_header(&m);
        while l.cmds.len() < 600 {
            frame_loops(&mut l, &[(65.0, 65.0), (65.0, 85.0), (85.0, 85.0)], &m, (CENTRE, CENTRE), 10);
        }
        let n = l.cmds.len();
        let full = l.take_full();
        assert_eq!(full.len(), n / LIST_LEN);
        assert!(full.iter().all(|b| b.len() == 3072 && !b.chunks(12).any(|c| c[..2] == [0x02, 0x80])));
        assert_eq!(l.cmds.len(), n % LIST_LEN);
    }

    #[test]
    fn reads_a_markcfg_and_a_cor() {
        let text = "[LMC_CFG]\r\nFIELDSIZE=1.650000e+002\r\nGALVOX=1\r\nGALVONEGATE0=0\r\nGALVONEGATE1=1\r\nGALVOASPECT0=1.000000e+002\r\nMAXPWMFREQ=40000\r\nMINPWMFREQ=1000\r\nREDLIGHTSPEED=3.000000e+003\r\nENABLECORFILE=1\r\nCORFILE=E:\\Omni 1\\software15\\jcz15.cor\r\n";
        let c = MarkCfg::parse(text).unwrap();
        assert_eq!(c.field_size, 165.0);
        assert!(c.galvo2_is_x && !c.reverse[0] && c.reverse[1]);
        assert_eq!((c.min_freq_khz, c.max_freq_khz, c.red_speed), (1.0, 40.0, 3000.0));
        assert_eq!(c.cor_name.as_deref(), Some("jcz15.cor"));
        assert!(MarkCfg::parse("[X]\nA=1").is_err());
        // a made-up table: zero in the middle, +100 / −50 units at the right-hand column
        let mut b = b"JCZ_COR_2_1".to_vec();
        b.resize(0x1c, 0);
        b.extend_from_slice(&(65536.0f64 / 165.0).to_le_bytes());
        for j in 0..COR_N {
            for i in 0..COR_N {
                let (x, y) = if i == COR_N - 1 { (100i32, -50i32) } else { (0, 0) };
                let _ = j;
                b.extend_from_slice(&x.to_le_bytes());
                b.extend_from_slice(&y.to_le_bytes());
            }
        }
        b.extend_from_slice(&[0; 4]);
        let t = CorTable::parse(&b).unwrap();
        assert!((t.field_mm() - 165.0).abs() < 1e-9);
        assert_eq!(t.apply(32768.0, 32768.0), (32768.0, 32768.0));
        assert_eq!(t.apply(65536.0, 1000.0), (65436.0, 1050.0));
        // halfway into the last grid cell: half the offset
        let (u, v) = t.apply(65536.0 - 512.0, 0.0);
        assert!((u - (65024.0 - 50.0)).abs() < 1e-9 && (v - 25.0).abs() < 1e-9, "{u} {v}");
        // a laser with the 165 mm field: 397.2 units per mm, a 20 mm square ±3972 units
        let mut m = omni();
        c.apply(&mut m.galvo, None);
        assert!((units_per_mm(&m) - 397.18).abs() < 0.01);
        assert_eq!(workspace("X=1\r\nWORKSPACEWIDTH=1.500000e+002\r\nWORKSPACEHEIGHT=1.500000e+002\r\n"), Some((150.0, 150.0)));
    }

    #[test]
    fn corrections_follow_the_mirrors_and_are_taken_away() {
        // a table that says the first mirror throws everything +100 units: the correction sends it 100 short
        let t = CorTable { units_per_mm: 65536.0 / 150.0, dx: vec![100; COR_N * COR_N], dy: vec![0; COR_N * COR_N] };
        let mut m = omni();
        m.galvo.correction = None;
        let at = |m: &Machine| to_units(&crate::bsl::Field::with_units_per_mm(m, units_per_mm(m)), m, (75.0, 75.0));
        for g2x in [true, false] {
            m.galvo.galvo2_is_x = g2x;
            m.galvo.cor = None;
            let a = at(&m);
            m.galvo.cor = Some(t.clone());
            let b = at(&m);
            assert_eq!((b.0 as i32 - a.0 as i32, b.1 as i32 - a.1 as i32), (-100, 0), "galvo2_is_x {g2x}");
        }
    }

    #[test]
    fn pilights_field_calibration_goes_before_the_manufacturers_table() {
        use crate::galvo_cal::FieldCorrection;
        // a calibration that sends everything 10 % further out left–right
        let mut px = vec![0.0; 10];
        let mut py = vec![0.0; 10];
        px[1] = 1.1 * 60.0;
        py[2] = 60.0;
        let fc = FieldCorrection { on: true, hx: 60.0, hy: 60.0, px, py, ..Default::default() };
        let t = CorTable { units_per_mm: 65536.0 / 150.0, dx: vec![100; COR_N * COR_N], dy: vec![0; COR_N * COR_N] };
        let mut m = omni();
        m.galvo.galvo2_is_x = false;
        let p = (m.bed_w / 2.0 + 30.0, m.bed_h / 2.0);
        let at = |m: &Machine| to_units(&crate::bsl::Field::with_units_per_mm(m, units_per_mm(m)), m, p);
        for cor in [None, Some(t)] {
            m.galvo.cor = cor.clone();
            m.galvo.correction = None;
            let plain = at(&m);
            m.galvo.correction = Some(fc.clone());
            let cal = at(&m);
            // the calibration stretches the move from the middle; the table's shift stays on top of it
            let shift = if cor.is_some() { -100.0 } else { 0.0 };
            let from_mid = |u: u16| u as f64 - 32768.0 - shift;
            assert!((from_mid(cal.0) - 1.1 * from_mid(plain.0)).abs() < 2.0, "{cor:?} {plain:?} {cal:?}", cor = cor.is_some());
            assert_eq!(cal.1, plain.1);
            // removed in the Advanced tab: as before
            m.galvo.correction = None;
            assert_eq!(at(&m), plain);
        }
        // with a calibration, long lines are cut finer so they bend with it
        m.galvo.cor = None;
        m.galvo.correction = Some(fc);
        assert!(max_piece(&m, units_per_mm(&m)) < 30000.0);
    }

    #[test]
    fn the_frame_follows_the_red_dot_settings() {
        let mut m = omni();
        let sq = [(65.0, 65.0), (65.0, 85.0), (85.0, 85.0), (85.0, 65.0), (65.0, 65.0)];
        let trace = |m: &Machine| {
            let mut l = frame_header(m);
            frame_loops(&mut l, &sq, m, (CENTRE, CENTRE), 1);
            l.cmds
        };
        let plain = trace(&m);
        m.galvo.red_dot_offset_x = 1.0;
        let moved = trace(&m);
        assert_ne!(plain, moved);
        // a burn is the same
        let f = crate::bsl::Field::with_units_per_mm(&m, units_per_mm(&m));
        let burn = to_units(&f, &m, (65.0, 65.0));
        m.galvo.red_dot_offset_x = 0.0;
        assert_eq!(burn, to_units(&f, &m, (65.0, 65.0)));
    }

    #[test]
    fn a_layer_can_bring_its_own_delays() {
        let m = omni();
        let line = |y: f64| vec![Mv { x: 60.0, y, rapid: true, power: 0.0, feed: 0.0 }, Mv { x: 80.0, y, rapid: false, power: 0.5, feed: 500.0 * 60.0 }, Mv { x: 80.0, y: y + 5.0, rapid: false, power: 0.5, feed: 500.0 * 60.0 }];
        let plain = crate::model::Layer { frequency_khz: 30.0, ..Default::default() };
        let own = crate::model::Layer { galvo_delays: Some(crate::model::GalvoDelays { laser_on: Some(150.0), laser_off: None, polygon: Some(250.0) }), ..plain.clone() };
        let job = Job { sections: vec![Section { layer: plain.clone(), moves: line(60.0).into(), depth: 0.0, repeat: 1 }, Section { layer: own, moves: line(70.0).into(), depth: 0.0, repeat: 1 }, Section { layer: plain, moves: line(80.0).into(), depth: 0.0, repeat: 1 }], ..Default::default() };
        let words = |op: u16| -> Vec<u16> { encode_job(&job, &m).cmds.iter().filter(|c| u16::from_le_bytes([c[0], c[1]]) == op).map(|c| u16::from_le_bytes([c[2], c[3]])).collect() };
        let t = Timing::of(&m);
        // a settings block per change: the laser's, the layer's (on 150 µs, corner 25 tens), the laser's again
        assert_eq!(words(0x8007), vec![t.on_delay, 150, t.on_delay]);
        assert_eq!(words(0x800f), vec![t.polygon_delay, 25, t.polygon_delay]);
        assert_eq!(words(0x8008), vec![t.off_delay; 3]);
    }

    #[test]
    fn the_calibration_saves_as_a_cor_that_aims_the_same() {
        use crate::galvo_cal::FieldCorrection;
        // a calibration that sends everything 2 % further out left–right and 1 mm down, over the middle 100 mm
        let mut px = vec![0.0; 10];
        let mut py = vec![0.0; 10];
        px[1] = 1.02 * 50.0;
        py[0] = 1.0;
        py[2] = 50.0;
        let fc = FieldCorrection { on: true, hx: 50.0, hy: 50.0, px, py, ..Default::default() };
        let mut m = omni();
        m.galvo.cor = None;
        m.galvo.offset_x = 1.5;
        m.galvo.angle = 2.0;
        assert!(cor_with_calibration(&m).is_err());
        m.galvo.correction = Some(fc);
        let t = cor_with_calibration(&m).unwrap();
        let bytes = t.to_bytes();
        assert_eq!(bytes.len(), 33840);
        let back = CorTable::parse(&bytes).unwrap();
        assert_eq!(back, t);
        // the table on the plain settings lands where PiLight's calibration does, within a unit or two
        let mut plain = m.clone();
        plain.galvo.correction = None;
        plain.galvo.cor = Some(back);
        let f = |m: &Machine| crate::bsl::Field::with_units_per_mm(m, units_per_mm(m));
        for p in [(m.bed_w / 2.0, m.bed_h / 2.0), (40.0, 50.0), (120.0, 30.0), (70.0, 110.0)] {
            let (a, b) = (to_units(&f(&m), &m, p), to_units(&f(&plain), &plain, p));
            assert!((a.0 as i32 - b.0 as i32).abs() <= 2 && (a.1 as i32 - b.1 as i32).abs() <= 2, "{p:?} {a:?} {b:?}");
        }
        // and with the manufacturer's table loaded too, both go into the one file
        let old = CorTable { units_per_mm: units_per_mm(&m), dx: vec![100; COR_N * COR_N], dy: vec![-40; COR_N * COR_N] };
        m.galvo.cor = Some(old.clone());
        // a correction file by itself is saved as it is
        assert_eq!(cor_with_calibration(&Machine { galvo: crate::machine::GalvoSettings { correction: None, ..m.galvo.clone() }, ..m.clone() }).unwrap(), old);
        plain.galvo.cor = Some(cor_with_calibration(&m).unwrap());
        let p = (60.0, 90.0);
        let (a, b) = (to_units(&f(&m), &m, p), to_units(&f(&plain), &plain, p));
        assert!((a.0 as i32 - b.0 as i32).abs() <= 2 && (a.1 as i32 - b.1 as i32).abs() <= 2, "{a:?} {b:?}");
    }

    /// `PILIGHT_COR=<file.cor> cargo test -p pilight-core read_a_real_cor -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn read_a_real_cor() {
        let b = std::fs::read(std::env::var("PILIGHT_COR").unwrap()).unwrap();
        let t = CorTable::parse(&b).unwrap();
        // written back, byte for byte the same file
        assert!(t.to_bytes() == b, "to_bytes differs from the file");
        println!("field {:.3} mm; middle {:?}; corners {:?}", t.field_mm(), t.apply(32768.0, 32768.0), [t.apply(0.0, 0.0), t.apply(65536.0, 65536.0)]);
    }
}
