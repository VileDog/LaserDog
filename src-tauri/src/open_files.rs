//! Project files opened from outside: double-clicked, dropped on PiLight's icon or given on the command line.
//! The Mac hands them over as an event, at the start or while PiLight runs. Windows starts PiLight with the path; if it's
//! already running, the single-instance plugin (main.rs) passes the path on and the second copy ends.
//! They wait here until the page has brought last time's tabs back, then it takes them (`take_open_files`).
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager};

static WAITING: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The project files among a command line's words (the program's own name already left out).
fn projects<I: IntoIterator<Item = String>>(args: I, cwd: &Path) -> Vec<PathBuf> {
    args.into_iter()
        .filter(|a| !a.starts_with('-'))
        .map(|a| cwd.join(a)) // a full path stays as it is
        .filter(|p| {
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
            ["lzdg", "pilight", "smeb", "lbrn2", "lbrn"].contains(&ext.as_str())
        })
        .collect()
}

/// Files for the page to open, and PiLight's window brought to the front.
#[cfg_attr(target_os = "linux", allow(dead_code))]
pub fn add(app: &tauri::AppHandle, files: Vec<PathBuf>) {
    if !files.is_empty() {
        WAITING.lock().unwrap().extend(files.iter().map(|p| p.to_string_lossy().into_owned()));
        let _ = app.emit_to("main", "open-files", ());
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// What PiLight was started with (not on the Mac, which sends an event instead).
pub fn from_start() {
    let cwd = std::env::current_dir().unwrap_or_default();
    let files = projects(std::env::args().skip(1), &cwd);
    WAITING.lock().unwrap().extend(files.iter().map(|p| p.to_string_lossy().into_owned()));
}

/// PiLight was started again while running: its files, for this one.
#[cfg(target_os = "windows")]
pub fn from_second(app: &tauri::AppHandle, args: Vec<String>, cwd: String) {
    add(app, projects(args.into_iter().skip(1), Path::new(&cwd)));
}

/// The page takes the files waiting, each once.
#[tauri::command]
pub fn take_open_files() -> Vec<String> {
    std::mem::take(&mut *WAITING.lock().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_projects_on_a_command_line() {
        let args = ["--flag.pilight", "/a/My sign.pilight", "b.LBRN2", "c.LZDG", "/a/photo.png", "word"].map(String::from);
        assert_eq!(projects(args, Path::new("/home")), [PathBuf::from("/a/My sign.pilight"), PathBuf::from("/home/b.LBRN2"), PathBuf::from("/home/c.LZDG")]);
    }
}
