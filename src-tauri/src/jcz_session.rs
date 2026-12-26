//! A session with a JCZ galvo card (any laser on it): burns, the frame (the red pointer port; on some UV lasers that
//! is the laser itself at low power), Stop and status,
//! done in the order the manufacturer's software did in our recording (2026-12-04). Messages come from
//! `pilight_core::jcz`.
//!
//! Lists go to the card only while it says it has room (status bit 0x20); the card runs them once
//! told to start (0x05, after the first two lists, as recorded). Stop is the card's own stop (0x1f),
//! which the recording used to end the frame; it wasn't recorded during a burn.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::Arc;
use std::time::{Duration, Instant};

use pilight_core::jcz;
use pilight_core::machine::Machine;
use pilight_core::plan::Job;
use tauri::AppHandle;

use crate::jcz_link::JczLink;

/// The JCZ plug-in's connect side: its card on raw USB, which PiLight finds itself.
pub struct ConnectJcz;
pub static CONNECT: ConnectJcz = ConnectJcz;

impl crate::connect::Connect for ConnectJcz {
    fn id(&self) -> &'static str {
        "jcz"
    }
    fn opens(&self, kind: &str, _m: &pilight_core::Machine) -> Result<bool, String> {
        Ok(kind == "usb-galvo")
    }
    fn open(&self, cx: &crate::connect::Cx, _kind: &str, _address: &str, _machine: pilight_core::Machine) -> Result<(), String> {
        let link = JczLink::open()?;
        cx.start(move |app, rx| run_jcz(app, link, rx));
        Ok(())
    }
}
use crate::feed::{job_us, Feed};
use crate::session::{Cmd, ConsoleMsg, Heard, Host, MeasureHow, Next, Progress, Session, Status};

/// Frame loops per refill.
const FRAME_LOOPS: usize = 40;

struct Run {
    frame: Option<(Vec<(f64, f64)>, Box<Machine>)>,
    /// lists still to send, with the µs of motion in each
    queue: Feed,
    sent_lists: usize,
    started_card: bool,
    finished_sending: bool,
    started: Instant,
    /// when this strip's lists began (a rotary job; else the job): the card may take a moment to say it's busy
    strip_started: Instant,
    total_us: u64,
    stopping: bool,
    /// where the frame's last queued jump ends
    frame_at: (u16, u16),
    /// frame commands not yet in a full list
    frame_rest: jcz::Lists,
    /// a rotary job: the strips still to burn after this one, each with its turn first
    rotary: Option<RotaryRun>,
    machine: Box<Machine>,
}

struct RotaryRun {
    rest: VecDeque<(Arc<Job>, i64)>,
    /// steps turned since the job began (turned back at the end), counted once the card has taken the turn: it finishes
    /// it whatever happens to the wait
    turned: i64,
    strips: usize,
    per_rotation: f64,
}

pub fn run_jcz(app: AppHandle, link: JczLink, rx: Receiver<Cmd>) {
    for c in jcz::hello() {
        if let Err(e) = link.command(&c) {
            crate::session::emit(&app, "laser-console", ConsoleMsg { dir: "error", text: format!("The laser's USB card didn't answer: {e}") });
            crate::session::closed(&app);
            return;
        }
    }
    crate::session::emit(&app, "laser-console", ConsoleMsg { dir: "info", text: "Connected ✓ (JCZ galvo card)".into() });
    status_ev(&app, "Idle");
    let mut s = Jcz { link, run: None, last_prog: Instant::now(), failures: 0, mo_used: false, axis_at: 0, axis_read: false };
    crate::session::run(&app, &rx, &mut s);
}

fn status_ev(app: &AppHandle, state: &str) {
    crate::session::emit(&app, "laser-status", Status { state: state.into(), has_pos: false, ..Default::default() });
}

/// Start a set of lists: red pointer on (frame) or off, new list, position as the card reports it.
fn begin(link: &mut JczLink, red: bool) -> Result<(), String> {
    let cs = jcz::before_lists(red);
    let mut pos = (jcz::CENTRE, jcz::CENTRE);
    for c in &cs {
        let r = link.command(c)?;
        if c[0] == jcz::OP_POS as u8 {
            pos = jcz::position(&r).unwrap_or(pos);
        }
    }
    link.command(&jcz::goto_after(pos))?;
    Ok(())
}

struct Jcz {
    link: JczLink,
    run: Option<Run>,
    last_prog: Instant,
    failures: u32,
    /// a fiber / MOPA source's master oscillator was switched on this session (switched off on disconnect)
    mo_used: bool,
    /// where PiLight last sent the rotary, in motor steps from where it was on connecting
    axis_at: i64,
    /// the card's own axis position was read once (into the connection log)
    axis_read: bool,
}

impl Session for Jcz {
    fn planned_job(&mut self, h: &Host, job: Box<pilight_core::plan::Job>, machine: Box<Machine>, _thickness: f64, _task_id: String) -> Next {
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
        let job: Arc<Job> = job.into();
        let mut total_us = 0u64;
        let first = if pilight_core::galvo_rotary::applies(&machine) {
            let mut rest = VecDeque::new();
            for st in pilight_core::galvo_rotary::strips(&job, &machine) {
                match job_us(&st.job, &machine) {
                    Ok(us) => {
                        total_us += us;
                        rest.push_back((Arc::new(st.job), st.turn));
                    }
                    Err(e) => {
                        h.console("error", e);
                        return Next::Go;
                    }
                }
            }
            // the first strip burns where the object is (its turn is 0)
            let Some((first, _)) = rest.pop_front() else {
                h.console("error", "Nothing to burn.".into());
                return Next::Go;
            };
            rotary = Some(RotaryRun { strips: rest.len() + 1, rest, turned: 0, per_rotation: machine.rotary.steps() });
            first
        } else {
            match job_us(&job, &machine) {
                Ok(us) => {
                    total_us = us;
                    job.clone()
                }
                Err(e) => {
                    h.console("error", e);
                    return Next::Go;
                }
            }
        };
        let m2 = machine.clone();
        if !first.sections.iter().any(|s| s.moves.burns()) {
            h.console("error", "Nothing to burn.".into());
            return Next::Go;
        }
        if let Err(e) = begin(&mut self.link, false) {
            h.console("error", format!("The laser didn't take the job: {e}"));
            return Next::Go;
        }
        // fiber and MOPA: the master oscillator on before the lists (off once the card is idle)
        if jcz::is_fiber(&machine) {
            if let Err(e) = self.link.command(&jcz::fiber_mo(true)) {
                h.console("error", format!("The laser didn't take the job: {e}"));
                return Next::Go;
            }
            self.mo_used = true;
        }
        if let Some(rot) = &rotary {
            let per = rot.per_rotation.max(1.0);
            total_us += rot.rest.iter().map(|(_, t)| (t.unsigned_abs() as f64 * 2.0 * 1.5e6 / per) as u64 + 400_000).sum::<u64>();
            h.console("info", format!("Rotary: {} splits, turning the object between them.", rot.strips));
        }
        let secs = total_us as f64 / 1e6;
        let about = if secs < 10.0 { format!("{secs:.1} s") } else { format!("{secs:.0} s") };
        h.console("info", format!("Burning… (about {about})"));
        status_ev(h.app, "Run");
        self.run = Some(Run {
            frame: None,
            queue: Feed::of(&first, &machine),
            sent_lists: 0,
            started_card: false,
            finished_sending: false,
            started: Instant::now(),
            strip_started: Instant::now(),
            total_us,
            stopping: false,
            frame_at: (jcz::CENTRE, jcz::CENTRE),
            frame_rest: jcz::Lists { cmds: vec![], us: vec![] },
            machine: m2,
            rotary,
        });
        Next::Go
    }

    fn planned_frame(&mut self, h: &Host, path: Vec<(f64, f64)>, machine: Box<Machine>, _thickness: f64) {
        if self.run.is_some() {
            h.console("error", "The laser is busy; stop it first.".into());
            return;
        }
        if path.len() < 2 {
            return;
        }
        if let Err(e) = begin(&mut self.link, true) {
            h.console("error", format!("The laser didn't start the frame: {e}"));
            return;
        }
        let mut l = jcz::frame_header(&machine);
        let mut at = (jcz::CENTRE, jcz::CENTRE);
        while l.cmds.len() < jcz::LIST_LEN * 2 {
            at = jcz::frame_loops(&mut l, &path, &machine, at, FRAME_LOOPS);
        }
        let mut first = Feed::default();
        l.take_full().into_iter().for_each(|b| first.push(b, 0));
        let m2 = machine.clone();
        h.console("info", "Framing — press Stop when you're done.".into());
        status_ev(h.app, "Run");
        self.run = Some(Run {
            frame: Some((path, machine)),
            queue: first,
            sent_lists: 0,
            started_card: false,
            finished_sending: false,
            started: Instant::now(),
            strip_started: Instant::now(),
            total_us: 0,
            stopping: false,
            frame_at: at,
            frame_rest: l,
            machine: m2,
            rotary: None,
        });
    }

    fn stop(&mut self, h: &Host) {
        if let Some(r) = self.run.as_mut() {
            if !r.stopping {
                r.stopping = true;
                let framing = r.frame.is_some();
                r.frame = None;
                r.queue.clear();
                if let Some(rot) = r.rotary.as_mut() {
                    rot.rest.clear();
                }
                let res = stop(&mut self.link, framing, &r.machine);
                r.finished_sending = true;
                r.started_card = true;
                if let Err(e) = res {
                    h.console("error", format!("Stopping: {e}"));
                }
            }
        }
    }

    fn realtime(&mut self, h: &Host, byte: u8) {
        match byte {
            0x18 => self.stop(h),
            // no pause was ever recorded on this card
            0x21 => h.console("error", "LaserDog can't pause this laser; use Stop.".into()),
            _ => {}
        }
    }

    /// Test rotation and the like: turn the rotary, laser off.
    fn rotary_turn(&mut self, h: &Host, steps: i64, per_rotation: f64) {
        if self.run.is_some() {
            h.console("error", "The laser is busy; stop it first.".into());
            return;
        }
        match turn(&mut self.link, &mut self.axis_at, &mut self.axis_read, steps, per_rotation, &mut 0, &mut |_| {}) {
            Ok(()) => h.console("info", format!("Turned the rotary {steps} steps.")),
            Err(e) => h.console("error", e),
        }
    }

    fn measure(&mut self, h: &Host, _x: f64, _y: f64, _bed_w: f64, _bed_h: f64, _how: MeasureHow) {
        h.console("error", "This laser focuses by hand (bring the two red dots together).".into());
    }

    fn line(&mut self, h: &Host, l: String) {
        h.console("error", format!("This laser doesn't take G-code lines ({l})."));
    }

    fn poll(&mut self, h: &Host) -> Next {
        let link = &mut self.link;
        // ---- feed lists while the card has room, then start it and say no more are coming
        if let Some(r) = self.run.as_mut() {
            if !r.finished_sending {
                let mut fed = 0;
                while fed < 4 {
                    if r.queue.is_empty() {
                        if let Some((path, m)) = r.frame.as_ref() {
                            // more of the outline, sent as full lists only (padding would end the frame)
                            while r.frame_rest.cmds.len() < jcz::LIST_LEN {
                                r.frame_at = jcz::frame_loops(&mut r.frame_rest, path, m, r.frame_at, FRAME_LOOPS);
                            }
                            r.frame_rest.take_full().into_iter().for_each(|b| r.queue.push(b, 0));
                            continue;
                        }
                        break;
                    }
                    match link.status() {
                        Ok(st) if st & jcz::ST_READY != 0 => {}
                        Ok(_) => break,
                        Err(e) => {
                            h.console("error", format!("Lost contact with the laser: {e}"));
                            return Next::Quit;
                        }
                    }
                    let (b, _) = r.queue.pop().unwrap();
                    let sent = link.list(&b).and_then(|_| link.command(&jcz::cmd(jcz::OP_LIST_SENT, [0; 5])));
                    if let Err(e) = sent {
                        h.console("error", format!("Lost contact with the laser: {e}"));
                        return Next::Quit;
                    }
                    r.sent_lists += 1;
                    fed += 1;
                    // the card starts once it has two lists (or all of them, if fewer)
                    if !r.started_card && (r.sent_lists >= 2 || (r.queue.is_empty() && r.frame.is_none())) {
                        let _ = link.command(&jcz::c0(jcz::OP_START));
                        r.started_card = true;
                    }
                }
                if r.queue.is_empty() && r.frame.is_none() {
                    if !r.started_card {
                        let _ = link.command(&jcz::c0(jcz::OP_START));
                        r.started_card = true;
                    }
                    let _ = link.command(&jcz::cmd(jcz::OP_LAST_LIST, [1, 0, 0, 0, 0]));
                    r.finished_sending = true;
                }
            }
        }

        // ---- done?
        if let Some(r) = self.run.as_ref() {
            if r.finished_sending && r.strip_started.elapsed() > Duration::from_millis(100) {
                match link.status() {
                    Ok(st) => {
                        self.failures = 0;
                        if st & jcz::ST_BUSY == 0 {
                            // a rotary job: the next strip, after turning the object
                            let more = r.rotary.as_ref().is_some_and(|x| !x.rest.is_empty()) && !r.stopping;
                            if more {
                                let r = self.run.as_mut().unwrap();
                                let mut heard = Heard::Nothing;
                                let next = next_strip(link, &mut self.axis_at, &mut self.axis_read, r, h, &mut heard);
                                if heard == Heard::Quit {
                                    return Next::Quit;
                                }
                                if let Err(e) = next {
                                    h.console("error", e);
                                    r.stopping = true;
                                    if let Some(rot) = r.rotary.as_mut() {
                                        rot.rest.clear();
                                    }
                                } else if heard == Heard::Nothing {
                                    return Next::Go;
                                }
                            }
                            let r = self.run.as_ref().unwrap();
                            let stopped = r.stopping;
                            let total = r.total_us;
                            let took = r.started.elapsed().as_secs_f64();
                            if jcz::is_fiber(&r.machine) {
                                let _ = link.command(&jcz::fiber_mo(false));
                            }
                            for c in jcz::after_burn() {
                                let _ = link.command(&c);
                            }
                            // a rotary job: back to where it began
                            let (back, per) = r.rotary.as_ref().map_or((0, 1.0), |x| (-x.turned, x.per_rotation));
                            if back != 0 {
                                h.console("info", "Turning the rotary back to where the job began…".into());
                                if let Err(e) = turn(link, &mut self.axis_at, &mut self.axis_read, back, per, &mut 0, &mut |_| {}) {
                                    h.console("error", e);
                                }
                            }
                            self.run = None;
                            status_ev(h.app, "Idle");
                            if total > 0 {
                                crate::session::emit(&h.app, "laser-progress",
                                    Progress { running: false, by_time: true, estimate_s: total as f64 / 1e6, sent: 1000, acked: 1000, total: 1000, errors: 0, elapsed_s: took },
                                );
                            }
                            h.console("info", if total == 0 { "Frame stopped.".into() } else if stopped { "Stopped.".into() } else { format!("Job finished ✓ ({took:.1} s)") });
                        }
                    }
                    Err(e) => {
                        self.failures += 1;
                        if self.failures >= 5 {
                            h.console("error", format!("Lost contact with the laser: {e}"));
                            return Next::Quit;
                        }
                    }
                }
            }
        }
        // ---- progress by time (the card doesn't say how far it is)
        if let Some(r) = self.run.as_ref() {
            if r.total_us > 0 && self.last_prog.elapsed() > Duration::from_millis(500) {
                self.last_prog = Instant::now();
                let el = r.started.elapsed().as_secs_f64();
                let share = (el / (r.total_us as f64 / 1e6).max(0.1)).min(0.99);
                let acked = (share * 1000.0) as usize;
                crate::session::emit(&h.app, "laser-progress", Progress { running: true, by_time: true, estimate_s: r.total_us as f64 / 1e6, sent: acked, acked, total: 1000, errors: 0, elapsed_s: el });
            }
        }
        std::thread::sleep(Duration::from_millis(if self.run.is_some() { 3 } else { 30 }));
        Next::Go
    }

    /// frame light off, lists stopped and a fiber source's master oscillator off, whatever was going on
    fn close(&mut self, _h: &Host) {
        let _ = self.link.command(&jcz::c0(jcz::OP_STOP));
        if self.mo_used {
            let _ = self.link.command(&jcz::fiber_mo(false));
        }
        let _ = self.link.command(&jcz::c0(jcz::OP_PORT));
    }
}

/// Stop what the card is running, then send the beam back to the middle, as the recording ended a
/// frame: stop, new list, position, one short list home, start, no more lists. The frame light goes
/// off once the card is idle (`after_burn`).
fn stop(link: &mut JczLink, framing: bool, m: &Machine) -> Result<(), String> {
    link.command(&jcz::c0(jcz::OP_STOP))?;
    if jcz::is_fiber(m) {
        link.command(&jcz::fiber_mo(false))?;
    }
    let cs = jcz::before_lists(framing);
    let mut pos = (jcz::CENTRE, jcz::CENTRE);
    for c in &cs {
        let r = link.command(c)?;
        if c[0] == jcz::OP_POS as u8 {
            pos = jcz::position(&r).unwrap_or(pos);
        }
    }
    link.command(&jcz::goto_after(pos))?;
    let home = jcz::frame_end(m, pos);
    link.wait_ready(Duration::from_secs(2))?;
    for (b, _) in home.packed() {
        link.list(&b)?;
        link.command(&jcz::cmd(jcz::OP_LIST_SENT, [1, 0, 0, 0, 0]))?;
    }
    link.command(&jcz::c0(jcz::OP_START))?;
    link.command(&jcz::cmd(jcz::OP_LAST_LIST, [1, 0, 0, 0, 0]))?;
    Ok(())
}

/// Where PiLight last sent a JCZ card's axis, kept over a reconnect: the card moves to positions, and goes on counting
/// from its own while it stays on.
static AXIS_AT: AtomicI64 = AtomicI64::new(0);

/// Where the axis is, for a new connection: the card's answer (its layout isn't recorded) is only trusted to say zero,
/// which is a card just switched on, or one never turned. Otherwise it's where PiLight last sent it.
fn axis_at_connect(reply: Option<&[u8]>, last: i64) -> i64 {
    match reply {
        Some(r) if r.len() >= 6 && r[2..6].iter().all(|&b| b == 0) => 0,
        _ => last,
    }
}

/// Turn the rotary by motor steps and wait until it has stopped. The card moves its axis to a position, so PiLight
/// keeps track of where it sent it (`at`, from where the axis was on connecting). Untried on a laser: the first
/// time, the card's own idea of the position is read into the connection log, and the wait says if the card never
/// reported the axis moving.
/// `listen` is called while it waits; setting its flag gives up waiting (the motor finishes the turn it was given:
/// the card has no known way to halt it). `turned` and `at` get the steps as soon as the card has taken the turn, so
/// they're right even when the wait fails.
#[allow(clippy::too_many_arguments)]
fn turn(link: &mut JczLink, at: &mut i64, read: &mut bool, steps: i64, per_rotation: f64, turned: &mut i64, listen: &mut dyn FnMut(&mut bool)) -> Result<(), String> {
    if steps == 0 {
        return Ok(());
    }
    if !*read {
        *read = true;
        let reply = link.command(&jcz::c0(jcz::OP_AXIS_POS));
        *at = axis_at_connect(reply.ok().as_deref(), AXIS_AT.load(Ordering::Relaxed));
    }
    let to = *at + steps;
    for c in jcz::rotary_move(to, per_rotation)? {
        link.command(&c)?;
    }
    *at = to;
    AXIS_AT.store(to, Ordering::Relaxed);
    *turned += steps;
    // wait while the card says the axis moves (bit 0x40); a full turn takes about 1.5 s
    // the time at the card's top speed, which is capped (10,000 steps a second), so a rotary geared very finely
    // takes longer than 2.5 s a turn
    let turns = steps.unsigned_abs() as f64 / pilight_core::bsl::rotary_top(per_rotation) as f64 / 1.5;
    let end = Instant::now() + Duration::from_secs_f64(5.0 + turns * 3.0);
    let began = Instant::now();
    let mut seen = false;
    let mut give_up = false;
    loop {
        listen(&mut give_up);
        if give_up {
            return Ok(());
        }
        let st = link.status()?;
        if st & jcz::ST_AXIS != 0 {
            seen = true;
        } else if seen || began.elapsed() > Duration::from_millis(500) {
            break;
        }
        if Instant::now() > end {
            return Err("The rotary didn't finish turning in time, so LaserDog stopped the job.".into());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    if !seen {
        crate::connlog::line("·", "the card never reported the axis moving (status bit 0x40)");
    }
    Ok(())
}

/// A rotary job's strip has run out: end it as any burn ends, turn the object, and start the next strip.
/// `heard`: a Stop or Disconnect pressed while the object turned; nothing more burns then.
fn next_strip(link: &mut JczLink, at: &mut i64, read: &mut bool, r: &mut Run, h: &Host, heard: &mut Heard) -> Result<(), String> {
    let Some(rot) = r.rotary.as_mut() else { return Ok(()) };
    let Some((job, steps)) = rot.rest.pop_front() else { return Ok(()) };
    let fiber = jcz::is_fiber(&r.machine);
    if fiber {
        link.command(&jcz::fiber_mo(false))?;
    }
    for c in jcz::after_burn() {
        link.command(&c)?;
    }
    turn(link, at, read, steps, rot.per_rotation, &mut rot.turned, &mut |give_up| {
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
    begin(link, false)?;
    if fiber {
        link.command(&jcz::fiber_mo(true))?;
    }
    r.queue = Feed::of(&job, &r.machine);
    r.sent_lists = 0;
    r.started_card = false;
    r.finished_sending = false;
    r.strip_started = Instant::now();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_axis_goes_on_from_where_it_was_after_a_reconnect() {
        // still counting: where PiLight sent it
        assert_eq!(axis_at_connect(Some(&[0, 0, 0x10, 0x27, 0, 0, 0x20, 0]), 10_000), 10_000);
        // switched off and on meanwhile: the card counts from zero again
        assert_eq!(axis_at_connect(Some(&[0, 0, 0, 0, 0, 0, 0x20, 0]), 10_000), 0);
        // no answer
        assert_eq!(axis_at_connect(None, 10_000), 10_000);
        assert_eq!(axis_at_connect(Some(&[]), 0), 0);
    }
}
