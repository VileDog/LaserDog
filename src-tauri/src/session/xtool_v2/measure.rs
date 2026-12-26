//! V2 xTool Measure, the three ways its lasers do it (`MeasureHow`, from the laser's capabilities). The result is
//! an `xtool-height` event.

use super::*;

impl XtoolV2 {
    /// P-series (P3): as xTool Studio measures (2026-12-02 recording): IR distance at the
    /// spot, move the head aside, raise the bed to 1.5 mm short of focus, read again
    pub(super) fn measure_bed_lift(&mut self, h: &Host, x: f64, y: f64, bed_w: f64) {
        use pilight_core::xtool_p3 as p3;
        if self.busy() {
            h.console("error", "The laser is busy with a job; measure when it's idle.".into());
            crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: false });
            return;
        }
        h.console("info", "Measuring the material (the head and the bed move, the laser stays off)…".into());
        let aside = (610.0_f64).min(bed_w * 2.0 / 3.0);
        let client = &mut self.client;
        let mut measure = || -> Result<f64, String> {
            let (_, _, v0) = client.p3_coord()?;
            client.p3_ir(true)?;
            client.p3_head_to(x, y)?;
            let d1 = client.p3_distance()?;
            let target = p3::focus_lift(v0, d1);
            if target > p3::BED_FOCUS_V + p3::MOST_BELOW {
                return Err(format!("the sensor read {d1:.1} mm: lower than the bare bed, so LaserDog won't move the bed. Is the head over the material?"));
            }
            let v1 = (target - p3::APPROACH_MARGIN).max(0.0);
            let moved = (v1 - v0).abs() > 0.5;
            if moved {
                // the bed moves with the head out of the way, as Studio does
                client.p3_head_to(aside, 0.0)?;
                client.p3_lift_to(v1)?;
                client.p3_ir(true)?;
                client.p3_head_to(x, y)?;
            }
            let d2 = client.p3_distance()?;
            let v = p3::focus_lift(if moved { v1 } else { v0 }, d2);
            if v > p3::BED_FOCUS_V + p3::MOST_BELOW {
                return Err(format!("the sensor read {d2:.1} mm: lower than the bare bed. Is the head over the material?"));
            }
            Ok(v)
        };
        let r = measure();
        self.measured_lift = r.as_ref().ok().copied();
        self.lift_before_photo = None;
        let _ = self.client.p3_ir(false);
        let _ = self.client.p3_head_to(0.0, 0.0);
        match r {
            Ok(v) => {
                let h_mm = (p3::height_for_lift(v) * 10.0).round() / 10.0;
                h.console("info", format!("Measured ✓ — material height {h_mm:.1} mm (focus at lift {v:.1})."));
                crate::session::emit(&h.app, "xtool-height", HeightMsg { height: Some(h_mm), ok: true });
            }
            Err(e) => {
                h.console("error", format!("Measuring failed: {e}"));
                crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: false });
            }
        }
        self.heard();
    }

    /// F2 Ultra: Measure is its own auto-focus, at the field's center; it moves its lift
    /// to focus and reports where. Material height = z − the lift on the bare bed.
    pub(super) fn measure_center(&mut self, h: &Host, bed_z: f64) {
        if self.busy() {
            h.console("error", "The laser is busy with a job; measure when it's idle.".into());
            crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: false });
            return;
        }
        h.console("info", "Measuring and focusing (the head moves, the laser stays off)…".into());
        match self.client.gs_autofocus().and_then(|_| self.client.gs_wait_focus(Duration::from_secs(60))) {
            Ok(z) => {
                self.measured_lift = Some(z);
                let h_mm = ((z - bed_z).max(0.0) * 10.0).round() / 10.0;
                h.console("info", format!("Focused ✓ — material height {h_mm:.1} mm (lift at {z:.2})."));
                crate::session::emit(&h.app, "xtool-height", HeightMsg { height: Some(h_mm), ok: true });
            }
            Err(e) => {
                // it may have stopped anywhere
                self.measured_lift = None;
                h.console("error", format!("Measuring failed: {e}"));
                crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: false });
            }
        }
        self.heard();
    }

    /// X1: the red dot at a point, against the laser's own focus calibration
    pub(super) fn measure_at_point(&mut self, h: &Host, x: f64, y: f64, bed_w: f64, bed_h: f64, bed_below_focus: f64) {
        let fail = |e: String| {
            h.console("error", e);
            crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: false });
        };
        if self.busy() {
            fail("The laser is busy with a job; measure when it's idle.".into());
            return;
        }
        if !self.client.is_paired() {
            fail("Not paired with the laser yet.".into());
            return;
        }
        self.read_bed_focus(h);
        // the laser's own focus calibration (CO2 b + delta), not the bed position
        let focus_v = self.bed_focus_v.unwrap_or(pilight_core::xtool_v2::DEFAULT_BED_FOCUS_V);
        h.console("info", "Measuring the material height…".into());
        match self.client.measure_surface(x, y, bed_w, bed_h) {
            Ok(surface) => {
                let mm = xtool::v2::material_height(focus_v, surface, bed_below_focus);
                h.console("info", format!("Red dot: surface level {surface:.2}, bed focus V {focus_v:.2}."));
                if mm < -1.0 {
                    fail(format!("The red dot measured {:.1} mm below the bed — is it over a hole or off the bed?", -mm));
                } else {
                    let mm = (mm.max(0.0) * 10.0).round() / 10.0;
                    h.console("info", format!("Material height: {mm:.1} mm ✓"));
                    crate::session::emit(&h.app, "xtool-height", HeightMsg { height: Some(mm), ok: true });
                }
            }
            Err(e) => fail(format!("Measuring failed: {e}")),
        }
        self.heard();
    }
}
