//! Laser test, "Show PiLight how the manufacturer's app does it": record xTool Studio (or another app) talking to the
//! laser, so a tester can send what the manufacturer's app does for a model PiLight doesn't know yet.
//!
//! PiLight runs the recorder (`xtool::capture`) on 127.0.0.1 on the laser's ports. On a Mac, a temporary pf rule
//! (set with the system's own password prompt) sends this user's connections to the laser's address into it,
//! whatever address the manufacturer's app has stored. The rule only catches the usual ephemeral source ports
//! (49152–65535); the recorder reaches the laser from ports 40000–40999, so its own link goes straight through.
//! The rule removes itself when the recording stops, when PiLight quits, or after 45 minutes.
//!
//! The raw recording holds the laser's pairing and session tokens, so it never leaves this computer: at the end it
//! is rewritten with WebSocket frames unmasked and every private value (connlog's list: tokens, serial numbers,
//! Wi-Fi…) overwritten with X of the same length, then zipped for the report, and the raw file is deleted.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::Value;

use crate::redact::{private_key, redact_text, stamp};

/// Where the recorder's own notes go (PiLight's connection log).
static NOTES: std::sync::OnceLock<fn(&str)> = std::sync::OnceLock::new();

pub fn set_notes(f: fn(&str)) {
    let _ = NOTES.set(f);
}

fn note(text: &str) {
    if let Some(f) = NOTES.get() {
        f(text);
    }
}

/// The ports xTool's apps use (newer xTools 28900; older ones 8080/8081/8087; camera and updates on others).
const PORTS: [u16; 6] = [28900, 8080, 8081, 8087, 8090, 8329];
/// Where the recorder's own connections to the laser come from (outside the redirected range).
const OWN_PORTS: (u16, u16) = (40000, 40999);
const ANCHOR: &str = "com.apple/pilight-capture";

struct Running {
    stop: Arc<AtomicBool>,
    log: Arc<xtool::capture::Log>,
    raw: PathBuf,
    host: String,
    started: Instant,
    pf_token: Option<String>,
    /// the local port the app was pointed at (`Way::Point`)
    listen: Option<u16>,
    /// a Ruida recording: unscrambled before blanking
    ruida: bool,
    threads: Vec<std::thread::JoinHandle<()>>,
    /// `Way::Listen`: the system's own network recording, and when ours started (seconds since 1970)
    pcap: Option<(PathBuf, f64)>,
}

impl Running {
    /// Bytes recorded so far.
    fn heard(&self) -> u64 {
        match &self.pcap {
            // after the file's 24-byte heading
            Some((p, _)) => std::fs::metadata(p).map_or(0, |m| m.len().saturating_sub(24)),
            None => self.log.bytes.load(Ordering::Relaxed),
        }
    }
}

static NOW: Mutex<Option<Running>> = Mutex::new(None);
/// The last finished recording (blanked and zipped), for the report.
static LAST: Mutex<Option<PathBuf>> = Mutex::new(None);
/// The same one as text, step by step.
static TEXT: Mutex<String> = Mutex::new(String::new());
/// A shorter copy for sending, when the recording is too big for the report service.
static SMALL: Mutex<Option<Vec<u8>>> = Mutex::new(None);
/// The report service takes 10 MB; a recording grows by a third on the way (base64).
pub const MOST_SENT: usize = 7 * 1024 * 1024;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub recording: bool,
    pub connections: u64,
    pub bytes: u64,
    pub seconds: u64,
    /// a finished recording is ready to go with the report
    pub ready: bool,
    /// the local port the manufacturer's app should connect to (`Way::Point`)
    pub listen: Option<u16>,
}

pub fn status() -> Status {
    let ready = LAST.lock().unwrap().as_ref().is_some_and(|p| p.exists());
    match NOW.lock().unwrap().as_ref() {
        Some(r) => Status {
            recording: true,
            connections: match &r.pcap {
                Some(_) => u64::from(r.heard() > 0),
                None => r.log.conns.load(Ordering::Relaxed),
            },
            bytes: r.heard(),
            seconds: r.started.elapsed().as_secs(),
            ready,
            listen: r.listen,
        },
        None => Status { recording: false, connections: 0, bytes: 0, seconds: 0, ready, listen: None },
    }
}

/// How the manufacturer's app's traffic reaches the recorder.
#[derive(serde::Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Way {
    /// The app is unchanged; a temporary system rule sends its connections to the laser into PiLight (Mac, password).
    Redirect,
    /// The tester points the app at 127.0.0.1 and the port PiLight shows; no password, any system.
    Point,
    /// A laser on USB serial: the tester adds it in the app as a network laser at 127.0.0.1 and the port PiLight
    /// shows; PiLight opens the USB port when the app connects and passes everything through.
    Serial,
    /// A Ruida on the network (UDP): the tester sets the laser's address in the app to 127.0.0.1.
    Ruida,
    /// The app is unchanged; the Mac's own network recorder (tcpdump, password) listens to everything between this
    /// computer and the laser. For lasers whose traffic isn't encrypted, on any port. Nothing is in between.
    Listen,
}

/// Start recording what apps on this computer send to the laser at `host`. `ports`: the laser's ports (xTool's
/// when empty). With `Way::Point`, PiLight listens on one local port and passes it on to the laser's first port.
/// The recording is kept in `dir`.
pub fn start(dir: &std::path::Path, host: &str, ports: &[u16], way: Way, baud: u32) -> Result<String, String> {
    if way == Way::Serial {
        return start_serial(dir, host, baud);
    }
    if way == Way::Listen {
        return start_listen(dir, host);
    }
    if way == Way::Ruida {
        use pilight_core::ruida::{UDP_FROM_LASER, UDP_TO_LASER};
        return start_ruida(dir, host, UDP_TO_LASER, UDP_TO_LASER, UDP_FROM_LASER);
    }
    start_in(dir, host, ports, way)
}

/// The local port the manufacturer's app connects to: `first` if it's free, so the app only needs the address, then
/// 4023…, then any. A Mac lets a program have a port below 1024 only on every address, so whoever accepts the
/// connections turns away anything that isn't this computer. Windows has no such rule, and listening on every address
/// there can bring up its firewall's question, so only a Mac does that.
fn local_listener(first: u16) -> Result<std::net::TcpListener, String> {
    [("127.0.0.1", first), ("0.0.0.0", first), ("127.0.0.1", 4023), ("127.0.0.1", 4024), ("127.0.0.1", 4025), ("127.0.0.1", 4026), ("127.0.0.1", 0)]
        .iter()
        .filter(|(a, p)| *a != "0.0.0.0" || (*p < 1024 && cfg!(target_os = "macos")))
        .find_map(|&(a, p)| std::net::TcpListener::bind((a, p)).ok())
        .ok_or_else(|| "Couldn't open a port for the manufacturer's app.".to_string())
}

/// Opens the laser's USB port (once per app connection).
type Opener = Box<dyn Fn() -> Result<Box<dyn serialport::SerialPort>, String> + Send>;

/// Record the manufacturer's app with a laser on USB serial (`port`, e.g. /dev/cu.usbserial-110 or COM3).
fn start_serial(dir: &std::path::Path, port: &str, baud: u32) -> Result<String, String> {
    let port = port.trim().to_string();
    if port.is_empty() {
        return Err("Recording needs the laser's USB port. Pick it in the Laser panel first.".into());
    }
    let p2 = port.clone();
    let open: Opener = Box::new(move || {
        serialport::new(&p2, baud).timeout(Duration::from_millis(20)).open().map_err(|e| format!("Couldn't open {p2}: {e}"))
    });
    start_bridge(dir, &format!("{port} ({baud} baud)"), open)
}

fn start_bridge(dir: &std::path::Path, label: &str, open: Opener) -> Result<String, String> {
    if NOW.lock().unwrap().is_some() {
        return Err("A recording is already running.".into());
    }
    // the port must be free and work now, so a problem shows here rather than when the app connects
    drop(open().map_err(|e| format!("{e}. Is another app (or PiLight) connected to the laser? Disconnect it and try again."))?);
    let raw = dir.join(format!("recording-{}.jsonl", stamp()));
    let log = xtool::capture::Log::create(&raw.to_string_lossy()).map_err(|e| format!("Couldn't start the recording: {e}"))?;
    let l = local_listener(23)?;
    let lp = l.local_addr().map(|a| a.port()).unwrap_or(0);
    let stop = Arc::new(AtomicBool::new(false));
    let (lb, lg, st) = (label.to_string(), log.clone(), stop.clone());
    let threads = vec![std::thread::spawn(move || serial_bridge(l, lp, &lb, open, &lg, &st))];
    note(&format!("recording the manufacturer's app: 127.0.0.1:{lp} goes to {label} through PiLight's recorder"));
    *NOW.lock().unwrap() = Some(Running { stop, log, raw, host: label.to_string(), started: Instant::now(), pf_token: None, threads, listen: Some(lp), ruida: false, pcap: None });
    Ok(format!("Recording. In the manufacturer's app, connect to 127.0.0.1, port {lp}."))
}

/// Accept the app's connections one at a time; for each, open the USB port and pass bytes both ways, recording
/// them (logged as port `lp`). The USB port is closed between connections, as when the app opens it itself.
fn serial_bridge(l: std::net::TcpListener, lp: u16, port: &str, open: Opener, log: &xtool::capture::Log, stop: &AtomicBool) {
    use std::io::{Read, Write};
    log.info(0, lp, &format!("listening on 127.0.0.1:{lp} → serial {port}"));
    let _ = l.set_nonblocking(true);
    let mut id = 0u64;
    while !stop.load(Ordering::Relaxed) {
        let mut app = match l.accept() {
            Ok((c, from)) if from.ip().is_loopback() => c,
            Ok(_) => continue,
            Err(_) => {
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
        };
        id += 1;
        log.conns.fetch_add(1, Ordering::Relaxed);
        let _ = app.set_nonblocking(false);
        let _ = app.set_nodelay(true);
        let _ = app.set_read_timeout(Some(Duration::from_millis(50)));
        let mut usb = match open() {
            Ok(p) => p,
            Err(e) => {
                log.info(id, lp, &e);
                continue;
            }
        };
        log.info(id, lp, &format!("app connected; {port} opened"));
        let mut to_usb = match usb.try_clone() {
            Ok(p) => p,
            Err(e) => {
                log.info(id, lp, &format!("serial clone failed: {e}"));
                continue;
            }
        };
        let mut to_app = match app.try_clone() {
            Ok(a) => a,
            Err(_) => continue,
        };
        let done = AtomicBool::new(false);
        std::thread::scope(|s| {
            // laser → app
            s.spawn(|| {
                let mut buf = [0u8; 4096];
                while !done.load(Ordering::Relaxed) && !stop.load(Ordering::Relaxed) {
                    match usb.read(&mut buf) {
                        Ok(n) if n > 0 => {
                            log.record(id, lp, "m2c", &buf[..n]);
                            if to_app.write_all(&buf[..n]).is_err() {
                                break;
                            }
                        }
                        Ok(_) => {}
                        Err(e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                        Err(e) => {
                            log.info(id, lp, &format!("laser side ended: {e}"));
                            break;
                        }
                    }
                }
                done.store(true, Ordering::Relaxed);
            });
            // app → laser
            let mut buf = [0u8; 4096];
            while !done.load(Ordering::Relaxed) && !stop.load(Ordering::Relaxed) {
                match app.read(&mut buf) {
                    Ok(0) => {
                        log.info(id, lp, "app closed the connection");
                        break;
                    }
                    Ok(n) => {
                        log.record(id, lp, "c2m", &buf[..n]);
                        if crate::serialwrite::write_patiently(&mut *to_usb, &buf[..n], crate::serialwrite::PATIENCE).is_err() {
                            log.info(id, lp, "couldn't write to the laser");
                            break;
                        }
                    }
                    Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
                    Err(_) => break,
                }
            }
            done.store(true, Ordering::Relaxed);
        });
        let _ = app.shutdown(std::net::Shutdown::Both);
    }
}

fn start_in(dir: &std::path::Path, host: &str, ports: &[u16], way: Way) -> Result<String, String> {
    if NOW.lock().unwrap().is_some() {
        return Err("A recording is already running.".into());
    }
    let host = host.trim().split(':').next().unwrap_or("").to_string();
    if host.parse::<std::net::Ipv4Addr>().is_err() {
        return Err("Recording needs the laser's IP address (it doesn't work over USB yet).".into());
    }
    if way == Way::Redirect && !cfg!(any(target_os = "macos", target_os = "linux")) {
        return Err("Recording this way works on a Mac or Linux for now.".into());
    }
    let wanted: Vec<u16> = if ports.is_empty() { PORTS.to_vec() } else { ports.to_vec() };
    let raw = dir.join(format!("recording-{}.jsonl", stamp()));
    let log = xtool::capture::Log::create(&raw.to_string_lossy()).map_err(|e| format!("Couldn't start the recording: {e}"))?;
    let tls = Arc::new(xtool::capture::Tls::new()?);
    let stop = Arc::new(AtomicBool::new(false));
    let mut threads = Vec::new();
    let mut ports = Vec::new();
    let mut listen = None;
    match way {
        Way::Redirect => {
            // listen on each port that's free here (another program may hold 8080, say)
            for p in wanted.iter().copied() {
                let Ok(l) = std::net::TcpListener::bind(("127.0.0.1", p)) else { continue };
                ports.push(p);
                let (m, t, lg, st) = (host.clone(), tls.clone(), log.clone(), stop.clone());
                threads.push(std::thread::spawn(move || {
                    let _ = xtool::capture::proxy_until(l, p, m, p, t, lg, st, Some(OWN_PORTS), true);
                }));
            }
        }
        Way::Serial | Way::Ruida | Way::Listen => return Err("USB and Ruida lasers are recorded with their own start.".into()),
        Way::Point => {
            // one local port for the app; the laser's own port number first if it's free, then 4023…
            let up = wanted[0];
            let l = local_listener(up)?;
            let lp = l.local_addr().map(|a| a.port()).unwrap_or(0);
            listen = Some(lp);
            ports.push(up);
            let (m, t, lg, st) = (host.clone(), tls.clone(), log.clone(), stop.clone());
            threads.push(std::thread::spawn(move || {
                let _ = xtool::capture::proxy_until(l, up, m, up, t, lg, st, None, true);
            }));
        }
    }
    // xTool's apps need their main port (28900 or 8080); other lasers need at least one of theirs
    let xtool_main_missing = ports_default(&wanted) && !ports.contains(&28900) && !ports.contains(&8080);
    if ports.is_empty() || xtool_main_missing {
        stop.store(true, Ordering::Relaxed);
        let _ = std::fs::remove_file(&raw);
        return Err("Another program on this computer is using the laser's ports. Quit it and try again.".into());
    }
    let pf_token = if way == Way::Redirect {
        match redirect_on(&host, &ports) {
            Ok(t) => t,
            Err(e) => {
                stop.store(true, Ordering::Relaxed);
                let _ = std::fs::remove_file(&raw);
                return Err(e);
            }
        }
    } else {
        None
    };
    let msg = match listen {
        Some(lp) => {
            note(&format!("recording the manufacturer's app: 127.0.0.1:{lp} goes to {host}:{} through PiLight's recorder", ports[0]));
            format!("Recording. In the manufacturer's app, connect to 127.0.0.1, port {lp}.")
        }
        None => {
            note(&format!("recording the manufacturer's app: connections to {host} (ports {ports:?}) go through PiLight's recorder"));
            format!("Recording. Open the manufacturer's app and use the laser at {host}.")
        }
    };
    *NOW.lock().unwrap() = Some(Running { stop, log, raw, host: host.clone(), started: Instant::now(), pf_token, threads, listen, ruida: false, pcap: None });
    Ok(msg)
}

/// Note a step in the recording ("Pause the job"), so what follows can be told apart.
pub fn mark(step: &str) {
    if let Some(r) = NOW.lock().unwrap().as_ref() {
        r.log.info(0, 0, &format!("{}{step}", crate::readable::STEP));
    }
}

/// Stop recording: remove the redirect, blank the private values and keep the zip for the report.
pub fn stop() -> Result<String, String> {
    let Some(r) = NOW.lock().unwrap().take() else { return Err("Nothing is being recorded.".into()) };
    let undo = if r.pcap.is_some() {
        listen_off();
        Ok(())
    } else if r.listen.is_none() {
        redirect_off(r.pf_token.as_deref())
    } else {
        Ok(())
    };
    r.stop.store(true, Ordering::Relaxed);
    for t in r.threads {
        let _ = t.join();
    }
    let (mut conns, mut bytes, secs) = (r.log.conns.load(Ordering::Relaxed), r.log.bytes.load(Ordering::Relaxed), r.started.elapsed().as_secs());
    drop(r.log);
    let mut text = std::fs::read_to_string(&r.raw).unwrap_or_default();
    let mut ruida = r.ruida;
    if let Some((file, began)) = &r.pcap {
        let heard = std::fs::read(file).unwrap_or_default();
        let _ = std::fs::remove_file(file); // it isn't blanked: never kept
        let pieces = match r.host.parse() {
            Ok(ip) => crate::pcap::read(&heard, ip)?,
            Err(_) => Vec::new(),
        };
        conns = pieces.iter().map(|p| p.conn).max().unwrap_or(0);
        bytes = pieces.iter().map(|p| p.data.len() as u64).sum();
        ruida = pieces.iter().any(|p| p.port == pilight_core::ruida::UDP_TO_LASER);
        text = with_pieces(&text, &pieces, *began);
    }
    if ruida {
        text = ruida_decode(&text);
    }
    let _ = std::fs::remove_file(&r.raw); // it holds the laser's tokens: never kept
    let (clean, hidden) = blank(&text);
    let clean = shorter(&clean, "function=media_stream", 0, "live camera video");
    let zip = r.raw.with_extension("zip");
    let read = crate::readable::readable(&clean);
    let data = pilight_core::xtool_v2::zip_of(&[("recording.jsonl", clean.as_bytes()), ("recording.txt", read.as_bytes())], true);
    // for sending: photos and files from the laser are cut short when they make it too big
    *SMALL.lock().unwrap() = (data.len() > MOST_SENT).then(|| {
        let cut = shorter(&clean, "", 256 * 1024, "the rest of what the laser sent on this connection");
        pilight_core::xtool_v2::zip_of(&[("recording.jsonl", cut.as_bytes()), ("recording.txt", read.as_bytes())], true)
    });
    *TEXT.lock().unwrap() = read;
    std::fs::write(&zip, data).map_err(|e| format!("Couldn't save the recording: {e}"))?;
    *LAST.lock().unwrap() = Some(zip);
    note(&format!("recording stopped: {conns} connections, {} KB from {} in {secs} s; {hidden} private values blanked", bytes / 1024, r.host),
    );
    let mut msg = if conns == 0 {
        "Stopped. Nothing reached the recorder: was the manufacturer's app connected to the laser while recording?".to_string()
    } else {
        format!("Recorded {conns} connections ({} KB). It goes with your report.", (bytes / 1024).max(1))
    };
    if let Err(e) = undo {
        msg.push_str(&format!(" ({e})"));
    }
    Ok(msg)
}

fn ports_default(p: &[u16]) -> bool {
    p == PORTS
}

/// The finished recording's zip for sending: a shorter one if the whole is too big for the report service.
pub fn to_send() -> Option<Vec<u8>> {
    SMALL.lock().unwrap().clone().or_else(last)
}

/// Keep only the first `most` bytes the laser sent on each connection whose first request holds `asked`, with a note
/// of how much was left out.
fn shorter(jsonl: &str, asked: &str, most: usize, what: &str) -> String {
    let b64 = base64::engine::general_purpose::STANDARD;
    let (mut conns, mut out) = (std::collections::BTreeMap::<u64, (bool, usize, usize)>::new(), String::new());
    let mut t = 0.0;
    for l in jsonl.lines() {
        let Ok(v) = serde_json::from_str::<Value>(l) else { continue };
        t = v["t"].as_f64().unwrap_or(t);
        if let (Some(conn), Some(data)) = (v["conn"].as_u64(), v["b64"].as_str()) {
            let to = v["dir"] == "c2m";
            let c = conns.entry(conn).or_insert_with(|| {
                let first = b64.decode(data).unwrap_or_default();
                (asked.is_empty() || (to && find(&first, asked.as_bytes()).is_some()), 0, 0)
            });
            if c.0 && !to {
                let n = data.len() / 4 * 3;
                if c.1 + n > most {
                    c.2 += n;
                    continue;
                }
                c.1 += n;
            }
        }
        out.push_str(l);
        out.push('\n');
    }
    for (conn, (_, _, n)) in conns.into_iter().filter(|(_, c)| c.2 > 0) {
        out.push_str(&serde_json::json!({ "t": t, "conn": conn, "dir": "info", "msg": format!("left out: {what} ({} KB)", (n / 1024).max(1)) }).to_string());
        out.push('\n');
    }
    out
}

/// The finished recording's zip, if there is one (for the report).
pub fn last() -> Option<Vec<u8>> {
    LAST.lock().unwrap().as_ref().and_then(|p| std::fs::read(p).ok())
}

/// The finished recording as text, step by step (`readable`).
pub fn last_text() -> String {
    TEXT.lock().unwrap().clone()
}

/// Forget the last recording (a new test session).
pub fn clear() {
    *SMALL.lock().unwrap() = None;
    TEXT.lock().unwrap().clear();
    if let Some(p) = LAST.lock().unwrap().take() {
        let _ = std::fs::remove_file(p);
    }
}

// ------------------------------------------------------------------ Ruida (UDP)

/// Record the manufacturer's app with a Ruida on the network. The app (its laser address set to 127.0.0.1) sends to
/// 127.0.0.1:`listen`; PiLight passes each packet to `host`:`to_laser` from this computer's network address, port
/// `from_laser` (where a Ruida answers), and passes the answers back. The app keeps its own `from_laser` port on
/// every address (*:40200); PiLight's is bound to the one network address, which the system prefers for the
/// laser's answers.
fn start_ruida(dir: &std::path::Path, host: &str, listen: u16, to_laser: u16, from_laser: u16) -> Result<String, String> {
    use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
    if NOW.lock().unwrap().is_some() {
        return Err("A recording is already running.".into());
    }
    let host = host.trim().split(':').next().unwrap_or("").to_string();
    let ip: Ipv4Addr = host.parse().map_err(|_| "Recording needs the laser's IP address.".to_string())?;
    let laser = SocketAddr::from((ip, to_laser));
    // this computer's address towards the laser (nothing is sent)
    let here = UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| s.connect(laser).and_then(|_| s.local_addr()))
        .map_err(|_| "This computer has no route to the laser. Is it on the same network?".to_string())?
        .ip();
    let app_side = UdpSocket::bind(("127.0.0.1", listen))
        .map_err(|e| format!("Couldn't open port {listen} for the manufacturer's app ({e}). Is another program using it?"))?;
    let laser_side = {
        let s = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::DGRAM, Some(socket2::Protocol::UDP)).map_err(|e| e.to_string())?;
        s.set_reuse_address(true).ok();
        s.bind(&SocketAddr::new(here, from_laser).into())
            .map_err(|e| format!("Couldn't open port {from_laser} for the laser's answers ({e})."))?;
        UdpSocket::from(s)
    };
    for s in [&app_side, &laser_side] {
        s.set_read_timeout(Some(Duration::from_millis(50))).ok();
    }
    let raw = dir.join(format!("recording-{}.jsonl", stamp()));
    let log = xtool::capture::Log::create(&raw.to_string_lossy()).map_err(|e| format!("Couldn't start the recording: {e}"))?;
    log.info(0, to_laser, &format!("Ruida UDP: 127.0.0.1:{listen} → {laser} from {here}:{from_laser}"));
    let stop = Arc::new(AtomicBool::new(false));
    let app_addr: Arc<Mutex<Option<SocketAddr>>> = Arc::default();
    let (app_tx, laser_tx) = (app_side.try_clone().map_err(|e| e.to_string())?, laser_side.try_clone().map_err(|e| e.to_string())?);
    let mut threads = Vec::new();
    {
        // app → laser
        let (lg, st, aa) = (log.clone(), stop.clone(), app_addr.clone());
        threads.push(std::thread::spawn(move || {
            let mut buf = [0u8; 65536];
            let mut conn = 0u64;
            while !st.load(Ordering::Relaxed) {
                let Ok((n, from)) = app_side.recv_from(&mut buf) else { continue };
                let mut a = aa.lock().unwrap();
                if *a != Some(from) {
                    // a new app (or the app restarted): counted as a connection
                    *a = Some(from);
                    conn += 1;
                    lg.conns.fetch_add(1, Ordering::Relaxed);
                    lg.info(conn, to_laser, &format!("app at {from}"));
                }
                drop(a);
                lg.record(conn, to_laser, "c2m", &buf[..n]);
                let _ = laser_tx.send_to(&buf[..n], laser);
            }
        }));
    }
    {
        // laser → app
        let (lg, st, aa) = (log.clone(), stop.clone(), app_addr.clone());
        threads.push(std::thread::spawn(move || {
            let mut buf = [0u8; 65536];
            while !st.load(Ordering::Relaxed) {
                let Ok((n, from)) = laser_side.recv_from(&mut buf) else { continue };
                if from.ip() != laser.ip() {
                    continue;
                }
                let conn = lg.conns.load(Ordering::Relaxed);
                lg.record(conn, to_laser, "m2c", &buf[..n]);
                if let Some(a) = *aa.lock().unwrap() {
                    let _ = app_tx.send_to(&buf[..n], a);
                }
            }
        }));
    }
    note(&format!("recording the manufacturer's app: Ruida at {host} through PiLight's recorder (127.0.0.1)"));
    *NOW.lock().unwrap() = Some(Running {
        stop,
        log,
        raw,
        host: host.clone(),
        started: Instant::now(),
        pf_token: None,
        threads,
        listen: Some(listen),
        ruida: true,
        pcap: None,
    });
    Ok("Recording. In the manufacturer's app, set the laser's address to 127.0.0.1.".into())
}

/// Unscramble a Ruida recording so it can be read and blanked: the app's packets keep their 2 checksum bytes, the
/// rest is unscrambled with the magic guessed from them; the laser's answers longer than one byte are unscrambled
/// too (single-byte ACK/NAK are plain). Each changed line says so ("decoded"). Scrambling is one-to-one, so
/// nothing is lost.
fn ruida_decode(jsonl: &str) -> String {
    use pilight_core::ruida;
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut lines: Vec<Value> = jsonl.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    let data = |v: &Value| v["b64"].as_str().and_then(|d| b64.decode(d).ok());
    let bodies: Vec<Vec<u8>> = lines
        .iter()
        .filter(|v| v["dir"] == "c2m")
        .filter_map(|v| data(v))
        .filter(|p| ruida::udp_checksum_ok(p))
        .map(|p| p[2..].to_vec())
        .collect();
    let magic = ruida::guess_magic(bodies.iter().map(|b| b.as_slice()));
    for v in lines.iter_mut() {
        let Some(d) = data(v) else { continue };
        let out = match v["dir"].as_str() {
            Some("c2m") if d.len() > 2 => [&d[..2], &ruida::unscramble_all(&d[2..], magic)[..]].concat(),
            Some("m2c") if d.len() > 1 => ruida::unscramble_all(&d, magic),
            _ => continue,
        };
        v["b64"] = Value::String(b64.encode(out));
        v["decoded"] = Value::String(format!("ruida, magic {magic:#04x}"));
    }
    let head = serde_json::json!({ "t": 0.0, "conn": 0, "dir": "info", "msg": format!("Ruida recording, unscrambled with magic {magic:#04x}; the app's packets keep their 2 checksum bytes") });
    std::iter::once(head).chain(lines).map(|v| v.to_string() + "\n").collect()
}

// ------------------------------------------------------------------ the redirect

/// Send this user's connections to the laser's ports into the recorder (a temporary system rule; asks for the
/// password). Returns what's needed to undo it.
fn redirect_on(host: &str, ports: &[u16]) -> Result<Option<String>, String> {
    if cfg!(target_os = "linux") {
        linux_redirect_on(host, ports).map(|_| None)
    } else {
        mac_redirect_on(host, ports)
    }
}

fn redirect_off(token: Option<&str>) -> Result<(), String> {
    if cfg!(target_os = "linux") {
        linux_redirect_off()
    } else {
        mac_redirect_off(token)
    }
}

// ------------------------------------------------------------------ the redirect (Linux nftables)

/// PiLight's own nftables table: removing it removes the whole redirect.
const NFT_TABLE: &str = "pilight_recorder";

/// The nftables rules: this user's TCP connections to the laser's ports go to 127.0.0.1 (same port), except the
/// recorder's own, which come from `OWN_PORTS` (inside Linux's usual ephemeral range 32768–60999, so excluded by
/// name rather than by range).
fn nft_rules(host: &str, ports: &[u16], uid: &str) -> String {
    let list = ports.iter().map(u16::to_string).collect::<Vec<_>>().join(", ");
    let (lo, hi) = OWN_PORTS;
    format!(
        "table ip {NFT_TABLE} {{\n\
         \tchain out {{\n\
         \t\ttype nat hook output priority -100; policy accept;\n\
         \t\tip daddr {host} tcp dport {{ {list} }} meta skuid {uid} tcp sport != {lo}-{hi} redirect\n\
         \t}}\n\
         }}\n"
    )
}

/// Run a shell script as root with the desktop's own password prompt (polkit's pkexec).
fn linux_admin(script: &str) -> Result<(), String> {
    let out = std::process::Command::new("pkexec").args(["sh", "-c", script]).output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound { "This computer has no pkexec (polkit), so PiLight can't ask for your password.".to_string() } else { e.to_string() }
    })?;
    match out.status.code() {
        Some(0) => Ok(()),
        // 126: the password prompt was dismissed; 127: not allowed
        Some(126) | Some(127) => Err("canceled".into()),
        _ => Err(String::from_utf8_lossy(&out.stderr).trim().to_string()),
    }
}

fn linux_redirect_on(host: &str, ports: &[u16]) -> Result<(), String> {
    if !["/usr/sbin/nft", "/sbin/nft", "/usr/bin/nft"].iter().any(|p| std::path::Path::new(p).exists()) {
        return Err("Recording this way needs nftables (the nft command), which isn't installed here.".into());
    }
    let uid = std::process::Command::new("id").arg("-u").output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
    if uid.is_empty() || !uid.chars().all(|c| c.is_ascii_digit()) {
        return Err("Couldn't find this user's id.".into());
    }
    let rules_path = std::env::temp_dir().join("pilight-recorder.nft");
    std::fs::write(&rules_path, nft_rules(host, ports, &uid)).map_err(|e| e.to_string())?;
    let r = rules_path.display();
    // replace any old table, add the rules, and undo it all by itself after 20 minutes
    let script = format!(
        "nft delete table ip {NFT_TABLE} 2>/dev/null; nft -f '{r}' && \
         (setsid sh -c 'sleep 1200; nft delete table ip {NFT_TABLE}' >/dev/null 2>&1 &)"
    );
    match linux_admin(&script) {
        Ok(()) => Ok(()),
        Err(e) if e == "canceled" => Err("Recording needs your permission: PiLight asks for your password to send the manufacturer's app through its recorder.".into()),
        Err(e) => Err(format!("Couldn't set up the recording: {e}")),
    }
}

fn linux_redirect_off() -> Result<(), String> {
    linux_admin(&format!("nft delete table ip {NFT_TABLE}")).map_err(|_| "the redirect removes itself within 20 minutes, or at a restart".into())
}

// ------------------------------------------------------------------ the redirect (macOS pf)

fn admin(script: &str, prompt: &str) -> Result<String, String> {
    let esc = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
    let apple = format!("do shell script \"{}\" with prompt \"{}\" with administrator privileges", esc(script), esc(prompt));
    let out = std::process::Command::new("osascript").arg("-e").arg(apple).output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        Err(if err.contains("-128") { "canceled".into() } else { err.trim().to_string() })
    }
}

fn mac_redirect_on(host: &str, ports: &[u16]) -> Result<Option<String>, String> {
    let iface = mac_interface(host)?;
    let uid = std::process::Command::new("id").arg("-u").output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
    let list = ports.iter().map(u16::to_string).collect::<Vec<_>>().join(", ");
    let rules = format!(
        "rdr pass on lo0 inet proto tcp from any to {host} port {{ {list} }} -> 127.0.0.1\n\
         pass out on {iface} route-to lo0 inet proto tcp from any port 49152:65535 to {host} port {{ {list} }} user {uid} keep state\n"
    );
    let dir = std::env::temp_dir();
    let rules_path = dir.join("pilight-recorder.pf");
    std::fs::write(&rules_path, rules).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(stop_file());
    // set the rule, and undo it by itself when the stop file appears, this program ends or the time is up: one
    // password does for both
    let script = format!(
        "pfctl -a {ANCHOR} -f '{}' || exit 1; T=$(pfctl -E 2>&1 | sed -n 's/.*Token : *\\([0-9]*\\).*/\\1/p'); \
         ({}; pfctl -a {ANCHOR} -F all; [ -n \"$T\" ] && pfctl -X \"$T\") >/dev/null 2>&1 &",
        rules_path.display(),
        until_stopped(),
    );
    match admin(&script, "PiLight wants to record the manufacturer's app talking to your laser. It puts this back when you stop.") {
        Ok(_) => Ok(None),
        Err(e) if e == "canceled" => Err(NEEDS_PASSWORD.into()),
        Err(e) => Err(format!("Couldn't set up the recording: {e}")),
    }
}

const NEEDS_PASSWORD: &str = "Recording needs your Mac's password, so it can listen to the app and the laser. Press Start again when you're ready.";

/// The longest a recording runs: what needed the password is undone after this, whatever happens.
const LONGEST: u32 = 45 * 60;

/// Its appearing tells the part that runs with the password to undo what it did.
fn stop_file() -> PathBuf {
    std::env::temp_dir().join("pilight-recorder.stop")
}

/// Shell: wait until the recording is stopped, this program is gone or the time is up.
fn until_stopped() -> String {
    format!("n=0; while [ $n -lt {LONGEST} ] && [ ! -e '{}' ] && kill -0 {}; do sleep 1; n=$((n+1)); done", stop_file().display(), std::process::id())
}

fn mac_redirect_off(_: Option<&str>) -> Result<(), String> {
    std::fs::write(stop_file(), "").map_err(|_| "the redirect removes itself within 45 minutes, or when you quit".to_string())
}

// ------------------------------------------------------------------ listening (tcpdump)

/// Record everything between this computer and the laser at `host` with the Mac's own tcpdump.
fn start_listen(dir: &std::path::Path, host: &str) -> Result<String, String> {
    if NOW.lock().unwrap().is_some() {
        return Err("A recording is already running.".into());
    }
    if !cfg!(target_os = "macos") {
        return Err("Recording this way works on a Mac for now.".into());
    }
    let host = host.trim().split(':').next().unwrap_or("").to_string();
    host.parse::<std::net::Ipv4Addr>().map_err(|_| "Recording needs the laser's IP address, like 192.168.1.50.".to_string())?;
    let iface = mac_interface(&host)?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let raw = dir.join(format!("recording-{}.jsonl", stamp()));
    let (pcap, errors) = (raw.with_extension("pcap"), raw.with_extension("err"));
    let _ = std::fs::remove_file(stop_file());
    let script = format!(
        "/usr/sbin/tcpdump -i {iface} -U -s 0 -w '{}' 'host {host} and (tcp or udp)' >/dev/null 2>'{}' & T=$!; sleep 1; \
         kill -0 $T 2>/dev/null || {{ cat '{}' >&2; exit 1; }}; ({}; kill $T) >/dev/null 2>&1 &",
        pcap.display(),
        errors.display(),
        errors.display(),
        until_stopped(),
    );
    let asked = admin(&script, "PiLight wants to record what your laser app and your laser say to each other. It listens to the laser's address only, and stops when you do.");
    let _ = std::fs::remove_file(&errors);
    match asked {
        Ok(_) => {}
        Err(e) if e == "canceled" => return Err(NEEDS_PASSWORD.into()),
        Err(e) => return Err(format!("Couldn't start recording: {e}")),
    }
    let log = xtool::capture::Log::create(&raw.to_string_lossy()).map_err(|e| {
        listen_off();
        format!("Couldn't start the recording: {e}")
    })?;
    let began = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64());
    log.info(0, 0, &format!("listening to {host} on {iface}"));
    note(&format!("recording everything between this computer and {host}"));
    *NOW.lock().unwrap() = Some(Running {
        stop: Arc::default(),
        log,
        raw,
        host: host.clone(),
        started: Instant::now(),
        pf_token: None,
        listen: None,
        ruida: false,
        threads: Vec::new(),
        pcap: Some((pcap, began)),
    });
    Ok(format!("Recording. Use the laser at {host} as you always do."))
}

/// Stop tcpdump, and give it time to finish.
fn listen_off() {
    let _ = std::fs::write(stop_file(), "");
    std::thread::sleep(Duration::from_millis(1500));
}

/// The network recording's pieces among our own lines (the steps), in order of time.
fn with_pieces(own: &str, pieces: &[crate::pcap::Piece], began: f64) -> String {
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut lines: Vec<(f64, String)> = own
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .map(|v| (v["t"].as_f64().unwrap_or(0.0), v.to_string()))
        .collect();
    for p in pieces {
        let t = ((p.at - began).max(0.0) * 1e4).round() / 1e4;
        if p.missed > 0 {
            lines.push((t, serde_json::json!({ "t": t, "conn": p.conn, "port": p.port, "dir": "info", "msg": format!("{} bytes are missing here", p.missed) }).to_string()));
        }
        let dir = if p.to_laser { "c2m" } else { "m2c" };
        lines.push((t, serde_json::json!({ "t": t, "conn": p.conn, "port": p.port, "tls": false, "dir": dir, "b64": b64.encode(&p.data) }).to_string()));
    }
    lines.sort_by(|a, b| a.0.total_cmp(&b.0));
    lines.into_iter().map(|l| l.1 + "\n").collect()
}

/// The network connection (en0…) that leads to `host`.
fn mac_interface(host: &str) -> Result<String, String> {
    let route = std::process::Command::new("route").args(["-n", "get", host]).output().map_err(|e| e.to_string())?;
    String::from_utf8_lossy(&route.stdout)
        .lines()
        .find_map(|l| l.trim().strip_prefix("interface:").map(|i| i.trim().to_string()))
        .filter(|i| i.chars().all(|c| c.is_ascii_alphanumeric()))
        .ok_or_else(|| "This computer has no route to the laser. Is it on the same network?".into())
}

// ------------------------------------------------------------------ blanking private values

/// Rewrite a recording so it can be shared: WebSocket frames from the app unmasked (so their contents can be
/// checked), then every private value overwritten with X of the same length (offsets and lengths stay as they
/// were). Returns the new text and how many distinct values were hidden.
pub fn blank(jsonl: &str) -> (String, usize) {
    let b64 = base64::engine::general_purpose::STANDARD;
    // the chunks, and each direction of each connection as one stream
    let mut lines: Vec<Value> = jsonl.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    let mut streams: std::collections::BTreeMap<(u64, String), (Vec<u8>, Vec<(usize, usize, usize)>)> = Default::default();
    for (i, v) in lines.iter().enumerate() {
        let (Some(conn), Some(dir), Some(data)) = (v["conn"].as_u64(), v["dir"].as_str(), v["b64"].as_str()) else { continue };
        let bytes = b64.decode(data).unwrap_or_default();
        let s = streams.entry((conn, dir.to_string())).or_default();
        s.1.push((i, s.0.len(), bytes.len()));
        s.0.extend_from_slice(&bytes);
    }
    for ((_, dir), (bytes, _)) in streams.iter_mut() {
        if dir == "c2m" {
            unmask(bytes);
        }
    }
    // private values seen anywhere
    let mut secrets: Vec<Vec<u8>> = Vec::new();
    for (bytes, _) in streams.values() {
        for s in private_values(&String::from_utf8_lossy(bytes)) {
            if s.len() >= 4 && !secrets.contains(&s.as_bytes().to_vec()) {
                secrets.push(s.into_bytes());
            }
        }
    }
    secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
    for (bytes, chunks) in streams.values_mut() {
        for s in &secrets {
            let mut at = 0;
            while let Some(p) = find(&bytes[at..], s) {
                bytes[at + p..at + p + s.len()].fill(b'X');
                at += p + s.len();
            }
        }
        for &(line, off, len) in chunks.iter() {
            lines[line]["b64"] = Value::String(b64.encode(&bytes[off..off + len]));
        }
    }
    let mut out = String::new();
    for v in &lines {
        let mut v = v.clone();
        if let Some(m) = v["msg"].as_str() {
            v["msg"] = Value::String(redact_text(m));
        }
        out.push_str(&v.to_string());
        out.push('\n');
    }
    (out, secrets.len())
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// In an HTTP stream that upgrades to WebSocket, unmask the client's frames in place (mask key set to 0).
fn unmask(b: &mut [u8]) {
    let Some(he) = b.windows(4).position(|w| w == b"\r\n\r\n") else { return };
    if !String::from_utf8_lossy(&b[..he]).to_ascii_lowercase().contains("upgrade: websocket") {
        return;
    }
    let mut i = he + 4;
    while i + 2 <= b.len() {
        let masked = b[i + 1] & 0x80 != 0;
        let mut len = (b[i + 1] & 0x7f) as usize;
        let mut j = i + 2;
        if len == 126 {
            if b.len() < j + 2 { return; }
            len = u16::from_be_bytes([b[j], b[j + 1]]) as usize;
            j += 2;
        } else if len == 127 {
            if b.len() < j + 8 { return; }
            len = u64::from_be_bytes(b[j..j + 8].try_into().unwrap()) as usize;
            j += 8;
        }
        if masked {
            if b.len() < j + 4 { return; }
            let m = [b[j], b[j + 1], b[j + 2], b[j + 3]];
            b[j..j + 4].fill(0);
            j += 4;
            let end = (j + len).min(b.len());
            for (k, x) in b[j..end].iter_mut().enumerate() {
                *x ^= m[k % 4];
            }
        }
        i = j + len;
    }
}

/// Private values in text: `"key": "value"` for connlog's private keys, and `key=value` in addresses.
/// Each `":` is looked at on its own (not by pairing quotes from the start), so stray quote marks in binary data
/// (photos, job files) can't throw the search out of step.
fn private_values(t: &str) -> Vec<String> {
    let mut out = Vec::new();
    let b = t.as_bytes();
    for p in 0..b.len() {
        if b[p] != b'"' {
            continue;
        }
        // a key's closing quote: followed by optional spaces and ':'
        let mut j = p + 1;
        while j < b.len() && b[j] == b' ' { j += 1; }
        if j >= b.len() || b[j] != b':' {
            continue;
        }
        let Some(ks) = b[p.saturating_sub(48)..p].iter().rposition(|&c| c == b'"').map(|k| p.saturating_sub(48) + k + 1) else { continue };
        let Ok(key) = std::str::from_utf8(&b[ks..p]) else { continue };
        if key.is_empty() || !private_key(key) {
            continue;
        }
        j += 1;
        while j < b.len() && b[j] == b' ' { j += 1; }
        if j < b.len() && b[j] == b'"' {
            if let Some(e) = b[j + 1..].iter().position(|&c| c == b'"') {
                if let Ok(v) = std::str::from_utf8(&b[j + 1..j + 1 + e]) {
                    out.push(v.to_string());
                }
            }
        }
    }
    // `Name: value` in text lines (HTTP headers, GRBL/FluidNC messages such as `[MSG:INFO: SSID:My Wi-Fi]`)
    for l in t.split(['\n', '\r']) {
        let mut at = 0;
        while let Some(c) = l[at..].find(':').map(|c| at + c) {
            at = c + 1;
            let key = l[..c].rsplit([' ', '[', '{', ',', '"', '\t']).next().unwrap_or("");
            let rest = &l[c + 1..];
            // JSON pairs are handled above; "http://…" isn't a value
            if key.is_empty() || rest.starts_with('"') || rest.starts_with('/') || !private_key(key) {
                continue;
            }
            let v: String = rest.trim_start().chars().take_while(|c| !matches!(c, ']' | ',' | ';' | '"' | '}')).collect();
            let v = v.trim_end();
            if !v.is_empty() {
                out.push(v.to_string());
            }
        }
    }
    // name=value in URLs and forms
    for part in t.split(['?', '&', ' ', '\n', '\r']) {
        if let Some((k, v)) = part.split_once('=') {
            let v: String = v.chars().take_while(|c| !matches!(c, '"' | '\'' | ';' | ',')).collect();
            if private_key(k.trim()) && !v.is_empty() {
                out.push(v);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(conn: u64, dir: &str, data: &[u8]) -> String {
        let b = base64::engine::general_purpose::STANDARD.encode(data);
        format!("{{\"t\":0.1,\"conn\":{conn},\"port\":28900,\"tls\":true,\"dir\":\"{dir}\",\"b64\":\"{b}\"}}")
    }

    #[test]
    fn tokens_are_blanked_even_in_masked_frames() {
        // the app's upgrade request, then a masked WebSocket text frame carrying a token
        let up = b"GET /websocket HTTP/1.1\r\nUpgrade: websocket\r\n\r\n".to_vec();
        let payload = br#"{"url":"/v1/user/parity","data":{"token":"SECRET123abc","userID":"u1"}}"#;
        let mask = [1u8, 2, 3, 4];
        let mut frame = vec![0x81, 0x80 | 126];
        frame.extend_from_slice(&(payload.len() as u16).to_be_bytes());
        frame.extend_from_slice(&mask);
        frame.extend(payload.iter().enumerate().map(|(k, x)| x ^ mask[k % 4]));
        // split the frame over two chunks, and the laser's answer repeats the token
        let (a, b) = frame.split_at(20);
        let reply = br#"{"code":0,"data":{"sessionToken":"SECRET123abc","sn":"MXP3-0001"}}"#;
        let log = [line(1, "c2m", &up), line(1, "c2m", a), line(1, "c2m", b), line(1, "m2c", reply)].join("\n");
        let (clean, hidden) = blank(&log);
        assert!(hidden >= 2, "hid {hidden}");
        let all: Vec<u8> = clean
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .flat_map(|v| base64::engine::general_purpose::STANDARD.decode(v["b64"].as_str().unwrap_or("")).unwrap_or_default())
            .collect();
        let text = String::from_utf8_lossy(&all);
        assert!(!text.contains("SECRET123abc") && !text.contains("MXP3-0001"), "{text}");
        assert!(text.contains("/v1/user/parity"), "the request itself is kept: {text}");
        // lengths unchanged
        assert_eq!(clean.lines().count(), 4);
    }

    #[test]
    fn grbl_text_keeps_gcode_and_hides_wifi() {
        // FluidNC on the network: Wi-Fi settings asked for and answered, then a little G-code
        let c2m = b"$I\n$Sta/SSID\n$Sta/Password=hunter22\nG0 X10 Y10\nM4 S300\nG1 X20 F1200\n";
        let m2c = b"[VER:3.7.8 FluidNC v3.7.8:]\n[MSG:INFO: Connected to SSID:Home Wi-Fi 5G]\n$Sta/SSID=Home Wi-Fi 5G\nok\nok\nok\n";
        let log = [line(1, "c2m", c2m), line(1, "m2c", m2c)].join("\n");
        let (clean, _) = blank(&log);
        let all: Vec<u8> = clean
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .flat_map(|v| base64::engine::general_purpose::STANDARD.decode(v["b64"].as_str().unwrap_or("")).unwrap_or_default())
            .collect();
        let text = String::from_utf8_lossy(&all);
        assert!(!text.contains("hunter22") && !text.contains("Home Wi-Fi"), "{text}");
        assert!(text.contains("G1 X20 F1200") && text.contains("FluidNC v3.7.8") && text.contains("M4 S300"), "{text}");
        assert_eq!(all.len(), c2m.len() + m2c.len(), "lengths unchanged");
    }

    #[test]
    fn http_header_values_are_hidden() {
        let req = b"GET /status HTTP/1.1\r\nHost: 192.168.1.5\r\nAuthorization: Bearer abc.def.ghi\r\n\r\n";
        let vals = private_values(&String::from_utf8_lossy(req));
        assert!(vals.iter().any(|v| v == "Bearer abc.def.ghi"), "{vals:?}");
        assert!(!vals.iter().any(|v| v.contains("192.168")), "{vals:?}");
    }

    /// The manufacturer's app pointed at PiLight (127.0.0.1): everything reaches the laser and back, and is recorded.
    static TEST_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn point_mode_records_a_tcp_laser() {
        let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        use std::io::{BufRead, BufReader, Read, Write};
        // a stand-in GRBL laser on the network
        let laser = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let lport = laser.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (s, _) = laser.accept().unwrap();
            let mut w = s.try_clone().unwrap();
            for l in BufReader::new(s).lines() {
                let l = l.unwrap();
                let a = if l == "$I" { "[VER:1.1h.20190825:]\nok\n".to_string() } else { "ok\n".to_string() };
                w.write_all(a.as_bytes()).unwrap();
            }
        });
        let dir = std::env::temp_dir().join(format!("pilight-rec-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let msg = start_in(&dir, "127.0.0.1", &[lport], Way::Point).unwrap();
        let listen = status().listen.expect("a port for the app");
        assert!(msg.contains(&listen.to_string()), "{msg}");
        // the app
        let mut app = std::net::TcpStream::connect(("127.0.0.1", listen)).unwrap();
        app.set_read_timeout(Some(std::time::Duration::from_secs(10))).unwrap();
        app.write_all(b"$I\nG0 X5\n").unwrap();
        let mut got = Vec::new();
        let mut buf = [0u8; 256];
        while !String::from_utf8_lossy(&got).matches("ok").count().ge(&2) {
            let n = app.read(&mut buf).unwrap();
            assert!(n > 0, "laser closed");
            got.extend_from_slice(&buf[..n]);
        }
        assert!(String::from_utf8_lossy(&got).contains("VER:1.1h"));
        drop(app);
        std::thread::sleep(std::time::Duration::from_millis(200));
        let msg = stop().unwrap();
        assert!(msg.starts_with("Recorded 1 connection"), "{msg}");
        // read the zip back: one deflated member
        let zip = last().unwrap();
        let (nlen, xlen) = (u16::from_le_bytes([zip[26], zip[27]]) as usize, u16::from_le_bytes([zip[28], zip[29]]) as usize);
        let csize = u32::from_le_bytes(zip[18..22].try_into().unwrap()) as usize;
        let body = &zip[30 + nlen + xlen..30 + nlen + xlen + csize];
        let text = String::from_utf8(miniz_oxide::inflate::decompress_to_vec(body).unwrap()).unwrap();
        let all: Vec<u8> = text
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .flat_map(|v| base64::engine::general_purpose::STANDARD.decode(v["b64"].as_str().unwrap_or("")).unwrap_or_default())
            .collect();
        let all = String::from_utf8_lossy(&all);
        assert!(all.contains("G0 X5") && all.contains("VER:1.1h"), "{all}");
        clear();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A laser on USB serial (a pseudo-terminal stands in for it): the app's bytes reach it and its answers come back.
    #[cfg(unix)]
    #[test]
    fn serial_bridge_records_a_usb_laser() {
        use serialport::SerialPort;
        use std::io::{Read, Write};
        let (mut laser, slave) = serialport::TTYPort::pair().unwrap();
        let name = slave.name().unwrap();
        laser.set_timeout(Duration::from_secs(5)).unwrap();
        let dir = std::env::temp_dir().join(format!("pilight-rec-serial-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // macOS can't set a baud rate on a pseudo-terminal, so the test hands the bridge the port itself
        let open: Opener = Box::new(move || Ok(Box::new(slave.try_clone_native().map_err(|e| e.to_string())?) as Box<dyn serialport::SerialPort>));
        start_bridge(&dir, &name, open).unwrap();
        let listen = status().listen.expect("a port for the app");
        let mut app = std::net::TcpStream::connect(("127.0.0.1", listen)).unwrap();
        app.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        app.write_all(b"$I\n").unwrap();
        let mut got = Vec::new();
        let mut b = [0u8; 64];
        while !got.ends_with(b"$I\n") {
            let n = laser.read(&mut b).unwrap();
            got.extend_from_slice(&b[..n]);
        }
        laser.write_all(b"[VER:1.1f.20170801:]\nok\n").unwrap();
        let mut back = Vec::new();
        while !String::from_utf8_lossy(&back).contains("ok") {
            let n = app.read(&mut b).unwrap();
            assert!(n > 0);
            back.extend_from_slice(&b[..n]);
        }
        assert!(String::from_utf8_lossy(&back).contains("VER:1.1f"));
        drop(app);
        std::thread::sleep(Duration::from_millis(200));
        let msg = stop().unwrap();
        assert!(msg.starts_with("Recorded 1 connection"), "{msg}");
        assert!(last().is_some());
        clear();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Ruida over UDP: the app's packets reach the laser, its answers come back, and the recording is unscrambled.
    #[test]
    fn ruida_udp_relay_records_and_unscrambles() {
        use pilight_core::ruida;
        use std::net::UdpSocket;
        let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // a stand-in Ruida on 127.0.0.1: answers ACK, and a scrambled reply to "read setting"
        let laser = UdpSocket::bind("127.0.0.1:0").unwrap();
        let to_laser = laser.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let mut b = [0u8; 2048];
            loop {
                let Ok((n, from)) = laser.recv_from(&mut b) else { return };
                let cmd = ruida::unscramble_all(&b[2..n], 0x88);
                laser.send_to(&[ruida::ACK], from).unwrap();
                if cmd.starts_with(&[0xDA, 0x00]) {
                    let reply: Vec<u8> = [0xDA, 0x01, 0x05, 0x7E, 0x00, 0x00, 0x00, 0x12, 0x34].iter().map(|&x| ruida::scramble(x, 0x88)).collect();
                    laser.send_to(&reply, from).unwrap();
                }
            }
        });
        let free = |_: ()| UdpSocket::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let (listen, from_laser) = (free(()), free(()));
        let dir = std::env::temp_dir().join(format!("pilight-rec-ruida-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        start_ruida(&dir, "127.0.0.1", listen, to_laser, from_laser).unwrap();
        // the app
        let app = UdpSocket::bind("127.0.0.1:0").unwrap();
        app.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        app.send_to(&ruida::udp_packet(&[0xDA, 0x00, 0x05, 0x7E], 0x88), ("127.0.0.1", listen)).unwrap();
        let mut b = [0u8; 2048];
        let (n, _) = app.recv_from(&mut b).unwrap();
        assert_eq!(&b[..n], &[ruida::ACK]);
        let (n, _) = app.recv_from(&mut b).unwrap();
        assert_eq!(ruida::unscramble_all(&b[..n], 0x88)[..2], [0xDA, 0x01]);
        app.send_to(&ruida::udp_packet(&[0xCC], 0x88), ("127.0.0.1", listen)).unwrap();
        let _ = app.recv_from(&mut b);
        std::thread::sleep(Duration::from_millis(100));
        let raw_path = NOW.lock().unwrap().as_ref().unwrap().raw.clone();
        let raw = std::fs::read_to_string(&raw_path).unwrap();
        let decoded = ruida_decode(&raw);
        let msg = stop().unwrap();
        assert!(msg.starts_with("Recorded 1 connection"), "{msg}");
        assert!(decoded.contains("magic 0x88"), "{decoded}");
        let c2m: Vec<Vec<u8>> = decoded
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|v| v["dir"] == "c2m")
            .map(|v| base64::engine::general_purpose::STANDARD.decode(v["b64"].as_str().unwrap()).unwrap())
            .collect();
        assert_eq!(c2m[0][2..], [0xDA, 0x00, 0x05, 0x7E]);
        assert_eq!(c2m[1][2..], [0xCC]);
        clear();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The system gives the laser's answers to PiLight's socket on one address even though the app holds the
    /// same port on every address (as LightBurn does with 40200), whichever of the two opened its port first.
    #[test]
    fn specific_address_wins_over_the_apps_wildcard_port() {
        use std::net::{SocketAddr, UdpSocket};
        let sock = |a: [u8; 4], p: u16| {
            let s = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::DGRAM, None).unwrap();
            s.set_reuse_address(true).unwrap(); // as Qt binds by default on Mac and Linux, and as PiLight does
            s.bind(&SocketAddr::from((a, p)).into()).map(|_| UdpSocket::from(s))
        };
        for app_first in [true, false] {
            let port = UdpSocket::bind("0.0.0.0:0").unwrap().local_addr().unwrap().port();
            let (_app, ours) = if app_first {
                let a = sock([0, 0, 0, 0], port).unwrap();
                (a, sock([127, 0, 0, 1], port).expect("bind next to the app's port"))
            } else {
                let o = sock([127, 0, 0, 1], port).unwrap();
                (sock([0, 0, 0, 0], port).expect("app binds after PiLight"), o)
            };
            ours.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            UdpSocket::bind("127.0.0.1:0").unwrap().send_to(b"hi", ("127.0.0.1", port)).unwrap();
            let mut b = [0u8; 8];
            assert_eq!(ours.recv(&mut b).unwrap(), 2, "app first: {app_first}");
        }
    }

    #[test]
    fn linux_rules_catch_the_app_but_not_the_recorder() {
        let r = nft_rules("192.168.3.40", &[23], "1000");
        assert!(r.contains("type nat hook output priority -100"), "{r}");
        assert!(r.contains("ip daddr 192.168.3.40 tcp dport { 23 } meta skuid 1000 tcp sport != 40000-40999 redirect"), "{r}");
        let r = nft_rules("10.0.0.5", &[28900, 8080], "501");
        assert!(r.contains("tcp dport { 28900, 8080 }"), "{r}");
    }

    /// `PILIGHT_RECORDING=<recording.jsonl> cargo test -p laserlink read_a_recording -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn read_a_recording() {
        let t = std::fs::read_to_string(std::env::var("PILIGHT_RECORDING").unwrap()).unwrap();
        let s = shorter(&t, "function=media_stream", 0, "live camera video");
        let cut = shorter(&s, "", 256 * 1024, "the rest");
        println!("{}", crate::readable::readable(&s));
        println!("KB: {} whole, {} without video, {} to send", t.len() / 1024, s.len() / 1024, cut.len() / 1024);
    }

    #[test]
    fn video_is_left_out_and_long_files_cut() {
        let b = base64::engine::general_purpose::STANDARD;
        let line = |conn: u64, dir: &str, d: &[u8]| serde_json::json!({ "t": 1.0, "conn": conn, "dir": dir, "b64": b.encode(d) }).to_string();
        let all = [
            line(1, "c2m", b"GET /websocket?function=file_stream"), line(2, "c2m", b"GET /websocket?function=media_stream"),
            line(1, "m2c", &[7; 900]), line(2, "m2c", &[8; 900]), line(1, "m2c", &[9; 900]), line(2, "c2m", b"bye"),
        ].join("\n");
        let s = shorter(&all, "function=media_stream", 0, "live camera video");
        assert!(!s.contains(&b.encode([8; 900])) && s.contains(&b.encode([7; 900])) && s.contains(&b.encode("bye")), "{s}");
        assert_eq!(s.matches("left out: live camera video").count(), 1);
        let s = shorter(&all, "", 1000, "the rest");
        assert!(s.contains(&b.encode([7; 900])) && !s.contains(&b.encode([9; 900])), "{s}");
    }

    #[test]
    fn stray_quotes_in_binary_dont_hide_secrets() {
        let t = "\u{1}\"x\"\"q\":6,\"digestdata\":\"abcd1234\",\"sessionToken\":\"TOKEN987zz\"}";
        let v = private_values(t);
        assert!(v.contains(&"abcd1234".to_string()) && v.contains(&"TOKEN987zz".to_string()), "{v:?}");
    }

    #[test]
    fn a_network_recording_takes_the_steps_and_hides_secrets() {
        use crate::pcap::tests::{file, tcp, LASER};
        let pcap = file(&[
            tcp(true, 80, 1, 0x18, b"$Sta/Password=hunter22\n"),
            tcp(false, 80, 1, 0x18, b"ok\r\n"),
            tcp(true, 80, 24, 0x18, b"M5\n"),
        ]);
        // packets at 1000.5, 1001.5 and 1002.5; the second step began between the last two
        let own = format!("{}\n{}\n", r#"{"t":0.1,"conn":0,"dir":"info","msg":"STEP Connect"}"#, r#"{"t":2.0,"conn":0,"dir":"info","msg":"STEP Stop"}"#);
        let text = with_pieces(&own, &crate::pcap::read(&pcap, LASER.into()).unwrap(), 1000.0);
        let (clean, hidden) = blank(&text);
        let read = crate::readable::readable(&clean);
        let (connect, stop) = read.split_once("=== Stop ===").unwrap();
        assert!(hidden == 1 && !read.contains("hunter22") && connect.contains("$Sta/Password=XXXX"), "{read}");
        assert!(connect.contains("← ok") && stop.contains("→ M5"), "{read}");
    }
}
