//! TopWisdom job files (`.out`): a planned job as the file AutoLaser saves for a TL- or TX-series controller, taken to the
//! laser on a USB stick. PROTOTYPE, 2026-12-19: never run on a real TopWisdom.
//!
//! Worked out only by saving our own small drawings with AutoLaser V3.5.4 and comparing the files (the tests hold four of
//! them, and PiLight writes the same bytes). No other project's code or notes, and nothing taken apart.
//!
//! The file is a list of commands, every byte XOR 0x63. A command byte has its top bit set, its parameters are 7 bits a
//! byte, most significant first: lengths in µm and speeds in µm/s in 5 bytes, powers in 2 (16384 = 100 %, written as
//! 16383). It's a relative of Ruida's `.rd` (`crate::ruida_job`), with the same eight moves under other numbers.
//!
//! What's known, and what follows from it:
//! - positions count from the job's own corner, not the laser's: the laser starts the job where its origin was set at
//!   the panel. The file says nothing about where the design sits on the work area.
//! - a layer is a run of settings followed by its moves. A cut has one path per shape; rows are one path.
//! - rows have their own modes, by direction and whether they run both ways. AutoLaser plans no run-up past the rows in
//!   any of them, so the controller makes it, and PiLight plans none (`layer_for_job`).
//! - `c0 04` is air ("Blowing" in AutoLaser).
//! - refused, because it hasn't been worked out: grayscale, Z, rotary.
//! - the head of the file is written as AutoLaser's default machine has it. Which of it belongs to a model isn't known.

use crate::machine::Machine;
use crate::plan::Job;
use crate::ruida_job::{parts, rel2, um, Box_, Out, Part, Work};

const KEY: u8 = 0x63;
/// The job's name inside the file, as the laser's panel may show it: 21 bytes, padded with zeros.
const NAME: &[u8] = b"pilight";
/// Travel between cuts, µm/s: AutoLaser's own default. Rows travel at their engraving speed, as there.
const IDLE: i64 = 100_000;

/// A length or speed: 35 bits in 5 bytes of 7, signed.
pub(crate) fn num(v: i64) -> [u8; 5] {
    [28, 21, 14, 7, 0].map(|s| (v >> s) as u8 & 0x7F)
}

pub(crate) fn power(p: f64) -> [u8; 2] {
    let v = ((p.clamp(0.0, 1.0) * 16384.0 + 1e-6) as u16).min(16383);
    [(v >> 7) as u8, v as u8 & 0x7F]
}

/// A part's shapes, each with where it starts: only the last of several laser-off moves in a row is kept.
pub(crate) type Moves = Vec<(i64, i64, bool)>;

pub(crate) fn tidy(p: &Part) -> Moves {
    let mut out: Moves = Vec::with_capacity(p.moves.len());
    for &m in &p.moves {
        if !m.2 && out.last().is_some_and(|l| !l.2) {
            out.pop();
        }
        out.push(m);
    }
    if out.last().is_some_and(|l| !l.2) {
        out.pop();
    }
    out
}

fn layer(o: &mut Out, p: &Part, moves: &Moves, zero: (i64, i64)) {
    let rows = p.work != Work::Cut;
    let mode = match (p.work, p.two_way) {
        (Work::Cut, _) => 0,
        (Work::ScanX, true) => 1,
        (Work::ScanX, false) => 2,
        (Work::ScanY, true) => 3,
        (Work::ScanY, false) => 4,
    };
    o.c(&[0xCD, 1, mode]);
    // the layer's color in AutoLaser; black
    o.c(&[0xE0, 0x11]).c(&[0; 8]);
    o.c(&[0xC3, 1, 0]);
    o.c(&[0xC5, 2]).c(&num(p.speed));
    o.c(&[0xC5, 4]).c(&num(if rows { p.speed } else { IDLE }));
    let pw = power(p.power);
    // smallest and largest power, the same: constant, also in corners
    o.c(&[0xC0, 1]).c(&pw).c(&[0xC0, 2]).c(&pw);
    o.c(&[0xC0, 8, 0, 0]).c(&[0xC0, 3, 0, 0]);
    for code in 0x15..=0x18 {
        o.c(&[0xC0, code]).c(&pw);
    }
    o.c(&[0xC0, 4, p.air as u8, 0]);
    for code in [5, 6, 9] {
        o.c(&[0xC0, code, 0, 0]);
    }
    let mut from: Option<(i64, i64)> = None;
    for &(x, y, on) in moves {
        let (x, y) = (x - zero.0, y - zero.1);
        if !on && (from.is_none() || !rows) {
            // a new path: where it starts, always in full
            if from.is_some() {
                o.c(&[0xE2, 2]);
            }
            o.c(&[0x80]).c(&num(x)).c(&num(y)).c(&[0x82]).c(&rel2(0));
        } else {
            o.mv(from, x, y, on);
        }
        from = Some((x, y));
    }
    o.c(&[0xE2, 2]);
}

/// The `.out` file.
pub fn out(job: &Job, m: &Machine) -> Result<Vec<u8>, String> {
    let parts = parts(job, m, "TopWisdom")?;
    let moves: Vec<Moves> = parts.iter().map(tidy).collect();
    let b = moves.iter().flatten().fold(Box_::EMPTY, |mut b, v| {
        b.add(v.0, v.1);
        b
    });
    let (w, h) = (b.x1 - b.x0, b.y1 - b.y0);
    if w > um(m.bed_w) as i64 + 10 || h > um(m.bed_h) as i64 + 10 {
        return Err("The job is bigger than the laser's work area.".into());
    }
    let (w, h, none) = (num(w), num(h), num(0));
    let (back_w, back_h) = (num(b.x0 - b.x1), num(b.y0 - b.y1));

    // moves as `crate::ruida_job`'s, numbered from 0x80 (laser off) and 0xA0 (on)
    let mut o = Out(Vec::with_capacity(moves.iter().map(|p| p.len() * 5).sum::<usize>() + 1024), [0x80, 0xA0]);
    o.c(&[0xC5, 0, 0]);
    o.c(&[0xE3, 1, 0, 2]).c(&w).c(&[0xE3, 1, 1, 2]).c(&h);
    o.c(&[0xE3, 1, 0, 2]).c(&back_w).c(&[0xE3, 1, 1, 2]).c(&back_h).c(&[0; 9]);
    o.c(&[0xE3, 3, 0, 0]);
    // the same in every file so far
    let mut fixed = [0u8; 63];
    (fixed[0], fixed[1], fixed[3], fixed[4], fixed[24]) = (0xE0, 0x12, 0x3B, 0x0E, 0x0E);
    o.c(&fixed);
    o.c(&[0xDD, 0, 0]).c(&[0xD1, 0x11]).c(&[0xD1, 0]);
    o.c(&[0xE0, 5]).c(&[0; 10]).c(&[0xE0, 0x0C]).c(&[0; 5]).c(&[0xE0, 0x0E, 0]);
    // once, not an array
    o.c(&[0xE0, 4, 0, 1, 0, 1]).c(&w).c(&h);
    o.c(&[0xE0, 6]).c(&none).c(&[0xE0, 7]).c(&w).c(&[0xE0, 8]).c(&none).c(&[0xE0, 9]).c(&h);
    o.c(&[0xE0, 0x16, 0]).c(&none).c(&w).c(&none).c(&h);
    o.c(&[0xE0, 0x16, 1]).c(&[0; 20]);
    o.c(&[0xE0, 0x0A, 0]).c(&[0xE0, 0x0B, 2]);
    o.c(&[0xE3, 5, 0]).c(&none).c(&[0xE3, 5, 1]).c(&none);
    for (p, v) in parts.iter().zip(&moves) {
        layer(&mut o, p, v, (b.x0, b.y0));
    }
    o.c(&[0xE0, 0]).c(&[0xD0]);
    // a check on everything after the name
    let sum = o.0.iter().fold(0x2A, |a, b| a ^ b);
    o.c(&[0xE3, 2, sum >> 7, sum & 0x7F]);

    // in front: how long the file is after these 20 bytes, and its name
    let mut name = [0u8; 21];
    name[..NAME.len()].copy_from_slice(NAME);
    let len = 6 + 2 + name.len() + o.0.len();
    let mut file = vec![0xE2, 0];
    file.extend_from_slice(&num(len as i64 - 20)[1..]);
    file.extend_from_slice(&[0xE2, 1]);
    file.extend_from_slice(&name);
    file.append(&mut o.0);
    Ok(file.into_iter().map(|b| b ^ KEY).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::machine::{presets, Controller, Origin};
    use crate::model::{Dither, Layer, LayerMode, Pt};
    use crate::plan::{Mv, Section};
    use crate::ruida_job::split;

    /// X from the right, Y toward the front: as AutoLaser lays a job out unless told otherwise.
    fn laser() -> Machine {
        let m = presets().into_iter().find(|m| m.controller == Controller::Topwisdom).unwrap();
        Machine { bed_w: 900.0, bed_h: 600.0, origin: Origin::RearRight, ..m }
    }
    /// A move, in the laser's own mm, 10 in from its corner.
    fn mv(x: f64, y: f64, power: f64, mm_s: f64) -> Mv {
        Mv { x: 890.0 - x, y: 10.0 + y, power, feed: mm_s * 60.0, rapid: power == 0.0 }
    }
    fn go(x: f64, y: f64) -> Mv {
        mv(x, y, 0.0, 500.0)
    }
    fn job(sections: Vec<(Layer, Vec<Mv>)>) -> Job {
        Job { sections: sections.into_iter().map(|(layer, moves)| Section { layer, moves: moves.into(), depth: 0.0, repeat: 1 }).collect(), start: Pt::new(900.0, 0.0) }
    }
    fn line(air_assist: bool) -> Layer {
        Layer { mode: LayerMode::Line, air_assist, ..Default::default() }
    }
    fn fill(scan_angle: f64, bidir: bool) -> Layer {
        Layer { mode: LayerMode::Fill, scan_angle, bidir, air_assist: true, ..Default::default() }
    }
    fn plain(file: &[u8]) -> Vec<u8> {
        file.iter().map(|b| b ^ KEY).collect()
    }
    /// The same file, or the first command that differs.
    fn same(ours: &[u8], theirs: &[u8]) {
        let (a, b) = (plain(ours), plain(theirs));
        for (i, (x, y)) in split(&a).iter().zip(split(&b)).enumerate().skip(1) {
            assert_eq!(x, &y, "command {i}");
        }
        assert_eq!(a, b);
    }
    fn rect(w: f64, h: f64, p: f64, s: f64) -> Vec<Mv> {
        vec![go(0.0, 0.0), mv(w, 0.0, p, s), mv(w, h, p, s), mv(0.0, h, p, s), mv(0.0, 0.0, p, s)]
    }

    #[test]
    fn a_cut_is_autolasers_own_file() {
        let m = laser();
        same(&out(&job(vec![(line(false), rect(33.0, 12.0, 0.455, 62.0))]), &m).unwrap(), include_bytes!("../tests/topwisdom/cut.out"));
        same(&out(&job(vec![(line(false), rect(33.0, 12.0, 1.0, 62.0))]), &m).unwrap(), include_bytes!("../tests/topwisdom/full-power.out"));
    }

    /// Three bars engraved two ways, the first lower than the others: gaps in the rows, long and short moves.
    #[test]
    fn rows_with_gaps_are_autolasers_own_file() {
        let m = laser();
        // each bar's left and right end, and its top
        let bars = [(0.0, 3.0, 0.2), (29.0, 49.0, 0.0), (53.0, 63.0, 0.0)];
        let (mut moves, mut back) = (Vec::new(), false);
        for i in 0..=10 {
            let y = i as f64 * 0.05;
            let mut row: Vec<(f64, f64)> = bars.iter().filter(|b| y > b.2 - 1e-9).map(|b| (b.0, b.1)).collect();
            if back {
                row.reverse();
                row.iter_mut().for_each(|r| *r = (r.1, r.0));
            }
            for (a, b) in row {
                moves.extend([go(a, y), mv(b, y, 0.4, 250.0)]);
            }
            back = !back;
        }
        same(&out(&job(vec![(fill(0.0, true), moves)]), &m).unwrap(), include_bytes!("../tests/topwisdom/rows-x.out"));

        let (mut moves, mut back) = (Vec::new(), false);
        for (a, b, top) in bars {
            for i in 0..=((b - a) / 0.05_f64).round() as i32 {
                let x = a + i as f64 * 0.05;
                let (from, to) = if back { (0.5, top) } else { (top, 0.5) };
                moves.extend([go(x, from), mv(x, to, 0.4, 250.0)]);
                back = !back;
            }
        }
        same(&out(&job(vec![(fill(90.0, true), moves)]), &m).unwrap(), include_bytes!("../tests/topwisdom/rows-y.out"));
    }

    fn cmds(file: &[u8], head: &[u8]) -> Vec<Vec<u8>> {
        split(&plain(file)).into_iter().filter(|c| c.starts_with(head)).map(<[u8]>::to_vec).collect()
    }

    #[test]
    fn every_direction_has_its_mode() {
        let m = laser();
        let x = || vec![go(0.0, 0.0), mv(20.0, 0.0, 0.4, 250.0), go(0.0, 0.1), mv(20.0, 0.1, 0.4, 250.0)];
        let y = || vec![go(0.0, 0.0), mv(0.0, 20.0, 0.4, 250.0), go(0.1, 0.0), mv(0.1, 20.0, 0.4, 250.0)];
        let j = job(vec![(fill(0.0, true), x()), (fill(0.0, false), x()), (fill(90.0, true), y()), (fill(90.0, false), y()), (line(true), x())]);
        let modes: Vec<u8> = cmds(&out(&j, &m).unwrap(), &[0xCD]).iter().map(|c| c[2]).collect();
        assert_eq!(modes, [1, 2, 3, 4, 0]);
    }

    #[test]
    fn layers_keep_their_settings_and_count_from_one_corner() {
        let m = laser();
        let small = vec![go(50.0, 30.0), mv(60.0, 30.0, 0.2, 40.0)];
        let f = out(&job(vec![(line(true), rect(20.0, 10.0, 0.5, 20.0)), (line(false), small)]), &m).unwrap();
        assert_eq!(cmds(&f, &[0xC5, 2]).iter().map(|c| c[2..].to_vec()).collect::<Vec<_>>(), [num(20_000).to_vec(), num(40_000).to_vec()]);
        assert_eq!(cmds(&f, &[0xC0, 4]).iter().map(|c| c[2]).collect::<Vec<_>>(), [1, 0], "air");
        assert_eq!(cmds(&f, &[0x80])[1], [&[0x80][..], &num(50_000), &num(30_000)].concat());
        assert_eq!(cmds(&f, &[0xE0, 7])[0][2..], num(60_000));
        // moved elsewhere on the work area, it's the same file
        let moved = job(vec![(line(true), rect(20.0, 10.0, 0.5, 20.0).into_iter().map(|v| Mv { x: v.x - 300.0, y: v.y + 200.0, ..v }).collect())]);
        assert_eq!(out(&moved, &m).unwrap(), out(&job(vec![(line(true), rect(20.0, 10.0, 0.5, 20.0))]), &m).unwrap());
    }

    #[test]
    fn refuses_what_it_cannot_do() {
        let m = laser();
        let burn = || rect(20.0, 10.0, 0.5, 20.0);
        let gray = Layer { mode: LayerMode::Image, dither: Dither::Grayscale, ..Default::default() };
        assert!(out(&job(vec![(gray, burn())]), &m).unwrap_err().contains("TopWisdom"));
        let mut deep = job(vec![(line(true), burn())]);
        deep.sections[0].depth = 1.0;
        assert!(out(&deep, &m).unwrap_err().contains("TopWisdom"));
        assert!(out(&job(vec![(line(true), rect(901.0, 10.0, 0.5, 20.0))]), &m).unwrap_err().contains("bigger"));
        assert!(out(&job(vec![]), &m).is_err());
    }
}
