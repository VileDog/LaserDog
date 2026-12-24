//! V2 xTool jobs and frames: the file from the laser's plug-in, uploaded the way its options say.

use super::*;
use pilight_core::plugin::{JobCtx, JobFile};

/// The file a job is uploaded as, from the laser's plug-in (`LaserPlugin::job_file`).
fn job_upload(job: &pilight_core::plan::Job, m: &Machine, ctx: &JobCtx) -> Result<Vec<u8>, String> {
    match pilight_core::plugin::plugin_for(m).job_file(job, m, ctx)? {
        JobFile::Upload(b) => Ok(b),
        _ => Err("This laser's driver doesn't upload job files.".into()),
    }
}

/// A job's file on disk while it's uploaded; gone when this is dropped.
struct JobOnDisk {
    file: std::fs::File,
    path: std::path::PathBuf,
}

impl JobOnDisk {
    fn len(&self) -> Result<u64, String> {
        self.file.metadata().map(|m| m.len()).map_err(|e| format!("the job file can't be read: {e}"))
    }
}

impl Drop for JobOnDisk {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// The job written to a file as it's made (a relief's is hundreds of megabytes), to upload from there.
fn job_on_disk(job: &pilight_core::plan::Job, m: &Machine, ctx: &JobCtx) -> Result<JobOnDisk, String> {
    use std::io::{BufWriter, Write};
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!("pilight-job-{}-{n}.tmp", std::process::id()));
    let cant = |e: std::io::Error| format!("the job file can't be written: {e}");
    let file = std::fs::OpenOptions::new().read(true).write(true).create(true).truncate(true).open(&path).map_err(cant)?;
    let on_disk = JobOnDisk { file, path };
    let mut out = BufWriter::new(&on_disk.file);
    match pilight_core::plugin::plugin_for(m).write_job(job, m, ctx, &mut out) {
        Some(r) => r?,
        None => out.write_all(&job_upload(job, m, ctx)?).map_err(cant)?,
    }
    out.flush().map_err(cant)?;
    drop(out);
    Ok(on_disk)
}

impl XtoolV2 {
    pub(super) fn send_job(&mut self, h: &Host, job: &pilight_core::plan::Job, machine: &Machine, thickness: f64, task_id: &str) -> Next {
        if self.busy() {
            h.console("error", if self.unsure {
                "PiLight lost contact with the laser during its last job and hasn't heard whether that's done. If the laser is idle, press Stop, then Start again."
            } else {
                "The laser is still busy with a job (running or paused). Finish or cancel it on the machine first."
            }.into());
            return Next::Go;
        }
        if self.gs {
            self.send_gs_job(h, job, machine, thickness, task_id);
            return Next::Go;
        }
        // a Stop that failed was for a job before this one
        self.stop_failed = None;
        let mut stop = false;
        let paired = self.client.is_paired()
            || match v2_pair(h.app, &mut self.client, &self.host, &self.pair_key, h.rx, &mut stop) {
                Paired::Yes => true,
                Paired::No => false,
                Paired::Quit => return Next::Quit,
            };
        if !paired {
            return Next::Go;
        }
        if stop {
            upload_event(h.app, "failed", 0);
            h.console("info", "Stopped: the job wasn't sent.".into());
            return Next::Go;
        }
        if machine.motion == pilight_core::machine::Motion::Gantry {
            self.read_bed_focus(h);
        }
        self.est_s = pilight_core::xtool_v2::estimate_seconds(job, machine);
        self.framing = false;
        // the job zip from the laser's plug-in, the head raised by the material height from the bed's focus
        let zip = match job_upload(job, machine, &JobCtx { thickness, bed_focus_v: self.bed_focus_v, focus_z: None }) {
            Ok(z) => z,
            Err(e) => {
                h.console("error", e);
                return Next::Go;
            }
        };
        h.console("info", format!("Uploading job ({:.1} KB, material height {:.1} mm)…", zip.len() as f64 / 1024.0, thickness));
        upload_event(h.app, "sending", zip.len());
        let sent = self.client.send_job(&zip, task_id);
        upload_event(h.app, if sent.is_ok() { "done" } else { "failed" }, 0);
        match sent {
            Ok(()) => {
                h.console("info", "Job uploaded — waiting for the laser to accept it…".into());
                self.awaiting_ready = Some(Instant::now());
            }
            Err(e) => h.console("error", format!("Could not send the job: {e}")),
        }
        self.last_heard = Instant::now();
        Next::Go
    }

    /// F2 Ultra and the P-series: a `.xf` or packed G-code job, armed for the machine's button
    fn send_gs_job(&mut self, h: &Host, job: &pilight_core::plan::Job, machine: &Machine, thickness: f64, task_id: &str) {
        self.stop_failed = None;
        self.gs_stop_sent = false; // a Stop before this job isn't this job's
        self.est_s = pilight_core::xtool_v2::estimate_seconds(job, machine);
        self.framing = false;
        let tid36 = &task_id[..task_id.len().min(36)];
        // the job file from the laser's plug-in: the P-series' packed G-code or the F2 Ultra's .xf
        let thickness = if machine.option("jobFormat") == "gcode" { pilight_core::xtool_p3::job_height(thickness, self.measured_lift) } else { thickness };
        // jobs go as one packed G-code file, not the F2 Ultra's .xf (P2, P2S, P3)
        let sent = if self.option("jobFormat") == "gcode" {
            let plain_upload = self.option("jobStart") == "upload";
            let est_s = self.est_s;
            let client = &mut self.client;
            job_upload(job, machine, &JobCtx { thickness, ..Default::default() }).and_then(|b| {
                h.console("info", format!("Uploading job ({:.1} KB)…", b.len() as f64 / 1024.0));
                upload_event(h.app, "sending", b.len());
                if plain_upload {
                    // a plain upload (P2 / P2S); its lid has to be shut before it will take a job
                    if client.p2s_lid_closed() == Some(false) {
                        return Err("Close the laser's lid first.".to_string());
                    }
                    client.p2s_send_job(&b, tid36)
                } else {
                    client.p3_send_job(&b, tid36, est_s.round() as i64)
                }
            })
        } else {
            job_on_disk(job, machine, &JobCtx { thickness, bed_focus_v: None, focus_z: self.measured_lift }).and_then(|mut xf| {
                if pilight_core::xtool_gs::steps_z(job, machine) {
                    h.console("info", "This job moves the head up and down as it burns. That hasn't been tried on this laser yet, so watch the first one and stop it if the head goes up instead of down. If you stop it early, press Measure before the next job.".into());
                }
                let size = xf.len()?;
                h.console("info", if size < 1 << 20 { format!("Uploading job ({:.1} KB)…", size as f64 / 1024.0) } else { format!("Uploading job ({:.1} MB)…", size as f64 / 1048576.0) });
                upload_event(h.app, "sending", size as usize);
                self.client.gs_send_job(&mut xf.file, tid36)
            })
        };
        upload_event(h.app, if sent.is_ok() { "done" } else { "failed" }, 0);
        match sent {
            Ok(()) => {
                // the F2 Ultra reports "armed" just before it answers the upload, so the
                // report can be missed: ask it directly
                match self.client.gs_cur_mode() {
                    Some((m, sub, _)) if m == "Work" && sub == "workReady" => {
                        self.gs_prev = "P_WORK".into();
                        self.mode = "WorkReady".into();
                        self.awaiting_ready = None;
                        h.console("info", "Ready ✓ — press the button on the laser to start.".into());
                    }
                    _ => {
                        h.console("info", "Job uploaded — waiting for the laser to accept it…".into());
                        self.awaiting_ready = Some(Instant::now());
                    }
                }
            }
            Err(e) => h.console("error", format!("Could not send the job: {e}")),
        }
        self.last_heard = Instant::now();
    }

    /// P3: the laser-off frame xTool Studio sends, ready for the laser's button until Stop. The bed stays where it is, as
    /// Studio's does (it asks for the position first), so a wrong material height can't raise the material into the head.
    /// Only if a photo lowered it does it go back up to where it was (`frame_lift`).
    fn send_p3_frame(&mut self, h: &Host, path: &[(f64, f64)], machine: &Machine, thickness: f64) {
        use pilight_core::xtool_p3 as p3;
        self.gs_stop_sent = false;
        let (before, focus) = (self.lift_before_photo, p3::lift_for_height(p3::job_height(thickness, self.measured_lift)));
        let client = &mut self.client;
        let mut send = || -> Result<bool, String> {
            let (_, _, v) = client.p3_coord()?;
            let v = p3::frame_lift(v, before, focus);
            let (g, held) = p3::p3_frame_gcode(path, machine, v)?;
            client.p3_send_frame(&g)?;
            Ok(held)
        };
        match send() {
            Ok(held) => {
                self.framing = true;
                // "ready" is still to be read, or on its way: it says so once
                self.gs_prev = String::new();
                self.mode = "WorkReady".into();
                crate::session::emit(h.app, "laser-status", Status { state: "Run".into(), has_pos: false, ..Default::default() });
                if held {
                    h.console("info", "Part of the job is off the work area: the frame stops at the edge there.".into());
                }
            }
            Err(e) => {
                h.console("error", format!("Could not send the frame: {e}"));
                // not framing: the Frame button goes back
                crate::session::emit(h.app, "laser-status", Status { state: "Idle".into(), has_pos: false, ..Default::default() });
            }
        }
        self.heard();
    }

    pub(super) fn send_frame(&mut self, h: &Host, path: &[(f64, f64)], machine: &Machine, thickness: f64) {
        if self.busy() {
            h.console("error", "The laser is busy with a job; frame when it's idle.".into());
            return;
        }
        if self.gs && self.option("jobFormat") == "gcode" && self.option("jobStart") != "upload" {
            self.send_p3_frame(h, &shapes.concat(), machine, thickness);
            return;
        }
        if self.gs && (machine.motion == pilight_core::machine::Motion::Gantry || self.option("jobFormat") == "gcode") {
            // a P2 / P2S: the P3's frame isn't known to work there, and the F2 Ultra's starts by itself and traces
            // with the laser on low. On a CO2 laser that would be the CO2 beam, with nobody at the button.
            h.console("error", "PiLight can't frame on this laser yet, so nothing was sent. Take a photo to see where the job goes.".into());
            return;
        }
        if self.gs {
            // F2 Ultra: the diode traces the outline at once, over and over, until Stop
            self.gs_stop_sent = false;
            let g = pilight_core::xtool_gs::gs_frame_gcode(path, machine);
            match self.client.gs_send_frame(&g) {
                Ok(()) => {
                    self.framing = true;
                    // it starts by itself; its "working" report can come before the answer
                    self.gs_prev = "P_WORKING".into();
                    self.mode = "WorkPlay".into();
                    // Start waits for this to turn Idle before it sends the job
                    crate::session::emit(h.app, "laser-status", Status { state: "Run".into(), has_pos: false, ..Default::default() });
                    h.console("info", "Framing — the laser traces the outline until you press Stop.".into());
                }
                Err(e) => h.console("error", format!("Could not send the frame: {e}")),
            }
            self.last_heard = Instant::now();
            return;
        }
        if !self.client.is_paired() {
            h.console("error", "Not paired with the laser yet.".into());
            return;
        }
        if machine.motion == pilight_core::machine::Motion::Gantry {
            self.read_bed_focus(h);
        }
        let focus = pilight_core::xtool_v2::Focus { bed_v: self.bed_focus_v.unwrap_or(pilight_core::xtool_v2::DEFAULT_BED_FOCUS_V), thickness };
        let client = &mut self.client;
        let sent = client.red_dot_offset().and_then(|dot| {
            if !pilight_core::xtool_v2::frame_reach(path, machine, dot) {
                h.console("info", "Part of the frame is too near the right or front edge for the red dot to reach (it sits behind and left of the laser); that part is traced along the edge.".into());
            }
            let zip = pilight_core::xtool_v2::build_frame_zip(path, machine, focus, dot)?;
            client.send_frame(&zip)
        });
        match sent {
            Ok(()) => {
                self.framing = true;
                self.awaiting_ready = Some(Instant::now());
                h.console("info", "Frame sent — press the button on the laser to trace it with the red dot.".into());
            }
            Err(e) => h.console("error", format!("Could not send the frame: {e}")),
        }
        self.last_heard = Instant::now();
    }
}
