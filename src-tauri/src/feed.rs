//! A galvo card's job, made as the card takes it: the laser's plug-in hands out one USB transfer's worth at a time
//! (`LaserPlugin::card_job`) on a thread of its own, which waits while the laser burns what's ready. A relief of
//! hundreds of slices is never all in memory.

use std::collections::VecDeque;
use std::sync::mpsc::{sync_channel, Receiver};
use std::sync::Arc;

use pilight_core::machine::Machine;
use pilight_core::plan::Job;

/// Transfers made ahead of the card: a few seconds of even the shortest moves, about 3 MB.
const AHEAD: usize = 1024;

/// What's still to send, each with the µs of motion in it.
#[derive(Default)]
pub struct Feed {
    ready: VecDeque<(Vec<u8>, u64)>,
    made: Option<Receiver<(Vec<u8>, u64)>>,
}

impl Feed {
    pub fn of(job: &Arc<Job>, m: &Machine) -> Feed {
        let (tx, rx) = sync_channel(AHEAD);
        let (job, m) = (job.clone(), m.clone());
        std::thread::spawn(move || {
            // a Stop drops the other end: the next transfer has nowhere to go and this ends
            let _ = pilight_core::plugin::plugin_for(&m).card_job(&job, &m, &mut |b, us| tx.send((b, us)).is_ok());
        });
        let mut f = Feed { ready: VecDeque::new(), made: Some(rx) };
        f.refill();
        f
    }

    /// Always one ready while there's more to come, so an empty feed is a job all sent.
    fn refill(&mut self) {
        while self.ready.is_empty() {
            let Some(rx) = &self.made else { return };
            match rx.recv() {
                Ok(x) => self.ready.push_back(x),
                Err(_) => self.made = None,
            }
        }
    }

    pub fn is_empty(&self) -> bool {
        self.ready.is_empty()
    }
    pub fn pop(&mut self) -> Option<(Vec<u8>, u64)> {
        let x = self.ready.pop_front();
        self.refill();
        x
    }
    pub fn push(&mut self, b: Vec<u8>, us: u64) {
        self.ready.push_back((b, us));
    }
    pub fn clear(&mut self) {
        *self = Feed::default();
    }
}

/// The µs of motion in a job, as its card runs it.
pub fn job_us(job: &Job, m: &Machine) -> Result<u64, String> {
    let mut all = 0;
    pilight_core::plugin::plugin_for(m).card_job(job, m, &mut |_, us| {
        all += us;
        true
    })?;
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pilight_core::model::{Layer, Pt};
    use pilight_core::plan::{Mv, Section};

    fn job(lines: usize) -> Arc<Job> {
        let moves: Vec<Mv> = (0..lines)
            .flat_map(|i| {
                let y = 60.0 + (i % 100) as f64 * 0.01;
                [Mv { x: 60.0, y, power: 0.0, feed: 60000.0, rapid: true }, Mv { x: 60.0 + 0.01 * (1 + i % 7) as f64, y, power: 0.3, feed: 60000.0, rapid: false }]
            })
            .collect();
        let sec = |moves: Vec<Mv>| Section { layer: Layer::default(), moves: moves.into(), depth: 0.0, repeat: 1 };
        Arc::new(Job { sections: vec![sec(moves.clone()), sec(moves)], start: Pt::new(70.0, 70.0) })
    }
    fn laser(id: &str) -> Machine {
        pilight_core::machine::presets().into_iter().find(|m| m.id == id).unwrap()
    }

    /// The pieces are the whole job's bytes, in order.
    #[test]
    fn a_fed_job_is_the_same_as_one_built_whole() {
        for lines in [1, 300, 60_000] {
            let job = job(lines);
            let m = laser("commarker-cox");
            let whole = pilight_core::bsl::encode_job(&job, &m);
            let (mut f, mut got, mut us) = (Feed::of(&job, &m), Vec::new(), 0);
            while let Some((b, t)) = f.pop() {
                assert!(b.len() <= pilight_core::bsl::MAX_BODY);
                got.extend(b);
                us += t;
            }
            assert!(f.is_empty() && got == [whole.start.concat(), whole.moves.concat(), whole.end.concat()].concat());
            assert_eq!(us, whole.moves_us.iter().map(|&t| t as u64).sum::<u64>());
            assert_eq!(us, job_us(&job, &m).unwrap());

            let m = laser("commarker-omni1");
            let whole = pilight_core::jcz::encode_job(&job, &m).packed();
            let mut f = Feed::of(&job, &m);
            let got: Vec<_> = std::iter::from_fn(|| f.pop()).collect();
            assert!(got == whole);
        }
    }

    #[test]
    fn a_stop_drops_the_rest() {
        let mut f = Feed::of(&job(60_000), &laser("commarker-cox"));
        assert!(f.pop().is_some() && !f.is_empty());
        f.clear();
        assert!(f.is_empty() && f.pop().is_none());
    }
}
