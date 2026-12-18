//! Jobs that step the head down, end to end against a stand-in card: the moves go out as the app sends them, and the
//! head only ever moves down, with nothing burning.

use super::*;
use crate::bsl_link::{Pipe, PipeErr};
use pilight_core::model::{Layer, Pt};
use pilight_core::plan::{Job, Mv, Section};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use tauri::Listener;

#[derive(Debug, PartialEq, Clone, Copy)]
enum Did {
    /// lines burned since the last head move
    Burned(usize),
    /// the head's steps, and whether the card was still moving the beam then
    Down(u16, bool),
}

#[derive(Default)]
struct Card {
    did: Vec<Did>,
    busy_until: Option<Instant>,
    reply: Vec<u8>,
}

struct Wire(Arc<Mutex<Card>>);

impl Pipe for Wire {
    fn bulk_out(&self, _ep: u8, p: &[u8], _t: Duration) -> Result<(), PipeErr> {
        let mut c = self.0.lock().unwrap();
        let now = Instant::now();
        let busy = c.busy_until.is_some_and(|t| t > now);
        if p[6] == 0xaa {
            let mut r = vec![0xfe, 0xff, 0, 0x14, 0x80, 1, 0xaa, 5];
            r.resize(24, 0);
            r[18] = !busy as u8;
            c.reply = r;
            return Ok(());
        }
        let mut i = 6;
        while i + 4 <= p.len() - 2 {
            let len = u16::from_le_bytes([p[i + 2], p[i + 3]]) as usize;
            let d = &p[i + 4..i + len];
            let from = c.busy_until.filter(|t| *t > now).unwrap_or(now);
            match (p[i], p[i + 1]) {
                (2, 0x41 | 0x45) => {
                    let us = u16::from_be_bytes([d[0], d[1]]) as u64 + u16::from_be_bytes([d[2], d[3]]) as u64;
                    c.busy_until = Some(from + Duration::from_micros(us));
                    if p[i + 1] == 0x45 {
                        match c.did.last_mut() {
                            Some(Did::Burned(n)) => *n += 1,
                            _ => c.did.push(Did::Burned(1)),
                        }
                    }
                }
                (3, 0xa0) => {
                    let steps = u16::from_be_bytes([d[8], d[9]]);
                    let was = c.busy_until.is_some_and(|t| t > now);
                    c.did.push(Did::Down(steps, was));
                    c.busy_until = Some(from + Duration::from_millis(200));
                }
                _ => {}
            }
            i += len;
        }
        c.reply = vec![0xfe, 0xff, 0, 0x14, p[4], 1, 0xfa, 1, 0, 0];
        Ok(())
    }
    fn bulk_in(&self, _ep: u8, _max: usize, _t: Duration) -> Result<Vec<u8>, PipeErr> {
        Ok(self.0.lock().unwrap().reply.clone())
    }
}

type Log = Arc<Mutex<Vec<String>>>;

struct Rig {
    card: Arc<Mutex<Card>>,
    log: Log,
    tx: Sender<Cmd>,
    t: std::thread::JoinHandle<()>,
    _app: tauri::App<tauri::test::MockRuntime>,
}

fn rig() -> Rig {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log: Log = Default::default();
    for n in ["laser-console", "laser-alert"] {
        let log = log.clone();
        h.listen_any(n, move |e| log.lock().unwrap().push(format!("{n} {}", e.payload())));
    }
    let card: Arc<Mutex<Card>> = Default::default();
    let link = BslLink::on(Box::new(Wire(card.clone())));
    let (tx, rx) = channel();
    let t = std::thread::spawn(move || run_bsl(h, link, rx));
    let r = Rig { card, log, tx, t, _app: app };
    // past the connect's own jump to the center
    r.wait("Connected");
    std::thread::sleep(Duration::from_millis(60));
    r
}

impl Rig {
    fn wait(&self, text: &str) {
        let end = Instant::now() + Duration::from_secs(15);
        while Instant::now() < end {
            if self.log.lock().unwrap().iter().any(|l| l.contains(text)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        panic!("never: {text}\n{:#?}", self.log.lock().unwrap());
    }
    fn did(&self) -> Vec<Did> {
        self.card.lock().unwrap().did.clone()
    }
    fn end(self) {
        let _ = self.tx.send(Cmd::Disconnect);
        self.t.join().unwrap();
    }
}

fn cox() -> Box<pilight_core::Machine> {
    let mut m = pilight_core::machine::presets().into_iter().find(|m| m.id == "commarker-cox").unwrap();
    m.z_axis = true;
    m.galvo.z_steps_per_mm = 800.0;
    Box::new(m)
}

fn planned(job: Box<Job>, m: Box<pilight_core::Machine>) -> Cmd {
    Cmd::JobV2(job, m, 0.0, String::new())
}

/// A line of 2 mm at 100 mm/s (10 pieces of 2 ms) at each depth.
fn job(depths: &[f64]) -> Box<Job> {
    let sec = |&depth: &f64| Section {
        layer: Layer::default(),
        moves: vec![Mv { x: 60.0, y: 70.0, power: 0.0, feed: 60000.0, rapid: true }, Mv { x: 62.0, y: 70.0, power: 0.3, feed: 6000.0, rapid: false }],
        depth,
        repeat: 1,
    };
    Box::new(Job { sections: depths.iter().map(sec).collect(), start: Pt::new(70.0, 70.0) })
}

#[test]
fn the_head_steps_down_between_slices() {
    let r = rig();
    r.tx.send(planned(job(&[0.0, 0.0, 0.05, 0.05, 0.1]), cox())).unwrap();
    r.wait("Job finished");
    r.wait("0.10 mm lower than when the job began");
    assert_eq!(r.did(), [Did::Burned(20), Did::Down(40, false), Did::Burned(20), Did::Down(40, false), Did::Burned(10)]);
    r.end();
}

#[test]
fn a_focus_offset_goes_down_before_the_first_burn() {
    let r = rig();
    r.tx.send(planned(job(&[0.5]), cox())).unwrap();
    r.wait("Job finished");
    assert_eq!(r.did(), [Did::Down(400, false), Did::Burned(10)]);
    r.end();
}

#[test]
fn stop_while_the_head_moves_burns_nothing_more() {
    let r = rig();
    r.tx.send(planned(job(&[0.0, 0.05, 0.1]), cox())).unwrap();
    let end = Instant::now() + Duration::from_secs(10);
    while !r.did().iter().any(|d| matches!(d, Did::Down(..))) && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(2));
    }
    r.tx.send(Cmd::Realtime(0x18)).unwrap();
    r.wait("Stopped.");
    r.wait("0.05 mm lower");
    assert_eq!(r.did(), [Did::Burned(10), Did::Down(40, false)]);
    r.end();
}

#[test]
fn refused_before_anything_moves() {
    for (depths, steps, rotary, why) in [
        (&[0.0, 0.5, 0.0][..], 800.0, false, "higher"),
        (&[0.0, 0.5][..], 0.0, false, "Z steps per mm"),
        (&[0.0, 0.5][..], 800.0, true, "rotary"),
    ] {
        let r = rig();
        let mut m = cox();
        m.galvo.z_steps_per_mm = steps;
        m.rotary.enabled = rotary;
        r.tx.send(planned(job(depths), m)).unwrap();
        r.wait(why);
        assert_eq!(r.did(), []);
        r.end();
    }
}

#[test]
fn a_job_at_one_depth_is_as_before() {
    let r = rig();
    r.tx.send(planned(job(&[0.0, 0.0]), cox())).unwrap();
    r.wait("Job finished");
    assert_eq!(r.did(), [Did::Burned(20)]);
    assert!(!r.log.lock().unwrap().iter().any(|l| l.contains("lower")));
    r.end();
}
