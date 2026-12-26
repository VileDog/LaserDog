//! Laser test: fetch the last job the manufacturer's app sent to a newer xTool. The laser keeps the job it last
//! ran (`last.xf` on the F2 Ultra family; tried on the user's F2 Ultra UV, 2026-12-03) and hands it back
//! over its file transfer, so a tester runs one small job in xTool Studio and PiLight gets the exact job
//! file, with no recording. Serial numbers, MAC and IP addresses and the like that Studio writes into the
//! job's `description.json` are overwritten with X of the same length (the tar stays readable) before it
//! goes in the report, which keeps it private (PiLight-reports, never the public issue).

use std::sync::Mutex;
use std::time::Duration;

use tauri::AppHandle;

static LAST: Mutex<Option<(String, Vec<u8>)>> = Mutex::new(None);

/// Names the laser may keep its last job under, by family: the F2 Ultra's `.xf`, then guesses for the
/// P-series (which take `tmp.bgcode`), filetype 1 as the upload uses.
const NAMES: [&str; 3] = ["last.xf", "last.bgcode", "tmp.bgcode"];

/// Fetch the last job from the laser at `address` (an IP or "usb"); `key` finds the saved pairing token.
/// Returns a short description for the test's step.
pub fn fetch(app: &AppHandle, address: &str, key: &str) -> Result<String, String> {
    let host = if crate::linktest::is_usb(address) { crate::linktest::find_xtool_usb()? } else { address.trim().to_string() };
    let mut c = xtool::v2::XtoolV2::connect(&host).map_err(|e| format!("Could not reach the laser at {host}: {e}"))?;
    let saved = crate::session::load_pairing(app, key, &host);
    let pairing = |state: &str, text: String| {
        crate::session::emit(&app, "laser-pairing", serde_json::json!({ "state": state, "text": text, "seconds": 120 }));
    };
    let token = c
        .pair(&saved, Duration::from_secs(120), |m| pairing("waiting", m.to_string()), || false)
        .map_err(|e| format!("The laser didn't let LaserDog in: {e}"));
    pairing("done", String::new());
    let token = token?;
    if !token.is_empty() {
        crate::session::save_pairing(app, key, &token);
    }
    let mut last_err = String::new();
    for name in NAMES {
        match c.download_file(name, 1) {
            Ok(b) if !b.is_empty() => {
                let (b, hidden) = blank(&b);
                let what = describe(name, &b);
                *LAST.lock().unwrap() = Some((name.to_string(), b));
                return Ok(format!("{what}{}", if hidden > 0 { format!(" ({hidden} private values blanked)") } else { String::new() }));
            }
            Ok(_) => last_err = format!("{name} was empty"),
            Err(e) => last_err = e,
        }
    }
    Err(format!("The laser didn't hand over a job ({last_err}). Run a small job from the manufacturer's app first."))
}

/// The fetched job (its name on the laser, the bytes), for the report.
pub fn last() -> Option<(String, Vec<u8>)> {
    LAST.lock().unwrap().clone()
}

/// Forget it (a new test session).
pub fn clear() {
    *LAST.lock().unwrap() = None;
}

/// Fields Studio writes into a job that identify the laser or the network, beyond the connection log's list.
fn private(k: &str) -> bool {
    crate::connlog::private_key(k)
        || ["sncode", "sku", "ip", "usbip", "ethip", "wlan0-ip", "usb0-ip", "eth0-ip", "devicename"].contains(&k.to_ascii_lowercase().as_str())
}

/// Overwrite every `"key":"value"` whose key is private with X of the same length. Returns the bytes and how
/// many values were hidden. Works on the raw tar (description.json is stored uncompressed).
pub fn blank(b: &[u8]) -> (Vec<u8>, usize) {
    let mut out = b.to_vec();
    let mut hidden = 0;
    let mut i = 0;
    while i < out.len() {
        if out[i] != b'"' {
            i += 1;
            continue;
        }
        // a key: "…" followed by optional spaces, ':', optional spaces, '"'
        let Some(end) = out[i + 1..].iter().take(64).position(|&c| c == b'"').map(|p| i + 1 + p) else {
            i += 1;
            continue;
        };
        let key = String::from_utf8_lossy(&out[i + 1..end]).to_string();
        let mut j = end + 1;
        while j < out.len() && out[j] == b' ' {
            j += 1;
        }
        if j < out.len() && out[j] == b':' && private(&key) {
            j += 1;
            while j < out.len() && out[j] == b' ' {
                j += 1;
            }
            if j < out.len() && out[j] == b'"' {
                let start = j + 1;
                if let Some(len) = out[start..].iter().take(512).position(|&c| c == b'"') {
                    if len > 0 {
                        out[start..start + len].fill(b'X');
                        hidden += 1;
                    }
                    i = start + len + 1;
                    continue;
                }
            }
        }
        i = end + 1;
    }
    (out, hidden)
}

/// "last.xf, 10 KB: description.json, motion.bgcode …" (the files in the tar, when it is one).
fn describe(name: &str, b: &[u8]) -> String {
    let kb = (b.len() as f64 / 1024.0).ceil() as usize;
    let mut files = Vec::new();
    let mut at = 0;
    while at + 512 <= b.len() && files.len() < 10 {
        let h = &b[at..at + 512];
        if h.iter().all(|&c| c == 0) || &h[257..262] != b"ustar" {
            break;
        }
        let n = String::from_utf8_lossy(&h[..100]).trim_end_matches('\0').to_string();
        let size = usize::from_str_radix(String::from_utf8_lossy(&h[124..136]).trim_matches(|c: char| c == '\0' || c == ' '), 8).unwrap_or(0);
        files.push(n);
        at += 512 + size.div_ceil(512) * 512;
    }
    if files.is_empty() { format!("Got {name}, {kb} KB") } else { format!("Got {name}, {kb} KB: {}", files.join(", ")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blanks_private_values_keeping_length() {
        let s = br#"{"light":"uv","deviceInfo":{"snCode":"MXFK0070","mac":"2A:5D:DA","ip":"192.168.3.77","deviceName":"xTool_F2","power":[5]},"speed": "100", "sku" : "P0101"}"#;
        let (b, n) = blank(s);
        assert_eq!(b.len(), s.len());
        let t = String::from_utf8(b).unwrap();
        assert_eq!(n, 5, "{t}");
        assert!(t.contains(r#""light":"uv""#) && t.contains(r#""speed": "100""#), "{t}");
        assert!(t.contains(r#""snCode":"XXXXXXXX""#) && t.contains(r#""ip":"XXXXXXXXXXXX""#) && t.contains(r#""sku" : "XXXXX""#), "{t}");
        assert!(!t.contains("MXFK") && !t.contains("192.168") && !t.contains("2A:5D"), "{t}");
    }

    /// `PILIGHT_JOB=<file.xf> cargo test -p pilight blank_a_real_job -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn blank_a_real_job() {
        let b = std::fs::read(std::env::var("PILIGHT_JOB").unwrap()).unwrap();
        let (out, n) = blank(&b);
        println!("{n} values blanked; {}", describe("job", &out));
        let i = out.windows(13).position(|w| w == b"\"deviceInfo\":").unwrap_or(0);
        println!("{}", String::from_utf8_lossy(&out[i..(i + 1500).min(out.len())]));
    }
}
