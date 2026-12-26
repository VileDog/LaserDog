// AI assistants (Claude and other MCP clients) working in PiLight: a small MCP server on this
// computer only (127.0.0.1), switched on in Preferences ▸ Assistant.
//
// * The tools are listed in src/lib/mcpTools.json and carried out by the window's TypeScript
//   (src/lib/mcp.ts) on the open design, so every change is on the canvas and undoable.
// * An assistant can never start a job or fire the laser. While one of its tools is running,
//   `guard` (called for every laser command in main.rs's `send`) refuses anything that could
//   turn the beam on; moving the head is allowed only if the user switched that on too.
// * Claude Desktop / Claude Code start `pilight --mcp` (`stdio_bridge`), which passes their
//   messages to the running PiLight with the secret token from the app data folder.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use crate::session::Cmd;

type R<T> = Result<T, String>;

/// The port PiLight listens on (127.0.0.1 only).
pub const PORT: u16 = 47820;
const TOOLS: &str = include_str!("../../src/lib/mcpTools.json");
const PROTOCOLS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];
const INSTRUCTIONS: &str = "LaserDog is a laser cutter and engraver app. These tools work on the design open in LaserDog; \
the user sees every change on the canvas and can undo it. Units are mm. Design coordinates: (0, 0) is the top-left of \
the work area, x goes right, y goes down (towards the front of the machine). Each layer has a color and its own laser \
settings and a type (cut = along the outlines, through the material, line = right along the outlines, for marking or scoring, engrave = fill areas, image = pictures); objects belong to one layer. A layer can have sub-layers: more passes over its objects with their own type and \
settings, run right after it (add_sub_layer; e.g. engrave, then cut round it). \
Start with get_overview, and check your work with render_design. You can prepare the job and, if the user allows it, \
move the laser head, but you can never start the laser: when the job is ready, tell the user to check it and press Start in LaserDog.";

/// Assistant tool calls running now (laser commands are checked while it's above 0).
static BUSY: AtomicUsize = AtomicUsize::new(0);
static ALLOW_MOTION: AtomicBool = AtomicBool::new(false);
static NEXT: AtomicU64 = AtomicU64::new(1);
static APP: OnceLock<AppHandle> = OnceLock::new();
static PENDING: OnceLock<Mutex<HashMap<u64, Sender<R<Value>>>>> = OnceLock::new();
static SERVER: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);
static TOKEN: Mutex<String> = Mutex::new(String::new());

fn pending() -> &'static Mutex<HashMap<u64, Sender<R<Value>>>> {
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

// ------------------------------------------------------------------ the guard

const NO_FIRE: &str = "Starting the laser is blocked while an AI assistant is working in LaserDog: only you can start a job. \
If you pressed Start yourself, press it again in a moment.";
const NO_MOTION: &str = "Moving the laser is switched off for assistants (LaserDog ▸ Preferences ▸ Assistant).";

/// Every laser command passes here (main.rs `send`). While an assistant's tool is running,
/// nothing that could fire the beam gets through, and movement only if the user allows it.
pub fn guard(cmd: &Cmd) -> R<()> {
    if BUSY.load(Ordering::SeqCst) == 0 {
        return Ok(());
    }
    let motion = ALLOW_MOTION.load(Ordering::SeqCst);
    let move_ok = || if motion { Ok(()) } else { Err(NO_MOTION.to_string()) };
    match cmd {
        Cmd::Stop | Cmd::Disconnect => Ok(()),
        // status report, jog cancel, feed hold; never ~ (cycle start resumes a paused job)
        Cmd::Realtime(b) => match b {
            b'?' | 0x85 | b'!' => Ok(()),
            _ => Err(NO_FIRE.to_string()),
        },
        // homing and jogging only: GRBL refuses M3/M4 in a jog, and no real-time characters
        // (a ~ anywhere in a line resumes a held job)
        Cmd::Line(l) => {
            let t = l.trim();
            let plain = t.bytes().all(|c| c.is_ascii_graphic() || c == b' ') && !t.contains(['~', '!', '?']);
            if plain && (t == "$H" || t.starts_with("$J=")) && !fires(t) {
                move_ok()
            } else {
                Err(NO_FIRE.to_string())
            }
        }
        // framing traces with the laser off (or the red dot): refuse it if any line could fire
        Cmd::Frame(lines) => {
            if lines.iter().any(|l| fires(l) || l.contains('~')) {
                Err(NO_FIRE.to_string())
            } else {
                move_ok()
            }
        }
        Cmd::FrameV2(..) | Cmd::Measure { .. } | Cmd::LookAt { .. } | Cmd::CameraSnap(..) | Cmd::RotaryTurn(..) => move_ok(),
        // jobs, the laser's own prompts (which can lead to a job starting), red-dot surveys
        _ => Err(NO_FIRE.to_string()),
    }
}

/// Could this G-code line turn the laser on? (M3 / M4, outside comments)
fn fires(line: &str) -> bool {
    let mut code = String::new();
    let mut depth = 0;
    for c in line.chars() {
        match c {
            ';' if depth == 0 => break,
            '(' => depth += 1,
            ')' => depth = (depth - 1).max(0),
            c if depth == 0 && !c.is_whitespace() => code.push(c.to_ascii_uppercase()),
            _ => {}
        }
    }
    let b = code.as_bytes();
    (0..b.len()).any(|i| {
        b[i] == b'M' && {
            let digits: String = code[i + 1..].chars().take_while(|c| c.is_ascii_digit()).collect();
            matches!(digits.trim_start_matches('0'), "3" | "4")
        }
    })
}

/// Counts an assistant tool call as running for as long as it lives.
struct Busy;
impl Busy {
    fn start() -> Busy {
        BUSY.fetch_add(1, Ordering::SeqCst);
        Busy
    }
}
impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.fetch_sub(1, Ordering::SeqCst);
    }
}

// ------------------------------------------------------------------ settings & token

/// The app data folder, as Tauri's `app_data_dir` (worked out here too, for `--mcp` without a window).
fn data_dir() -> Option<PathBuf> {
    let id = "com.stevemakeseverything.pilight";
    let base = if cfg!(target_os = "macos") {
        PathBuf::from(std::env::var_os("HOME")?).join("Library/Application Support")
    } else if cfg!(windows) {
        PathBuf::from(std::env::var_os("APPDATA")?)
    } else {
        std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).filter(|p| p.is_absolute()).or_else(|| Some(PathBuf::from(std::env::var_os("HOME")?).join(".local/share")))?
    };
    Some(base.join(id))
}

fn token_path() -> R<PathBuf> {
    Ok(data_dir().ok_or("Can't find LaserDog's settings folder")?.join("mcp-token"))
}

/// The secret every request must carry: made once, kept in the app data folder (owner-only).
fn load_or_make_token() -> R<String> {
    let path = token_path()?;
    if let Ok(t) = std::fs::read_to_string(&path) {
        let t = t.trim().to_string();
        if t.len() >= 32 {
            return Ok(t);
        }
    }
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|e| format!("No random numbers for the assistant token: {e}"))?;
    let t: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, &t).map_err(|e| format!("Can't save the assistant token: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(t)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpInfo {
    running: bool,
    port: u16,
    /// this program, for the clients' settings (`<exe> --mcp`)
    exe: String,
    error: Option<String>,
}

/// Preferences ▸ Assistant: switch the server on or off and set whether assistants may move the laser.
#[tauri::command]
pub fn mcp_config(app: AppHandle, enabled: bool, allow_motion: bool) -> McpInfo {
    let _ = APP.set(app);
    ALLOW_MOTION.store(allow_motion, Ordering::SeqCst);
    let exe = std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    let mut server = SERVER.lock().unwrap();
    let mut error = None;
    if !enabled {
        if let Some(stop) = server.take() {
            stop.store(true, Ordering::SeqCst);
        }
    } else if server.is_none() {
        match load_or_make_token().and_then(|t| {
            *TOKEN.lock().unwrap() = t;
            TcpListener::bind(("127.0.0.1", PORT)).map_err(|e| format!("Port {PORT} is in use ({e}). Is another LaserDog open?"))
        }) {
            Ok(listener) => {
                let stop = Arc::new(AtomicBool::new(false));
                let s = stop.clone();
                std::thread::spawn(move || serve(listener, s));
                *server = Some(stop);
            }
            Err(e) => error = Some(e),
        }
    }
    McpInfo { running: server.is_some(), port: PORT, exe, error }
}

/// The window's answer to a tool call (`mcp-call` event).
#[tauri::command]
pub fn mcp_reply(id: u64, result: Option<Value>, error: Option<String>) {
    if let Some(tx) = pending().lock().unwrap().remove(&id) {
        let _ = tx.send(match error {
            Some(e) => Err(e),
            None => Ok(result.unwrap_or(Value::Null)),
        });
    }
}

// ------------------------------------------------------------------ HTTP (Streamable HTTP, JSON answers)

fn serve(listener: TcpListener, stop: Arc<AtomicBool>) {
    let _ = listener.set_nonblocking(true);
    while !stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, _)) => {
                std::thread::spawn(move || {
                    let _ = handle_conn(stream);
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => std::thread::sleep(Duration::from_millis(200)),
        }
    }
}

fn respond(stream: &mut TcpStream, code: u16, reason: &str, body: &str, extra: &str) -> std::io::Result<()> {
    let ctype = if body.is_empty() { "" } else { "Content-Type: application/json\r\n" };
    write!(stream, "HTTP/1.1 {code} {reason}\r\n{ctype}{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())?;
    stream.flush()
}

fn handle_conn(mut stream: TcpStream) -> std::io::Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(30)))?;
    // headers
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
        if buf.len() > 64 * 1024 {
            return respond(&mut stream, 431, "Request Header Fields Too Large", "", "");
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut lines = head.lines();
    let request = lines.next().unwrap_or("");
    let mut parts = request.split_whitespace();
    let (method, path) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let headers: HashMap<String, String> = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string())).collect();

    if path.split('?').next() != Some("/mcp") {
        return respond(&mut stream, 404, "Not Found", "", "");
    }
    // web pages can't reach it (DNS rebinding): only local origins, or none (desktop clients)
    if let Some(o) = headers.get("origin") {
        let local = ["http://127.0.0.1", "http://localhost", "https://127.0.0.1", "https://localhost"].iter().any(|p| o == p || o.starts_with(&format!("{p}:")));
        if !local {
            return respond(&mut stream, 403, "Forbidden", "", "");
        }
    }
    let token = TOKEN.lock().unwrap().clone();
    let auth_ok = headers.get("authorization").and_then(|a| a.strip_prefix("Bearer ")).map(|t| !token.is_empty() && constant_eq(t.trim(), &token)).unwrap_or(false);
    if !auth_ok {
        return respond(&mut stream, 401, "Unauthorized", "", "WWW-Authenticate: Bearer\r\n");
    }
    if method != "POST" {
        return respond(&mut stream, 405, "Method Not Allowed", "", "Allow: POST\r\n");
    }
    let len: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    if len > 64 * 1024 * 1024 {
        return respond(&mut stream, 413, "Payload Too Large", "", "");
    }
    let mut body = buf[head_end + 4..].to_vec();
    while body.len() < len {
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(len);
    let msg: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            let err = json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": format!("Parse error: {e}")}});
            return respond(&mut stream, 400, "Bad Request", &err.to_string(), "");
        }
    };
    let answer = match msg {
        Value::Array(batch) => {
            let out: Vec<Value> = batch.into_iter().filter_map(handle_message).collect();
            (!out.is_empty()).then(|| Value::Array(out))
        }
        m => handle_message(m),
    };
    match answer {
        Some(a) => respond(&mut stream, 200, "OK", &a.to_string(), ""),
        None => respond(&mut stream, 202, "Accepted", "", ""),
    }
}

fn constant_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// ------------------------------------------------------------------ JSON-RPC

fn initialize_result(params: &Value) -> Value {
    let asked = params["protocolVersion"].as_str().unwrap_or("");
    let version = if PROTOCOLS.contains(&asked) { asked } else { PROTOCOLS[0] };
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": { "name": "LaserDog", "title": "LaserDog laser app", "version": env!("CARGO_PKG_VERSION") },
        "instructions": INSTRUCTIONS,
    })
}

fn tools_list() -> Value {
    let tools: Value = serde_json::from_str(TOOLS).unwrap_or(json!([]));
    json!({ "tools": tools })
}

/// One JSON-RPC message → its answer (None for notifications and the client's own answers).
fn handle_message(m: Value) -> Option<Value> {
    let id = m.get("id").cloned();
    let method = m["method"].as_str()?.to_string();
    let id = id?; // a notification: nothing to answer
    let params = m.get("params").cloned().unwrap_or(json!({}));
    let result: Result<Value, (i64, String)> = match method.as_str() {
        "initialize" => Ok(initialize_result(&params)),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(tools_list()),
        "tools/call" => Ok(call_tool(params)),
        "resources/list" => Ok(json!({ "resources": [] })),
        "prompts/list" => Ok(json!({ "prompts": [] })),
        _ => Err((-32601, format!("LaserDog doesn't know {method}"))),
    };
    Some(match result {
        Ok(r) => json!({"jsonrpc": "2.0", "id": id, "result": r}),
        Err((code, message)) => json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}}),
    })
}

/// Carry out a tool in the window; failures come back as a tool error the assistant can read.
fn call_tool(params: Value) -> Value {
    let _busy = Busy::start();
    match ask_window(params) {
        Ok(v) if v.get("content").is_some() => v,
        Ok(v) => json!({ "content": [{ "type": "text", "text": v.to_string() }] }),
        Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
    }
}

fn ask_window(params: Value) -> R<Value> {
    let app = APP.get().ok_or("LaserDog isn't ready yet")?;
    let id = NEXT.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = channel();
    pending().lock().unwrap().insert(id, tx);
    if let Err(e) = app.emit_to("main", "mcp-call", json!({ "id": id, "params": params })) {
        pending().lock().unwrap().remove(&id);
        return Err(format!("LaserDog's window didn't take the request: {e}"));
    }
    match rx.recv_timeout(Duration::from_secs(180)) {
        Ok(r) => r,
        Err(_) => {
            pending().lock().unwrap().remove(&id);
            Err("LaserDog didn't answer in time (is a dialog open in it?).".to_string())
        }
    }
}

// ------------------------------------------------------------------ `pilight --mcp` (stdio)

/// Claude Desktop / Claude Code start `pilight --mcp` and talk JSON-RPC over stdin / stdout;
/// this passes each message to the running PiLight. Setting up and listing tools work even
/// while PiLight is closed, so the client connects; tools then ask for PiLight to be opened.
pub fn stdio_bridge() -> i32 {
    let stdin = std::io::stdin();
    let mut out = std::io::stdout();
    let url = format!("http://127.0.0.1:{PORT}/mcp");
    let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(3)).timeout_read(Duration::from_secs(200)).build();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(line) else {
            let _ = writeln!(out, "{}", json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": "Parse error"}}));
            let _ = out.flush();
            continue;
        };
        let method = msg["method"].as_str().unwrap_or("").to_string();
        let id = msg.get("id").cloned();
        // answered here, so the client connects whether or not PiLight is open
        if matches!(method.as_str(), "initialize" | "ping" | "tools/list" | "resources/list" | "prompts/list") {
            if let Some(a) = handle_message(msg) {
                let _ = writeln!(out, "{a}");
                let _ = out.flush();
            }
            continue;
        }
        let Some(id) = id else { continue }; // notifications: nothing to pass on
        let token = token_path().ok().and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
        let sent = agent
            .post(&url)
            .set("Authorization", &format!("Bearer {}", token.trim()))
            .set("Content-Type", "application/json")
            .set("Accept", "application/json, text/event-stream")
            .send_string(line);
        let answer = match sent {
            Ok(r) => r.into_string().ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()),
            Err(_) => None,
        };
        let answer = answer.unwrap_or_else(|| {
            let text = "LaserDog isn't open, or assistants are switched off in it (LaserDog ▸ Preferences ▸ Assistant). Ask the user to open LaserDog and switch them on, then try again.";
            if method == "tools/call" {
                json!({"jsonrpc": "2.0", "id": id, "result": {"content": [{"type": "text", "text": text}], "isError": true}})
            } else {
                json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32000, "message": text}})
            }
        });
        let _ = writeln!(out, "{answer}");
        let _ = out.flush();
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fire_codes() {
        assert!(fires("M3 S1000"));
        assert!(fires("g1x10 m4s200"));
        assert!(fires("M03"));
        assert!(!fires("M5"));
        assert!(!fires("M30"));
        assert!(!fires("G1 X10 ; M3 later"));
        assert!(!fires("G0 X1 (M3 in a comment)"));
        assert!(!fires("$J=G91 G21 X10 F3000"));
    }

    #[test]
    fn guard_while_busy() {
        let _b = Busy::start();
        ALLOW_MOTION.store(false, Ordering::SeqCst);
        assert!(guard(&Cmd::Job(vec!["G1 X1".into()])).is_err());
        assert!(guard(&Cmd::Line("$H".into())).is_err());
        assert!(guard(&Cmd::Stop).is_ok());
        ALLOW_MOTION.store(true, Ordering::SeqCst);
        assert!(guard(&Cmd::Line("$H".into())).is_ok());
        assert!(guard(&Cmd::Line("$J=G91 G21 X10 F3000".into())).is_ok());
        assert!(guard(&Cmd::Line("$J=G91 X10 ~".into())).is_err());
        assert!(guard(&Cmd::Line("M3 S100".into())).is_err());
        assert!(guard(&Cmd::Line("G1 X10 F100".into())).is_err());
        assert!(guard(&Cmd::Realtime(b'~')).is_err());
        assert!(guard(&Cmd::Realtime(b'?')).is_ok());
        assert!(guard(&Cmd::Frame(vec!["G90".into(), "M5".into(), "G1 X10 F3000".into()])).is_ok());
        assert!(guard(&Cmd::Frame(vec!["M4 S10".into(), "G1 X10".into()])).is_err());
        assert!(guard(&Cmd::PromptOk).is_err());
        ALLOW_MOTION.store(false, Ordering::SeqCst);
    }

    #[test]
    fn tool_list_parses() {
        let t = tools_list();
        assert!(t["tools"].as_array().map(|a| a.len() > 20).unwrap_or(false));
    }
}
