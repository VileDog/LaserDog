//! Newer xTool lasers (X1, F2 Ultra, P2 / P3) on the network: the session (docs/PLUGINS.md §4.2).
//! `run_xtool_v2` connects and pairs, then runs `XtoolV2` as a `Session`: jobs and frames (`jobs.rs`), Measure
//! (`measure.rs`), photos (`photos.rs`), and what the laser reports (`events.rs`). Which request set the laser
//! speaks (`gs`: the F2 Ultra's and the P-series', or the X1's) is found at connect and stays in here.

mod camera;
mod events;
mod gs;
mod jobs;
mod measure;
mod pairing;
mod photos;
pub(crate) use pairing::{load_pairing, save_pairing};

use camera::*;
use pairing::*;
use super::*;

/// Why an xTool on the newer protocol can't use a plain G-code connection.
pub(crate) const NEEDS_V2: &str =
    "This xTool model uses xTool's newer encrypted protocol, which LaserDog can't drive yet. Use the virtual laser to test jobs.";

/// The xTool V2 plug-in's connect side: its own network connection (or USB, found as a network device), paired on
/// connect.
pub struct XtoolV2Connect;
pub static XTOOL_V2_CONNECT: XtoolV2Connect = XtoolV2Connect;

impl crate::connect::Connect for XtoolV2Connect {
    fn id(&self) -> &'static str {
        "xtool-v2"
    }
    fn opens(&self, kind: &str, _m: &Machine) -> Result<bool, String> {
        match kind {
            "xtool-v2" => Ok(true),
            "serial" | "tcp" => Err(NEEDS_V2.into()),
            _ => Ok(false),
        }
    }
    fn open(&self, cx: &crate::connect::Cx, _kind: &str, address: &str, machine: Machine) -> Result<(), String> {
        use crate::linktest;
        let usb = linktest::is_usb(address);
        let host = if usb { linktest::find_xtool_usb()? } else { address.trim().to_string() };
        let client = xtool::v2::XtoolV2::connect(&host).map_err(|e| format!("Could not reach the xTool at {host}: {e}"))?;
        let key = if machine.id.is_empty() { host.clone() } else { machine.id.clone() };
        let options = machine.options.clone();
        cx.start(move |app, rx| run_xtool_v2(app, client, host, usb, key, options, rx));
        Ok(())
    }
}

/// Read the machine's CO2 focus calibration (V that focuses on the empty bed).
pub(crate) fn v2_bed_focus(client: &mut xtool::v2::XtoolV2, console: &impl Fn(&'static str, String)) -> Option<f64> {
    match client.co2_bed_focus_v() {
        Ok(v) => {
            console("info", format!("Focus calibration read (bed focus V {v:.2})."));
            Some(v)
        }
        Err(e) => {
            console(
                "error",
                format!(
                    "Couldn't read the laser's focus calibration ({e}); using {} for the bed.",
                    pilight_core::xtool_v2::DEFAULT_BED_FOCUS_V
                ),
            );
            None
        }
    }
}

/// Where the laser's `fileSocket` option says so (the P2 / P2S), open the file socket now and keep it, as xTool Studio
/// does; a failure here isn't the end: each transfer tries again.
pub(super) fn keep_file_socket(client: &mut xtool::v2::XtoolV2, options: &std::collections::BTreeMap<String, String>, console: &impl Fn(&'static str, String)) {
    if options.get("fileSocket").map(String::as_str) == Some("kept") {
        if let Err(e) = client.keep_file_socket() {
            console("info", format!("The file connection didn't open yet ({e}); LaserDog tries again when it sends a file."));
        }
    }
}

/// xTool "V2" machines (X1, M2, F2 … — the encrypted WebSocket protocol) over
/// the network. Clean-room client in `crates/xtool/src/v2.rs`. Pairs on
/// connect (one button press the first time), keeps the link alive, and
/// uploads job files on Start; the machine runs them on its own button.
/// `options`: the laser's driver options (docs/PIDEV.md §6.3), from its device's profile. They say how it takes
/// jobs, photos and measurements; the session never goes by the model's name.
pub fn run_xtool_v2(app: AppHandle, mut client: xtool::v2::XtoolV2, host: String, usb: bool, pair_key: String, options: std::collections::BTreeMap<String, String>, rx: Receiver<Cmd>) {
    let console = |dir: &'static str, text: String| {
        crate::session::emit(&app, "laser-console", ConsoleMsg { dir, text });
    };
    match client.ping() {
        Ok(()) => console("info", format!("Connected to the xTool at {host}. Pairing…")),
        Err(e) => {
            console("error", format!("Reached {host} but it did not answer a ping: {e}"));
            crate::session::closed(&app);
            return;
        }
    }
    keep_file_socket(&mut client, &options, &console);
    crate::session::emit(&app, "laser-status", Status { state: "Idle".into(), has_pos: false, ..Default::default() });
    if let Paired::Quit = v2_pair(&app, &mut client, &host, &pair_key, &rx, &mut false) {
        crate::session::closed(&app);
        console("info", "Disconnected.".into());
        return;
    }
    // xTool F2 Ultra and kin (the P3 too) speak a different request set from the X1 (same framing and pairing);
    // the Console doesn't name it: people care that it connected, not which xTool dialect it speaks
    let gs = client.is_gs();
    if gs {
        console("info", "Connected ✓".into());
    }
    // the model, as the laser names it (shown, and Add Laser can offer its device)
    let model_type = if gs { client.gs_machine_type().unwrap_or_default() } else { String::new() };
    if !model_type.is_empty() {
        crate::session::emit(&app, "laser-model", model_type.clone());
    }
    // what the F2 Ultra is already doing (a frame left looping, a job armed or running)
    let gs_busy_at_connect = if gs { client.gs_cur_mode() } else { None };
    let mut s = XtoolV2 {
        client,
        host,
        usb,
        pair_key,
        gs,
        options,
        p2s_grid: None,
        cam_lid: None,
        gs_prev: String::new(),
        gs_grid: None,
        gs_stop_sent: false,
        measured_lift: None,
        lift_before_photo: None,
        bed_focus_v: None,
        last_ping: Instant::now(),
        last_heard: Instant::now(),
        mode: String::new(),
        lid_open: false,
        awaiting_ready: None,
        est_s: 0.0,
        run_start: None,
        paused_at: None,
        paused_for: Duration::ZERO,
        last_prog: Instant::now(),
        last_action: String::new(),
        framing: false,
        stop_failed: None,
        unsure: false,
    };
    if let Some((m, sub, desc)) = &gs_busy_at_connect {
        if m == "Work" {
            s.framing = desc == "frame";
            s.gs_prev = if sub == "working" { "P_WORKING".into() } else { "P_WORK".into() };
            s.mode = if sub == "working" { "WorkPlay".into() } else { "WorkReady".into() };
            console("info", if s.framing { "The laser is still tracing a frame — press Stop to end it." } else { "The laser has a job armed or running." }.into());
        }
    }
    super::run(&app, &rx, &mut s);
}

/// One connection to a V2 xTool: the client and what PiLight knows of the laser's state.
pub(super) struct XtoolV2 {
    client: xtool::v2::XtoolV2,
    host: String,
    /// connected over USB (the laser's USB network adapter), so a reconnect looks for the adapter again
    usb: bool,
    pair_key: String,
    /// the F2 Ultra / P-series request set (found at connect), not the X1's
    gs: bool,
    /// the laser's driver options (how it takes jobs, photos and measurements)
    options: std::collections::BTreeMap<String, String>,
    /// the P2 / P2S camera grid, fetched with the first photo
    p2s_grid: Option<xtool::v2::P2sGrid>,
    /// the lid camera's position, from the laser's motion-sensor events (None until it says)
    cam_lid: Option<bool>,
    gs_prev: String,
    /// the F2 Ultra's factory camera grid, fetched with the first photo
    gs_grid: Option<(usize, Vec<(f64, f64)>)>,
    gs_stop_sent: bool,
    /// P-series and F2 Ultra: the lift position Measure last focused at (P-series: thin material is below the 0 mm height)
    measured_lift: Option<f64>,
    /// P3: where the bed was before a photo lowered it, so a frame can go back up there
    lift_before_photo: Option<f64>,
    /// the X1's CO2 focus calibration: fetched when first needed (gantry jobs, frames, Measure,
    /// camera calibration), not at connect — galvo lasers like the F2 Ultra don't have the file
    bed_focus_v: Option<f64>,
    last_ping: Instant,
    last_heard: Instant,
    mode: String,
    lid_open: bool,
    /// after an upload: the time we started waiting for the machine's "ready"
    awaiting_ready: Option<Instant>,
    /// progress: the X1 only says start / pause / finish, so PiLight times the job
    /// against its own estimate (seconds) from the last upload
    est_s: f64,
    run_start: Option<Instant>,
    paused_at: Option<Instant>,
    paused_for: Duration,
    last_prog: Instant,
    /// the previous process event (the X1 repeats `cancel`)
    last_action: String,
    /// a red-dot frame is armed or running (its start/finish aren't a job's)
    framing: bool,
    /// when a Stop couldn't be sent (the link was going): it's sent again once reconnected
    stop_failed: Option<Instant>,
    /// the link was lost with a job or frame on, and the laser hasn't said since whether it's still going
    unsure: bool,
}

impl XtoolV2 {
    /// one of the laser's driver options ("" if unset)
    fn option(&self, k: &str) -> &str {
        self.options.get(k).map(String::as_str).unwrap_or("")
    }

    /// a job is running or paused
    fn busy(&self) -> bool {
        self.mode == "WorkPause" || self.mode == "WorkPlay"
    }

    /// the X1's focus calibration, read once when first needed
    fn read_bed_focus(&mut self, h: &Host) {
        if self.bed_focus_v.is_none() {
            self.bed_focus_v = v2_bed_focus(&mut self.client, &|d, t| h.console(d, t));
        }
    }

    fn send_stop(&mut self, h: &Host) {
        h.console("info", if self.framing { "Stopping the frame…" } else { "Stopping the job…" }.into());
        let stopped = if self.gs {
            self.gs_stop_sent = true;
            self.client.gs_processing("stop")
        } else {
            self.client.cancel_job()
        };
        self.stop_failed = None;
        if let Err(e) = stopped {
            self.stop_failed = Some(Instant::now());
            h.alert(format!("Stop didn't reach the laser, so it may still be running: press Stop on the laser or open its lid. ({e})"));
        }
        self.awaiting_ready = None;
        // nothing heard of the job since the link came back: if it had ended, no report of this Stop will come
        if self.stop_failed.is_none() && self.unsure {
            self.ended_away(h, "Stopped.");
        }
    }

    /// the laser answered: don't count the time as silence, and no ping is due
    fn heard(&mut self) {
        self.last_heard = Instant::now();
        self.last_ping = Instant::now();
    }
}

impl Session for XtoolV2 {
    fn planned_job(&mut self, h: &Host, job: Box<pilight_core::plan::Job>, m: Box<Machine>, thickness: f64, task_id: String) -> Next {
        self.send_job(h, &job, &m, thickness, &task_id)
    }

    fn planned_frame(&mut self, h: &Host, path: Vec<(f64, f64)>, m: Box<Machine>, thickness: f64) {
        self.send_frame(h, &path, &m, thickness)
    }

    fn job(&mut self, h: &Host, _lines: Vec<String>) {
        h.console("info", "This xTool runs a prepared job file, not streamed G-code or a frame pass. Press Start to send the job.".into());
    }

    fn frame(&mut self, h: &Host, _lines: Vec<String>) {
        h.console("info", "This xTool runs a prepared job file, not streamed G-code or a frame pass. Press Start to send the job.".into());
    }

    fn measure(&mut self, h: &Host, x: f64, y: f64, bed_w: f64, bed_h: f64, how: MeasureHow) {
        if self.option("focus") == "none" {
            // no measure recorded for this laser yet (the P2 / P2S: xTool Studio's moves no bed, the P3's would)
            h.console("error", "LaserDog can't measure on this laser yet. Type the material height instead.".into());
            crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: false });
            return;
        }
        match how {
            MeasureHow::BedLift if self.gs => self.measure_bed_lift(h, x, y, bed_w),
            MeasureHow::Center { bed_z } if self.gs => self.measure_center(h, bed_z),
            MeasureHow::AtPoint { bed_below_focus } if !self.gs => self.measure_at_point(h, x, y, bed_w, bed_h, bed_below_focus),
            how => {
                // a way of measuring this laser doesn't answer to (its device and the laser disagree)
                h.console("error", format!("This laser doesn't measure that way ({how:?}). Type the material height instead."));
                crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: false });
            }
        }
    }

    fn photo(&mut self, h: &Host, camera: String, thickness: f64) -> Next {
        if self.gs && self.option("camera") == "lidOpen" {
            // its camera is in the lid, which must be open for a photo (P3)
            return self.photo_lid(h, thickness);
        }
        if self.gs && self.option("camera") == "overview" {
            // its overview camera is fixed above the bed, no lid to open (P2 / P2S)
            self.photo_overview(h);
        } else if self.gs {
            self.photo_field(h);
        } else {
            self.photo_x1(h, camera);
        }
        Next::Go
    }

    fn look_at(&mut self, h: &Host, x: f64, y: f64, bed_w: f64, bed_h: f64) {
        self.photo_close_up(h, x, y, bed_w, bed_h)
    }

    fn learn_camera(&mut self, h: &Host, machine: Box<Machine>, points: Vec<(f64, f64, f64, f64)>) {
        if self.client.is_paired() {
            self.read_bed_focus(h);
        }
        let bed_v = 0.0; // the survey happens with the bed lowered (see v2_survey)
        let fail = |e: String| LearnMsg { dots: vec![], error: Some(e), bed_v };
        let msg = if self.busy() {
            fail("The laser is busy with a job; calibrate when it's idle.".into())
        } else if !self.client.is_paired() {
            fail("Not paired with the laser yet.".into())
        } else {
            h.console("info", "Placing the camera with the red dot (a few spots, nothing is burned)…".into());
            match v2_survey(&mut self.client, &machine, &points, bed_v, &|d, t| h.console(d, t)) {
                Err(e) => {
                    let _ = self.client.red_dot(false);
                    let _ = self.client.move_v(0.0);
                    fail(format!("Calibration stopped: {e}"))
                }
                Ok(dots) => {
                    h.console("info", format!("Saw the red dot at {} of {} spots.", dots.len(), points.len()));
                    LearnMsg { dots, error: None, bed_v }
                }
            }
        };
        if let Some(e) = &msg.error {
            h.console("error", e.clone());
        }
        crate::session::emit(&h.app, "xtool-learn", msg);
        self.heard();
    }

    // an answer to a prompt that has already closed: nothing to do (the lid wait reads its own answer)
    fn prompt_ok(&mut self, _h: &Host) {}

    fn stop(&mut self, h: &Host) {
        if !self.client.is_paired() {
            return;
        }
        if self.gs || self.mode == "WorkPlay" || self.mode == "WorkPause" || self.mode == "WorkReady" || self.awaiting_ready.is_some() || self.framing {
            self.send_stop(h);
        }
        self.last_heard = Instant::now();
    }

    // Pause (0x21) / Resume (0x7e) from the job panel
    fn realtime(&mut self, h: &Host, byte: u8) {
        match byte {
            0x21 if self.client.is_paired() => {
                if self.mode == "WorkPlay" {
                    if let Err(e) = if self.gs { self.client.gs_processing("pause") } else { self.client.pause_job() } {
                        h.console("error", format!("Couldn't pause the job: {e}. Open the lid to pause it."));
                    }
                }
                self.last_heard = Instant::now();
            }
            0x7e => {
                // xTool Studio has no resume request either: the machine's button goes on
                h.console("info", "Press the button on the laser to carry on with the job (lid closed).".into());
            }
            _ => {}
        }
    }

    /// A looping frame would go on tracing with nobody to stop it; a job is the laser's own and carries on.
    fn close(&mut self, h: &Host) {
        if self.framing && self.client.is_paired() {
            self.send_stop(h);
        }
    }

    fn poll(&mut self, h: &Host) -> Next {
        self.listen(h)
    }
}
