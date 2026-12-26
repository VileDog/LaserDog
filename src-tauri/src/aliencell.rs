//! Aliencell's own network protocol (the X1 on Wi-Fi), as Aliencell Space 1.7.8 speaks it (recorded 2026-12-08,
//! CLAUDE.md "Aliencell's own protocol"). Three connections:
//! - port 6688, ZeroMQ (ZMTP 3, NULL security): PiLight is a REQ socket. Each request is a named message of named
//!   fields (`GetAllInfo`, `WalkBorder`, `ExecFile`, …) and gets one reply.
//! - port 6699, ZeroMQ PUB: the laser's reports (`RealtimeData` with the head's position, `Status` on change).
//! - port 3661, HTTP: files go up with a multipart POST (`/Gcode/upload`, `/ALFile/upload`).
//!
//! A message body: u16 LE name length, name, u16 LE field count, then each field: u16 name length, name, u16 value
//! size, value. Values carry no type: a string is u16 length + bytes, numbers are i32 or f64 (LE), a group is a
//! field list. Replies have an empty name and two more bytes before the count.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const CMD_PORT: u16 = 6688;
pub const FEED_PORT: u16 = 6699;
pub const HTTP_PORT: u16 = 3661;

/// Where the laser answers, and how long PiLight waits for an answer (the tests' pretend laser has its own).
#[derive(Clone, Copy)]
pub struct Net {
    pub cmd: u16,
    pub feed: u16,
    pub http: u16,
    pub wait: Duration,
}
pub const NET: Net = Net { cmd: CMD_PORT, feed: FEED_PORT, http: HTTP_PORT, wait: Duration::from_secs(5) };

// ---------- the message body ----------

/// A value to send.
pub enum Val {
    Str(String),
    I32(i32),
    F64(f64),
    Obj(Vec<(String, Val)>),
}

fn put_fields(out: &mut Vec<u8>, fields: &[(String, Val)]) {
    out.extend((fields.len() as u16).to_le_bytes());
    for (name, v) in fields {
        out.extend((name.len() as u16).to_le_bytes());
        out.extend(name.as_bytes());
        let mut b = Vec::new();
        match v {
            Val::Str(s) => {
                b.extend((s.len() as u16).to_le_bytes());
                b.extend(s.as_bytes());
            }
            Val::I32(i) => b.extend(i.to_le_bytes()),
            Val::F64(f) => b.extend(f.to_le_bytes()),
            Val::Obj(f) => put_fields(&mut b, f),
        }
        out.extend((b.len() as u16).to_le_bytes());
        out.extend(b);
    }
}

/// A request's body: its name, then its fields.
pub fn encode(name: &str, fields: &[(String, Val)]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend((name.len() as u16).to_le_bytes());
    out.extend(name.as_bytes());
    put_fields(&mut out, fields);
    out
}

/// Fields as received: names and raw values, read as a type when asked.
#[derive(Clone, Debug, Default)]
pub struct Fields(pub Vec<(String, Vec<u8>)>);

impl Fields {
    pub fn parse(b: &[u8]) -> Option<Fields> {
        let u16at = |i: usize| -> Option<usize> { Some(u16::from_le_bytes(b.get(i..i + 2)?.try_into().ok()?) as usize) };
        let n = u16at(0)?;
        let mut i = 2;
        let mut out = Vec::with_capacity(n);
        for _ in 0..n {
            let nl = u16at(i)?;
            let name = String::from_utf8_lossy(b.get(i + 2..i + 2 + nl)?).into_owned();
            i += 2 + nl;
            let sz = u16at(i)?;
            out.push((name, b.get(i + 2..i + 2 + sz)?.to_vec()));
            i += 2 + sz;
        }
        Some(Fields(out))
    }
    fn raw(&self, name: &str) -> Option<&[u8]> {
        self.0.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_slice())
    }
    pub fn obj(&self, name: &str) -> Option<Fields> {
        Fields::parse(self.raw(name)?)
    }
    pub fn f64(&self, name: &str) -> Option<f64> {
        Some(f64::from_le_bytes(self.raw(name)?.try_into().ok()?))
    }
    pub fn i32(&self, name: &str) -> Option<i32> {
        Some(i32::from_le_bytes(self.raw(name)?.try_into().ok()?))
    }
    pub fn i64(&self, name: &str) -> Option<i64> {
        Some(i64::from_le_bytes(self.raw(name)?.try_into().ok()?))
    }
    /// A number of either size and kind (the laser's power: the wire doesn't say which): 4 bytes an i32; 8 bytes
    /// an f64 unless that reads as a tiny or huge number, then an i64.
    pub fn num(&self, name: &str) -> Option<f64> {
        match self.raw(name)?.len() {
            4 => self.i32(name).map(f64::from),
            8 => {
                let f = self.f64(name)?;
                if f == 0.0 || (1e-9..1e12).contains(&f.abs()) { Some(f) } else { self.i64(name).map(|i| i as f64) }
            }
            _ => None,
        }
    }
    pub fn str(&self, name: &str) -> Option<String> {
        let b = self.raw(name)?;
        let n = u16::from_le_bytes(b.get(..2)?.try_into().ok()?) as usize;
        (n + 2 == b.len()).then(|| String::from_utf8_lossy(&b[2..]).into_owned())
    }
}

/// A message's name and fields (a reply's name is empty).
pub fn decode(body: &[u8]) -> Option<(String, Fields)> {
    let nl = u16::from_le_bytes(body.get(..2)?.try_into().ok()?) as usize;
    let name = String::from_utf8_lossy(body.get(2..2 + nl)?).into_owned();
    let rest = &body[2 + nl..];
    // replies: two more bytes before the count (always 0 so far)
    let rest = if name.is_empty() { rest.get(2..)? } else { rest };
    Some((name, Fields::parse(rest)?))
}

// ---------- ZeroMQ (ZMTP 3, NULL) ----------

/// Nothing came within the time allowed; the connection is still up.
const QUIET: &str = "the laser didn't answer (timed out)";

/// A ZeroMQ connection of one socket type ("REQ" or "SUB").
pub struct Zmtp {
    s: TcpStream,
    /// read but not yet used: a message can come in pieces, with a wait (and a timeout) between them
    buf: Vec<u8>,
    /// the frames so far of a message still coming
    frames: Vec<Vec<u8>>,
}

impl Zmtp {
    pub fn connect(addr: &SocketAddr, socket_type: &str) -> Result<Zmtp, String> {
        let s = TcpStream::connect_timeout(addr, Duration::from_secs(4)).map_err(|e| format!("no answer on port {}: {e}", addr.port()))?;
        let _ = s.set_nodelay(true);
        s.set_read_timeout(Some(Duration::from_secs(5))).ok();
        let mut z = Zmtp { s, buf: Vec::new(), frames: Vec::new() };
        // greeting: signature, version 3.1, mechanism NULL, as-server 0, filler
        let mut g = vec![0xff, 0, 0, 0, 0, 0, 0, 0, 1, 0x7f, 3, 1];
        g.extend(b"NULL");
        g.resize(64, 0);
        z.s.write_all(&g).map_err(|e| e.to_string())?;
        let mut theirs = [0u8; 64];
        z.s.read_exact(&mut theirs).map_err(|e| format!("no ZeroMQ greeting: {e}"))?;
        if theirs[0] != 0xff || theirs[9] & 1 != 1 || theirs[10] < 3 {
            return Err("what answered isn't Aliencell's connection".into());
        }
        let mut ready = vec![5];
        ready.extend(b"READY");
        let mut prop = |name: &str, value: &[u8]| {
            ready.push(name.len() as u8);
            ready.extend(name.as_bytes());
            ready.extend((value.len() as u32).to_be_bytes());
            ready.extend(value);
        };
        prop("Socket-Type", socket_type.as_bytes());
        if socket_type == "REQ" {
            prop("Identity", b"");
        }
        z.send_frame(0x04, &ready)?;
        // their READY
        let (flags, _) = z.read_frame()?;
        if flags & 0x04 == 0 {
            return Err("the laser didn't say it was ready".into());
        }
        Ok(z)
    }

    fn send_frame(&mut self, flags: u8, body: &[u8]) -> Result<(), String> {
        let mut f = Vec::with_capacity(body.len() + 9);
        if body.len() > 255 {
            f.push(flags | 0x02);
            f.extend((body.len() as u64).to_be_bytes());
        } else {
            f.push(flags);
            f.push(body.len() as u8);
        }
        f.extend(body);
        self.s.write_all(&f).map_err(|e| e.to_string())
    }

    /// Read until `n` bytes are waiting in `buf`. What has come stays there when it times out.
    fn fill(&mut self, n: usize) -> Result<(), String> {
        let mut b = [0u8; 16 * 1024];
        while self.buf.len() < n {
            match self.s.read(&mut b) {
                Ok(0) => return Err("the laser closed the connection".into()),
                Ok(k) => self.buf.extend_from_slice(&b[..k]),
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                // by its kind: Windows words it quite differently (and in the user's language)
                Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => return Err(QUIET.into()),
                Err(e) => return Err(e.to_string()),
            }
        }
        Ok(())
    }

    fn read_frame(&mut self) -> Result<(u8, Vec<u8>), String> {
        self.fill(2)?;
        let flags = self.buf[0];
        let (head, n) = if flags & 0x02 != 0 {
            self.fill(9)?;
            (9, u64::from_be_bytes(self.buf[1..9].try_into().unwrap()))
        } else {
            (2, self.buf[1] as u64)
        };
        if n > 64 << 20 {
            return Err("a message too big to be the laser's".into());
        }
        let end = head + n as usize;
        self.fill(end)?;
        let body = self.buf[head..end].to_vec();
        self.buf.drain(..end);
        Ok((flags, body))
    }

    /// The next message's frames (commands such as PING are answered or skipped).
    pub fn read_message(&mut self) -> Result<Vec<Vec<u8>>, String> {
        loop {
            let (flags, b) = self.read_frame()?;
            if flags & 0x04 != 0 {
                if b.get(1..5) == Some(b"PING") {
                    let mut pong = vec![4];
                    pong.extend(b"PONG");
                    if let Some(ctx) = b.get(7..) {
                        pong.extend(ctx);
                    }
                    self.send_frame(0x04, &pong)?;
                }
                continue;
            }
            self.frames.push(b);
            if flags & 0x01 == 0 {
                return Ok(std::mem::take(&mut self.frames));
            }
        }
    }

    /// A REQ message: the empty delimiter, then the body.
    pub fn send_request(&mut self, body: &[u8]) -> Result<(), String> {
        self.send_frame(0x01, &[])?;
        self.send_frame(0x00, body)
    }

    pub fn set_timeout(&self, t: Duration) {
        let _ = self.s.set_read_timeout(Some(t));
    }

    /// SUB: everything the laser publishes.
    pub fn subscribe_all(&mut self) -> Result<(), String> {
        let mut c = vec![9];
        c.extend(b"SUBSCRIBE");
        self.send_frame(0x04, &c)
    }
}

// ---------- the laser ----------

/// Event codes the laser sends on its report connection (`Events`: d.events.d.data = a u16 count, then i32 codes).
/// Seen: 0x19f8d4 / 0x19f8d5 around a frame or photo, 0x635614 a file taken, and this one: a task turned down, the
/// laser wasn't ready (2026-12-08).
pub const EVENT_REFUSED: i32 = 0x1731e7;

/// The codes in an `Events` report.
pub fn event_codes(f: &Fields) -> Vec<i32> {
    let data = f.obj("d.events").and_then(|e| e.raw("d.data").map(|v| v.to_vec())).unwrap_or_default();
    data.get(2..).unwrap_or_default().chunks_exact(4).map(|c| i32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

/// What the laser says about itself (GetAllInfo).
#[derive(Clone, Debug, Default)]
pub struct Info {
    pub name: String,
    pub firmware: String,
    pub laser_model: String,
    /// where the red cross is from the beam, mm: the reported position is the cross's
    pub cross_offset: (f64, f64),
    /// the laser's state when asked (see session/aliencell.rs), -1 if it didn't say
    pub state: i32,
}

pub fn read_info(f: &Fields) -> Info {
    let b = f.obj("d.basics").unwrap_or_default();
    let l = b.obj("d.laser_info").unwrap_or_default();
    Info {
        name: b.str("d.dev_name").unwrap_or_default(),
        firmware: b.str("d.firmware_version").unwrap_or_default(),
        laser_model: l.str("d.model").unwrap_or_default(),
        cross_offset: (l.num("d.indicator_offset_x").unwrap_or(0.0), l.num("d.indicator_offset_y").unwrap_or(0.0)),
        state: f.obj("d.status").or_else(|| b.obj("d.status")).and_then(|s| s.i32("d.state")).unwrap_or(-1),
    }
}

/// The request connection (port 6688) and what's needed to address the laser.
pub struct Aliencell {
    pub host: String,
    net: Net,
    req: Zmtp,
    /// a request got no answer: one may still come on this connection, and would be taken for the next request's, so
    /// the next request opens a new one
    stale: bool,
    /// the last request went out and no answer came: the laser may have done what it asked
    pub unanswered: bool,
    /// who PiLight is in task requests (Aliencell Space uses a fresh UUID per session)
    me: String,
    n: u64,
}

fn addr(host: &str, port: u16) -> Result<SocketAddr, String> {
    format!("{host}:{port}").to_socket_addrs().map_err(|e| e.to_string())?.next().ok_or_else(|| format!("can't find {host}"))
}

/// A UUID v4 from the clock and the process (no crate: it only has to be unlikely to repeat).
fn uuid() -> String {
    let mut b = [0u8; 16];
    if getrandom::getrandom(&mut b).is_err() {
        let t = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
        b = (t ^ ((std::process::id() as u128) << 64)).to_le_bytes();
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

/// A reply or report written out for debugging (strings and nested fields as such, other values in hex).
pub fn show(f: &Fields) -> String {
    f.0.iter()
        .map(|(k, v)| {
            let k = k.trim_start_matches("d.");
            if let Some(o) = Fields::parse(v).filter(|o| !o.0.is_empty() && v.len() > 4) {
                format!("{k}={{{}}}", show(&o))
            } else if v.len() >= 2 && u16::from_le_bytes([v[0], v[1]]) as usize == v.len() - 2 && v[2..].iter().all(|b| (32..127).contains(b)) {
                format!("{k}='{}'", String::from_utf8_lossy(&v[2..]))
            } else {
                format!("{k}={}", v.iter().map(|b| format!("{b:02x}")).collect::<String>())
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

impl Aliencell {
    pub fn connect(host: &str) -> Result<Aliencell, String> {
        Self::connect_at(host, NET)
    }

    pub fn connect_at(host: &str, net: Net) -> Result<Aliencell, String> {
        let host = host.trim().to_string();
        if host.is_empty() {
            return Err("Enter the laser's IP address first.".into());
        }
        let req = Self::open(&host, net)?;
        Ok(Aliencell { host, net, req, stale: false, unanswered: false, me: uuid(), n: 0 })
    }

    fn open(host: &str, net: Net) -> Result<Zmtp, String> {
        let z = Zmtp::connect(&addr(host, net.cmd)?, "REQ")?;
        z.set_timeout(net.wait);
        Ok(z)
    }

    fn req_id(&mut self) -> String {
        // Aliencell Space's are 17 hex digits that grow; any unique text is likely fine
        self.n += 1;
        let t = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_micros() as u64;
        format!("{:016x}{:x}", t, self.n % 16)
    }

    /// Send a request and wait for its reply's fields. On an error, `unanswered` says whether the laser may have
    /// heard it all the same.
    pub fn request(&mut self, name: &str, from: &str, to: &str, mut fields: Vec<(String, Val)>) -> Result<Fields, String> {
        let base = Val::Obj(vec![
            ("d.from_who".into(), Val::Str(from.into())),
            ("d.to_who".into(), Val::Str(to.into())),
            ("d.req_id".into(), Val::Str(self.req_id())),
        ]);
        fields.insert(0, ("d.base".into(), base));
        self.unanswered = false;
        if self.stale {
            self.req = Self::open(&self.host, self.net).map_err(|e| format!("{name}: {e}"))?;
        }
        (self.stale, self.unanswered) = (true, true);
        self.req.send_request(&encode(name, &fields)).map_err(|e| format!("{name}: {e}"))?;
        let frames = self.req.read_message().map_err(|e| format!("{name}: no answer ({e})"))?;
        let body = frames.iter().rev().find(|f| !f.is_empty()).ok_or_else(|| format!("{name}: an empty answer"))?;
        let (_, f) = decode(body).ok_or_else(|| format!("{name}: an answer LaserDog can't read"))?;
        (self.stale, self.unanswered) = (false, false);
        if std::env::var_os("PILIGHT_ALIENCELL_DEBUG").is_some() {
            eprintln!("{name} → {}", show(&f));
        }
        Ok(f)
    }

    /// A task request (frame, job): fails unless the laser says it took it.
    fn task(&mut self, name: &str, to_ui: bool, fields: Vec<(String, Val)>) -> Result<(), String> {
        let me = self.me.clone();
        let f = self.request(name, &me, if to_ui { "UI" } else { &me }, fields)?;
        let base = f.obj("d.base").unwrap_or_default();
        let code = base.i32("d.err_code").unwrap_or(0);
        let msg = base.str("d.err_msg").unwrap_or_default();
        if code != 0 && !msg.eq_ignore_ascii_case("ok") {
            return Err(format!("the laser refused {name} (code {code}{})", if msg.is_empty() { String::new() } else { format!(": {msg}") }));
        }
        Ok(())
    }

    pub fn info(&mut self) -> Result<Info, String> {
        Ok(read_info(&self.request("GetAllInfo", "UI", "UI", vec![])?))
    }

    /// Trace `border.gcode` (already uploaded to `path`) from the box's corner (mm).
    pub fn walk_border(&mut self, x: f64, y: f64, path: &str) -> Result<(), String> {
        self.task(
            "WalkBorder",
            false,
            vec![
                ("d.start_x".into(), Val::F64(x)),
                ("d.start_y".into(), Val::F64(y)),
                ("d.store_type".into(), Val::I32(0)),
                ("d.file_path".into(), Val::Str(path.into())),
                ("d.work_mode".into(), Val::I32(1)),
            ],
        )
    }

    /// Get the uploaded job at `path` ready; the laser then waits for its button.
    pub fn exec_file(&mut self, path: &str) -> Result<(), String> {
        self.task(
            "ExecFile",
            false,
            vec![
                ("d.path".into(), Val::Str(path.into())),
                ("d.start_xy_type".into(), Val::I32(0)),
                ("d.start_x".into(), Val::F64(-1.0)),
                ("d.start_y".into(), Val::F64(-1.0)),
                ("d.start_z_type".into(), Val::I32(0)),
                ("d.start_z".into(), Val::F64(0.0)),
                ("d.engrave_factor".into(), Val::F64(1.0)),
                ("d.cut_factor".into(), Val::F64(1.0)),
                ("d.ls_used_time".into(), Val::I32(0)),
                ("d.ls_clear_time".into(), Val::I32(0)),
            ],
        )
    }

    /// What Aliencell Space sent once the laser reported state 5 after a job's button press.
    pub fn cancel_ready_task(&mut self) -> Result<(), String> {
        self.task("CancelReadyTask", true, vec![])
    }

    /// Ask the laser for a photo of the bed. It's ready when the laser sends event `PHOTO_DONE` (about 15 s in
    /// Aliencell Space's recording, 2026-12-08); then `photo()`.
    pub fn take_photo(&mut self) -> Result<(), String> {
        self.task("TakePhoto", false, vec![])
    }

    /// A picture from the last photo, by name (`/photo/` on the laser): `left.jpg` / `right.jpg` (each camera as
    /// taken, 3264 × 2448), `left_out.jpg` / `right_out.jpg` (each straightened, 3200 × 2200, turned 90° to the
    /// bed) and `combined.jpg` (Aliencell's stitch of the two, 4192 × 3163, which leaves a strip of the bed out).
    pub fn photo(&self, name: &str) -> Result<Vec<u8>, String> {
        let url = format!("http://{}:{}/photo/{name}", self.host, self.net.http);
        let resp = ureq::get(&url).timeout(Duration::from_secs(30)).call().map_err(|e| format!("photo: {e}"))?;
        let mut b = Vec::new();
        std::io::Read::read_to_end(&mut resp.into_reader().take(40 << 20), &mut b).map_err(|e| format!("photo: {e}"))?;
        if !b.starts_with(&[0xff, 0xd8]) {
            return Err("the laser's photo isn't a JPEG".into());
        }
        Ok(b)
    }

    /// Upload a file over HTTP; the laser's path for it.
    pub fn upload(&self, endpoint: &str, filename: &str, data: &[u8]) -> Result<String, String> {
        let boundary = format!("----LaserCommBoundary{}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_micros());
        let mut body = Vec::new();
        let mut field = |name: &str, value: &str| {
            body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").as_bytes());
        };
        field("TotalSize", &data.len().to_string());
        // the same ID as the request that uses the file (Aliencell Space's; with another the laser turns the task down)
        field("Uuid", &self.me);
        field("Offset", "0");
        field("Check", "1");
        field("S-File-MD5", &md5_hex(data));
        body.extend(
            format!("--{boundary}\r\nContent-Disposition: form-data; name=\"File\"; filename=\"{filename}\"\r\nContent-Type: application/octet-stream\r\n\r\n")
                .as_bytes(),
        );
        body.extend(data);
        body.extend(format!("\r\n--{boundary}--\r\n").as_bytes());
        let url = format!("http://{}:{}{endpoint}", self.host, self.net.http);
        let resp = ureq::post(&url)
            .timeout(Duration::from_secs(60))
            .set("Content-Type", &format!("multipart/form-data; boundary={boundary}"))
            .send_bytes(&body)
            .map_err(|e| format!("upload failed: {e}"))?;
        let j: serde_json::Value = resp.into_json().map_err(|e| format!("upload: {e}"))?;
        if j["success"] != serde_json::Value::Bool(true) {
            return Err(format!("the laser didn't take the file: {j}"));
        }
        j["data"]["path"].as_str().map(String::from).ok_or_else(|| format!("the laser didn't say where it put the file: {j}"))
    }
}

/// The laser's reports (port 6699).
pub struct Feed {
    sub: Zmtp,
}

impl Feed {
    pub fn connect(host: &str) -> Result<Feed, String> {
        Self::connect_at(host, NET)
    }

    pub fn connect_at(host: &str, net: Net) -> Result<Feed, String> {
        let mut sub = Zmtp::connect(&addr(host, net.feed)?, "SUB")?;
        sub.subscribe_all()?;
        sub.set_timeout(Duration::from_millis(40));
        Ok(Feed { sub })
    }

    /// The next report, if one comes within the timeout. Err: the connection broke.
    pub fn next(&mut self) -> Result<Option<(String, Fields)>, String> {
        match self.sub.read_message() {
            Ok(frames) => Ok(frames.last().and_then(|b| decode(b))),
            Err(e) if e == QUIET => Ok(None),
            Err(e) => Err(e),
        }
    }
}

// ---------- MD5 (the upload's check value) ----------

pub fn md5_hex(data: &[u8]) -> String {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16,
        23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    let k: Vec<u32> = (0..64).map(|i| ((i as f64 + 1.0).sin().abs() * 4294967296.0) as u32).collect();
    let (mut a0, mut b0, mut c0, mut d0) = (0x67452301u32, 0xefcdab89u32, 0x98badcfeu32, 0x10325476u32);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend(((data.len() as u64).wrapping_mul(8)).to_le_bytes());
    for chunk in msg.chunks(64) {
        let m: Vec<u32> = chunk.chunks(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect();
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i / 16 {
                0 => ((b & c) | (!b & d), i),
                1 => ((d & b) | (!d & c), (5 * i + 1) % 16),
                2 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | !d), (7 * i) % 16),
            };
            let f2 = f.wrapping_add(a).wrapping_add(k[i]).wrapping_add(m[g]);
            a = d;
            d = c;
            c = b;
            b = b.wrapping_add(f2.rotate_left(S[i]));
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }
    [a0, b0, c0, d0].iter().flat_map(|v| v.to_le_bytes()).map(|x| format!("{x:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn md5_matches_known_values() {
        assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5_hex(b"The quick brown fox jumps over the lazy dog"), "9e107d9d372bb6826bd81d3542a419d6");
        // the frame file Aliencell Space uploaded, with the MD5 it sent (recorded 2026-12-08)
        let border = "G00 G17 G40 G21 G54 G90\nG91\nG1X47.03F9000\nG1Y36.77F9000\nG1X-47.03F9000\nG1Y-36.77F9000\nG90\nM2\n";
        assert_eq!(md5_hex(border.as_bytes()), "1b795c483495f45eed14e0a71af3c251");
    }

    #[test]
    fn writes_walk_border_as_recorded() {
        // Aliencell Space's WalkBorder (2026-12-08), its UUID and request id as sent
        let who = "639c61e4-7c0f-4929-8dbc-535d5e6d6ad6";
        let fields = vec![
            (
                "d.base".to_string(),
                Val::Obj(vec![
                    ("d.from_who".into(), Val::Str(who.into())),
                    ("d.to_who".into(), Val::Str(who.into())),
                    ("d.req_id".into(), Val::Str("1a255ecfd2335efba".into())),
                ]),
            ),
            ("d.start_x".into(), Val::F64(f64::from_le_bytes([0x8f, 0xc2, 0xf5, 0x28, 0x5c, 0x7f, 0x6f, 0x40]))),
            ("d.start_y".into(), Val::F64(f64::from_le_bytes([0x7b, 0x14, 0xae, 0x47, 0xe1, 0xea, 0x6d, 0x40]))),
            ("d.store_type".into(), Val::I32(0)),
            ("d.file_path".into(), Val::Str("/mnt/UDISK/al_files/border.gcode".into())),
            ("d.work_mode".into(), Val::I32(1)),
        ];
        let b = encode("WalkBorder", &fields);
        // 0x121 = 289 bytes, as the recorded frame's length said
        assert_eq!(b.len(), 0x121);
        assert_eq!(&b[..12], b"\x0a\x00WalkBorder");
        assert_eq!(&b[12..24], b"\x06\x00\x06\x00d.base\x87\x00");
        let (name, f) = decode(&b).unwrap();
        assert_eq!(name, "WalkBorder");
        assert_eq!(f.str("d.file_path").unwrap(), "/mnt/UDISK/al_files/border.gcode");
        assert_eq!(f.i32("d.work_mode"), Some(1));
        assert!((f.f64("d.start_x").unwrap() - 251.98).abs() < 0.01);
        assert_eq!(f.obj("d.base").unwrap().str("d.to_who").unwrap(), who);
    }

    #[test]
    fn reads_a_reply_and_a_report() {
        // ExecFile's reply as recorded: empty name, two bytes, then d.base {err_code 0, err_msg "", req_id}
        let mut r = vec![0, 0, 0, 0];
        put_fields(
            &mut r,
            &[(
                "d.base".into(),
                Val::Obj(vec![
                    ("d.err_code".into(), Val::I32(0)),
                    ("d.err_msg".into(), Val::Str(String::new())),
                    ("d.req_id".into(), Val::Str("1a255ed60d5faba4a".into())),
                ]),
            )],
        );
        let (name, f) = decode(&r).unwrap();
        assert!(name.is_empty());
        assert_eq!(f.obj("d.base").unwrap().i32("d.err_code"), Some(0));
        assert_eq!(f.obj("d.base").unwrap().str("d.err_msg").unwrap(), "");
        // RealtimeData's position, as the feed sends it
        let rt = encode("RealtimeData", &[("d.pos".into(), Val::Obj(vec![("d.x".into(), Val::F64(-8.2)), ("d.y".into(), Val::F64(16.7)), ("d.z".into(), Val::F64(0.0))]))]);
        let (name, f) = decode(&rt).unwrap();
        assert_eq!(name, "RealtimeData");
        assert_eq!(f.obj("d.pos").unwrap().f64("d.y"), Some(16.7));
    }

    /// A stand-in laser: a ZeroMQ ROUTER on a local port that answers every request with err_code 0.
    #[test]
    fn talks_zeromq_to_a_stand_in() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut g = [0u8; 64];
            s.read_exact(&mut g).unwrap();
            let mut mine = vec![0xff, 0, 0, 0, 0, 0, 0, 0, 1, 0x7f, 3, 1];
            mine.extend(b"NULL");
            mine.resize(64, 0);
            s.write_all(&mine).unwrap();
            let mut z = Zmtp { s, buf: Vec::new(), frames: Vec::new() };
            let (fl, _) = z.read_frame().unwrap();
            assert_eq!(fl, 4);
            let mut ready = vec![5];
            ready.extend(b"READY\x0bSocket-Type\x00\x00\x00\x06ROUTER");
            z.send_frame(4, &ready).unwrap();
            let msg = z.read_message().unwrap();
            assert!(msg[0].is_empty());
            let (name, _) = decode(&msg[1]).unwrap();
            assert_eq!(name, "CancelReadyTask");
            let mut r = vec![0, 0, 0, 0];
            put_fields(&mut r, &[("d.base".into(), Val::Obj(vec![("d.err_code".into(), Val::I32(0)), ("d.err_msg".into(), Val::Str(String::new()))]))]);
            z.send_frame(1, &[]).unwrap();
            z.send_frame(0, &r).unwrap();
        });
        let req = Zmtp::connect(&addr("127.0.0.1", port).unwrap(), "REQ").unwrap();
        let mut a = Aliencell { host: "127.0.0.1".into(), net: NET, req, stale: false, unanswered: false, me: uuid(), n: 0 };
        a.cancel_ready_task().unwrap();
    }

    /// A report that comes in pieces, each after the 40 ms the feed waits, arrives whole, and so does the one after it.
    #[test]
    fn a_report_split_by_a_network_delay_still_arrives() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let body = encode("Status", &[("d.state".into(), Val::I32(2)), ("d.note".into(), Val::Str("x".repeat(400)))]);
        let mut wire = Vec::new();
        for _ in 0..2 {
            // a topic frame with more to come, then a long one (its size in 8 bytes)
            wire.extend([0x01, 1, b't', 0x02]);
            wire.extend((body.len() as u64).to_be_bytes());
            wire.extend(&body);
        }
        std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            s.set_nodelay(true).unwrap();
            // cut inside the first head, the size, and the body
            let mut at = 0;
            for cut in [1, 3, 7, 60, wire.len()] {
                s.write_all(&wire[at..cut]).unwrap();
                at = cut;
                std::thread::sleep(Duration::from_millis(90));
            }
        });
        let s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let sub = Zmtp { s, buf: Vec::new(), frames: Vec::new() };
        sub.set_timeout(Duration::from_millis(40));
        let mut feed = Feed { sub };
        let t0 = Instant::now();
        let mut got = Vec::new();
        while got.len() < 2 && t0.elapsed() < Duration::from_secs(5) {
            if let Some((name, f)) = feed.next().unwrap() {
                got.push((name, f.i32("d.state")));
            }
        }
        assert_eq!(got, [("Status".to_string(), Some(2)), ("Status".to_string(), Some(2))]);
        // the laser hung up: an error, not silence
        std::thread::sleep(Duration::from_millis(150));
        assert!(feed.next().is_err());
    }

    /// Read-only, against a real laser: `PILIGHT_ALIENCELL=192.168.4.76 cargo test -p pilight aliencell_live -- --ignored --nocapture`.
    /// Asks what it is and listens to its reports for 3 s; nothing moves or fires.
    #[test]
    #[ignore]
    fn aliencell_live() {
        let host = std::env::var("PILIGHT_ALIENCELL").expect("PILIGHT_ALIENCELL=<address>");
        let mut a = Aliencell::connect(&host).unwrap();
        println!("{:?}", a.info().unwrap());
        let mut feed = Feed::connect(&host).unwrap();
        let end = std::time::Instant::now() + Duration::from_secs(3);
        let mut seen = std::collections::BTreeMap::<String, usize>::new();
        while std::time::Instant::now() < end {
            if let Some((name, f)) = feed.next().unwrap() {
                if !seen.contains_key(&name) {
                    match name.as_str() {
                        "RealtimeData" => println!("RealtimeData pos {:?}", f.obj("d.pos").map(|p| (p.f64("d.x"), p.f64("d.y")))),
                        "Status" => println!("Status state {:?} lid {:?}", f.i32("d.state"), f.i32("d.lid")),
                        _ => println!("{name}"),
                    }
                }
                *seen.entry(name).or_default() += 1;
            }
        }
        println!("{seen:?}");
    }

    /// Against a real laser, only on the user's say-so: `PILIGHT_ALIENCELL=<ip> PILIGHT_ALIENCELL_DO=frame|job cargo test
    /// -p pilight aliencell_try -- --ignored --nocapture`. Frame: a 20 mm square traced with the red cross (no burn).
    /// Job: the same square at 10 % and 100 mm/s, sent and armed; it burns only when the laser's button is pressed.
    #[test]
    #[ignore]
    fn aliencell_try() {
        use pilight_core::machine::{Machine, Origin};
        use pilight_core::plan::{Job, Mv, Section};
        let host = std::env::var("PILIGHT_ALIENCELL").expect("PILIGHT_ALIENCELL=<address>");
        let what = std::env::var("PILIGHT_ALIENCELL_DO").expect("PILIGHT_ALIENCELL_DO=frame|job");
        let m = Machine { bed_w: 610.0, bed_h: 465.0, origin: Origin::RearLeft, model: "X1-PW20-01".into(), watts: 20.0, ..Machine::default() };
        let (x, y, w) = (295.0, 222.0, 20.0);
        let corners = [(x, y), (x + w, y), (x + w, y + w), (x, y + w), (x, y)];
        let mut a = Aliencell::connect(&host).unwrap();
        let info = a.info().unwrap();
        println!("{info:?}");
        assert!(matches!(info.state, 2 | -1) || std::env::var_os("PILIGHT_ALIENCELL_FORCE").is_some(), "the laser isn't idle (state {}): it would ignore this", info.state);
        let mut feed = Feed::connect(&host).unwrap();
        if what == "photo" {
            a.take_photo().unwrap();
            let t0 = std::time::Instant::now();
            while t0.elapsed() < Duration::from_secs(60) {
                if let Some((name, f)) = feed.next().unwrap() {
                    if name == "Events" {
                        println!("{:5.1} s events {:x?}", t0.elapsed().as_secs_f64(), event_codes(&f));
                    } else if name == "Status" {
                        let st = f.i32("d.state");
                        println!("{:5.1} s state {st:?}", t0.elapsed().as_secs_f64());
                        if st == Some(2) && t0.elapsed() > Duration::from_secs(1) {
                            break;
                        }
                    }
                }
            }
            let dir = std::path::PathBuf::from(std::env::var("PILIGHT_ALIENCELL_OUT").unwrap_or("/tmp".into()));
            for name in ["left_out.jpg", "right_out.jpg", "combined.jpg"] {
                let jpg = a.photo(name).unwrap();
                std::fs::write(dir.join(name), &jpg).unwrap();
                println!("{name}: {} bytes → {}", jpg.len(), dir.display());
            }
            return;
        }
        if what == "cancel" {
            println!("CancelReadyTask: {:?}", a.cancel_ready_task());
            std::thread::sleep(Duration::from_millis(1500));
            println!("state now {}", a.info().unwrap().state);
            return;
        }
        let listen_for = if what == "frame" {
            let b = pilight_core::aliencell::path_bounds(&corners, &m).unwrap();
            let path = a.upload("/Gcode/upload", "border.gcode", pilight_core::aliencell::border_gcode(&b).as_bytes()).unwrap();
            println!("uploaded {path}");
            // Aliencell Space sent WalkBorder ~1.1 s after the upload's answer, once the laser had moved the file in place
            std::thread::sleep(Duration::from_millis(1500));
            a.walk_border(b.x0, b.y0, &path).unwrap();
            println!("WalkBorder sent");
            30
        } else {
            let mv = |(x, y): (f64, f64), rapid| Mv { x, y, power: if rapid { 0.0 } else { 0.10 }, feed: 6000.0, rapid };
            let mut moves = vec![mv(corners[0], true)];
            moves.extend(corners[1..].iter().map(|&c| mv(c, false)));
            let job = Job { sections: vec![Section { layer: Default::default(), moves: moves.into(), depth: 0.0, repeat: 1 }], start: Default::default() };
            let al = pilight_core::aliencell::build_al(&job, &m, ("2026-12-08", "12:00:00"), "test").unwrap();
            let path = a.upload("/ALFile/upload", "PiLight.al", &al).unwrap();
            println!("uploaded {path} ({} bytes)", al.len());
            std::thread::sleep(Duration::from_millis(1500));
            a.exec_file(&path).unwrap();
            println!("ExecFile sent: press the laser's button to burn (listening 180 s)");
            180
        };
        let end = std::time::Instant::now() + Duration::from_secs(listen_for);
        let (mut state, mut last_pos) = (-1, std::time::Instant::now());
        let t0 = std::time::Instant::now();
        while std::time::Instant::now() < end {
            if let Some((name, f)) = feed.next().unwrap() {
                match name.as_str() {
                    "Status" => {
                        println!("{:6.1} s Status {}", t0.elapsed().as_secs_f64(), show(&f));
                        if let Some(s) = f.i32("d.state") {
                            if s != state {
                                println!("{:6.1} s state {s}", t0.elapsed().as_secs_f64());
                                state = s;
                                if s == 5 && what == "job" {
                                    println!("  CancelReadyTask: {:?}", a.cancel_ready_task());
                                }
                            }
                        }
                    }
                    "RealtimeData" if last_pos.elapsed() > Duration::from_millis(1000) => {
                        last_pos = std::time::Instant::now();
                        let p = f.obj("d.pos").map(|p| (p.f64("d.x").unwrap_or(0.0), p.f64("d.y").unwrap_or(0.0)));
                        println!("{:6.1} s pos {:?} exec {:?}", t0.elapsed().as_secs_f64(), p, f.i64("d.task_exec_seconds"));
                    }
                    _ => {}
                }
                if what == "frame" && state == 2 && t0.elapsed() > Duration::from_secs(5) {
                    break;
                }
            }
        }
    }
}

/// A pretend Aliencell for the session's tests: its three connections on this computer, its state set by the test.
#[cfg(test)]
pub mod fake {
    use super::*;
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    #[derive(Default)]
    pub struct Laser {
        pub state: i32,
        /// the requests it heard (GetAllInfo aside)
        pub asked: Vec<String>,
        /// it answers this request only after so many ms
        pub late: Option<(&'static str, u64)>,
        pub refuse: Option<&'static str>,
        /// its report connection breaks
        pub gone: bool,
    }
    pub type Shared = Arc<Mutex<Laser>>;

    /// The laser's side of a new ZeroMQ connection.
    fn greet(mut s: TcpStream, kind: &str) -> Result<Zmtp, String> {
        let mut g = [0u8; 64];
        s.read_exact(&mut g).map_err(|e| e.to_string())?;
        let mut mine = vec![0xff, 0, 0, 0, 0, 0, 0, 0, 1, 0x7f, 3, 1];
        mine.extend(b"NULL");
        mine.resize(64, 0);
        s.write_all(&mine).map_err(|e| e.to_string())?;
        let mut z = Zmtp { s, buf: Vec::new(), frames: Vec::new() };
        z.read_frame()?;
        let mut ready = vec![5];
        ready.extend(b"READY\x0bSocket-Type");
        ready.extend((kind.len() as u32).to_be_bytes());
        ready.extend(kind.as_bytes());
        z.send_frame(4, &ready)?;
        Ok(z)
    }

    /// Serve every connection to a port of its own; the port.
    fn serve(f: impl Fn(TcpStream) -> Result<(), String> + Send + Sync + 'static) -> u16 {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let f = Arc::new(f);
        std::thread::spawn(move || {
            for s in l.incoming().flatten() {
                let f = f.clone();
                std::thread::spawn(move || f(s));
            }
        });
        port
    }

    fn answer_requests(s: TcpStream, laser: &Shared) -> Result<(), String> {
        let mut z = greet(s, "ROUTER")?;
        loop {
            let msg = z.read_message()?;
            let (name, f) = decode(msg.last().unwrap()).unwrap();
            let id = f.obj("d.base").unwrap().str("d.req_id").unwrap();
            let (late, code, state) = {
                let mut l = laser.lock().unwrap();
                let code = if l.refuse == Some(name.as_str()) { 99 } else { 0 };
                if name == "ExecFile" && code == 0 {
                    l.state = 4;
                }
                if name != "GetAllInfo" {
                    l.asked.push(name.clone());
                }
                (l.late.filter(|x| x.0 == name).map(|x| x.1), code, l.state)
            };
            std::thread::sleep(Duration::from_millis(late.unwrap_or(0)));
            let base = vec![
                ("d.err_code".into(), Val::I32(code)),
                ("d.err_msg".into(), Val::Str(if code == 0 { "" } else { "refused" }.into())),
                ("d.req_id".into(), Val::Str(id)),
            ];
            let mut r = vec![0, 0, 0, 0];
            put_fields(&mut r, &[("d.base".into(), Val::Obj(base)), ("d.status".into(), Val::Obj(vec![("d.state".into(), Val::I32(state))]))]);
            z.send_frame(1, &[])?;
            z.send_frame(0, &r)?;
        }
    }

    fn report(s: TcpStream, laser: &Shared) -> Result<(), String> {
        let mut z = greet(s, "PUB")?;
        let mut was = laser.lock().unwrap().state;
        loop {
            let (state, gone) = {
                let l = laser.lock().unwrap();
                (l.state, l.gone)
            };
            if gone {
                return Ok(());
            }
            if state != was {
                was = state;
                z.send_frame(0, &encode("Status", &[("d.state".into(), Val::I32(state))]))?;
            }
            z.send_frame(0, &encode("RealtimeData", &[("d.pos".into(), Val::Obj(vec![("d.x".into(), Val::F64(1.0)), ("d.y".into(), Val::F64(1.0))]))]))?;
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn take_upload(mut s: TcpStream) -> Result<(), String> {
        let (mut b, mut t) = (Vec::new(), [0u8; 8192]);
        loop {
            let n = s.read(&mut t).map_err(|e| e.to_string())?;
            if n == 0 {
                return Ok(());
            }
            b.extend(&t[..n]);
            let Some(head) = b.windows(4).position(|w| w == b"\r\n\r\n") else { continue };
            let text = String::from_utf8_lossy(&b[..head]).to_lowercase();
            let len = text.split("content-length:").nth(1).and_then(|v| v.lines().next()).and_then(|v| v.trim().parse().ok()).unwrap_or(0);
            if b.len() >= head + 4 + len {
                break;
            }
        }
        let j = r#"{"data":{"path":"/mnt/UDISK/al_files/x"},"success":true}"#;
        let r = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{j}", j.len());
        s.write_all(r.as_bytes()).map_err(|e| e.to_string())
    }

    /// An idle laser, and where to find it (on 127.0.0.1). PiLight waits 400 ms for its answers.
    pub fn start() -> (Net, Shared) {
        let laser: Shared = Arc::new(Mutex::new(Laser { state: 2, ..Default::default() }));
        let (a, b) = (laser.clone(), laser.clone());
        let net = Net {
            cmd: serve(move |s| answer_requests(s, &a)),
            feed: serve(move |s| report(s, &b)),
            http: serve(take_upload),
            wait: Duration::from_millis(400),
        };
        (net, laser)
    }
}
