//! The Ruida session end to end against the stand-in controller, as the app runs it.

use super::sim::{Sim, UsbEnd};
use super::*;
use pilight_core::model::{Layer, LayerMode, Pt};
use pilight_core::plan::{Job as Plan, Mv, Section};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use tauri::test::MockRuntime;
use tauri::Listener;

type Log = Arc<Mutex<Vec<(String, String)>>>;

struct Rig {
    sim: Sim,
    log: Log,
    tx: Sender<Cmd>,
    t: Option<std::thread::JoinHandle<()>>,
    _app: tauri::App<MockRuntime>,
}

fn free_port() -> u16 {
    UdpSocket::bind("0.0.0.0:0").unwrap().local_addr().unwrap().port()
}

fn laser(run: bool) -> Machine {
    let mut m = pilight_core::machine::presets().into_iter().find(|m| m.controller == pilight_core::machine::Controller::Ruida).unwrap();
    m.options.insert("jobStart".into(), if run { "run" } else { "panel" }.into());
    m
}

fn rig(key: u8) -> Rig {
    let back = free_port();
    let sim = Sim::start(0, back, key, (900.0, 600.0), false).unwrap();
    let (link, about) = open("127.0.0.1", sim.port, back, None).unwrap();
    rig_on(sim, link, about, key)
}

impl UsbPort for UsbEnd {
    fn write_all(&mut self, b: &[u8]) -> std::io::Result<()> {
        self.write(b);
        Ok(())
    }
    fn read(&mut self, buf: &mut [u8], wait: Duration) -> std::io::Result<usize> {
        let end = Instant::now() + wait;
        loop {
            let n = UsbEnd::read(self, buf);
            if n > 0 || Instant::now() >= end {
                return Ok(n);
            }
            std::thread::sleep(Duration::from_millis(2));
        }
    }
    fn clear_input(&mut self) {
        self.clear();
    }
}

/// The same, with the stand-in on a USB cable (`key`: the one chosen in Device Settings, if any).
fn rig_usb(key: u8, chosen: Option<u8>) -> Rig {
    let (sim, end) = Sim::usb(key, (900.0, 600.0));
    let (link, about) = usb_link(Box::new(end), "/dev/cu.usbserial-test", chosen).unwrap();
    rig_on(sim, link, about, key)
}

fn rig_on(sim: Sim, link: Link_, about: About, key: u8) -> Rig {
    assert_eq!((about.key, about.bed), (key, Some((900.0, 600.0))));
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log: Log = Default::default();
    for n in ["laser-console", "laser-progress", "laser-status", "laser-upload", "laser-alert", "laser-closed"] {
        let log = log.clone();
        h.listen_any(n, move |e| log.lock().unwrap().push((n.to_string(), e.payload().to_string())));
    }
    let (tx, rx) = channel();
    let t = std::thread::spawn(move || run_ruida(h, rx, link, about, laser(false)));
    Rig { sim, log, tx, t: Some(t), _app: app }
}

impl Rig {
    fn wait(&self, name: &str, text: &str) {
        self.wait_for(&format!("{name} {text}"), || self.log.lock().unwrap().iter().any(|(n, p)| n == name && p.contains(text)));
    }
    fn wait_for(&self, what: &str, ok: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(12);
        while Instant::now() < end {
            if ok() {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let log = self.log.lock().unwrap();
        panic!("never: {what}\n{:#?}", log.iter().filter(|l| l.0 != "laser-status").collect::<Vec<_>>());
    }
    fn send(&self, c: Cmd) {
        self.tx.send(c).unwrap();
    }
    fn end(mut self) {
        let _ = self.tx.send(Cmd::Disconnect);
        self.t.take().unwrap().join().unwrap();
    }
}

/// `n` lines across the bed, 20 mm/s at 40 %.
fn job(n: usize) -> Box<Plan> {
    let mut moves = Vec::new();
    for i in 0..n {
        let y = 10.0 + (i % 500) as f64;
        moves.push(Mv { x: 100.0, y, power: 0.0, feed: 30000.0, rapid: true });
        moves.push(Mv { x: 120.0, y, power: 0.4, feed: 1200.0, rapid: false });
    }
    Box::new(Plan { sections: vec![Section { layer: Layer { mode: LayerMode::Line, ..Default::default() }, moves: moves.into(), depth: 0.0, repeat: 1 }], start: Pt::new(900.0, 0.0) })
}

#[test]
fn finds_the_key_of_every_controller() {
    for key in [0x88, 0x10, 0x11, 0x77, 0x75, 0xA1, 0x1A, 0x38] {
        let back = free_port();
        let sim = Sim::start(0, back, key, (900.0, 600.0), false).unwrap();
        let (l, a) = open("127.0.0.1", sim.port, back, None).unwrap();
        assert_eq!((l.key, a.card >> 16), (key, 0x6510));
        assert!(sim.state.lock().unwrap().orders.is_empty(), "connecting orders nothing");
    }
}

#[test]
fn says_so_when_nothing_answers() {
    let quiet = UdpSocket::bind("127.0.0.1:0").unwrap();
    let e = open("127.0.0.1", quiet.local_addr().unwrap().port(), free_port(), Some(0x88)).err().unwrap();
    assert!(e.contains("No Ruida answered"), "{e}");
    let taken = UdpSocket::bind("0.0.0.0:0").unwrap();
    let e = open("127.0.0.1", 1, taken.local_addr().unwrap().port(), None).err().unwrap();
    assert!(e.contains("already listening"), "{e}");
}

#[test]
fn a_job_is_stored_then_followed_from_the_panel() {
    let r = rig(0x88);
    r.send(Cmd::JobV2(job(2000), Box::new(laser(false)), 0.0, String::new()));
    r.wait("laser-console", "The job is stored on the laser as PL");
    {
        let s = r.sim.state.lock().unwrap();
        assert_eq!((s.files.len(), s.ran.len()), (1, 0), "stored, and nothing runs by itself");
        assert!(s.files[0].0.starts_with("PL") && s.files[0].0.len() == 8);
        let f = pilight_core::ruida_job::read(&s.files[0].1).unwrap();
        assert!(f.ended && f.absolute);
        assert_eq!(f.parts[0].moves.len(), 4000, "every move arrived, once");
        assert_eq!(f.parts[0].moves[0], (800.0, 10.0, false));
        assert_eq!(f.parts[0].moves[3999], (780.0, 509.0, true));
    }
    r.sim.state.lock().unwrap().press_start(0.8);
    r.wait("laser-console", "The job is running.");
    r.wait("laser-console", "The job ended after");
    r.wait("laser-progress", "\"running\":false");
    r.end();
}

#[test]
fn a_job_can_run_at_once_pause_and_stop() {
    let r = rig(0x11);
    r.send(Cmd::JobV2(job(3), Box::new(laser(true)), 0.0, String::new()));
    r.wait("laser-console", "The job is running.");
    r.send(Cmd::Realtime(b'!'));
    r.wait("laser-status", "\"Hold\"");
    r.send(Cmd::Realtime(b'~'));
    r.wait_for("resumed", || r.sim.state.lock().unwrap().orders.contains(&vec![0xD8, 0x03]));
    r.send(Cmd::Stop);
    r.wait("laser-console", "Stopped.");
    r.wait("laser-progress", "\"running\":false");
    {
        let s = r.sim.state.lock().unwrap();
        assert_eq!((s.files.len(), s.ran.len()), (0, 1));
        assert_eq!(s.orders, [vec![0xD8, 0x02], vec![0xD8, 0x03], vec![0xD8, 0x01]]);
    }
    r.end();
}

#[test]
fn a_packet_is_sent_again_only_when_asked() {
    let r = rig(0x88);
    r.sim.state.lock().unwrap().garble = 2;
    r.send(Cmd::JobV2(job(500), Box::new(laser(false)), 0.0, String::new()));
    r.wait("laser-console", "The job is stored");
    let f = r.sim.state.lock().unwrap().files[0].1.clone();
    assert_eq!(pilight_core::ruida_job::read(&f).unwrap().parts[0].moves.len(), 1000);
    r.end();
}

#[test]
fn frames_corner_to_corner_with_the_laser_off() {
    let r = rig(0x88);
    let path = vec![(850.0, 10.0), (880.0, 10.0), (880.0, 30.0), (850.0, 30.0), (850.0, 10.0)];
    r.send(Cmd::FrameV2(path, Box::new(laser(false)), 0.0));
    r.wait("laser-console", "Framing done.");
    {
        let s = r.sim.state.lock().unwrap();
        assert_eq!(s.orders.len(), 6, "to the first corner one axis at a time, then four sides");
        assert!(s.orders.iter().all(|o| o[2] == 2 && matches!(o[1], 0 | 1)), "only the jog buttons' laser-off moves");
        let at = s.at();
        assert!((at.0 - 50_000.0).abs() <= 100.0 && (at.1 - 10_000.0).abs() <= 100.0, "back at the first corner: {at:?}");
        assert!(s.ran.is_empty());
    }
    // "done" comes a hair before the head rests, and until then the next frame is told to wait
    std::thread::sleep(Duration::from_millis(400));
    r.send(Cmd::FrameV2(vec![(-5.0, 0.0), (10.0, 10.0)], Box::new(laser(false)), 0.0));
    r.wait("laser-alert", "off the work area");
    // Stop in the middle of a long one
    r.send(Cmd::FrameV2(vec![(0.0, 0.0), (900.0, 600.0)], Box::new(laser(false)), 0.0));
    r.wait_for("the long frame under way", || r.sim.state.lock().unwrap().orders.len() == 7);
    r.send(Cmd::Stop);
    r.wait("laser-console", "Stopped.");
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(r.sim.state.lock().unwrap().orders.last().unwrap(), &vec![0xD8, 0x01], "nothing moves after Stop");
    r.end();
}

#[test]
fn jogs_stay_on_the_bed_and_gcode_is_refused() {
    let r = rig(0x88);
    r.wait("laser-status", "\"hasPos\":true");
    r.send(Cmd::Line("$J=G91 G21 X10.000 Y-5.000 F6000".into()));
    r.wait_for("the jog", || r.sim.state.lock().unwrap().at() == (10_000.0, 0.0));
    let orders = r.sim.state.lock().unwrap().orders.clone();
    assert_eq!(orders.len(), 1, "Y is at the edge already");
    assert_eq!(orders[0][..3], [0xD9, 0x00, 0x02]);
    r.send(Cmd::Line("G1 X100 S1000".into()));
    r.wait("laser-console", "doesn't take G-code");
    r.wait("laser-status", "\"Idle\",\"x\":890.0");
    r.send(Cmd::Line("$H".into()));
    r.wait("laser-console", "Homed.");
    assert_eq!(r.sim.state.lock().unwrap().at(), (0.0, 0.0));
    r.end();
}

#[test]
fn a_stop_that_is_not_heard_is_shown_at_once() {
    let r = rig(0x88);
    r.sim.state.lock().unwrap().deaf = true;
    r.send(Cmd::Stop);
    r.wait("laser-alert", "Stop it at the laser now");
    r.wait("laser-closed", "");
    r.end();
}

#[test]
fn a_scan_finds_the_laser() {
    let back = free_port();
    let sim = Sim::start(0, back, 0x11, (1300.0, 900.0), false).unwrap();
    let here = ["127.0.0.1".parse().unwrap()];
    let found = scan_on(&here, sim.port, back).unwrap();
    assert_eq!(found, [("127.0.0.1".to_string(), "Ruida controller (card 6510, 1300 × 900 mm)".to_string())]);
    // another program on the port Ruidas answer to: said, not "none found"
    let _other = UdpSocket::bind(("0.0.0.0", back)).unwrap();
    assert!(scan_on(&here, sim.port, back).is_err());
}

#[test]
fn a_job_it_cannot_do_is_refused_aloud() {
    let r = rig(0x88);
    let mut deep = job(1);
    deep.sections[0].depth = 1.0;
    r.send(Cmd::JobV2(deep, Box::new(laser(false)), 0.0, String::new()));
    r.wait("laser-alert", "focus");
    r.wait("laser-upload", "failed");
    assert!(r.sim.state.lock().unwrap().files.is_empty());
    r.end();
}

#[test]
fn on_usb_a_job_is_stored_then_followed_from_the_panel() {
    let r = rig_usb(0x88, None);
    r.wait("laser-console", "Connected to a Ruida controller (card 6510, 900 × 600 mm) at /dev/cu.usbserial-test (key 88).");
    r.send(Cmd::JobV2(job(2000), Box::new(laser(false)), 0.0, String::new()));
    r.wait("laser-console", "The job is stored on the laser as PL");
    {
        let s = r.sim.state.lock().unwrap();
        assert_eq!((s.files.len(), s.ran.len()), (1, 0), "stored, and nothing runs by itself");
        let f = pilight_core::ruida_job::read(&s.files[0].1).unwrap();
        assert!(f.ended && f.absolute);
        assert_eq!(f.parts[0].moves.len(), 4000, "every move arrived, once");
    }
    r.sim.state.lock().unwrap().press_start(0.8);
    r.wait("laser-console", "The job is running.");
    r.wait("laser-console", "The job ended after");
    r.end();
}

#[test]
fn on_usb_jogs_frames_pause_and_stop() {
    let r = rig_usb(0x11, Some(0x11));
    r.wait("laser-status", "\"hasPos\":true");
    r.send(Cmd::Line("$J=G91 G21 X10.000 Y0 F6000".into()));
    r.wait_for("the jog", || r.sim.state.lock().unwrap().at() == (10_000.0, 0.0));
    r.wait("laser-status", "\"Idle\",\"x\":890.0");
    r.send(Cmd::FrameV2(vec![(850.0, 10.0), (880.0, 10.0), (880.0, 30.0)], Box::new(laser(false)), 0.0));
    r.wait("laser-console", "Framing done.");
    std::thread::sleep(Duration::from_millis(400)); // until the head rests
    r.send(Cmd::JobV2(job(3), Box::new(laser(true)), 0.0, String::new()));
    r.wait("laser-console", "The job is running.");
    r.send(Cmd::Realtime(b'!'));
    r.wait("laser-status", "\"Hold\"");
    r.send(Cmd::Stop);
    r.wait("laser-console", "Stopped.");
    let s = r.sim.state.lock().unwrap();
    assert_eq!(s.ran.len(), 1);
    assert!(s.orders.ends_with(&[vec![0xD8, 0x02], vec![0xD8, 0x01]]), "{:02x?}", s.orders);
    drop(s);
    r.end();
}

#[test]
fn on_usb_the_key_is_never_guessed() {
    // a controller on another key doesn't answer key 88, and PiLight sends nothing else: it says where to choose it
    let (sim, end) = Sim::usb(0x11, (900.0, 600.0));
    let e = usb_link(Box::new(end), "/dev/cu.usbserial-test", None).err().unwrap();
    assert!(e.contains("No Ruida answered on /dev/cu.usbserial-test") && e.contains("Controller key"), "{e}");
    assert!(sim.state.lock().unwrap().orders.is_empty() && sim.state.lock().unwrap().files.is_empty());
    // nothing at all on the port
    let (sim, end) = Sim::usb(0x88, (900.0, 600.0));
    sim.state.lock().unwrap().deaf = true;
    let e = usb_link(Box::new(end), "/dev/cu.usbserial-test", None).err().unwrap();
    assert!(e.contains("didn't answer"), "{e}");
}

#[test]
fn on_usb_a_stop_that_is_not_heard_is_shown_at_once() {
    let r = rig_usb(0x88, None);
    r.sim.state.lock().unwrap().deaf = true;
    r.send(Cmd::Stop);
    r.wait("laser-alert", "Stop it at the laser now");
    r.end();
}

#[test]
fn the_head_is_reported_where_the_design_has_it() {
    // a Ruida counts from the rear right, a design from the top left: Current position puts the job where the head is
    let r = rig(0x88);
    r.wait("laser-status", "\"hasPos\":true");
    r.send(Cmd::Line("$J=G91 G21 X200.000 F30000".into()));
    r.wait("laser-status", "\"Idle\",\"x\":700.0,\"y\":0.0,\"mx\":200.0");
    assert_eq!(laser(false).to_machine(700.0, 0.0), (200.0, 0.0));
    r.end();
}

#[test]
fn an_outline_frame_goes_one_axis_at_a_time_when_the_laser_wants_that() {
    let slope = || vec![(850.0, 10.0), (870.0, 10.0), (860.0, 30.0), (850.0, 10.0)];
    let r = rig(0x88);
    r.send(Cmd::FrameV2(slope(), Box::new(laser(false)), 0.0));
    r.wait("laser-console", "Framing done.");
    assert_eq!(r.sim.state.lock().unwrap().orders.iter().filter(|o| o[..3] == [0xD9, 0x10, 0x00]).count(), 2, "both slanted sides");
    r.end();
    let r = rig(0x88);
    r.sim.state.lock().unwrap().no_xy = true;
    r.send(Cmd::FrameV2(slope(), Box::new(laser(false)), 0.0));
    r.wait("laser-console", "one axis at a time");
    r.wait("laser-console", "Framing done.");
    assert_eq!(r.sim.state.lock().unwrap().orders.iter().filter(|o| o[1] == 0x10).count(), 1, "tried once");
    r.end();
}

#[test]
fn a_frame_from_the_head_goes_back_there() {
    let r = rig(0x88);
    let mut m = laser(false);
    m.start_from = pilight_core::machine::StartFrom { mode: pilight_core::machine::StartMode::Current, anchor: 4, head_x: 865.0, head_y: 20.0, ..Default::default() };
    r.send(Cmd::FrameV2(vec![(850.0, 10.0), (880.0, 10.0), (880.0, 30.0), (850.0, 30.0), (850.0, 10.0)], Box::new(m), 0.0));
    r.wait("laser-console", "Framing done.");
    let at = r.sim.state.lock().unwrap().at();
    assert!((at.0 - 35_000.0).abs() <= 100.0 && (at.1 - 20_000.0).abs() <= 100.0, "back at the middle: {at:?}");
    r.end();
}

#[test]
fn a_frame_that_does_not_move_says_so() {
    let r = rig(0x88);
    r.sim.state.lock().unwrap().stuck = true;
    r.send(Cmd::FrameV2(vec![(850.0, 10.0), (880.0, 10.0)], Box::new(laser(false)), 0.0));
    r.wait("laser-alert", "didn't make the frame's move");
    assert_eq!(r.sim.state.lock().unwrap().orders.last().unwrap(), &vec![0xD8, 0x01], "and it's stopped");
    r.end();
}
