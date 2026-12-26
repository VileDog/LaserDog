//! GRBL lasers (USB, network, the virtual laser): streaming G-code with flow control, status, alarms.

use super::*;

/// The GRBL plug-in's connect side (docs/PLUGINS.md §4.2): USB (serial) or the network, streamed with GRBL's flow
/// control.
pub struct GrblConnect;
pub static GRBL_CONNECT: GrblConnect = GrblConnect;

impl crate::connect::Connect for GrblConnect {
    fn id(&self) -> &'static str {
        "grbl"
    }
    fn opens(&self, kind: &str, _m: &Machine) -> Result<bool, String> {
        Ok(matches!(kind, "serial" | "tcp"))
    }
    fn open(&self, cx: &crate::connect::Cx, kind: &str, address: &str, machine: Machine) -> Result<(), String> {
        crate::connect::stream(cx, kind, address, machine, Flow::grbl())
    }
}

pub fn run_grbl<R: Runtime>(app: AppHandle<R>, link: Box<dyn Link>, machine: Machine, rx: Receiver<Cmd>, flow: Flow) {
    crate::session::emit(&app, "laser-console", ConsoleMsg { dir: "info", text: format!("Connected via {}", link.describe()) });
    let mut s = Grbl {
        link,
        machine,
        flow,
        manual: VecDeque::new(),
        job: Vec::new(),
        job_idx: 0,
        inflight: VecDeque::new(),
        prog: Progress::default(),
        job_started: Instant::now(),
        linebuf: Vec::new(),
        last_poll: Instant::now(),
        last_prog: Instant::now(),
        unlock_after_reset: false,
        unlocking: None,
        idle_seen_after_job: 0,
        idle_since: None,
        told_unanswered: false,
        welcomed: false,
        manual_used: false,
        overrides: None,
        last_jog: None,
    };
    super::run(&app, &rx, &mut s);
}

struct Grbl {
    link: Box<dyn Link>,
    machine: Machine,
    flow: Flow,
    manual: VecDeque<String>,
    job: Vec<String>,
    job_idx: usize,
    /// bytes, the job line it is (its place in `job`; none: typed or a jog), when sent
    inflight: VecDeque<(usize, Option<usize>, Instant)>,
    prog: Progress,
    job_started: Instant,
    linebuf: Vec<u8>,
    last_poll: Instant,
    last_prog: Instant,
    unlock_after_reset: bool,
    /// the unlock after PiLight's own reset: when it was last sent, and how often (none: the laser isn't locked any more)
    unlocking: Option<(Instant, u32)>,
    idle_seen_after_job: u32,
    /// the laser has reported Idle, with nothing else said, since then
    idle_since: Option<Instant>,
    /// this job's unanswered lines have been reported
    told_unanswered: bool,
    /// its welcome line has come (GRBL sends one when it starts, often because PiLight connected)
    welcomed: bool,
    /// A typed command may have left the spindle output on.
    manual_used: bool,
    overrides: Option<[u32; 2]>,
    last_jog: Option<(String, Instant)>,
}

/// No status report this long after connecting: an empty line shows what it is. GRBL just says `ok`; Marlin only reads whole
/// lines, so it answers all the `?` it was sent with "Unknown command".
const SILENT: Duration = Duration::from_secs(4);
const PLAIN_SPEED_AND_POWER: [u8; 2] = [0x90, 0x99];

/// Still locked this long after the unlock that follows Stop: the laser wasn't listening yet, so it's sent again. An Ortur
/// Aufero 2 S2 says it's ready a moment too early and drops it, and then refused the next job (2026-12-23).
const UNLOCK_AGAIN: Duration = Duration::from_millis(500);
const UNLOCK_TRIES: u32 = 4;

/// Room kept free in GRBL's buffer for the lines something else sends it (`$` and its line end).
const STRAY_ROOM: usize = 4;

/// Idle this long with lines unanswered: their answers aren't coming (a line lost on the way, a reset PiLight didn't
/// see). Longer than any pause (G4) jobs have, which GRBL also reports as Idle.
const UNANSWERED: Duration = Duration::from_secs(20);

impl Grbl {
    fn start<R: Runtime>(&mut self, h: &Host<R>, lines: Vec<String>, framing: bool) {
        // never in place of a running one: the rest of it would be lost, with its buffered lines still burning
        if self.prog.running {
            h.console("error", "The laser is still busy; stop it or wait for it to finish.".into());
            return;
        }
        // what was changed during the last job isn't for this one
        if self.overrides.is_some_and(|o| o != [100, 100]) {
            let _ = self.link.write_all(&PLAIN_SPEED_AND_POWER);
        }
        self.job = lines.into_iter().map(|l| strip(&l)).filter(|l| !l.is_empty()).collect();
        self.job_idx = 0;
        self.prog = Progress { running: true, total: self.job.len(), ..Default::default() };
        self.job_started = Instant::now();
        self.idle_seen_after_job = 0;
        self.told_unanswered = false;
        h.console("info", format!("{}: {} lines", if framing { "Framing" } else { "Job started" }, self.job.len()));
    }
}

impl<R: Runtime> Session<R> for Grbl {
    fn line(&mut self, _h: &Host<R>, line: String) {
        self.manual_used = true;
        self.manual.push_back(line);
    }

    fn realtime(&mut self, _h: &Host<R>, byte: u8) {
        if byte == 0x85 {
            // Cancel queued jogs too. Keep manual spindle-off commands.
            self.manual.retain(|line| !line.starts_with("$J="));
        }
        let _ = self.link.write_all(&[byte]);
    }

    fn job(&mut self, h: &Host<R>, lines: Vec<String>) {
        self.start(h, lines, false);
    }

    /// GRBL traces a frame as a job
    fn frame(&mut self, h: &Host<R>, lines: Vec<String>) {
        self.start(h, lines, true);
    }

    fn stop(&mut self, h: &Host<R>) {
        let _ = self.link.write_all(&[0x18]);
        self.job.clear();
        self.job_idx = 0;
        self.manual.clear();
        self.inflight.clear();
        if self.prog.running {
            self.prog.running = false;
            crate::session::emit(&h.app, "laser-progress", self.prog.clone());
        }
        self.unlock_after_reset = true;
        self.unlocking = None;
        h.console("info", "Stopped (soft reset).".into());
    }

    /// A job or frame still running is stopped: GRBL would finish the lines it has, and with constant power (M3) the
    /// beam would then stay on with the head still.
    fn close(&mut self, h: &Host<R>) {
        if self.prog.running {
            let _ = self.link.write_all(&[0x18]);
            h.console("info", "Stopped the laser (soft reset).".into());
            // let the byte leave before the port closes
            std::thread::sleep(Duration::from_millis(100));
        } else if self.manual_used {
            if self.link.write_all(b"M5\n").is_err() {
                h.alert("Could not turn the laser off before disconnecting. Turn it off at the laser.".into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    fn poll(&mut self, h: &Host<R>) -> Next {
        let app = h.app;
        let flow = self.flow;
        // ---- send (character-counting flow control)
        let used = |q: &VecDeque<(usize, Option<usize>, Instant)>| q.iter().map(|x| x.0).sum::<usize>();
        while let Some(l) = self.manual.front() {
            if used(&self.inflight) + l.len() + 1 > flow.rx_limit && !self.inflight.is_empty() {
                break;
            }
            let l = self.manual.pop_front().unwrap();
            if let Err(e) = self.link.write_all(format!("{l}\n").as_bytes()) {
                h.console("error", format!("Connection lost: {e}"));
                return Next::Quit;
            }
            let repeated = self.last_jog.as_ref().is_some_and(|(prev, at)| *prev == l && at.elapsed() < Duration::from_millis(400));
            if !repeated {
                h.console("tx", l.clone());
            }
            self.last_jog = l.starts_with("$J=").then(|| (l.clone(), Instant::now()));
            self.inflight.push_back((l.len() + 1, None, Instant::now()));
        }
        while self.prog.running && self.job_idx < self.job.len() {
            let l = &self.job[self.job_idx];
            if used(&self.inflight) + l.len() + 1 > flow.rx_limit && !self.inflight.is_empty() {
                break;
            }
            if let Err(e) = self.link.write_all(format!("{l}\n").as_bytes()) {
                h.console("error", format!("Connection lost: {e}"));
                return Next::Quit;
            }
            self.inflight.push_back((l.len() + 1, Some(self.job_idx), Instant::now()));
            self.job_idx += 1;
            self.prog.sent = self.job_idx;
        }

        // ---- status polling
        if flow.poll_status && self.last_poll.elapsed() > Duration::from_millis(150) {
            if let Err(e) = self.link.write_all(b"?") {
                h.console("error", format!("Connection lost: {e}"));
                return Next::Quit;
            }
            self.last_poll = Instant::now();
        }

        // ---- receive
        let mut buf = [0u8; 8192];
        match self.link.read(&mut buf) {
            Ok(n) => self.linebuf.extend_from_slice(&buf[..n]),
            Err(e) => {
                h.console("error", format!("Connection lost: {e}"));
                return Next::Quit;
            }
        }
        while let Some(pos) = self.linebuf.iter().position(|&b| b == b'\n') {
            let raw: Vec<u8> = self.linebuf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&raw).trim().to_string();
            if line.is_empty() {
                continue;
            }
            let prog = &mut self.prog;
            if !line.starts_with('<') {
                self.idle_since = None;
            }
            if line == "ok" || line.starts_with("error") {
                let answered = self.inflight.pop_front();
                let of_job = answered.and_then(|l| l.1);
                // Job acknowledgements are covered by progress. Show replies to
                // manually entered commands in the console as well.
                if line == "ok" && answered.is_some_and(|l| l.1.is_none()) {
                    h.console("rx", line.clone());
                }
                if of_job.is_some() {
                    prog.acked += 1;
                }
                if line.starts_with("error") {
                    prog.errors += 1;
                    let at = of_job.filter(|_| prog.running).map(|i| format!(" (job line {})", i + 1)).unwrap_or_default();
                    h.console("error", format!("{}{at} — {}", line, grbl_error(&line)));
                    // a move or a power the laser didn't take: the rest would burn from the wrong place, or wrongly
                    // (the user, 2026-12-12)
                    let refused = of_job.filter(|_| prog.running).and_then(|i| Some((i, self.job.get(i)?.clone())));
                    if let Some((i, code)) = refused.filter(|(_, code)| burns_wrong_without(code)) {
                        self.stop(h);
                        h.alert(format!("The laser refused line {} of the job ({code}), so LaserDog stopped it: {line}, {}.", i + 1, grbl_error(&line)));
                    }
                }
            } else if line.starts_with('<') {
                if let Some(mut st) = parse_status(&line, &self.machine) {
                    self.overrides = st.overrides.or(self.overrides);
                    st.overrides = self.overrides;
                    if let Some((sent, tries)) = self.unlocking {
                        if !st.state.starts_with("Alarm") || prog.running || tries >= UNLOCK_TRIES {
                            self.unlocking = None;
                        } else if sent.elapsed() > UNLOCK_AGAIN && self.manual.is_empty() && self.inflight.len() <= 1 {
                            // the one before was never answered
                            self.inflight.clear();
                            self.manual.push_back("$X".into());
                            self.unlocking = Some((Instant::now(), tries + 1));
                        }
                    }
                    if prog.running && prog.acked >= prog.total && st.state == "Idle" {
                        self.idle_seen_after_job += 1;
                    }
                    if st.state != "Idle" {
                        self.idle_since = None;
                    } else if self.idle_since.is_none() {
                        self.idle_since = Some(Instant::now());
                    }
                    crate::session::emit(&app, "laser-status", st);
                }
            } else if line.starts_with("ALARM") {
                h.console("error", format!("{line} — {}", grbl_alarm(&line)));
                // GRBL resets itself after an alarm: what it had is gone, and so are the answers (a failed homing's
                // would otherwise be waited for for good, and the next job never counted as done)
                self.inflight.clear();
                // a new alarm is the user's to look at
                self.unlocking = None;
                if prog.running {
                    self.job.clear();
                    prog.running = false;
                    crate::session::emit(&app, "laser-progress", prog.clone());
                }
            } else {
                // another welcome line, not from connecting or PiLight's own reset: it restarted by itself, so nothing
                // sent before will be answered. (The first can still be waiting to be read when a job starts.)
                let welcome = line.starts_with("Grbl") && line.contains("for help");
                let restarted = welcome && !self.unlock_after_reset && (self.welcomed || prog.acked > 0);
                self.welcomed |= welcome;
                if restarted {
                    self.inflight.clear();
                    if prog.running {
                        self.job.clear();
                        prog.running = false;
                        crate::session::emit(&app, "laser-progress", prog.clone());
                        h.console("error", "The laser restarted, so the job stopped.".into());
                    }
                }
                if line.starts_with("Grbl") && self.unlock_after_reset {
                    self.unlock_after_reset = false;
                    self.manual.push_back("$X".into());
                    self.unlocking = Some((Instant::now(), 1));
                }
                h.console("rx", line);
            }
        }

        // ---- unanswered lines: stop rather than guess
        if let (Some(limit), Some(front)) = (flow.ok_timeout, self.inflight.front()) {
            if front.2.elapsed() > limit {
                let in_job = front.1.is_some();
                self.inflight.clear();
                if in_job && self.prog.running {
                    self.job.clear();
                    self.prog.running = false;
                    crate::session::emit(&app, "laser-progress", self.prog.clone());
                    h.console(
                        "error",
                        format!(
                            "No reply from the machine for {:.0} s after line {} — job stopped for safety. This machine may not acknowledge G-code over USB; try Wi-Fi, and please keep this console log.",
                            limit.as_secs_f64(),
                            self.prog.sent
                        ),
                    );
                } else {
                    h.console("error", "No reply from the machine to that command.".into());
                }
            }
        }

        if !self.inflight.is_empty() && self.idle_since.is_some_and(|t| t.elapsed() > UNANSWERED) && self.inflight.iter().all(|l| l.2.elapsed() > UNANSWERED) {
            let n = self.inflight.len();
            let of_job = self.prog.running && self.inflight.iter().any(|l| l.1.is_some());
            self.inflight.clear();
            h.console("error", format!("The laser is idle but never answered {n} line{}; LaserDog carries on without.", if n == 1 { "" } else { "s" }));
            // a line the laser never got is a side missing from a shape (a square came out as a triangle, 2026-12-19)
            if of_job && !self.told_unanswered {
                self.told_unanswered = true;
                let wifi = if self.link.describe().starts_with("tcp") { " Some lasers lose data over Wi-Fi: try the USB cable." } else { "" };
                h.alert(format!("The laser didn't answer part of the job, so lines may be missing from the result. Check it before you move the material.{wifi}"));
            }
            // a job with every line sent: the laser has done what it got
            if self.prog.running && self.job_idx >= self.job.len() {
                self.prog.errors += 1;
                self.prog.acked = self.prog.total;
            }
        }

        // ---- progress / completion (without status polls: finished when all lines are acknowledged)
        if self.prog.running && !flow.poll_status && self.job_idx >= self.job.len() && self.inflight.is_empty() {
            self.idle_seen_after_job = 2;
        }
        if self.prog.running && self.idle_seen_after_job >= 2 {
            self.prog.running = false;
            self.prog.elapsed_s = self.job_started.elapsed().as_secs_f64();
            h.console("info", format!("Job complete in {:.1} s ({} errors)", self.prog.elapsed_s, self.prog.errors));
            crate::session::emit(&app, "laser-progress", self.prog.clone());
        }
        if self.prog.running && self.last_prog.elapsed() > Duration::from_millis(120) {
            self.prog.elapsed_s = self.job_started.elapsed().as_secs_f64();
            crate::session::emit(&app, "laser-progress", self.prog.clone());
            self.last_prog = Instant::now();
        }
        Next::Go
    }
}


/// The states GRBL 1.1 (and 0.9) begin a status report with.
const GRBL_STATES: &[&str] = &["Idle", "Run", "Hold", "Jog", "Alarm", "Door", "Check", "Home", "Sleep"];

pub(crate) fn parse_status(line: &str, m: &Machine) -> Option<Status> {
    let body = line.trim_start_matches('<').trim_end_matches('>');
    let mut parts = body.split('|');
    let state = parts.next()?.split(':').next()?.to_string();
    // A status report starts with GRBL's state. The Aliencell X1's Wi-Fi firmware also sends
    // "<MPos:x,y,z>" with no state (2026-12-08); read as a state, it made the laser flicker
    // between Idle and "MPos" at 0, 0. Lines without a known state are skipped.
    if !GRBL_STATES.contains(&state.as_str()) {
        return None;
    }
    let mut st = Status { state, ..Default::default() };
    for p in parts {
        if let Some(v) = p.strip_prefix("MPos:").or_else(|| p.strip_prefix("WPos:")) {
            let n: Vec<f64> = v.split(',').filter_map(|x| x.parse().ok()).collect();
            if n.len() >= 2 {
                st.mx = n[0];
                st.my = n[1];
            }
            if n.len() >= 3 {
                st.mz = n[2];
            }
        } else if let Some(v) = p.strip_prefix("FS:") {
            let n: Vec<f64> = v.split(',').filter_map(|x| x.parse().ok()).collect();
            st.feed = *n.first().unwrap_or(&0.0);
            st.s = *n.get(1).unwrap_or(&0.0);
        } else if let Some(v) = p.strip_prefix("Ov:") {
            // speed, rapid moves, power
            let n: Vec<u32> = v.split(',').filter_map(|x| x.parse().ok()).collect();
            if n.len() == 3 {
                st.overrides = Some([n[0], n[2]]);
            }
        }
    }
    let (x, y) = m.to_design(st.mx, st.my);
    st.x = x;
    st.y = y;
    st.has_pos = true;
    Some(st)
}

/// Does the rest of a job burn wrongly if the laser didn't take this line? Yes for moves, positioning and the beam
/// (M3, M4, M5, S, F). Not for air assist, fans and other outputs, pauses, `$` lines, or modes GRBL is in anyway (G21: a
/// controller that doesn't know it only works in mm).
fn burns_wrong_without(code: &str) -> bool {
    if code.starts_with('$') {
        return false;
    }
    // the line's G and M words, as whole numbers (G38.2 → 38)
    let words = |letter: char| {
        code.split(|c: char| c.eq_ignore_ascii_case(&letter))
            .skip(1)
            .filter_map(|w| w.trim_start().split(|c: char| !c.is_ascii_digit()).next()?.parse::<u32>().ok())
            .collect::<Vec<_>>()
    };
    let (g, m) = (words('G'), words('M'));
    if g.is_empty() && m.is_empty() {
        return true; // "X10Y5": the move before goes on
    }
    g.iter().any(|n| matches!(n, 0..=3 | 5 | 10 | 20 | 28 | 30 | 38 | 53..=59 | 90..=92)) || m.iter().any(|n| matches!(n, 3..=5))
}

pub(crate) fn grbl_error(l: &str) -> &'static str {
    match l.trim_start_matches("error:").parse::<u32>().unwrap_or(0) {
        1 => "G-code word missing a letter",
        2 => "Number missing or invalid",
        3 => "Unrecognized $ command",
        5 => "Homing is not enabled ($22)",
        8 => "Command needs the machine to be Idle",
        9 => "Locked by an alarm — unlock ($X) or home first",
        15 => "Jog would leave the work area",
        16 => "Invalid jog command",
        20 => "Unsupported G-code command",
        22 => "Feed rate not set",
        33 => "Invalid arc",
        _ => "See GRBL error table",
    }
}

pub(crate) fn grbl_alarm(l: &str) -> &'static str {
    match l.trim_start_matches("ALARM:").parse::<u32>().unwrap_or(0) {
        1 => "Hard limit triggered — position lost, re-home",
        2 => "Move would exceed the work area (soft limit)",
        3 => "Reset while moving — position may be lost, re-home",
        8 | 9 => "Homing failed",
        _ => "Controller alarm",
    }
}

#[cfg(test)]
mod status_tests {
    use super::*;

    #[test]
    fn a_status_line_without_a_state_is_skipped() {
        let m = Machine::default();
        // The Aliencell X1 over Wi-Fi answers each "?" with both of these.
        assert!(parse_status("<MPos:-8.00,0.00,0.00>", &m).is_none());
        let st = parse_status("<Idle|WPos:-8.00,0.00,0.00|FS:0.0,0>", &m).unwrap();
        assert_eq!(st.state, "Idle");
        assert_eq!(st.mx, -8.0);
        // Every GRBL state still reads, sub-states included.
        for (line, state) in [("<Run|MPos:1,2,0>", "Run"), ("<Hold:0|MPos:1,2,0>", "Hold"), ("<Door:1|MPos:0,0,0>", "Door"), ("<Alarm|MPos:0,0,0>", "Alarm"), ("<Jog|MPos:0,0,0>", "Jog"), ("<Home|MPos:0,0,0>", "Home")] {
            assert_eq!(parse_status(line, &m).unwrap().state, state, "{line}");
        }
        assert!(parse_status("<>", &m).is_none());
    }
}

#[cfg(test)]
mod refused_tests {
    use super::burns_wrong_without;

    #[test]
    fn which_refused_lines_spoil_a_job() {
        for l in ["G0X10Y5", "G1X1S500F600", "X10Y5", "S200", "G3X1Y1I0J1", "M4 S0", "M5", "M03", "G90", "G91", "G92 X0", "g1 x5", "M8 G1 X5"] {
            assert!(burns_wrong_without(l), "{l}");
        }
        for l in ["M8", "M9", "M106 S255", "M107", "G4 P0.5", "G21", "$32=1", "M62 P2", "G64", "T1 M6"] {
            assert!(!burns_wrong_without(l), "{l}");
        }
    }
}
