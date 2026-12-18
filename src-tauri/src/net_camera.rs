//! A photo from a camera with a web address: a laser that serves its built-in camera's picture over Wi-Fi, or a
//! network camera over the bed. Takes a plain picture (JPEG or PNG), or the first picture of an MJPEG stream.
use base64::Engine;
use std::io::Read;
use std::time::{Duration, Instant};

const MAX: usize = 30 * 1024 * 1024;

fn picture_type(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else {
        None
    }
}

fn find(hay: &[u8], what: &[u8], from: usize) -> Option<usize> {
    hay.get(from..)?.windows(what.len()).position(|w| w == what).map(|i| i + from)
}

/// The first whole picture in a stream's bytes so far: from its part's blank line to the next boundary.
fn first_part(b: &[u8], boundary: &[u8]) -> Option<Vec<u8>> {
    let start = find(b, b"\r\n\r\n", find(b, boundary, 0)?)? + 4;
    let end = find(b, boundary, start)?;
    let mut part = &b[start..end];
    // the line break (and dashes) before the boundary aren't the picture's
    while let Some(p) = part.strip_suffix(b"-").or_else(|| part.strip_suffix(b"\n")).or_else(|| part.strip_suffix(b"\r")) {
        part = p;
    }
    Some(part.to_vec())
}

fn fetch(url: &str) -> Result<Vec<u8>, String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("The camera's address should start with http://".into());
    }
    let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(8)).timeout_read(Duration::from_secs(20)).build();
    let res = agent.get(url).call().map_err(|e| match e {
        ureq::Error::Status(c, _) => format!("The camera answered {c}. Check its address."),
        _ => "Couldn't reach the camera. Check its address, and that it's on and on the same network.".to_string(),
    })?;
    let kind = res.header("content-type").unwrap_or("").to_string();
    let boundary = kind
        .to_ascii_lowercase()
        .starts_with("multipart/")
        .then(|| kind.split("boundary=").nth(1).map(|s| s.split(';').next().unwrap_or("").trim().trim_matches('"').trim_start_matches('-').to_string()))
        .flatten()
        .filter(|s| !s.is_empty());
    let mut r = res.into_reader();
    let (mut out, mut buf, t0) = (Vec::new(), [0u8; 65536], Instant::now());
    loop {
        let n = r.read(&mut buf).map_err(|e| format!("The camera stopped answering: {e}"))?;
        out.extend_from_slice(&buf[..n]);
        if let Some(p) = boundary.as_ref().and_then(|b| first_part(&out, b.as_bytes())) {
            return Ok(p);
        }
        if n == 0 {
            return Ok(out);
        }
        if out.len() > MAX || t0.elapsed() > Duration::from_secs(40) {
            return Err("That address doesn't send a single picture.".into());
        }
    }
}

/// The picture at `url`, as a data URL.
#[tauri::command]
pub async fn camera_url_photo(url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let b = fetch(url.trim())?;
        let mime = picture_type(&b).ok_or("That address didn't send a picture (JPEG or PNG).")?;
        Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(b)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// Answers one request with `head` and `body`; a stream stays open after them.
    fn serve(head: &str, body: Vec<u8>, stay: bool) -> String {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/photo", l.local_addr().unwrap());
        let head = head.to_string();
        std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let _ = s.read(&mut [0u8; 2048]);
            s.write_all(head.as_bytes()).unwrap();
            s.write_all(&body).unwrap();
            s.flush().unwrap();
            if stay {
                std::thread::sleep(Duration::from_secs(5));
            }
        });
        url
    }

    // a "JPEG" with a thumbnail's end marker, line breaks and dashes inside
    const JPG: &[u8] = b"\xff\xd8\xff\xe0abc\xff\xd9\r\n--de\xff\xd9";

    #[test]
    fn takes_a_plain_picture() {
        let url = serve(&format!("HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n", JPG.len()), JPG.to_vec(), false);
        let b = fetch(&url).unwrap();
        assert_eq!(b, JPG);
        assert_eq!(picture_type(&b), Some("image/jpeg"));
    }

    #[test]
    fn takes_a_streams_first_picture_without_waiting_for_the_end() {
        for header_boundary in ["frame", "--frame", "\"frame\""] {
            let mut body = b"--frame\r\nContent-Type: image/jpeg\r\n\r\n".to_vec();
            body.extend_from_slice(JPG);
            body.extend_from_slice(b"\r\n--frame\r\nContent-Type: image/jpeg\r\n\r\n");
            let url = serve(&format!("HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary={header_boundary}\r\n\r\n"), body, true);
            let t = Instant::now();
            assert_eq!(fetch(&url).unwrap(), JPG, "{header_boundary}");
            assert!(t.elapsed() < Duration::from_secs(3));
        }
    }

    #[test]
    fn refuses_what_isnt_a_picture() {
        let url = serve("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 6\r\n\r\n", b"<html>".to_vec(), false);
        assert_eq!(picture_type(&fetch(&url).unwrap()), None);
        let url = serve("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n", vec![], false);
        assert!(fetch(&url).unwrap_err().contains("404"));
        assert!(fetch("file:///etc/hosts").is_err());
    }
}
