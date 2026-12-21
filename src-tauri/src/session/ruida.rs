//! Ruida controllers over the network (UDP) or their USB cable. PROTOTYPE, 2026-12-14: written from public descriptions of the protocol
//! (sources in `pilight_core::ruida_job`) and tried only against a stand-in (`crates/core/examples/virtual-ruida`),
//! never a real Ruida here. Owners have jogged and run jobs over the network and USB (2026-12-17).
//!
//! PiLight sends packets to the laser's port 50200 and listens on this computer's 40200, where a Ruida always answers
//! (so one program at a time can talk to one, RDWorks or LightBurn included). Every packet is acknowledged with one
//! byte; questions (`DA 00`) then get a second packet with the value.
//!
//! Over USB the controller is an FTDI serial port (0403:6001). The same scrambled commands go down it with no checksum
//! and no acknowledgements (the port's hardware flow control holds PiLight back), and a question's answer comes back as
//! 9 bytes. The key can't be found there: a question scrambled with the wrong key can read as the start of a command
//! that acts, so PiLight uses the key chosen in Device Settings, else 88 (most controllers), as other Ruida programs do.
//!
//! How a job starts is the laser's `jobStart` option: "panel" (default) stores it on the controller and the user starts
//! it at the laser's panel; "run" sends it to run at once.
//!
//! Safe by design: head moves use only the laser-off kinds (`D9` options 00 and 02), nothing writes the controller's
//! settings (`DA 01`), and packets of a job are never sent twice unless the laser asks (a repeated packet would
//! repeat its relative moves).

use std::io::{Read, Write};
use std::net::{SocketAddr, ToSocketAddrs, UdpSocket};

use super::*;
use crate::connect::{Connect, Cx};
use pilight_core::ruida::{self, Reply};
use pilight_core::ruida_job::{num5, read5, split};

/// How long a packet may wait for its acknowledgement while a job is sent (the laser may be busy storing it).
const ACK_WAIT: Duration = Duration::from_secs(4);
/// The same for a question or an order.
const QUICK: Duration = Duration::from_millis(600);
/// Frames run at this speed, mm/s.
const FRAME_SPEED: f64 = 100.0;
/// The head is at a corner of the frame when this near it, µm.
const FRAME_NEAR: i64 = 100;
/// A frame's move is over, wherever it ended, once the head hasn't moved for this long.
const FRAME_REST: Duration = Duration::from_millis(1500);

pub struct RuidaConnect;
pub static RUIDA_CONNECT: RuidaConnect = RuidaConnect;

impl Connect for RuidaConnect {
    fn id(&self) -> &'static str {
        "ruida"
    }
    fn opens(&self, kind: &str, _m: &Machine) -> Result<bool, String> {
        match kind {
            "ruida" | "serial" => Ok(true),
            _ => Ok(false),
        }
    }
    fn open(&self, cx: &Cx, kind: &str, address: &str, machine: Machine) -> Result<(), String> {
        let (link, about) = if kind == "serial" { open_usb(address, ruida::key_of(&machine))? } else { open(address, ruida::UDP_TO_LASER, ruida::UDP_FROM_LASER, ruida::key_of(&machine))? };
        cx.start(move |app, rx| run_ruida(app, rx, link, about, machine));
        Ok(())
    }
}

/// What a Ruida at this address says it is (Test link, the Add Laser wizard). Nothing moves.
pub fn identify(address: &str, m: &Machine) -> Result<String, String> {
    let (_, a) = open(address, ruida::UDP_TO_LASER, ruida::UDP_FROM_LASER, ruida::key_of(m))?;
    Ok(a.name())
}

/// What a Ruida on this USB port says it is (Test link). Nothing moves.
pub fn identify_usb(port: &str, m: &Machine) -> Result<String, String> {
    let (_, a) = open_usb(port, ruida::key_of(m))?;
    Ok(a.name())
}

/// What the controller said on connecting.
struct About {
    /// the controller's card number (its high half names the model)
    card: i64,
    key: u8,
    /// its work area, mm
    bed: Option<(f64, f64)>,
}

impl About {
    fn name(&self) -> String {
        let bed = self.bed.map(|(w, h)| format!(", {w:.0} × {h:.0} mm")).unwrap_or_default();
        format!("Ruida controller (card {:04X}{bed})", (self.card >> 16) & 0xFFFF)
    }
}

/// Every Ruida among these addresses and what it says it is (Find my Laser): each is asked "are you there?", then
/// the ones that answer, what they are. Nothing moves. An error if another program holds the port Ruidas answer to:
/// then none can be found.
pub fn scan(hosts: &[std::net::Ipv4Addr]) -> std::io::Result<Vec<(String, String)>> {
    scan_on(hosts, ruida::UDP_TO_LASER, ruida::UDP_FROM_LASER)
}

fn scan_on(hosts: &[std::net::Ipv4Addr], to_port: u16, from_port: u16) -> std::io::Result<Vec<(String, String)>> {
    let mut seen: Vec<std::net::IpAddr> = Vec::new();
    {
        let sock = UdpSocket::bind(("0.0.0.0", from_port))?;
        let _ = sock.set_read_timeout(Some(Duration::from_millis(100)));
        let p = ruida::udp_packet(&[ruida::ENQ], ruida::MAGICS[0]);
        for h in hosts {
            let _ = sock.send_to(&p, (*h, to_port));
        }
        let end = Instant::now() + Duration::from_millis(1500);
        let mut b = [0u8; 64];
        while Instant::now() < end {
            if let Ok((1, from)) = sock.recv_from(&mut b) {
                if ruida::key_from_ack(b[0]).is_some() && !seen.contains(&from.ip()) {
                    seen.push(from.ip());
                }
            }
        }
    }
    Ok(seen
        .into_iter()
        .filter_map(|ip| open(&ip.to_string(), to_port, from_port, None).ok().map(|(_, a)| (ip.to_string(), a.name())))
        .collect())
}

// ------------------------------------------------------------------ the link

/// What a Ruida's USB cable looks like to PiLight: a port to write to and read from (a real serial port, or the
/// stand-in's in the tests).
trait UsbPort: Send {
    fn write_all(&mut self, b: &[u8]) -> std::io::Result<()>;
    /// What came, waiting up to `wait` for anything (0: nothing came).
    fn read(&mut self, buf: &mut [u8], wait: Duration) -> std::io::Result<usize>;
    /// Forget what came and hasn't been read.
    fn clear_input(&mut self);
}

impl UsbPort for Box<dyn serialport::SerialPort> {
    fn write_all(&mut self, b: &[u8]) -> std::io::Result<()> {
        // the laser may hold PiLight back while it's busy (storing a job): as long as a packet may wait on the network
        let _ = self.set_timeout(ACK_WAIT);
        Write::write_all(self, b)?;
        self.flush()
    }
    fn read(&mut self, buf: &mut [u8], wait: Duration) -> std::io::Result<usize> {
        let _ = self.set_timeout(wait.max(Duration::from_millis(1)));
        match Read::read(self, buf) {
            Err(e) if e.kind() == std::io::ErrorKind::TimedOut => Ok(0),
            r => r,
        }
    }
    fn clear_input(&mut self) {
        let _ = self.clear(serialport::ClearBuffer::Input);
    }
}

enum Wire {
    Udp { sock: UdpSocket, to: SocketAddr },
    Usb { port: Box<dyn UsbPort>, name: String },
}

struct Link_ {
    wire: Wire,
    key: u8,
    /// answers that came while waiting for an acknowledgement
    early: Vec<Vec<u8>>,
}

#[derive(Debug, PartialEq)]
enum Fail {
    /// nothing came back in time
    Silent,
    /// the laser refused the packet
    Refused,
    Net(String),
}

impl Fail {
    fn text(&self) -> String {
        match self {
            Fail::Silent => "the laser didn't answer".into(),
            Fail::Refused => "the laser refused it".into(),
            Fail::Net(e) => e.clone(),
        }
    }
}

fn open(address: &str, to_port: u16, from_port: u16, key: Option<u8>) -> Result<(Link_, About), String> {
    let host = address.trim().split(':').next().unwrap_or("");
    if host.is_empty() {
        return Err("Enter the laser's IP address first (it's on the laser's panel, in its network settings).".into());
    }
    let to = (host, to_port)
        .to_socket_addrs()
        .map_err(|e| format!("{host} isn't an address PiLight can reach: {e}"))?
        .find(|a| a.is_ipv4())
        .ok_or_else(|| format!("{host} has no IPv4 address."))?;
    let sock = UdpSocket::bind(("0.0.0.0", from_port))
        .map_err(|e| format!("Another program is already listening for a Ruida on this computer (UDP port {from_port}: {e}). Close RDWorks, LightBurn or the other laser's connection, then try again."))?;
    let mut l = Link_ { wire: Wire::Udp { sock, to }, key: key.unwrap_or(ruida::MAGICS[0]), early: Vec::new() };
    if key.is_none() {
        l.find_key().map_err(|e| format!("{e} ({host})"))?;
    }
    let card = l
        .get(ruida::MEM_CARD)
        .map_err(|e| format!("No Ruida answered at {host}: {}. Check the address on the laser's panel, and that the laser is on this network.", e.text()))?;
    let about = l.about(card);
    Ok((l, about))
}

/// A Ruida on its USB cable, at this serial port.
fn open_usb(port: &str, key: Option<u8>) -> Result<(Link_, About), String> {
    let name = port.trim();
    if name.is_empty() {
        return Err("Choose the laser's USB port first (plug the laser in and switch it on).".into());
    }
    // the controller's USB chip is a FIFO, so the speed is only nominal; flow control is what paces PiLight
    let p = serialport::new(name, 115_200)
        .flow_control(serialport::FlowControl::Hardware)
        .timeout(Duration::from_millis(50))
        .open()
        .map_err(|e| format!("Couldn't open {name}: {e}. Close RDWorks, LightBurn or anything else using the laser, then try again."))?;
    usb_link(Box::new(p), name, key)
}

fn usb_link(port: Box<dyn UsbPort>, name: &str, key: Option<u8>) -> Result<(Link_, About), String> {
    let mut l = Link_ { wire: Wire::Usb { port, name: name.into() }, key: key.unwrap_or(ruida::MAGICS[0]), early: Vec::new() };
    let card = l.get(ruida::MEM_CARD).map_err(|e| {
        let k = if key.is_some() { "the controller key chosen in Device Settings" } else { "key 88, which most controllers use" };
        format!("No Ruida answered on {name}: {}. Check that the laser is on and this is its port. PiLight asked with {k}: if the laser's controller uses another, choose it in Device Settings ▸ Machine & Work Area ▸ Controller key.", e.text())
    })?;
    let about = l.about(card);
    Ok((l, about))
}

impl Link_ {
    /// Where the laser is: its address, or its USB port.
    fn place(&self) -> String {
        match &self.wire {
            Wire::Udp { to, .. } => to.ip().to_string(),
            Wire::Usb { name, .. } => name.clone(),
        }
    }

    /// The rest of what it says about itself, after its card number.
    fn about(&mut self, card: i64) -> About {
        let bed = match (self.get(ruida::MEM_BED_X), self.get(ruida::MEM_BED_Y)) {
            (Ok(x), Ok(y)) if x > 0 && y > 0 => Some((x as f64 / 1000.0, y as f64 / 1000.0)),
            _ => None,
        };
        About { card, key: self.key, bed }
    }

    /// The next packet from the laser, within `wait`.
    fn hear(&mut self, wait: Duration) -> Result<Option<Vec<u8>>, Fail> {
        let end = Instant::now() + wait;
        let mut b = [0u8; 2048];
        let (sock, to) = match &mut self.wire {
            Wire::Udp { sock, to } => (sock, *to),
            // USB: whatever has come (it's a stream, not packets)
            Wire::Usb { port, .. } => loop {
                let left = end.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return Ok(None);
                }
                match port.read(&mut b, left) {
                    Ok(0) => {}
                    Ok(n) => return Ok(Some(b[..n].to_vec())),
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(e) => return Err(Fail::Net(format!("the laser's USB connection failed: {e}"))),
                }
            },
        };
        loop {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(None);
            }
            sock.set_read_timeout(Some(left.max(Duration::from_millis(1)))).map_err(|e| Fail::Net(e.to_string()))?;
            match sock.recv_from(&mut b) {
                // only this laser (a second Ruida answers to the same port)
                Ok((n, from)) if n > 0 && from.ip() == to.ip() => return Ok(Some(b[..n].to_vec())),
                Ok(_) => {}
                // Windows reports a closed port at the other end as a reset: the laser may still be starting
                Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut | std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::Interrupted) => {}
                Err(e) => return Err(Fail::Net(e.to_string())),
            }
        }
    }

    /// Forget anything that came late.
    fn hush(&mut self) {
        self.early.clear();
        match &mut self.wire {
            Wire::Udp { sock, .. } => {
                let mut b = [0u8; 2048];
                if sock.set_nonblocking(true).is_ok() {
                    while sock.recv_from(&mut b).is_ok() {}
                }
                let _ = sock.set_nonblocking(false);
            }
            Wire::Usb { port, .. } => port.clear_input(),
        }
    }

    /// Send a packet of commands and wait for its acknowledgement. Sent again only when the laser asks.
    fn send(&mut self, commands: &[u8], wait: Duration) -> Result<(), Fail> {
        let to = match &mut self.wire {
            Wire::Udp { to, .. } => *to,
            // USB: no checksum and no acknowledgement; the port's flow control holds PiLight back while the laser is busy
            Wire::Usb { port, .. } => {
                let b: Vec<u8> = commands.iter().map(|&c| ruida::scramble(c, self.key)).collect();
                return port.write_all(&b).map_err(|e| Fail::Net(format!("couldn't send to the laser over USB: {e}")));
            }
        };
        let p = ruida::udp_packet(commands, self.key);
        for _ in 0..4 {
            let Wire::Udp { sock, .. } = &self.wire else { unreachable!() };
            sock.send_to(&p, to).map_err(|e| Fail::Net(format!("couldn't send to the laser: {e}")))?;
            let end = Instant::now() + wait;
            loop {
                let Some(d) = self.hear(end.saturating_duration_since(Instant::now()))? else { return Err(Fail::Silent) };
                if d.len() > 1 {
                    self.early.push(d);
                    continue;
                }
                match ruida::reply(d[0], self.key) {
                    Some(Reply::Got) => return Ok(()),
                    Some(Reply::Again) => break,
                    Some(Reply::Error) => return Err(Fail::Refused),
                    _ => {}
                }
            }
        }
        Err(Fail::Refused)
    }

    /// Send an order (Stop, Pause, a move…) and make sure the laser heard it. On the network its acknowledgement says
    /// so; USB has none, so the laser is asked its status straight after: no answer, not heard.
    fn order(&mut self, commands: &[u8]) -> Result<(), Fail> {
        self.send(commands, QUICK)?;
        if matches!(self.wire, Wire::Usb { .. }) {
            self.get(ruida::MEM_STATUS)?;
        }
        Ok(())
    }

    /// Ask for a value.
    fn get(&mut self, mem: u16) -> Result<i64, Fail> {
        self.hush();
        let q = ruida::ask(mem);
        self.send(&q, QUICK)?;
        let end = Instant::now() + QUICK;
        let usb = matches!(self.wire, Wire::Usb { .. });
        let a = [q[0], 0x01, q[2], q[3]];
        // USB brings a stream: the answer's 9 bytes may come in pieces
        let mut got = Vec::new();
        loop {
            let d = match self.early.pop() {
                Some(d) => d,
                None => self.hear(end.saturating_duration_since(Instant::now()))?.ok_or(Fail::Silent)?,
            };
            if usb {
                got.extend(d);
                let un = ruida::unscramble_all(&got, self.key);
                if let Some(at) = un.windows(4).position(|w| w == a) {
                    if un.len() >= at + 9 {
                        return Ok(read5(&un[at + 4..]));
                    }
                }
                continue;
            }
            let un = ruida::unscramble_all(&d, self.key);
            // the answer alone, or after a checksum
            for at in [0, 2] {
                if un.len() >= at + 9 && un[at..at + 4] == a {
                    return Ok(read5(&un[at + 4..]));
                }
            }
        }
    }

    /// Which key this controller scrambles with: its acknowledgement of "are you there?" shows it.
    fn find_key(&mut self) -> Result<(), String> {
        let mut odd = None;
        for _ in 0..3 {
            self.hush();
            // only on the network: over USB the controller doesn't answer it (see the top of this file)
            let Wire::Udp { sock, to } = &self.wire else { return Ok(()) };
            sock.send_to(&ruida::udp_packet(&[ruida::ENQ], ruida::MAGICS[0]), *to).map_err(|e| format!("Couldn't send to the laser: {e}"))?;
            while let Some(d) = self.hear(Duration::from_secs(1)).map_err(|e| e.text())? {
                if d.len() != 1 {
                    continue;
                }
                match ruida::key_from_ack(d[0]) {
                    Some(k) => {
                        self.key = k;
                        return Ok(());
                    }
                    None => {
                        odd = Some(d[0]);
                        break;
                    }
                }
            }
        }
        Err(match odd {
            Some(b) => format!("Something answered ({b:02x}), but not the way PiLight knows a Ruida to. Please report it, with the controller's model"),
            None => "No Ruida answered. Check the address on the laser's panel, and that the laser is switched on and on this network".into(),
        })
    }
}

// ------------------------------------------------------------------ the session

enum Job {
    None,
    /// on the controller, waiting for Start on its panel
    Stored { name: String, est_s: f64 },
    /// sent to run at once; the laser hasn't said it's running yet
    Sent { since: Instant, est_s: f64 },
    Running { since: Instant, est_s: f64, quiet: u32 },
}

struct Frame {
    /// µm, the next corner first
    to: std::collections::VecDeque<(i64, i64)>,
    speed: f64,
    /// the move under way: where it ends, and when it was sent
    sent: Option<((i64, i64), Instant)>,
    /// the move under way is the two-axis one
    slanted: bool,
    /// the first corner is reached
    begun: bool,
    /// this laser didn't take the two-axis move
    one_axis: bool,
    /// where the head was last, and since when
    at: ((i64, i64), Instant),
}

pub(super) struct RuidaSession {
    link: Link_,
    job: Job,
    frame: Option<Frame>,
    paused: bool,
    busy: bool,
    moving: bool,
    /// µm
    pos: Option<(i64, i64)>,
    /// the laser's settings: which corner its positions count from, its work area
    m: Box<Machine>,
    heard: Instant,
    asked: Instant,
    /// homing: the controller may not answer until it's done
    homing: Option<Instant>,
}

fn run_ruida<R: Runtime>(app: AppHandle<R>, rx: Receiver<Cmd>, link: Link_, about: About, m: Machine) {
    let h = Host { app: &app, rx: &rx };
    h.console("info", format!("Connected to a {} at {} (key {:02X}).", about.name(), link.place(), about.key));
    h.console("info", "PiLight's Ruida support is new. Stay at the laser, and try a small job at low power first.".into());
    if let Some((w, d)) = about.bed.filter(|(w, d)| (w - m.bed_w).abs() > 1.0 || (d - m.bed_h).abs() > 1.0) {
        h.console("error", format!("The laser says its work area is {w:.0} × {d:.0} mm, but PiLight has {:.0} × {:.0} mm. Change it in Device Settings ▸ Machine & Work Area, or jobs will land in the wrong place.", m.bed_w, m.bed_h));
    }
    let now = Instant::now();
    let mut s = RuidaSession { link, job: Job::None, frame: None, paused: false, busy: false, moving: false, pos: None, m: Box::new(m), heard: now, asked: now - Duration::from_secs(1), homing: None };
    super::run(&app, &rx, &mut s);
}

fn progress<R: Runtime>(h: &Host<R>, running: bool, est_s: f64, elapsed_s: f64, whole: bool) {
    let total = (est_s * 1000.0).max(1.0) as usize;
    // the laser doesn't say how far it is: by time, and not finished until it says so
    let acked = if whole { total } else { ((elapsed_s * 1000.0) as usize).min(total * 99 / 100) };
    super::emit(h.app, "laser-progress", Progress { running, by_time: true, estimate_s: est_s, sent: total, acked, total, elapsed_s, ..Default::default() });
}

impl RuidaSession {
    fn order<R: Runtime>(&mut self, h: &Host<R>, c: &[u8], what: &str) -> bool {
        self.link.hush();
        match self.link.order(c) {
            Ok(()) => {
                self.heard = Instant::now();
                true
            }
            Err(e) => {
                h.console("error", format!("{what}: {}.", e.text()));
                false
            }
        }
    }

    /// Why the laser can't take a job, frame or move now.
    fn not_ready(&self) -> Option<String> {
        if self.homing.is_some() {
            Some("The laser is homing. Wait until it's done.".into())
        } else if self.frame.is_some() {
            Some("The laser is framing. Wait until it's done, or press Stop.".into())
        } else if self.busy || self.paused {
            Some("The laser is running a job. Stop it or wait for it to finish.".into())
        } else if self.moving {
            Some("The laser is moving. Wait a moment and try again.".into())
        } else {
            None
        }
    }

    fn status<R: Runtime>(&self, h: &Host<R>) {
        let state = match () {
            _ if self.paused => "Hold",
            _ if self.homing.is_some() => "Home",
            _ if self.busy || self.frame.is_some() => "Run",
            _ if self.moving => "Jog",
            _ => "Idle",
        };
        let (x, y) = self.pos.map_or((0.0, 0.0), |(x, y)| (x as f64 / 1000.0, y as f64 / 1000.0));
        // the laser counts from the corner it homes to; the design from its top left
        let (dx, dy) = self.m.to_design(x, y);
        super::emit(h.app, "laser-status", Status { state: state.into(), x: dx, y: dy, mx: x, my: y, has_pos: self.pos.is_some(), ..Default::default() });
    }

    fn ask(&mut self) -> Result<(), Fail> {
        let st = self.link.get(ruida::MEM_STATUS)?;
        let x = self.link.get(ruida::MEM_X)?;
        let y = self.link.get(ruida::MEM_Y)?;
        self.busy = st & ruida::STATUS_JOB != 0;
        self.moving = st & ruida::STATUS_MOVING != 0;
        self.pos = Some((x, y));
        self.heard = Instant::now();
        Ok(())
    }

    /// What the laser's "running a job" means for the job PiLight sent.
    fn follow_job<R: Runtime>(&mut self, h: &Host<R>) {
        self.job = match std::mem::replace(&mut self.job, Job::None) {
            Job::Stored { est_s, .. } | Job::Sent { est_s, .. } if self.busy => {
                h.console("info", "The job is running.".into());
                progress(h, true, est_s, 0.0, false);
                Job::Running { since: Instant::now(), est_s, quiet: 0 }
            }
            Job::Sent { since, est_s } if since.elapsed() > Duration::from_secs(20) => {
                h.console("error", "The laser took the job but hasn't said it's running. Look at its panel: it may be showing a message.".into());
                progress(h, false, est_s, 0.0, false);
                Job::None
            }
            Job::Running { since, est_s, .. } if self.busy || self.paused => {
                progress(h, true, est_s, since.elapsed().as_secs_f64(), false);
                Job::Running { since, est_s, quiet: 0 }
            }
            // idle twice running, so one odd answer doesn't end it
            Job::Running { since, est_s, quiet } if quiet < 1 => Job::Running { since, est_s, quiet: quiet + 1 },
            Job::Running { since, est_s, .. } => {
                let t = since.elapsed().as_secs_f64();
                h.console("info", format!("The job ended after {t:.1} s."));
                progress(h, false, est_s, t, true);
                Job::None
            }
            j => j,
        };
    }

    /// Moves a frame on, one move at a time. Sides along X or Y (and the way to the first corner) go with the move the
    /// jog buttons use, from where the head is: the one seen working on real lasers. A slanted side (framing an outline)
    /// tries the two-axis move, and goes one axis at a time if the head doesn't end up where it should.
    fn follow_frame<R: Runtime>(&mut self, h: &Host<R>) {
        let (Some(f), Some(p)) = (&mut self.frame, self.pos) else { return };
        let near = |a: i64, b: i64| (a - b).abs() <= FRAME_NEAR;
        if f.at.0 != p {
            f.at = (p, Instant::now());
        }
        if let Some((to, sent)) = f.sent {
            if !(near(p.0, to.0) && near(p.1, to.1)) {
                // resting somewhere else: the move was ignored, or meant something else to this controller
                if sent.elapsed() < FRAME_REST || f.at.1.elapsed() < FRAME_REST {
                    return;
                }
                if !f.slanted {
                    let mm = |v: i64| v as f64 / 1000.0;
                    let text = format!("The laser didn't make the frame's move, so framing stopped: its head is at X {:.1}, Y {:.1} mm from its own zero, and should be at X {:.1}, Y {:.1}. Check its panel for a message, and that nothing is in the way.", mm(p.0), mm(p.1), mm(to.0), mm(to.1));
                    self.frame = None;
                    self.halt(h);
                    return h.alert(text);
                }
                f.one_axis = true;
                h.console("info", "This laser didn't take a slanted move: framing one axis at a time.".into());
            }
            f.sent = None;
        }
        while f.to.front().is_some_and(|c| near(p.0, c.0) && near(p.1, c.1)) {
            f.to.pop_front();
            f.begun = true;
        }
        let Some(&(x, y)) = f.to.front() else {
            self.frame = None;
            return h.console("info", "Framing done.".into());
        };
        let mut c = vec![0xC9, 0x02];
        c.extend(num5((f.speed * 1000.0) as i64));
        f.slanted = f.begun && !f.one_axis && !near(p.0, x) && !near(p.1, y);
        let to = if f.slanted {
            // 00: laser off, to a position on the work area
            c.extend([0xD9, 0x10, 0x00]);
            c.extend(num5(x));
            c.extend(num5(y));
            (x, y)
        } else {
            // 02: laser off, from where the head is
            let (axis, d, to) = if near(p.0, x) { (0x01, y - p.1, (p.0, y)) } else { (0x00, x - p.0, (x, p.1)) };
            c.extend([0xD9, axis, 0x02]);
            c.extend(num5(d));
            to
        };
        f.sent = Some((to, Instant::now()));
        if !self.order(h, &c, "Framing stopped") {
            self.frame = None;
            self.halt(h);
        }
    }

    /// Stop, sent until the laser takes it. Says so at once when it doesn't.
    fn halt<R: Runtime>(&mut self, h: &Host<R>) -> bool {
        for _ in 0..4 {
            self.link.hush();
            if self.link.order(&[0xD8, 0x01]).is_ok() {
                self.heard = Instant::now();
                return true;
            }
        }
        h.alert("The laser didn't answer Stop. Stop it at the laser now: its Stop button, or the emergency stop.".into());
        false
    }

    /// Send a job's commands, packet by packet. `Ok(false)`: Stop was pressed on the way. `quit`: Disconnect was.
    fn upload<R: Runtime>(&mut self, h: &Host<R>, commands: &[u8], runs: bool, quit: &mut bool) -> Result<bool, String> {
        // answers still under way would be taken for this job's acknowledgements
        self.link.get(ruida::MEM_STATUS).map_err(|e| e.text())?;
        self.link.hush();
        let mut heard = Heard::Nothing;
        let mut packet: Vec<u8> = Vec::with_capacity(ruida::MAX_PACKET);
        let cmds = split(commands);
        for (i, c) in cmds.iter().enumerate() {
            packet.extend_from_slice(c);
            if cmds.get(i + 1).is_some_and(|n| packet.len() + n.len() <= ruida::MAX_PACKET) {
                continue;
            }
            self.link.send(&packet, ACK_WAIT).map_err(|e| e.text())?;
            self.heard = Instant::now();
            packet.clear();
            heard.listen(h, "The job is still on its way to the laser.");
            *quit = heard == Heard::Quit;
            // a job that runs as it arrives stops at once; one being stored is finished (it runs only from the
            // panel), so the controller isn't left in the middle of a file
            if heard != Heard::Nothing && runs {
                self.halt(h);
                return Ok(false);
            }
        }
        Ok(heard == Heard::Nothing)
    }
}

impl<R: Runtime> Session<R> for RuidaSession {
    fn line(&mut self, h: &Host<R>, l: String) {
        let l = l.trim().to_uppercase();
        if l == "$H" {
            if let Some(why) = self.not_ready() {
                return h.console("error", why);
            }
            if self.order(h, &[0xD8, 0x2A], "Home") {
                h.console("info", "Homing…".into());
                self.homing = Some(Instant::now());
                self.status(h);
            }
            return;
        }
        let Some(j) = l.strip_prefix("$J=") else {
            return h.console("error", "A Ruida doesn't take G-code. The Move buttons, Home, Frame and Start work.".into());
        };
        if let Some(why) = self.not_ready() {
            return h.console("error", why);
        }
        let Some(pos) = self.pos else { return h.console("error", "The laser hasn't said where its head is yet.".into()) };
        let word = |k: char| j.split_whitespace().find_map(|w| w.strip_prefix(k).and_then(|v| v.parse::<f64>().ok())).filter(|v| v.is_finite());
        if !j.split_whitespace().any(|w| w == "G91") || word('A').is_some() || word('Z').is_some() {
            return h.console("error", "PiLight can only move a Ruida's head in X and Y.".into());
        }
        let speed = (word('F').unwrap_or(3000.0) / 60.0).clamp(1.0, 500.0);
        let mut c = vec![0xC9, 0x02];
        c.extend(num5((speed * 1000.0) as i64));
        let mut any = false;
        for (axis, d, at, len) in [(0x00, word('X'), pos.0, self.m.bed_w), (0x01, word('Y'), pos.1, self.m.bed_h)] {
            // no further than the edge of the work area (a head already past it may come back)
            let Some(d) = d.map(|d| (d * 1000.0).round() as i64) else { continue };
            let max = (len * 1000.0) as i64;
            let d = if d > 0 { d.min((max - at).max(0)) } else { d.max(-at.max(0)) };
            if d != 0 {
                // 02: laser off, from where the head is
                c.extend([0xD9, axis, 0x02]);
                c.extend(num5(d));
                any = true;
            }
        }
        if !any {
            return h.console("info", "The head is at the edge of the work area.".into());
        }
        if self.order(h, &c, "Move") {
            self.moving = true;
        }
    }

    fn realtime(&mut self, h: &Host<R>, b: u8) {
        match b {
            b'!' if self.busy => {
                if self.order(h, &[0xD8, 0x02], "Pause") {
                    self.paused = true;
                }
            }
            b'~' if self.paused => {
                if self.order(h, &[0xD8, 0x03], "Resume") {
                    self.paused = false;
                }
            }
            0x18 => Session::<R>::stop(self, h),
            _ => {}
        }
        self.status(h);
    }

    fn planned_frame(&mut self, h: &Host<R>, path: Vec<(f64, f64)>, m: Box<Machine>, _thickness: f64) {
        if let Some(why) = self.not_ready() {
            return h.alert(why);
        }
        let pts: Vec<(f64, f64)> = path.iter().map(|&(x, y)| m.to_machine(x, y)).collect();
        if pts.is_empty() || pts.iter().any(|&(x, y)| !(x > -0.01 && y > -0.01 && x < m.bed_w + 0.01 && y < m.bed_h + 0.01)) {
            return h.alert("The frame runs off the work area, so the laser didn't move. Move the design in from the edge or, if Start From is Current position, move the head.".into());
        }
        // then back where the head was, or to the finish position (one past the edge is left out)
        let back = m.rest_at(pilight_core::model::Pt::new(0.0, 0.0)).filter(|&(x, y)| x > -0.01 && y > -0.01 && x < m.bed_w + 0.01 && y < m.bed_h + 0.01);
        let to = pts.iter().chain(&back).map(|&(x, y)| ((x * 1000.0).round() as i64, (y * 1000.0).round() as i64)).collect();
        self.frame = Some(Frame { to, speed: FRAME_SPEED.min(m.max_rate / 60.0).max(1.0), sent: None, slanted: false, begun: false, one_axis: false, at: ((i64::MIN, 0), Instant::now()) });
        self.m = m;
        h.console("info", "Framing (laser off)…".into());
        self.status(h);
    }

    fn planned_job(&mut self, h: &Host<R>, job: Box<pilight_core::plan::Job>, m: Box<Machine>, thickness: f64, _task: String) -> Next {
        let ctx = pilight_core::plugin::JobCtx { thickness, ..Default::default() };
        let built = match self.not_ready() {
            Some(why) => Err(why),
            None => pilight_core::plugin::plugin_for(&m).job_file(&job, &m, &ctx),
        };
        let commands = match built {
            Ok(pilight_core::plugin::JobFile::Upload(b)) => b,
            r => {
                upload_event(h.app, "failed", 0);
                h.alert(r.err().unwrap_or_else(|| "PiLight couldn't build the job.".into()));
                return Next::Go;
            }
        };
        let est_s = pilight_core::gcode::estimate(&job, &m).time_s;
        let runs = m.option("jobStart") == "run";
        self.m = m;
        // a name of its own each time, so an older job on the controller is never taken for this one
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
        let name = format!("PL{:06}", secs % 1_000_000);
        let file = if runs {
            commands
        } else {
            let mut f = vec![0xE8, 0x02, 0xE7, 0x01];
            f.extend(name.bytes());
            f.push(0);
            f.extend(commands);
            f
        };
        h.console("info", format!("Sending the job ({:.1} KB)…", file.len() as f64 / 1024.0));
        upload_event(h.app, "sending", file.len());
        let mut quit = false;
        let sent = self.upload(h, &file, runs, &mut quit);
        upload_event(h.app, if sent == Ok(true) { "done" } else { "failed" }, 0);
        match sent {
            Ok(true) if runs => {
                h.console("info", "The laser has the job and starts it by itself.".into());
                self.job = Job::Sent { since: Instant::now(), est_s };
            }
            Ok(true) => {
                h.console("info", format!("The job is stored on the laser as {name} ✓ Choose it under File on the laser's panel and press Start there."));
                self.job = Job::Stored { name, est_s };
            }
            Ok(false) if runs => h.console("info", "Stopped.".into()),
            Ok(false) => h.console("info", format!("Stopped. The job was already on its way, so the laser has it as {name}; it won't run unless you start it at the panel.")),
            Err(e) => {
                h.alert(format!("The job didn't get through: {e}. Don't run it from the panel: delete it there and send it again."));
                if runs {
                    self.halt(h);
                }
            }
        }
        if quit { Next::Quit } else { Next::Go }
    }

    fn stop(&mut self, h: &Host<R>) {
        self.frame = None;
        if !self.halt(h) {
            return;
        }
        (self.paused, self.busy, self.homing) = (false, false, None);
        match std::mem::replace(&mut self.job, Job::None) {
            Job::Running { since, est_s, .. } => progress(h, false, est_s, since.elapsed().as_secs_f64(), false),
            Job::Sent { est_s, .. } => progress(h, false, est_s, 0.0, false),
            // still there for the panel's Start
            Job::Stored { name, est_s } => {
                h.console("info", format!("{name} is still stored on the laser."));
                self.job = Job::Stored { name, est_s };
            }
            Job::None => {}
        }
        h.console("info", "Stopped.".into());
        self.status(h);
    }

    fn poll(&mut self, h: &Host<R>) -> Next {
        let every = Duration::from_millis(if self.frame.is_some() || self.moving { 60 } else { 250 });
        if self.asked.elapsed() < every {
            std::thread::sleep(Duration::from_millis(10));
            return Next::Go;
        }
        self.asked = Instant::now();
        match self.ask() {
            Ok(()) => {
                // homing is over once the head rests (the controller takes a moment to say it moves)
                if self.homing.is_some_and(|t| t.elapsed() > Duration::from_secs(1)) && !self.moving {
                    self.homing = None;
                    h.console("info", "Homed.".into());
                }
                self.follow_job(h);
                self.follow_frame(h);
                self.status(h);
            }
            Err(Fail::Net(e)) => {
                h.console("error", format!("Lost the laser: {e}"));
                return self.lost(h);
            }
            Err(_) => {
                let patience = if self.homing.is_some() { 90 } else { 10 };
                if self.heard.elapsed() > Duration::from_secs(patience) {
                    h.console("error", format!("The laser hasn't answered for {patience} s. Is it still on the network?"));
                    return self.lost(h);
                }
            }
        }
        Next::Go
    }

    fn close(&mut self, h: &Host<R>) {
        // a frame is moved corner by corner from here: don't leave the head on its way
        if self.frame.take().is_some() {
            self.halt(h);
        }
    }
}

impl RuidaSession {
    fn lost<R: Runtime>(&mut self, h: &Host<R>) -> Next {
        self.frame = None;
        if let Job::Running { since, est_s, .. } = std::mem::replace(&mut self.job, Job::None) {
            progress(h, false, est_s, since.elapsed().as_secs_f64(), false);
            h.alert("PiLight lost the connection while a job was running. The laser carries on by itself: watch it, and stop it at the laser if you need to.".into());
        }
        Next::Quit
    }
}

#[cfg(test)]
#[path = "../../../crates/core/examples/virtual-ruida/sim.rs"]
mod sim;

#[cfg(test)]
mod tests;
