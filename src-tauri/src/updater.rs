//! Check LaserDog's public GitHub releases and install only on request.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

type R<T> = Result<T, String>;

const REPO: &str = "VileDog/LaserDog";

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(10)).timeout_read(Duration::from_secs(60)).build()
}

fn github(url: &str, accept: &str) -> R<ureq::Response> {
    agent()
        .get(url)
        .set("Accept", accept)
        .set("User-Agent", "LaserDog-updater")
        .set("X-GitHub-Api-Version", "2022-11-28")
        .call()
        .map_err(|e| match e {
            ureq::Error::Status(403 | 429, _) => "GitHub is limiting requests from this network right now. Try again in an hour.".to_string(),
            ureq::Error::Status(404, _) => "GitHub found no LaserDog release.".to_string(),
            ureq::Error::Status(c, _) => format!("GitHub answered {c}."),
            e => format!("Couldn't reach GitHub: {e}"),
        })
}

/// Accept both LaserDog-vX.Y.Z and the original vX.Y.Z release tags.
fn release_version(tag: &str) -> R<&str> {
    let v = tag.strip_prefix("LaserDog-").unwrap_or(tag);
    let version = v.strip_prefix('v').unwrap_or(v);
    let parts: Vec<_> = version.split('.').collect();
    if parts.len() != 3 || parts.iter().any(|n| n.parse::<u64>().is_err() || !n.bytes().all(|b| b.is_ascii_digit())) {
        return Err(format!("Invalid LaserDog version: {tag}"));
    }
    Ok(version)
}

fn semver(v: &str) -> (u64, u64, u64) {
    let mut parts = v.split('.').map(|s| s.parse().unwrap_or(0));
    (parts.next().unwrap_or(0), parts.next().unwrap_or(0), parts.next().unwrap_or(0))
}

fn installer_matches(name: &str, version: &str, os: &str, arch: &str) -> bool {
    let arch = match arch {
        "x86_64" => "x64",
        "x86" => "x86",
        "aarch64" => "arm64",
        _ => return false,
    };
    let stem = format!("LaserDog_{version}_{arch}");
    match os {
        "windows" => name == format!("{stem}-setup.exe") || name == format!("{stem}.msi"),
        "macos" => name == format!("{stem}.dmg") || (arch == "arm64" && name == format!("LaserDog_{version}_aarch64.dmg")),
        _ => false,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    current: String,
    latest: String,
    newer: bool,
    notes: String,
    page: String,
    /// the installer for this system, if the release has one
    asset_id: Option<u64>,
    asset_name: Option<String>,
    asset_size: u64,
}

fn latest_release() -> R<Value> {
    github(&format!("https://api.github.com/repos/{REPO}/releases/latest"), "application/vnd.github+json")?
        .into_json()
        .map_err(|e| format!("Couldn't read GitHub's answer: {e}"))
}

fn release_info(rel: &Value, current: String) -> R<UpdateInfo> {
    let tag = rel["tag_name"].as_str().unwrap_or_default();
    let latest = release_version(tag)?.to_owned();
    let asset = rel["assets"].as_array().and_then(|assets| assets.iter().find(|a| {
        installer_matches(a["name"].as_str().unwrap_or_default(), &latest, std::env::consts::OS, std::env::consts::ARCH)
    }));
    Ok(UpdateInfo {
        newer: semver(&latest) > semver(&current),
        current,
        latest,
        notes: rel["body"].as_str().unwrap_or("").to_string(),
        page: format!("https://github.com/{REPO}/releases/tag/{tag}"),
        asset_id: asset.and_then(|a| a["id"].as_u64()),
        asset_name: asset.and_then(|a| a["name"].as_str()).map(String::from),
        asset_size: asset.and_then(|a| a["size"].as_u64()).unwrap_or(0),
    })
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> R<UpdateInfo> {
    tauri::async_runtime::spawn_blocking(move || {
        #[allow(unused_mut)]
        let mut current = app.package_info().version.to_string();
        // debug builds can pretend to be older, to try the install: LASERDOG_UPDATE_AS=0.4.0
        #[cfg(debug_assertions)]
        if let Ok(v) = std::env::var("LASERDOG_UPDATE_AS") {
            current = v;
        }
        release_info(&latest_release()?, current)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Left in the app-data folder when the Mac app couldn't be replaced (holds where the new version is open).
const FAILED_MARKER: &str = "update-failed";

/// After a restart: did the last update fail to replace the app? Returns the folder the new version is open
/// in (empty if that's gone), once: the note is removed.
#[tauri::command]
pub fn update_failed(app: AppHandle) -> Option<String> {
    let f = app.path().app_data_dir().ok()?.join(FAILED_MARKER);
    let s = std::fs::read_to_string(&f).ok()?;
    let _ = std::fs::remove_file(&f);
    let mnt = s.trim().to_string();
    Some(if std::path::Path::new(&mnt).exists() { mnt } else { String::new() })
}

#[derive(Serialize, Clone)]
struct Progress {
    done: u64,
    total: u64,
}

/// Download the release's installer and hand over to it; LaserDog quits once it's under way.
#[tauri::command]
pub async fn update_install(app: AppHandle, asset_id: u64, name: String) -> R<()> {
    tauri::async_runtime::spawn_blocking(move || {
        // Re-check the current release before accepting a file name or asset ID from the UI.
        let info = release_info(&latest_release()?, app.package_info().version.to_string())?;
        if !info.newer || info.asset_id != Some(asset_id) || info.asset_name.as_deref() != Some(name.as_str()) {
            return Err("The LaserDog installer has changed. Check for updates again.".into());
        }
        let dir = std::env::temp_dir().join(format!("laserdog-update-{}", std::process::id()));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let file = dir.join(&name);
        // GitHub answers with a redirect to its file store
        let res = github(&format!("https://api.github.com/repos/{REPO}/releases/assets/{asset_id}"), "application/octet-stream")?;
        let total: u64 = res.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(0);
        let mut rd = res.into_reader();
        let mut out = std::fs::File::create(&file).map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; 256 * 1024];
        let (mut done, mut last) = (0u64, 0u64);
        loop {
            let n = rd.read(&mut buf).map_err(|e| format!("The download stopped: {e}"))?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            done += n as u64;
            if done - last > 512 * 1024 {
                last = done;
                let _ = app.emit("update-progress", Progress { done, total });
            }
        }
        drop(out);
        if total > 0 && done != total {
            return Err(format!("The download was cut short ({done} of {total} bytes)."));
        }
        let _ = app.emit("update-progress", Progress { done, total: total.max(done) });
        hand_over(&app, &file)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
fn hand_over(app: &AppHandle, dmg: &std::path::Path) -> R<()> {
    use std::process::Command;
    // the running app: …/LaserDog.app/Contents/MacOS/laserdog
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let bundle = exe.ancestors().nth(3).map(PathBuf::from).filter(|b| b.extension().is_some_and(|e| e == "app"));
    let bundle = bundle.ok_or("Only an installed LaserDog.app can update itself.")?;
    // open the DMG now, so a bad download is reported here rather than after LaserDog has quit
    let mnt = dmg.with_extension("mnt");
    let ok = Command::new("hdiutil")
        .args(["attach", "-nobrowse", "-noautoopen", "-mountpoint"])
        .arg(&mnt)
        .arg(dmg)
        .output()
        .map_err(|e| e.to_string())?;
    if !ok.status.success() {
        return Err(format!("Couldn't open the downloaded disk image: {}", String::from_utf8_lossy(&ok.stderr).trim()));
    }
    let new_app = std::fs::read_dir(&mnt)
        .ok()
        .and_then(|d| d.flatten().map(|e| e.path()).find(|p| p.file_name().is_some_and(|n| n == "LaserDog.app")));
    let Some(new_app) = new_app else {
        let _ = Command::new("hdiutil").args(["detach", "-quiet"]).arg(&mnt).status();
        return Err("The disk image has no LaserDog.app in it.".into());
    };
    // once LaserDog has quit: swap the app (putting the old one back if that fails), close the image, restart.
    // Every step goes to update.log. If macOS won't let the app be replaced (seen 2026-12-04: 0.6.0 came back
    // with no message; LaserDog isn't signed, so macOS's App Management may count the new copy as another app),
    // the new version stays open in a Finder window and LaserDog says, when it reopens, to drag it to Applications.
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let _ = std::fs::create_dir_all(&data);
    let log = data.join("update.log");
    let failed = data.join(FAILED_MARKER);
    let _ = std::fs::remove_file(&failed);
    let script = r#"
pid="$1"; new="$2"; app="$3"; mnt="$4"; dl="$5"; log="$6"; failed="$7"
exec >>"$log" 2>&1
echo "== $(date) replacing $app with $new"
while kill -0 "$pid" 2>/dev/null; do sleep 0.3; done
rm -rf "$app.old"
ok=""
if mv "$app" "$app.old"; then
  if ditto "$new" "$app"; then
    rm -rf "$app.old"; ok=1
  else
    echo "couldn't copy the new version in; putting the old one back"
    rm -rf "$app"; mv "$app.old" "$app"
  fi
else
  echo "couldn't move the old version aside"
fi
if [ -n "$ok" ]; then
  hdiutil detach -quiet "$mnt"
  rm -rf "$dl"
  xattr -dr com.apple.quarantine "$app" 2>/dev/null
  echo "done: $(defaults read "$app/Contents/Info.plist" CFBundleShortVersionString 2>/dev/null)"
else
  printf '%s\n' "$mnt" > "$failed"
  open "$mnt"
fi
open "$app"
"#;
    Command::new("/bin/sh")
        .arg("-c")
        .arg(script)
        .arg("laserdog-update")
        .arg(std::process::id().to_string())
        .arg(&new_app)
        .arg(&bundle)
        .arg(&mnt)
        // the download's own folder (laserdog-update-<pid> in the temp folder)
        .arg(dmg.parent().unwrap_or(&mnt))
        .arg(&log)
        .arg(&failed)
        .spawn()
        .map_err(|e| format!("Couldn't start the update: {e}"))?;
    app.exit(0);
    Ok(())
}

#[cfg(windows)]
fn hand_over(app: &AppHandle, setup: &std::path::Path) -> R<()> {
    // the installer replaces LaserDog and offers to start it again when it's done
    std::process::Command::new(setup).spawn().map_err(|e| format!("Couldn't start the installer: {e}"))?;
    app.exit(0);
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn hand_over(_app: &AppHandle, _file: &std::path::Path) -> R<()> {
    Err("LaserDog can't install updates on Linux yet.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn published_laserdog_metadata() {
        let rel = serde_json::json!({
            "tag_name": "LaserDog-v0.7.0",
            "assets": [
                {"id": 13, "name": "PiLight_0.7.0_x64-setup.exe"},
                {"id": 14, "name": "LaserDog_0.7.0_x64-setup.exe", "size": 8800000}
            ]
        });
        let info = release_info(&rel, "0.6.1".into()).unwrap();
        assert_eq!(info.latest, "0.7.0");
        assert!(info.newer);
        if cfg!(all(windows, target_arch = "x86_64")) {
            assert_eq!(info.asset_id, Some(14));
            assert_eq!(info.asset_name.as_deref(), Some("LaserDog_0.7.0_x64-setup.exe"));
        }
        assert!(!release_info(&rel, "0.7.0".into()).unwrap().newer);
        assert!(!release_info(&rel, "0.8.0".into()).unwrap().newer);
    }

    #[test]
    fn laserdog_release_tags() {
        for tag in ["LaserDog-v0.7.0", "v0.7.0", "0.7.0"] {
            assert_eq!(release_version(tag).unwrap(), "0.7.0");
        }
        for tag in ["PiLight-v1.2.0", "LaserDog-v0.8.0-beta", "invalid", ""] {
            assert!(release_version(tag).is_err());
        }
        let rel = serde_json::json!({"tag_name": "LaserDog-v0.10.0", "assets": []});
        let info = release_info(&rel, "0.9.9".to_string()).unwrap();
        assert!(info.newer && info.asset_id.is_none());
        assert_eq!(info.page, "https://github.com/VileDog/LaserDog/releases/tag/LaserDog-v0.10.0");
        assert!(!release_info(&rel, "0.10.0".to_string()).unwrap().newer);
        assert!(!release_info(&rel, "0.11.0".to_string()).unwrap().newer);
    }

    #[test]
    fn windows_installer_must_match_the_release_and_cpu() {
        let matches = |name| installer_matches(name, "0.7.0", "windows", "x86_64");
        assert!(matches("LaserDog_0.7.0_x64-setup.exe"));
        assert!(!matches("PiLight_0.7.0_x64-setup.exe"));
        assert!(!matches("LaserDog_0.6.0_x64-setup.exe"));
        assert!(!matches("LaserDog_0.7.0_arm64-setup.exe"));
        assert!(!matches("LaserDog_0.7.0_x64-setup.exe.zip"));
    }
}
