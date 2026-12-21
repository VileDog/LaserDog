//! Find my Laser: look at every USB serial port, ask whatever answers what it
//! is (GRBL `$I`) and for its settings (`$$`). Read-only: nothing is moved or
//! fired, and settings are only read.

use std::io::{Read, Write};
use std::time::{Duration, Instant};

use serde::Serialize;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub port: String,
    /// USB maker / product, when the port says
    pub desc: String,
    pub baud: u32,
    /// e.g. "Grbl 1.1h" or "[VER:1.1h.20190825:]"
    pub firmware: String,
    /// everything it said, for `$$` parsing in the UI
    pub lines: Vec<String>,
}

/// Speeds lasers commonly use, most common first.
/// USB speeds GRBL lasers use, most common first (921600: the Longer Nano; 57600 and 9600: older boards;
/// 1000000: the Monport Mega's older firmware, WeCreat Lumos)
pub const BAUDS: [u32; 9] = [115200, 57600, 230400, 250000, 921600, 460800, 500000, 9600, 1000000];

/// The speed a laser on this port answers at: `first` (the laser's setting), then the usual ones.
pub fn find_baud(port: &str, first: u32) -> Option<(u32, Vec<String>)> {
    std::iter::once(first).chain(BAUDS.into_iter().filter(|&b| b != first)).find_map(|b| ask(port, b).map(|l| (b, l)))
}

fn usb_ports() -> Vec<(String, String)> {
    crate::serialports::list().into_iter().map(|p| (p.name, p.desc)).collect()
}

/// Talk to one port at one speed; Some(lines) if a laser controller answered.
pub fn ask(port: &str, baud: u32) -> Option<Vec<String>> {
    let mut sp = serialport::new(port, baud).timeout(Duration::from_millis(20)).open().ok()?;
    // many boards reset when the port opens; give them a moment to boot
    std::thread::sleep(Duration::from_millis(600));
    let _ = sp.write_all(b"\r\n\r\n");
    std::thread::sleep(Duration::from_millis(80));
    let _ = sp.write_all(b"$I\n$$\n");
    let mut text = Vec::new();
    let start = Instant::now();
    let mut last = Instant::now();
    let mut buf = [0u8; 512];
    while start.elapsed() < Duration::from_millis(1800) {
        match sp.read(&mut buf) {
            Ok(n) if n > 0 => {
                text.extend_from_slice(&buf[..n]);
                last = Instant::now();
            }
            _ => {
                // a quiet spell after the settings list means it's done
                if !text.is_empty() && last.elapsed() > Duration::from_millis(350) {
                    break;
                }
            }
        }
    }
    // gibberish at the wrong speed: mostly non-text bytes
    let printable = text.iter().filter(|b| b.is_ascii_graphic() || b.is_ascii_whitespace()).count();
    if text.is_empty() || printable * 10 < text.len() * 9 {
        return None;
    }
    let s = String::from_utf8_lossy(&text);
    let lines: Vec<String> = s.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
    let laserish = lines.iter().any(|l| {
        let low = l.to_lowercase();
        low.starts_with("grbl") || low.starts_with("[ver:") || low.starts_with("$13") || low.starts_with("$30=") || low.contains("grblhal") || low.contains("fluidnc")
    });
    laserish.then_some(lines)
}

pub fn find() -> Vec<Found> {
    let mut out = Vec::new();
    for (port, desc) in usb_ports() {
        for baud in BAUDS {
            if let Some(lines) = ask(&port, baud) {
                let firmware = lines
                    .iter()
                    .find(|l| l.to_lowercase().starts_with("grbl") || l.starts_with("[VER:"))
                    .cloned()
                    .unwrap_or_else(|| "GRBL-compatible".into());
                out.push(Found { port: port.clone(), desc: desc.clone(), baud, firmware, lines });
                break;
            }
        }
    }
    out
}
