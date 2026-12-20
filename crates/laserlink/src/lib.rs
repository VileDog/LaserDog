//! Finding lasers on USB and the network, and recording another app (LightBurn, xTool Studio…) talking to one.
//! Shared by PiLight and PiLight Recorder.

pub mod net;
pub mod pcap;
pub mod probe;
pub mod readable;
pub mod recorder;
pub mod redact;
pub mod serialports;
pub mod serialwrite;
pub mod usbscan;

/// The operating system and its version, for bug reports ("macOS 26.2", "Windows 11 (10.0.26100)", "Ubuntu 24.04 LTS").
pub fn os_version() -> String {
    let out = |cmd: &str, args: &[&str]| {
        let mut c = std::process::Command::new(cmd);
        // no console window flashing up from an app that has none
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000);
        c.args(args).output().ok().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default()
    };
    if cfg!(target_os = "macos") {
        format!("macOS {}", out("sw_vers", &["-productVersion"]))
    } else if cfg!(target_os = "windows") {
        // "Microsoft Windows [Version 10.0.26100.1234]"; build 22000 and up is Windows 11
        let v = out("cmd", &["/c", "ver"]);
        let num = v.rsplit(' ').next().unwrap_or("").trim_end_matches(']').to_string();
        let build: u32 = num.split('.').nth(2).and_then(|b| b.parse().ok()).unwrap_or(0);
        format!("Windows {} ({num})", if build >= 22000 { "11" } else { "10" })
    } else {
        std::fs::read_to_string("/etc/os-release").ok()
            .and_then(|t| t.lines().find_map(|l| l.strip_prefix("PRETTY_NAME=").map(|v| v.trim_matches('"').to_string())))
            .unwrap_or_else(|| "Linux".into())
    }
}
