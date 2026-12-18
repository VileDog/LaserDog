//! Rotary on galvo lasers: the beam can't follow a turning object, so the job is cut into strips across the
//! design's height (the object's surface), each burned flat across the middle of the field, with the object turned
//! one strip's width between them (EZCAD's and LightBurn's "split by width"). The object lies left to right in the
//! field (the design's Y runs round it) or, with `front_to_back`, front to back (the design's X runs round it). Nothing here is about a card: the session burns each strip as an
//! ordinary job and turns the rotary by `Strip::turn` motor steps before it.

use crate::machine::{Machine, Motion};
use crate::model::Pt;
use crate::plan::{Job, Mv, Section};

/// One strip: what to burn, already moved to the field's middle, and the motor steps to turn before burning it
/// (from where the last strip left the object; the first strip's is 0).
#[derive(Clone, Debug)]
pub struct Strip {
    pub job: Job,
    pub turn: i64,
}

/// Whether this laser burns rotary jobs in strips.
pub fn applies(m: &Machine) -> bool {
    m.rotary.enabled && m.motion == Motion::Galvo
}

/// The strip height actually used, mm: the setting, never below 0.5 mm nor above the field.
pub fn strip_width(m: &Machine) -> f64 {
    let w = if m.rotary.strip_width > 0.0 { m.rotary.strip_width } else { 5.0 };
    let field = if m.rotary.front_to_back { m.bed_w } else { m.bed_h };
    w.clamp(0.5, field.max(0.5))
}

/// The job with x and y swapped (an object lying front to back is cut as if it lay left to right).
fn swapped(job: &Job) -> Job {
    let mut j = job.clone();
    for s in &mut j.sections {
        s.moves.swap_axes();
    }
    j.start = Pt::new(job.start.y, job.start.x);
    j
}

/// Motor steps per mm along the object's surface, with the turn's direction as the sign. A chuck turns the object
/// with the motor, rollers turn it the other way, so they start opposite. On the COX (2026-12-09) a chuck mounted the
/// usual way, motor on the left, took the strips in order turning clockwise; mounted the other way round it needs
/// Reverse (else the strips burn in reverse order, the design's top lowest). Reverse flips either. Since 2026-12-11
/// the strips are cut the other way round (`turned_round`), so the turns between them take the opposite sign and the
/// burned part rolls toward the front.
pub fn steps_per_mm(m: &Machine) -> f64 {
    let r = &m.rotary;
    let k = r.steps() / r.surface_per_rotation().max(1e-9);
    let roller = matches!(r.kind, crate::machine::RotaryKind::Roller);
    if r.reverse != roller {
        -k
    } else {
        k
    }
}

/// The job turned half round about the field's middle (a turn, never a mirror), so its start, the design's top edge,
/// comes last in the field's y: the strips are cut from there up, and the burned part rolls toward the front of the
/// object, where it can be seen (the user, 2026-12-11; it used to roll away behind it).
fn turned_round(job: &Job, m: &Machine) -> Job {
    let mut j = job.clone();
    for s in &mut j.sections {
        s.moves.half_turn(m.bed_w, m.bed_h);
    }
    j.start = Pt::new(m.bed_w - job.start.x, m.bed_h - job.start.y);
    j
}

/// Cut a planned job into strips. Strips with nothing to burn are left out (their turn is added to the next).
pub fn strips(job: &Job, m: &Machine) -> Vec<Strip> {
    let job = &turned_round(job, m);
    if m.rotary.front_to_back {
        let mut s = strips_across(&swapped(job), m, m.bed_w / 2.0);
        for st in &mut s {
            st.job = swapped(&st.job);
        }
        return s;
    }
    strips_across(job, m, m.bed_h / 2.0)
}

/// Strips across the job's y, each burned centred on `centre`, from its bottom (the design's top edge, after
/// `turned_round`) up; each strip's turn is the other way from a strip cut top down, so the object rolls the burned
/// part toward the front.
fn strips_across(job: &Job, m: &Machine, centre: f64) -> Vec<Strip> {
    let burns = job.sections.iter().flat_map(|s| s.moves.iter()).filter(|mv| !mv.rapid && mv.power > 0.0);
    let (mut top, mut bottom) = (f64::INFINITY, f64::NEG_INFINITY);
    // a burn's start is the move before it, so take every move's y: rapids land where burns start
    for mv in job.sections.iter().flat_map(|s| s.moves.iter()) {
        top = top.min(mv.y);
        bottom = bottom.max(mv.y);
    }
    if burns.count() == 0 || !top.is_finite() {
        return vec![];
    }
    let w = strip_width(m);
    let k = steps_per_mm(m);
    let n = (((bottom - top) / w).ceil() as usize).max(1);
    let mut out = Vec::new();
    let mut turned = 0i64;
    for i in 0..n {
        // the first strip takes its bottom edge too
        let b = if i == 0 { bottom + 1e-9 } else { bottom - i as f64 * w };
        let a = bottom - (i + 1) as f64 * w;
        let shift = centre - (a + w / 2.0);
        let mut sections = Vec::new();
        for s in &job.sections {
            let moves = clip(s, job.start, a, b, shift);
            if !moves.is_empty() {
                sections.push(Section { layer: s.layer.clone(), moves: moves.into(), depth: s.depth, repeat: s.repeat });
            }
        }
        if sections.is_empty() {
            continue;
        }
        let at = -(i as f64 * w * k).round() as i64;
        out.push(Strip { job: Job { sections, start: Pt::new(job.start.x, centre) }, turn: at - turned });
        turned = at;
    }
    out
}

/// The section's burns between design y `a` (inclusive) and `b` (exclusive), moved by `shift` in y, with a rapid
/// before each piece that doesn't carry on from the last.
fn clip(s: &Section, start: Pt, a: f64, b: f64, shift: f64) -> Vec<Mv> {
    let mut out: Vec<Mv> = Vec::new();
    let mut pos = start;
    // where the strip's own moves have left the beam
    let mut at: Option<(f64, f64)> = None;
    for mv in &s.moves {
        let to = Pt::new(mv.x, mv.y);
        if !mv.rapid && mv.power > 0.0 {
            if let Some((p, q)) = clip_segment(pos, to, a, b) {
                let same = |u: (f64, f64), v: (f64, f64)| (u.0 - v.0).abs() < 1e-9 && (u.1 - v.1).abs() < 1e-9;
                if at.map_or(true, |c| !same(c, (p.x, p.y))) {
                    out.push(Mv { x: p.x, y: p.y + shift, power: 0.0, feed: mv.feed, rapid: true });
                }
                out.push(Mv { x: q.x, y: q.y + shift, ..mv });
                at = Some((q.x, q.y));
            }
        }
        pos = to;
    }
    out
}

/// The part of the segment p–q with a ≤ y < b, if any (a horizontal segment belongs to the strip its y is in).
fn clip_segment(p: Pt, q: Pt, a: f64, b: f64) -> Option<(Pt, Pt)> {
    let dy = q.y - p.y;
    if dy.abs() < 1e-12 {
        return (p.y >= a && p.y < b).then_some((p, q));
    }
    let t_at = |y: f64| (y - p.y) / dy;
    let (mut t0, mut t1) = if dy > 0.0 { (t_at(a), t_at(b)) } else { (t_at(b), t_at(a)) };
    t0 = t0.max(0.0);
    t1 = t1.min(1.0);
    if t1 - t0 <= 1e-12 {
        return None;
    }
    let at = |t: f64| Pt::new(p.x + (q.x - p.x) * t, p.y + dy * t);
    Some((at(t0), at(t1)))
}

/// Roughly how long the turns take, s: a full turn of the roller / chuck takes about 2.5 s (a BSL card's rotary
/// speed), plus a moment for each strip to start, and the turn back to where the job began.
pub fn turn_time_s(strips: &[Strip], steps_per_rotation: f64) -> f64 {
    let per_step = 2.5 / steps_per_rotation.max(1.0);
    strips.iter().map(|s| s.turn.unsigned_abs() as f64 * per_step + 0.4).sum::<f64>()
        + strips.iter().map(|s| s.turn).sum::<i64>().unsigned_abs() as f64 * per_step
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::machine::{Machine, RotaryKind};
    use crate::model::Layer;

    fn galvo() -> Machine {
        let mut m = Machine { motion: Motion::Galvo, bed_w: 140.0, bed_h: 140.0, ..Machine::default() };
        m.rotary.enabled = true;
        m.rotary.kind = RotaryKind::Chuck;
        m.rotary.object_diameter = 100.0 / std::f64::consts::PI; // 100 mm round
        m.rotary.steps_per_rotation = 3200.0;
        m.rotary.strip_width = 10.0;
        m
    }

    fn job(moves: Vec<Mv>) -> Job {
        Job { sections: vec![Section { layer: Layer::default(), moves: moves.into(), depth: 0.0, repeat: 1 }], start: Pt::new(0.0, 0.0) }
    }
    fn rapid(x: f64, y: f64) -> Mv {
        Mv { x, y, power: 0.0, feed: 1000.0, rapid: true }
    }
    fn burn(x: f64, y: f64) -> Mv {
        Mv { x, y, power: 0.5, feed: 1000.0, rapid: false }
    }

    #[test]
    fn a_tall_line_is_cut_into_strips_burned_at_the_middle() {
        // a vertical line 25 mm long, from y 100 to 125: three strips (10, 10, 5), turned half round (x 90, y 40 to 15)
        // and cut from its bottom (the design's start) up
        let s = strips(&job(vec![rapid(50.0, 100.0), burn(50.0, 125.0)]), &galvo());
        assert_eq!(s.len(), 3);
        let spans: Vec<(f64, f64)> = s.iter().map(|st| {
            let ys: Vec<f64> = st.job.sections[0].moves.iter().map(|m| m.y).collect();
            (ys[0], *ys.last().unwrap())
        }).collect();
        // each strip's piece is centred on its strip, and the strip on the field's middle (70)
        assert_eq!(spans[0], (75.0, 65.0));
        assert_eq!(spans[1], (75.0, 65.0));
        assert_eq!(spans[2], (75.0, 70.0));
        // 32 steps per mm: 320 steps between strips, none before the first; a chuck turns counterclockwise, rolling
        // the burned part toward the front
        assert_eq!(s.iter().map(|st| st.turn).collect::<Vec<_>>(), vec![0, -320, -320]);
        // x is only turned round
        assert!(s.iter().flat_map(|st| st.job.sections[0].moves.iter()).all(|m| m.x == 90.0));
    }

    #[test]
    fn rows_stay_whole_and_empty_strips_add_their_turn_to_the_next() {
        // two horizontal rows far apart: the strips between have nothing
        let s = strips(&job(vec![rapid(10.0, 0.0), burn(30.0, 0.0), rapid(10.0, 35.0), burn(30.0, 35.0)]), &galvo());
        assert_eq!(s.len(), 2);
        assert_eq!(s[0].turn, 0);
        assert_eq!(s[1].turn, -960); // three strips on, 30 mm × 32
        let m = s[1].job.sections[0].moves.list();
        assert_eq!((m[0].rapid, m[0].x, m[0].y), (true, 130.0, 70.0));
        assert_eq!((m[1].rapid, m[1].x, m[1].y), (false, 110.0, 70.0));
    }

    #[test]
    fn reverse_turns_the_other_way_and_the_turns_add_up_to_the_job() {
        let mut m = galvo();
        m.rotary.reverse = true;
        let s = strips(&job(vec![rapid(0.0, 0.0), burn(0.0, 40.0)]), &m);
        assert_eq!(s.len(), 4);
        assert!(s[1..].iter().all(|st| st.turn == 320));
        assert_eq!(s.iter().map(|st| st.turn).sum::<i64>(), 960);
    }

    #[test]
    fn an_object_lying_front_to_back_is_cut_along_x() {
        let mut m = galvo();
        m.rotary.front_to_back = true;
        m.bed_w = 120.0; // field middle x = 60
        // a horizontal line 25 mm long: three strips across x, each burned at the field's middle
        let s = strips(&job(vec![rapid(100.0, 30.0), burn(125.0, 30.0)]), &m);
        assert_eq!(s.len(), 3);
        let m0 = s[0].job.sections[0].moves.list();
        // turned half round (x 20 to −5, y 110), cut from x 20 down
        assert_eq!((m0[0].x, m0[0].y, m0[1].x, m0[1].y), (65.0, 110.0, 55.0, 110.0));
        assert_eq!(s[1].turn, -320);
    }

    #[test]
    fn a_roller_turns_by_the_roller_not_the_object() {
        let mut m = galvo();
        m.rotary.kind = RotaryKind::Roller;
        m.rotary.roller_diameter = 50.0 / std::f64::consts::PI; // 50 mm round: 64 steps a mm
        let s = strips(&job(vec![rapid(0.0, 0.0), burn(0.0, 15.0)]), &m);
        assert_eq!(s[1].turn, 640); // rollers turn the object the other way, so they start opposite a chuck
        // the chuck's own steps don't change the rollers'
        m.rotary.chuck_steps_per_rotation = Some(6400.0);
        assert_eq!(strips(&job(vec![rapid(0.0, 0.0), burn(0.0, 15.0)]), &m)[1].turn, 640);
        m.rotary.kind = RotaryKind::Chuck;
        assert_eq!(strips(&job(vec![rapid(0.0, 0.0), burn(0.0, 15.0)]), &m)[1].turn, -640); // 100 mm round, 6400 steps
    }
}
