//! Aliencell lasers (X1, X1 Lite, E1: one protocol). Wi-Fi: Aliencell's own protocol (`crate::aliencell`), as Aliencell Space uses it:
//! a frame or job goes up as a file, the laser is told to run it and waits for its own button. Its reports come on
//! their own connection (position about 8 times a second, state on change). USB, and the network's "LightBurn
//! Mode": plain GRBL G-code (`stream`).
//!
//! Not known (2026-12-08): a stop or pause PiLight can send. Aliencell Space sends none: in a recording of it, the
//! laser's button paused the job and another press carried on, with nothing sent over the network. Nor jogging.
//! The laser's states, as seen: 2 idle, 16 taking a file, 11 framing, 10 taking a photo, 4 job ready (waiting for
//! the button), 3 and 5 getting ready after the press, 6 running, 7 then 9 paused by the button (a press goes back
//! to 6), 8 seen near a job's end after a pause.

use super::*;
use crate::aliencell::{Aliencell, Feed, Fields};
use crate::connect::{stream, Connect, Cx};

pub struct AliencellConnect;
pub static ALIENCELL_CONNECT: AliencellConnect = AliencellConnect;

impl Connect for AliencellConnect {
    fn id(&self) -> &'static str {
        "aliencell"
    }
    fn opens(&self, kind: &str, _m: &Machine) -> Result<bool, String> {
        Ok(matches!(kind, "aliencell" | "serial" | "tcp"))
    }
    fn open(&self, cx: &Cx, kind: &str, address: &str, machine: Machine) -> Result<(), String> {
        if kind == "serial" {
            return stream(cx, kind, address, machine, Flow::grbl());
        }
        // "tcp" (the network's LightBurn Mode, port 23, how the X1 was set up before this driver) answers unlike GRBL
        // and drops out ("Lightburn Mode has exited"): use the laser's own connection at the same address instead
        let host = address.trim();
        let address = host.strip_suffix(":23").unwrap_or(host);
        let mut client = Aliencell::connect(address).map_err(|e| format!("No Aliencell answered at {}: {e}", address.trim()))?;
        let info = client.info().map_err(|e| format!("The Aliencell at {} didn't answer: {e}", address.trim()))?;
        let feed = Feed::connect(&client.host).map_err(|e| format!("The Aliencell's reports didn't connect: {e}"))?;
        let bed = (machine.bed_w, machine.bed_h);
        cx.start(move |app, rx| {
            let mut s = Session_::new(client, feed, info, bed);
            crate::session::emit(&app, "laser-console", ConsoleMsg {
                dir: "info",
                text: format!(
                    "Connected to {} ({}, firmware {}) at {}.",
                    if s.info.name.is_empty() { "the Aliencell" } else { &s.info.name },
                    s.info.laser_model,
                    s.info.firmware,
                    s.client.host
                ),
            });
            if let Some(why) = s.not_ready() {
                crate::session::emit(&app, "laser-console", ConsoleMsg { dir: "error", text: why });
            }
            super::run(&app, &rx, &mut s);
        });
        Ok(())
    }
}

#[derive(PartialEq, Debug)]
enum Job {
    None,
    /// sent, but the laser's answer got lost: it may be waiting for its button, though PiLight said it failed
    Unsure { est_ms: u64 },
    /// sent; the laser waits for its button
    Ready { sent: Instant, est_ms: u64 },
    /// the button was pressed: the laser gets ready (states 3, 5)
    Preparing { since: Instant, est_ms: u64 },
    Running { since: Instant, est_ms: u64 },
}

#[allow(non_camel_case_types)]
struct Session_ {
    client: Aliencell,
    feed: Feed,
    info: crate::aliencell::Info,
    state: i32,
    job: Job,
    last_report: Instant,
    last_status: Instant,
    /// the beam's position, machine mm
    pos: Option<(f64, f64)>,
    /// its work area, mm (each model has its own; the bed photo is cut to it)
    bed: (f64, f64),
}

/// What PiLight calls each of the laser's states.
fn state_name(state: i32) -> &'static str {
    match state {
        // -1: no state reported yet (it reports only on change)
        -1 | 2 | 16 => "Idle",
        // 4: armed, waiting for the button; 7 → 9: paused with the button (it carries on with another press)
        4 | 7 | 9 => "Hold",
        _ => "Run",
    }
}

impl Session_ {
    fn new(client: Aliencell, feed: Feed, info: crate::aliencell::Info, bed: (f64, f64)) -> Self {
        let state = info.state;
        Session_ { client, feed, info, state, job: Job::None, last_report: Instant::now(), last_status: Instant::now(), pos: None, bed }
    }

    fn take_photo<R: Runtime>(&mut self, h: &Host<R>) -> Result<String, String> {
        if let Some(why) = self.not_ready() {
            return Err(why);
        }
        h.console("info", "Taking a photo with the laser's camera…".into());
        self.client.take_photo()?;
        // the laser reports state 10 while it takes the photo, then idle; the picture is there only then
        let t0 = Instant::now();
        let mut seen = false;
        loop {
            if t0.elapsed() > Duration::from_secs(60) {
                return Err("the laser didn't finish the photo (60 s)".into());
            }
            match self.feed.next()? {
                Some((name, f)) => {
                    self.last_report = Instant::now();
                    self.report(h, &name, &f);
                    if self.state == 10 {
                        seen = true;
                    }
                    if self.state == 2 && (seen || t0.elapsed() > Duration::from_secs(3)) && name == "Status" {
                        break;
                    }
                }
                None => {}
            }
        }
        // the X1's two cameras (X1 and X1 Lite beds): their straightened pictures joined, fitted to burned squares;
        // otherwise (the E1's one front camera, not yet seen) the laser's own picture, laid over the whole bed
        let (bw, bh) = self.bed;
        let two = if bw >= 500.0 { self.client.photo("left_out.jpg").and_then(|l| Ok((l, self.client.photo("right_out.jpg")?))).ok() } else { None };
        let bed = match two {
            Some((left, right)) => pilight_core::aliencell::photos_to_bed(&left, &right, bw, bh, 4.0)?,
            None => {
                let one = self.client.photo("combined.jpg").or_else(|_| self.client.photo("out.jpg"))?;
                pilight_core::aliencell::photo_over_bed(&one, bw, bh, 4.0)?
            }
        };
        let path = h.app.path().app_data_dir().map_err(|e| e.to_string())?.join("aliencell-camera.jpg");
        std::fs::write(&path, &bed).map_err(|e| format!("Could not save the photo: {e}"))?;
        Ok(path.to_string_lossy().into_owned())
    }

    /// Why the laser won't take a frame or a job now (it answers OK and does nothing outside idle: seen 2026-12-08
    /// in state 9, after a job stopped with its button).
    fn not_ready(&self) -> Option<String> {
        match self.state {
            -1 | 2 => None,
            4 => Some("A job is waiting on the laser for its button. Press the button to run it, or clear it on the laser.".into()),
            6 | 3 | 5 | 11 | 16 => Some("The laser is busy. Wait until it's idle.".into()),
            9 | 7 => Some("A job is paused on the laser, and it takes nothing new until that job is done. Press the laser's button to carry on with it, or turn the laser off and on to drop it.".into()),
            s => Some(format!("The laser isn't idle (state {s}), so it would ignore this. Clear it on the laser, or turn the laser off and on.")),
        }
    }

    fn progress<R: Runtime>(&self, h: &Host<R>, running: bool, est_ms: u64, done_ms: u64, since: Instant) {
        let est = est_ms.max(1) as usize;
        let p = Progress {
            running,
            by_time: true,
            estimate_s: est_ms as f64 / 1000.0,
            sent: est,
            acked: (done_ms as usize).min(est),
            total: est,
            elapsed_s: since.elapsed().as_secs_f64(),
            ..Default::default()
        };
        crate::session::emit(h.app, "laser-progress", p);
    }

    fn status<R: Runtime>(&mut self, h: &Host<R>, force: bool) {
        if !force && self.last_status.elapsed() < Duration::from_millis(100) {
            return;
        }
        self.last_status = Instant::now();
        let (x, y) = self.pos.unwrap_or((0.0, 0.0));
        let st = Status { state: state_name(self.state).into(), x, y, mx: x, my: y, has_pos: self.pos.is_some(), ..Default::default() };
        crate::session::emit(h.app, "laser-status", st);
    }

    fn on_state<R: Runtime>(&mut self, h: &Host<R>, state: i32) {
        if state == self.state {
            return;
        }
        let was = self.state;
        self.state = state;
        self.status(h, true);
        match (&self.job, state) {
            (Job::Ready { est_ms, .. } | Job::Unsure { est_ms }, 3 | 5 | 6) => {
                let est = *est_ms;
                h.console("info", "The button was pressed: the laser is getting ready. It takes about 30 seconds before it starts; don't press the button again.".into());
                self.job = Job::Preparing { since: Instant::now(), est_ms: est };
            }
            (Job::Unsure { .. }, 4) => {
                h.console("error", "The laser did get that job: its button would start it. Turn the laser off and on to drop it.".into());
            }
            (Job::Unsure { .. }, 2) if was == 4 => {
                h.console("info", "The laser dropped that job.".into());
                self.job = Job::None;
            }
            _ => {}
        }
        // Aliencell Space answered state 5 with CancelReadyTask every time (2026-12-08); the job then ran
        if state == 5 && matches!(self.job, Job::Preparing { .. }) {
            if let Err(e) = self.client.cancel_ready_task() {
                h.console("error", format!("CancelReadyTask: {e}"));
            }
        }
        match (&self.job, state) {
            (Job::Preparing { est_ms, .. }, 6) => {
                let est = *est_ms;
                h.console("info", "The job is running.".into());
                self.job = Job::Running { since: Instant::now(), est_ms: est };
                self.progress(h, true, est, 0, Instant::now());
            }
            // the laser's button pauses a running job (6 → 7 → 9) and another press carries on (9 → 6): seen
            // 2026-12-08 in a recording of Aliencell Space, which sends nothing for either
            (Job::Running { .. }, 9) if was != 9 => {
                h.console("info", "Paused on the laser. Press its button to carry on.".into());
            }
            (Job::Running { .. }, 6) if was == 9 => {
                h.console("info", "The job is running again.".into());
            }
            (Job::Running { since, est_ms }, 2) => {
                let (since, est) = (*since, *est_ms);
                h.console("info", format!("Job complete in {:.1} s.", since.elapsed().as_secs_f64()));
                self.progress(h, false, est, est, since);
                self.job = Job::None;
            }
            (Job::Ready { .. } | Job::Preparing { .. }, 2) if was != 16 => {
                h.console("info", "The laser went back to idle without running the job.".into());
                self.progress(h, false, 0, 0, Instant::now());
                self.job = Job::None;
            }
            _ => {}
        }
        if state == 11 {
            h.console("info", "Framing…".into());
        }
    }

    fn report<R: Runtime>(&mut self, h: &Host<R>, name: &str, f: &Fields) {
        match name {
            "RealtimeData" => {
                if let Some(p) = f.obj("d.pos") {
                    if let (Some(x), Some(y)) = (p.f64("d.x"), p.f64("d.y")) {
                        // the reported position is the red cross's; the beam is that far from it
                        let (ox, oy) = self.info.cross_offset;
                        self.pos = Some((x - ox, y - oy));
                    }
                }
                if let Job::Running { since, est_ms } = self.job {
                    // milliseconds, despite the name (17 500 at the end of a 17.5 s job)
                    let done = f.i64("d.task_exec_seconds").unwrap_or(0).max(0) as u64;
                    self.progress(h, true, est_ms, done, since);
                }
                self.status(h, false);
            }
            "Events" => {
                if crate::aliencell::event_codes(f).contains(&crate::aliencell::EVENT_REFUSED) {
                    h.console("error", "The laser turned that down: it wasn't ready. Wait a moment and try again.".into());
                }
            }
            "Status" => {
                if let Some(s) = f.i32("d.state") {
                    self.on_state(h, s);
                }
            }
            _ => {}
        }
    }
}

impl<R: Runtime> Session<R> for Session_ {
    fn line(&mut self, h: &Host<R>, _l: String) {
        h.console("error", "This connection (Aliencell's own, on Wi-Fi) doesn't take typed G-code.".into());
    }

    fn planned_frame(&mut self, h: &Host<R>, path: Vec<(f64, f64)>, m: Box<Machine>, _thickness: f64) {
        if let Some(why) = self.not_ready() {
            return h.console("error", why);
        }
        let Some(b) = pilight_core::aliencell::path_bounds(&path, &m) else { return };
        if b.x0 < -0.5 || b.y0 < -0.5 || b.x1 > m.bed_w + 0.5 || b.y1 > m.bed_h + 0.5 {
            return h.console("error", "The frame runs off the work area.".into());
        }
        let g = pilight_core::aliencell::border_gcode(&b);
        let sent = self.client.upload("/Gcode/upload", "border.gcode", g.as_bytes()).and_then(|path| {
            std::thread::sleep(Duration::from_millis(1200));
            self.client.walk_border(b.x0, b.y0, &path)
        });
        match sent {
            Ok(()) => h.console("info", "Frame sent: the laser traces it with its red cross.".into()),
            Err(e) => h.console("error", format!("Could not frame: {e}")),
        }
    }

    fn planned_job(&mut self, h: &Host<R>, job: Box<pilight_core::plan::Job>, m: Box<Machine>, thickness: f64, _task: String) -> Next {
        if !matches!(self.job, Job::None | Job::Unsure { .. }) {
            h.console("error", "A job is already waiting or running on the laser. Press its button to stop it first.".into());
            return Next::Go;
        }
        if let Some(why) = self.not_ready() {
            upload_event(h.app, "failed", 0);
            h.console("error", why);
            return Next::Go;
        }
        let ctx = pilight_core::plugin::JobCtx { thickness, ..Default::default() };
        let file = match pilight_core::plugin::plugin_for(&m).job_file(&job, &m, &ctx) {
            Ok(pilight_core::plugin::JobFile::Upload(b)) => b,
            Ok(_) => return Next::Go,
            Err(e) => {
                upload_event(h.app, "failed", 0);
                h.console("error", e);
                return Next::Go;
            }
        };
        let est_ms = pilight_core::aliencell::job_bounds(&job, &m).map(|b| estimate_ms(&job, &m, &b)).unwrap_or(0);
        h.console("info", format!("Sending the job ({:.1} KB)…", file.len() as f64 / 1024.0));
        upload_event(h.app, "sending", file.len());
        let sent = self.client.upload("/ALFile/upload", "PiLight.al", &file).and_then(|path| {
            // the file is moved into place about a second after the upload's answer (Aliencell Space waited for it)
            std::thread::sleep(Duration::from_millis(1200));
            // right after a frame the laser may say it's idle yet refuse a job for a while (code 1520103, "state …
            // match", 2026-12-08): try again for up to 15 s
            let end = Instant::now() + Duration::from_secs(15);
            loop {
                match self.client.exec_file(&path) {
                    Err(e) if e.contains("1520103") && Instant::now() < end => {
                        h.console("info", "The laser isn't ready for a job yet; trying again…".into());
                        std::thread::sleep(Duration::from_secs(2));
                    }
                    r => break r,
                }
            }
        });
        upload_event(h.app, if sent.is_ok() { "done" } else { "failed" }, 0);
        match sent {
            Ok(()) => {
                h.console("info", "Ready ✓ — press the button on the laser to start. Pressing it again pauses the job.".into());
                self.job = Job::Ready { sent: Instant::now(), est_ms };
            }
            Err(e) => {
                h.console("error", format!("Could not send the job: {e}"));
                // it may have heard ExecFile, with only its answer lost, and no known command takes a job back
                if self.client.unanswered {
                    self.job = Job::Unsure { est_ms };
                    h.alert("The laser stopped answering while it got the job ready, so it may have it. Don't press its button: turn the laser off and on first.".into());
                }
            }
        }
        Next::Go
    }

    /// The bed photo (the Camera panel's Take photo): the laser takes it (state 10, ~15 s), then it's cut to the work
    /// area and sent as a field photo, which lines up with the bed by scale alone.
    fn photo(&mut self, h: &Host<R>, _camera: String, _thickness: f64) -> Next {
        let res = self.take_photo(h);
        let msg = match res {
            Ok(path) => {
                h.console("info", "Photo taken ✓".into());
                serde_json::json!({ "camera": "field", "path": path, "error": null, "blobs": [] })
            }
            Err(e) => {
                h.console("error", format!("Photo failed: {e}"));
                serde_json::json!({ "camera": "field", "path": null, "error": e, "blobs": [] })
            }
        };
        crate::session::emit(h.app, "xtool-photo", msg);
        Next::Go
    }

    fn realtime(&mut self, h: &Host<R>, b: u8) {
        if matches!(b, b'!' | b'~') {
            h.console("error", "LaserDog can't pause this laser: press the button on the laser to pause or carry on.".into());
        }
    }

    fn stop(&mut self, h: &Host<R>) {
        h.console("error", "LaserDog can't stop this laser: press the button on the laser to pause the job (turning the laser off and on drops it).".into());
    }

    fn poll(&mut self, h: &Host<R>) -> Next {
        for _ in 0..20 {
            match self.feed.next() {
                Ok(Some((name, f))) => {
                    self.last_report = Instant::now();
                    self.report(h, &name, &f);
                }
                Ok(None) => break,
                Err(e) => {
                    h.console("error", format!("Lost the laser's reports: {e}"));
                    return Next::Quit;
                }
            }
        }
        if self.last_report.elapsed() > Duration::from_secs(10) {
            h.console("error", "The laser stopped reporting (10 s). Is it still on the network?".into());
            return Next::Quit;
        }
        if let Job::Ready { sent, .. } = self.job {
            if sent.elapsed() > Duration::from_secs(600) {
                h.console("info", "The job is still waiting for the laser's button.".into());
                self.job = Job::Ready { sent: Instant::now(), est_ms: 0 };
            }
        }
        Next::Go
    }

    /// The connection is ending. The laser keeps its job, and no known command takes it back: say so.
    fn close(&mut self, h: &Host<R>) {
        match self.job {
            Job::Ready { .. } => h.alert("The job is still on the laser, and its button would start it. Turn the laser off and on to drop the job.".into()),
            Job::Preparing { .. } | Job::Running { .. } => h.alert("The job may still be running on the laser. Check it: its button pauses the job.".into()),
            // Unsure: already told not to press the button
            Job::None | Job::Unsure { .. } => {}
        }
    }
}

/// The job's time at its feeds (no acceleration), for the progress bar until the laser reports.
fn estimate_ms(job: &pilight_core::plan::Job, m: &Machine, b: &pilight_core::aliencell::Bounds) -> u64 {
    let (mut x, mut y) = (b.x0, b.y0);
    let mut s = 0.0;
    for v in job.sections.iter().flat_map(|s| s.moves.iter()) {
        let (nx, ny) = m.to_machine(v.x, v.y);
        s += (nx - x).hypot(ny - y) / v.feed.max(1.0) * 60.0;
        (x, y) = (nx, ny);
    }
    (s * 1000.0) as u64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::aliencell::fake;
    use std::sync::mpsc::{channel, Sender};
    use std::sync::{Arc, Mutex};
    use tauri::{test::MockRuntime, Listener};

    /// PiLight's side of a connection to the pretend laser.
    struct Bench {
        _app: tauri::App<MockRuntime>,
        laser: fake::Shared,
        tx: Sender<Cmd>,
        log: Arc<Mutex<Vec<String>>>,
        thread: std::thread::JoinHandle<()>,
    }

    fn x1() -> Box<Machine> {
        serde_json::from_str(r#"{"controller":"grbl","family":"aliencell","model":"X1-PW20-01","watts":20,"origin":"rearLeft","bedW":610,"bedH":465,"maxRate":24000}"#).unwrap()
    }

    impl Bench {
        fn new() -> Bench {
            let (net, laser) = fake::start();
            let mut client = Aliencell::connect_at("127.0.0.1", net).unwrap();
            let info = client.info().unwrap();
            let feed = Feed::connect_at("127.0.0.1", net).unwrap();
            let app = tauri::test::mock_app();
            let log = Arc::new(Mutex::new(Vec::new()));
            for name in ["laser-console", "laser-alert", "laser-closed"] {
                let log = log.clone();
                app.listen_any(name, move |e| log.lock().unwrap().push(format!("{name} {}", e.payload())));
            }
            let (tx, rx) = channel();
            let h = app.handle().clone();
            let thread = std::thread::spawn(move || crate::session::run(&h, &rx, &mut Session_::new(client, feed, info, (610.0, 465.0))));
            Bench { _app: app, laser, tx, log, thread }
        }
        fn heard(&self, event: &str, text: &str) -> bool {
            self.log.lock().unwrap().iter().any(|l| l.starts_with(event) && l.contains(text))
        }
        /// wait until `event` says `text` (at most 8 s)
        fn hears(&self, event: &str, text: &str) {
            let end = Instant::now() + Duration::from_secs(8);
            while !self.heard(event, text) {
                assert!(Instant::now() < end, "never heard {event} {text:?}: {:#?}", self.log.lock().unwrap());
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        fn start_job(&self) {
            let mv = |x, power, rapid| pilight_core::plan::Mv { x, y: 20.0, power, feed: 3000.0, rapid };
            let section = pilight_core::plan::Section { layer: Default::default(), moves: vec![mv(20.0, 0.0, true), mv(60.0, 0.5, false)].into(), depth: 0.0, repeat: 1 };
            let job = pilight_core::plan::Job { sections: vec![section], ..Default::default() };
            self.tx.send(Cmd::JobV2(Box::new(job), x1(), 0.0, String::new())).unwrap();
        }
        fn frame(&self) {
            let path = vec![(20.0, 20.0), (60.0, 20.0), (60.0, 60.0), (20.0, 20.0)];
            self.tx.send(Cmd::FrameV2(path, x1(), 0.0)).unwrap();
        }
        /// the laser goes through these states
        fn laser_goes(&self, states: &[i32]) {
            for &s in states {
                self.laser.lock().unwrap().state = s;
                std::thread::sleep(Duration::from_millis(150));
            }
        }
        /// disconnect; everything said, and what the laser was asked
        fn leave(self) -> (String, Vec<String>) {
            let _ = self.tx.send(Cmd::Disconnect);
            self.thread.join().unwrap();
            let asked = self.laser.lock().unwrap().asked.clone();
            let log = self.log.lock().unwrap().join("\n");
            (log, asked)
        }
    }

    #[test]
    fn a_job_waits_for_the_button_then_runs_to_the_end() {
        let b = Bench::new();
        b.start_job();
        b.hears("laser-console", "Ready ✓");
        b.laser_goes(&[3, 5, 6]);
        b.hears("laser-console", "The job is running.");
        b.laser_goes(&[2]);
        b.hears("laser-console", "Job complete");
        let (log, asked) = b.leave();
        assert!(!log.contains("laser-alert"), "nothing to warn about: {log}");
        assert_eq!(asked, ["ExecFile", "CancelReadyTask"]);
    }

    /// The laser took the job and only its answer got lost: its button would start it, so say so, and follow the job if
    /// the button is pressed all the same.
    #[test]
    fn a_job_whose_answer_got_lost_is_an_alert() {
        let b = Bench::new();
        b.laser.lock().unwrap().late = Some(("ExecFile", 1500));
        b.start_job();
        b.hears("laser-console", "Could not send the job");
        b.hears("laser-alert", "Don't press its button");
        b.hears("laser-console", "The laser did get that job");
        b.start_job();
        b.hears("laser-console", "A job is waiting on the laser for its button");
        b.laser_goes(&[3, 5, 6]);
        b.hears("laser-console", "The job is running.");
        b.laser_goes(&[2]);
        b.hears("laser-console", "Job complete");
        assert_eq!(b.leave().1, ["ExecFile", "CancelReadyTask"]);
    }

    /// It never got the job: PiLight can't know that, but Start works again.
    #[test]
    fn start_works_again_after_a_lost_answer_if_the_laser_is_idle() {
        let b = Bench::new();
        {
            let mut l = b.laser.lock().unwrap();
            (l.late, l.refuse) = (Some(("ExecFile", 600)), Some("ExecFile"));
        }
        b.start_job();
        b.hears("laser-alert", "Don't press its button");
        {
            let mut l = b.laser.lock().unwrap();
            (l.late, l.refuse) = (None, None);
        }
        b.start_job();
        b.hears("laser-console", "Ready ✓");
        b.leave();
    }

    /// The frame's late OK must not be taken for the job's answer (the laser refused the job).
    #[test]
    fn a_late_answer_is_not_taken_for_the_next_one() {
        let b = Bench::new();
        {
            let mut l = b.laser.lock().unwrap();
            (l.late, l.refuse) = (Some(("WalkBorder", 600)), Some("ExecFile"));
        }
        b.frame();
        b.hears("laser-console", "Could not frame");
        std::thread::sleep(Duration::from_millis(500));
        b.start_job();
        b.hears("laser-console", "the laser refused ExecFile");
        let (log, _) = b.leave();
        assert!(!log.contains("Ready ✓"), "{log}");
        assert!(!log.contains("laser-alert"), "a refused job isn't on the laser: {log}");
    }

    #[test]
    fn disconnecting_with_a_job_on_the_laser_is_an_alert() {
        let b = Bench::new();
        b.start_job();
        b.hears("laser-console", "Ready ✓");
        let (log, _) = b.leave();
        assert!(log.contains("laser-alert") && log.contains("its button would start it"), "{log}");
        let alert = log.find("laser-alert").unwrap();
        assert!(alert < log.find("laser-closed").unwrap(), "said while the tab still has the connection");
    }

    #[test]
    fn losing_the_laser_is_an_alert_if_it_has_a_job() {
        for (states, says) in [(&[][..], "its button would start it"), (&[3, 5, 6][..], "may still be running")] {
            let b = Bench::new();
            b.start_job();
            b.hears("laser-console", "Ready ✓");
            b.laser_goes(states);
            b.laser.lock().unwrap().gone = true;
            b.hears("laser-closed", "");
            assert!(b.heard("laser-alert", says), "{:#?}", b.log.lock().unwrap());
        }
        let b = Bench::new();
        b.laser.lock().unwrap().gone = true;
        b.hears("laser-closed", "");
        assert!(!b.heard("laser-alert", ""), "no job, nothing to warn about");
    }
}
