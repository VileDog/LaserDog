//! A virtual GRBL 1.1 laser controller.
//!
//! It speaks the real GRBL serial protocol (`ok` / `error:N` / `ALARM:N`,
//! `<Idle|MPos:…|FS:…>` status reports, `$$` settings, `$J=` jogging, the
//! `?` `!` `~` Ctrl-X realtime commands) and moves a simulated head in real
//! time, reporting every laser-on segment so a UI can render the burn.
//! Feed it bytes with [`Emulator::feed`], advance time with
//! [`Emulator::tick`], and read replies with [`Emulator::take_output`].

use std::collections::{BTreeMap, VecDeque};

use serde::Serialize;

const PLANNER_BLOCKS: usize = 16;
pub const RX_BUFFER: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum State {
    Idle,
    Run,
    Hold,
    Jog,
    Alarm,
    Home,
}

impl State {
    fn label(self) -> &'static str {
        match self {
            State::Idle => "Idle",
            State::Run => "Run",
            State::Hold => "Hold:0",
            State::Jog => "Jog",
            State::Alarm => "Alarm",
            State::Home => "Home",
        }
    }
}

/// A laser-on movement in machine coordinates. `power` is 0..1 of `$30`.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct Burn {
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    pub power: f32,
    /// mm/min
    pub feed: f32,
    /// third axis (Z, or the A rotary axis) at the start and end
    pub z0: f32,
    pub z1: f32,
}

#[derive(Clone, Copy, Debug)]
enum Block {
    Line { to: [f64; 3], feed: f64, power: f64, laser: bool, jog: bool },
    Dwell(f64),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Spindle {
    Off,
    Cw,
    Ccw,
}

#[derive(Clone, Debug, Serialize)]
pub struct Snapshot {
    pub state: State,
    pub mpos: [f64; 3],
    pub feed: f64,
    pub power: f64,
    pub laser_on: bool,
    pub air: bool,
}

pub struct Emulator {
    pub settings: BTreeMap<u32, f64>,
    /// `$H` homes even with homing switched off (`$22` = 0), so there's no lock at start-up as with it on
    pub always_homes: bool,
    state: State,
    pos: [f64; 3],
    wco: [f64; 3],
    // modal state
    motion: u8,
    absolute: bool,
    inches: bool,
    feed: f64,
    s: f64,
    spindle: Spindle,
    air: bool,
    // buffers
    rx: Vec<u8>,
    lines: VecDeque<String>,
    blocks: VecDeque<Block>,
    progress: f64,
    seg_start: [f64; 3],
    out: String,
    burns: Vec<Burn>,
    cur_feed: f64,
    cur_power: f64,
    laser_on: bool,
    /// speed and power in % of the program's (GRBL's overrides)
    over: [i32; 2],
}

impl Emulator {
    pub fn new(bed_w: f64, bed_h: f64, max_rate: f64) -> Self {
        let mut s = BTreeMap::new();
        for (k, v) in [
            (0, 10.0), (1, 25.0), (2, 0.0), (3, 0.0), (4, 0.0), (5, 0.0), (6, 0.0), (10, 1.0),
            (11, 0.010), (12, 0.002), (13, 0.0), (20, 0.0), (21, 0.0), (22, 0.0), (23, 0.0),
            (24, 25.0), (25, 500.0), (26, 250.0), (27, 1.0), (30, 1000.0), (31, 0.0), (32, 1.0),
            (100, 80.0), (101, 80.0), (102, 80.0), (110, max_rate), (111, max_rate), (112, 500.0),
            (120, 1000.0), (121, 1000.0), (122, 10.0), (130, bed_w), (131, bed_h), (132, 50.0),
        ] {
            s.insert(k, v);
        }
        let mut e = Self {
            settings: s,
            always_homes: false,
            state: State::Idle,
            pos: [0.0; 3],
            wco: [0.0; 3],
            motion: 0,
            absolute: true,
            inches: false,
            feed: 0.0,
            s: 0.0,
            spindle: Spindle::Off,
            air: false,
            rx: Vec::new(),
            lines: VecDeque::new(),
            blocks: VecDeque::new(),
            progress: 0.0,
            seg_start: [0.0; 3],
            out: String::new(),
            burns: Vec::new(),
            cur_feed: 0.0,
            cur_power: 0.0,
            laser_on: false,
            over: [100, 100],
        };
        e.welcome();
        e
    }

    fn set(&self, k: u32) -> f64 {
        *self.settings.get(&k).unwrap_or(&0.0)
    }

    fn welcome(&mut self) {
        self.out.push_str("\r\nGrbl 1.1h ['$' for help]\r\n");
        if self.set(22) != 0.0 {
            self.state = State::Alarm;
            self.out.push_str("[MSG:'$H'|'$X' to unlock]\r\n");
        }
    }

    pub fn snapshot(&self) -> Snapshot {
        Snapshot {
            state: self.state,
            mpos: self.pos,
            feed: self.cur_feed,
            power: self.cur_power,
            laser_on: self.laser_on,
            air: self.air,
        }
    }

    pub fn take_output(&mut self) -> String {
        std::mem::take(&mut self.out)
    }

    pub fn take_burns(&mut self) -> Vec<Burn> {
        std::mem::take(&mut self.burns)
    }

    pub fn is_busy(&self) -> bool {
        !self.blocks.is_empty() || !self.lines.is_empty()
    }

    // ------------------------------------------------------------ input

    pub fn feed(&mut self, bytes: &[u8]) {
        for &b in bytes {
            match b {
                b'?' => self.status_report(),
                b'!' => {
                    if matches!(self.state, State::Run | State::Jog) {
                        self.state = State::Hold;
                    }
                }
                b'~' => {
                    if self.state == State::Hold {
                        self.state = State::Run;
                    }
                }
                0x18 => self.soft_reset(),
                0x85 => {
                    if self.state == State::Jog {
                        self.blocks.retain(|b| !matches!(b, Block::Line { jog: true, .. }));
                        self.progress = 0.0;
                        self.state = State::Idle;
                    }
                }
                0x90..=0x94 => self.override_by(0, b - 0x90),
                0x99..=0x9d => self.override_by(1, b - 0x99),
                0x80..=0xff => {} // other realtime overrides: accepted, ignored
                b'\n' => {
                    let line = String::from_utf8_lossy(&self.rx).trim().to_string();
                    self.rx.clear();
                    self.lines.push_back(line);
                }
                b'\r' => {}
                _ => self.rx.push(b),
            }
        }
        self.pump_lines();
    }

    /// GRBL's five steps: back to 100%, +10, -10, +1, -1; from 10 to 200%.
    fn override_by(&mut self, which: usize, step: u8) {
        self.over[which] = match step {
            0 => 100,
            s => (self.over[which] + [10, -10, 1, -1][s as usize - 1]).clamp(10, 200),
        };
    }

    fn soft_reset(&mut self) {
        self.over = [100, 100];
        let moving = !self.blocks.is_empty() && self.state != State::Idle;
        self.blocks.clear();
        self.lines.clear();
        self.rx.clear();
        self.progress = 0.0;
        self.spindle = Spindle::Off;
        self.air = false;
        self.laser_on = false;
        self.cur_feed = 0.0;
        self.cur_power = 0.0;
        self.motion = 0;
        self.absolute = true;
        self.state = State::Idle;
        if moving {
            self.state = State::Alarm;
            self.out.push_str("ALARM:3\r\n");
        }
        self.welcome();
        if moving {
            self.out.push_str("[MSG:Reset to continue]\r\n");
        }
    }

    fn status_report(&mut self) {
        let free = PLANNER_BLOCKS.saturating_sub(self.blocks.len());
        let rx_free = RX_BUFFER.saturating_sub(self.rx.len() + self.lines.iter().map(|l| l.len() + 1).sum::<usize>());
        let s = format!(
            "<{}|MPos:{:.3},{:.3},{:.3}|Bf:{},{}|FS:{:.0},{:.0}|WCO:{:.3},{:.3},{:.3}|Ov:{},100,{}>\r\n",
            self.state.label(),
            self.pos[0], self.pos[1], self.pos[2],
            free, rx_free,
            self.cur_feed, self.cur_power * self.set(30),
            self.wco[0], self.wco[1], self.wco[2],
            self.over[0], self.over[1],
        );
        self.out.push_str(&s);
    }

    /// Parse queued lines while the planner has room (this is what makes the
    /// host's character-counting flow control behave like a real board).
    fn pump_lines(&mut self) {
        // homing: what comes after $H waits until the head is home
        while self.blocks.len() < PLANNER_BLOCKS && self.state != State::Home {
            let Some(line) = self.lines.pop_front() else { break };
            match self.exec_line(&line) {
                Ok(()) if self.state == State::Home => {} // answered once home (`tick`)
                Ok(()) => self.out.push_str("ok\r\n"),
                Err(code) => self.out.push_str(&format!("error:{code}\r\n")),
            }
        }
    }

    // ------------------------------------------------------------ commands

    fn exec_line(&mut self, raw: &str) -> Result<(), u8> {
        let line = strip_comments(raw);
        if line.is_empty() {
            return Ok(());
        }
        if let Some(cmd) = line.strip_prefix('$') {
            return self.system(cmd);
        }
        if self.state == State::Alarm {
            return Err(9);
        }
        self.gcode(&line, false)
    }

    fn system(&mut self, cmd: &str) -> Result<(), u8> {
        match cmd {
            "" => {
                self.out.push_str("[HLP:$$ $# $G $I $N $x=val $Nx=line $J=line $SLP $C $X $H ~ ! ? ctrl-x]\r\n");
                Ok(())
            }
            "$" => {
                let lines: Vec<String> =
                    self.settings.iter().map(|(k, v)| format!("${k}={}\r\n", fmt_setting(*v))).collect();
                lines.iter().for_each(|l| self.out.push_str(l));
                Ok(())
            }
            "I" => {
                self.out.push_str("[VER:1.1h.20190825:PiLight Virtual Laser]\r\n[OPT:VL,15,128]\r\n");
                Ok(())
            }
            "G" => {
                let m = format!(
                    "[GC:G{} G54 G17 {} {} G94 {} {} T0 F{:.0} S{:.0}]\r\n",
                    self.motion,
                    if self.inches { "G20" } else { "G21" },
                    if self.absolute { "G90" } else { "G91" },
                    match self.spindle { Spindle::Off => "M5", Spindle::Cw => "M3", Spindle::Ccw => "M4" },
                    if self.air { "M8" } else { "M9" },
                    self.feed,
                    self.s
                );
                self.out.push_str(&m);
                Ok(())
            }
            "#" => {
                self.out.push_str("[G54:0.000,0.000,0.000]\r\n[G92:0.000,0.000,0.000]\r\n[TLO:0.000]\r\n[PRB:0.000,0.000,0.000:0]\r\n");
                Ok(())
            }
            "N" => Ok(()),
            "X" => {
                if self.state == State::Alarm {
                    self.state = State::Idle;
                    self.out.push_str("[MSG:Caution: Unlocked]\r\n");
                }
                Ok(())
            }
            "H" => {
                if self.set(22) == 0.0 && !self.always_homes {
                    return Err(5);
                }
                if !matches!(self.state, State::Idle | State::Alarm) {
                    return Err(8);
                }
                // Simulated homing: the head travels to machine zero, beam off.
                self.state = State::Home;
                self.blocks.clear();
                self.progress = 0.0;
                self.blocks.push_back(Block::Line { to: [0.0; 3], feed: self.set(110), power: 0.0, laser: false, jog: false });
                Ok(())
            }
            "C" | "SLP" | "L" => Ok(()), // $L: xTool S1 setup
            _ => {
                if let Some(j) = cmd.strip_prefix("J=") {
                    if !matches!(self.state, State::Idle | State::Jog) {
                        return Err(8);
                    }
                    return self.gcode(j, true);
                }
                if let Some((k, v)) = cmd.split_once('=') {
                    let k: u32 = k.parse().map_err(|_| 3)?;
                    let v: f64 = v.parse().map_err(|_| 2)?;
                    if !self.settings.contains_key(&k) {
                        return Err(3);
                    }
                    self.settings.insert(k, v);
                    return Ok(());
                }
                Err(3)
            }
        }
    }

    fn gcode(&mut self, line: &str, jog: bool) -> Result<(), u8> {
        let words = parse_words(line)?;
        let mut target: [Option<f64>; 3] = [None; 3];
        let (mut i, mut j) = (0.0, 0.0);
        let mut p = 0.0;
        let mut motion = if jog { 1 } else { self.motion };
        let mut absolute = self.absolute;
        let mut feed = if jog { 0.0 } else { self.feed };
        let mut dwell = false;
        let mut motion_word = false;
        let mut g92 = false;
        let mut vendor_params = false;

        for &(l, v) in &words {
            match l {
                'G' => match (v * 10.0).round() as i32 {
                    0 => { motion = 0; motion_word = true }
                    10 => { motion = 1; motion_word = true }
                    20 => { motion = 2; motion_word = true }
                    30 => { motion = 3; motion_word = true }
                    40 => dwell = true,
                    170 | 540 | 940 | 400 | 490 | 800 | 610 | 640 => {}
                    200 => self.inches = true,
                    210 => self.inches = false,
                    900 => absolute = true,
                    910 => absolute = false,
                    530 => {} // machine coords: wco is zero unless G92 used
                    920 => g92 = true,
                    921 => self.wco = [0.0; 3],
                    _ => return Err(20),
                },
                'M' => match v as i32 {
                    0 | 1 => {}
                    2 | 30 => {
                        self.spindle = Spindle::Off;
                        self.air = false;
                    }
                    3 => self.spindle = Spindle::Cw,
                    4 => self.spindle = Spindle::Ccw,
                    5 => self.spindle = Spindle::Off,
                    7 | 8 => self.air = true,
                    9 => self.air = false,
                    // xTool setup codes (D1 series / S1): accepted and ignored.
                    // M205 / M110 carry X/Y/Z *parameters*, not a move.
                    205 | 110 => vendor_params = true,
                    28 => {
                        self.pos = [0.0; 3];
                        vendor_params = true;
                    }
                    15 | 17 | 18 | 22 | 96 | 101 | 102 | 106 | 108 | 109 | 111 | 207 | 802 => {}
                    _ => return Err(20),
                },
                'X' => target[0] = Some(v),
                'Y' => target[1] = Some(v),
                'Z' => target[2] = Some(v),
                // 4th (rotary) axis: simulated on the unused Z slot
                'A' => target[2] = Some(v),
                'F' => feed = v,
                'S' => self.s = v.max(0.0),
                'I' => i = v,
                'J' => j = v,
                'P' => p = v,
                'N' | 'T' => {}
                _ => return Err(20),
            }
        }
        if !jog {
            self.absolute = absolute;
            self.feed = feed;
            self.motion = motion;
        }
        let k = if self.inches { 25.4 } else { 1.0 };
        if dwell {
            self.blocks.push_back(Block::Dwell(p));
            return Ok(());
        }
        if vendor_params {
            return Ok(());
        }
        if g92 {
            for a in 0..3 {
                if let Some(v) = target[a] {
                    self.wco[a] = self.end_pos()[a] - v * k;
                }
            }
            return Ok(());
        }
        if target.iter().all(|t| t.is_none()) {
            if jog {
                return Err(16);
            }
            let _ = motion_word;
            return Ok(());
        }
        let start = self.end_pos();
        let mut to = start;
        for a in 0..3 {
            if let Some(v) = target[a] {
                to[a] = if absolute { v * k + self.wco[a] } else { start[a] + v * k };
            }
        }
        if self.set(20) != 0.0 || jog {
            let lim = [self.set(130), self.set(131), self.set(132)];
            let out = (0..2).any(|a| to[a] < -1e-6 || to[a] > lim[a] + 1e-6);
            if out && jog {
                return Err(15);
            }
            if out {
                self.blocks.clear();
                self.lines.clear();
                self.state = State::Alarm;
                self.out.push_str("ALARM:2\r\n");
                return Err(9);
            }
        }
        let laser_mode = self.set(32) != 0.0;
        let power = if self.spindle == Spindle::Off { 0.0 } else { (self.s / self.set(30).max(1.0)).min(1.0) };
        if motion == 0 {
            self.blocks.push_back(Block::Line { to, feed: self.set(110), power: 0.0, laser: false, jog });
        } else {
            if feed <= 0.0 {
                return Err(22);
            }
            let f = feed * k;
            let f = f.min(self.set(110));
            let laser = !laser_mode || power > 0.0;
            if motion == 1 {
                self.blocks.push_back(Block::Line { to, feed: f, power, laser: laser && power > 0.0, jog });
            } else {
                // arcs: flatten into short chords
                let c = [start[0] + i * k, start[1] + j * k];
                let r = ((start[0] - c[0]).powi(2) + (start[1] - c[1]).powi(2)).sqrt();
                if r < 1e-9 {
                    return Err(33);
                }
                // GRBL rejects arcs whose end point is not on the same radius
                let r_end = ((to[0] - c[0]).powi(2) + (to[1] - c[1]).powi(2)).sqrt();
                if (r - r_end).abs() > 0.005 && (r - r_end).abs() > 0.001 * r {
                    return Err(33);
                }
                let a0 = (start[1] - c[1]).atan2(start[0] - c[0]);
                let mut a1 = (to[1] - c[1]).atan2(to[0] - c[0]);
                let cw = motion == 2;
                if cw && a1 >= a0 - 1e-9 {
                    a1 -= std::f64::consts::TAU;
                }
                if !cw && a1 <= a0 + 1e-9 {
                    a1 += std::f64::consts::TAU;
                }
                let sweep = a1 - a0;
                let n = ((sweep.abs() * r) / 0.5).ceil().max(2.0) as usize;
                for s in 1..=n {
                    let a = a0 + sweep * s as f64 / n as f64;
                    let pt = if s == n { to } else { [c[0] + r * a.cos(), c[1] + r * a.sin(), to[2]] };
                    self.blocks.push_back(Block::Line { to: pt, feed: f, power, laser: power > 0.0, jog });
                }
            }
        }
        if self.state == State::Idle {
            self.state = if jog { State::Jog } else { State::Run };
        }
        Ok(())
    }

    fn end_pos(&self) -> [f64; 3] {
        self.blocks
            .iter()
            .rev()
            .find_map(|b| if let Block::Line { to, .. } = b { Some(*to) } else { None })
            .unwrap_or(self.pos)
    }

    // ------------------------------------------------------------ motion

    /// Advance simulated time by `dt` seconds.
    pub fn tick(&mut self, dt: f64) {
        let mut remaining = dt;
        if matches!(self.state, State::Hold | State::Alarm) {
            self.laser_on = false;
            self.cur_feed = 0.0;
            return;
        }
        while remaining > 1e-12 {
            let Some(&block) = self.blocks.front() else { break };
            match block {
                Block::Dwell(t) => {
                    let used = (t - self.progress).min(remaining);
                    self.progress += used;
                    remaining -= used;
                    self.laser_on = false;
                    if self.progress >= t - 1e-12 {
                        self.blocks.pop_front();
                        self.progress = 0.0;
                    }
                }
                Block::Line { to, feed, power, laser, jog } => {
                    let feed = if jog { feed } else { (feed * self.over[0] as f64 / 100.0).min(self.set(110)) };
                    let power = (power * self.over[1] as f64 / 100.0).min(1.0);
                    if self.progress == 0.0 {
                        self.seg_start = self.pos;
                    }
                    let from = self.seg_start;
                    let len = ((to[0] - from[0]).powi(2) + (to[1] - from[1]).powi(2) + (to[2] - from[2]).powi(2)).sqrt();
                    let v = (feed / 60.0).max(0.01);
                    let step = (len - self.progress).min(v * remaining).max(0.0);
                    let before = self.pos;
                    self.progress += step;
                    remaining -= step / v;
                    let t = if len > 0.0 { self.progress / len } else { 1.0 };
                    for a in 0..3 {
                        self.pos[a] = from[a] + (to[a] - from[a]) * t;
                    }
                    self.cur_feed = feed;
                    self.cur_power = if laser { power } else { 0.0 };
                    self.laser_on = laser;
                    if laser && step > 0.0 {
                        self.burns.push(Burn {
                            x0: before[0] as f32,
                            y0: before[1] as f32,
                            x1: self.pos[0] as f32,
                            y1: self.pos[1] as f32,
                            power: power as f32,
                            feed: feed as f32,
                            z0: before[2] as f32,
                            z1: self.pos[2] as f32,
                        });
                    }
                    if self.progress >= len - 1e-9 {
                        self.pos = to;
                        self.blocks.pop_front();
                        self.progress = 0.0;
                    }
                }
            }
            self.pump_lines();
        }
        if self.blocks.is_empty() {
            self.laser_on = false;
            self.cur_feed = 0.0;
            self.cur_power = 0.0;
            if matches!(self.state, State::Run | State::Jog) {
                self.state = State::Idle;
            }
            if self.state == State::Home {
                self.state = State::Idle;
                self.out.push_str("ok\r\n");
            }
        }
        self.pump_lines();
    }
}

fn fmt_setting(v: f64) -> String {
    if v.fract() == 0.0 { format!("{v:.0}") } else { format!("{v:.3}") }
}

fn strip_comments(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut depth = 0;
    for c in s.chars() {
        match c {
            ';' if depth == 0 => break,
            '(' => depth += 1,
            ')' => depth = (depth - 1).max(0),
            c if depth == 0 && !c.is_whitespace() => out.push(c.to_ascii_uppercase()),
            _ => {}
        }
    }
    out
}

fn parse_words(s: &str) -> Result<Vec<(char, f64)>, u8> {
    let b = s.as_bytes();
    let mut i = 0;
    let mut out = Vec::new();
    while i < b.len() {
        let l = b[i] as char;
        if !l.is_ascii_alphabetic() {
            return Err(1);
        }
        i += 1;
        let st = i;
        while i < b.len() && (b[i].is_ascii_digit() || b[i] == b'.' || b[i] == b'-' || b[i] == b'+') {
            i += 1;
        }
        let v: f64 = s[st..i].parse().map_err(|_| 2)?;
        out.push((l, v));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(e: &mut Emulator, s: &str) -> String {
        e.feed(s.as_bytes());
        e.take_output()
    }

    #[test]
    fn welcome_ok_and_status() {
        let mut e = Emulator::new(400.0, 400.0, 6000.0);
        assert!(e.take_output().contains("Grbl 1.1h"));
        assert_eq!(run(&mut e, "G21 G90\n"), "ok\r\n");
        assert!(run(&mut e, "?").starts_with("<Idle|MPos:0.000,0.000,0.000"));
        assert_eq!(run(&mut e, "G1 X10\n"), "error:22\r\n");
        assert_eq!(run(&mut e, "Q5\n"), "error:20\r\n");
    }

    #[test]
    fn burns_square_in_time() {
        let mut e = Emulator::new(400.0, 400.0, 6000.0);
        e.take_output();
        run(&mut e, "M4 S0\nG0 X10 Y10\nG1 X20 S500 F600\nX20 Y20\nM5\n");
        // 10 mm rapid @6000 + 20 mm @600mm/min = 0.1 s + 2 s
        for _ in 0..250 {
            e.tick(0.01);
        }
        let burns = e.take_burns();
        let len: f32 = burns.iter().map(|b| ((b.x1 - b.x0).powi(2) + (b.y1 - b.y0).powi(2)).sqrt()).sum();
        assert!((len - 20.0).abs() < 0.01, "{len}");
        assert!(burns.iter().all(|b| (b.power - 0.5).abs() < 1e-6));
        assert!(run(&mut e, "?").contains("<Idle|MPos:20.000,20.000"));
    }

    #[test]
    fn reset_while_moving_alarms() {
        let mut e = Emulator::new(400.0, 400.0, 6000.0);
        e.take_output();
        run(&mut e, "G1 X300 F100\n");
        e.tick(0.1);
        let out = run(&mut e, "\x18");
        assert!(out.contains("ALARM:3"));
        assert_eq!(run(&mut e, "G0 X0\n"), "error:9\r\n");
        assert!(run(&mut e, "$X\n").contains("Unlocked"));
    }

    #[test]
    fn homes() {
        let mut e = Emulator::new(400.0, 400.0, 6000.0);
        e.take_output();
        assert_eq!(run(&mut e, "$H\n"), "error:5\r\n", "homing switched off, as on a real board");
        e.always_homes = true;
        run(&mut e, "M4 S500\nG0 X100\n");
        assert_eq!(run(&mut e, "$H\n"), "error:8\r\n", "not while it moves");
        e.tick(2.0);
        e.take_output();
        // 100 mm at 6000 mm/min takes 1 s; the answer, and the next line, wait for it
        assert_eq!(run(&mut e, "$H\nG0 X5\n"), "");
        e.tick(0.5);
        assert!(run(&mut e, "?").starts_with("<Home|MPos:50.000,0.000"));
        e.tick(0.6);
        assert_eq!(e.take_output(), "ok\r\nok\r\n");
        e.tick(1.0);
        assert!(run(&mut e, "?").starts_with("<Idle|MPos:5.000,0.000"));
        assert!(e.take_burns().is_empty(), "the beam is off");
        // an alarm (a Stop while moving) is cleared by homing
        run(&mut e, "G0 X300\n");
        e.tick(0.1);
        run(&mut e, "\x18");
        run(&mut e, "$H\n");
        e.tick(5.0);
        assert!(run(&mut e, "?").contains("<Idle|MPos:0.000,0.000"));
    }

    #[test]
    fn accepts_xtool_setup_codes() {
        let mut e = Emulator::new(430.0, 400.0, 6000.0);
        e.take_output();
        for l in ["M17 S1", "M207 S1", "M106 S0", "M205 X430 Y400", "M101", "G92 X0 Y0", "$L", "M109 S1", "M96 S0", "M110 X1Y1Z1", "M7 S1", "M18"] {
            assert_eq!(run(&mut e, &format!("{l}\n")), "ok\r\n", "{l}");
        }
        // M205 / M110 parameters must not have moved the head
        assert!(run(&mut e, "?").contains("MPos:0.000,0.000,0.000"));
    }

    /// a held arrow: short jogs one after the other, ended by a jog cancel (PiLight#178)
    #[test]
    fn manual_fire_jogs_inherit_power_until_switched_off() {
        let mut e = Emulator::new(100.0, 100.0, 6000.0);
        e.take_output();
        let step = "$J=G91 G21 X2.000 Y0.000 F600\n";
        run(&mut e, "M3 S0\nG1 F100 S10\n");
        run(&mut e, step);
        e.tick(0.5);
        let burns = e.take_burns();
        assert!(!burns.is_empty());
        assert!(burns.iter().all(|b| (b.power - 0.01).abs() < 1e-6));
        run(&mut e, "S0\nG0\nM5\n");
        run(&mut e, step);
        e.tick(0.5);
        assert!(e.take_burns().is_empty());
    }

    #[test]
    fn a_held_jog_stops_at_the_cancel() {
        let mut e = Emulator::new(100.0, 100.0, 6000.0);
        e.take_output();
        run(&mut e, "$J=G91 G21 X5.000 Y0.000 F3000\n$J=G91 G21 X5.000 Y0.000 F3000\n$J=G91 G21 X5.000 Y0.000 F3000\n");
        e.tick(0.15); // 7.5 mm at 50 mm/s
        e.feed(&[0x85]);
        e.tick(1.0);
        assert!(run(&mut e, "?").contains("<Idle|MPos:7.500,"), "it stops there");
        assert_eq!(run(&mut e, "$J=G91 G21 X-5.000 Y0.000 F3000\n"), "ok\r\n", "and moves again");
    }

    /// speed and power changed while a job runs (PiLight#163)
    #[test]
    fn overrides_change_the_running_job() {
        let mut e = Emulator::new(100.0, 100.0, 6000.0);
        e.take_output();
        run(&mut e, "M3 S500\nG1 X100 F600\n");
        e.tick(1.0);
        assert!(run(&mut e, "?").contains("Ov:100,100,100"));
        e.feed(&[0x91, 0x91, 0x9b]);
        assert!(run(&mut e, "?").contains("Ov:120,100,90"));
        e.tick(1.0); // 10 mm, then 12
        assert!(run(&mut e, "?").contains("MPos:22.000,"));
        let b = e.take_burns();
        assert!((b[0].power - 0.5).abs() < 1e-6 && (b.last().unwrap().power - 0.45).abs() < 1e-6);
        // never below 10%, nor above 200% or the laser's full power
        e.feed(&[0x92; 30]);
        e.feed(&[0x9a; 30]);
        assert!(run(&mut e, "?").contains("Ov:10,100,200"));
        e.feed(&[0x90, 0x99]);
        assert!(run(&mut e, "?").contains("Ov:100,100,100"));
    }

    #[test]
    fn jog_respects_limits() {
        let mut e = Emulator::new(100.0, 100.0, 6000.0);
        e.take_output();
        assert_eq!(run(&mut e, "$J=G91 X500 F1000\n"), "error:15\r\n");
        assert_eq!(run(&mut e, "$J=G91 X5 F1000\n"), "ok\r\n");
    }
}
