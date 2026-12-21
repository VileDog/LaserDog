//! Transports: how bytes reach a machine. Protocol-agnostic, so the same
//! links carry GRBL today and xTool / Ruida / galvo protocols later.

use std::io::{self, ErrorKind, Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use grbl_sim::{Burn, Emulator};

pub trait Link: Send {
    fn describe(&self) -> String;
    fn write_all(&mut self, b: &[u8]) -> io::Result<()>;
    /// Returns 0 when nothing arrived within a short timeout.
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize>;
}

// ------------------------------------------------------------------ connection log

/// Passes everything through and copies it, line by line, to the connection log. Status polls (`?`)
/// aren't logged and an unchanged status report is counted rather than repeated.
pub struct Logged {
    inner: Box<dyn Link>,
    partial: Vec<u8>,
}

impl Logged {
    pub fn new(inner: Box<dyn Link>) -> Self {
        crate::connlog::line("·", &format!("opened {}", inner.describe()));
        Self { inner, partial: Vec::new() }
    }
}

impl Link for Logged {
    fn describe(&self) -> String {
        self.inner.describe()
    }
    fn write_all(&mut self, b: &[u8]) -> io::Result<()> {
        let r = self.inner.write_all(b);
        match b {
            b"?" => {}
            [c] if !c.is_ascii_graphic() => crate::connlog::line("→", &format!("(real-time byte 0x{c:02X})")),
            _ => {
                for l in String::from_utf8_lossy(b).lines().filter(|l| !l.trim().is_empty()) {
                    crate::connlog::line("→", l);
                }
            }
        }
        if let Err(e) = &r {
            crate::connlog::line("·", &format!("write failed: {e}"));
        }
        r
    }
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let r = self.inner.read(buf);
        match &r {
            Ok(n) if *n > 0 => {
                self.partial.extend_from_slice(&buf[..*n]);
                while let Some(i) = self.partial.iter().position(|&c| c == b'\n') {
                    let l: Vec<u8> = self.partial.drain(..=i).collect();
                    let l = String::from_utf8_lossy(&l).trim().to_string();
                    if !l.is_empty() {
                        crate::connlog::line("←", &l);
                    }
                }
            }
            Err(e) if !matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => crate::connlog::line("·", &format!("read failed: {e}")),
            _ => {}
        }
        r
    }
}

// ------------------------------------------------------------------ serial

pub struct SerialLink {
    name: String,
    port: Box<dyn serialport::SerialPort>,
}

impl SerialLink {
    pub fn open(name: &str, baud: u32) -> Result<Self, String> {
        let port = serialport::new(name, baud)
            .timeout(Duration::from_millis(5))
            .open()
            .map_err(|e| format!("Could not open {name}: {e}"))?;
        Ok(Self { name: name.into(), port })
    }
}

impl Link for SerialLink {
    fn describe(&self) -> String {
        format!("serial {}", self.name)
    }
    fn write_all(&mut self, b: &[u8]) -> io::Result<()> {
        laserlink::serialwrite::write_patiently(&mut *self.port, b, laserlink::serialwrite::PATIENCE)
    }
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self.port.read(buf) {
            Ok(n) => Ok(n),
            Err(e) if e.kind() == ErrorKind::TimedOut => Ok(0),
            Err(e) => Err(e),
        }
    }
}

// --------------------------------------------------------------------- tcp

pub struct TcpLink {
    addr: String,
    sock: TcpStream,
}

impl TcpLink {
    pub fn open(addr: &str) -> Result<Self, String> {
        let addr = if addr.contains(':') { addr.to_string() } else { format!("{addr}:23") };
        let sa = std::net::ToSocketAddrs::to_socket_addrs(&addr)
            .map_err(|e| format!("Bad address {addr}: {e}"))?
            .next()
            .ok_or_else(|| format!("Bad address {addr}"))?;
        let sock = TcpStream::connect_timeout(&sa, Duration::from_secs(4))
            .map_err(|e| format!("Could not connect to {addr}: {e}"))?;
        sock.set_nodelay(true).ok();
        sock.set_read_timeout(Some(Duration::from_millis(5))).ok();
        Ok(Self { addr, sock })
    }
}

impl Link for TcpLink {
    fn describe(&self) -> String {
        format!("tcp {}", self.addr)
    }
    fn write_all(&mut self, b: &[u8]) -> io::Result<()> {
        self.sock.write_all(b)
    }
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self.sock.read(buf) {
            Ok(0) => Err(io::Error::new(ErrorKind::ConnectionAborted, "connection closed by machine")),
            Ok(n) => Ok(n),
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => Ok(0),
            Err(e) => Err(e),
        }
    }
}

// ----------------------------------------------------------------- virtual

pub type BurnSink = Box<dyn FnMut(Vec<Burn>) + Send>;

/// In-process virtual GRBL laser. Time runs at `speed`× real time.
pub struct VirtualLink {
    emu: Emulator,
    last: Instant,
    speed: Arc<AtomicU64>,
    pending: Vec<u8>,
    sink: BurnSink,
}

impl VirtualLink {
    pub fn new(bed_w: f64, bed_h: f64, max_rate: f64, speed: Arc<AtomicU64>, sink: BurnSink) -> Self {
        let mut emu = Emulator::new(bed_w, bed_h, max_rate);
        emu.always_homes = true; // the Home button works on the virtual laser
        let pending = emu.take_output().into_bytes();
        Self { emu, last: Instant::now(), speed, pending, sink }
    }
}

impl Link for VirtualLink {
    fn describe(&self) -> String {
        "virtual laser".into()
    }
    fn write_all(&mut self, b: &[u8]) -> io::Result<()> {
        self.emu.feed(b);
        self.pending.extend_from_slice(self.emu.take_output().as_bytes());
        Ok(())
    }
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let now = Instant::now();
        let speed = f64::from_bits(self.speed.load(Ordering::Relaxed));
        self.emu.tick(now.duration_since(self.last).as_secs_f64() * speed);
        self.last = now;
        let burns = self.emu.take_burns();
        if !burns.is_empty() {
            (self.sink)(burns);
        }
        self.pending.extend_from_slice(self.emu.take_output().as_bytes());
        if self.pending.is_empty() {
            std::thread::sleep(Duration::from_millis(2));
            return Ok(0);
        }
        let n = buf.len().min(self.pending.len());
        buf[..n].copy_from_slice(&self.pending[..n]);
        self.pending.drain(..n);
        Ok(n)
    }
}
