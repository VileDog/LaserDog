//! The session runner (`run`) and a session on it end to end: the GRBL session on the virtual laser, as the app
//! runs it, and a stand-in session that records what the runner calls.

use super::*;
use std::sync::atomic::AtomicU64;
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};
use tauri::test::MockRuntime;
use tauri::Listener;

type Mock = MockRuntime;

/// Every event of these names the app emits, as (name, payload), in order.
fn record(app: &AppHandle<Mock>, names: &[&'static str]) -> Arc<Mutex<Vec<(String, String)>>> {
    let log = Arc::new(Mutex::new(Vec::new()));
    for &n in names {
        let log = log.clone();
        app.listen_any(n, move |e| log.lock().unwrap().push((n.to_string(), e.payload().to_string())));
    }
    log
}

/// Wait until `ok` holds for the events so far (at most 10 s).
fn wait_for(log: &Arc<Mutex<Vec<(String, String)>>>, ok: impl Fn(&[(String, String)]) -> bool) -> bool {
    let end = Instant::now() + Duration::from_secs(10);
    while Instant::now() < end {
        if ok(&log.lock().unwrap()) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    false
}

fn console_has(ev: &[(String, String)], text: &str) -> bool {
    ev.iter().any(|(n, p)| n == "laser-console" && p.contains(text))
}

#[test]
fn a_job_on_the_virtual_laser_runs_to_the_end() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log = record(&h, &["laser-console", "laser-progress", "laser-closed"]);
    let machine: Machine = serde_json::from_str(r#"{"bedW":100,"bedH":100,"maxRate":6000}"#).unwrap();
    // 50× real time, so a small square takes a moment
    let speed = Arc::new(AtomicU64::new(50.0f64.to_bits()));
    let link: Box<dyn Link> = Box::new(crate::link::VirtualLink::new(100.0, 100.0, 6000.0, speed, Box::new(|_| {})));
    let (tx, rx) = channel();
    let h2 = h.clone();
    let t = std::thread::spawn(move || run_grbl(h2, link, machine, rx, Flow::grbl()));
    let job: Vec<String> = ["G90", "M4 S0", "G0 X10 Y10", "G1 X20 Y10 S100 F3000", "G1 X20 Y20", "G1 X10 Y20", "G1 X10 Y10", "M5"].iter().map(|s| s.to_string()).collect();
    tx.send(Cmd::Job(job)).unwrap();
    assert!(wait_for(&log, |ev| console_has(ev, "Job complete")), "the job finishes: {:?}", log.lock().unwrap());
    // its last progress goes out just after that message
    assert!(wait_for(&log, |ev| ev.iter().any(|(n, p)| n == "laser-progress" && p.contains("\"running\":false"))));
    let ev = log.lock().unwrap().clone();
    assert!(console_has(&ev, "Connected via virtual laser"));
    assert!(console_has(&ev, "Job started: 8 lines"));
    assert!(ev.iter().any(|(n, p)| n == "laser-progress" && p.contains("\"running\":false") && p.contains("\"acked\":8")), "the last progress says all 8 lines were taken");
    tx.send(Cmd::Disconnect).unwrap();
    t.join().unwrap();
    let ev = log.lock().unwrap().clone();
    let last_two: Vec<&str> = ev.iter().rev().take(2).map(|(n, _)| n.as_str()).collect();
    assert_eq!(last_two, ["laser-console", "laser-closed"], "closed, then \"Disconnected.\"");
    assert!(ev.last().unwrap().1.contains("Disconnected."));
}

#[test]
fn the_virtual_laser_homes() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log = record(&h, &["laser-console", "laser-status"]);
    let machine: Machine = serde_json::from_str(r#"{"bedW":100,"bedH":100,"maxRate":6000}"#).unwrap();
    let speed = Arc::new(AtomicU64::new(1.0f64.to_bits()));
    let link: Box<dyn Link> = Box::new(crate::link::VirtualLink::new(100.0, 100.0, 6000.0, speed, Box::new(|_| {})));
    let (tx, rx) = channel();
    let h2 = h.clone();
    let t = std::thread::spawn(move || run_grbl(h2, link, machine, rx, Flow::grbl()));
    tx.send(Cmd::Line("$J=G91 G21 X80 Y40 F6000".into())).unwrap();
    assert!(wait_for(&log, |ev| ev.iter().any(|(n, p)| n == "laser-status" && p.contains("\"Jog\""))));
    assert!(wait_for(&log, |ev| ev.last().is_some_and(|(n, p)| n == "laser-status" && p.contains("\"Idle\""))));
    tx.send(Cmd::Line("$H".into())).unwrap();
    assert!(wait_for(&log, |ev| ev.iter().any(|(n, p)| n == "laser-status" && p.contains("\"Home\""))), "it's seen homing");
    assert!(wait_for(&log, |ev| ev.last().is_some_and(|(n, p)| n == "laser-status" && p.contains("\"Idle\""))), "then it's idle");
    assert!(!console_has(&log.lock().unwrap(), "error:"));
    tx.send(Cmd::Disconnect).unwrap();
    t.join().unwrap();
}

/// Speed and power changed during a job are told to the app, and the next job starts at 100% again (PiLight#163). A held
/// arrow's jogs show in the Console once (PiLight#178).
#[test]
fn overrides_last_one_job_and_held_jogs_show_once() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log = record(&h, &["laser-console", "laser-status", "laser-progress"]);
    let machine: Machine = serde_json::from_str(r#"{"bedW":100,"bedH":100,"maxRate":6000}"#).unwrap();
    let speed = Arc::new(AtomicU64::new(1.0f64.to_bits()));
    let link: Box<dyn Link> = Box::new(crate::link::VirtualLink::new(100.0, 100.0, 6000.0, speed, Box::new(|_| {})));
    let (tx, rx) = channel();
    let h2 = h.clone();
    let t = std::thread::spawn(move || run_grbl(h2, link, machine, rx, Flow::grbl()));
    for _ in 0..4 {
        tx.send(Cmd::Line("$J=G91 G21 X2.000 Y0.000 F1200".into())).unwrap();
    }
    assert!(wait_for(&log, |ev| ev.iter().any(|(n, p)| n == "laser-status" && p.contains("\"Jog\""))));
    assert!(wait_for(&log, |ev| ev.last().is_some_and(|(n, p)| n == "laser-status" && p.contains("\"Idle\"") && p.contains("\"mx\":8"))), "all four ran");
    assert_eq!(log.lock().unwrap().iter().filter(|(n, p)| n == "laser-console" && p.contains("$J=")).count(), 1);
    let last = |ev: &[(String, String)], o: &str| ev.iter().rev().find(|(n, _)| n == "laser-status").is_some_and(|(_, p)| p.contains(o));
    tx.send(Cmd::Job(vec!["G90".into(), "M3 S50".into(), "G1 X20 F1200".into()])).unwrap();
    assert!(wait_for(&log, |ev| last(ev, "\"Run\"")));
    tx.send(Cmd::Realtime(0x91)).unwrap();
    tx.send(Cmd::Realtime(0x9b)).unwrap();
    assert!(wait_for(&log, |ev| last(ev, "\"overrides\":[110,90]")));
    assert!(wait_for(&log, |ev| console_has(ev, "Job complete")));
    assert!(last(&log.lock().unwrap(), "\"overrides\":[110,90]"), "the laser keeps them until then");
    tx.send(Cmd::Job(vec!["G1 X40 F1200".into()])).unwrap();
    assert!(wait_for(&log, |ev| last(ev, "\"overrides\":[100,100]") && last(ev, "\"Run\"")));
    tx.send(Cmd::Disconnect).unwrap();
    t.join().unwrap();
}

#[test]
fn stop_on_the_virtual_laser_ends_the_job() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log = record(&h, &["laser-console", "laser-progress"]);
    let machine: Machine = serde_json::from_str(r#"{"bedW":100,"bedH":100,"maxRate":6000}"#).unwrap();
    // real time: a long job, stopped early
    let speed = Arc::new(AtomicU64::new(1.0f64.to_bits()));
    let link: Box<dyn Link> = Box::new(crate::link::VirtualLink::new(100.0, 100.0, 6000.0, speed, Box::new(|_| {})));
    let (tx, rx) = channel();
    let h2 = h.clone();
    let t = std::thread::spawn(move || run_grbl(h2, link, machine, rx, Flow::grbl()));
    let job: Vec<String> = (0..200).map(|i| format!("G1 X{} Y{} S50 F600", 10 + i % 80, 10 + (i * 7) % 80)).collect();
    tx.send(Cmd::Job(job)).unwrap();
    assert!(wait_for(&log, |ev| ev.iter().any(|(n, p)| n == "laser-progress" && p.contains("\"running\":true"))));
    tx.send(Cmd::Stop).unwrap();
    assert!(wait_for(&log, |ev| console_has(ev, "Stopped (soft reset).")));
    assert!(wait_for(&log, |ev| ev.iter().any(|(n, p)| n == "laser-progress" && p.contains("\"running\":false"))));
    assert!(!console_has(&log.lock().unwrap(), "Job complete"), "a stopped job isn't reported complete");
    drop(tx); // the app going away ends the session too
    t.join().unwrap();
}

/// Records what the runner calls, and quits from `poll` when told to.
struct Stand {
    calls: Arc<Mutex<Vec<String>>>,
    quit_after: Option<usize>,
    polls: usize,
}

impl Session<Mock> for Stand {
    fn line(&mut self, _h: &Host<Mock>, l: String) {
        self.calls.lock().unwrap().push(format!("line {l}"));
    }
    fn stop(&mut self, _h: &Host<Mock>) {
        self.calls.lock().unwrap().push("stop".into());
    }
    fn prompt_ok(&mut self, _h: &Host<Mock>) {
        self.calls.lock().unwrap().push("prompt_ok".into());
    }
    fn photo(&mut self, _h: &Host<Mock>, camera: String, _t: f64) -> Next {
        self.calls.lock().unwrap().push(format!("photo {camera}"));
        if camera == "quit" { Next::Quit } else { Next::Go }
    }
    fn poll(&mut self, _h: &Host<Mock>) -> Next {
        self.polls += 1;
        std::thread::sleep(Duration::from_millis(1));
        if self.quit_after.is_some_and(|n| self.polls >= n) { Next::Quit } else { Next::Go }
    }
    fn close(&mut self, _h: &Host<Mock>) {
        self.calls.lock().unwrap().push("close".into());
    }
}

#[test]
fn the_runner_hands_each_command_to_its_method_in_order_and_closes_once() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log = record(&h, &["laser-console", "laser-closed"]);
    let calls = Arc::new(Mutex::new(Vec::new()));
    let (tx, rx) = channel();
    for c in [Cmd::Line("G0 X1".into()), Cmd::Realtime(b'?'), Cmd::PromptOk, Cmd::Stop, Cmd::CameraSnap("far".into(), 0.0), Cmd::Disconnect, Cmd::Line("never".into())] {
        tx.send(c).unwrap();
    }
    let mut s = Stand { calls: calls.clone(), quit_after: None, polls: 0 };
    run(&h, &rx, &mut s);
    // realtime isn't taken by this session: the default ignores it; nothing after Disconnect is handled
    assert_eq!(*calls.lock().unwrap(), ["line G0 X1", "prompt_ok", "stop", "photo far", "close"]);
    assert!(wait_for(&log, |ev| ev.len() == 2));
    let ev = log.lock().unwrap().clone();
    assert_eq!(ev[0].0, "laser-closed");
    assert!(ev[1].1.contains("Disconnected."));
}

#[test]
fn a_method_or_poll_can_end_the_connection() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    // a method says Quit (the X1's lid wait heard Disconnect): the rest of the queue isn't handled
    let calls = Arc::new(Mutex::new(Vec::new()));
    let (tx, rx) = channel();
    tx.send(Cmd::CameraSnap("quit".into(), 0.0)).unwrap();
    tx.send(Cmd::Stop).unwrap();
    run(&h, &rx, &mut Stand { calls: calls.clone(), quit_after: None, polls: 0 });
    assert_eq!(*calls.lock().unwrap(), ["photo quit", "close"]);
    // poll says Quit (the connection was lost), with the app still connected
    let calls = Arc::new(Mutex::new(Vec::new()));
    let (_tx, rx) = channel::<Cmd>();
    let mut s = Stand { calls: calls.clone(), quit_after: Some(3), polls: 0 };
    run(&h, &rx, &mut s);
    assert_eq!(s.polls, 3);
    assert_eq!(*calls.lock().unwrap(), ["close"]);
}

/// The connection number an event carries (`Tagged`), from its JSON.
fn session_of(payload: &str) -> u64 {
    serde_json::from_str::<serde_json::Value>(payload).unwrap()["session"].as_u64().unwrap()
}

#[test]
fn two_virtual_lasers_run_at_once_and_their_events_say_which_is_which() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log = record(&h, &["laser-console", "laser-progress", "laser-closed"]);
    // two connections, as two laser tabs make them: numbers 7 and 9, each on its own thread
    let start = |id: u64, side: u32| {
        let machine: Machine = serde_json::from_str(r#"{"bedW":100,"bedH":100,"maxRate":6000}"#).unwrap();
        let speed = Arc::new(AtomicU64::new(50.0f64.to_bits()));
        let link: Box<dyn Link> = Box::new(crate::link::VirtualLink::new(100.0, 100.0, 6000.0, speed, Box::new(|_| {})));
        let (tx, rx) = channel();
        let h2 = h.clone();
        let t = std::thread::spawn(move || {
            THIS_SESSION.with(|g| g.set(id));
            run_grbl(h2, link, machine, rx, Flow::grbl())
        });
        let s = side;
        let job: Vec<String> =
            ["G90".into(), "M4 S0".into(), "G0 X10 Y10".into(), format!("G1 X{s} Y10 S100 F3000"), format!("G1 X{s} Y{s}"), "G1 X10 Y10".into(), "M5".into()].into();
        tx.send(Cmd::Job(job)).unwrap();
        (tx, t)
    };
    let (tx7, t7) = start(7, 30);
    let (tx9, t9) = start(9, 60);
    let done = |id: u64| move |ev: &[(String, String)]| ev.iter().any(|(n, p)| n == "laser-console" && p.contains("Job complete") && session_of(p) == id);
    assert!(wait_for(&log, done(7)), "laser 7 finishes: {:?}", log.lock().unwrap());
    assert!(wait_for(&log, done(9)), "laser 9 finishes: {:?}", log.lock().unwrap());
    // both ran at once: each one's progress started before the other's job was complete
    let ev = log.lock().unwrap().clone();
    let first = |id: u64, f: &dyn Fn(&str) -> bool| ev.iter().position(|(_, p)| session_of(p) == id && f(p)).unwrap();
    let running = |p: &str| p.contains("\"running\":true");
    let complete = |p: &str| p.contains("Job complete");
    assert!(first(7, &running) < first(9, &complete) && first(9, &running) < first(7, &complete), "the two jobs overlap");
    // every event is one of the two connections', and each says its own job's size
    assert!(ev.iter().all(|(_, p)| [7, 9].contains(&session_of(p))));
    assert!(ev.iter().any(|(_, p)| session_of(p) == 7 && p.contains("Job started: 7 lines")));
    assert!(ev.iter().any(|(_, p)| session_of(p) == 9 && p.contains("Job started: 7 lines")));
    // one disconnecting leaves the other connected
    tx7.send(Cmd::Disconnect).unwrap();
    t7.join().unwrap();
    assert!(wait_for(&log, |ev| ev.iter().any(|(n, p)| n == "laser-closed" && session_of(p) == 7)));
    assert!(!log.lock().unwrap().iter().any(|(n, p)| n == "laser-closed" && session_of(p) == 9), "laser 9 is still connected");
    tx9.send(Cmd::Line("G0 X5 Y5".into())).unwrap();
    tx9.send(Cmd::Disconnect).unwrap();
    t9.join().unwrap();
    assert!(wait_for(&log, |ev| ev.iter().any(|(n, p)| n == "laser-closed" && session_of(p) == 9)));
}

#[test]
fn a_command_thread_speaks_for_a_connection_only_while_it_opens_it() {
    assert_eq!(THIS_SESSION.with(|g| g.get()), 0);
    {
        let _a = AsSession::new(42);
        assert_eq!(THIS_SESSION.with(|g| g.get()), 42);
    }
    assert_eq!(THIS_SESSION.with(|g| g.get()), 0, "back to no connection after connecting");
}

/// The virtual laser, with everything written to it kept.
struct Wire {
    inner: crate::link::VirtualLink,
    sent: Arc<Mutex<Vec<u8>>>,
}
impl Link for Wire {
    fn describe(&self) -> String {
        self.inner.describe()
    }
    fn write_all(&mut self, b: &[u8]) -> std::io::Result<()> {
        self.sent.lock().unwrap().extend_from_slice(b);
        self.inner.write_all(b)
    }
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.inner.read(buf)
    }
}

#[test]
fn a_running_grbl_job_isnt_replaced_and_stops_with_the_connection() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log = record(&h, &["laser-console", "laser-progress"]);
    let machine: Machine = serde_json::from_str(r#"{"bedW":100,"bedH":100,"maxRate":6000}"#).unwrap();
    let speed = Arc::new(AtomicU64::new(1.0f64.to_bits()));
    let sent = Arc::new(Mutex::new(Vec::new()));
    let link: Box<dyn Link> = Box::new(Wire { inner: crate::link::VirtualLink::new(100.0, 100.0, 6000.0, speed, Box::new(|_| {})), sent: sent.clone() });
    let (tx, rx) = channel();
    let h2 = h.clone();
    let t = std::thread::spawn(move || run_grbl(h2, link, machine, rx, Flow::grbl()));
    // constant power: the beam would stay on if the lines just ended
    let mut job: Vec<String> = vec!["M3 S0".into()];
    job.extend((0..200).map(|i| format!("G1 X{} Y{} S50 F600", 10 + i % 80, 10 + (i * 7) % 80)));
    tx.send(Cmd::Job(job)).unwrap();
    assert!(wait_for(&log, |ev| ev.iter().any(|(n, p)| n == "laser-progress" && p.contains("\"running\":true"))));
    // a second job, and a frame: refused
    tx.send(Cmd::Job(vec!["G0 X77.7".into()])).unwrap();
    tx.send(Cmd::Frame(vec!["G0 X88.8".into()])).unwrap();
    assert!(wait_for(&log, |ev| ev.iter().filter(|(n, p)| n == "laser-console" && p.contains("still busy")).count() == 2));
    tx.send(Cmd::Disconnect).unwrap();
    t.join().unwrap();
    let wire = sent.lock().unwrap().clone();
    assert_eq!(wire.last(), Some(&0x18), "the last thing sent is the reset");
    let text = String::from_utf8_lossy(&wire).to_string();
    assert!(!text.contains("X77.7") && !text.contains("X88.8"));
}

#[test]
fn an_idle_grbl_laser_isnt_reset_on_disconnect() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let machine: Machine = serde_json::from_str(r#"{"bedW":100,"bedH":100,"maxRate":6000}"#).unwrap();
    let sent = Arc::new(Mutex::new(Vec::new()));
    let link: Box<dyn Link> =
        Box::new(Wire { inner: crate::link::VirtualLink::new(100.0, 100.0, 6000.0, Arc::new(AtomicU64::new(1.0f64.to_bits())), Box::new(|_| {})), sent: sent.clone() });
    let (tx, rx) = channel();
    tx.send(Cmd::Disconnect).unwrap();
    run_grbl(h, link, machine, rx, Flow::grbl());
    assert!(!sent.lock().unwrap().contains(&0x18));
}

#[test]
fn stop_and_disconnect_are_heard_while_a_session_waits() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let (tx, rx) = channel();
    let host = Host { app: &h, rx: &rx };
    let mut heard = Heard::Nothing;
    heard.listen(&host, "busy");
    assert_eq!(heard, Heard::Nothing);
    tx.send(Cmd::Line("G0 X1".into())).unwrap();
    heard.listen(&host, "busy");
    assert_eq!(heard, Heard::Nothing, "other commands are refused");
    tx.send(Cmd::Stop).unwrap();
    heard.listen(&host, "busy");
    assert_eq!(heard, Heard::Stop);
    heard.listen(&host, "busy");
    assert_eq!(heard, Heard::Stop, "and remembered");
    tx.send(Cmd::Disconnect).unwrap();
    heard.listen(&host, "busy");
    assert_eq!(heard, Heard::Quit);
}

/// A laser that answers only what the test says: every line written is kept, and `says` is read back.
struct Scripted {
    sent: Arc<Mutex<Vec<u8>>>,
    says: Arc<Mutex<Vec<u8>>>,
}
impl Link for Scripted {
    fn describe(&self) -> String {
        "a scripted laser".into()
    }
    fn write_all(&mut self, b: &[u8]) -> std::io::Result<()> {
        self.sent.lock().unwrap().extend_from_slice(b);
        Ok(())
    }
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let mut s = self.says.lock().unwrap();
        let n = s.len().min(buf.len());
        buf[..n].copy_from_slice(&s[..n]);
        s.drain(..n);
        // let go first: sleeping with it, an idle Linux machine kept the test from ever saying anything
        drop(s);
        if n == 0 {
            std::thread::sleep(Duration::from_millis(2));
        }
        Ok(n)
    }
}

/// A failed homing: GRBL raises an alarm and resets, and `$H` is never answered. The next job is still seen to end.
#[test]
fn a_job_after_a_failed_homing_is_seen_to_end() {
    // the alarm alone, and a reset PiLight only sees the welcome line of
    for trouble in ["ALARM:8\r\n", "\r\nGrbl 1.1f ['$' for help]\r\n"] {
        let app = tauri::test::mock_app();
        let h = app.handle().clone();
        let log = record(&h, &["laser-console", "laser-progress"]);
        let (sent, says) = (Arc::new(Mutex::new(Vec::new())), Arc::new(Mutex::new(Vec::new())));
        let link: Box<dyn Link> = Box::new(Scripted { sent: sent.clone(), says: says.clone() });
        let (tx, rx) = channel();
        let t = std::thread::spawn(move || run_grbl(h, link, Machine::default(), rx, Flow::grbl()));
        let say = |s: &str| says.lock().unwrap().extend_from_slice(s.as_bytes());
        let wrote = |what: &str| {
            let t0 = Instant::now();
            while t0.elapsed() < Duration::from_secs(5) {
                if String::from_utf8_lossy(&sent.lock().unwrap()).contains(what) {
                    return true;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            false
        };
        say("\r\nGrbl 1.1f ['$' for help]\r\n");
        assert!(wait_for(&log, |ev| console_has(ev, "Grbl 1.1f")));
        tx.send(Cmd::Line("$H".into())).unwrap();
        assert!(wrote("$H\n"));
        say(trouble);
        say("[MSG:Reset to continue]\r\n");
        assert!(wait_for(&log, |ev| console_has(ev, "Reset to continue")));
        tx.send(Cmd::Job(vec!["G0 X1".into(), "G0 X2".into()])).unwrap();
        assert!(wrote("G0 X2\n"));
        say("ok\r\nok\r\n<Idle|MPos:2,0,0>\r\n<Idle|MPos:2,0,0>\r\n");
        assert!(wait_for(&log, |ev| console_has(ev, "Job complete")), "{trouble:?}: {:?}", log.lock().unwrap());
        tx.send(Cmd::Disconnect).unwrap();
        t.join().unwrap();
    }
}

/// The laser restarts in the middle of a job (a brown-out): the job has stopped, and says so.
#[test]
fn a_laser_that_restarts_ends_its_job() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log = record(&h, &["laser-console", "laser-progress"]);
    let (sent, says) = (Arc::new(Mutex::new(Vec::new())), Arc::new(Mutex::new(Vec::new())));
    let link: Box<dyn Link> = Box::new(Scripted { sent: sent.clone(), says: says.clone() });
    let (tx, rx) = channel();
    let t = std::thread::spawn(move || run_grbl(h, link, Machine::default(), rx, Flow::grbl()));
    tx.send(Cmd::Job((0..200).map(|i| format!("G1 X{i} S100 F600")).collect())).unwrap();
    assert!(wait_for(&log, |ev| ev.iter().any(|(n, p)| n == "laser-progress" && p.contains("\"running\":true"))));
    says.lock().unwrap().extend_from_slice(b"ok\r\n\r\nGrbl 1.1f ['$' for help]\r\n");
    assert!(wait_for(&log, |ev| console_has(ev, "restarted") && ev.iter().any(|(n, p)| n == "laser-progress" && p.contains("\"running\":false"))));
    let n = sent.lock().unwrap().iter().filter(|b| **b == b'G').count();
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(sent.lock().unwrap().iter().filter(|b| **b == b'G').count(), n, "nothing more of it is sent");
    tx.send(Cmd::Disconnect).unwrap();
    t.join().unwrap();
}

/// A line whose answer got lost: once the laser has been idle for a while, the job is over all the same.
#[test]
fn a_lost_answer_doesnt_keep_a_job_running() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log = record(&h, &["laser-console", "laser-progress", "laser-alert"]);
    let says = Arc::new(Mutex::new(Vec::new()));
    let link: Box<dyn Link> = Box::new(Scripted { sent: Default::default(), says: says.clone() });
    let (tx, rx) = channel();
    let t = std::thread::spawn(move || run_grbl(h, link, Machine::default(), rx, Flow::grbl()));
    tx.send(Cmd::Job(vec!["G0 X1".into(), "G0 X2".into()])).unwrap();
    assert!(wait_for(&log, |ev| console_has(ev, "Job started")));
    let t0 = Instant::now();
    let mut first = true;
    while t0.elapsed() < Duration::from_secs(30) && !console_has(&log.lock().unwrap(), "Job complete") {
        says.lock().unwrap().extend_from_slice(if first { b"ok\r\n<Idle|MPos:2,0,0>\r\n" } else { b"<Idle|MPos:2,0,0>\r\n" });
        first = false;
        std::thread::sleep(Duration::from_millis(150));
    }
    let ev = log.lock().unwrap().clone();
    assert!(console_has(&ev, "never answered 1 line;") && console_has(&ev, "Job complete"), "{ev:?}");
    let alerts: Vec<_> = ev.iter().filter(|(n, _)| n == "laser-alert").collect();
    assert!(alerts.len() == 1 && alerts[0].1.contains("lines may be missing"), "the user is told once: {alerts:?}");
    assert!(t0.elapsed() > Duration::from_secs(19), "not before a pause in the job could be over");
    tx.send(Cmd::Disconnect).unwrap();
    t.join().unwrap();
}

/// A refused move ends the job (the laser is reset, and nothing more is sent); a refused air assist line doesn't.
#[test]
fn a_refused_move_stops_the_job() {
    for (refused, stops) in [("G1 X5 S100 F600", true), ("M8", false)] {
        let app = tauri::test::mock_app();
        let h = app.handle().clone();
        let log = record(&h, &["laser-console", "laser-progress"]);
        let (sent, says) = (Arc::new(Mutex::new(Vec::new())), Arc::new(Mutex::new(Vec::new())));
        let link: Box<dyn Link> = Box::new(Scripted { sent: sent.clone(), says: says.clone() });
        let (tx, rx) = channel();
        let t = std::thread::spawn(move || run_grbl(h, link, Machine::default(), rx, Flow::grbl()));
        let mut job = vec!["G90".to_string(), refused.to_string()];
        job.extend((0..200).map(|i| format!("G1 X{i} Y7")));
        tx.send(Cmd::Job(job)).unwrap();
        assert!(wait_for(&log, |ev| console_has(ev, "Job started")));
        says.lock().unwrap().extend_from_slice(b"ok\r\nerror:20\r\nok\r\n");
        assert!(wait_for(&log, |ev| console_has(ev, "error:20 (job line 2)")));
        std::thread::sleep(Duration::from_millis(150));
        let reset = sent.lock().unwrap().contains(&0x18);
        let ended = log.lock().unwrap().iter().any(|(n, p)| n == "laser-progress" && p.contains("\"running\":false"));
        assert_eq!((reset, ended), (stops, stops), "{refused}");
        let lines = || sent.lock().unwrap().iter().filter(|b| **b == b'Y').count();
        let n = lines();
        says.lock().unwrap().extend_from_slice(b"ok\r\nok\r\nok\r\n");
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(lines() > n, !stops, "{refused}: the rest is sent only if the job goes on");
        assert!(!console_has(&log.lock().unwrap(), "Job complete"));
        tx.send(Cmd::Disconnect).unwrap();
        t.join().unwrap();
    }
}

/// The unlock after Stop is sent again while the laser stays locked (an Ortur drops the first one), a few times at most,
/// and never for a new alarm.
#[test]
fn the_unlock_after_stop_is_sent_until_it_works() {
    for (then, want) in [("unlocks", 2), ("stays locked", 4), ("new alarm", 1)] {
        let app = tauri::test::mock_app();
        let h = app.handle().clone();
        let log = record(&h, &["laser-console"]);
        let (sent, says) = (Arc::new(Mutex::new(Vec::new())), Arc::new(Mutex::new(Vec::new())));
        let link: Box<dyn Link> = Box::new(Scripted { sent: sent.clone(), says: says.clone() });
        let (tx, rx) = channel();
        let t = std::thread::spawn(move || run_grbl(h, link, Machine::default(), rx, Flow::grbl()));
        let unlocks = || String::from_utf8_lossy(&sent.lock().unwrap()).matches("$X").count();
        tx.send(Cmd::Stop).unwrap();
        assert!(wait_for(&log, |ev| console_has(ev, "Stopped")));
        says.lock().unwrap().extend_from_slice(b"ALARM:3\r\nGrbl 1.1f ['$' for help]\r\n");
        assert!(wait_for(&log, |_| unlocks() == 1), "sent once GRBL is back");
        if then == "new alarm" {
            says.lock().unwrap().extend_from_slice(b"ALARM:1\r\n");
        }
        let t0 = Instant::now();
        while t0.elapsed() < Duration::from_millis(3200) {
            let free = then == "unlocks" && unlocks() == 2;
            says.lock().unwrap().extend_from_slice(if free { b"<Idle|MPos:0,0,0>\r\n" } else { b"<Alarm:3|MPos:0,0,0>\r\n" });
            std::thread::sleep(Duration::from_millis(100));
        }
        assert_eq!(unlocks(), want, "{then}");
        tx.send(Cmd::Disconnect).unwrap();
        t.join().unwrap();
    }
}

/// A refused line typed in the Console during a job isn't the job's: the job goes on.
#[test]
fn a_refused_console_line_doesnt_stop_the_job() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log = record(&h, &["laser-console", "laser-progress"]);
    let (sent, says) = (Arc::new(Mutex::new(Vec::new())), Arc::new(Mutex::new(Vec::new())));
    let link: Box<dyn Link> = Box::new(Scripted { sent: sent.clone(), says: says.clone() });
    let (tx, rx) = channel();
    let t = std::thread::spawn(move || run_grbl(h, link, Machine::default(), rx, Flow::grbl()));
    tx.send(Cmd::Line("G1 Q5".into())).unwrap();
    tx.send(Cmd::Job(vec!["G0 X1".into(), "G0 X2".into()])).unwrap();
    assert!(wait_for(&log, |ev| console_has(ev, "Job started")));
    says.lock().unwrap().extend_from_slice(b"error:20\r\nok\r\nok\r\n<Idle|MPos:2,0,0>\r\n<Idle|MPos:2,0,0>\r\n");
    assert!(wait_for(&log, |ev| console_has(ev, "Job complete")), "{:?}", log.lock().unwrap());
    assert!(!sent.lock().unwrap().contains(&0x18));
    tx.send(Cmd::Disconnect).unwrap();
    t.join().unwrap();
}
