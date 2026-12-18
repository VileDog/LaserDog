//! Z steps in a job on a galvo card: the job cut into stretches at one focus depth, with a head move between them.
//! The BSL card's head move is known downward only (toward the material: recorded from ComMarker Studio's Focus), so a
//! job that would have to raise the head again is refused here.

use crate::machine::Machine;
use crate::model::Pt;
use crate::plan::{Job, Mv};

/// The furthest a job may lower the head, mm.
pub const MAX_DOWN_MM: f64 = 20.0;
/// What a head move between two stretches takes, about, seconds (the estimate).
pub const STEP_S: f64 = 0.6;

pub struct Stretch {
    pub job: Job,
    /// how far below where the job began, mm
    pub depth: f64,
}

/// Does the job move the head? (Only on a laser with a motorized Z.)
pub fn applies(job: &Job, m: &Machine) -> bool {
    m.z_axis && job.sections.iter().any(|s| s.depth.abs() > 1e-9)
}

/// The job's stretches, each at one depth, in order.
pub fn stretches(job: &Job) -> Result<Vec<Stretch>, String> {
    let mut out: Vec<Stretch> = Vec::new();
    let mut pos = job.start;
    for s in &job.sections {
        let burns = s.moves.burns();
        let from = pos;
        if let Some(l) = s.moves.last() {
            pos = Pt::new(l.x, l.y);
        }
        if !burns {
            continue;
        }
        let at = out.last().map_or(0.0, |o| o.depth);
        if s.depth < at - 1e-9 {
            return Err(format!(
                "Layer \"{}\" needs the head {:.2} mm higher than the layer or pass before it. PiLight can only lower this laser's head during a job: \
                 set the layer's Focus offset to {at:.2} mm, or burn it as a job of its own.",
                s.layer.name,
                at - s.depth
            ));
        }
        if s.depth > MAX_DOWN_MM {
            return Err(format!("Layer \"{}\" would lower the head {:.1} mm. PiLight stops at {MAX_DOWN_MM:.0} mm in a job: use smaller steps, or step down less often.", s.layer.name, s.depth));
        }
        let mut s = s.clone();
        // every stretch begins with the beam parked, so it must start with a laser-off move to its first burn
        if let Some(mv) = s.moves.first().filter(|mv| !mv.rapid && mv.power > 0.0) {
            s.moves.lead_with(Mv { x: from.x, y: from.y, power: 0.0, feed: mv.feed, rapid: true });
        }
        match out.last_mut() {
            Some(o) if (s.depth - o.depth).abs() <= 1e-9 => o.job.sections.push(s),
            _ => out.push(Stretch { depth: s.depth, job: Job { sections: vec![s], start: job.start } }),
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Layer;
    use crate::plan::Section;

    fn job(depths: &[f64]) -> Job {
        let sec = |&depth: &f64| Section {
            layer: Layer::default(),
            moves: vec![Mv { x: 10.0, y: 10.0, power: 0.0, feed: 6000.0, rapid: true }, Mv { x: 20.0, y: 10.0, power: 0.5, feed: 6000.0, rapid: false }].into(),
            depth,
            repeat: 1,
        };
        Job { sections: depths.iter().map(sec).collect(), start: Pt::new(70.0, 70.0) }
    }

    #[test]
    fn passes_at_one_depth_stay_together() {
        let s = stretches(&job(&[0.0, 0.0, 0.05, 0.05, 0.1])).unwrap();
        assert_eq!(s.iter().map(|x| (x.depth, x.job.sections.len())).collect::<Vec<_>>(), [(0.0, 2), (0.05, 2), (0.1, 1)]);
    }

    #[test]
    fn never_up_and_never_too_far() {
        assert!(stretches(&job(&[0.0, 0.5, 0.0])).err().unwrap().contains("higher"));
        assert!(stretches(&job(&[-1.0])).is_err(), "above the surface is a move up too");
        assert!(stretches(&job(&[0.0, 25.0])).err().unwrap().contains("20 mm"));
    }

    #[test]
    fn a_stretch_starts_with_the_laser_off() {
        let mut j = job(&[0.0, 0.1]);
        j.sections[1].moves = j.sections[1].moves.list()[1..].to_vec().into();
        let s = stretches(&j).unwrap();
        let first = s[1].job.sections[0].moves.first().unwrap();
        assert!(first.rapid && (first.x, first.y) == (20.0, 10.0));
    }
}
