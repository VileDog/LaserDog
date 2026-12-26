//! PiLight core: everything between a design and the bytes sent to a laser.

pub mod arcs;
pub mod barcode;
pub mod centerline;
pub mod cleanup;
pub mod dither;
pub mod erase;
pub mod fit;
pub mod gcode;
pub mod geom;
pub mod import;
pub mod imgpreview;
pub mod machine;
pub mod model;
pub mod moves;
mod scan;
pub mod kerf;
pub mod nest;
pub mod output;
pub mod picture_outline;
pub mod plan;
pub mod plasma;
pub mod blade;
pub mod plugin;
pub mod raster;
pub mod ruida;
pub mod ruida_job;
pub mod topwisdom_job;
pub mod shapes;
mod text_optimize;
pub mod trace;
pub mod trocen_job;
pub mod xcam;
pub mod xtool_v2;
pub mod xtool_gs;
pub mod xtool_p3;
pub mod bsl;
pub mod jcz;
pub mod galvo_cal;
pub mod galvo_rotary;
pub mod galvo_z;
pub mod aliencell;

use serde::Serialize;

pub use gcode::Stats;
pub use machine::Machine;
pub use model::Doc;
pub use raster::ImageStore;

/// Preview segment: x0, y0, x1, y1 (design mm), power 0..1 (−1 = rapid),
/// section index, and the job time (s) when this move ends — the same
/// estimate as `stats.time_s`, so a preview timeline lines up with it.
pub type Seg = [f32; 7];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Output {
    pub gcode: String,
    /// the laser's own code is binary (a Ruida's `.rd`): `gcode` only says so, and Save Machine Code writes the bytes
    pub binary: bool,
    pub stats: Stats,
    pub preview: Vec<Seg>,
    /// the job's moves when it has too many to show them all: the preview then holds a share of its rows; else 0
    #[serde(skip_serializing_if = "none")]
    pub preview_of: usize,
    /// `gcode` is only the job's beginning (a huge job for a laser that gets it in its own format)
    #[serde(skip_serializing_if = "is_false")]
    pub listed_only: bool,
    pub layer_ids: Vec<String>,
    pub warnings: Vec<String>,
    /// the job burns or runs off the work area: what to tell the user at Start (also in `warnings`)
    pub off_bed: Option<String>,
    /// convex hull of everything that burns (design mm, clockwise on screen),
    /// for "rubber band" framing
    pub hull: Vec<[f64; 2]>,
    pub moved: [f64; 2],
}

fn none(n: &usize) -> bool {
    *n == 0
}
fn is_false(b: &bool) -> bool {
    !b
}

/// Moves in the preview: a bigger job shows a share of its rows, spread evenly over all of it.
const MAX_PREVIEW: usize = 1_000_000;

/// Past this many moves, a job the laser gets in its own format lists only its first `LISTED` as G-code.
const MAX_LISTING: usize = 2_000_000;
const LISTED: usize = 100_000;

/// The convex hull of points as they come, without keeping them all.
#[derive(Default)]
struct Hull(Vec<model::Pt>);

impl Hull {
    fn add(&mut self, p: model::Pt) {
        if self.0.len() >= 200_000 {
            let corners = geom::convex_hull(std::mem::take(&mut self.0));
            self.0.extend(corners.iter().map(|c| model::Pt::new(c[0], c[1])));
        }
        self.0.push(p);
    }
}

pub fn generate(doc: &Doc, machine: &Machine, images: &ImageStore) -> Result<Output, String> {
    let (job, notes, moved) = plan::plan_noted(doc, machine, images)?;
    // everything that takes going through the moves, in one go: a big picture's are made each time they're read
    let total: usize = job.sections.iter().map(|s| s.moves.len()).sum();
    let mut stats = gcode::Stats::new();
    let mut hull = Hull::default();
    // how far the head goes past the work area on each axis, mm, travel and run-ups included
    let (mut ox, mut oy) = (0.0_f64, 0.0_f64);
    let mut preview = Vec::with_capacity(total.min(MAX_PREVIEW));
    let (mut clock, mut seen) = (0.0f64, 0usize);
    gcode::for_each_run(&job, machine, |run| {
        stats.add(&job, run);
        // the last too: the preview's timeline ends where the job does
        let shown = total <= MAX_PREVIEW || seen + run.len() == total || preview.len() as f64 * total as f64 <= seen as f64 * MAX_PREVIEW as f64;
        seen += run.len();
        for gcode::Timed { section, from, mv, t, .. } in run {
            ox = ox.max(-mv.x).max(mv.x - machine.bed_w);
            oy = oy.max(-mv.y).max(mv.y - machine.bed_h);
            if !mv.rapid && mv.power > 0.0 {
                hull.add(*from);
                hull.add(model::Pt::new(mv.x, mv.y));
            }
            // a section the laser repeats itself: its one pass shown over the time of all of them
            clock += t * job.sections[*section].repeat.max(1) as f64;
            if shown {
                let p = if mv.rapid { -1.0 } else { mv.power as f32 };
                preview.push([from.x as f32, from.y as f32, mv.x as f32, mv.y as f32, p, *section as f32, clock as f32]);
            }
        }
    });
    let plugin = plugin::plugin_for(machine);
    // the laser's fixed start and end (the X1 checks its air nozzle, moves its focus and homes: ~15 s a job)
    stats.time_s += plugin.job_overhead_s(machine);
    if plasma::is_plasma(machine) {
        stats.time_s += plasma::pierce_time_s(&job, machine);
    }
    let mut warnings = notes;
    let mut binary = false;
    // Every job goes through the controller's output driver. Drivers that are
    // not written yet fall back to GRBL so the job can still be simulated.
    let listed = if plugin.pages_jobs(machine) && total > MAX_LISTING { LISTED } else { total };
    let mut gcode = match plugin.emit(&job, machine) {
        Ok(output::Payload::Text(t)) => {
            stats.arcs = t.lines().filter(|l| l.starts_with("G2X") || l.starts_with("G3X")).count();
            t
        }
        Ok(output::Payload::Binary(b)) => {
            binary = true;
            format!("; binary job, {} bytes", b.len())
        }
        Err(e) => {
            // nothing missing for a laser whose job only its session builds
            if !plugin.pages_jobs(machine) {
                warnings.push(format!("{e} Showing GRBL G-code so the job can be simulated."));
            }
            let mut n = 0;
            let t = if listed < total { gcode::emit_grbl_counted(&job.take(listed), machine, &mut n) } else { gcode::emit_grbl_counted(&job, machine, &mut n) };
            stats.arcs = n;
            t
        }
    };
    if listed < total {
        gcode.push_str(&format!("; … the first {listed} of {total} moves. The laser gets them all, in its own format.\n"));
    }

    // on a rotary only along the object: round it the design is once round the object, not the bed
    let round_x = machine.rotary.enabled && machine.motion == machine::Motion::Galvo && machine.rotary.front_to_back;
    let round_y = machine.rotary.enabled && !round_x;
    let mut off_bed = None;
    if !stats.bbox.is_empty()
        && ((!round_x && (stats.bbox.min_x < -0.01 || stats.bbox.max_x > machine.bed_w + 0.01))
            || (!round_y && (stats.bbox.min_y < -0.01 || stats.bbox.max_y > machine.bed_h + 0.01)))
    {
        off_bed = Some(format!("Part of the job is outside the machine's work area. {}.", machine.how_to_move_in()));
    } else if !stats.bbox.is_empty() && machine.motion == machine::Motion::Gantry {
        // what burns fits, but the head's run-up past it (overscan) doesn't: it would hit the end of the rail
        let over = (if round_x { 0.0 } else { ox }).max(if round_y { 0.0 } else { oy });
        if over > 0.01 && plasma::is_plasma(machine) {
            off_bed = Some(format!("A lead-in starts {over:.1} mm outside the work area. {}.", machine.how_to_move_in()));
        } else if over > 0.01 {
            off_bed = Some(format!(
                "The head runs {over:.1} mm past the edge of the work area (overscan). {}, or turn overscan down.",
                machine.how_to_move_in()
            ));
        }
    }
    // cut off at the edge: said at Start too, as the shape comes out incomplete (with what else is off the bed)
    let cut_off = warnings.iter().position(|w| w == plan::CUT_OFF).map(|i| warnings.remove(i));
    if let Some(w) = cut_off {
        off_bed = Some(off_bed.map_or(w.clone(), |o| format!("{w} {o}")));
    }
    warnings.extend(off_bed.clone());
    if machine.controller == machine::Controller::Bsl && galvo_z::applies(&job, machine) {
        match galvo_z::stretches(&job) {
            Ok(s) => stats.time_s += (s.len().max(1) - 1) as f64 * galvo_z::STEP_S,
            Err(e) => warnings.push(e),
        }
    }
    if xtool_gs::steps_z(&job, machine) {
        match xtool_gs::z_moves(&job, None) {
            Ok(n) => stats.time_s += n as f64 * galvo_z::STEP_S,
            Err(e) => warnings.push(e),
        }
    }
    if machine.rotary.enabled {
        if galvo_rotary::applies(machine) {
            // burned in strips across the field's middle, with the object turned between them
            let strips = galvo_rotary::strips(&job, machine);
            stats.time_s += galvo_rotary::turn_time_s(&strips, machine.rotary.steps());
        }
        if !stats.bbox.is_empty() {
            // the design's extent round the object (its width when a galvo's object lies front to back)
            let h = if machine.motion == machine::Motion::Galvo && machine.rotary.front_to_back {
                stats.bbox.max_x - stats.bbox.min_x
            } else {
                stats.bbox.max_y - stats.bbox.min_y
            };
            let c = machine.rotary.circumference();
            if h > c + 0.01 {
                warnings.push(format!(
                    "The design is {h:.1} mm tall but the object is only {c:.1} mm round — it will wrap over itself."
                ));
            }
        }
    }
    for l in doc.layers.iter().filter(|l| l.burns()) {
        if l.speed <= 0.0 {
            warnings.push(format!("Layer '{}' has zero speed.", l.name));
        }
    }

    let layer_ids = job.sections.iter().map(|s| s.layer.id.clone()).collect();
    let hull = geom::convex_hull(hull.0);
    let preview_of = if total > MAX_PREVIEW { total } else { 0 };
    Ok(Output { gcode, binary, stats, preview, preview_of, listed_only: listed < total, layer_ids, warnings, off_bed, hull, moved })
}

/// Moves a simulated job may hold when the laser repeats its passes itself (`Section::repeat`): past it, one pass.
const MAX_SIMULATED: usize = 3_000_000;

/// The job for this laser simulated (the Laser pane's Simulate): planned as for the laser itself, but written as plain
/// GRBL G-code, which is all the simulation takes. No driver's own format (the X1's is a file), none of the
/// manufacturer's G-code, and full power is the simulation's S1000.
pub fn simulated_gcode(doc: &Doc, machine: &Machine, images: &ImageStore) -> Result<String, String> {
    let mut job = plan::plan(doc, machine, images)?;
    // passes the laser would repeat itself: each one written out
    let all: usize = job.sections.iter().map(|s| s.moves.len() * s.repeat.max(1) as usize).sum();
    // its G-code goes to the window whole (a laser that takes its jobs bit by bit has a higher limit)
    if job.sections.iter().map(|s| s.moves.len()).sum::<usize>() > plan::MAX_MOVES {
        return Err(format!("This job is too big to simulate: it has more than {} million moves.", plan::MAX_MOVES / 1_000_000));
    }
    if all <= MAX_SIMULATED {
        job.sections = job.sections.into_iter().flat_map(|s| {
            let n = s.repeat.max(1) as usize;
            std::iter::repeat_n(plan::Section { repeat: 1, ..s }, n)
        }).collect();
    }
    let m = Machine {
        controller: machine::Controller::Grbl,
        // a torch is shown as a beam: the simulation has no Z
        kind: if plasma::is_plasma(machine) || blade::is_blade(machine) { machine::LaserKind::Diode } else { machine.kind },
        family: String::new(),
        s_max: 1000.0,
        gcode: Default::default(),
        custom_fields: Vec::new(),
        page_sends: Vec::new(),
        ..machine.clone()
    };
    Ok(gcode::emit_grbl(&job, &m))
}

#[cfg(test)]
mod tests {
    use super::*;
    use model::*;

    fn square(x: f64, y: f64, s: f64) -> Path {
        Path::new(vec![Pt::new(x, y), Pt::new(x + s, y), Pt::new(x + s, y + s), Pt::new(x, y + s)], true)
    }

    #[test]
    fn preview_times_add_up_to_the_estimate() {
        let mut doc = Doc::default();
        doc.layers.push(Layer { id: "a".into(), ..Default::default() });
        doc.layers.push(Layer { id: "b".into(), mode: LayerMode::Fill, interval: 0.5, ..Default::default() });
        doc.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "a".into(), name: "s".into(), paths: vec![square(10.0, 10.0, 20.0)] }));
        doc.items.push(Item::Vector(VectorItem { id: "2".into(), layer_id: "b".into(), name: "t".into(), paths: vec![square(60.0, 10.0, 20.0)] }));
        let out = generate(&doc, &machine::presets().remove(0), &ImageStore::new()).unwrap();
        let last = out.preview.last().unwrap()[6] as f64;
        assert!((last - out.stats.time_s).abs() < 1e-3 * out.stats.time_s.max(1.0), "{last} vs {}", out.stats.time_s);
        // never goes backwards
        assert!(out.preview.windows(2).all(|w| w[1][6] >= w[0][6]));
    }

    #[test]
    fn line_job_emits_gcode() {
        let mut doc = Doc::default();
        doc.layers.push(Layer { id: "a".into(), ..Default::default() });
        doc.items.push(Item::Vector(VectorItem {
            id: "1".into(),
            layer_id: "a".into(),
            name: "sq".into(),
            paths: vec![square(10.0, 10.0, 20.0), square(15.0, 15.0, 5.0)],
        }));
        let m = machine::presets().remove(0);
        let out = generate(&doc, &m, &ImageStore::new()).unwrap();
        assert!(out.gcode.contains("M4 S0"));
        assert!(out.gcode.contains("S800"));
        assert!((out.stats.cut_mm - 100.0).abs() < 1e-6, "{}", out.stats.cut_mm);
        // inner square (15..20) is cut before the outer one
        let first_cut = out.preview.iter().find(|s| s[4] > 0.0).unwrap();
        assert!(first_cut[0] >= 15.0 && first_cut[0] <= 20.0);
    }

    #[test]
    fn x1_fill_is_a_raster_block_like_xtool_studio() {
        use crate::model::LayerMode;
        let mut doc = Doc::default();
        let fill = Layer { id: "f".into(), mode: LayerMode::Fill, speed: 300.0, power_max: 5.0, interval: 0.1, bidir: true, ..Default::default() };
        let cut = Layer { id: "c".into(), mode: LayerMode::Line, speed: 20.0, power_max: 60.0, ..Default::default() };
        doc.layers.push(crate::xtool_v2::x1_layer_for_job(&fill));
        doc.layers.push(crate::xtool_v2::x1_layer_for_job(&cut));
        doc.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "f".into(), name: "sq".into(), paths: vec![square(200.0, 100.0, 10.0)] }));
        doc.items.push(Item::Vector(VectorItem { id: "2".into(), layer_id: "c".into(), name: "sq".into(), paths: vec![square(250.0, 100.0, 10.0)] }));
        let m = machine::presets().into_iter().find(|m| m.id == "xtool-x1").unwrap();
        let job = plan::plan(&doc, &m, &ImageStore::new()).unwrap();
        assert_eq!(crate::xtool_v2::job_kind(&job), "FILL_VECTOR_ENGRAVING");
        let g = crate::xtool_v2::x1_motor_gcode(&job, &m, crate::xtool_v2::Focus::default()).unwrap();
        assert!(g.contains("\"proc_mode\":[1,2]"), "{g}");
        assert!(g.contains("# JS001 55W BITMAP START\n"), "{g}");
        assert!(g.contains("\"bitmapMode\":\"grayscale\",\"density\":\"10.0000\",\"power\":[0,100],\"backlashValue\":0.32}"), "{g}");
        assert!(g.contains("M1002 P2\n") && g.contains("M4707 S0\n") && g.contains("G1F18000S0\n"), "{g}");
        assert!(g.contains("# JS001 55W BITMAP TAIL\nG1 S0\n# motion_end\n"), "{g}");
        // burning runs carry S only when it changes: X-only moves at S50 (5 %)
        assert!(g.lines().any(|l| l.starts_with("G1X") && l.ends_with("S50") && !l.contains('Y')), "{g}");
        // the X1's run-up: ≥ 37.5 mm before the square at 300 mm/s
        let xs: Vec<f64> = g.lines().filter(|l| l.starts_with("G1X") || l.starts_with("G0X"))
            .filter_map(|l| l[3..].split(|c: char| c.is_ascii_alphabetic()).next()?.parse().ok()).collect();
        assert!(xs.iter().cloned().fold(f64::INFINITY, f64::min) <= 200.0 - 37.4, "run-up too short");
        // the cut layer is still a vector block at S600 with one VECTOR TAIL
        assert!(g.contains("M1002 P1\n") && g.contains("S600F1200"), "{g}");
        assert_eq!(g.matches("VECTOR TAIL").count(), 1, "{g}");
        assert!(g.trim_end().ends_with("# JS001 55W TAIL"));
    }

    #[test]
    fn items_outside_the_work_area_are_not_output() {
        let mut doc = Doc::default();
        doc.layers.push(Layer { id: "a".into(), ..Default::default() });
        let m = machine::presets().remove(0);
        // one square on the bed, one parked wholly off it, one half over the edge
        doc.items.push(Item::Vector(VectorItem { id: "in".into(), layer_id: "a".into(), name: "in".into(), paths: vec![square(10.0, 10.0, 20.0)] }));
        doc.items.push(Item::Vector(VectorItem { id: "off".into(), layer_id: "a".into(), name: "off".into(), paths: vec![square(m.bed_w + 50.0, 10.0, 20.0)] }));
        let one = generate(&doc, &m, &ImageStore::new()).unwrap();
        assert!((one.stats.cut_mm - 80.0).abs() < 1e-6, "only the square on the bed: {}", one.stats.cut_mm);
        doc.items.push(Item::Vector(VectorItem { id: "edge".into(), layer_id: "a".into(), name: "edge".into(), paths: vec![square(m.bed_w - 10.0, 50.0, 20.0)] }));
        let two = generate(&doc, &m, &ImageStore::new()).unwrap();
        assert!((two.stats.cut_mm - 120.0).abs() < 1e-6, "only the part on the bed: {}", two.stats.cut_mm);
    }

    #[test]
    fn x1_estimate_uses_its_raster_rules() {
        use crate::model::LayerMode;
        let m = machine::presets().into_iter().find(|m| m.id == "xtool-x1").unwrap();
        let est = |speed: f64| {
            let mut doc = Doc::default();
            doc.layers.push(Layer { id: "f".into(), mode: LayerMode::Fill, speed, interval: 0.5, ..Default::default() });
            doc.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "f".into(), name: "sq".into(), paths: vec![square(250.0, 100.0, 30.0)] }));
            generate(&doc, &m, &ImageStore::new()).unwrap().stats.time_s
        };
        // 1000 mm/s runs (and is timed) as 600 mm/s, so it's the same job as 600
        assert!((est(1000.0) - est(600.0)).abs() < 1e-6, "{} vs {}", est(1000.0), est(600.0));
    }

    #[test]
    fn custom_gcode_blocks_wrap_the_job() {
        let mut doc = Doc::default();
        doc.layers.push(Layer { id: "a".into(), air_assist: true, ..Default::default() });
        doc.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "a".into(), name: "sq".into(), paths: vec![square(10.0, 10.0, 20.0)] }));
        let mut m = machine::presets().remove(0);
        m.gcode = machine::GcodeBlocks {
            header: "; printer_model=Test".into(),
            start: "G28\n\nM17".into(),
            end: "M400\nM18 X Y".into(),
            fire_codes: false,
            air_on: "M8 S100".into(),
            air_off: "M8 S0".into(),
            after_rapid: String::new(),
        };
        let g = generate(&doc, &m, &ImageStore::new()).unwrap().gcode;
        assert!(g.starts_with("; printer_model=Test\n"), "{g}");
        let (start, setup) = (g.find("G28\nM17\n").unwrap(), g.find("G21\n").unwrap());
        assert!(start < setup);
        assert!(!g.contains("M4 S0") && !g.contains("M5") && !g.contains("M2\n"), "{g}");
        assert!(g.contains("M8 S100\n") && g.trim_end().ends_with("M400\nM18 X Y"), "{g}");
        assert!(g.contains("S800"));
        // lines after each rapid move, and the next move says G0 / G1 again
        m.gcode.after_rapid = "M16".into();
        let g = generate(&doc, &m, &ImageStore::new()).unwrap().gcode;
        let rapids = g.lines().filter(|l| l.starts_with("G0X") || l.starts_with("G0 X")).count();
        assert!(rapids > 0 && g.matches("\nM16\n").count() == rapids, "{g}");
        for (a, b) in g.lines().zip(g.lines().skip(1)) {
            if a == "M16" {
                assert!(!b.starts_with('X') && !b.starts_with('Y'), "a move after M16 states its G: {b}\n{g}");
            }
        }
    }

    #[test]
    fn bezier_circle_flattens_precisely() {
        // 4-node circle, r = 10, kappa handles
        let k = 0.5522847498 * 10.0;
        let c = |x: f64, y: f64, ix: f64, iy: f64, ox: f64, oy: f64| CurveNode {
            x, y, cin: Some(Pt::new(ix, iy)), out: Some(Pt::new(ox, oy)), smooth: true,
        };
        let nodes = vec![
            c(10.0, 0.0, 10.0, -k, 10.0, k),
            c(0.0, 10.0, k, 10.0, -k, 10.0),
            c(-10.0, 0.0, -10.0, k, -10.0, -k),
            c(0.0, -10.0, -k, -10.0, k, -10.0),
        ];
        let p = Path { pts: vec![], closed: true, nodes: Some(nodes) }.resolved(0.01);
        let len = geom::path_length(&p);
        assert!((len - 2.0 * std::f64::consts::PI * 10.0).abs() < 0.05, "{len}");
        assert!(p.pts.iter().all(|q| ((q.x * q.x + q.y * q.y).sqrt() - 10.0).abs() < 0.03));
    }

    #[test]
    fn circle_job_uses_arcs() {
        let k = 0.5522847498 * 20.0;
        let (cx, cy) = (100.0, 100.0);
        let c = |x: f64, y: f64, ix: f64, iy: f64, ox: f64, oy: f64| CurveNode {
            x: cx + x, y: cy + y, cin: Some(Pt::new(cx + ix, cy + iy)), out: Some(Pt::new(cx + ox, cy + oy)), smooth: true,
        };
        let nodes = vec![
            c(20.0, 0.0, 20.0, -k, 20.0, k),
            c(0.0, 20.0, k, 20.0, -k, 20.0),
            c(-20.0, 0.0, -20.0, k, -20.0, -k),
            c(0.0, -20.0, -k, -20.0, k, -20.0),
        ];
        let mut doc = Doc::default();
        doc.layers.push(Layer { id: "a".into(), ..Default::default() });
        doc.items.push(Item::Vector(VectorItem {
            id: "1".into(),
            layer_id: "a".into(),
            name: "c".into(),
            paths: vec![Path { pts: vec![], closed: true, nodes: Some(nodes) }],
        }));
        let mut m = machine::presets().remove(0);
        let with = generate(&doc, &m, &ImageStore::new()).unwrap();
        m.arc_fitting = false;
        let without = generate(&doc, &m, &ImageStore::new()).unwrap();
        assert!(with.stats.arcs >= 1 && with.stats.arcs <= 8, "arcs {}", with.stats.arcs);
        assert!(with.gcode.lines().count() * 5 < without.gcode.lines().count(), "{} vs {}", with.gcode.lines().count(), without.gcode.lines().count());
        // every arc end must sit on the r=20 circle (machine Y is flipped: bed 400)
        for l in with.gcode.lines().filter(|l| l.starts_with("G2X") || l.starts_with("G3X")) {
            let x: f64 = l[l.find('X').unwrap() + 1..l.find('Y').unwrap()].parse().unwrap();
            let y: f64 = l[l.find('Y').unwrap() + 1..l.find('I').unwrap()].parse().unwrap();
            let r = ((x - 100.0).powi(2) + (y - 300.0).powi(2)).sqrt();
            assert!((r - 20.0).abs() < 0.01, "{l} r={r}");
        }
    }

    /// Arc G-code runs on the virtual GRBL without errors and burns a true circle.
    #[test]
    fn arc_gcode_runs_on_virtual_grbl() {
        let mut doc = Doc::default();
        doc.layers.push(Layer { id: "a".into(), speed: 50.0, ..Default::default() });
        // circle r=15 at (60,60) plus a rounded square, both as Bézier nodes
        let k = 0.5522847498 * 15.0;
        let (cx, cy) = (60.0, 60.0);
        let c = |x: f64, y: f64, ix: f64, iy: f64, ox: f64, oy: f64| CurveNode {
            x: cx + x, y: cy + y, cin: Some(Pt::new(cx + ix, cy + iy)), out: Some(Pt::new(cx + ox, cy + oy)), smooth: true,
        };
        let nodes = vec![
            c(15.0, 0.0, 15.0, -k, 15.0, k), c(0.0, 15.0, k, 15.0, -k, 15.0),
            c(-15.0, 0.0, -15.0, k, -15.0, -k), c(0.0, -15.0, -k, -15.0, k, -15.0),
        ];
        doc.items.push(Item::Vector(VectorItem {
            id: "1".into(), layer_id: "a".into(), name: "c".into(),
            paths: vec![Path { pts: vec![], closed: true, nodes: Some(nodes) }],
        }));
        let m = machine::presets().remove(0);
        let out = generate(&doc, &m, &ImageStore::new()).unwrap();
        assert!(out.stats.arcs > 0);
        let mut emu = grbl_sim::Emulator::new(m.bed_w, m.bed_h, m.max_rate);
        emu.take_output();
        for line in out.gcode.lines() {
            emu.feed(format!("{line}\n").as_bytes());
            let o = emu.take_output();
            assert!(!o.contains("error"), "{line} -> {o}");
            for _ in 0..2000 {
                if !emu.is_busy() { break; }
                emu.tick(0.05);
            }
        }
        let burns = emu.take_burns();
        assert!(!burns.is_empty());
        // machine Y is flipped (front-left origin, bed 400)
        let my = m.bed_h - cy;
        for b in &burns {
            let r = (((b.x1 as f64) - cx).powi(2) + ((b.y1 as f64) - my).powi(2)).sqrt();
            assert!((r - 15.0).abs() < 0.05, "burn end off circle: r={r}");
        }
    }

    /// Any laser can be simulated: every built-in laser's job, whatever its driver sends (the X1 takes a file), runs on
    /// the simulated controller without a refused line, and burns where the design is, at its power
    #[test]
    fn every_laser_can_be_simulated() {
        for mut m in machine::presets() {
            let id = m.id.clone();
            // what a simulation leaves out
            m.s_max = 255.0;
            m.gcode.start = "M1234 P1".into();
            m.page_sends.push(machine::PageSend { at: "start".into(), gcode: "M4321".into(), ..Default::default() });
            let mut doc = Doc::default();
            doc.layers.push(Layer { id: "a".into(), power_min: 80.0, power_max: 80.0, ..Default::default() });
            doc.layers.push(Layer { id: "b".into(), mode: LayerMode::Fill, interval: 2.0, overscan: 0.0, ..Default::default() });
            doc.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "a".into(), name: "sq".into(), paths: vec![square(30.0, 35.0, 30.0)] }));
            doc.items.push(Item::Vector(VectorItem { id: "2".into(), layer_id: "b".into(), name: "in".into(), paths: vec![square(40.0, 45.0, 10.0)] }));
            let gcode = simulated_gcode(&doc, &m, &ImageStore::new()).unwrap();
            let mut emu = grbl_sim::Emulator::new(m.bed_w, m.bed_h, m.max_rate);
            emu.take_output();
            for line in gcode.lines() {
                emu.feed(format!("{line}\n").as_bytes());
                let o = emu.take_output();
                assert!(!o.contains("error") && !o.contains("ALARM"), "{id}: {line} -> {o}");
                for _ in 0..5000 {
                    if !emu.is_busy() { break; }
                    emu.tick(0.05);
                }
            }
            let burns = emu.take_burns();
            let pts: Vec<_> = burns.iter().filter(|b| b.power > 0.0).map(|b| m.to_design(b.x1 as f64, b.y1 as f64)).collect();
            let near = |v: f64, to: f64| (v - to).abs() < 0.2;
            let (lo, hi) = (f64::INFINITY, f64::NEG_INFINITY);
            assert!(near(pts.iter().map(|p| p.0).fold(lo, f64::min), 30.0) && near(pts.iter().map(|p| p.0).fold(hi, f64::max), 60.0), "{id}");
            assert!(near(pts.iter().map(|p| p.1).fold(lo, f64::min), 35.0) && near(pts.iter().map(|p| p.1).fold(hi, f64::max), 65.0), "{id}");
            assert!(burns.iter().map(|b| b.power).fold(0.0, f32::max) > 0.75, "{id}: full power is S1000");
        }
    }

    #[test]
    fn xtool_d1_dialect() {
        let mut doc = Doc::default();
        doc.layers.push(Layer { id: "a".into(), ..Default::default() });
        doc.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "a".into(), name: "sq".into(), paths: vec![square(10.0, 10.0, 20.0)] }));
        let m = machine::presets().into_iter().find(|m| m.id == "xtool-d1pro").unwrap();
        let out = generate(&doc, &m, &ImageStore::new()).unwrap();
        let lines: Vec<&str> = out.gcode.lines().filter(|l| !l.starts_with(';')).collect();
        assert_eq!(&lines[..6], &["M17 S1", "M207 S1", "M106 S0", "M205 X430 Y400", "M101", "G92 X0 Y0"]);
        assert_eq!(*lines.last().unwrap(), "M18");
        assert!(out.warnings.is_empty(), "{:?}", out.warnings);
        // rear-left origin: design (10,10) is machine (10,10) — no Y flip
        assert!(out.gcode.contains("X10Y10"));
        // The F-series (galvo V2) get a job file from their session: the window lists GRBL, with nothing to warn of.
        let f1 = machine::presets().into_iter().find(|m| m.id == "xtool-f1").unwrap();
        let out = generate(&doc, &f1, &ImageStore::new()).unwrap();
        assert!(out.warnings.is_empty() && out.gcode.contains("G1") && !out.listed_only, "{:?}", out.warnings);
        // The X1 (gantry V2) now builds a job zip — no warning, binary payload.
        let x1 = machine::presets().into_iter().find(|m| m.id == "xtool-x1").unwrap();
        let out = generate(&doc, &x1, &ImageStore::new()).unwrap();
        assert!(out.gcode.contains("binary job"), "x1 should emit a binary job: {}", out.gcode);
        assert!(out.warnings.is_empty(), "{:?}", out.warnings);
    }

    #[test]
    fn fill_covers_area() {
        let mut doc = Doc::default();
        doc.layers.push(Layer { id: "a".into(), mode: LayerMode::Fill, interval: 0.5, overscan: 0.0, ..Default::default() });
        doc.items.push(Item::Vector(VectorItem {
            id: "1".into(),
            layer_id: "a".into(),
            name: "sq".into(),
            paths: vec![square(0.0, 0.0, 10.0)],
        }));
        let m = machine::presets().remove(0);
        let out = generate(&doc, &m, &ImageStore::new()).unwrap();
        // 20 scan lines × 10 mm
        assert!((out.stats.cut_mm - 200.0).abs() < 1e-6, "{}", out.stats.cut_mm);
    }
}
