//! A session with a BSL galvo card (any laser on it): jobs, framing, Stop and status, done as ComMarker
//! Studio does in our recording of the user's COX (2026-12-02). Packets come from `pilight_core::bsl`.
//!
//! The recording has no stop command (Studio never stopped a burn), so PiLight streams a job about
//! two seconds ahead of the laser: Stop stops sending and the laser runs out within ~2 s. The
//! laser's own emergency stop is the instant stop. Framing streams the outline loop after loop
//! until Stop.

use std::collections::VecDeque;
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

use pilight_core::{bsl, galvo_rotary};
use tauri::{AppHandle, Runtime};

use crate::bsl_link::BslLink;

/// The BSL plug-in's connect side: its card on raw USB, which PiLight finds itself.
pub struct ConnectBsl;
pub static CONNECT: ConnectBsl = ConnectBsl;

impl crate::connect::Connect for ConnectBsl {
    fn id(&self) -> &'static str {
        "bsl"
    }
    fn opens(&self, kind: &str, _m: &pilight_core::Machine) -> Result<bool, String> {
        Ok(kind == "usb-galvo")
    }
    fn open(&self, cx: &crate::connect::Cx, _kind: &str, _address: &str, _machine: pilight_core::Machine) -> Result<(), String> {
        let link = BslLink::open()?;
        cx.start(move |app, rx| run_bsl(app, link, rx));
        Ok(())
    }
}
use crate::session::{Cmd, ConsoleMsg, Heard, HeightMsg, Host, MeasureHow, Next, Progress, Session, Status};

/// How far ahead of the laser PiLight sends, µs of moves.
const LEAD_US: u64 = 2_000_000;
/// Sending ahead pauses after this long to hear Stop: very short moves can take longer to send than to burn.
const SEND_FOR: Duration = Duration::from_millis(50);
/// Body bytes per packet (Studio's packets were up to 506 bytes in all).
const MAX_BODY: usize = 498;
/// Frame loops queued at a time.
const FRAME_LOOPS: usize = 4;

struct Run {
    frame: Option<(Vec<(f64, f64)>, Box<pilight_core::machine::Machine>)>,
    /// packets still to send, with the µs of moves in each
    queue: VecDeque<(Vec<u8>, u64)>,
    end: Vec<Vec<u8>>,
    started: Instant,
    /// when this strip began (a rotary job; else the job): the card may take a moment to say it's busy
    strip_started: Instant,
    sent_us: u64,
    total_us: u64,
    stopping: bool,
    /// a rotary job: the strips still to burn after this one, each with its turn first
    rotary: Option<RotaryRun>,
    /// a job that steps the focus down: the stretches still to burn after this one
    z: Option<ZRun>,
}

struct ZRun {
    /// each with the head's motor steps below where the job began
    rest: VecDeque<(bsl::JobRecords, i64)>,
    /// steps down so far, counted once the card has taken the move
    down: i64,
    steps_per_mm: f64,
    stretches: usize,
}

struct RotaryRun {
    rest: VecDeque<(bsl::JobRecords, i64)>,
    /// steps turned since the job began (turned back at the end), counted once the card has taken the turn: it finishes
    /// it whatever happens to the wait
    turned: i64,
    /// the rotary's steps per rotation (its speed: a turn in about 1.5 s)
    per_rotation: f64,
    strips: usize,
}

pub fn run_bsl<R: Runtime>(app: AppHandle<R>, link: BslLink, rx: Receiver<Cmd>) {
    let console = |dir: &'static str, text: String| {
        crate::session::emit(&app, "laser-console", ConsoleMsg { dir, text });
    };
    // Studio's first messages, then a jump to the center
    let mut seq: u8 = 0;
    for p in bsl::hello() {
        if let Err(e) = link.status(&p) {
            console("error", format!("The laser's USB card didn't answer: {e}"));
            crate::session::closed(&app);
            return;
        }
    }
    for p in bsl::pack(&[bsl::hello_jump()], &mut seq, MAX_BODY) {
        if let Err(e) = link.command(&p) {
            console("error", format!("The laser's USB card didn't take a command: {e}"));
            crate::session::closed(&app);
            return;
        }
    }
    console("info", "Connected ✓ (BSL galvo card)".into());
    status_ev(&app, "Idle");
    let mut s = Bsl { link, seq, screen: 0x0a, run: None, last_poll: Instant::now(), last_prog: Instant::now(), failures: 0 };
    crate::session::run(&app, &rx, &mut s);
}

fn status_ev<R: Runtime>(app: &AppHandle<R>, state: &str) {
    crate::session::emit(&app, "laser-status", Status { state: state.into(), has_pos: false, ..Default::default() });
}

/// Queue a set of records as packets, each with the µs of moves it carries.
fn queue_records(records: &[Vec<u8>], times: Option<&[u32]>, seq: &mut u8, q: &mut VecDeque<(Vec<u8>, u64)>) {
    let mut body: Vec<u8> = Vec::new();
    let mut us = 0u64;
    for (i, r) in records.iter().enumerate() {
        if !body.is_empty() && body.len() + r.len() > MAX_BODY {
            q.push_back((bsl::packet(bump(seq), &body), us));
            body.clear();
            us = 0;
        }
        body.extend_from_slice(r);
        us += times.and_then(|t| t.get(i)).copied().unwrap_or(0) as u64;
    }
    if !body.is_empty() {
        q.push_back((bsl::packet(bump(seq), &body), us));
    }
}

struct Bsl {
    link: BslLink,
    seq: u8,
    screen: u8,
    run: Option<Run>,
    last_poll: Instant,
    last_prog: Instant,
    failures: u32,
}

impl<R: Runtime> Session<R> for Bsl {
    fn planned_job(&mut self, h: &Host<R>, job: Box<pilight_core::plan::Job>, machine: Box<pilight_core::machine::Machine>, _thickness: f64, _task_id: String) -> Next {
        if self.run.is_some() {
            h.console("error", "The laser is still busy; stop it or wait for it to finish.".into());
            return Next::Go;
        }
        if let Some(why) = machine.power_unknown() {
            h.console("error", why);
            return Next::Go;
        }
        // a rotary: the job in strips across the field's middle, the object turned between them
        let mut rotary = None;
        let mut z = None;
        let stepped = pilight_core::galvo_z::applies(&job, &machine);
        let recs = if stepped && galvo_rotary::applies(&machine) {
            h.alert("PiLight can't step the focus down in a rotary job on this laser: set the layers' Focus offset and Z steps to 0, or switch the rotary off.".into());
            return Next::Go;
        } else if stepped && machine.galvo.z_steps_per_mm <= 0.0 {
            h.alert("PiLight doesn't know how far this laser's Z motor moves, so it can't step the focus down. Set Z steps per mm in Laser Settings, or set the layers' Focus offset and Z steps to 0.".into());
            return Next::Go;
        } else if stepped {
            let k = machine.galvo.z_steps_per_mm;
            let mut rest = VecDeque::new();
            let built = pilight_core::galvo_z::stretches(&job).and_then(|all| {
                for s in all {
                    rest.push_back((records(&s.job, &machine)?, (s.depth * k).round() as i64));
                }
                Ok(())
            });
            if let Err(e) = built {
                h.alert(e);
                return Next::Go;
            }
            let Some((_, first_down)) = rest.front() else {
                h.console("error", "Nothing to burn.".into());
                return Next::Go;
            };
            let mut run = ZRun { stretches: rest.len(), down: 0, steps_per_mm: k, rest: VecDeque::new() };
            // a focus offset: down to the first depth before anything burns
            if let Err(e) = lower(&mut self.link, &mut self.seq, *first_down, &mut run.down, &mut |_| {}) {
                h.alert(e);
                return Next::Go;
            }
            let (first, _) = rest.pop_front().unwrap();
            run.rest = rest;
            z = Some(run);
            first
        } else if galvo_rotary::applies(&machine) {
            let mut rest = VecDeque::new();
            for st in galvo_rotary::strips(&job, &machine) {
                match records(&st.job, &machine) {
                    Ok(r) => rest.push_back((r, st.turn)),
                    Err(e) => {
                        h.console("error", e);
                        return Next::Go;
                    }
                }
            }
            let Some((first, _)) = rest.pop_front() else {
                h.console("error", "Nothing to burn.".into());
                return Next::Go;
            };
            rotary = Some(RotaryRun { strips: rest.len() + 1, rest, turned: 0, per_rotation: machine.rotary.steps() });
            first
        } else {
            match records(&job, &machine) {
                Ok(r) => r,
                Err(e) => {
                    h.console("error", e);
                    return Next::Go;
                }
            }
        };
        if recs.moves.is_empty() {
            h.console("error", "Nothing to burn.".into());
            return Next::Go;
        }
        for p in bsl::before_job(self.screen) {
            let _ = self.link.status(&p);
        }
        let mut q = VecDeque::new();
        queue_records(&recs.start, None, &mut self.seq, &mut q);
        queue_records(&recs.moves, Some(&recs.moves_us), &mut self.seq, &mut q);
        queue_records(&recs.end, None, &mut self.seq, &mut q);
        let mut total_us: u64 = recs.moves_us.iter().map(|&t| t as u64).sum();
        if let Some(rot) = &rotary {
            let more: u64 = rot.rest.iter().flat_map(|(r, _)| r.moves_us.iter()).map(|&t| t as u64).sum();
            let per = rot.per_rotation.max(1.0);
            let turns: u64 = rot.rest.iter().map(|(_, t)| (t.unsigned_abs() as f64 * 2.0 * 1.5e6 / per) as u64 + 400_000).sum();
            total_us += more + turns;
            h.console("info", format!("Rotary: {} splits, turning the object between them.", rot.strips));
        }
        if let Some(z) = &z {
            let more: u64 = z.rest.iter().flat_map(|(r, _)| r.moves_us.iter()).map(|&t| t as u64).sum();
            total_us += more + z.rest.len() as u64 * (pilight_core::galvo_z::STEP_S * 1e6) as u64;
            let last = z.rest.back().map_or(z.down, |r| r.1);
            h.console("info", format!("The head goes down {:.2} mm in all, in {} steps.", last as f64 / z.steps_per_mm, z.rest.len() + (z.down > 0) as usize));
        }
        let secs = total_us as f64 / 1e6;
        let about = if secs < 10.0 { format!("{secs:.1} s") } else { format!("{secs:.0} s") };
        h.console("info", format!("Burning… (about {about}). The laser's emergency stop stops it at once; PiLight's Stop within ~2 s."));
        status_ev(h.app, "Run");
        self.run = Some(Run { frame: None, queue: q, end: vec![], started: Instant::now(), strip_started: Instant::now(), sent_us: 0, total_us, stopping: false, rotary, z });
        Next::Go
    }

    fn planned_frame(&mut self, h: &Host<R>, path: Vec<(f64, f64)>, machine: Box<pilight_core::machine::Machine>, _thickness: f64) {
        if self.run.is_some() {
            h.console("error", "The laser is busy; stop it first.".into());
            return;
        }
        if path.len() < 2 {
            return;
        }
        let recs = bsl::encode_frame(&path, &machine, FRAME_LOOPS);
        for p in bsl::before_job(self.screen) {
            let _ = self.link.status(&p);
        }
        let mut q = VecDeque::new();
        queue_records(&recs.start, None, &mut self.seq, &mut q);
        queue_records(&recs.moves, Some(&recs.moves_us), &mut self.seq, &mut q);
        h.console("info", "Framing (laser off) — press Stop when you're done.".into());
        status_ev(h.app, "Run");
        self.run = Some(Run { frame: Some((path, machine)), queue: q, end: recs.end, started: Instant::now(), strip_started: Instant::now(), sent_us: 0, total_us: 0, stopping: false, rotary: None, z: None });
    }

    fn stop(&mut self, h: &Host<R>) {
        if let Some(r) = self.run.as_mut() {
            if !r.stopping {
                r.stopping = true;
                r.queue.clear();
                let end = if r.frame.is_some() { std::mem::take(&mut r.end) } else { encode_end() };
                queue_records(&end, None, &mut self.seq, &mut r.queue);
                r.frame = None;
                h.console("info", "Stopping… the laser finishes what it already has (under 2 s).".into());
            }
        }
    }

    fn realtime(&mut self, h: &Host<R>, byte: u8) {
        match byte {
            0x18 => self.stop(h),
            // no pause was ever recorded on this card
            0x21 => h.console("error", "PiLight can't pause this laser; use Stop.".into()),
            _ => {}
        }
    }

    /// A job or frame still running is stopped, and its end goes out, before the link closes (the laser runs out of
    /// moves within ~2 s). A rotary stays where it is.
    fn close(&mut self, h: &Host<R>) {
        self.stop(h);
        if let Some(r) = self.run.as_mut() {
            r.rotary = None;
        }
        let until = Instant::now() + Duration::from_secs(4);
        while self.run.is_some() && Instant::now() < until {
            if self.poll(h) == Next::Quit {
                break;
            }
        }
    }

    /// Focus: the head's distance sensor, as ComMarker Studio does (see bsl.rs)
    fn measure(&mut self, h: &Host<R>, _x: f64, _y: f64, _bed_w: f64, _bed_h: f64, _how: MeasureHow) {
        if self.run.is_some() {
            h.console("error", "The laser is busy; focus when it's idle.".into());
            crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: false });
            return;
        }
        h.console("info", "Focusing… (the head moves; the laser stays off)".into());
        let r = focus(&mut self.link, &mut self.screen, &mut self.seq, &|d, t| h.console(d, t));
        match &r {
            Ok(d) => h.console("info", format!("Focused ✓ (the sensor reads {d:.1} mm)")),
            Err(e) => h.console("error", e.clone()),
        }
        crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: r.is_ok() });
        self.last_poll = Instant::now();
    }

    /// Test rotation and the like: turn the rotary, laser off.
    fn rotary_turn(&mut self, h: &Host<R>, steps: i64, per_rotation: f64) {
        if self.run.is_some() {
            h.console("error", "The laser is busy; stop it first.".into());
            return;
        }
        match turn(&mut self.link, &mut self.seq, steps, per_rotation, &mut 0, &mut |_| {}) {
            Ok(()) => h.console("info", format!("Turned the rotary {steps} steps.")),
            Err(e) => h.console("error", e),
        }
        self.last_poll = Instant::now();
    }

    fn line(&mut self, h: &Host<R>, l: String) {
        h.console("error", format!("This laser doesn't take G-code lines ({l})."));
    }

    fn poll(&mut self, h: &Host<R>) -> Next {
        // ---- send ahead of the laser
        let mut behind = false;
        if let Some(r) = self.run.as_mut() {
            let elapsed = r.started.elapsed().as_micros() as u64;
            let from = Instant::now();
            while r.sent_us.saturating_sub(elapsed) < LEAD_US {
                if from.elapsed() > SEND_FOR {
                    behind = true;
                    break;
                }
                if r.queue.is_empty() {
                    // framing: another few loops until Stop
                    if let Some((path, m)) = r.frame.as_ref() {
                        let recs = bsl::encode_frame(path, m, FRAME_LOOPS);
                        queue_records(&recs.moves, Some(&recs.moves_us), &mut self.seq, &mut r.queue);
                        continue;
                    }
                    break;
                }
                let (p, us) = r.queue.pop_front().unwrap();
                if let Err(e) = self.link.command(&p) {
                    h.console("error", format!("Lost contact with the laser: {e}"));
                    return Next::Quit;
                }
                r.sent_us += us;
            }
        }

        // ---- status
        let busy = self.run.is_some();
        if self.last_poll.elapsed() >= Duration::from_millis(if busy { 50 } else { 100 }) {
            self.last_poll = Instant::now();
            match self.link.poll() {
                Ok(Some(st)) => {
                    self.failures = 0;
                    if let Some(r) = self.run.as_ref() {
                        let all_sent = r.queue.is_empty() && r.frame.is_none();
                        // the moves have run out: finish as Studio does
                        if all_sent && st.done && r.strip_started.elapsed() > Duration::from_millis(150) {
                            // a rotary job: the next strip, after turning the object
                            let mut heard = Heard::Nothing;
                            let next = next_strip(&mut self.link, &mut self.seq, &mut self.screen, self.run.as_mut().unwrap(), h, &mut heard)
                                .and_then(|()| next_depth(&mut self.link, &mut self.seq, &mut self.screen, self.run.as_mut().unwrap(), h, &mut heard));
                            if heard == Heard::Quit {
                                return Next::Quit;
                            }
                            if let Err(e) = next {
                                h.console("error", e);
                                if let Some(r) = self.run.as_mut() {
                                    r.stopping = true;
                                    if let Some(rot) = r.rotary.as_mut() {
                                        rot.rest.clear();
                                    }
                                    if let Some(z) = r.z.as_mut() {
                                        z.rest.clear();
                                    }
                                }
                            } else if self.run.as_ref().is_some_and(|r| !r.queue.is_empty()) {
                                return Next::Go;
                            }
                            let r = self.run.as_ref().unwrap();
                            let stopped = r.stopping;
                            let framing = r.total_us == 0;
                            let total = r.total_us;
                            let took = r.started.elapsed().as_secs_f64();
                            let tail = [bsl::record(0x0a, 0, &[0, 0, 0, 2]), bsl::record(0, 0, &[])].concat();
                            let _ = self.link.command(&bsl::packet(bump(&mut self.seq), &tail));
                            for p in bsl::after_job(self.screen) {
                                let _ = self.link.status(&p);
                            }
                            self.screen = self.screen.wrapping_add(2);
                            // a rotary job: back to where it began
                            let (back, per) = r.rotary.as_ref().map_or((0, 1.0), |x| (-x.turned, x.per_rotation));
                            if back != 0 {
                                h.console("info", "Turning the rotary back to where the job began…".into());
                                if let Err(e) = turn(&mut self.link, &mut self.seq, back, per, &mut 0, &mut |_| {}) {
                                    h.console("error", e);
                                }
                            }
                            let down = r.z.as_ref().map_or(0.0, |z| z.down as f64 / z.steps_per_mm);
                            self.run = None;
                            status_ev(h.app, "Idle");
                            if down > 0.0 {
                                // a move up was never recorded: PiLight doesn't guess it
                                h.alert(format!("The head is {:.2} mm lower than when the job began. Raise it with the laser's up button before the next job, then press Focus.", down));
                            }
                            if total > 0 {
                                crate::session::emit(&h.app, "laser-progress",
                                    Progress { running: false, by_time: true, estimate_s: total as f64 / 1e6, sent: 1000, acked: 1000, total: 1000, errors: 0, elapsed_s: took },
                                );
                            }
                            h.console("info", if framing { "Frame stopped.".into() } else if stopped { "Stopped.".into() } else { format!("Job finished ✓ ({took:.1} s)") });
                        }
                    }
                }
                Ok(None) => {}
                Err(e) => {
                    self.failures += 1;
                    if self.failures >= 5 {
                        h.console("error", format!("Lost contact with the laser: {e}"));
                        return Next::Quit;
                    }
                }
            }
        }
        // ---- progress (by time, as the card doesn't say how far it is)
        if let Some(r) = self.run.as_ref() {
            if r.total_us > 0 && self.last_prog.elapsed() > Duration::from_millis(500) {
                self.last_prog = Instant::now();
                let el = r.started.elapsed().as_secs_f64();
                let share = (el / (r.total_us as f64 / 1e6).max(0.1)).min(0.99);
                let acked = (share * 1000.0) as usize;
                crate::session::emit(&h.app, "laser-progress", Progress { running: true, by_time: true, estimate_s: r.total_us as f64 / 1e6, sent: acked, acked, total: 1000, errors: 0, elapsed_s: el });
            }
        }
        if !behind {
            std::thread::sleep(Duration::from_millis(if self.run.is_some() { 2 } else { 20 }));
        }
        Next::Go
    }
}

/// The card's records for a job, from the laser's plug-in.
fn records(job: &pilight_core::plan::Job, m: &pilight_core::machine::Machine) -> Result<bsl::JobRecords, String> {
    match pilight_core::plugin::plugin_for(m).job_file(job, m, &Default::default())? {
        pilight_core::plugin::JobFile::Bsl(r) => Ok(r),
        _ => Err("This laser isn't on a BSL card.".into()),
    }
}

/// Turn the rotary by motor steps and wait until it has stopped. `listen` is called while it waits; setting its flag
/// gives up waiting (the motor finishes the turn it was given: the card has no known way to halt it). `turned` gets
/// the steps as soon as the card has taken the turn, so it's right even when the wait fails.
fn turn(link: &mut BslLink, seq: &mut u8, steps: i64, per_rotation: f64, turned: &mut i64, listen: &mut dyn FnMut(&mut bool)) -> Result<(), String> {
    if steps == 0 {
        return Ok(());
    }
    for p in bsl::before_motor() {
        link.status(&p)?;
    }
    link.command(&bsl::packet(bump(seq), &bsl::rotary_turn(steps, per_rotation)))?;
    *turned += steps;
    // a full turn in about 2.5 s
    // the time at the card's top speed, which is capped (10,000 steps a second), so a rotary geared very finely
    // takes longer than 2.5 s a turn
    let turns = steps.unsigned_abs() as f64 / pilight_core::bsl::rotary_top(per_rotation) as f64 / 1.5;
    wait_idle(link, Duration::from_secs_f64(5.0 + turns * 3.0), listen).map_err(|_| "The rotary didn't finish turning in time, so PiLight stopped the job.".to_string())
}

/// A rotary job's strip has run out: end it as Studio ends a job, turn the object, and queue the next strip; after
/// the last one (or a Stop) it does nothing: the job ends as any job, then turns back. Leaves the queue empty then.
/// `heard`: a Stop or Disconnect pressed while the object turned; nothing more burns then.
fn next_strip<R: Runtime>(link: &mut BslLink, seq: &mut u8, screen: &mut u8, r: &mut Run, h: &Host<R>, heard: &mut Heard) -> Result<(), String> {
    let Some(rot) = r.rotary.as_mut() else { return Ok(()) };
    // the last strip (or a Stop): the job ends as any job, then turns back
    if r.stopping || rot.rest.is_empty() {
        return Ok(());
    }
    // close this strip as the end of a job
    let tail = [bsl::record(0x0a, 0, &[0, 0, 0, 2]), bsl::record(0, 0, &[])].concat();
    link.command(&bsl::packet(bump(seq), &tail))?;
    for p in bsl::after_job(*screen) {
        link.status(&p)?;
    }
    *screen = screen.wrapping_add(2);
    let (recs, steps) = rot.rest.pop_front().unwrap();
    turn(link, seq, steps, rot.per_rotation, &mut rot.turned, &mut |give_up| {
        let before = *heard;
        heard.listen(h, "The laser is busy; stop it first.");
        if *heard == Heard::Stop && before != Heard::Stop {
            h.console("info", "Stopping… the rotary finishes this turn; nothing more burns.".into());
        }
        *give_up = *heard == Heard::Quit;
    })?;
    if *heard != Heard::Nothing {
        r.stopping = true;
        rot.rest.clear();
        return Ok(());
    }
    let n = rot.strips - rot.rest.len();
    h.console("info", format!("Split {n} of {}…", rot.strips));
    for p in bsl::before_job(*screen) {
        link.status(&p)?;
    }
    queue_records(&recs.start, None, seq, &mut r.queue);
    queue_records(&recs.moves, Some(&recs.moves_us), seq, &mut r.queue);
    queue_records(&recs.end, None, seq, &mut r.queue);
    // send ahead from now (the turn took time the moves didn't)
    r.sent_us = r.started.elapsed().as_micros() as u64;
    r.strip_started = Instant::now();
    Ok(())
}

/// Lower the head to `to` motor steps below where the job began, and wait until it's there. `down` gets the steps as
/// soon as the card has taken the move. The move is Focus's, as recorded; only ever down.
fn lower(link: &mut BslLink, seq: &mut u8, to: i64, down: &mut i64, listen: &mut dyn FnMut(&mut bool)) -> Result<(), String> {
    let steps = to - *down;
    if steps <= 0 {
        return Ok(());
    }
    let n = u16::try_from(steps).map_err(|_| "That Z step is too long for one move of this laser's head, so PiLight stopped. Check Z steps per mm in Laser Settings.".to_string())?;
    for p in bsl::before_motor() {
        link.status(&p)?;
    }
    link.command(&bsl::packet(bump(seq), &bsl::z_down(n)))?;
    *down += steps;
    // ~2 s for the recorded 15.6 mm move
    wait_idle(link, Duration::from_secs(5 + steps as u64 / 2400), listen).map_err(|_| "The head didn't finish moving down in time, so PiLight stopped the job.".to_string())
}

/// A stretch of a job that steps the focus down has run out: end it as Studio ends a job, lower the head, and queue the
/// next. After the last one (or a Stop) it does nothing: the job ends as any job.
fn next_depth<R: Runtime>(link: &mut BslLink, seq: &mut u8, screen: &mut u8, r: &mut Run, h: &Host<R>, heard: &mut Heard) -> Result<(), String> {
    let Some(z) = r.z.as_mut() else { return Ok(()) };
    if r.stopping || z.rest.is_empty() {
        return Ok(());
    }
    let tail = [bsl::record(0x0a, 0, &[0, 0, 0, 2]), bsl::record(0, 0, &[])].concat();
    link.command(&bsl::packet(bump(seq), &tail))?;
    for p in bsl::after_job(*screen) {
        link.status(&p)?;
    }
    *screen = screen.wrapping_add(2);
    let (recs, to) = z.rest.pop_front().unwrap();
    lower(link, seq, to, &mut z.down, &mut |give_up| {
        let before = *heard;
        heard.listen(h, "The laser is busy; stop it first.");
        if *heard == Heard::Stop && before != Heard::Stop {
            h.console("info", "Stopping… the head finishes this step; nothing more burns.".into());
        }
        *give_up = *heard == Heard::Quit;
    })?;
    if *heard != Heard::Nothing {
        r.stopping = true;
        z.rest.clear();
        return Ok(());
    }
    h.console("info", format!("Depth {} of {}: {:.2} mm down…", z.stretches - z.rest.len(), z.stretches, z.down as f64 / z.steps_per_mm));
    for p in bsl::before_job(*screen) {
        link.status(&p)?;
    }
    queue_records(&recs.start, None, seq, &mut r.queue);
    queue_records(&recs.moves, Some(&recs.moves_us), seq, &mut r.queue);
    queue_records(&recs.end, None, seq, &mut r.queue);
    // send ahead from now (the step took time the moves didn't)
    r.sent_us = r.started.elapsed().as_micros() as u64;
    r.strip_started = Instant::now();
    Ok(())
}

/// Read the head's distance sensor: relay the request, wait for the sensor, fetch the answer.
fn read_distance(link: &mut BslLink, n: &mut u8) -> Result<f64, String> {
    *n = n.wrapping_add(1);
    link.status(&bsl::sensor_request(*n))?;
    // Studio fetched the answer 0.2 s later
    std::thread::sleep(Duration::from_millis(200));
    for _ in 0..10 {
        *n = n.wrapping_add(1);
        let r = link.status(&bsl::sensor_fetch(*n))?;
        if let Some(d) = bsl::parse_distance(&r) {
            return Ok(d);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("The height sensor didn't answer. Is the material under the left red dot?".into())
}

/// Wait until the card has finished a head move (its flag goes back to 1), at most `max`.
fn wait_idle(link: &mut BslLink, max: Duration, listen: &mut dyn FnMut(&mut bool)) -> Result<(), String> {
    let end = Instant::now() + max;
    // the flag drops to 0 while moving; give it a moment to start
    std::thread::sleep(Duration::from_millis(100));
    let mut give_up = false;
    while Instant::now() < end {
        listen(&mut give_up);
        if give_up {
            return Ok(());
        }
        if let Some(st) = link.poll()? {
            if st.done {
                return Ok(());
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Err("The head didn't finish moving in time.".into())
}

/// Auto focus: move the head closer until the sensor reads Studio's 210.0 mm. Only moves closer
/// (a move away was never recorded); checks each move went the expected way before the next.
fn focus(link: &mut BslLink, n: &mut u8, seq: &mut u8, console: &dyn Fn(&'static str, String)) -> Result<f64, String> {
    let mut d = read_distance(link, n)?;
    console("info", format!("The sensor reads {d:.1} mm."));
    if !(50.0..=400.0).contains(&d) {
        return Err(format!("The sensor read {d:.1} mm, which can't be right. Is the material under the left red dot? (Clear material: lay paper on it.)"));
    }
    for _ in 0..3 {
        let off = d - bsl::FOCUS_TARGET_MM;
        if off.abs() <= bsl::FOCUS_TOLERANCE_MM {
            return Ok(d);
        }
        if off < 0.0 {
            return Err(format!(
                "The material is {:.1} mm too close to the head. Raise the head with the laser's up button (about {:.0} mm), then press Focus again.",
                -off,
                -off + 1.0
            ));
        }
        if off > bsl::FOCUS_MAX_MOVE_MM {
            return Err(format!("The material is {off:.0} mm too far away for one move. Lower the head with the laser's down button, then press Focus again."));
        }
        link.status(&bsl::status_cmd(0x10, &[0, 1]))?;
        link.status(&bsl::status_cmd(0x10, &[0, 3]))?;
        let p = bsl::packet(bump(seq), &bsl::z_closer(off));
        link.command(&p)?;
        // ~2 s for the recorded 15.6 mm move
        wait_idle(link, Duration::from_secs(5 + off as u64 / 3), &mut |_| {})?;
        let before = d;
        d = read_distance(link, n)?;
        let moved = before - d;
        // it must have come closer by about the amount asked
        if moved < off * 0.5 || moved > off * 1.5 + 1.0 {
            return Err(format!(
                "The head moved {moved:.1} mm, not the {off:.1} mm expected, so PiLight stopped. Use the laser's up and down buttons, then try again."
            ));
        }
    }
    let off = d - bsl::FOCUS_TARGET_MM;
    if off.abs() <= bsl::FOCUS_TOLERANCE_MM * 2.0 {
        Ok(d)
    } else {
        Err(format!("Focus ended {off:.1} mm away from the best height. Press Focus again."))
    }
}

/// The records Studio sent after a job's moves (end of moves, back to the center).
fn encode_end() -> Vec<Vec<u8>> {
    vec![
        bsl::record(0x0a, 0, &[0, 0, 0, 0x64]),
        bsl::record(2, 0x05, &[]),
        bsl::move_rec(false, 5000, 200, bsl::CENTRE, bsl::CENTRE),
        bsl::record(2, 0x10, &[0; 4]),
        bsl::record(0x0a, 0, &[0, 0, 0, 2]),
    ]
}

fn bump(seq: &mut u8) -> u8 {
    *seq = if *seq >= 0x7f { 1 } else { *seq + 1 };
    *seq
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod axis_try {
    use super::*;

    /// Find which part of the card's motor record (`03 a0`, recorded only as Auto focus's Z move) turns the
    /// rotary. The record's data starts with five big-endian u16 step counts; Z's was the fifth (slot 4).
    /// No laser. PiLight must be disconnected from the laser (the card takes one program at a time):
    /// `PILIGHT_BSL_SLOT=0 PILIGHT_BSL_STEPS=400 cargo test -p pilight bsl_axis_try -- --ignored --nocapture`
    /// `PILIGHT_BSL_DATA=<24 bytes hex>` sends that data instead.
    #[test]
    #[ignore]
    fn bsl_axis_try() {
        let mut link = BslLink::open().expect("the COX's card on USB");
        let mut seq: u8 = 0;
        for p in bsl::hello() {
            link.status(&p).unwrap();
        }
        // PILIGHT_BSL_SEQ="0000:3200,0001:3200": several moves in one go (bytes 0–1 hex : steps), 2 s apart
        if let Ok(list) = std::env::var("PILIGHT_BSL_SEQ") {
            for (i, item) in list.split(',').enumerate() {
                let (head, steps) = item.split_once(':').unwrap();
                let head = u16::from_str_radix(head.trim(), 16).unwrap();
                let steps: u32 = steps.trim().parse().unwrap();
                let mut d = vec![0u8; 24];
                d[0..2].copy_from_slice(&head.to_be_bytes());
                d[2..6].copy_from_slice(&steps.to_be_bytes());
                d[10..24].copy_from_slice(&[0x07, 0xd0, 0x27, 0x10, 0xff, 0x00, 0x00, 0x19, 0x00, 0xff, 0x12, 0xc0, 0x14, 0x00]);
                for p in bsl::before_motor() {
                    link.status(&p).unwrap();
                }
                let body = [bsl::record(3, 0xa0, &d), bsl::record(0x0a, 0, &[0, 0, 0x07, 0xd0])].concat();
                link.command(&bsl::packet(bump(&mut seq), &body)).unwrap();
                let t = Instant::now();
                let done = wait_idle(&mut link, Duration::from_secs(10), &mut |_| {});
                println!("move {}: {head:04x} {steps} → {done:?} after {:.1} s", i + 1, t.elapsed().as_secs_f64());
                std::thread::sleep(Duration::from_secs(2));
            }
            return;
        }
        let st = link.poll().unwrap();
        println!("status before: {st:?}");
        let data: Vec<u8> = match std::env::var("PILIGHT_BSL_DATA") {
            Ok(h) => h.split_whitespace().map(|b| u8::from_str_radix(b, 16).unwrap()).collect(),
            Err(_) if std::env::var("PILIGHT_BSL_A").is_ok() => {
                // the rotary (A): a big-endian i32 step count at bytes 2…5 (Z's is at 6…9)
                let a: i32 = std::env::var("PILIGHT_BSL_A").unwrap().parse().unwrap();
                let mut d = vec![0u8; 24];
                d[2..6].copy_from_slice(&a.to_be_bytes());
                d[10..24].copy_from_slice(&[0x07, 0xd0, 0x27, 0x10, 0xff, 0x00, 0x00, 0x19, 0x00, 0xff, 0x12, 0xc0, 0x14, 0x00]);
                d
            }
            Err(_) => {
                let slot: usize = std::env::var("PILIGHT_BSL_SLOT").expect("PILIGHT_BSL_SLOT=0…4").parse().unwrap();
                let steps: u16 = std::env::var("PILIGHT_BSL_STEPS").unwrap_or("400".into()).parse().unwrap();
                let mut d = vec![0u8; 24];
                d[slot * 2..slot * 2 + 2].copy_from_slice(&steps.to_be_bytes());
                d[10..24].copy_from_slice(&[0x07, 0xd0, 0x27, 0x10, 0xff, 0x00, 0x00, 0x19, 0x00, 0xff, 0x12, 0xc0, 0x14, 0x00]);
                d
            }
        };
        let mut data = data;
        // PILIGHT_BSL_PATCH="0=01,14=00": change single data bytes (index = hex byte)
        if let Ok(p) = std::env::var("PILIGHT_BSL_PATCH") {
            for kv in p.split(',') {
                let (i, v) = kv.split_once('=').unwrap();
                data[i.trim().parse::<usize>().unwrap()] = u8::from_str_radix(v.trim(), 16).unwrap();
            }
        }
        assert_eq!(data.len(), 24, "24 bytes of data");
        link.status(&bsl::status_cmd(0x10, &[0, 1])).unwrap();
        link.status(&bsl::status_cmd(0x10, &[0, 3])).unwrap();
        let body = [bsl::record(3, 0xa0, &data), bsl::record(0x0a, 0, &[0, 0, 0x07, 0xd0])].concat();
        let p = bsl::packet(bump(&mut seq), &body);
        println!("sending {}", p.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(" "));
        let r = link.command(&p).unwrap();
        println!("answer  {}", r.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(" "));
        let t = Instant::now();
        let done = wait_idle(&mut link, Duration::from_secs(10), &mut |_| {});
        println!("{done:?} after {:.1} s; status {:?}", t.elapsed().as_secs_f64(), link.poll().unwrap());
    }
}
