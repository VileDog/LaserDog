//! V2 xTool photos, by where the laser's camera is (its `camera` option and request set): in the lid (P3), fixed
//! above the bed (P2 / P2S), the F2 Ultra's field camera, or the X1's cameras. The result is an `xtool-photo` event.

use super::*;
use super::gs::*;

/// Save a photo where the app picks it up.
fn save_field(app: &AppHandle, jpg: &[u8]) -> Result<String, String> {
    let path = app.path().app_data_dir().map_err(|e| e.to_string())?.join("xtool-camera-field.jpg");
    std::fs::write(&path, jpg).map_err(|e| format!("Could not save the photo: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// The event for a field photo, with its line in the Console.
fn field_msg(h: &Host, res: Result<String, String>, ok_text: &str) -> PhotoMsg {
    match res {
        Ok(path) => {
            h.console("info", ok_text.into());
            PhotoMsg { camera: "field".into(), path: Some(path), error: None, blobs: vec![] }
        }
        Err(e) => {
            h.console("error", format!("Photo failed: {e}"));
            PhotoMsg { camera: "field".into(), path: None, error: Some(e), blobs: vec![] }
        }
    }
}

impl XtoolV2 {
    /// xTool P3: the camera is in the lid and only sees the bed with the lid open
    pub(super) fn photo_lid(&mut self, h: &Host, thickness: f64) -> Next {
        let res: Result<String, String> = if self.busy() { Err("The laser is busy; take the photo when it's idle.".into()) } else { Ok(String::new()) };
        // The P3 only says when the lid moves, so at first PiLight doesn't know: it just tries,
        // and asks for the lid only if it saw it closed, or the camera refuses.
        let mut tries = 0;
        let res = loop {
            tries += 1;
            let mut res = res.clone();
            if res.is_ok() && (self.cam_lid == Some(false) || (tries > 1 && self.cam_lid != Some(true))) {
                let prompt = |state: &str| {
                    crate::session::emit(&h.app, "laser-prompt",
                        serde_json::json!({ "id": "lid", "state": state,
                            "title": "Open the laser's lid",
                            "text": "The camera is in the lid: it only sees the bed with the lid open. PiLight takes the photo as soon as it's open." }),
                    );
                };
                prompt("waiting");
                let until = Instant::now() + Duration::from_secs(120);
                let mut pinged = Instant::now();
                let mut settle: Option<Instant> = None;
                res = loop {
                    // keep pinging while the user walks to the laser: it hangs up after ~18 s of silence
                    if pinged.elapsed() > Duration::from_secs(3) {
                        pinged = Instant::now();
                        if self.client.keepalive().is_err() {
                            break Err("Lost contact with the laser while waiting for the lid.".into());
                        }
                    }
                    if settle.is_some_and(|t| Instant::now() >= t) {
                        break Ok(String::new());
                    }
                    if Instant::now() > until {
                        break Err("The lid wasn't opened, so no photo was taken.".into());
                    }
                    match h.rx.try_recv() {
                        Ok(Cmd::PromptOk) => break Ok(String::new()),
                        Ok(Cmd::Stop) => break Err("Photo canceled.".into()),
                        Ok(Cmd::Disconnect) | Err(TryRecvError::Disconnected) => {
                            prompt("done");
                            return Next::Quit;
                        }
                        _ => {}
                    }
                    if let Ok(Some(raw)) = self.client.next_event(Duration::from_millis(200)) {
                        match raw.get("url").and_then(|u| u.as_str()) {
                            Some("/camera/imu_limit_status") => {
                                self.cam_lid = Some(true);
                                // the lid reports "open" while it's still swinging up: let it settle
                                settle = Some(Instant::now() + Duration::from_secs(2));
                            }
                            Some("/camera/imu_check_no_limit_trigger") => self.cam_lid = Some(false),
                            _ => {}
                        }
                    }
                };
                prompt("done");
            }
            let client = &mut self.client;
            let r = res.and_then(|_| {
                h.console("info", "Taking a photo with the laser's camera…".into());
                let jpg = client.p3_photo(thickness)?;
                save_field(h.app, &jpg)
            });
            match r {
                // the camera refused with the lid in an unknown state: ask for the lid, then try once more
                Err(e) if tries == 1 && self.cam_lid != Some(true) && e.starts_with("the camera") => {
                    h.console("info", format!("The laser's camera said: {e}. Checking the lid…"));
                    self.cam_lid = None;
                }
                r => break r,
            }
        };
        let msg = field_msg(h, res, "Photo taken ✓ You can close the lid.");
        crate::session::emit(&h.app, "xtool-photo", msg);
        self.heard();
        Next::Go
    }

    /// P2 / P2S: the overview camera, straightened onto the bed with its factory grid
    pub(super) fn photo_overview(&mut self, h: &Host) {
        let msg = if self.busy() {
            PhotoMsg { camera: "field".into(), path: None, error: Some("The laser is busy; take the photo when it's idle.".into()), blobs: vec![] }
        } else {
            h.console("info", "Taking a photo with the laser's camera…".into());
            let grid = match self.p2s_grid.take() {
                Some(g) => Ok(g),
                None => self.client.p2s_camera_grid(),
            };
            let client = &mut self.client;
            let kept = &mut self.p2s_grid;
            let res = grid.and_then(|g| {
                let jpg = client.p2s_photo()?;
                // the grid's points are P2S_PITCH mm apart from the bed's back-left corner
                let field = pilight_core::xcam::warp_grid_rect(&jpg, &g.pts, (g.w, g.h), P2S_PITCH, P2S_FIELD, P2S_FIELD_PPM)?;
                *kept = Some(g);
                save_field(h.app, &field)
            });
            field_msg(h, res, "Photo taken ✓")
        };
        crate::session::emit(&h.app, "xtool-photo", msg);
        self.heard();
    }

    /// F2 Ultra: its camera, straightened onto the field with its factory grid
    pub(super) fn photo_field(&mut self, h: &Host) {
        let msg = if self.busy() {
            PhotoMsg { camera: "field".into(), path: None, error: Some("The laser is busy; take the photo when it's idle.".into()), blobs: vec![] }
        } else {
            h.console("info", "Taking a photo with the laser's camera…".into());
            let grid = match self.gs_grid.take() {
                Some(g) => Ok(g),
                None => self.client.gs_camera_grid(),
            };
            let turned = self.option("photoTurn") == "turned";
            let client = &mut self.client;
            let kept = &mut self.gs_grid;
            let res = grid.and_then(|(n, pts)| {
                let jpg = client.gs_snap()?;
                let mut field = pilight_core::xcam::warp_grid(&jpg, &pts, n, 220.0, GS_FIELD_PPM)?;
                *kept = Some((n, pts));
                // the F1's photo comes out upside down (PiLight#104)
                if turned {
                    field = pilight_core::xcam::turn_half(&field)?;
                }
                save_field(h.app, &field)
            });
            field_msg(h, res, "Photo taken ✓")
        };
        crate::session::emit(&h.app, "xtool-photo", msg);
        self.heard();
    }

    /// X1: the lid camera (head out of the way) or the head camera (where the head is)
    pub(super) fn photo_x1(&mut self, h: &Host, camera: String) {
        let msg = if self.busy() {
            PhotoMsg { camera: camera.clone(), path: None, error: Some("The laser is busy with a job; take the photo when it's idle.".into()), blobs: vec![] }
        } else if !self.client.is_paired() {
            PhotoMsg { camera: camera.clone(), path: None, error: Some("Not paired with the laser yet.".into()), blobs: vec![] }
        } else {
            // the lid camera wants the head out of the way; the head camera looks where the head is
            let home = camera != "near";
            h.console("info", if home { "Taking a photo (the head homes and the lights come on)…" } else { "Taking a close-up with the head camera…" }.into());
            let m = v2_photo(h.app, &mut self.client, &camera, home);
            match &m.error {
                None => h.console("info", "Photo taken ✓".into()),
                Some(e) => h.console("error", e.clone()),
            }
            m
        };
        crate::session::emit(&h.app, "xtool-photo", msg);
        self.heard();
    }

    /// X1: move the head (laser off) over a point, then a close-up with the head camera
    pub(super) fn photo_close_up(&mut self, h: &Host, x: f64, y: f64, bed_w: f64, bed_h: f64) {
        let msg = if self.busy() {
            PhotoMsg { camera: "near".into(), path: None, error: Some("The laser is busy with a job; take the close-up when it's idle.".into()), blobs: vec![] }
        } else if !self.client.is_paired() {
            PhotoMsg { camera: "near".into(), path: None, error: Some("Not paired with the laser yet.".into()), blobs: vec![] }
        } else {
            h.console("info", "Moving the head there for a close-up (laser off)…".into());
            match self.client.move_xy(x.clamp(0.0, bed_w), y.clamp(0.0, bed_h)) {
                Err(e) => PhotoMsg { camera: "near".into(), path: None, error: Some(format!("Couldn't move the head: {e}")), blobs: vec![] },
                Ok(()) => v2_photo(h.app, &mut self.client, "near", false),
            }
        };
        if let Some(e) = &msg.error {
            h.console("error", e.clone());
        }
        crate::session::emit(&h.app, "xtool-photo", msg);
        self.heard();
    }
}
