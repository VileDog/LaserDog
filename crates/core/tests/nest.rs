//! Nesting: parts land on the sheet, keep their gap, never overlap, and use
//! concave space (true-shape, not bounding boxes).

use pilight_core::model::{Path, Pt};
use pilight_core::nest::{improve, nest, NestOptions, PackStyle, Placement};

fn rect(x: f64, y: f64, w: f64, h: f64) -> Vec<Path> {
    vec![Path::new(vec![Pt::new(x, y), Pt::new(x + w, y), Pt::new(x + w, y + h), Pt::new(x, y + h)], true)]
}

fn apply(part: &[Path], p: &Placement) -> Vec<Pt> {
    let pts: Vec<Pt> = part.iter().flat_map(|q| q.pts.iter().copied()).collect();
    let (x0, x1) = pts.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |a, q| (a.0.min(q.x), a.1.max(q.x)));
    let (y0, y1) = pts.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |a, q| (a.0.min(q.y), a.1.max(q.y)));
    let (cx, cy) = ((x0 + x1) / 2.0, (y0 + y1) / 2.0);
    let (s, c) = p.rotation.to_radians().sin_cos();
    pts.iter()
        .map(|q| {
            let (x, y) = (q.x - cx, q.y - cy);
            Pt::new(cx + x * c - y * s + p.dx, cy + x * s + y * c + p.dy)
        })
        .collect()
}

fn bbox(pts: &[Pt]) -> (f64, f64, f64, f64) {
    pts.iter().fold((f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY), |b, q| (b.0.min(q.x), b.1.min(q.y), b.2.max(q.x), b.3.max(q.y)))
}

/// Gap between two axis-aligned boxes (negative = overlap).
fn gap(a: (f64, f64, f64, f64), b: (f64, f64, f64, f64)) -> f64 {
    let dx = (b.0 - a.2).max(a.0 - b.2);
    let dy = (b.1 - a.3).max(a.1 - b.3);
    dx.max(dy)
}

/// The box round everything placed.
fn whole(parts: &[Vec<Path>], r: &[Option<Placement>]) -> (f64, f64) {
    let b = bbox(&r.iter().zip(parts).filter_map(|(p, part)| p.map(|p| apply(part, &p))).flatten().collect::<Vec<_>>());
    (b.2 - b.0, b.3 - b.1)
}

fn turned(part: &[Path], deg: f64) -> Vec<Path> {
    let pts = apply(part, &Placement { rotation: deg, dx: 0.0, dy: 0.0 });
    vec![Path::new(pts, true)]
}

const STYLES: [PackStyle; 3] = [PackStyle::Keep, PackStyle::Right, PackStyle::Any];

#[test]
fn squares_make_a_block_with_gaps() {
    let parts: Vec<Vec<Path>> = (0..9).map(|i| rect(i as f64 * 7.0, 300.0, 50.0, 50.0)).collect();
    for style in STYLES {
        let r = nest(&parts, &NestOptions { style, ..Default::default() });
        let placed: Vec<_> = r.iter().zip(&parts).map(|(p, part)| bbox(&apply(part, &p.unwrap()))).collect();
        let (w, h) = whole(&parts, &r);
        assert!((w - 154.0).abs() < 1e-3 && (h - 154.0).abs() < 1e-3, "3 × 3, 2 mm apart: {w} × {h}");
        assert!(r.iter().all(|p| p.unwrap().rotation == 0.0), "no turning for nothing");
        for i in 0..9 {
            for j in i + 1..9 {
                assert!(gap(placed[i], placed[j]) >= 2.0 - 1e-6, "gap {} between {i} and {j}", gap(placed[i], placed[j]));
            }
        }
    }
}

#[test]
fn each_style_turns_only_as_it_may() {
    // long strips, some lying, some standing: lined up they make a block, as they are they can't
    let parts: Vec<Vec<Path>> = (0..6).map(|i| if i % 2 == 0 { rect(0.0, 0.0, 120.0, 20.0) } else { rect(0.0, 0.0, 20.0, 120.0) }).collect();
    let run = |style| nest(&parts, &NestOptions { style, ..Default::default() });
    let area = |r: &[Option<Placement>]| { let (w, h) = whole(&parts, r); w * h };
    let (keep, right, any) = (run(PackStyle::Keep), run(PackStyle::Right), run(PackStyle::Any));
    assert!(keep.iter().all(|p| p.unwrap().rotation == 0.0));
    assert!(right.iter().all(|p| p.unwrap().rotation % 90.0 == 0.0) && right.iter().any(|p| p.unwrap().rotation != 0.0));
    assert!(area(&right) < 124.0 * 136.0, "lined up: {}", area(&right));
    assert!(area(&keep) > area(&right) * 1.02 && area(&any) <= area(&right) * 1.01, "{} {} {}", area(&keep), area(&right), area(&any));
}

#[test]
fn any_angle_straightens_tilted_parts() {
    let parts: Vec<Vec<Path>> = (0..6).map(|i| turned(&rect(0.0, 0.0, 80.0, 25.0), 11.0 + 23.0 * i as f64)).collect();
    let run = |style| { let r = nest(&parts, &NestOptions { style, ..Default::default() }); assert!(r.iter().all(|p| p.is_some())); whole(&parts, &r) };
    let (any, right) = (run(PackStyle::Any), run(PackStyle::Right));
    let bare = 82.0 * 27.0 * 6.0;
    assert!((any.0 + 2.0) * (any.1 + 2.0) < bare * 1.05, "tight: {any:?}");
    assert!(any.0 * any.1 < right.0 * right.1 * 0.8, "{any:?} {right:?}");
}

#[test]
fn small_part_tucks_into_a_notch() {
    // a U: 100 × 100 with a 60 × 80 notch open at the top
    let u = vec![Path::new(
        vec![Pt::new(0.0, 0.0), Pt::new(20.0, 0.0), Pt::new(20.0, 80.0), Pt::new(80.0, 80.0), Pt::new(80.0, 0.0), Pt::new(100.0, 0.0), Pt::new(100.0, 100.0), Pt::new(0.0, 100.0)],
        true,
    )];
    let parts = vec![u, rect(500.0, 500.0, 40.0, 60.0)];
    for style in STYLES {
        let r = nest(&parts, &NestOptions { style, ..Default::default() });
        let (w, h) = whole(&parts, &r);
        assert!(w < 100.1 && h < 100.1, "the small part goes in the notch: {w} × {h}");
    }
}

#[test]
fn holes_are_not_used() {
    // a frame with a big hole, and a part that would only fit in the hole
    let frame = vec![
        Path::new(vec![Pt::new(0.0, 0.0), Pt::new(100.0, 0.0), Pt::new(100.0, 100.0), Pt::new(0.0, 100.0)], true),
        Path::new(vec![Pt::new(10.0, 10.0), Pt::new(90.0, 10.0), Pt::new(90.0, 90.0), Pt::new(10.0, 90.0)], true),
    ];
    let parts = vec![frame, rect(0.0, 0.0, 50.0, 50.0)];
    let r = nest(&parts, &NestOptions { area_w: 102.0, area_h: 102.0, ..Default::default() });
    assert!(r[0].is_some());
    assert!(r[1].is_none(), "the hole's center drops out when cut — nothing is nested there");
}

#[test]
fn parts_fill_the_work_area_and_no_more() {
    // as big as the work area
    for (w, h) in (0..60).map(|i| (10.0 + i as f64 * 17.137, 8.0 + i as f64 * 9.911)) {
        assert!(nest(&[rect(5.0, 5.0, w, h)], &NestOptions { area_w: w, area_h: h, ..Default::default() })[0].is_some(), "{w} × {h}");
    }
    // too many: what's placed stays inside, the rest is left over
    let parts: Vec<Vec<Path>> = (0..16).map(|_| rect(0.0, 0.0, 50.0, 50.0)).collect();
    let r = nest(&parts, &NestOptions { area_w: 200.0, area_h: 200.0, ..Default::default() });
    let (w, h) = whole(&parts, &r);
    assert_eq!(r.iter().filter(|p| p.is_some()).count(), 9);
    assert!(w <= 200.0 && h <= 200.0);
    // too long unless it's turned
    let long = [rect(0.0, 0.0, 180.0, 20.0)];
    let o = NestOptions { area_w: 50.0, area_h: 200.0, ..Default::default() };
    assert!(nest(&long, &NestOptions { style: PackStyle::Keep, ..o.clone() })[0].is_none());
    assert!(nest(&long, &NestOptions { style: PackStyle::Right, ..o.clone() })[0].is_some() && nest(&long, &o)[0].is_some());
}

#[test]
fn many_irregular_parts_are_quick_enough() {
    // 60 wobbly blobs on a big bed, any angle
    let parts: Vec<Vec<Path>> = (0..60)
        .map(|i| {
            let r = 12.0 + (i % 7) as f64 * 3.0;
            vec![Path::new(
                (0..90)
                    .map(|k| {
                        let t = k as f64 / 90.0 * std::f64::consts::TAU;
                        let rr = r * (1.0 + 0.3 * (3.0 * t + i as f64).sin());
                        Pt::new(rr * t.cos() * 1.6, rr * t.sin())
                    })
                    .collect(),
                true,
            )]
        })
        .collect();
    let mut last = f64::INFINITY;
    for style in STYLES {
        let t = std::time::Instant::now();
        let o = NestOptions { area_w: 915.0, area_h: 458.0, style, ..Default::default() };
        let r = nest(&parts, &o);
        let ms = t.elapsed().as_millis();
        let (w, h) = whole(&parts, &r);
        eprintln!("{style:?}: {w:.0} × {h:.0} = {:.0} mm² in {ms} ms", w * h);
        assert!(r.iter().all(|p| p.is_some()));
        assert!(w * h <= last * 1.02, "more freedom is never worse");
        last = w * h;
        assert_eq!(nest(&parts, &o), r, "the same every time");
    }
}

/// The least distance between two outlines (they mustn't cross).
fn distance(a: &[Pt], b: &[Pt]) -> f64 {
    let to_side = |p: Pt, a: Pt, b: Pt| {
        let (dx, dy) = (b.x - a.x, b.y - a.y);
        let t = (((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
        (p.x - a.x - t * dx).hypot(p.y - a.y - t * dy)
    };
    let one = |a: &[Pt], b: &[Pt]| a.iter().flat_map(|&p| (0..b.len()).map(move |i| (p, i))).map(|(p, i)| to_side(p, b[i], b[(i + 1) % b.len()])).fold(f64::INFINITY, f64::min);
    one(a, b).min(one(b, a))
}

fn holds(poly: &[Pt], p: Pt) -> bool {
    let n = poly.len();
    (0..n).filter(|&i| { let (a, b) = (poly[i], poly[(i + 1) % n]); (a.y > p.y) != (b.y > p.y) && p.x < a.x + (p.y - a.y) * (b.x - a.x) / (b.y - a.y) }).count() % 2 == 1
}

#[test]
fn the_margin_is_exactly_the_gap_and_none_is_touching() {
    // stars, blobs and triangles
    let parts: Vec<Vec<Path>> = (0..14).map(|i| {
        let (n, r) = ([10, 60, 3][i % 3], 15.0 + 4.0 * (i % 5) as f64);
        vec![Path::new((0..n).map(|k| {
            let t = k as f64 / n as f64 * std::f64::consts::TAU + i as f64;
            let rr = match i % 3 { 0 if k % 2 == 1 => r * 0.45, 1 => r * (1.0 + 0.25 * (3.0 * t).cos()), _ => r };
            Pt::new(rr * t.cos(), rr * t.sin())
        }).collect(), true)]
    }).collect();
    for margin in [0.0, 0.3, 5.0] {
        for style in STYLES {
            let r = nest(&parts, &NestOptions { margin, style, ..Default::default() });
            let placed: Vec<Vec<Pt>> = r.iter().zip(&parts).map(|(p, part)| apply(part, &p.unwrap())).collect();
            let edge = bbox(&placed.concat());
            for i in 0..placed.len() {
                let mut near = f64::INFINITY;
                for j in (0..placed.len()).filter(|&j| j != i) {
                    let d = distance(&placed[i], &placed[j]);
                    assert!(d >= margin - 1e-6, "{margin} mm, {style:?}: {i} and {j} are {d} apart");
                    assert!(!holds(&placed[j], placed[i][0]), "{i} lies in {j}");
                    near = near.min(d);
                }
                let b = bbox(&placed[i]);
                let at_edge = (b.0 - edge.0).min(b.1 - edge.1) < 1e-3;
                assert!(near < margin + 1e-3 || at_edge, "{margin} mm, {style:?}: {i} is {near} from the nearest");
            }
        }
    }
}

#[test]
fn touching_parts_fill_the_work_area_completely() {
    let parts: Vec<Vec<Path>> = (0..16).map(|i| rect(i as f64, 0.0, 50.0, 50.0)).collect();
    for style in STYLES {
        let r = nest(&parts, &NestOptions { area_w: 200.0, area_h: 200.0, margin: 0.0, style, ..Default::default() });
        assert!(r.iter().all(|p| p.is_some()), "{style:?}: {}", r.iter().flatten().count());
        let (w, h) = whole(&parts, &r);
        assert!((w - 200.0).abs() < 1e-3 && (h - 200.0).abs() < 1e-3, "{w} × {h}");
    }
}

/// The least distance between two outlines (0 if they cross).
fn apart(a: &[Pt], b: &[Pt]) -> f64 {
    let side = |p: Pt, q: Pt, r: Pt| (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    let to = |p: Pt, a: Pt, b: Pt| {
        let (dx, dy) = (b.x - a.x, b.y - a.y);
        let t = (((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy).max(1e-12)).clamp(0.0, 1.0);
        p.dist(Pt::new(a.x + dx * t, a.y + dy * t))
    };
    let mut least = f64::INFINITY;
    for i in 0..a.len() {
        let (p, q) = (a[i], a[(i + 1) % a.len()]);
        for j in 0..b.len() {
            let (r, s) = (b[j], b[(j + 1) % b.len()]);
            if side(p, q, r) * side(p, q, s) < 0.0 && side(r, s, p) * side(r, s, q) < 0.0 { return 0.0 }
            least = least.min(to(p, r, s)).min(to(q, r, s)).min(to(r, p, q)).min(to(s, p, q));
        }
    }
    least
}

#[test]
fn improving_only_gives_better_layouts_that_keep_the_rules() {
    let star = |r: f64| vec![Path::new((0..10).map(|k| { let (r, a) = (if k % 2 == 0 { r } else { r * 0.4 }, k as f64 * 0.62832); Pt::new(r * a.sin(), r * a.cos()) }).collect(), true)];
    let hook = |s: f64| vec![Path::new([(0.0, 0.0), (10.0, 0.0), (10.0, 50.0), (40.0, 50.0), (40.0, 60.0), (0.0, 60.0)].map(|(x, y)| Pt::new(x * s, y * s)).to_vec(), true)];
    let parts: Vec<_> = (0..16).map(|i| if i % 2 == 0 { star(18.0 + i as f64) } else { hook(0.6 + i as f64 * 0.04) }).collect();
    // with room for them all, and without
    for (style, area) in [(PackStyle::Any, 400.0), (PackStyle::Right, 400.0), (PackStyle::Keep, 400.0), (PackStyle::Any, 110.0)] {
        let o = NestOptions { area_w: area, area_h: area, margin: 1.5, style, ..Default::default() };
        let worth = |r: &[Option<Placement>]| { let (w, h) = whole(&parts, r); (r.iter().flatten().count(), w * h) };
        let first = worth(&nest(&parts, &o));
        let found = std::sync::Mutex::new(Vec::new());
        let t = std::time::Instant::now();
        // until it has one, however slow the computer is
        let told = std::sync::OnceLock::new();
        let go = || {
            let on = t.elapsed().as_secs_f64() < if found.lock().unwrap().is_empty() { 90.0 } else { 2.0 };
            if !on { told.get_or_init(std::time::Instant::now); }
            on
        };
        improve(&parts, &o, None, go, |r| found.lock().unwrap().push(r));
        assert!(told.get().is_some_and(|t| t.elapsed().as_secs_f64() < 6.0), "it stops when told to");
        let found = found.into_inner().unwrap();
        assert!(!found.is_empty(), "{style:?} {area}: nothing better than {first:?}");
        for r in &found {
            let (w, h) = whole(&parts, r);
            assert!(w <= area + 1e-2 && h <= area + 1e-2, "{w} × {h} in {area}");
            let at: Vec<Vec<Pt>> = r.iter().zip(&parts).filter_map(|(p, part)| p.map(|p| apply(part, &p))).collect();
            for i in 0..at.len() {
                for j in i + 1..at.len() {
                    assert!(apart(&at[i], &at[j]) >= 1.5 - 1e-4, "{style:?}: {} apart", apart(&at[i], &at[j]));
                }
            }
            for p in r.iter().flatten() {
                assert!(match style { PackStyle::Keep => p.rotation == 0.0, PackStyle::Right => p.rotation % 90.0 == 0.0, _ => true });
            }
        }
        let last = worth(found.last().unwrap());
        assert!(last.0 > first.0 || (last.0 == first.0 && last.1 < first.1 * 1.0), "{style:?}: {first:?} to {last:?}");
    }
}

#[test]
fn improving_goes_on_from_a_layout() {
    let parts: Vec<_> = (0..14).map(|i| vec![Path::new([(0.0, 0.0), (30.0 + i as f64, 4.0), (12.0, 22.0 + i as f64 * 2.0)].map(|(x, y)| Pt::new(x, y)).to_vec(), true)]).collect();
    let o = NestOptions::default();
    let size = |r: &[Option<Placement>]| { let (w, h) = whole(&parts, r); w * h };
    let run = |from: Option<&[Option<Placement>]>| {
        let found = std::sync::Mutex::new(Vec::new());
        let t = std::time::Instant::now();
        // the first run goes on until it has one, however busy the computer is
        let go = || t.elapsed().as_secs_f64() < if from.is_none() && found.lock().unwrap().is_empty() { 60.0 } else { 1.5 };
        improve(&parts, &o, from, go, |r| found.lock().unwrap().push(r));
        found.into_inner().unwrap()
    };
    let first = run(None);
    let best = first.last().unwrap();
    for r in run(Some(best)) {
        assert!(size(&r) < size(best) * 1.01, "never back to the quick one: {} after {}", size(&r), size(best));
    }
}

#[test]
fn improving_copes_with_nothing_to_do() {
    for parts in [vec![], vec![vec![]], vec![rect(0.0, 0.0, 20.0, 20.0)], vec![rect(0.0, 0.0, 900.0, 900.0); 2], vec![rect(0.0, 0.0, 20.0, 20.0), rect(0.0, 0.0, 900.0, 900.0)]] {
        let t = std::time::Instant::now();
        improve(&parts, &NestOptions::default(), None, || t.elapsed().as_secs_f64() < 0.5, |_| {});
    }
}

/// A two-headed arrow, 25 × 15.5 mm.
fn arrow(s: f64) -> Vec<Path> {
    let p = [(0.0, 7.75), (7.5, 0.0), (7.5, 4.6), (17.5, 4.6), (17.5, 0.0), (25.0, 7.75), (17.5, 15.5), (17.5, 10.9), (7.5, 10.9), (7.5, 15.5)];
    vec![Path::new(p.iter().map(|p| Pt::new(p.0 * s, p.1 * s)).collect(), true)]
}

#[test]
fn a_page_is_filled_as_long_as_parts_are_left() {
    for (area, margin, least) in [(106.0, 0.1, 36), (108.0, 0.0, 36), (110.0, 0.3, 36), (110.0, 0.5, 36), (108.0, 1.0, 32)] {
        for style in STYLES {
            for fill in [false, true] {
                let parts = vec![arrow(1.0); 70];
                let r = nest(&parts, &NestOptions { area_w: area, area_h: area, margin, style, fill });
                let n = r.iter().flatten().count();
                assert!(n >= least, "{area} mm, {margin} apart, {style:?}: {n} of {least}");
            }
        }
    }
}

#[test]
fn filled_up_pages_keep_the_rules() {
    let parts: Vec<Vec<Path>> = (0..60).map(|i| match i % 3 {
        0 => arrow(0.7 + (i % 5) as f64 * 0.2),
        1 => rect(0.0, 0.0, 6.0 + (i % 7) as f64 * 3.0, 9.0),
        _ => turned(&arrow(0.6), i as f64 * 11.0),
    }).collect();
    for margin in [0.0, 1.5] {
        for style in STYLES {
            for fill in [false, true] {
                let o = NestOptions { area_w: 100.0, area_h: 80.0, margin, style, fill };
                let r = nest(&parts, &o);
                assert_eq!(r, nest(&parts, &o), "the same each time");
                let (w, h) = whole(&parts, &r);
                assert!(w <= 100.0 + 2e-3 && h <= 80.0 + 2e-3, "{w} × {h}");
                let on: Vec<Vec<Pt>> = r.iter().zip(&parts).filter_map(|(p, part)| p.map(|p| apply(part, &p))).collect();
                assert!(on.len() > 5 && on.len() < 60, "{}", on.len());
                for i in 0..on.len() {
                    for j in 0..i {
                        let d = apart(&on[i], &on[j]);
                        assert!(d >= margin - 1e-6 && !holds(&on[j], on[i][0]) && !holds(&on[i], on[j][0]), "{margin}, {style:?}: {i} and {j} are {d} apart");
                    }
                }
            }
        }
    }
}

#[test]
fn a_fuller_page_goes_before_more_parts() {
    // the big one, or four small ones that are less together
    let parts: Vec<_> = (0..4).map(|_| rect(0.0, 0.0, 30.0, 30.0)).chain([rect(0.0, 0.0, 95.0, 95.0)]).collect();
    let run = |fill| nest(&parts, &NestOptions { area_w: 100.0, area_h: 100.0, fill, ..Default::default() });
    assert!(run(true)[4].is_some() && run(true).iter().flatten().count() == 1);
}

#[test]
fn improving_a_full_page_never_empties_it() {
    let parts: Vec<_> = (0..50).map(|i| arrow(if i < 5 { 1.7 } else { 1.0 })).collect();
    let o = NestOptions { area_w: 106.0, area_h: 106.0, margin: 0.5, fill: true, ..Default::default() };
    let used = |r: &[Option<Placement>]| r.iter().enumerate().filter(|(_, p)| p.is_some()).map(|(i, _)| if i < 5 { 2.89 } else { 1.0 }).sum::<f64>();
    let first = nest(&parts, &o);
    let found = std::sync::Mutex::new(vec![first.clone()]);
    let t = std::time::Instant::now();
    improve(&parts, &o, Some(&first), || t.elapsed().as_secs_f64() < 3.0, |r| found.lock().unwrap().push(r));
    let found = found.into_inner().unwrap();
    assert!(found.windows(2).all(|w| used(&w[1]) >= used(&w[0]) - 1e-6));
    for r in &found {
        let (w, h) = whole(&parts, r);
        assert!(w <= 106.002 && h <= 106.002);
        let on: Vec<Vec<Pt>> = r.iter().zip(&parts).filter_map(|(p, part)| p.map(|p| apply(part, &p))).collect();
        assert!((0..on.len()).all(|i| (0..i).all(|j| apart(&on[i], &on[j]) >= 0.5 - 1e-6)));
    }
}
