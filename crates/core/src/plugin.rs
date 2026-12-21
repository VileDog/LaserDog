//! Laser plug-ins (docs/PLUGINS.md): what is particular to one driver's lasers, behind one interface. The host
//! (planning, estimate, preview, Save Machine Code) asks the laser's plug-in and never tests controller or family
//! names itself. Phase 1: the plug-ins are built in; their ids are the driver ids of `src/lib/pidev/drivers.ts`.
//!
//! So far: the planning rules (§4.3), the job's fixed start and end time (§4.5), the output (§4.4: `emit` for the
//! preview and Save Machine Code, `job_file` for what a session sends) and, in the app, how each plug-in connects
//! (`src-tauri/src/connect.rs`), and how its lasers are found (§4.9: USB ids and network ports here; the checks
//! that talk to what answered are the app's, `usbscan.rs` / `linktest.rs`). Framing, Measure and cameras are still
//! in the sessions (`src-tauri/src/session`).

use serde::Serialize;

use crate::machine::{Controller, Machine, Motion};
use crate::model::Layer;
use crate::output::Payload;
use crate::plan::Job;

/// What a session knows when it sends a job, beyond the job and the laser.
#[derive(Debug, Clone, Copy, Default)]
pub struct JobCtx {
    /// material height, mm
    pub thickness: f64,
    /// the X1's bed focus level, from its calibration file (`None`: not read; the usual value is used)
    pub bed_focus_v: Option<f64>,
    /// the F2 Ultra's lift position where its Measure last focused (`None`: not measured since connecting)
    pub focus_z: Option<f64>,
}

/// The job as a session sends it.
/// A file a job is written to, or a buffer.
pub trait WriteSeek: std::io::Write + std::io::Seek {}
impl<T: std::io::Write + std::io::Seek> WriteSeek for T {}

pub enum JobFile {
    /// a file uploaded whole (X1 zip, P-series packed G-code, F-series `.xf`)
    Upload(Vec<u8>),
    /// a BSL card's records, sent in turn
    Bsl(crate::bsl::JobRecords),
    /// a JCZ card's list commands
    Jcz(crate::jcz::Lists),
}

/// A USB device a plug-in drives (galvo cards on raw USB): its vendor and product numbers, the product name it must
/// give ("" for any: some numbers are a chip maker's stock ones), and what PiLight calls it.
pub struct UsbId {
    pub vid: u16,
    pub pid: u16,
    pub product: &'static str,
    pub name: &'static str,
}

/// How a plug-in's lasers are found on the network: the TCP port its connection listens on, and that connection's
/// kind (`connKind`). What answered is then checked by that connection's own protocol.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NetFind {
    pub port: u16,
    pub conn_kind: &'static str,
}

/// xTool's newer network connection (X1, P-series, F-series, M-series)
pub const XTOOL_V2_PORT: u16 = 28900;

pub trait LaserPlugin: Send + Sync {
    /// the driver id (`DRIVERS` in src/lib/pidev/drivers.ts)
    fn id(&self) -> &'static str;
    fn name(&self) -> &'static str;
    /// the controller its lasers report
    fn controller(&self) -> Controller;
    /// PiLight builds this driver's jobs (the others show GRBL G-code so the job can be simulated)
    fn ready(&self) -> bool {
        true
    }
    /// Save Machine Code's file extension
    fn file_ext(&self) -> &'static str;
    /// The job as machine code to show and save (drivers whose jobs only their session builds: an error, and the host
    /// shows GRBL G-code so the job can still be simulated).
    fn emit(&self, job: &Job, m: &Machine) -> Result<Payload, String>;
    /// The job as its session sends it (lasers that don't stream lines).
    fn job_file(&self, _job: &Job, _m: &Machine, _ctx: &JobCtx) -> Result<JobFile, String> {
        Err(format!("The {} driver streams its jobs line by line.", self.name()))
    }

    /// `job_file`'s upload written to `out` as it's made, for lasers that page their jobs (`pages_jobs`); `None`: this
    /// laser's upload is only built whole.
    fn write_job(&self, _job: &Job, _m: &Machine, _ctx: &JobCtx, _out: &mut dyn WriteSeek) -> Option<Result<(), String>> {
        None
    }
    /// The job as its galvo card takes it, one USB transfer's worth at a time with the µs of motion in it, made as
    /// they're taken; `out` says whether to go on.
    fn card_job(&self, _job: &Job, _m: &Machine, _out: &mut dyn FnMut(Vec<u8>, u64) -> bool) -> Result<(), String> {
        Err(format!("The {} driver has no galvo card.", self.name()))
    }

    // planning rules (§4.3): the host plans; a plug-in only adjusts a layer's values and the travel speed

    /// The layer as this laser runs it (speed caps, run-ups). `None`: as it is.
    fn layer_for_job(&self, _l: &Layer, _m: &Machine) -> Option<Layer> {
        None
    }
    /// The shortest overscan this laser allows for fill and picture rows at `speed_mm_s`, if it has one.
    fn min_overscan(&self, _m: &Machine, _speed_mm_s: f64) -> Option<f64> {
        None
    }
    /// Why a job with the rotary on can't go to this laser as its session sends it, if it can't: its job file has no
    /// rotary moves, so the design would burn flat, turned a quarter turn (review, 2026-12-12).
    fn no_rotary(&self, _m: &Machine) -> Option<String> {
        None
    }
    /// Travel speed, mm/min.
    fn rapid_feed(&self, m: &Machine) -> f64 {
        m.max_rate
    }
    /// The acceleration a layer runs at, mm/s².
    fn accel_for(&self, _l: &Layer, m: &Machine) -> f64 {
        m.accel
    }
    /// The laser's fixed start and end of a job, seconds (added to the estimate).
    fn job_overhead_s(&self, _m: &Machine) -> f64 {
        0.0
    }
    /// Whether the laser repeats a layer's passes itself: the job holds one pass and a repeat count
    /// (`Section::repeat`) instead of every pass, so a 256-pass job is no bigger than one pass.
    fn repeats_passes(&self, _m: &Machine) -> bool {
        false
    }

    /// Whether a job is made and sent bit by bit, whatever its length. Elsewhere the whole job is built first (G-code text
    /// in the window, a job zip), and it stays under `plan::MAX_MOVES`.
    fn pages_jobs(&self, _m: &Machine) -> bool {
        false
    }

    // discovery (§4.9)

    /// USB devices it drives directly (not serial ports).
    fn usb_ids(&self) -> &'static [UsbId] {
        &[]
    }
    /// How its lasers are found on the network, if they can be.
    fn network(&self) -> Option<NetFind> {
        None
    }
}

struct Grbl;

impl LaserPlugin for Grbl {
    fn id(&self) -> &'static str {
        "grbl"
    }
    fn name(&self) -> &'static str {
        "GRBL 1.1 / grblHAL / FluidNC G-code"
    }
    fn controller(&self) -> Controller {
        Controller::Grbl
    }
    fn file_ext(&self) -> &'static str {
        "gcode"
    }
    fn emit(&self, job: &Job, m: &Machine) -> Result<Payload, String> {
        Ok(Payload::Text(crate::gcode::emit_grbl(job, m)))
    }
    fn network(&self) -> Option<NetFind> {
        // GRBL over Wi-Fi / Ethernet: a telnet-style port
        Some(NetFind { port: 23, conn_kind: "tcp" })
    }
}

/// xTool lasers that run G-code (D-series, S1) with xTool's setup M-codes (from xTool's public LightBurn device
/// profiles). One plug-in per driver id; the dialect is the laser's protocol family.
struct XtoolGcode {
    id: &'static str,
    name: &'static str,
    net: Option<NetFind>,
}

/// The G-code an xTool D-series or S1 starts and ends a job with.
pub fn xtool_dialect(job: &Job, m: &Machine) -> Result<crate::gcode::Dialect, String> {
    use crate::gcode::{num, Dialect};
    // Device Settings ▸ G-code ▸ End of job replaces the park, as on GRBL
    let end = crate::machine::GcodeBlocks::lines(&m.gcode.end);
    let origin = if m.home_first { vec!["M28".to_string(), "G92 X0 Y0".into()] } else { vec!["G92 X0 Y0".into()] };
    match m.family.as_str() {
        "xtool-d" => {
            // steppers on, laser module on, cross pointer off, work area, flat mode
            let mut header = vec!["M17 S1".into(), "M207 S1".into(), "M106 S0".into()];
            header.push(format!("M205 X{} Y{}", num(m.bed_w), num(m.bed_h)));
            header.push("M101".into());
            header.extend(origin);
            let (hx, hy) = m.to_machine(job.start.x, job.start.y);
            let footer = if end.is_empty() { vec![format!("G0 X{} Y{}", num(hx), num(hy)), "M18".into()] } else { end };
            Ok(Dialect { header, footer })
        }
        "xtool-s1" => Ok(Dialect {
            header: vec!["$L".into(), "M109 S1".into(), "M96 S0".into(), "M110 X1Y1Z1".into(), "M7 S1".into()],
            footer: end,
        }),
        other => Err(format!(
            "This xTool model ({}) uses xTool's newer network protocol, which PiLight does not build jobs for yet.",
            if other.is_empty() { "unknown family" } else { other }
        )),
    }
}

impl LaserPlugin for XtoolGcode {
    fn id(&self) -> &'static str {
        self.id
    }
    fn name(&self) -> &'static str {
        self.name
    }
    fn controller(&self) -> Controller {
        Controller::Xtool
    }
    fn file_ext(&self) -> &'static str {
        "gcode"
    }
    fn emit(&self, job: &Job, m: &Machine) -> Result<Payload, String> {
        let d = xtool_dialect(job, m)?;
        Ok(Payload::Text(crate::gcode::emit_gcode(job, m, &d, &mut 0)))
    }
    fn network(&self) -> Option<NetFind> {
        self.net
    }
}

/// xTool's network lasers (X1, P2, P3, M-series, F-series). Gantries: the X1's or the P-series' raster rules
/// (the device's `rasterRules` option) and a job zip; galvos: jobs built by their session (`.xf`).
struct XtoolV2;

/// What `no_rotary` says, with the rotary on.
fn rotary_refused(m: &Machine) -> Option<String> {
    m.rotary.enabled.then(|| "PiLight can't turn a rotary on this connection yet, and the design would burn flat. Turn Rotary off first.".to_string())
}

impl XtoolV2 {
    fn gantry(m: &Machine) -> bool {
        m.motion == Motion::Gantry
    }
    fn p_series(m: &Machine) -> bool {
        crate::xtool_p3::p_series_rules(m)
    }
}

impl LaserPlugin for XtoolV2 {
    fn id(&self) -> &'static str {
        "xtool-v2"
    }
    fn name(&self) -> &'static str {
        "xTool (V2: X1, P2, P3, F-series, M-series)"
    }
    fn controller(&self) -> Controller {
        Controller::Xtool
    }
    fn file_ext(&self) -> &'static str {
        "gcode"
    }
    fn no_rotary(&self, m: &Machine) -> Option<String> {
        rotary_refused(m)
    }
    fn emit(&self, job: &Job, m: &Machine) -> Result<Payload, String> {
        if let Some(why) = self.no_rotary(m) {
            return Err(why);
        }
        if !Self::gantry(m) {
            return Err("This xTool galvo model uses the V2 protocol; PiLight has no captured job format for the galvo head yet.".to_string());
        }
        Ok(Payload::Binary(crate::xtool_v2::build_job_zip(job, m, Default::default())?))
    }
    fn job_file(&self, job: &Job, m: &Machine, ctx: &JobCtx) -> Result<JobFile, String> {
        if let Some(why) = self.no_rotary(m) {
            return Err(why);
        }
        Ok(JobFile::Upload(if m.option("jobFormat") == "gcode" {
            // P2, P2S, P3: one packed G-code file
            crate::xtool_p3::build_bgcode(job, m, ctx.thickness)?
        } else if !Self::gantry(m) {
            // F-series: an `.xf`, armed for the laser's button
            crate::xtool_gs::build_xf(job, m, ctx.focus_z)?
        } else {
            // X1, M-series: a job zip, the head raised by the material height from the bed's focus
            let bed_v = ctx.bed_focus_v.unwrap_or(crate::xtool_v2::DEFAULT_BED_FOCUS_V);
            crate::xtool_v2::build_job_zip(job, m, crate::xtool_v2::Focus { bed_v, thickness: ctx.thickness })?
        }))
    }
    fn layer_for_job(&self, l: &Layer, m: &Machine) -> Option<Layer> {
        // they scan no faster than they can, with xTool's run-ups, so the preview, estimate and frame match the job
        Some(match (Self::gantry(m), Self::p_series(m)) {
            (true, true) => crate::xtool_p3::p3_layer_for_job(l),
            (true, false) => crate::xtool_v2::x1_layer_for_job(l),
            // the F-series' galvos: none, as Studio's own fills ("overDist": 0, recorded on the F2 Ultra)
            (false, _) => no_run_up(l),
        })
    }
    fn min_overscan(&self, m: &Machine, speed_mm_s: f64) -> Option<f64> {
        Self::gantry(m).then(|| if Self::p_series(m) { crate::xtool_p3::raster_overscan(speed_mm_s) } else { crate::xtool_v2::x1_raster_overscan(speed_mm_s) })
    }
    fn rapid_feed(&self, m: &Machine) -> f64 {
        // their jobs say `G0 F30000`
        if Self::gantry(m) { m.max_rate.min(crate::xtool_v2::X1_TRAVEL_FEED) } else { m.max_rate }
    }
    fn accel_for(&self, l: &Layer, m: &Machine) -> f64 {
        // the P-series runs lines and pictures at their own accelerations
        if Self::p_series(m) { crate::xtool_p3::accel_for(l) } else { m.accel }
    }
    fn job_overhead_s(&self, m: &Machine) -> f64 {
        // the X1 also checks its air nozzle, moves its focus and homes
        if Self::gantry(m) { crate::xtool_v2::job_overhead_s(m) } else { 0.0 }
    }
    fn write_job(&self, job: &Job, m: &Machine, ctx: &JobCtx, out: &mut dyn WriteSeek) -> Option<Result<(), String>> {
        self.pages_jobs(m).then(|| crate::xtool_gs::write_xf(job, m, ctx.focus_z, out))
    }
    fn pages_jobs(&self, m: &Machine) -> bool {
        // the F-series' `.xf`, written to a file and uploaded from it
        !Self::gantry(m) && m.option("jobFormat") != "gcode" && !m.rotary.enabled
    }
    fn repeats_passes(&self, m: &Machine) -> bool {
        // the F-series' `.xf`: description.json has a repeat count per layer. Untested on the laser (2026-12-08):
        // Studio was only ever seen writing 1; the user expects the laser to run the loaded layer again rather
        // than load the picture once per pass. If it doesn't, record LightBurn running the job (memory note).
        // The device chooses with the `passes` option (the F2 Ultra's profiles: `repeat`); lasers saved before it existed
        // have no value and keep every pass in the job.
        !Self::gantry(m) && m.option("jobFormat") != "gcode" && m.option("passes") == "repeat"
    }
    fn network(&self) -> Option<NetFind> {
        Some(NetFind { port: XTOOL_V2_PORT, conn_kind: "xtool-v2" })
    }
}

/// Aliencell lasers (the X1): GRBL G-code over USB (and "LightBurn Mode" on the network), Aliencell's own protocol
/// on Wi-Fi, where a job goes up as an `.al` file (`crate::aliencell`). Shown and saved as plain GRBL G-code.
struct Aliencell;

/// Today's date and time (UTC) as the `.al` file's header writes them.
fn now_utc() -> (String, String) {
    let s = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let (days, rem) = (s.div_euclid(86400), s.rem_euclid(86400));
    // civil date from days since 1970-01-01 (Howard Hinnant's algorithm)
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    (format!("{y:04}-{m:02}-{d:02}"), format!("{:02}:{:02}:{:02}", rem / 3600, rem / 60 % 60, rem % 60))
}

impl LaserPlugin for Aliencell {
    fn id(&self) -> &'static str {
        "aliencell"
    }
    fn name(&self) -> &'static str {
        "Aliencell"
    }
    fn controller(&self) -> Controller {
        Controller::Grbl
    }
    fn file_ext(&self) -> &'static str {
        "gcode"
    }
    fn emit(&self, job: &Job, m: &Machine) -> Result<Payload, String> {
        Ok(Payload::Text(crate::gcode::emit_grbl(job, m)))
    }
    fn no_rotary(&self, m: &Machine) -> Option<String> {
        // its Wi-Fi job file only: over USB it runs G-code, which turns a rotary (`emit`)
        rotary_refused(m)
    }
    fn job_file(&self, job: &Job, m: &Machine, _ctx: &JobCtx) -> Result<JobFile, String> {
        if let Some(why) = self.no_rotary(m) {
            return Err(why);
        }
        let (date, time) = now_utc();
        Ok(JobFile::Upload(crate::aliencell::build_al(job, m, (&date, &time), env!("CARGO_PKG_VERSION"))?))
    }
    fn network(&self) -> Option<NetFind> {
        Some(NetFind { port: ALIENCELL_PORT, conn_kind: "aliencell" })
    }
}

/// Aliencell's own connection (ZeroMQ requests)
pub const ALIENCELL_PORT: u16 = 6688;

/// Ruida controllers (large CO2 lasers): a job is an `.rd` file (`crate::ruida_job`), sent over the network (UDP, so
/// Find my Laser's TCP knocks don't reach them). A prototype, never run on a real one (2026-12-14).
struct Ruida;

impl LaserPlugin for Ruida {
    fn id(&self) -> &'static str {
        "ruida"
    }
    fn name(&self) -> &'static str {
        "Ruida DSP"
    }
    fn controller(&self) -> Controller {
        Controller::Ruida
    }
    fn file_ext(&self) -> &'static str {
        "rd"
    }
    fn no_rotary(&self, m: &Machine) -> Option<String> {
        rotary_refused(m)
    }
    fn emit(&self, job: &Job, m: &Machine) -> Result<Payload, String> {
        if let Some(why) = self.no_rotary(m) {
            return Err(why);
        }
        Ok(Payload::Binary(crate::ruida_job::rd(job, m)?))
    }
    /// The commands, not scrambled: the session knows the controller's key.
    fn job_file(&self, job: &Job, m: &Machine, _ctx: &JobCtx) -> Result<JobFile, String> {
        if let Some(why) = self.no_rotary(m) {
            return Err(why);
        }
        Ok(JobFile::Upload(crate::ruida_job::commands(job, m)?))
    }
    fn layer_for_job(&self, l: &Layer, _m: &Machine) -> Option<Layer> {
        // the controller makes its own run-ups when it scans
        crate::ruida_job::scans(l).then(|| no_run_up(l))
    }
}

/// TopWisdom controllers (CO2 lasers used with AutoLaser): jobs are saved as `.out` files (`crate::topwisdom_job`) for a
/// USB stick. PiLight doesn't connect to them. A prototype, never run on a real one (2026-12-19).
struct Topwisdom;

impl LaserPlugin for Topwisdom {
    fn id(&self) -> &'static str {
        "topwisdom"
    }
    fn name(&self) -> &'static str {
        "TopWisdom"
    }
    fn controller(&self) -> Controller {
        Controller::Topwisdom
    }
    fn file_ext(&self) -> &'static str {
        "out"
    }
    fn no_rotary(&self, m: &Machine) -> Option<String> {
        rotary_refused(m)
    }
    fn emit(&self, job: &Job, m: &Machine) -> Result<Payload, String> {
        if let Some(why) = self.no_rotary(m) {
            return Err(why);
        }
        Ok(Payload::Binary(crate::topwisdom_job::out(job, m)?))
    }
    fn job_file(&self, _job: &Job, _m: &Machine, _ctx: &JobCtx) -> Result<JobFile, String> {
        Err("PiLight can't connect to a TopWisdom controller yet. Save the job as a file and take it to the laser on a USB stick.".into())
    }
    fn layer_for_job(&self, l: &Layer, _m: &Machine) -> Option<Layer> {
        // the controller makes its own run-ups when it engraves rows
        crate::ruida_job::scans(l).then(|| no_run_up(l))
    }
}

/// Trocen controllers (CO2 lasers used with LaserCAD): jobs are saved as `.ud5` files (`crate::trocen_job`) for a
/// USB stick. PiLight doesn't connect to them. A prototype, never run on a real one (2026-12-19).
struct Trocen;

impl LaserPlugin for Trocen {
    fn id(&self) -> &'static str {
        "trocen"
    }
    fn name(&self) -> &'static str {
        "Trocen"
    }
    fn controller(&self) -> Controller {
        Controller::Trocen
    }
    fn file_ext(&self) -> &'static str {
        "ud5"
    }
    fn no_rotary(&self, m: &Machine) -> Option<String> {
        rotary_refused(m)
    }
    fn emit(&self, job: &Job, m: &Machine) -> Result<Payload, String> {
        if let Some(why) = self.no_rotary(m) {
            return Err(why);
        }
        Ok(Payload::Binary(crate::trocen_job::ud5(job, m)?))
    }
    fn job_file(&self, _job: &Job, _m: &Machine, _ctx: &JobCtx) -> Result<JobFile, String> {
        Err("PiLight can't connect to a Trocen controller yet. Save the job as a file and take it to the laser on a USB stick.".into())
    }
    fn layer_for_job(&self, l: &Layer, _m: &Machine) -> Option<Layer> {
        // the controller makes its own run-ups when it engraves rows
        crate::ruida_job::scans(l).then(|| no_run_up(l))
    }
}

/// The layer with no laser-off run-up past its rows.
pub(crate) fn no_run_up(l: &Layer) -> Layer {
    Layer { overscan: 0.0, overscan_pct: None, overscan_auto: false, ..l.clone() }
}

/// Drivers with no machine code to show: galvo cards (their sessions send `job_file`).
struct Planned {
    id: &'static str,
    name: &'static str,
    controller: Controller,
    ext: &'static str,
    usb: &'static [UsbId],
}

impl LaserPlugin for Planned {
    fn id(&self) -> &'static str {
        self.id
    }
    fn name(&self) -> &'static str {
        self.name
    }
    fn controller(&self) -> Controller {
        self.controller
    }
    fn ready(&self) -> bool {
        false
    }
    fn file_ext(&self) -> &'static str {
        self.ext
    }
    fn emit(&self, _job: &Job, _m: &Machine) -> Result<Payload, String> {
        Err(format!("The {} output driver is not implemented yet.", self.name))
    }
    fn job_file(&self, job: &Job, m: &Machine, _ctx: &JobCtx) -> Result<JobFile, String> {
        match self.controller {
            Controller::Bsl => Ok(JobFile::Bsl(crate::bsl::encode_job(job, m))),
            Controller::Bjjcz => Ok(JobFile::Jcz(crate::jcz::encode_job(job, m))),
            _ => Err(format!("PiLight can't send {} jobs yet.", self.name)),
        }
    }
    fn card_job(&self, job: &Job, m: &Machine, out: &mut dyn FnMut(Vec<u8>, u64) -> bool) -> Result<(), String> {
        match self.controller {
            Controller::Bsl => crate::bsl::job_bodies(job, m, crate::bsl::MAX_BODY, out),
            Controller::Bjjcz => crate::jcz::job_lists(job, m, out),
            _ => return Err(format!("PiLight can't send {} jobs yet.", self.name)),
        }
        Ok(())
    }
    fn pages_jobs(&self, m: &Machine) -> bool {
        // not a rotary's: it's cut into strips, which are lists
        matches!(self.controller, Controller::Bsl | Controller::Bjjcz) && !m.rotary.enabled
    }
    fn usb_ids(&self) -> &'static [UsbId] {
        self.usb
    }
}

static GRBL: Grbl = Grbl;
static ALIENCELL: Aliencell = Aliencell;
static XTOOL_V2: XtoolV2 = XtoolV2;
// the D-series' own Wi-Fi connection (the S1 is USB only)
static XTOOL_D: XtoolGcode = XtoolGcode { id: "xtool-d", name: "xTool D-series", net: Some(NetFind { port: 8080, conn_kind: "xtool-wifi" }) };
static XTOOL_S1: XtoolGcode = XtoolGcode { id: "xtool-s1", name: "xTool S1", net: None };
static JCZ: Planned = Planned {
    id: "jcz", name: "BJJCZ / EZCAD galvo", controller: Controller::Bjjcz, ext: "bjj",
    usb: &[UsbId { vid: 0x9588, pid: 0x9899, product: "", name: "EZCAD (BJJCZ) galvo card" }],
};
static BSL: Planned = Planned {
    id: "bsl", name: "BSL galvo", controller: Controller::Bsl, ext: "bsl",
    // the ComMarker COX's BSL card (2026-12-02): Cypress 04B4:1004, "SEATHINKING" / "SEA-LASER". 04B4:1004 is also
    // Cypress's stock number, so it only counts with the SEA-LASER name.
    usb: &[UsbId { vid: 0x04B4, pid: 0x1004, product: "SEA-LASER", name: "BSL galvo card" }],
};
static RUIDA: Ruida = Ruida;
static TOPWISDOM: Topwisdom = Topwisdom;
static TROCEN: Trocen = Trocen;

/// Every plug-in PiLight has. Finding lasers on the network tries them in this order (an xTool that answers on
/// both its connections is the newer one; an Aliencell answers on its own and on GRBL's).
pub fn plugins() -> [&'static dyn LaserPlugin; 10] {
    [&XTOOL_V2, &XTOOL_D, &ALIENCELL, &GRBL, &XTOOL_S1, &JCZ, &BSL, &RUIDA, &TOPWISDOM, &TROCEN]
}

/// The plug-in and name for a USB device, if a plug-in drives it.
pub fn usb_device(vid: u16, pid: u16, product: &str) -> Option<(&'static dyn LaserPlugin, &'static UsbId)> {
    plugins().into_iter().find_map(|p| {
        p.usb_ids().iter().find(|u| u.vid == vid && u.pid == pid && (u.product.is_empty() || product.eq_ignore_ascii_case(u.product))).map(|u| (p, u))
    })
}

/// How lasers are found on the network, in the order to try them.
pub fn network_finds() -> Vec<NetFind> {
    plugins().into_iter().filter_map(|p| p.network()).collect()
}

pub fn plugin_by_id(id: &str) -> Option<&'static dyn LaserPlugin> {
    plugins().into_iter().find(|p| p.id() == id)
}

/// The plug-in that drives a laser: by its controller and protocol family (as `driverOf` in drivers.ts).
/// An Aliencell is a GRBL laser of protocol family "aliencell".
pub fn plugin_for(m: &Machine) -> &'static dyn LaserPlugin {
    match m.controller {
        Controller::Grbl if m.family == "aliencell" => &ALIENCELL,
        Controller::Grbl => &GRBL,
        Controller::Bjjcz => &JCZ,
        Controller::Bsl => &BSL,
        Controller::Ruida => &RUIDA,
        Controller::Topwisdom => &TOPWISDOM,
        Controller::Trocen => &TROCEN,
        Controller::Xtool => match m.family.as_str() {
            "xtool-v2" => &XTOOL_V2,
            "xtool-s1" => &XTOOL_S1,
            // the D-series, and xTools on no known family (their output says so)
            _ => &XTOOL_D,
        },
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub id: &'static str,
    pub controller: Controller,
    pub name: &'static str,
    pub ext: &'static str,
    pub ready: bool,
}

/// What the app shows about each plug-in (the G-code pane's "Output driver").
pub fn plugin_infos() -> Vec<PluginInfo> {
    plugins().into_iter().map(|p| PluginInfo { id: p.id(), controller: p.controller(), name: p.name(), ext: p.file_ext(), ready: p.ready() }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_laser_finds_its_plugin_by_driver_id() {
        for m in crate::machine::presets() {
            let p = plugin_for(&m);
            assert_eq!(p.controller(), m.controller, "{}", m.name);
            assert!(std::ptr::eq(plugin_by_id(p.id()).unwrap() as *const _ as *const u8, p as *const _ as *const u8));
        }
        let ids: Vec<_> = plugins().iter().map(|p| p.id()).collect();
        assert_eq!(ids.len(), ids.iter().collect::<std::collections::HashSet<_>>().len(), "ids are unique");
    }

    #[test]
    fn only_v2_gantries_take_xtool_rules() {
        let mut m = crate::machine::presets().into_iter().find(|m| m.family == "xtool-v2" && m.motion == Motion::Gantry).unwrap();
        let fast = Layer { mode: crate::model::LayerMode::Fill, speed: 2000.0, ..Default::default() };
        assert!(plugin_for(&m).layer_for_job(&fast, &m).unwrap().speed < 2000.0, "the X1 caps raster speed");
        assert!(plugin_for(&m).min_overscan(&m, 300.0).is_some());
        m.motion = Motion::Galvo;
        let run = plugin_for(&m).layer_for_job(&fast, &m).unwrap();
        assert!(run.speed == fast.speed && run.overscan == 0.0 && plugin_for(&m).min_overscan(&m, 300.0).is_none());
        assert_eq!(plugin_for(&m).job_overhead_s(&m), 0.0);
    }
}
