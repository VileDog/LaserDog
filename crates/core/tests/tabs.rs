//! Holding tabs on cut lines, and crosshatch fills.

use pilight_core::machine;
use pilight_core::model::*;
use pilight_core::plan::tab_runs;
use pilight_core::{generate, ImageStore};

fn square(_id: &str, x: f64, y: f64, s: f64) -> Path {
    Path::new(vec![Pt::new(x, y), Pt::new(x + s, y), Pt::new(x + s, y + s), Pt::new(x, y + s)], true)
}

fn doc_with(layer: Layer, paths: Vec<Path>) -> Doc {
    let mut doc = Doc::default();
    doc.layers.push(Layer { id: "a".into(), ..layer });
    doc.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "a".into(), name: "s".into(), paths }));
    doc
}

/// (burned length, number of burning runs) from the preview.
fn burned(doc: &Doc) -> (f64, usize) {
    let out = generate(doc, &machine::presets().remove(0), &ImageStore::new()).unwrap();
    let mut len = 0.0;
    let mut runs = 0;
    let mut was_on = false;
    for s in &out.preview {
        let on = s[4] > 0.0;
        if on {
            len += ((s[2] - s[0]) as f64).hypot((s[3] - s[1]) as f64);
            if !was_on {
                runs += 1;
            }
        }
        was_on = on;
    }
    (len, runs)
}

#[test]
fn tabs_leave_even_gaps() {
    let base = Layer { tabs: true, tab_count: 4, tab_size: 2.0, ..Default::default() };
    let (len, runs) = burned(&doc_with(base.clone(), vec![square("o", 50.0, 50.0, 100.0)]));
    assert!((len - (400.0 - 8.0)).abs() < 0.01, "burned {len}");
    // 4 gaps on a loop → 4 burning runs (the run through the start point is one piece or two)
    assert!(runs == 4 || runs == 5, "runs {runs}");

    let (len, _) = burned(&doc_with(Layer { tabs: false, ..base }, vec![square("o", 50.0, 50.0, 100.0)]));
    assert!((len - 400.0).abs() < 0.01);
}

#[test]
fn inner_shapes_skip_tabs_unless_asked() {
    let paths = vec![square("o", 50.0, 50.0, 100.0), square("i", 80.0, 80.0, 20.0)];
    let skip = Layer { tabs: true, tab_count: 2, tab_size: 3.0, tabs_skip_inner: true, ..Default::default() };
    let (len, _) = burned(&doc_with(skip.clone(), paths.clone()));
    assert!((len - (400.0 + 80.0 - 6.0)).abs() < 0.01, "burned {len}");
    let (len, _) = burned(&doc_with(Layer { tabs_skip_inner: false, ..skip }, paths));
    assert!((len - (400.0 + 80.0 - 12.0)).abs() < 0.01, "burned {len}");
}

#[test]
fn tabs_dont_depend_on_start_point() {
    // the same loop entered at different points puts gaps in the same places
    let pts = vec![Pt::new(0.0, 0.0), Pt::new(10.0, 0.0), Pt::new(10.0, 10.0), Pt::new(0.0, 10.0), Pt::new(0.0, 0.0)];
    let gaps = |runs: &[(bool, Vec<Pt>)]| {
        let mut g: Vec<(i64, i64)> = runs
            .iter()
            .filter(|r| !r.0)
            .map(|r| {
                let a = r.1[0];
                let z = r.1[r.1.len() - 1];
                let c = Pt::new((a.x + z.x) / 2.0, (a.y + z.y) / 2.0);
                ((c.x * 100.0).round() as i64, (c.y * 100.0).round() as i64)
            })
            .collect();
        g.sort();
        g
    };
    let a = tab_runs(&pts, 0.0, 2, 1.0);
    let rotated = vec![Pt::new(10.0, 10.0), Pt::new(0.0, 10.0), Pt::new(0.0, 0.0), Pt::new(10.0, 0.0), Pt::new(10.0, 10.0)];
    let b = tab_runs(&rotated, 20.0, 2, 1.0);
    assert_eq!(gaps(&a), gaps(&b));
    assert_eq!(gaps(&a).len(), 2);
}

#[test]
fn tiny_shapes_get_no_tabs() {
    let pts = vec![Pt::new(0.0, 0.0), Pt::new(1.0, 0.0), Pt::new(1.0, 1.0), Pt::new(0.0, 0.0)];
    let r = tab_runs(&pts, 0.0, 4, 1.0);
    assert_eq!(r.len(), 1);
    assert!(r[0].0);
}

#[test]
fn crosshatch_doubles_the_fill() {
    let base = Layer { mode: LayerMode::Fill, interval: 1.0, ..Default::default() };
    let (one, _) = burned(&doc_with(base.clone(), vec![square("o", 50.0, 50.0, 20.0)]));
    let (two, _) = burned(&doc_with(Layer { crosshatch: true, ..base }, vec![square("o", 50.0, 50.0, 20.0)]));
    assert!((one - 400.0).abs() < 1.0, "single fill {one}");
    assert!((two - 2.0 * one).abs() < 1.0, "crosshatch {two}");
}

#[test]
fn overcut_runs_past_the_start() {
    let base = Layer { overcut: 3.0, ..Default::default() };
    let (len, runs) = burned(&doc_with(base.clone(), vec![square("o", 50.0, 50.0, 100.0)]));
    assert!((len - 403.0).abs() < 0.01, "burned {len}");
    assert_eq!(runs, 1);
    // longer than a side: wraps round the corner
    let (len, _) = burned(&doc_with(Layer { overcut: 130.0, ..base.clone() }, vec![square("o", 50.0, 50.0, 100.0)]));
    assert!((len - 530.0).abs() < 0.01, "burned {len}");
    // capped at one extra lap
    let (len, _) = burned(&doc_with(Layer { overcut: 1000.0, ..base.clone() }, vec![square("o", 50.0, 50.0, 100.0)]));
    assert!((len - 800.0).abs() < 0.01, "burned {len}");
    // open paths aren't extended
    let open = Path::new(vec![Pt::new(10.0, 10.0), Pt::new(60.0, 10.0)], false);
    let (len, _) = burned(&doc_with(base, vec![open]));
    assert!((len - 50.0).abs() < 0.01, "burned {len}");
}

#[test]
fn perforation_dashes_the_line() {
    let layer = Layer { perforate: true, perf_cut: 2.0, perf_skip: 1.0, overcut: 5.0, ..Default::default() };
    // 30 mm open line → 10 dashes of 2 mm
    let line = Path::new(vec![Pt::new(10.0, 10.0), Pt::new(40.0, 10.0)], false);
    let (len, runs) = burned(&doc_with(layer.clone(), vec![line]));
    assert!((len - 20.0).abs() < 0.01, "burned {len}");
    assert_eq!(runs, 10);
    // 31 mm: the 11th dash is cut short at the end
    let line = Path::new(vec![Pt::new(10.0, 10.0), Pt::new(41.0, 10.0)], false);
    let (len, runs) = burned(&doc_with(layer.clone(), vec![line]));
    assert!((len - 21.0).abs() < 0.01, "burned {len}");
    assert_eq!(runs, 11);
    // closed square: 400 mm → 133 full periods + 1 mm, overcut ignored
    let (len, _) = burned(&doc_with(layer, vec![square("o", 50.0, 50.0, 100.0)]));
    assert!((len - (133.0 * 2.0 + 1.0)).abs() < 0.01, "burned {len}");
}

#[test]
fn offset_fill_traces_inward_rings() {
    use pilight_core::plan::offset_rings;
    // 20 mm square, 1 mm interval → rings at 0.5, 1.5 … 9.5 mm in: 10 squares, sides 19, 17 … 1
    let rings = offset_rings(&[square("o", 0.0, 0.0, 20.0)], 1.0);
    assert_eq!(rings.len(), 10);
    let layer = Layer { mode: LayerMode::Fill, offset_fill: true, interval: 1.0, ..Default::default() };
    let (len, _) = burned(&doc_with(layer.clone(), vec![square("o", 50.0, 50.0, 20.0)]));
    assert!((len - 400.0).abs() < 0.5, "burned {len}");
    // the same area as scan-line filling at the same interval
    let (scan, _) = burned(&doc_with(Layer { offset_fill: false, ..layer }, vec![square("o", 50.0, 50.0, 20.0)]));
    assert!((scan - len).abs() < 2.0, "scan {scan} offset {len}");
}

#[test]
fn offset_fill_can_start_from_the_middle() {
    let run = |offset_from_inside| {
        let layer = Layer { mode: LayerMode::Fill, offset_fill: true, offset_from_inside, interval: 1.0, ..Default::default() };
        let out = generate(&doc_with(layer, vec![square("o", 50.0, 50.0, 20.0)]), &machine::presets().remove(0), &ImageStore::new()).unwrap();
        // how far each burn is from the square's middle: its ring
        out.preview.iter().filter(|s| s[4] > 0.0).map(|s| (s[0] - 60.0).abs().max((s[1] - 60.0).abs())).collect::<Vec<_>>()
    };
    let (out_in, in_out) = (run(false), run(true));
    assert!(out_in.windows(2).all(|w| w[1] <= w[0] + 0.01) && out_in[0] > 9.0, "{out_in:?}");
    assert!(in_out.windows(2).all(|w| w[1] >= w[0] - 0.01) && in_out[0] < 1.0, "{in_out:?}");
    assert_eq!(out_in.len(), in_out.len(), "the same rings");
}

#[test]
fn offset_fill_stays_inside_and_around_holes() {
    // 40 mm frame with a 20 mm hole: burns only in the 10 mm band
    let outer = square("o", 100.0, 100.0, 40.0);
    let hole = square("h", 110.0, 110.0, 20.0);
    let layer = Layer { mode: LayerMode::Fill, offset_fill: true, interval: 0.5, ..Default::default() };
    let out = generate(&doc_with(layer, vec![outer, hole]), &machine::presets().remove(0), &ImageStore::new()).unwrap();
    let mut n = 0;
    for s in out.preview.iter().filter(|s| s[4] > 0.0) {
        for (x, y) in [(s[0] as f64, s[1] as f64), (s[2] as f64, s[3] as f64)] {
            // at least half an interval inside the frame and clear of the hole (corners round off)
            let in_outer = x >= 100.25 - 0.01 && x <= 139.75 + 0.01 && y >= 100.25 - 0.01 && y <= 139.75 + 0.01;
            let (hx, hy) = ((110.0 - x).max(x - 130.0).max(0.0), (110.0 - y).max(y - 130.0).max(0.0));
            let from_hole = hx.hypot(hy);
            assert!(in_outer && from_hole >= 0.25 - 0.01, "burn at ({x}, {y}), {from_hole} from the hole");
            n += 1;
        }
    }
    assert!(n > 100);
}

#[test]
fn distance_field_measures_to_the_edge() {
    use pilight_core::geom::BBox;
    use pilight_core::plan::DistField;
    let sq = vec![Pt::new(0.0, 0.0), Pt::new(20.0, 0.0), Pt::new(20.0, 20.0), Pt::new(0.0, 20.0)];
    let hole = vec![Pt::new(14.0, 14.0), Pt::new(18.0, 14.0), Pt::new(18.0, 18.0), Pt::new(14.0, 18.0)];
    let bb = BBox { min_x: 0.0, min_y: 0.0, max_x: 20.0, max_y: 20.0 };
    let f = DistField::new(&[sq, hole], &bb, 0.1);
    for (x, y, want) in [(10.0, 10.0, 4.0 * 2.0f64.sqrt()), (1.0, 5.0, 1.0), (5.0, 0.35, 0.35), (12.0, 16.0, 2.0), (6.0, 6.0, 6.0)] {
        let d = f.dist(x, y);
        assert!((d - want).abs() < 0.12, "({x},{y}): {d} want {want}");
    }
    assert!(f.dist(16.0, 16.0) < 1e-9, "inside the hole is outside the fill");
}

#[test]
fn ramp_grades_power_from_the_edges() {
    let layer = Layer {
        mode: LayerMode::Fill,
        interval: 0.5,
        power_max: 80.0,
        ramp: true,
        ramp_length: 2.0,
        ramp_min: 10.0,
        bidir: false,
        overscan: 0.0,
        ..Default::default()
    };
    let out = generate(&doc_with(layer, vec![square("o", 50.0, 50.0, 20.0)]), &machine::presets().remove(0), &ImageStore::new()).unwrap();
    // the scan line through the middle (y = 60.25): power by x
    let row: Vec<_> = out.preview.iter().filter(|s| s[4] > 0.0 && (s[1] - 60.25).abs() < 1e-3 && (s[3] - 60.25).abs() < 1e-3).collect();
    assert!(!row.is_empty());
    let at = |x: f32| row.iter().find(|s| s[0].min(s[2]) <= x && x <= s[0].max(s[2])).map(|s| s[4]).unwrap();
    assert!(at(50.05) < 0.16, "edge {}", at(50.05));
    assert!((at(51.0) - 0.45).abs() < 0.06, "1 mm in {}", at(51.0));
    assert!((at(60.0) - 0.8).abs() < 1e-6, "middle {}", at(60.0));
    assert!(at(69.95) < 0.16, "far edge {}", at(69.95));
    // rises then falls, never above full power
    assert!(row.iter().all(|s| s[4] <= 0.8 + 1e-6));
}

#[test]
fn fill_then_outline() {
    let layer = Layer {
        mode: LayerMode::Fill,
        interval: 1.0,
        power_max: 80.0,
        outline: true,
        outline_speed: 20.0,
        outline_power: 40.0,
        tabs: true, // ignored for the outline pass
        ..Default::default()
    };
    let doc = doc_with(layer.clone(), vec![square("o", 50.0, 50.0, 20.0)]);
    let out = generate(&doc, &machine::presets().remove(0), &ImageStore::new()).unwrap();
    let burns: Vec<_> = out.preview.iter().filter(|s| s[4] > 0.0).collect();
    let len = |p: f32| burns.iter().filter(|s| (s[4] - p).abs() < 1e-6).map(|s| ((s[2] - s[0]) as f64).hypot((s[3] - s[1]) as f64)).sum::<f64>();
    assert!((len(0.8) - 400.0).abs() < 0.5, "fill {}", len(0.8));
    assert!((len(0.4) - 80.0).abs() < 1e-6, "outline {}", len(0.4));
    // every outline move comes after the last fill move
    let last_fill = burns.iter().rposition(|s| (s[4] - 0.8).abs() < 1e-6).unwrap();
    let first_line = burns.iter().position(|s| (s[4] - 0.4).abs() < 1e-6).unwrap();
    assert!(first_line > last_fill);
    // the outline runs at its own speed: 1200 mm/min in the G-code
    assert!(out.gcode.contains("F1200"));
    // off → no outline
    let (plain, _) = burned(&doc_with(Layer { outline: false, ..layer }, vec![square("o", 50.0, 50.0, 20.0)]));
    assert!((plain - 400.0).abs() < 0.5);
}

/// Burning runs from the preview: (start, end, length).
fn runs_of(doc: &Doc) -> Vec<((f64, f64), (f64, f64), f64)> {
    let out = generate(doc, &machine::presets().remove(0), &ImageStore::new()).unwrap();
    let mut runs = Vec::new();
    let mut cur: Option<((f64, f64), (f64, f64), f64)> = None;
    for s in &out.preview {
        let (a, b) = ((s[0] as f64, s[1] as f64), (s[2] as f64, s[3] as f64));
        if s[4] > 0.0 {
            let l = (b.0 - a.0).hypot(b.1 - a.1);
            cur = Some(match cur {
                Some((st, _, len)) => (st, b, len + l),
                None => (a, b, l),
            });
        } else if let Some(r) = cur.take() {
            runs.push(r);
        }
    }
    runs.extend(cur);
    runs
}

#[test]
fn lead_in_comes_from_the_waste_side() {
    let layer = Layer { lead_in: 3.0, lead_out: true, ..Default::default() };
    let outer = square("o", 50.0, 50.0, 100.0);
    let hole = square("h", 80.0, 80.0, 40.0);
    let runs = runs_of(&doc_with(layer.clone(), vec![outer.clone(), hole.clone()]));
    assert_eq!(runs.len(), 2);
    let inside = |p: (f64, f64), x0: f64, x1: f64| p.0 > x0 && p.0 < x1 && p.1 > x0 && p.1 < x1;
    // the hole is cut first (inner before outer); its lead starts and ends inside the hole
    let (hs, he, hl) = runs[0];
    assert!(inside(hs, 80.5, 119.5) && inside(he, 80.5, 119.5), "hole lead {hs:?} → {he:?}");
    assert!((hl - (160.0 + 6.0)).abs() < 1e-3, "hole length {hl}");
    // the outline's lead starts and ends outside the part
    let (os, oe, ol) = runs[1];
    assert!(!inside(os, 49.5, 150.5) && !inside(oe, 49.5, 150.5), "outer lead {os:?} → {oe:?}");
    assert!((ol - (400.0 + 6.0)).abs() < 1e-3, "outer length {ol}");
    // lead-out off: only the way in is added
    let runs = runs_of(&doc_with(Layer { lead_out: false, ..layer.clone() }, vec![outer.clone()]));
    assert!((runs[0].2 - 403.0).abs() < 1e-3);
    // with overcut, the lead-out leaves from where the overcut ends
    let runs = runs_of(&doc_with(Layer { overcut: 5.0, ..layer.clone() }, vec![outer.clone()]));
    assert!((runs[0].2 - 411.0).abs() < 1e-3, "{}", runs[0].2);
    assert!(!inside(runs[0].1, 49.5, 150.5), "leaves into the waste: {:?}", runs[0].1);
    // off by default, and never on open paths
    let open = Path::new(vec![Pt::new(10.0, 10.0), Pt::new(60.0, 10.0)], false);
    let runs = runs_of(&doc_with(layer, vec![open]));
    assert!((runs[0].2 - 50.0).abs() < 1e-3);
}

#[test]
fn fill_angle_turns_each_pass() {
    // two passes over a square: the second at 90° scans in columns instead of rows
    let layer = Layer { mode: LayerMode::Fill, interval: 1.0, passes: 2, angle_step: 90.0, bidir: false, overscan: 0.0, ..Default::default() };
    let out = generate(&doc_with(layer.clone(), vec![square("o", 50.0, 50.0, 20.0)]), &machine::presets().remove(0), &ImageStore::new()).unwrap();
    let burns: Vec<_> = out.preview.iter().filter(|s| s[4] > 0.0).collect();
    let horiz = burns.iter().filter(|s| (s[1] - s[3]).abs() < 1e-4).count();
    let vert = burns.iter().filter(|s| (s[0] - s[2]).abs() < 1e-4).count();
    assert_eq!((horiz, vert), (20, 20), "rows then columns");
    // without the step both passes run the same way
    let same = generate(&doc_with(Layer { angle_step: 0.0, ..layer }, vec![square("o", 50.0, 50.0, 20.0)]), &machine::presets().remove(0), &ImageStore::new()).unwrap();
    assert!(same.preview.iter().filter(|s| s[4] > 0.0).all(|s| (s[1] - s[3]).abs() < 1e-4));
}

#[test]
fn filling_shapes_individually_saves_travel() {
    use pilight_core::plan::fill_groups;
    let shapes = vec![square("a", 10.0, 50.0, 20.0), square("b", 200.0, 50.0, 20.0), square("c", 370.0, 50.0, 20.0)];
    let base = Layer { mode: LayerMode::Fill, interval: 0.5, overscan: 2.0, ..Default::default() };
    let m = machine::presets().remove(0);
    let together = generate(&doc_with(base.clone(), shapes.clone()), &m, &ImageStore::new()).unwrap().stats;
    let apart = generate(&doc_with(Layer { fill_individually: true, ..base }, shapes.clone()), &m, &ImageStore::new()).unwrap().stats;
    eprintln!("together: {:.0} s, {:.0} mm travel · individually: {:.0} s, {:.0} mm travel", together.time_s, together.travel_mm, apart.time_s, apart.travel_mm);
    assert!((together.cut_mm - apart.cut_mm).abs() < 1e-6, "same burn: {} vs {}", together.cut_mm, apart.cut_mm);
    assert!(apart.travel_mm < together.travel_mm * 0.2, "travel {} vs {}", apart.travel_mm, together.travel_mm);
    assert!(apart.time_s < together.time_s * 0.6, "time {} vs {}", apart.time_s, together.time_s);
    // outlines keep their holes; separate shapes split
    let ring = vec![square("o", 0.0, 0.0, 30.0), square("h", 10.0, 10.0, 10.0), square("x", 100.0, 0.0, 10.0)];
    let g = fill_groups(&ring);
    assert_eq!(g.len(), 2);
    assert!(g.iter().any(|(ps, _)| ps.len() == 2));
}

#[test]
fn individual_fill_keeps_holes_empty() {
    let ring = vec![square("o", 50.0, 50.0, 30.0), square("h", 60.0, 60.0, 10.0)];
    let layer = Layer { mode: LayerMode::Fill, interval: 0.5, fill_individually: true, ..Default::default() };
    let (len, _) = burned(&doc_with(layer, ring));
    // 900 − 100 mm² at 0.5 mm spacing
    assert!((len * 0.5 - 800.0).abs() < 10.0, "burned area {}", len * 0.5);
}

/// The first burned loop's points, in order, from a job whose head starts at the bed center.
fn first_loop(layer: Layer, path: Path) -> Vec<(f64, f64)> {
    let mut m = machine::presets().remove(0);
    m.origin = pilight_core::machine::Origin::Center; // the head starts in the middle of the bed
    let out = generate(&doc_with(layer, vec![path]), &m, &ImageStore::new()).unwrap();
    let burns: Vec<_> = out.preview.iter().filter(|s| s[4] > 0.0).collect();
    let mut pts = vec![(burns[0][0] as f64, burns[0][1] as f64)];
    pts.extend(burns.iter().map(|s| (s[2] as f64, s[3] as f64)));
    pts
}

#[test]
fn cuts_start_at_corners_when_asked() {
    // a 200 mm square round the bed center, its top edge split into many points;
    // the nearest point to the head is the middle of that edge, not a corner
    let mut pts = vec![Pt::new(100.0, 100.0)];
    for k in 1..20 {
        pts.push(Pt::new(100.0 + k as f64 * 10.0, 100.0));
    }
    pts.extend([Pt::new(300.0, 100.0), Pt::new(300.0, 300.0), Pt::new(100.0, 300.0)]);
    let sq = Path::new(pts, true);
    let is_corner = |p: (f64, f64)| (p.0 - 100.0).abs().min((p.0 - 300.0).abs()) < 1e-3 && (p.1 - 100.0).abs().min((p.1 - 300.0).abs()) < 1e-3;
    let plain = first_loop(Layer::default(), sq.clone());
    assert!(!is_corner(plain[0]), "nearest point is mid-edge: {:?}", plain[0]);
    let cornered = first_loop(Layer { start_at_corners: true, ..Default::default() }, sq);
    assert!(is_corner(cornered[0]), "starts at a corner: {:?}", cornered[0]);
}

#[test]
fn cut_direction_is_honoured() {
    use pilight_core::model::CutDirection;
    // drawn counterclockwise on screen (y down)
    let sq = Path::new(vec![Pt::new(100.0, 100.0), Pt::new(100.0, 300.0), Pt::new(300.0, 300.0), Pt::new(300.0, 100.0)], true);
    let area = |p: &[(f64, f64)]| (0..p.len() - 1).map(|i| p[i].0 * p[i + 1].1 - p[i + 1].0 * p[i].1).sum::<f64>();
    let cw = first_loop(Layer { cut_direction: CutDirection::Clockwise, ..Default::default() }, sq.clone());
    let ccw = first_loop(Layer { cut_direction: CutDirection::Anticlockwise, ..Default::default() }, sq);
    assert!(area(&cw) > 0.0, "clockwise on screen");
    assert!(area(&ccw) < 0.0, "counterclockwise on screen");
}

#[test]
fn overscan_is_the_layers_unless_the_laser_sets_a_minimum() {
    // no Auto since 2026-12-02: a GRBL laser uses the layer's value (old files' overscan_auto is ignored)
    let mut m = machine::presets().remove(0);
    m.accel = 1000.0;
    let layer = Layer { mode: LayerMode::Fill, speed: 100.0, interval: 1.0, overscan: 3.0, overscan_auto: true, bidir: false, ..Default::default() };
    let run_out_start = |m: &machine::Machine, layer: Layer| {
        let d = doc_with(layer, vec![square("o", 50.0, 50.0, 20.0)]);
        let out = generate(&d, m, &ImageStore::new()).unwrap();
        out.preview.iter().filter(|s| s[4] >= 0.0).map(|s| s[0].min(s[2]) as f64).fold(f64::INFINITY, f64::min)
    };
    assert!((run_out_start(&m, layer.clone()) - 47.0).abs() < 1e-3);
    // an xTool P3 raises it to the manufacturer's run-up (8.798 mm at 300 mm/s), never lowers it
    let mut p3 = m.clone();
    p3.controller = serde_json::from_value(serde_json::json!("xtool")).unwrap();
    p3.family = "xtool-v2".into();
    p3.options.insert("rasterRules".into(), "pSeries".into());
    let fast = Layer { speed: 300.0, ..layer.clone() };
    assert!((run_out_start(&p3, fast.clone()) - (50.0 - 8.798)).abs() < 1e-2);
    let long = Layer { overscan: 12.0, ..fast };
    assert!((run_out_start(&p3, long) - 38.0).abs() < 1e-3);
    assert_eq!(pilight_core::plan::min_overscan(&m, 300.0), None);
}

#[test]
fn tool_layers_are_never_burned() {
    let line = doc_with(Layer::default(), vec![square("a", 10.0, 10.0, 20.0)]);
    assert!(burned(&line).0 > 70.0);
    let tool = doc_with(Layer { mode: LayerMode::Tool, ..Default::default() }, vec![square("a", 10.0, 10.0, 20.0)]);
    assert_eq!(burned(&tool), (0.0, 0));
    let out = generate(&tool, &machine::presets().remove(0), &ImageStore::new()).unwrap();
    assert!(out.hull.is_empty(), "the job's outline leaves tool layers out (Frame adds them, actions/laser.ts)");
}
