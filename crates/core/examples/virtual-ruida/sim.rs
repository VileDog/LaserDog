//! A stand-in Ruida controller on UDP: checks each packet's checksum, answers as the public descriptions say a real
//! one does, keeps the files it's sent, runs them when started and moves its head. It knows only what PiLight's driver
//! knows, so it proves PiLight does what it means to, not that a real Ruida agrees.

use std::net::UdpSocket;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pilight_core::ruida::*;
use pilight_core::ruida_job::{num5, read, read5, split};

#[derive(Default)]
pub struct State {
    /// files stored, by name
    pub files: Vec<(String, Vec<u8>)>,
    /// files run, in order
    pub ran: Vec<Vec<u8>>,
    /// realtime commands taken (D8 …, D9 …), unscrambled
    pub orders: Vec<Vec<u8>>,
    pub paused: bool,
    /// answer nothing (the network is gone)
    pub deaf: bool,
    /// ask for the next packet again this many times
    pub garble: u32,
    /// take the two-axis move (D9 10) and do nothing
    pub no_xy: bool,
    /// take every move and do nothing
    pub stuck: bool,
    run_until: Option<Instant>,
    /// µm, and the move under way: from, to, start, seconds
    pos: (f64, f64),
    going: Option<((f64, f64), (f64, f64), Instant, f64)>,
    speed: f64,
    receiving: Option<(Option<String>, Vec<u8>)>,
    store: bool,
}

impl State {
    pub fn at(&self) -> (f64, f64) {
        match self.going {
            Some((a, b, t, s)) => {
                let k = if s <= 0.0 { 1.0 } else { (t.elapsed().as_secs_f64() / s).min(1.0) };
                (a.0 + (b.0 - a.0) * k, a.1 + (b.1 - a.1) * k)
            }
            None => self.pos,
        }
    }
    fn moving(&self) -> bool {
        self.going.is_some_and(|(_, _, t, s)| t.elapsed().as_secs_f64() < s)
    }
    fn go(&mut self, x: f64, y: f64) {
        let a = self.at();
        let d = (x - a.0).hypot(y - a.1);
        self.pos = (x, y);
        self.going = Some((a, (x, y), Instant::now(), d / self.speed.max(1000.0)));
    }
    /// Start, as on the laser's panel: run the file stored last.
    pub fn press_start(&mut self, seconds: f64) -> bool {
        let Some(f) = self.files.last().map(|f| f.1.clone()) else { return false };
        self.run(f, seconds);
        true
    }
    fn run(&mut self, f: Vec<u8>, seconds: f64) {
        self.ran.push(f);
        self.run_until = Some(Instant::now() + Duration::from_secs_f64(seconds));
    }
    fn running(&self) -> bool {
        self.run_until.is_some_and(|t| t > Instant::now()) || (self.paused && self.run_until.is_some())
    }

    /// One command; its answer, if it has one.
    fn take(&mut self, c: &[u8], bed: (f64, f64)) -> Option<Vec<u8>> {
        let opens_file = matches!((c[0], c.get(1)), (0xD8, Some(0x10..=0x12)) | (0xF0, _));
        if let Some((name, data)) = &mut self.receiving {
            if c.starts_with(&[0xE7, 0x01]) && data.is_empty() {
                *name = Some(c[2..].iter().take_while(|b| **b != 0).map(|b| *b as char).collect());
                return None;
            }
            data.extend_from_slice(c);
            if c[0] == 0xD7 {
                let (name, data) = self.receiving.take().unwrap();
                if self.store {
                    self.files.push((name.unwrap_or_default(), data));
                } else {
                    self.run(data, 1.0);
                }
                self.store = false;
            }
            return None;
        }
        if c.starts_with(&[0xE8, 0x02]) {
            self.store = true;
            self.receiving = Some((None, Vec::new()));
            return None;
        }
        if opens_file {
            self.receiving = Some((None, c.to_vec()));
            return None;
        }
        match (c[0], c.get(1).copied()) {
            (0xDA, Some(0)) if c.len() == 4 => {
                let mem = (c[2] as u16) << 8 | c[3] as u16;
                let (x, y) = self.at();
                let v = match mem {
                    MEM_STATUS => (if self.running() { STATUS_JOB } else { 0 }) | (if self.moving() { STATUS_MOVING } else { 0 }),
                    MEM_X => x.round() as i64,
                    MEM_Y => y.round() as i64,
                    MEM_BED_X => (bed.0 * 1000.0) as i64,
                    MEM_BED_Y => (bed.1 * 1000.0) as i64,
                    MEM_CARD => 0x6510_6510,
                    _ => 0,
                };
                let mut r = vec![0xDA, 0x01, c[2], c[3]];
                r.extend(num5(v));
                return Some(r);
            }
            (0xC9, Some(2)) if c.len() == 7 => self.speed = read5(&c[2..]) as f64,
            (0xD8, Some(k)) => {
                self.orders.push(c.to_vec());
                match k {
                    1 => {
                        (self.run_until, self.paused) = (None, false);
                        self.pos = self.at();
                        self.going = None;
                    }
                    2 => self.paused = true,
                    3 => self.paused = false,
                    0x2A => {
                        self.speed = 100_000.0;
                        self.go(0.0, 0.0)
                    }
                    _ => {}
                }
            }
            (0xD9, Some(k)) => {
                self.orders.push(c.to_vec());
                let (x, y) = self.at();
                let rel = c[2] == 2;
                match k {
                    _ if self.stuck => {}
                    0x10 if self.no_xy => {}
                    0x00 => self.go(read5(&c[3..]) as f64 + if rel { x } else { 0.0 }, y),
                    0x01 => self.go(x, read5(&c[3..]) as f64 + if rel { y } else { 0.0 }),
                    0x10 => self.go(read5(&c[3..]) as f64, read5(&c[8..]) as f64),
                    _ => {}
                }
            }
            _ => {}
        }
        None
    }
}

pub struct Sim {
    pub state: Arc<Mutex<State>>,
    #[allow(dead_code)] // the tests ask which port it got
    pub port: u16,
    stop: Arc<AtomicBool>,
}

impl Sim {
    /// Listen on `port` (0: any) and answer to `reply_port` at whoever sends. `key`: how it scrambles.
    pub fn start(port: u16, reply_port: u16, key: u8, bed: (f64, f64), log: bool) -> std::io::Result<Sim> {
        let sock = UdpSocket::bind(("127.0.0.1", port))?;
        sock.set_read_timeout(Some(Duration::from_millis(50)))?;
        let port = sock.local_addr()?.port();
        let state = Arc::new(Mutex::new(State { speed: 100_000.0, ..Default::default() }));
        let stop = Arc::new(AtomicBool::new(false));
        let (st, sp) = (state.clone(), stop.clone());
        std::thread::spawn(move || {
            let mut b = [0u8; 2048];
            while !sp.load(Ordering::SeqCst) {
                let Ok((n, from)) = sock.recv_from(&mut b) else { continue };
                let to = (from.ip(), reply_port);
                let mut s = st.lock().unwrap();
                if s.deaf {
                    continue;
                }
                let say = |un: &[u8]| {
                    let _ = sock.send_to(&un.iter().map(|&x| scramble(x, key)).collect::<Vec<_>>(), to);
                };
                if !udp_checksum_ok(&b[..n]) || s.garble > 0 {
                    s.garble = s.garble.saturating_sub(1);
                    say(&[0xCF]);
                    continue;
                }
                say(&[0xCC]);
                let un = unscramble_all(&b[2..n], key);
                for c in split(&un) {
                    let (files, ran) = (s.files.len(), s.ran.len());
                    if log && s.receiving.is_none() && c[0] != 0xDA && c[0] != ENQ {
                        println!("← {c:02x?}");
                    }
                    if let Some(a) = s.take(c, bed) {
                        say(&a);
                    }
                    if log && (s.files.len() > files || s.ran.len() > ran) {
                        let (what, data) = if s.ran.len() > ran { ("running".to_string(), s.ran.last().unwrap()) } else { (format!("stored {}", s.files.last().unwrap().0), &s.files.last().unwrap().1) };
                        println!("{what}: {} bytes", data.len());
                        match read(data) {
                            Ok(r) => r.parts.iter().enumerate().for_each(|(i, p)| println!("  part {i}: mode {}, {:.1} mm/s, {:.0} %, air {}, {} moves", p.mode, p.speed, p.power * 100.0, p.air, p.moves.len())),
                            Err(e) => println!("  can't read it: {e}"),
                        }
                    }
                }
            }
        });
        Ok(Sim { state, port, stop })
    }
}

/// The stand-in on a USB cable: the computer's end of it. What's written is taken as commands (scrambled, no checksum,
/// no acknowledgements); answers come back as their 9 scrambled bytes.
#[allow(dead_code)] // the tests use it; the stand-in program is on the network only
pub struct UsbEnd {
    state: Arc<Mutex<State>>,
    key: u8,
    bed: (f64, f64),
    out: std::collections::VecDeque<u8>,
}

#[allow(dead_code)]
impl UsbEnd {
    pub fn write(&mut self, b: &[u8]) {
        let mut s = self.state.lock().unwrap();
        if s.deaf {
            return;
        }
        let un = unscramble_all(b, self.key);
        for c in split(&un) {
            if let Some(a) = s.take(c, self.bed) {
                self.out.extend(a.iter().map(|&x| scramble(x, self.key)));
            }
        }
    }
    /// What has come back, up to `buf`'s length.
    pub fn read(&mut self, buf: &mut [u8]) -> usize {
        let n = buf.len().min(self.out.len());
        for (i, b) in self.out.drain(..n).enumerate() {
            buf[i] = b;
        }
        n
    }
    pub fn clear(&mut self) {
        self.out.clear();
    }
}

impl Sim {
    /// A stand-in on a USB cable instead of the network.
    #[allow(dead_code)]
    pub fn usb(key: u8, bed: (f64, f64)) -> (Sim, UsbEnd) {
        let state = Arc::new(Mutex::new(State { speed: 100_000.0, ..Default::default() }));
        let end = UsbEnd { state: state.clone(), key, bed, out: Default::default() };
        (Sim { state, port: 0, stop: Arc::new(AtomicBool::new(false)) }, end)
    }
}

impl Drop for Sim {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}
