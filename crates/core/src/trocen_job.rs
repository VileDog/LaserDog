//! Trocen job files (`.ud5`): a planned job as the file LaserCAD saves for an AWC-series controller, taken to the laser
//! on a USB stick. PROTOTYPE, 2026-12-19: never run on a real Trocen.
//!
//! Worked out only by saving our own small drawings with LaserCAD V8.29.6 and comparing the files (the tests hold five
//! of them). No other project's code or notes, and nothing taken apart.
//!
//! The file is a list of commands, every byte XOR 0x7D. A command byte has its top bit set, its parameters are 7 bits a
//! byte, most significant first: lengths in µm and speeds in µm/s in 5 bytes, powers in 2 (16384 = 100 %, written as
//! 16383). It's a relative of Ruida's `.rd` (`crate::ruida_job`) and TopWisdom's `.out` (`crate::topwisdom_job`), and
//! its moves are TopWisdom's.
//!
//! What's known, and what follows from it:
//! - positions count from the job's own corner. Where the laser starts the job is the panel's Origin Mode: where the head
//!   is, the Origin key, or LaserCAD's own place for it (`e8 09`, here the design's place on the work area).
//! - a layer is a run of settings followed by its moves. Every shape of a cut has its bounds in front; rows are one shape.
//! - rows have their own modes, by direction and whether they run both ways, without run-ups: the controller makes them
//!   (its manual shows it), so PiLight plans none (`layer_for_job`).
//! - after the moves come two small pictures of the job for the panel, 208 and 136 dots square, each dot the number of
//!   its layer, and then the layers' settings once more, for the panel to show.
//! - the second laser is off.
//! - refused, because it hasn't been worked out: grayscale, Z, rotary.
//! - the rest of the head is as LaserCAD's default machine has it. Which of it belongs to a model isn't known, nor
//!   whether the older controllers (AWC608, AWC708) read the same file.

use crate::machine::{Machine, Origin};
use crate::plan::Job;
use crate::ruida_job::{parts, um, Box_, Out, Part, Work};
use crate::topwisdom_job::{num, power, tidy, Moves};

const KEY: u8 = 0x7D;
/// `e8 61`, µm/s: the same in every file so far, whatever the layers' speeds.
const IDLE: i64 = 100_000;
/// A dot of the pictures with nothing in it: no layer has this number (`MAX_PARTS`).
const EMPTY: u8 = 0x7F;
const _: () = assert!(crate::ruida_job::MAX_PARTS < EMPTY as usize);

fn bounds(moves: &[(i64, i64, bool)]) -> Box_ {
    moves.iter().fold(Box_::EMPTY, |mut b, v| {
        b.add(v.0, v.1);
        b
    })
}

fn mode(p: &Part) -> u8 {
    match (p.work, p.two_way) {
        (Work::Cut, _) => 0,
        (Work::ScanX, true) => 1,
        (Work::ScanX, false) => 2,
        (Work::ScanY, true) => 3,
        (Work::ScanY, false) => 4,
    }
}

/// Red, green and blue in 5 bits each.
fn color(p: &Part) -> [u8; 3] {
    [0, 8, 16].map(|s| ((p.color >> s) as u8) >> 3)
}

/// `moves` count from the job's corner.
fn layer(o: &mut Out, p: &Part, moves: &Moves, n: u8) {
    let rows = p.work != Work::Cut;
    o.c(&[0xCB, 1, mode(p)]).c(&[0xCB, 2, 0, n]).c(&[0xCB, 1, 0x10]);
    o.c(&[0xCB, 1, 0x12 + p.air as u8]);
    o.c(&[0xC8, 2]).c(&num(p.speed)).c(&[0xC8, 3]).c(&num(0));
    let pw = power(p.power);
    // smallest and largest power, the same: constant, also in corners. Then the second laser: off
    o.c(&[0xC9, 1]).c(&pw).c(&[0xC9, 2]).c(&pw).c(&[0xCD, 0, 0, 0]);
    o.c(&[0xCC, 0x12]).c(&num(0)).c(&[0xCC, 0x13]).c(&num(0));
    let shape = |o: &mut Out, m: &[(i64, i64, bool)]| {
        let b = bounds(m);
        o.xy(&[0xCC, 0x14], b.y0, b.y1).xy(&[0xCC, 0x15], b.x0, b.x1);
        let mut from = None;
        for &(x, y, on) in m {
            o.mv(from, x, y, on);
            from = Some((x, y));
        }
    };
    if rows {
        shape(o, moves);
    } else {
        let mut a = 0;
        for i in 1..=moves.len() {
            if i == moves.len() || !moves[i].2 {
                shape(o, &moves[a..i]);
                a = i;
            }
        }
    }
    o.c(&[0xE8, 0]);
}

/// The job as `n` × `n` dots, as seen standing in front of the laser: as large as fits, in the middle.
fn picture(layers: &[Moves], (w, h): (i64, i64), origin: Origin, n: usize) -> Vec<u8> {
    let mut dots = vec![EMPTY; n * n];
    let max = (n - 1) as f64;
    let scale = n as f64 / w.max(h).max(1) as f64;
    let edge = |size: i64| ((n as f64 - size as f64 * scale) / 2.0).floor();
    let (ex, ey) = (edge(w), edge(h));
    let right = origin == Origin::RearRight;
    let front = matches!(origin, Origin::FrontLeft | Origin::Center);
    let dot = |x: i64, y: i64| {
        let (x, y) = (if right { w - x } else { x }, if front { h - y } else { y });
        ((ex + x as f64 * scale).round().clamp(0.0, max), (ey + y as f64 * scale).round().clamp(0.0, max))
    };
    for (k, moves) in layers.iter().enumerate() {
        let mut from = (0.0, 0.0);
        for &(x, y, on) in moves {
            let to = dot(x, y);
            if on {
                let steps = f64::max((to.0 - from.0).abs(), (to.1 - from.1).abs()).max(1.0);
                for i in 0..=steps as usize {
                    let t = i as f64 / steps;
                    let (x, y) = (from.0 + (to.0 - from.0) * t, from.1 + (to.1 - from.1) * t);
                    dots[y.round() as usize * n + x.round() as usize] = k as u8;
                }
            }
            from = to;
        }
    }
    dots
}

/// What the panel shows of a layer: tenths, in 14 bits.
fn shown(o: &mut Out, p: &Part, n: u8) {
    let two = |v: i64| [(v >> 7) as u8 & 0x7F, v as u8 & 0x7F];
    let pw = two((p.power.clamp(0.0, 1.0) * 1000.0).round() as i64);
    let rows = p.work != Work::Cut;
    o.c(&[0xDD, 0, 0, n]).c(&[0xDD, 7, rows as u8]).c(&[0xDD, 1]).c(&color(p));
    // 18 holds the part of the speed that 14 bits can't
    let speed = p.speed / 100;
    o.c(&[0xDD, 2]).c(&two(speed)).c(&[0xDD, 0x18, (speed >> 14) as u8 & 0x7F]);
    o.c(&[0xDD, 3]).c(&pw).c(&[0xDD, 4]).c(&pw).c(&[0xDD, 5, 0, 0]).c(&[0xDD, 6, 0, 0]);
    // the other lasers, as LaserCAD leaves them: 50 and 40 %, for a controller that has them switched on
    let more: &[u8] = if rows { &[0x13, 0x15] } else { &[0x13, 0x15, 0x23, 0x25] };
    for &code in more {
        o.c(&[0xDD, code]).c(&two(500)).c(&[0xDD, code + 1]).c(&two(400));
    }
    o.c(&[0xDD, 0x17]).c(&two(500)).c(&[0xDD, 0x7F]);
}

/// The `.ud5` file.
pub fn ud5(job: &Job, m: &Machine) -> Result<Vec<u8>, String> {
    let parts = parts(job, m, "Trocen")?;
    let mut layers: Vec<Moves> = parts.iter().map(tidy).collect();
    let b = layers.iter().fold(Box_::EMPTY, |mut b, l| {
        let of = bounds(l);
        b.add(of.x0, of.y0);
        b.add(of.x1, of.y1);
        b
    });
    let (w, h) = (b.x1 - b.x0, b.y1 - b.y0);
    if w > um(m.bed_w) as i64 + 10 || h > um(m.bed_h) as i64 + 10 {
        return Err("The job is bigger than the laser's work area.".into());
    }
    for v in layers.iter_mut().flatten() {
        (v.0, v.1) = (v.0 - b.x0, v.1 - b.y0);
    }
    let burns = layers.iter().flatten().filter(|v| v.2).count();

    // moves as `crate::ruida_job`'s, numbered from 0x80 (laser off) and 0xA0 (on)
    let mut o = Out(Vec::with_capacity(layers.iter().map(|p| p.len() * 5).sum::<usize>() + 65_536), [0x80, 0xA0]);
    o.c(&[0xD8, 0]).c(&[0xD4, 1]);
    o.c(&[0xE8, 5]).c(&num(burns as i64));
    o.xy(&[0xE8, 6], 0, 0).c(&[0xE8, 0x10]).c(&num(0)).c(&[0xE8, 0x16]).c(&num(0));
    // where the design is on the work area
    o.xy(&[0xE8, 9], b.x0, b.y0);
    o.xy(&[0xE8, 3], w, 0).xy(&[0xE8, 7], 0, h);
    o.xy(&[0xE8, 0x11], 0, 0).xy(&[0xE8, 0x12], w, h);
    // once, not an array
    o.xy(&[0xE8, 4, 0, 1, 0, 1], w, h).xy(&[0xE8, 0x18], w, h).xy(&[0xE8, 0x13], 0, 0);
    o.c(&[0xE8, 0x14, 0]).c(&[0xE8, 0x19, 4]);
    o.xy(&[0xE8, 0x15], 0, w).xy(&[0xE8, 0x20], 0, h);
    o.c(&[0xE8, 0x17, 0x1A]).c(&[0xE8, 0x61]).c(&num(IDLE));
    for (n, (p, moves)) in parts.iter().zip(&layers).enumerate() {
        layer(&mut o, p, moves, n as u8);
    }
    // a check: the sum of everything so far but the first byte
    let sum: i64 = o.0[1..].iter().map(|&b| b as i64).sum();
    o.c(&[0xD8, 0x10]).c(&num(sum)).c(&[0xD9]);
    o.c(&[0xD1]);
    for p in &parts {
        o.c(&color(p));
    }
    o.c(&[0xD2]).c(&picture(&layers, (w, h), m.origin, 208));
    o.c(&[0xD3]).c(&picture(&layers, (w, h), m.origin, 136));
    o.c(&[0xDE]);
    for (n, p) in parts.iter().enumerate() {
        shown(&mut o, p, n as u8);
    }
    o.c(&[0xD0]);
    Ok(o.0.into_iter().map(|b| b ^ KEY).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::machine::{presets, Controller};
    use crate::model::{Dither, Layer, LayerMode, Pt};
    use crate::plan::{Mv, Section};
    use crate::ruida_job::{read5, split};

    /// LaserCAD's own machine: 1200 × 900, X from the right, Y toward the front.
    fn laser() -> Machine {
        let m = presets().into_iter().find(|m| m.controller == Controller::Trocen).unwrap();
        Machine { bed_w: 1200.0, bed_h: 900.0, origin: Origin::RearRight, ..m }
    }
    /// A job `w` × `h` in the middle of the work area, where LaserCAD puts a drawing, with moves counted from its corner.
    struct At(f64, f64);
    impl At {
        fn mv(&self, x: f64, y: f64, power: f64, mm_s: f64) -> Mv {
            Mv { x: 1200.0 - (1200.0 - self.0) / 2.0 - x, y: (900.0 - self.1) / 2.0 + y, power, feed: mm_s * 60.0, rapid: power == 0.0 }
        }
        fn go(&self, x: f64, y: f64) -> Mv {
            self.mv(x, y, 0.0, 500.0)
        }
        fn path(&self, pts: &[(f64, f64)], p: f64, s: f64) -> Vec<Mv> {
            pts.iter().enumerate().map(|(i, &(x, y))| if i == 0 { self.go(x, y) } else { self.mv(x, y, p, s) }).collect()
        }
    }
    fn job(sections: Vec<(Layer, Vec<Mv>)>) -> Job {
        Job { sections: sections.into_iter().map(|(layer, moves)| Section { layer, moves: moves.into(), depth: 0.0, repeat: 1 }).collect(), start: Pt::new(1200.0, 0.0) }
    }
    fn line(air_assist: bool, color: &str) -> Layer {
        Layer { mode: LayerMode::Line, air_assist, color: color.into(), ..Default::default() }
    }
    fn fill(scan_angle: f64, bidir: bool, color: &str) -> Layer {
        Layer { mode: LayerMode::Fill, scan_angle, bidir, air_assist: true, color: color.into(), ..Default::default() }
    }
    fn plain(file: &[u8]) -> Vec<u8> {
        file.iter().map(|b| b ^ KEY).collect()
    }
    /// The same commands, but for those starting with one of `skip`.
    fn same(ours: &[u8], theirs: &[u8], skip: &[&[u8]]) {
        let (a, b) = (plain(ours), plain(theirs));
        let of = |d: &[u8]| split(d).into_iter().filter(|c| !skip.iter().any(|s| c.starts_with(s))).map(<[u8]>::to_vec).collect::<Vec<_>>();
        let (a, b) = (of(&a), of(&b));
        for (i, (x, y)) in a.iter().zip(&b).enumerate() {
            let at = x.iter().zip(y).position(|(p, q)| p != q);
            assert!(x == y, "command {i} differs at {at:?}: {:02x?} / {:02x?}", &x[..x.len().min(16)], &y[..y.len().min(16)]);
        }
        assert_eq!(a.len(), b.len());
    }
    const BLACK: &str = "#000000";
    const RECT: [(f64, f64); 5] = [(0.0, 0.0), (20.0, 0.0), (20.0, 10.0), (0.0, 10.0), (0.0, 0.0)];

    #[test]
    fn a_cut_is_lasercads_own_file() {
        let (m, at) = (laser(), At(20.0, 10.0));
        let f = ud5(&job(vec![(line(false, BLACK), at.path(&RECT, 0.455, 62.0))]), &m).unwrap();
        assert!(f == include_bytes!("../tests/trocen/cut.ud5"));
        // full power, air, and a speed past what the panel can show
        let f = ud5(&job(vec![(line(true, BLACK), at.path(&RECT, 1.0, 1700.0))]), &m).unwrap();
        same(&f, include_bytes!("../tests/trocen/fast.ud5"), &[]);
        assert!(f == include_bytes!("../tests/trocen/fast.ud5"));
    }

    /// Red rows, a blue square and a black rectangle, each with its own settings.
    #[test]
    fn three_layers_are_lasercads_own_file() {
        let (m, at) = (laser(), At(62.0, 26.0));
        let rows: Vec<Mv> = (0..60).flat_map(|i| {
            let y = i as f64 * 0.1;
            let (a, b) = if i % 2 == 0 { (12.0, 0.0) } else { (0.0, 12.0) };
            [at.go(a, y), at.mv(b, y, 0.4, 250.0)]
        }).collect();
        let square = at.path(&[(27.0, 21.0), (32.0, 21.0), (32.0, 26.0), (27.0, 26.0), (27.0, 21.0)], 0.7, 35.0);
        let rect = at.path(&[(42.0, 26.0), (42.0, 16.0), (62.0, 16.0), (62.0, 26.0), (42.0, 26.0)], 0.3, 20.0);
        let f = ud5(&job(vec![(fill(0.0, true, "#FF0000"), rows), (line(true, "#0000FF"), square), (line(false, BLACK), rect)]), &m).unwrap();
        same(&f, include_bytes!("../tests/trocen/layers.ud5"), &[]);
        assert!(f == include_bytes!("../tests/trocen/layers.ud5"));
    }

    /// Three bars engraved two ways, the first lower than the others: gaps in the rows, long and short moves.
    #[test]
    fn rows_with_gaps_are_lasercads_own() {
        let m = laser();
        let at = At(63.0, 0.5);
        // what LaserCAD takes from the drawing and not from the rows, or numbers its own way
        let skip: [&[u8]; 14] = [&[0xE8, 7], &[0xE8, 9], &[0xE8, 4], &[0xE8, 0x18], &[0xE8, 0x11], &[0xE8, 0x12], &[0xE8, 0x15], &[0xE8, 0x20], &[0xCB, 2], &[0xCC, 0x15], &[0xD8, 0x10], &[0xD2], &[0xD3], &[0xDD, 0]];
        // each bar's right and left end, as the laser counts, and its top
        let bars = [(63.0, 53.0, 0.0), (49.0, 29.0, 0.0), (3.0, 0.0, 0.2)];
        let (mut moves, mut back) = (Vec::new(), false);
        for i in 0..5 {
            let y = i as f64 * 0.1;
            let mut row: Vec<(f64, f64)> = bars.iter().filter(|b| y > b.2 + 1e-9 || b.2 == 0.0).map(|b| (b.0, b.1)).collect();
            if back {
                row.reverse();
                row.iter_mut().for_each(|r| *r = (r.1, r.0));
            }
            for (a, b) in row {
                moves.extend([at.go(a, y), at.mv(b, y, 0.4, 250.0)]);
            }
            back = !back;
        }
        same(&ud5(&job(vec![(fill(0.0, true, BLACK), moves)]), &m).unwrap(), include_bytes!("../tests/trocen/rows-x.ud5"), &skip);
    }

    fn cmds(file: &[u8], head: &[u8]) -> Vec<Vec<u8>> {
        split(&plain(file)).into_iter().filter(|c| c.starts_with(head)).map(<[u8]>::to_vec).collect()
    }

    #[test]
    fn every_direction_has_its_mode() {
        let (m, at) = (laser(), At(20.0, 20.0));
        let x = || vec![at.go(0.0, 0.0), at.mv(20.0, 0.0, 0.4, 250.0), at.go(0.0, 0.1), at.mv(20.0, 0.1, 0.4, 250.0)];
        let y = || vec![at.go(0.0, 0.0), at.mv(0.0, 20.0, 0.4, 250.0), at.go(0.1, 0.0), at.mv(0.1, 20.0, 0.4, 250.0)];
        let f = ud5(&job(vec![(fill(0.0, true, BLACK), x()), (fill(0.0, false, BLACK), x()), (fill(90.0, true, BLACK), y()), (fill(90.0, false, BLACK), y()), (line(true, BLACK), x())]), &m).unwrap();
        // each layer's first `cb 01`, as LaserCAD's four rows modes and its cut
        let modes: Vec<u8> = cmds(&f, &[0xCB, 1]).iter().map(|c| c[2]).filter(|v| *v < 0x10).collect();
        assert_eq!(modes, [1, 2, 3, 4, 0]);
        let theirs = cmds(include_bytes!("../tests/trocen/rows-y.ud5"), &[0xCB, 1]);
        assert_eq!(theirs[0][2], 3);
    }

    #[test]
    fn the_design_s_place_is_the_only_thing_moving_it_changes() {
        let m = laser();
        let at = |dx: f64| job(vec![(line(true, BLACK), At(20.0, 10.0).path(&RECT, 0.5, 20.0).into_iter().map(|v| Mv { x: v.x - dx, ..v }).collect())]);
        let (a, b) = (ud5(&at(0.0), &m).unwrap(), ud5(&at(300.0), &m).unwrap());
        same(&a, &b, &[&[0xE8, 9], &[0xD8, 0x10]]);
        assert_eq!(read5(&cmds(&b, &[0xE8, 9])[0][2..]) - read5(&cmds(&a, &[0xE8, 9])[0][2..]), 300_000);
    }

    /// An L, with its foot to the right at the front, is an L on the panel whichever corner the laser counts from.
    #[test]
    fn the_picture_is_as_seen_from_the_front() {
        for origin in [Origin::RearRight, Origin::RearLeft, Origin::FrontLeft] {
            let m = Machine { origin, ..laser() };
            let p = |x, y, power: f64| Mv { x, y, power, feed: 1200.0, rapid: power == 0.0 };
            let f = ud5(&job(vec![(line(true, BLACK), vec![p(100.0, 100.0, 0.0), p(100.0, 200.0, 0.5), p(150.0, 200.0, 0.5)])]), &m).unwrap();
            let pic = &cmds(&f, &[0xD3])[0][1..];
            let on = |x: usize, y: usize| pic[y * 136 + x] == 0;
            assert!(on(34, 0) && on(34, 135) && on(101, 135) && !on(101, 0), "{origin:?}");
        }
    }

    #[test]
    fn refuses_what_it_cannot_do() {
        let m = laser();
        let burn = || At(20.0, 10.0).path(&RECT, 0.5, 20.0);
        let gray = Layer { mode: LayerMode::Image, dither: Dither::Grayscale, ..Default::default() };
        assert!(ud5(&job(vec![(gray, burn())]), &m).unwrap_err().contains("Trocen"));
        let mut deep = job(vec![(line(true, BLACK), burn())]);
        deep.sections[0].depth = 1.0;
        assert!(ud5(&deep, &m).unwrap_err().contains("Trocen"));
        assert!(ud5(&job(vec![(line(true, BLACK), At(0.0, 0.0).path(&[(0.0, 0.0), (1201.0, 0.0)], 0.5, 20.0))]), &m).unwrap_err().contains("bigger"));
        assert!(ud5(&job(vec![]), &m).is_err());
        let many = (0..130).map(|i| (line(true, BLACK), At(20.0, 10.0).path(&RECT, 0.5, 20.0 + i as f64))).collect();
        assert!(ud5(&job(many), &m).unwrap_err().contains("too many"));
    }
}
