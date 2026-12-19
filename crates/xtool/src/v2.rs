//! xTool "V2" network protocol (F1/P2/M1/X1/F2 firmware), clean-room from a
//! capture of the user's own X1 (2026-11-30). See `captures/X1-PROTOCOL-NOTES.md`.
//!
//! Transport: TLS WebSocket on port 28900, `GET /websocket?id=<uuid>&function=instruction`
//! (a second `function=file_stream` socket carries file bytes). Each WebSocket
//! binary message is a 10-byte header + body:
//!
//!   ba be | len(3, big-endian) | type(1) | crc16(body) | crc16(header[0..8])
//!
//! where type 0x04 = JSON and 0xA1 = file data. CRC-16/ARC (poly 0x8005, init 0,
//! reflected, no final xor) — a keyless standard checksum, verified against the
//! real capture and proven live (a self-built ping got a pong). For file (0xA1)
//! frames the body CRC field is zero (payload integrity is the upload's MD5).
//!
//! Nothing here is taken from xTool's or any third party's code. The guest
//! `userKey` below was observed in the clear in our own capture.
//!
//! Status: the instruction-socket protocol (framing, pairing, ping, requests)
//! is implemented and the CRC/framing is unit-tested against real bytes; the
//! file upload + job start path is implemented from the single capture and is
//! NOT yet hardware-verified. First real jobs: low power, scrap, button-start.

use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::net::TcpStream;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use serde_json::{json, Value};

pub const PORT: u16 = 28900;
/// Fixed guest key the app sends in the clear (base64 of "makeblock-xtool");
/// observed in our own capture, not extracted from any app.
const GUEST_USER_KEY: &str = "bWFrZWJsb2NrLXh0b29s";
const GUEST_USER_ID: &str = "mk-guest";

const T_JSON: u8 = 0x04;
const T_FILE: u8 = 0xA1;

/// A file-socket message from the laser: the X1, F2 Ultra and P3 send them as type 0xA1, the P2S as 0x21, the beat's
/// type (xTool Studio's P2S recording, 2026-12-17: its file requests, the photo data and the beat answers all came as
/// 0x21). Reading only 0xA1, PiLight never saw the P2S ask for a job or send a photo.
fn file_type(ty: u8) -> bool {
    ty == T_FILE || ty == T_BEAT
}
/// The file socket's keep-alive: one byte, 0x02, answered with a file message of one byte, 0x82. xTool Studio sends it
/// every 5 s for as long as that socket is open (P3 recording, 2026-12-02).
const T_BEAT: u8 = 0x21;
const BEAT: u8 = 0x02;
const BEAT_ANSWER: u8 = 0x82;

// ------------------------------------------------------------------ CRC-16/ARC

pub fn crc16_arc(data: &[u8]) -> u16 {
    let mut crc: u16 = 0;
    for &b in data {
        crc ^= (b.reverse_bits() as u16) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 { (crc << 1) ^ 0x8005 } else { crc << 1 };
        }
    }
    crc.reverse_bits()
}

// ------------------------------------------------------------------ framing

/// Wrap a body in the 10-byte xTool header.
pub fn frame(type_byte: u8, body: &[u8]) -> Vec<u8> {
    let mut hdr = Vec::with_capacity(10 + body.len());
    hdr.push(0xBA);
    hdr.push(0xBE);
    let len = body.len() as u32;
    hdr.extend_from_slice(&len.to_be_bytes()[1..]); // 3-byte big-endian length
    hdr.push(type_byte);
    // body CRC (zero for file frames)
    let body_crc = if type_byte == T_FILE { 0 } else { crc16_arc(body) };
    hdr.extend_from_slice(&body_crc.to_be_bytes());
    // header CRC over the first 8 bytes
    let hdr_crc = crc16_arc(&hdr[0..8]);
    hdr.extend_from_slice(&hdr_crc.to_be_bytes());
    hdr.extend_from_slice(body);
    hdr
}

/// Parse one frame from the front of `buf`; returns (type, body, bytes_consumed).
pub fn parse_frame(buf: &[u8]) -> Option<(u8, Vec<u8>, usize)> {
    if buf.len() < 10 || buf[0] != 0xBA || buf[1] != 0xBE {
        return None;
    }
    let len = ((buf[2] as usize) << 16) | ((buf[3] as usize) << 8) | buf[4] as usize;
    if buf.len() < 10 + len {
        return None;
    }
    Some((buf[5], buf[10..10 + len].to_vec(), 10 + len))
}

/// Is `v` the machine's response to request `tid`?
fn is_response_to(v: &Value, tid: u32) -> bool {
    v.get("type").and_then(|t| t.as_str()) == Some("response") && v.get("transactionId").and_then(|t| t.as_u64()) == Some(tid as u64)
}

/// The session token, if `v` reports the user as authorized.
/// The session token when the laser has accepted the pairing. Over USB the F2 Ultra accepts straight away
/// (`TOKEN_AUTHORIZED`, "user auth success") with no session token: that's paired too (an empty one).
fn authorized(v: &Value) -> Option<String> {
    // some lasers (the user's F2 Ultra UV, 2026-12-03) let anyone in without pairing: code 0,
    // empty data, "user auth success", no tokens
    if v.get("code").and_then(|c| c.as_i64()) == Some(0)
        && v.get("data").and_then(|d| d.as_object()).is_some_and(|d| d.is_empty())
        && v.get("message").and_then(|m| m.as_str()).is_some_and(|m| m.contains("auth success"))
    {
        return Some(String::new());
    }
    if v.pointer("/data/authState").and_then(|a| a.as_str()) != Some("TOKEN_AUTHORIZED") {
        return None;
    }
    Some(v.pointer("/data/sessionToken").and_then(|t| t.as_str()).unwrap_or("").to_string())
}

// ------------------------------------------------------------------ TLS/WebSocket

#[derive(Debug)]
struct NoVerify;

impl rustls::client::danger::ServerCertVerifier for NoVerify {
    fn verify_server_cert(
        &self,
        _end: &CertificateDer<'_>,
        _inter: &[CertificateDer<'_>],
        _name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        _m: &[u8],
        _c: &CertificateDer<'_>,
        _d: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        Ok(rustls::client::danger::HandshakeSignatureValid::assertion())
    }
    fn verify_tls13_signature(
        &self,
        _m: &[u8],
        _c: &CertificateDer<'_>,
        _d: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        Ok(rustls::client::danger::HandshakeSignatureValid::assertion())
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        use rustls::SignatureScheme::*;
        vec![
            RSA_PKCS1_SHA256, RSA_PKCS1_SHA384, RSA_PKCS1_SHA512, RSA_PKCS1_SHA1,
            ECDSA_NISTP256_SHA256, ECDSA_NISTP384_SHA384, ED25519, RSA_PSS_SHA256,
            RSA_PSS_SHA384, RSA_PSS_SHA512,
        ]
    }
}

type Tls = rustls::StreamOwned<rustls::ClientConnection, TcpStream>;

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// A connection id in the form xTool Studio always sends (a random UUID, version 4). The P2S's own log names its clients by
/// it, and the P2S never used PiLight's file socket while the id was a number (2026-12-15; the X1, F2 Ultra and P3 took
/// either).
fn connection_id() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let mut h = md5_hex(format!("{nanos}:{}:{:p}", std::process::id(), &nanos).as_bytes()).into_bytes();
    h[12] = b'4';
    h[16] = b"89ab"[(h[16] as usize) % 4];
    let h = String::from_utf8(h).unwrap_or_default();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

/// A TLS WebSocket connection to the machine, carrying xTool frames.
pub struct WsConn {
    tls: Tls,
    rx: Vec<u8>,
    /// which socket ("instruction", "file_stream"), for the connection log
    path: String,
}

impl WsConn {
    /// `id` ties sockets together: the file_stream socket must use the same id
    /// as the instruction socket, or the machine won't send it file requests.
    fn connect(host: &str, function: &str, id: &str) -> Result<Self, String> {
        crate::trace::emit("·", &format!("opening the {function} socket to {host}:{PORT}"));
        let r = Self::connect_inner(host, function, id);
        if let Err(e) = &r {
            crate::trace::emit("·", &format!("{function} socket failed: {e}"));
        }
        r
    }

    fn connect_inner(host: &str, function: &str, id: &str) -> Result<Self, String> {
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let config = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("TLS setup: {e}"))?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(NoVerify))
            .with_no_client_auth();
        let server_name = ServerName::try_from(host.to_string()).map_err(|_| format!("bad host {host}"))?;
        let conn = rustls::ClientConnection::new(Arc::new(config), server_name).map_err(|e| format!("TLS: {e}"))?;
        let sa = std::net::ToSocketAddrs::to_socket_addrs(&(host, PORT))
            .map_err(|e| format!("resolve {host}: {e}"))?
            .next()
            .ok_or_else(|| format!("resolve {host}"))?;
        let sock = TcpStream::connect_timeout(&sa, Duration::from_secs(5)).map_err(|e| format!("connect {host}:{PORT}: {e}"))?;
        sock.set_read_timeout(Some(Duration::from_millis(400))).ok();
        let mut ws = WsConn { tls: rustls::StreamOwned::new(conn, sock), rx: Vec::new(), path: function.to_string() };
        ws.handshake(host, function, id)?;
        Ok(ws)
    }

    fn handshake(&mut self, host: &str, function: &str, id: &str) -> Result<(), String> {
        // A fixed 16-byte key is accepted (the server does not validate Accept here).
        let key = "AAAAAAAAAAAAAAAAAAAAAA==";
        let req = format!(
            "GET /websocket?id={}&function={} HTTP/1.1\r\nHost: {}:{}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {}\r\n\r\n",
            id, function, host, PORT, key
        );
        self.tls.write_all(req.as_bytes()).map_err(|e| format!("ws write: {e}"))?;
        // read until end of HTTP headers
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut head = Vec::new();
        let mut tmp = [0u8; 1024];
        while !head.windows(4).any(|w| w == b"\r\n\r\n") {
            match self.tls.read(&mut tmp) {
                Ok(0) => return Err("ws closed during handshake".into()),
                Ok(n) => head.extend_from_slice(&tmp[..n]),
                // nothing yet: Windows calls it TimedOut, the others WouldBlock
                Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {}
                Err(e) => return Err(format!("ws read: {e}")),
            }
            if Instant::now() > deadline {
                return Err("ws handshake timeout".into());
            }
        }
        let split = head.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let status = String::from_utf8_lossy(&head[..split]);
        if !status.starts_with("HTTP/1.1 101") {
            return Err(format!("ws upgrade failed: {}", status.lines().next().unwrap_or("")));
        }
        self.rx.extend_from_slice(&head[split + 4..]); // any WS bytes already read
        Ok(())
    }

    /// Send one xTool frame as a masked binary WebSocket message.
    fn send(&mut self, type_byte: u8, body: &[u8]) -> Result<(), String> {
        if crate::trace::on() {
            crate::trace::emit("→", &format!("[{}] {}", self.path, crate::trace::body(body)));
        }
        self.send_ws(0x82, &frame(type_byte, body)) // FIN + binary
    }

    /// Send one masked WebSocket message; `head` is its first byte (FIN + opcode).
    fn send_ws(&mut self, head: u8, payload: &[u8]) -> Result<(), String> {
        let n = payload.len();
        let mut msg = vec![head];
        if n < 126 {
            msg.push(0x80 | n as u8);
        } else if n < 65536 {
            msg.push(0x80 | 126);
            msg.extend_from_slice(&(n as u16).to_be_bytes());
        } else {
            msg.push(0x80 | 127);
            msg.extend_from_slice(&(n as u64).to_be_bytes());
        }
        let mask = (now_ms() as u32).to_be_bytes();
        msg.extend_from_slice(&mask);
        msg.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
        self.tls.write_all(&msg).map_err(|e| format!("ws send: {e}"))
    }

    /// Receive the next xTool frame body (JSON value), waiting up to `wait`.
    fn recv(&mut self, wait: Duration) -> Result<Option<(u8, Vec<u8>)>, String> {
        let deadline = Instant::now() + wait;
        loop {
            if let Some(f) = self.take_ws_frame()? {
                return Ok(Some(f));
            }
            if Instant::now() > deadline {
                return Ok(None);
            }
            let mut tmp = [0u8; 4096];
            match self.tls.read(&mut tmp) {
                Ok(0) => return Err("connection closed by machine".into()),
                Ok(n) => self.rx.extend_from_slice(&tmp[..n]),
                Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {}
                Err(e) => return Err(format!("ws read: {e}")),
            }
        }
    }

    /// Pull one complete WebSocket message out of the buffer and unwrap the xTool frame.
    fn take_ws_frame(&mut self) -> Result<Option<(u8, Vec<u8>)>, String> {
        loop {
            if self.rx.len() < 2 {
                return Ok(None);
            }
            let op = self.rx[0] & 0x0F;
            let masked = self.rx[1] & 0x80 != 0;
            let mut n = (self.rx[1] & 0x7F) as usize;
            let mut off = 2;
            if n == 126 {
                if self.rx.len() < 4 {
                    return Ok(None);
                }
                n = u16::from_be_bytes([self.rx[2], self.rx[3]]) as usize;
                off = 4;
            } else if n == 127 {
                if self.rx.len() < 10 {
                    return Ok(None);
                }
                n = u64::from_be_bytes(self.rx[2..10].try_into().unwrap()) as usize;
                off = 10;
            }
            let mask_len = if masked { 4 } else { 0 };
            if self.rx.len() < off + mask_len + n {
                return Ok(None);
            }
            let mask = self.rx[off..off + mask_len].to_vec();
            let mut payload = self.rx[off + mask_len..off + mask_len + n].to_vec();
            if masked {
                for (i, b) in payload.iter_mut().enumerate() {
                    *b ^= mask[i % 4];
                }
            }
            self.rx.drain(..off + mask_len + n);
            match op {
                0x8 => {
                    crate::trace::emit("←", &format!("[{}] WebSocket close", self.path));
                    return Err("machine sent WebSocket close".into());
                }
                0x9 => {
                    // the laser's WebSocket ping: answer with a pong carrying the same bytes (RFC 6455 §5.5.3), as
                    // a browser (xTool Studio) does by itself. A laser that hears no pong may drop the link, which
                    // Windows reports as error 10053.
                    crate::trace::emit("←", &format!("[{}] WebSocket ping", self.path));
                    self.send_ws(0x8A, &payload)?;
                    continue;
                }
                0xA => continue, // pong: nothing to do
                _ => {
                    if let Some((ty, body, _)) = parse_frame(&payload) {
                        if crate::trace::on() {
                            crate::trace::emit("←", &format!("[{}] {}", self.path, crate::trace::body(&body)));
                        }
                        return Ok(Some((ty, body)));
                    }
                    // not an xTool frame; skip
                }
            }
        }
    }
}

/// An xTool P2 / P2S overview camera's factory grid (`global_calib.json`): photo positions (px) of a
/// `w` × `h` grid of points, row by row from the top-left, and the straightened size it was made for.
#[derive(Debug, Clone)]
pub struct P2sGrid {
    pub w: usize,
    pub h: usize,
    pub pts: Vec<(f64, f64)>,
    pub dst_w: f64,
    pub dst_h: f64,
}

/// Read a P2 / P2S `global_calib.json` (already parsed): `grid_num_w` × `grid_num_h` points in
/// `data0` as "[x,y][x,y]…", and `image_dst_w` / `image_dst_h`.
pub fn parse_p2s_grid(cal: &Value) -> Result<P2sGrid, String> {
    let num = |k: &str| cal.get(k).and_then(|n| n.as_f64()).unwrap_or(0.0);
    let (w, h) = (num("grid_num_w") as usize, num("grid_num_h") as usize);
    let s = cal.get("data0").and_then(|d| d.as_str()).ok_or("camera calibration: no grid")?;
    let pts: Vec<(f64, f64)> = s
        .split(']')
        .filter_map(|p| {
            let p = p.trim().trim_start_matches('[');
            let (a, b) = p.split_once(',')?;
            Some((a.trim().parse().ok()?, b.trim().parse().ok()?))
        })
        .collect();
    if w < 2 || h < 2 || pts.len() != w * h {
        return Err(format!("camera calibration: {} points for a {w} × {h} grid", pts.len()));
    }
    Ok(P2sGrid { w, h, pts, dst_w: num("image_dst_w"), dst_h: num("image_dst_h") })
}

#[cfg(test)]
mod p2s_tests {
    use super::*;

    #[test]
    fn reads_the_grid() {
        // the shape of the P2S's file (its header as in Studio's log; a 3 × 2 grid here)
        let cal = json!({"version": 1, "calib_mech": "P2", "image_src_w": 4656, "image_src_h": 3496,
            "image_dst_w": 2440, "image_dst_h": 1220, "grid_num_w": 3, "grid_num_h": 2, "thick_num": 1, "thick0": 3.0,
            "data0": "[426.77,1255.62][462.50,1244.71][498.00,1234.00][430.1,1290.5][466.2,1280.0][501.9,1269.3]"});
        let g = parse_p2s_grid(&cal).unwrap();
        assert_eq!((g.w, g.h, g.pts.len()), (3, 2, 6));
        assert_eq!(g.pts[2], (498.0, 1234.0));
        assert_eq!((g.dst_w, g.dst_h), (2440.0, 1220.0));
        let bad = json!({"grid_num_w": 3, "grid_num_h": 3, "data0": "[1,2][3,4]"});
        assert!(parse_p2s_grid(&bad).is_err());
    }
}

// ------------------------------------------------------------------ client

/// A paired session to one V2 machine (the instruction socket).
pub struct XtoolV2 {
    host: String,
    /// session id shared by the instruction and file_stream sockets
    conn_id: String,
    /// file transfers are numbered 1, 2, 3… on each connection, as xTool Studio does
    channel: u8,
    ws: WsConn,
    session_token: String,
    paired: bool,
    tid: u32,
    /// reports that came while waiting for the pairing's answers, for `next_event`: on a reconnect they can be the
    /// news that the job ended
    held: VecDeque<Value>,
    /// the file_stream socket, kept open for the whole connection (`keep_file_socket`), as xTool Studio does with the
    /// P2S; None: one is opened for each transfer
    kept_fs: Option<WsConn>,
    /// keep a file_stream socket open between transfers
    keep_fs: bool,
}

/// The `packetsize` asked for in transfers: xTool Studio's 1 MB where the file socket is kept open (the P2S,
/// recorded 2026-12-17), PiLight's 64 KB elsewhere (the X1, F2 Ultra and P3 work with it).
const PACKET: u32 = 65536;
const PACKET_KEPT: u32 = 1_048_576;

impl XtoolV2 {
    /// Open the instruction socket (not yet paired).
    pub fn connect(host: &str) -> Result<Self, String> {
        let conn_id = connection_id();
        let ws = WsConn::connect(host, "instruction", &conn_id)?;
        Ok(Self {
            host: host.to_string(),
            conn_id,
            channel: 0,
            ws,
            session_token: String::new(),
            paired: false,
            tid: 1,
            held: VecDeque::new(),
            kept_fs: None,
            keep_fs: false,
        })
    }

    /// Open the file_stream socket now and keep it for the whole connection, as xTool Studio does with the P2S
    /// (recorded 2026-12-17: opened right after the instruction socket, beaten every few seconds, used for every
    /// upload and photo). The P2S never asked PiLight for a file on a socket opened just before the transfer.
    pub fn keep_file_socket(&mut self) -> Result<(), String> {
        self.keep_fs = true;
        if self.kept_fs.is_none() {
            self.kept_fs = Some(self.open_file_socket()?);
        }
        Ok(())
    }

    /// The file socket for a transfer: the kept one (reopened if it was lost), else a new one.
    fn take_file_socket(&mut self) -> Result<WsConn, String> {
        match self.kept_fs.take() {
            Some(fs) => Ok(fs),
            None => self.open_file_socket(),
        }
    }

    /// After a transfer: keep the socket if it's to be kept and the transfer went well (a failed one may have
    /// left it in a bad state: the next transfer opens a fresh one).
    fn return_file_socket(&mut self, fs: WsConn, ok: bool) {
        if self.keep_fs && ok {
            self.kept_fs = Some(fs);
        }
    }

    fn packet_size(&self) -> u32 {
        if self.keep_fs { PACKET_KEPT } else { PACKET }
    }

    fn next_tid(&mut self) -> u32 {
        let t = self.tid;
        self.tid = self.tid.wrapping_add(1).max(1);
        t
    }

    /// The next message from the machine (state reports, process events,
    /// pongs…), waiting up to `wait`.
    pub fn next_event(&mut self, wait: Duration) -> Result<Option<Value>, String> {
        if let Some(v) = self.held.pop_front() {
            return Ok(Some(v));
        }
        if let Some((_, b)) = self.ws.recv(wait)? {
            return Ok(Some(serde_json::from_slice(&b).unwrap_or(Value::Null)));
        }
        Ok(None)
    }

    /// Send a keep-alive ping without waiting for the pong.
    pub fn keepalive(&mut self) -> Result<(), String> {
        // the kept file socket says something too, or the laser closes it ("keep alive timeout")
        if let Some(fs) = self.kept_fs.as_mut() {
            // read the answer (it comes in a few ms; this also answers the laser's own pings), then whatever else is
            // already waiting, so nothing piles up while the socket is idle
            let mut ok = fs.send(T_BEAT, &[BEAT]).is_ok() && fs.recv(Duration::from_millis(1)).is_ok();
            while ok {
                match fs.recv(Duration::ZERO) {
                    Ok(Some(_)) => {}
                    Ok(None) => break,
                    Err(_) => ok = false,
                }
            }
            if !ok {
                // lost: the next transfer opens a fresh one
                self.kept_fs = None;
            }
        }
        self.send_request("GET", "/v1/user/ping", json!({}), 65510)
    }

    /// Send a JSON request with transactionId `tid`, without waiting for the reply.
    fn send_request(&mut self, method: &str, url: &str, data: Value, tid: u32) -> Result<(), String> {
        self.send_request_params(method, url, json!({}), data, tid)
    }

    fn send_request_params(&mut self, method: &str, url: &str, params: Value, data: Value, tid: u32) -> Result<(), String> {
        let mut req = json!({
            "data": data, "method": method, "params": params,
            "timestamp": now_ms(), "transactionId": tid, "type": "request", "url": url,
        });
        if !self.session_token.is_empty() {
            req["sessionToken"] = json!(self.session_token);
        }
        let body = serde_json::to_vec(&req).map_err(|e| e.to_string())?;
        self.ws.send(T_JSON, &body)
    }

    /// Keep a report that came while waiting for an answer, for `next_event`. The P2S says a job is ready before it
    /// answers the request that armed it (2026-12-17); dropping such reports lost it, and PiLight said the laser
    /// hadn't taken the job while it ran.
    fn hold(&mut self, v: Value) {
        if v.get("type").and_then(|t| t.as_str()) != Some("response") {
            // the newest matter most: past 200, the oldest go
            if self.held.len() >= 200 {
                self.held.pop_front();
            }
            self.held.push_back(v);
        }
    }

    /// Wait for the response to `tid`; other messages are kept for `next_event` (`hold`).
    fn wait_response(&mut self, tid: u32, wait: Duration) -> Result<Option<Value>, String> {
        let deadline = Instant::now() + wait;
        // long waits (a P3 moving its head, making a photo) keep pinging: the laser hangs up on a silent app
        let mut last_ping = Instant::now();
        while Instant::now() < deadline {
            if last_ping.elapsed() > Duration::from_secs(3) && tid != 65510 {
                let _ = self.keepalive();
                last_ping = Instant::now();
            }
            if let Some((_, b)) = self.ws.recv(Duration::from_millis(300))? {
                let v: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
                if is_response_to(&v, tid) {
                    return Ok(Some(v));
                }
                self.hold(v);
            }
        }
        Ok(None)
    }

    /// Send a JSON request and wait for its response (matched by transactionId).
    pub fn request(&mut self, method: &str, url: &str, data: Value) -> Result<Value, String> {
        let tid = self.next_tid();
        self.send_request(method, url, data, tid)?;
        self.wait_response(tid, Duration::from_secs(8))?.ok_or_else(|| format!("no response to {url}"))
    }

    /// Open the file socket and wait until the laser answers on it. xTool Studio keeps one open and sends its keep-alive
    /// from the start; a P2S took an upload request from a file socket that had said nothing yet, and then never asked
    /// for the file (2026-12-14). A laser that doesn't answer the keep-alive is used as before.
    fn open_file_socket(&mut self) -> Result<WsConn, String> {
        let mut fs = WsConn::connect(&self.host, "file_stream", &self.conn_id)?;
        fs.send(T_BEAT, &[BEAT])?;
        let until = Instant::now() + Duration::from_secs(2);
        while Instant::now() < until {
            if matches!(fs.recv(Duration::from_millis(300))?, Some((ty, b)) if file_type(ty) && b.as_slice() == [BEAT_ANSWER]) {
                break;
            }
        }
        Ok(fs)
    }

    fn next_channel(&mut self) -> u8 {
        self.channel = self.channel % 250 + 1;
        self.channel
    }

    /// Keep both sockets alive during a transfer: the laser hangs up on one that says nothing for a while (its own log
    /// calls it "keep alive timeout").
    fn beat(&mut self, fs: &mut WsConn, last: &mut Instant) {
        if last.elapsed() > Duration::from_secs(3) {
            let _ = fs.send(T_BEAT, &[BEAT]);
            let _ = self.keepalive();
            *last = Instant::now();
        }
    }

    /// Upload a file the machine pulls over the file_stream socket, then wait for the
    /// machine's own `filetransfer/finish` (see `send_job`).
    fn upload_file(&mut self, data: &[u8], filename: &str) -> Result<(), String> {
        self.upload_from(&mut io::Cursor::new(data), filename)
    }

    /// `upload_file` from a file, read as the machine asks for it (a relief's job runs to hundreds of megabytes).
    fn upload_from(&mut self, data: &mut dyn ReadSeek, filename: &str) -> Result<(), String> {
        let unread = |e: io::Error| format!("the job file can't be read: {e}");
        let size = data.seek(io::SeekFrom::End(0)).map_err(unread)? as usize;
        data.rewind().map_err(unread)?;
        let digest = md5_of(data).map_err(unread)?;
        let channel = self.next_channel();
        let result = (|| {
            // the data socket must be open before the upload request: the machine
            // asks for the bytes on it straight away
            let mut fs = self.take_file_socket()?;
            let packet = self.packet_size();
            let served = self
                .request_ok(
                    "PUT",
                    "/v1/filetransfer/upload",
                    json!({"channel": channel, "digestdata": digest, "digesttype": 1,
                           "filename": filename, "filesize": size, "filetype": 1, "packetsize": packet}),
                )
                .and_then(|_| self.serve_file(&mut fs, channel, data, size));
            if let Err(e) = served {
                self.return_file_socket(fs, false);
                return Err(e);
            }
            // The X1 checks the file and then sends *us* `filetransfer/finish` (xTool Studio
            // waits for it, recorded 2026-12-01). Finishing it ourselves straight away cut big
            // files off: jobs over ~14.5 KB uploaded but never armed.
            // The file socket stays open until the laser has the file: closed right after the last byte, as 0.27.1 to
            // 0.30.1 did, an F1 Ultra never confirmed a file and refused to finish it (2026-12-19).
            let finished = match self.wait_finish(&mut fs, channel, Duration::from_secs(10 + size as u64 / 20_000)) {
                Some(0) => Ok(()),
                Some(code) => Err(format!("the laser rejected the file (code {code})")),
                // older firmware (Bernie's small jobs) never sent one: finish it ourselves
                None => self
                    .request_ok("PUT", "/v1/filetransfer/finish", json!({"channel": channel, "code": 0, "message": "file transfer finish"}))
                    .map(|_| ()),
            };
            self.return_file_socket(fs, finished.is_ok());
            finished?;
            Ok::<(), String>(())
        })();
        if result.is_err() {
            // don't leave a half-done transfer open on the machine
            let _ = self.request("PUT", "/v1/filetransfer/finish", json!({"channel": channel, "code": -1, "message": "file transfer cancel"}));
        }
        result
    }

    /// Answer the machine's data requests on the file_stream socket until it has asked for every byte of `data`
    /// (`size` of them): a request is `01 <ch> <offset> <length>` (`file_request`), the reply `81 <ch> <offset>` + the bytes.
    fn serve_file(&mut self, fs: &mut WsConn, channel: u8, data: &mut dyn ReadSeek, size: usize) -> Result<(), String> {
        let mut deadline = Instant::now() + Duration::from_secs(20);
        let mut served = 0usize;
        let mut last_beat = Instant::now();
        while served < size {
            if Instant::now() > deadline {
                if served == 0 {
                    return Err(format!("the laser took the request but never asked for the file ({size} bytes)"));
                }
                return Err(format!("the laser stopped asking for the file ({served} of {size} bytes sent)"));
            }
            self.beat(fs, &mut last_beat);
            let Some((ty, body)) = fs.recv(Duration::from_millis(300))? else { continue };
            if !file_type(ty) || body.len() < 10 || body[0] != 0x01 || body[1] != channel {
                continue;
            }
            let (offset, len) = file_request(&body);
            if std::env::var_os("PILIGHT_XTOOL_DEBUG").is_some() {
                eprintln!("file request: byte {offset} len {len} (file {size} bytes)");
            }
            let start = offset.min(size);
            let end = offset.saturating_add(len).min(size);
            let mut reply = Vec::with_capacity(7 + end - start);
            reply.extend_from_slice(&[0x81, channel]);
            reply.extend_from_slice(&offset_bytes(offset));
            let head = reply.len();
            reply.resize(head + end - start, 0);
            data.seek(io::SeekFrom::Start(start as u64)).and_then(|_| data.read_exact(&mut reply[head..])).map_err(|e| format!("the job file can't be read: {e}"))?;
            fs.send(T_FILE, &reply)?;
            served = served.max(end);
            deadline = Instant::now() + Duration::from_secs(20);
        }
        Ok(())
    }

    /// Send a red-dot frame trace (`build_frame_zip`), as xTool Studio does (recorded
    /// 2026-12-01): frame type `laserdot`, upload `border.zip`, then `process/parameter`
    /// with `type: FRAME` and a millisecond task id. The machine arms it (`ready`) and the
    /// button starts the trace; it ends with `finish`, and a CANCEL sends the head home.
    pub fn send_frame(&mut self, zip: &[u8]) -> Result<(), String> {
        if !self.is_paired() {
            return Err("not paired".into());
        }
        self.request_ok("POST", "/v1/project/process/frame-type", json!({"type": "laserdot"}))?;
        self.upload_file(zip, "border.zip")?;
        self.request_ok(
            "PUT",
            "/v1/project/process/parameter",
            json!({"taskID": now_ms().to_string(), "filetype": "ZIP", "filename": "border.zip",
                   "mode": "MOTOR", "type": "FRAME", "workhead": "CO2", "graveType": "GRAVE"}),
        )?;
        Ok(())
    }

    // ------------------------------------------------------------ xTool F2 Ultra ("GS") requests
    // A different request set from the X1's (captures/F2U-PROTOCOL-NOTES.md); framing,
    // pairing and file transfer are shared.

    /// Whether this machine speaks the F2 Ultra's request set (`/v1/device/machineInfo`).
    pub fn is_gs(&mut self) -> bool {
        self.request("GET", "/v1/device/machineInfo", json!({}))
            .ok()
            .and_then(|v| v.get("code").and_then(|c| c.as_i64()))
            == Some(0)
    }

    /// Upload a job (`tmp.xf`) and arm it: the machine's button starts it.
    pub fn gs_send_job(&mut self, xf: &mut dyn ReadSeek, task_id: &str) -> Result<(), String> {
        self.upload_from(xf, "tmp.xf")?;
        let tid = self.next_tid();
        self.send_request_params(
            "PUT",
            "/v1/processing/upload/config",
            json!({"autoStart": 0, "taskId": task_id}),
            json!({"fileType": "xf", "autoStart": 0, "taskId": task_id}),
            tid,
        )?;
        self.gs_reply(tid, "the laser didn't take the job")
    }

    /// A P-series `PUT /v1/peripheral/param {type}` request (head and lift moves, the IR sensor),
    /// waiting up to `wait` for the answer (moves answer when they've finished).
    pub fn p3_param(&mut self, kind: &str, data: Value, wait: Duration) -> Result<Value, String> {
        let tid = self.next_tid();
        self.send_request_params("PUT", "/v1/peripheral/param", json!({"type": kind}), data, tid)?;
        let v = self.wait_response(tid, wait)?.ok_or_else(|| format!("the laser didn't answer ({kind})"))?;
        match v.get("code").and_then(|c| c.as_i64()) {
            Some(0) | None => Ok(v),
            _ => Err(format!("the laser refused ({kind}): {}", v.get("message").and_then(|m| m.as_str()).unwrap_or(""))),
        }
    }

    /// Where the head and the lift are: (x, y, v), mm.
    pub fn p3_coord(&mut self) -> Result<(f64, f64, f64), String> {
        let v = self.p3_param("laser_head", json!({"action": "get_coord", "waitTime": 3000}), Duration::from_secs(8))?;
        let f = |k: &str| v.pointer(&format!("/data/{k}")).and_then(|n| n.as_f64()).ok_or("the laser didn't say where it is");
        Ok((f("x")?, f("y")?, f("v")?))
    }

    /// Move the head (fast, as Studio does); answers when it's there.
    pub fn p3_head_to(&mut self, x: f64, y: f64) -> Result<(), String> {
        self.p3_param("laser_head", json!({"action": "go_to", "waitTime": 30000, "f": 30000, "x": x, "y": y}), Duration::from_secs(35)).map(|_| ())
    }

    /// Move the lift (the bed) to `v` mm, slowly (F2400, as Studio does).
    pub fn p3_lift_to(&mut self, v: f64) -> Result<(), String> {
        self.p3_param("laser_head", json!({"action": "go_to", "waitTime": 30000, "f": 2400, "v": v}), Duration::from_secs(40)).map(|_| ())
    }

    /// The IR distance sensor's light.
    pub fn p3_ir(&mut self, on: bool) -> Result<(), String> {
        self.p3_param("ir_measure_distance", json!({"action": "ir_light_control", "type": if on { "on" } else { "off" }}), Duration::from_secs(8)).map(|_| ())
    }

    /// One IR distance reading straight down from the head, mm.
    pub fn p3_distance(&mut self) -> Result<f64, String> {
        let v = self.p3_param("ir_measure_distance", json!({"action": "get_distance", "type": "single"}), Duration::from_secs(8))?;
        let d = v.pointer("/data/distance").and_then(|n| n.as_f64()).ok_or("the distance sensor didn't answer")?;
        if !(30.0..450.0).contains(&d) {
            return Err(format!("the distance sensor read {d:.1} mm, which can't be right"));
        }
        Ok(d)
    }

    /// P3: a frame (`xtool_p3::p3_frame_gcode`: the laser is off), as xTool Studio sends one (2026-12-16). It only gets
    /// ready: each press of the laser's button traces it once, until `gs_processing("stop")`.
    pub fn p3_send_frame(&mut self, gcode: &str) -> Result<(), String> {
        self.upload_file(gcode.as_bytes(), "tmpFrame.gcode")?;
        let tid = self.next_tid();
        self.send_request_params(
            "PUT",
            "/v1/processing/upload/config",
            json!({"mode": "LIFTING_PLATFORM_PROCESS"}),
            json!({"gcodeType": "frame", "fileType": "txt", "loopPrint": 0, "mode": "LIFTING_PLATFORM_PROCESS"}),
            tid,
        )?;
        self.gs_reply(tid, "the laser didn't take the frame")
    }

    /// xTool P-series (P3; P2 / P2S the same, per the user): upload `tmp.bgcode` and arm it, as
    /// xTool Studio does (2026-12-02 recording): fileType "bin", mode LIFTING_PLATFORM_PROCESS,
    /// then the estimated time. The machine's button starts it.
    pub fn p3_send_job(&mut self, bgcode: &[u8], task_id: &str, estimate_s: i64) -> Result<(), String> {
        self.upload_file(bgcode, "tmp.bgcode")?;
        let tid = self.next_tid();
        self.send_request_params(
            "PUT",
            "/v1/processing/upload/config",
            json!({"taskId": task_id, "optCheck": 0, "mode": "LIFTING_PLATFORM_PROCESS", "fileName": "tmp.bgcode"}),
            json!({"fileType": "bin", "autoStart": 0, "taskId": task_id, "mode": "LIFTING_PLATFORM_PROCESS", "optCheck": 0}),
            tid,
        )?;
        self.gs_reply(tid, "the laser didn't take the job")?;
        let _ = self.request("POST", "/v1/processing/time", json!({"action": "set", "taskId": task_id, "estimatedTime": estimate_s.max(1)}));
        Ok(())
    }

    /// Upload a frame trace (`tmpFrame.gcode`): it starts at once and repeats until stopped.
    pub fn gs_send_frame(&mut self, gcode: &str) -> Result<(), String> {
        // starts by itself, with the laser on low: galvos only, never a P-series laser (`p3_send_frame`)
        self.upload_file(gcode.as_bytes(), "tmpFrame.gcode")?;
        let tid = self.next_tid();
        self.send_request_params(
            "PUT",
            "/v1/processing/upload/config",
            json!({"loopPrint": "1", "gcodeType": "frame"}),
            json!({"fileType": "txt", "autoStart": 1, "loopPrint": "1", "gcodeType": "frame"}),
            tid,
        )?;
        self.gs_reply(tid, "the laser didn't take the frame")
    }

    /// `pause`, `stop` (and, unrecorded, `resume`) for the job or frame that's running.
    pub fn gs_processing(&mut self, action: &str) -> Result<(), String> {
        let tid = self.next_tid();
        self.send_request_params("PUT", "/v1/processing/state", json!({"action": action}), json!({}), tid)?;
        self.gs_reply(tid, "the laser refused")
    }

    /// What the machine is doing now: `(mode, subMode, desc)` from `/v1/device/runtime-infos`
    /// `curMode`, e.g. ("Work", "working", "frame") while a frame loops, or ("Idle", …).
    pub fn gs_cur_mode(&mut self) -> Option<(String, String, String)> {
        let v = self.request("GET", "/v1/device/runtime-infos", json!({})).ok()?;
        let m = v.pointer("/data/curMode")?;
        let f = |k: &str| m.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
        Some((f("mode"), f("subMode"), f("desc")))
    }

    /// The F2 Ultra's factory camera calibration (`global_calib.json`): the photo position of
    /// each point of an n × n grid over the field, row by row. Returns (n, points).
    pub fn gs_camera_grid(&mut self) -> Result<(usize, Vec<(f64, f64)>), String> {
        let raw = self.download_file("global_calib.json", 3)?;
        let v: Value = serde_json::from_slice(&raw).map_err(|e| format!("camera calibration: {e}"))?;
        let n = v.get("grid_num_w").and_then(|n| n.as_u64()).unwrap_or(0) as usize;
        let s = v.get("data0").and_then(|d| d.as_str()).ok_or("camera calibration: no grid")?;
        let pts: Vec<(f64, f64)> = s
            .split(']')
            .filter_map(|p| {
                let p = p.trim().trim_start_matches('[');
                let (a, b) = p.split_once(',')?;
                Some((a.trim().parse().ok()?, b.trim().parse().ok()?))
            })
            .collect();
        Ok((n, pts))
    }

    /// A photo from the F2 Ultra's camera, as xTool Studio takes it (2026-12-01): IR light and
    /// pointer off, `POST /v1/camera`, `GET /v1/camera/snap {name: main}`, download, lights back on.
    pub fn gs_snap(&mut self) -> Result<Vec<u8>, String> {
        self.gs_snap_ir(false)
    }

    /// `gs_snap`, with the IR (height-measuring) light left on if `ir` (its dot shows in the photo).
    pub fn gs_snap_ir(&mut self, ir: bool) -> Result<Vec<u8>, String> {
        let set = |c: &mut Self, url: &str, params: Value, data: Value| {
            let tid = c.next_tid();
            c.send_request_params("PUT", url, params, data, tid).and_then(|_| c.gs_reply(tid, url))
        };
        let _ = set(self, "/v1/peripheral/param", json!({"type": "ir_led"}), json!({"action": if ir { "on" } else { "off" }, "index": 0}));
        let _ = set(self, "/v1/laser-head/parameter", json!({}), json!({"action": "power", "ctrl": "set", "value": 0}));
        let shot = (|| {
            let tid = self.next_tid();
            self.send_request_params("POST", "/v1/camera", json!({"exp": 0, "stream": "0"}), json!({}), tid)?;
            self.gs_reply(tid, "camera")?;
            let tid = self.next_tid();
            self.send_request_params("GET", "/v1/camera/snap", json!({"timeOut": 30000, "name": "main"}), json!({}), tid)?;
            let v = self.wait_response(tid, Duration::from_secs(35))?.ok_or("the camera didn't answer")?;
            let file = v.pointer("/data/filename").and_then(|f| f.as_str()).ok_or_else(|| format!("no photo: {}", v.get("message").and_then(|m| m.as_str()).unwrap_or("")))?.to_string();
            self.download_file(&file, 5)
        })();
        let _ = set(self, "/v1/peripheral/param", json!({"type": "ir_led"}), json!({"action": "on", "index": 0}));
        let _ = set(self, "/v1/laser-head/parameter", json!({}), json!({"action": "power", "ctrl": "set", "value": 21}));
        shot
    }

    /// What the laser says it is (`machineInfo.machineType`, e.g. "P3", "F2 Ultra"); for lasers on the F2 Ultra's
    /// request set, once paired.
    pub fn gs_machine_type(&mut self) -> Option<String> {
        let v = self.request("GET", "/v1/device/machineInfo", json!({})).ok()?;
        v.pointer("/data/machineType").and_then(|t| t.as_str()).map(str::to_string)
    }

    /// A photo from an xTool P3's lid camera, as xTool Studio takes it (recorded 2026-12-02): park the head at 0,0,
    /// ask the laser for its straightened photo for this material thickness (`camera/algorithm farAdjust`; the reply
    /// comes once it's made), then download it. The picture covers the whole work area at 3 px/mm. The lid must be
    /// open (the caller checks). Moves the head; fires nothing.
    pub fn p3_photo(&mut self, thickness_mm: f64) -> Result<Vec<u8>, String> {
        let tid = self.next_tid();
        self.send_request_params("PUT", "/v1/peripheral/param", json!({"type": "laser_head"}), json!({"action": "go_to", "x": 0, "y": 0, "f": 30000, "waitTime": 30000}), tid)?;
        let _ = self.wait_response(tid, Duration::from_secs(35))?;
        let tid = self.next_tid();
        let t = (thickness_mm.max(0.0) * 10.0).round() / 10.0;
        self.send_request_params("GET", "/v1/camera/algorithm", json!({"function": "farAdjust", "thickness": t}), json!({}), tid)?;
        let v = self.wait_response(tid, Duration::from_secs(40))?.ok_or("the camera didn't answer")?;
        if v.get("code").and_then(|c| c.as_i64()).unwrap_or(0) != 0 || v.pointer("/data/error_code").and_then(|c| c.as_i64()).unwrap_or(0) != 0 {
            return Err(format!("the camera couldn't make the photo: {}", v.get("message").and_then(|m| m.as_str()).unwrap_or("")));
        }
        let file = v.pointer("/data/filename").and_then(|f| f.as_str()).unwrap_or("farAdjust.jpg").to_string();
        self.download_file(&file, 3)
    }

    // ------------------------------------------------------------ xTool P2 / P2S
    // From xTool Studio 1.10's own log of a session with the user's P2S (machineType "P2S", code ZY013,
    // 55 W CO2, over USB, 2026-12-01). The log shows each request and most replies, not the job's G-code.
    // Where the P2S differs from the P3, it's here.

    /// P2 / P2S: upload `tmp.bgcode` and arm it as Studio does: `upload/config` with params
    /// `{fileName, taskId}` and data `{autoStart: 0, fileType: "bin", taskId}` (none of the P3's
    /// `LIFTING_PLATFORM_PROCESS` mode, `optCheck` or estimated time). The machine's button starts it.
    pub fn p2s_send_job(&mut self, bgcode: &[u8], task_id: &str) -> Result<(), String> {
        self.upload_file(bgcode, "tmp.bgcode")?;
        let tid = self.next_tid();
        self.send_request_params(
            "PUT",
            "/v1/processing/upload/config",
            json!({"fileName": "tmp.bgcode", "taskId": task_id}),
            json!({"autoStart": 0, "fileType": "bin", "taskId": task_id}),
            tid,
        )?;
        self.gs_reply(tid, "the laser didn't take the job")
    }

    /// P2 / P2S: is the lid closed? Studio asks `GET /v1/peripheral/param {type: gap}` before each job
    /// (the answer was true with the lid shut). None if the laser didn't say.
    pub fn p2s_lid_closed(&mut self) -> Option<bool> {
        let tid = self.next_tid();
        self.send_request_params("GET", "/v1/peripheral/param", json!({"type": "gap"}), json!({}), tid).ok()?;
        let v = self.wait_response(tid, Duration::from_secs(5)).ok()??;
        v.get("data").and_then(|d| d.as_bool().or_else(|| d.get("value").and_then(|x| x.as_bool())))
    }

    /// P2 / P2S: the lid camera's factory calibration, read with `GET /v1/file/content
    /// {type: global_calib.json}` (the reply carries the file's text). On the user's P2S: a 62 × 32
    /// grid for a 4656 × 3496 photo, which Studio straightens to 2440 × 1220.
    pub fn p2s_camera_grid(&mut self) -> Result<P2sGrid, String> {
        let tid = self.next_tid();
        self.send_request_params("GET", "/v1/file/content", json!({"type": "global_calib.json"}), json!({}), tid)?;
        let v = self.wait_response(tid, Duration::from_secs(15))?.ok_or("the laser didn't send its camera calibration")?;
        let data = v.get("data").cloned().unwrap_or(Value::Null);
        let cal: Value = match &data {
            Value::String(s) => serde_json::from_str(s).map_err(|e| format!("camera calibration: {e}"))?,
            Value::Object(_) => data,
            _ => return Err("the laser sent no camera calibration".into()),
        };
        parse_p2s_grid(&cal)
    }

    /// P2 / P2S: a photo from the lid camera (stream "0", Studio's "main") as Studio takes it: fill
    /// lights 2 and 3 on and 1 off, exposure 100, `GET /v1/camera/image {stream: "0"}` (the reply names
    /// the file), then download it (filetype 5). The raw photo, not yet straightened.
    pub fn p2s_photo(&mut self) -> Result<Vec<u8>, String> {
        let set = |c: &mut Self, params: Value, data: Value, url: &str| {
            let tid = c.next_tid();
            c.send_request_params("PUT", url, params, data, tid).and_then(|_| c.gs_reply(tid, url))
        };
        for (idx, value) in [(1, 0), (2, 255), (3, 255)] {
            let _ = set(self, json!({"type": "fill_light"}), json!({"action": "set_bri", "idx": idx, "value": value}), "/v1/peripheral/param");
        }
        let _ = set(self, json!({}), json!({"stream": "0", "value": 100}), "/v1/camera/exposure");
        let tid = self.next_tid();
        self.send_request_params("GET", "/v1/camera/image", json!({}), json!({"stream": "0"}), tid)?;
        let v = self.wait_response(tid, Duration::from_secs(20))?.ok_or("the camera didn't answer")?;
        if let Some(c) = v.get("code").and_then(|c| c.as_i64()).filter(|c| *c != 0) {
            return Err(format!("the camera refused (code {c}): {}", v.get("message").and_then(|m| m.as_str()).unwrap_or("")));
        }
        let file = ["/data/params/filename", "/params/filename", "/data/filename"]
            .iter()
            .find_map(|p| v.pointer(p).and_then(|f| f.as_str()))
            .ok_or("the camera didn't name its photo")?
            .to_string();
        self.download_file(&file, 5)
    }

    /// Start the head's auto-focus, as xTool Studio's Measure does (2026-12-01): mode
    /// `P_AUTOFOCUS`, then `auto_start`. The machine measures at the field's center, moves its
    /// lift to focus, reports `/laser_head/value {z}` and `FOCUS_FINISHED` (see `gs_wait_focus`).
    pub fn gs_autofocus(&mut self) -> Result<(), String> {
        let tid = self.next_tid();
        self.send_request_params("PUT", "/v1/device/mode", json!({}), json!({"mode": "P_AUTOFOCUS"}), tid)?;
        let _ = self.gs_reply(tid, "auto-focus mode");
        let tid = self.next_tid();
        self.send_request_params("POST", "/v1/laser-head/focus/control", json!({}), json!({"action": "auto_start"}), tid)?;
        self.gs_reply(tid, "auto-focus refused")
    }

    /// Wait for an auto-focus to finish; returns the lift position `z` it focused at (mm).
    pub fn gs_wait_focus(&mut self, wait: Duration) -> Result<f64, String> {
        let deadline = Instant::now() + wait;
        let mut z = None;
        let mut last_ping = Instant::now();
        while Instant::now() < deadline {
            if last_ping.elapsed() > Duration::from_secs(3) {
                let _ = self.keepalive();
                last_ping = Instant::now();
            }
            let Some((_, b)) = self.ws.recv(Duration::from_millis(300))? else { continue };
            let v: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
            if v.get("url").and_then(|u| u.as_str()) == Some("/laser_head/value") {
                if let Some(zz) = v.pointer("/data/info/z").and_then(|z| z.as_f64()) {
                    z = Some(zz);
                }
            }
            if v.pointer("/data/type").and_then(|t| t.as_str()) == Some("FOCUS_FINISHED") {
                return z.ok_or_else(|| "the laser finished focusing but didn't say where".into());
            }
        }
        Err("auto-focus didn't finish in time".into())
    }

    fn gs_reply(&mut self, tid: u32, what: &str) -> Result<(), String> {
        let v = self.wait_response(tid, Duration::from_secs(10))?.ok_or_else(|| format!("{what} (no answer)"))?;
        match v.get("code").and_then(|c| c.as_i64()) {
            Some(0) | None => Ok(()),
            Some(c) => Err(format!("{what} (code {c}): {}", v.get("message").and_then(|m| m.as_str()).unwrap_or(""))),
        }
    }

    /// Stop the running (or paused, or armed) job, as xTool Studio's Stop does (recorded
    /// 2026-12-01). The machine answers with `cancel` (twice) then `finish`, and homes the head.
    pub fn cancel_job(&mut self) -> Result<(), String> {
        self.device_control("CANCEL")
    }

    /// Pause the running job, as xTool Studio's Pause does (recorded 2026-12-01): the machine
    /// answers `pausing`, then `pause`. Studio has no resume request: the job goes on when the
    /// machine's button is pressed (then `resume`).
    pub fn pause_job(&mut self) -> Result<(), String> {
        self.device_control("PAUSE")
    }

    /// `POST /v1/project/device/control` with `params {action}` (data `{}`).
    fn device_control(&mut self, action: &str) -> Result<(), String> {
        let tid = self.next_tid();
        self.send_request_params("POST", "/v1/project/device/control", json!({"action": action}), json!({}), tid)?;
        let v = self.wait_response(tid, Duration::from_secs(8))?.ok_or("no response from the laser")?;
        match v.get("code").and_then(|c| c.as_i64()) {
            Some(0) | None => Ok(()),
            Some(c) => Err(format!("the laser refused (code {c}): {}", v.get("message").and_then(|m| m.as_str()).unwrap_or(""))),
        }
    }

    pub fn ping(&mut self) -> Result<(), String> {
        let v = self.request("GET", "/v1/user/ping", json!({}))?;
        if v.get("message").and_then(|m| m.as_str()) == Some("pong") {
            Ok(())
        } else {
            Err("no pong".into())
        }
    }

    /// Pair, as the machine expects (seen in our capture):
    ///   1. `/v1/user/parity` with the saved pairing `token` (empty the first time).
    ///      A known token is authorized at once — no button press.
    ///   2. Otherwise (406 WAITING_BUTTON_CONFIRM) send `/v1/user/auth-status`;
    ///      the machine answers that request only after its button is pressed,
    ///      with a session token and a new long-lived pairing `token`.
    /// Returns the pairing token to save for next time. `cancel` is polled while
    /// waiting so the caller can give up (e.g. on disconnect).
    pub fn pair(
        &mut self,
        saved_token: &str,
        timeout: Duration,
        on_wait: impl Fn(&str),
        cancel: impl Fn() -> bool,
    ) -> Result<String, String> {
        let tid = self.next_tid();
        self.send_request(
            "GET",
            "/v1/user/parity",
            json!({"timezone": "UTC", "token": saved_token, "userID": GUEST_USER_ID, "userKey": GUEST_USER_KEY}),
            tid,
        )?;
        let v = self.wait_response(tid, Duration::from_secs(8))?.ok_or("the laser did not answer the pairing request")?;
        if let Some(sess) = authorized(&v) {
            self.session_token = sess;
            self.paired = true;
            let tok = v.pointer("/data/token").and_then(|t| t.as_str()).unwrap_or(saved_token);
            return Ok(tok.to_string());
        }
        if v.pointer("/data/authState").and_then(|a| a.as_str()) != Some("WAITING_BUTTON_CONFIRM") {
            return Err(format!("pairing refused: {}", v.get("message").and_then(|m| m.as_str()).unwrap_or("unknown reply")));
        }

        // Ask for the auth status; the machine replies once the button is pressed.
        let mut wait_tid = self.next_tid();
        self.send_request("GET", "/v1/user/auth-status", json!({}), wait_tid)?;
        on_wait("Press the confirm button on the laser to pair.");
        let deadline = Instant::now() + timeout;
        let mut last_ping = Instant::now();
        while Instant::now() < deadline {
            if cancel() {
                return Err("pairing canceled".into());
            }
            if let Some((_, b)) = self.ws.recv(Duration::from_millis(300))? {
                let v: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
                if is_response_to(&v, wait_tid) {
                    if let Some(sess) = authorized(&v) {
                        self.session_token = sess;
                        self.paired = true;
            self.paired = true;
                        let tok = v.pointer("/data/token").and_then(|t| t.as_str()).unwrap_or("");
                        return Ok(tok.to_string());
                    }
                    // answered without authorizing (e.g. its own timeout): ask again
                    wait_tid = self.next_tid();
                    self.send_request("GET", "/v1/user/auth-status", json!({}), wait_tid)?;
                } else {
                    self.hold(v);
                }
            }
            // keep-alive, without waiting for the pong (it must not swallow the auth reply)
            if last_ping.elapsed() > Duration::from_secs(3) {
                self.send_request("GET", "/v1/user/ping", json!({}), 65510)?;
                last_ping = Instant::now();
            }
        }
        Err("pairing timed out — the button wasn't pressed".into())
    }

    pub fn is_paired(&self) -> bool {
        self.paired
    }

    /// A request that must succeed (`code` 0).
    fn request_ok(&mut self, method: &str, url: &str, data: Value) -> Result<Value, String> {
        let v = self.request(method, url, data)?;
        match v.get("code").and_then(|c| c.as_i64()) {
            Some(0) | None => Ok(v),
            Some(c) => Err(format!("{url} refused (code {c}): {}", v.get("message").and_then(|m| m.as_str()).unwrap_or(""))),
        }
    }

    /// Upload a `PROCESSING.zip` and queue it as `task_id`, following the
    /// captured exchange:
    ///   object-mode plane → busy on → open the file_stream socket → upload
    ///   request (MD5, size, channel) → the machine *pulls* the bytes: it sends
    ///   a 10-byte request `01 <ch> <offset u32> <len u32>` on file_stream and we
    ///   answer `81 <ch> <offset u32> 00` + data → finish → busy off →
    ///   process/parameter. The job then starts on the machine's button.
    /// Hardware-tested only up to pairing; the first chunk layout matches the
    /// capture, multi-chunk (> 64 KB) offsets are inferred.
    pub fn send_job(&mut self, zip: &[u8], task_id: &str) -> Result<(), String> {
        if !self.is_paired() {
            return Err("not paired".into());
        }
        self.request_ok("POST", "/v1/project/process/object-mode", json!({"mode": "plane"}))?;
        self.request_ok("POST", "/v1/project/control/busy", json!({"business": "DEVICE_OCCUPY", "enabled": true, "timeout": 60}))?;
        let result = self.upload_file(zip, "PROCESSING.zip");
        // always release the machine, even if the transfer failed
        let _ = self.request("POST", "/v1/project/control/busy", json!({"business": "DEVICE_OCCUPY", "enabled": false}));
        result?;
        self.request_ok(
            "PUT",
            "/v1/project/process/parameter",
            // xTool Studio: `…_VECTOR_CUTTING` jobs are CUTTING, its engraving kinds
            // (`VECTOR_ENGRAVING`, `FILL_VECTOR_ENGRAVING`, `BITMAP_ENGRAVING`) are GRAVE
            json!({"filename": "PROCESSING.zip", "filetype": "ZIP",
                   "graveType": if task_id.ends_with("ENGRAVING") { "GRAVE" } else { "CUTTING" }, "lensType": 1,
                   "mode": "MOTOR", "taskID": task_id, "type": "PROCESS", "workhead": "CO2"}),
        )?;
        Ok(())
    }

    /// Download a small file from the machine (seen in the capture for
    /// `laser_force_measure.json`, filetype 3): open file_stream, ask for the
    /// download (the reply gives the size), request the bytes with
    /// `01 <ch> <offset u32> <len u32>`, the machine answers `81 <ch> <offset u32> 00` + data.
    pub fn download_file(&mut self, filename: &str, filetype: u32) -> Result<Vec<u8>, String> {
        if !self.is_paired() {
            return Err("not paired".into());
        }
        let channel = self.next_channel();
        let mut fs = self.take_file_socket()?;
        let r = self.download_on(&mut fs, channel, filename, filetype);
        self.return_file_socket(fs, r.is_ok());
        r
    }

    fn download_on(&mut self, fs: &mut WsConn, channel: u8, filename: &str, filetype: u32) -> Result<Vec<u8>, String> {
        let packet = self.packet_size();
        let v = self.request_ok(
            "PUT",
            "/v1/filetransfer/download",
            json!({"channel": channel, "digesttype": 1, "filename": filename, "filetype": filetype, "packetsize": packet}),
        )?;
        let size = v.pointer("/data/filesize").and_then(|s| s.as_u64()).ok_or("the laser didn't give the file size")? as usize;
        // Ask for everything that's still missing; the machine answers in
        // packets of up to 64 KB, each tagged with its offset (seen in the
        // camera capture: one request for 1.27 MB, many 81-frames back).
        let mut data = vec![0u8; size];
        // which bytes have arrived (packets can come out of order)
        let mut have = vec![false; size];
        let mut got = 0usize;
        let first_missing = |have: &[bool]| have.iter().position(|h| !h).unwrap_or(have.len());
        let deadline = Instant::now() + Duration::from_secs(20 + size as u64 / 50_000);
        let mut last_beat = Instant::now();
        while got < size {
            // ask for the whole file (offset 0, as in the capture); a retry
            // asks again from the start, since only offset 0 has been seen
            let _ = first_missing(&have);
            let mut req = vec![0x01, channel];
            req.extend_from_slice(&0u32.to_be_bytes());
            req.extend_from_slice(&(size as u32).to_be_bytes());
            fs.send(T_FILE, &req)?;
            let mut idle = Instant::now();
            while got < size {
                self.beat(fs, &mut last_beat);
                if Instant::now() > deadline {
                    let _ = self.request("PUT", "/v1/filetransfer/finish", json!({"channel": channel, "code": -1, "message": "file transfer cancel"}));
                    return Err(format!("{filename}: the laser stopped sending ({got} of {size} bytes)"));
                }
                match fs.recv(Duration::from_millis(300))? {
                    Some((ty, body)) if file_type(ty) && body.len() >= 7 && body[0] == 0x81 && body[1] == channel => {
                        // the position field counts 256-byte units (packet n of
                        // 64 KB arrives as 00 n 00 … i.e. n·65536 = field·256)
                        let off = body[2..7].iter().fold(0usize, |a, &b| a << 8 | b as usize);
                        let part = &body[7..];
                        let end = (off + part.len()).min(size);
                        if off < end {
                            data[off..end].copy_from_slice(&part[..end - off]);
                            for h in &mut have[off..end] {
                                if !*h {
                                    *h = true;
                                    got += 1;
                                }
                            }
                        }
                        idle = Instant::now();
                    }
                    Some(_) => {}
                    // nothing for a while: ask again from the first missing byte
                    None if idle.elapsed() > Duration::from_secs(2) => break,
                    None => {}
                }
            }
        }
        data.truncate(size);
        let _ = self.request("PUT", "/v1/filetransfer/finish", json!({"channel": channel, "code": 0, "message": "file transfer finish"}));
        if v.pointer("/data/digestdata").and_then(|d| d.as_str()).is_some_and(|d| d != md5_hex(&data)) {
            return Err(format!("{filename}: checksum mismatch"));
        }
        Ok(data)
    }

    /// Take a photo with one of the machine's cameras and return the JPEG.
    /// `camera` is `"far"` (the workspace camera in the lid; seen in our
    /// capture) or `"near"` (the camera on the head, looking down; name inferred from the
    /// machine's `nearFillLight…` settings; works on the X1, 4208×3120, not
    /// captured from xTool's app).
    /// As in the capture: the lid must be closed; the head homes (out of
    /// the picture), both fill lights go to full, then
    /// `POST /v1/platform/camera/snap {params: {name}}` returns a file name on
    /// the machine, which is downloaded as filetype 5. The lights go off again.
    pub fn snap_photo(&mut self, camera: &str) -> Result<Vec<u8>, String> {
        self.snap_photo_opts(camera, true)
    }

    /// `snap_photo`, optionally without homing first (the head stays where it is,
    /// e.g. to photograph the red dot).
    pub fn snap_photo_opts(&mut self, camera: &str, home: bool) -> Result<Vec<u8>, String> {
        if !self.is_paired() {
            return Err("not paired".into());
        }
        let lid = self.request_ok("GET", "/v1/project/peripheral/lid-status", json!({}))?;
        if lid.pointer("/data/lidStatus").and_then(|l| l.as_bool()) == Some(true) {
            return Err("close the lid first — the camera is in the lid".into());
        }
        if home {
            self.request_ok_params("POST", "/v1/project/control/home", json!({}), json!({"axis": "ALL"}))?;
            let _ = self.wait_notify("/v1/project/device/go-home/result", Duration::from_secs(60));
        }
        let lights = |c: &mut Self, b: u32| {
            for side in ["left", "right"] {
                let _ = c.request_ok_params("PUT", "/v1/project/peripheral/fill-light", json!({"brightness": b}), json!({"name": side}));
            }
        };
        lights(self, 100);
        std::thread::sleep(Duration::from_millis(1500)); // let the exposure settle
        let result = (|| {
            let v = self.request_ok_params("POST", "/v1/platform/camera/snap", json!({}), json!({"name": camera}))?;
            let file = v.pointer("/data/filename").and_then(|f| f.as_str()).ok_or("the camera didn't return a photo")?.to_string();
            self.download_file(&file, 5)
        })();
        lights(self, 0);
        result
    }

    /// Like `request_ok`, with URL `params` (some endpoints take their
    /// arguments there, e.g. `{"name": "left"}`).
    fn request_ok_params(&mut self, method: &str, url: &str, data: Value, params: Value) -> Result<Value, String> {
        let tid = self.next_tid();
        let mut req = json!({
            "data": data, "method": method, "params": params,
            "timestamp": now_ms(), "transactionId": tid, "type": "request", "url": url,
        });
        if !self.session_token.is_empty() {
            req["sessionToken"] = json!(self.session_token);
        }
        let body = serde_json::to_vec(&req).map_err(|e| e.to_string())?;
        self.ws.send(T_JSON, &body)?;
        let v = self.wait_response(tid, Duration::from_secs(20))?.ok_or_else(|| format!("no response to {url}"))?;
        match v.get("code").and_then(|c| c.as_i64()) {
            Some(0) | None => Ok(v),
            Some(c) => Err(format!("{url} refused (code {c}): {}", v.get("message").and_then(|m| m.as_str()).unwrap_or(""))),
        }
    }

    /// The V position that focuses the CO2 head on the empty bed, from the
    /// machine's own calibration file (`CO2.b + CO2.delta`). For the user's X1
    /// this is 152.2 − 1.043 = 151.157, exactly the V in the captured job.
    pub fn co2_bed_focus_v(&mut self) -> Result<f64, String> {
        let raw = self.download_file("laser_force_measure.json", 3)?;
        let v: Value = serde_json::from_slice(&raw).map_err(|e| format!("calibration file: {e}"))?;
        bed_focus_from_calibration(&v).ok_or_else(|| "the calibration file has no CO2 focus values".into())
    }

    /// Move to an absolute position and wait until the move finishes.
    /// `coor` is `{"x":…, "y":…}` or `{"v":…}` (the focus axis, downward from the top).
    fn move_abs(&mut self, coor: Value, speed: u32) -> Result<(), String> {
        // A move to where the axes already are never sends `move/finish` (seen 2026-12-01:
        // V 0 right after a photo had lowered the bed timed out and failed calibration).
        if let Ok(now) = self.request_ok("GET", "/v1/project/device/coordinate", json!({})) {
            let there = coor.as_object().is_some_and(|want| {
                want.iter().all(|(axis, v)| match (now.pointer(&format!("/data/{axis}")).and_then(|a| a.as_f64()), v.as_f64()) {
                    (Some(a), Some(b)) => (a - b).abs() < 0.01,
                    _ => false,
                })
            });
            if there {
                return Ok(());
            }
        }
        self.request_ok("POST", "/v1/project/control/absolute-move", json!({"coor": coor, "speed": speed}))?;
        self.wait_notify("/v1/project/device/move/finish", Duration::from_secs(40))
            .map(|_| ())
            .ok_or_else(|| "the move didn't finish".to_string())
    }

    /// Wait for the machine's own `filetransfer/finish` request for `channel`; returns its code.
    fn wait_finish(&mut self, fs: &mut WsConn, channel: u8, wait: Duration) -> Option<i64> {
        let deadline = Instant::now() + wait;
        let mut last_ping = Instant::now();
        while Instant::now() < deadline {
            self.beat(fs, &mut last_ping);
            if let Ok(Some((_, b))) = self.ws.recv(Duration::from_millis(300)) {
                let v: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
                if v.get("url").and_then(|u| u.as_str()) == Some("/v1/filetransfer/finish")
                    && v.pointer("/data/channel").and_then(|c| c.as_u64()) == Some(channel as u64)
                {
                    return Some(v.pointer("/data/code").and_then(|c| c.as_i64()).unwrap_or(0));
                }
            }
        }
        None
    }

    /// Wait for a NOTIFY with this name; returns its `info`.
    fn wait_notify(&mut self, name: &str, wait: Duration) -> Option<Value> {
        let deadline = Instant::now() + wait;
        let mut last_ping = Instant::now();
        while Instant::now() < deadline {
            if last_ping.elapsed() > Duration::from_secs(3) {
                let _ = self.keepalive();
                last_ping = Instant::now();
            }
            if let Ok(Some((_, b))) = self.ws.recv(Duration::from_millis(300)) {
                let v: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
                for ev in v.get("data").and_then(|d| d.as_array()).into_iter().flatten() {
                    if ev.get("name").and_then(|n| n.as_str()) == Some(name) {
                        return Some(ev.get("info").cloned().unwrap_or(Value::Null));
                    }
                }
            }
        }
        None
    }

    /// Switch the red measuring dot on/off (measure mode).
    pub fn red_dot(&mut self, on: bool) -> Result<(), String> {
        self.request_ok("POST", "/v1/project/control/request-measure", json!({"action": if on { "on" } else { "off" }})).map(|_| ())
    }

    /// Move the head (beam position, machine mm) and wait for the move to finish.
    pub fn move_xy(&mut self, x: f64, y: f64) -> Result<(), String> {
        self.move_abs(json!({"x": x, "y": y}), 30000)
    }

    /// Move the focus axis (V, mm down from the top; 0 = head up) and wait.
    pub fn move_v(&mut self, v: f64) -> Result<(), String> {
        self.move_abs(json!({"v": v}), 2400)
    }

    /// The red dot's offset from the CO2 beam (`laserDotCo2OffsetX/Y`).
    pub fn red_dot_offset(&mut self) -> Result<(f64, f64), String> {
        let cfg = self.request_ok("GET", "/v1/platform/device/config", json!({"kv": ["laserDotCo2OffsetX", "laserDotCo2OffsetY"]}))?;
        Ok((
            cfg.pointer("/data/laserDotCo2OffsetX").and_then(|v| v.as_f64()).unwrap_or(0.0),
            cfg.pointer("/data/laserDotCo2OffsetY").and_then(|v| v.as_f64()).unwrap_or(0.0),
        ))
    }

    /// One red-dot distance reading (mm from the sensor down to the surface).
    fn laserdot_measure(&mut self) -> Result<f64, String> {
        self.request_ok(
            "POST",
            "/v1/project/control/laserdot-measure",
            json!({"finish": {"action": "NONE"}, "measurement": {"axis": "X", "retPos": 0, "retSpeed": 0}}),
        )?;
        let info = self.wait_notify("/v1/project/device/measure", Duration::from_secs(20)).ok_or("no measurement came back")?;
        if info.get("code").and_then(|c| c.as_i64()).unwrap_or(0) != 0 {
            return Err(format!("the laser couldn't measure here ({})", info.get("message").and_then(|m| m.as_str()).unwrap_or("")));
        }
        info.get("distance").and_then(|d| d.as_f64()).ok_or_else(|| "measurement had no distance".into())
    }

    /// Measure the surface under the CO2 beam position (`x`, `y`) with the red
    /// dot, the way the capture does it: measure mode on → move the dot there
    /// (the dot sits `laserDotCo2OffsetX/Y` behind and left of the beam, so the
    /// beam goes to the point + offset) → coarse reading at
    /// the current V → lower the head to ~7.3 mm above the surface → fine
    /// reading → measure mode off. Returns the surface level as a V position
    /// (V + distance), so `bed level − surface` is the material height.
    /// The head is raised back to the top (V 0) afterwards.
    pub fn measure_surface(&mut self, x: f64, y: f64, bed_w: f64, bed_h: f64) -> Result<f64, String> {
        if !self.is_paired() {
            return Err("not paired".into());
        }
        let cfg = self.request_ok("GET", "/v1/platform/device/config", json!({"kv": ["laserDotCo2OffsetX", "laserDotCo2OffsetY"]}))?;
        let ox = cfg.pointer("/data/laserDotCo2OffsetX").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let oy = cfg.pointer("/data/laserDotCo2OffsetY").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let coord = self.request_ok("GET", "/v1/project/device/coordinate", json!({}))?;
        let mut v_now = coord.pointer("/data/v").and_then(|v| v.as_f64()).unwrap_or(0.0);

        self.request_ok("POST", "/v1/project/control/request-measure", json!({"action": "on"}))?;
        let result = (|| {
            let (dx, dy) = ((x + ox).clamp(0.0, bed_w), (y + oy).clamp(0.0, bed_h));
            self.move_abs(json!({"x": dx, "y": dy}), 30000)?;
            let coarse = v_now + self.laserdot_measure()?;
            let target = coarse - 7.3;
            if target > 0.0 && (target - v_now).abs() > 1.0 {
                self.move_abs(json!({"v": target}), 2400)?;
                v_now = target;
            }
            Ok::<f64, String>(v_now + self.laserdot_measure()?)
        })();
        // raise the head before anything else moves
        let _ = self.move_abs(json!({"v": 0.0}), 2400);
        let _ = self.request("POST", "/v1/project/control/request-measure", json!({"action": "off"}));
        result
    }
}

/// Measure's calibration: material height = (bed focus V − this) − surface level (V + red-dot
/// distance). Set 2026-12-01 on the user's X1 from 6 mm plywood that calipers put at 5.90–5.95 mm
/// everywhere: the red dot read 147.46 / 146.97 / 147.32 / 147.50 / 147.32 near its edges (avg
/// 147.31; its warped middle read 145.3) with bed focus V 151.157, so 151.157 − x − 147.31 = 5.925
/// → x = −2.08. The bare black bed reads 153.71–153.79 here, i.e. about −0.5 mm (the dot sits a
/// little deep on the black bed). Earlier values: +0.571 (one Nov 30 reading), −2.4 (bed only).
/// The app passes the selected model's value (its catalog profile); this is the X1's.
pub const BED_BELOW_FOCUS: f64 = -2.08;

/// Material height from a surface level, given the bed focus V and the model's
/// bed-below-focus constant.
pub fn material_height(bed_focus_v: f64, surface: f64, bed_below_focus: f64) -> f64 {
    (bed_focus_v - bed_below_focus) - surface
}

/// `CO2.b + CO2.delta` from `laser_force_measure.json`.
pub fn bed_focus_from_calibration(v: &Value) -> Option<f64> {
    let b = v.pointer("/CO2/b")?.as_f64()?;
    let d = v.pointer("/CO2/delta").and_then(|d| d.as_f64()).unwrap_or(0.0);
    Some(b + d)
}

/// A file-stream request `01 <channel> <offset: 5 bytes> <length: 3 bytes>` (big-endian).
/// Before 2026-12-02 the offset was read as 4 bytes × 256, which only works while every piece
/// starts on a multiple of 256: the P3 asked for an 802 KB job in pieces of 131072, 688000, …
/// and got the third from the wrong place (its checksum failed and it never finished).
fn file_request(body: &[u8]) -> (usize, usize) {
    let offset = body[2..7].iter().fold(0usize, |a, &b| a << 8 | b as usize);
    let len = body[7..10].iter().fold(0usize, |a, &b| a << 8 | b as usize);
    (offset, len)
}

/// A byte offset as the file stream writes it: 5 bytes, big-endian.
fn offset_bytes(offset: usize) -> [u8; 5] {
    let o = offset as u64;
    [(o >> 32) as u8, (o >> 24) as u8, (o >> 16) as u8, (o >> 8) as u8, o as u8]
}


/// A task id in the form the machine's own jobs use:
/// `<uuid>_LASER_PLANE_CO2_<watts>W_VECTOR_CUTTING`.
pub fn task_id(watts: f64) -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut bytes = [0u8; 16];
    for (i, chunk) in bytes.chunks_mut(8).enumerate() {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u128(now_ms() as u128 * 31 + i as u128);
        chunk.copy_from_slice(&h.finish().to_le_bytes());
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}_LASER_PLANE_CO2_{}W_VECTOR_CUTTING",
        &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32], watts.round() as i64
    )
}

/// A file to upload, or a buffer.
pub trait ReadSeek: Read + io::Seek {}
impl<T: Read + io::Seek> ReadSeek for T {}

fn md5_hex(data: &[u8]) -> String {
    md5_of(&mut io::Cursor::new(data)).unwrap()
}

/// Minimal MD5 (RFC 1321) of what's left to read — the upload digest the firmware expects.
fn md5_of(data: &mut dyn ReadSeek) -> io::Result<String> {
    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9,
        14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15,
        21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501, 0x698098d8,
        0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340,
        0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87,
        0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
        0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039,
        0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92,
        0xffeff47d, 0x85845dd1, 0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];
    let mut eat = |block: &[u8]| {
        let mut m = [0u32; 16];
        for (i, w) in m.iter_mut().enumerate() {
            *w = u32::from_le_bytes(block[i * 4..i * 4 + 4].try_into().unwrap());
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | (!b & d), i),
                16..=31 => ((d & b) | (!d & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | !d), (7 * i) % 16),
            };
            let f = f.wrapping_add(a).wrapping_add(K[i]).wrapping_add(m[g]);
            a = d;
            d = c;
            c = b;
            b = b.wrapping_add(f.rotate_left(S[i]));
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    };
    // whole blocks as they come, then the rest with its padding and the length
    let mut msg = Vec::new();
    let mut len = 0u64;
    loop {
        msg.clear();
        let n = (&mut *data).take(1 << 20).read_to_end(&mut msg)? as u64;
        len += n;
        if n < 1 << 20 {
            break;
        }
        msg.chunks(64).for_each(&mut eat);
    }
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&len.wrapping_mul(8).to_le_bytes());
    msg.chunks(64).for_each(&mut eat);
    let mut out = String::with_capacity(32);
    for v in [a0, b0, c0, d0] {
        for byte in v.to_le_bytes() {
            out.push_str(&format!("{byte:02x}"));
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    #[test]
    fn file_offsets_that_dont_line_up() {
        // the P3's third request for an 802 KB job: from byte 819072 (0x0C7F80), 2468 bytes
        let req = [0x01, 39, 0x00, 0x00, 0x0C, 0x7F, 0x80, 0x00, 0x09, 0xA4];
        assert_eq!(file_request(&req), (819072, 2468));
        assert_eq!(offset_bytes(819072), [0x00, 0x00, 0x0C, 0x7F, 0x80]);
        // a 64 KB-aligned one reads as before (field × 256)
        let req = [0x01, 39, 0x00, 0x00, 0x02, 0x00, 0x00, 0x01, 0x00, 0x00];
        assert_eq!(file_request(&req), (131072, 65536));
    }

    use super::*;

    #[test]
    fn crc16_standard_check_value() {
        // CRC-16/ARC check value for "123456789" is 0xBB3D.
        assert_eq!(crc16_arc(b"123456789"), 0xBB3D);
    }

    #[test]
    fn frame_matches_real_ping() {
        // Exact ping body from captures/x1-session-2026-11-30.jsonl; the X1
        // answered this with pong. Header must be babe00007d0427787f97.
        let body = br#"{"data":{},"method":"GET","params":{},"timestamp":1796037923269,"transactionId":65510,"type":"request","url":"/v1/user/ping"}"#;
        let f = frame(T_JSON, body);
        assert_eq!(&f[..10], &[0xba, 0xbe, 0x00, 0x00, 0x7d, 0x04, 0x27, 0x78, 0x7f, 0x97]);
        // round-trips
        let (ty, got, used) = parse_frame(&f).unwrap();
        assert_eq!(ty, T_JSON);
        assert_eq!(got, &body[..]);
        assert_eq!(used, f.len());
    }

    #[test]
    fn connection_ids_look_like_studios() {
        let (a, b) = (connection_id(), connection_id());
        let parts: Vec<_> = a.split('-').map(str::len).collect();
        assert_eq!(parts, [8, 4, 4, 4, 12]);
        assert!(a.as_bytes()[14] == b'4' && b"89ab".contains(&a.as_bytes()[19]) && a.bytes().all(|c| c == b'-' || c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn the_file_sockets_keep_alive_is_studios() {
        // P3 recording, 2026-12-02: Studio's keep-alive and the laser's answer
        assert_eq!(frame(T_BEAT, &[BEAT]), [0xba, 0xbe, 0x00, 0x00, 0x01, 0x21, 0xc1, 0x81, 0x06, 0x15, 0x02]);
        let (ty, body, _) = parse_frame(&[0xba, 0xbe, 0x00, 0x00, 0x01, 0xa1, 0x00, 0x00, 0x1e, 0x85, 0x82]).unwrap();
        assert_eq!((ty, body.as_slice()), (T_FILE, &[BEAT_ANSWER][..]));
    }

    #[test]
    fn file_frame_has_zero_body_crc() {
        let f = frame(T_FILE, &[1, 2, 3, 4]);
        assert_eq!(&f[6..8], &[0x00, 0x00], "file frames carry no body CRC");
        assert_eq!(crc16_arc(&f[0..8]).to_be_bytes(), [f[8], f[9]]);
    }

    #[test]
    fn pairing_replies_from_capture() {
        // shapes of the X1's real replies (tokens replaced)
        let waiting: Value = serde_json::from_str(
            r#"{"code":406,"data":{"authState":"WAITING_BUTTON_CONFIRM"},"message":"need button confirm","transactionId":1,"type":"response"}"#,
        )
        .unwrap();
        let ok: Value = serde_json::from_str(
            r#"{"code":0,"data":{"authState":"TOKEN_AUTHORIZED","sessionToken":"SESS","token":"PAIR"},"message":"user auth success","transactionId":2,"type":"response"}"#,
        )
        .unwrap();
        let notify: Value = serde_json::from_str(
            r#"{"data":[{"info":{"key_type":4},"name":"/v1/project/event/key"}],"method":"NOTIFY","transactionId":4005091938,"type":"request"}"#,
        )
        .unwrap();
        assert_eq!(authorized(&waiting), None);
        assert_eq!(authorized(&ok).as_deref(), Some("SESS"));
        assert!(is_response_to(&ok, 2) && !is_response_to(&ok, 1));
        assert!(!is_response_to(&notify, 4005091938), "a NOTIFY is not a response");
    }

    #[test]
    fn bed_focus_matches_captured_job() {
        // the X1's laser_force_measure.json (capture) → the V in the captured job
        let cal = serde_json::json!({"CO2": {"a": 1.2149308919906616, "b": 152.2, "c": 1.3534423112869263, "delta": -1.0432592630386353}});
        let v = bed_focus_from_calibration(&cal).unwrap();
        assert!((v - 151.157).abs() < 0.001, "{v}");
    }

    #[test]
    fn readings_on_the_x1_give_their_thickness() {
        // 6 mm plywood, 5.90–5.95 by calipers, read 147.31 near its edges (2026-12-01)
        let ply = material_height(151.157, 147.31, BED_BELOW_FOCUS);
        assert!((ply - 5.925).abs() < 0.02, "{ply}");
        // the bare black bed reads a little deep: about −0.5, well inside Measure's −1 mm allowance
        let bed = material_height(151.157, 153.75, BED_BELOW_FOCUS);
        assert!(bed < 0.0 && bed > -1.0, "{bed}");
    }

    #[test]
    fn task_id_shape() {
        let t = task_id(55.0);
        assert!(t.ends_with("_LASER_PLANE_CO2_55W_VECTOR_CUTTING"), "{t}");
        let uuid = &t[..36];
        assert_eq!(uuid.matches('-').count(), 4);
        assert_eq!(&uuid[14..15], "4", "uuid v4: {uuid}");
    }

    #[test]
    fn md5_known_vectors() {
        assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5_hex(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
    }

    /// A stand-in laser: asks for an upload only on a file socket that has sent its keep-alive, then waits `slow` before
    /// asking, and reports whether both sockets kept talking meanwhile. `file_ty`: the type of its own file-socket
    /// messages (0xA1 as the X1 / F2 Ultra / P3, 0x21 as the P2S).
    fn stand_in(slow: Duration, file_ty: u8) -> (std::net::TcpListener, impl FnOnce(std::net::TcpListener) -> (Vec<u8>, u32, u32)) {
        use std::sync::{atomic::{AtomicU32, Ordering::SeqCst}, mpsc, Mutex};
        let listener = std::net::TcpListener::bind(("127.0.0.1", PORT)).expect("port 28900 is free");
        let run = move |l: std::net::TcpListener| {
            let key = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
            let cert = key.cert.der().clone();
            let pk = rustls::pki_types::PrivateKeyDer::try_from(key.key_pair.serialize_der()).unwrap();
            let cfg = Arc::new(
                rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
                    .with_safe_default_protocol_versions().unwrap()
                    .with_no_client_auth()
                    .with_single_cert(vec![cert], pk).unwrap(),
            );
            let beats = Arc::new(AtomicU32::new(0));
            let pings = Arc::new(AtomicU32::new(0));
            let (ask, asked) = mpsc::channel::<(u8, usize)>();
            let (done, finished) = mpsc::channel::<(u8, Vec<u8>)>();
            let (asked, finished) = (Arc::new(Mutex::new(asked)), Arc::new(Mutex::new(finished)));
            let got = Arc::new(Mutex::new(Vec::new()));
            let mut threads = vec![];
            for _ in 0..2 {
                let (sock, _) = l.accept().unwrap();
                sock.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
                let (cfg, beats, pings, ask, done, asked, finished, got) =
                    (cfg.clone(), beats.clone(), pings.clone(), ask.clone(), done.clone(), asked.clone(), finished.clone(), got.clone());
                threads.push(std::thread::spawn(move || {
                    let mut tls = rustls::StreamOwned::new(rustls::ServerConnection::new(cfg).unwrap(), sock);
                    let (mut rx, mut tmp) = (Vec::new(), [0u8; 4096]);
                    let mut read = |tls: &mut rustls::StreamOwned<rustls::ServerConnection, TcpStream>, rx: &mut Vec<u8>| match tls.read(&mut tmp) {
                        Ok(0) => false,
                        Ok(n) => { rx.extend_from_slice(&tmp[..n]); true }
                        Err(e) => matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut),
                    };
                    let head = loop {
                        if !read(&mut tls, &mut rx) { return; }
                        if let Some(i) = rx.windows(4).position(|w| w == b"\r\n\r\n") { break i + 4; }
                    };
                    let file = String::from_utf8_lossy(&rx[..head]).contains("file_stream");
                    rx.drain(..head);
                    tls.write_all(b"HTTP/1.1 101 Switching Protocols\r\n\r\n").unwrap();
                    let say = |tls: &mut rustls::StreamOwned<rustls::ServerConnection, TcpStream>, ty: u8, body: &[u8]| {
                        let f = frame(ty, body);
                        let mut m = vec![0x82];
                        if f.len() < 126 { m.push(f.len() as u8) } else { m.push(126); m.extend_from_slice(&(f.len() as u16).to_be_bytes()) }
                        m.extend(f);
                        let _ = tls.write_all(&m);
                    };
                    let (mut alive, mut want, mut checking) = (false, None::<(u8, usize, Instant)>, None::<(u8, Instant)>);
                    while read(&mut tls, &mut rx) {
                        while rx.len() >= 2 {
                            let (n, o) = match rx[1] & 0x7F {
                                126 if rx.len() >= 4 => (u16::from_be_bytes([rx[2], rx[3]]) as usize, 4),
                                126 => break,
                                n => (n as usize, 2),
                            };
                            if rx.len() < o + 4 + n { break; }
                            let mask = rx[o..o + 4].to_vec();
                            let f: Vec<u8> = rx[o + 4..o + 4 + n].iter().enumerate().map(|(i, b)| b ^ mask[i % 4]).collect();
                            rx.drain(..o + 4 + n);
                            let (ty, body, _) = parse_frame(&f).unwrap();
                            if ty == T_BEAT {
                                alive = true;
                                beats.fetch_add(1, SeqCst);
                                say(&mut tls, file_ty, &[BEAT_ANSWER]);
                            } else if ty == T_FILE && body[0] == 0x81 {
                                got.lock().unwrap().extend_from_slice(&body[7..]);
                                checking = Some((body[1], Instant::now() + Duration::from_millis(400)));
                            } else if ty == T_JSON {
                                let v: Value = serde_json::from_slice(&body).unwrap();
                                if v["url"] == "/v1/user/ping" { pings.fetch_add(1, SeqCst); }
                                if v["url"] == "/v1/filetransfer/upload" {
                                    ask.send((v["data"]["channel"].as_u64().unwrap() as u8, v["data"]["filesize"].as_u64().unwrap() as usize)).unwrap();
                                }
                                // it finishes transfers itself; asked to, it refuses, as an F1 Ultra did
                                let code = if v["url"] == "/v1/filetransfer/finish" { -1 } else { 0 };
                                say(&mut tls, T_JSON, json!({"type": "response", "code": code, "transactionId": v["transactionId"]}).to_string().as_bytes());
                            }
                        }
                        if file {
                            // the check of a file takes a moment, and is lost if the file socket closes meanwhile
                            if let Some((ch, _)) = checking.filter(|c| Instant::now() > c.1) {
                                checking = None;
                                done.send((ch, vec![])).unwrap();
                            }
                            if let Ok((ch, len)) = asked.lock().unwrap().try_recv() {
                                // one that hasn't said anything is not asked for the file, as on the P2S
                                if alive { want = Some((ch, len, Instant::now() + slow)); }
                            }
                            if let Some((ch, len, _)) = want.filter(|w| Instant::now() > w.2) {
                                want = None;
                                let mut q = vec![0x01, ch];
                                q.extend_from_slice(&offset_bytes(0));
                                q.extend_from_slice(&(len as u32).to_be_bytes()[1..]);
                                say(&mut tls, file_ty, &q);
                            }
                        } else if let Ok((ch, _)) = finished.lock().unwrap().try_recv() {
                            say(&mut tls, T_JSON, json!({"type": "request", "url": "/v1/filetransfer/finish", "data": {"channel": ch, "code": 0}}).to_string().as_bytes());
                        }
                    }
                }));
            }
            for t in threads { let _ = t.join(); }
            let g = got.lock().unwrap().clone();
            (g, beats.load(SeqCst), pings.load(SeqCst))
        };
        (listener, run)
    }

    /// One test, as the stand-in laser takes port 28900: the X1 / P3 way (a file socket per transfer, 0xA1 messages),
    /// then the P2S way (the file socket kept from connecting, the laser's messages typed 0x21: xTool Studio's P2S
    /// recording, 2026-12-17).
    #[test]
    fn an_upload_keeps_both_sockets_alive() {
        let (l, run) = stand_in(Duration::from_millis(3500), T_FILE);
        let laser = std::thread::spawn(move || run(l));
        let mut c = XtoolV2::connect("127.0.0.1").unwrap();
        let data = vec![7u8; 339];
        c.upload_file(&data, "tmp.bgcode").unwrap();
        drop(c);
        let (got, beats, pings) = laser.join().unwrap();
        assert_eq!(got, data);
        assert!(beats >= 2 && pings >= 1, "file socket {beats}, instruction socket {pings}");

        // the P2S: two uploads on the one file socket kept from connecting (the stand-in takes only two sockets)
        let (l, run) = stand_in(Duration::from_millis(200), T_BEAT);
        let laser = std::thread::spawn(move || run(l));
        let mut c = XtoolV2::connect("127.0.0.1").unwrap();
        c.keep_file_socket().unwrap();
        let (a, b) = (vec![1u8; 120], vec![2u8; 80]);
        c.upload_file(&a, "tmp.bgcode").unwrap();
        c.keepalive().unwrap();
        c.upload_file(&b, "tmp.bgcode").unwrap();
        drop(c);
        let (got, _, _) = laser.join().unwrap();
        assert_eq!(got, [a, b].concat());
    }
}
