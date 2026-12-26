//! Find my Laser: ask a newer xTool which model it is. These lasers only say once PiLight is allowed in
//! (`/v1/device/machineInfo`, the F2 Ultra's request set: F-series and P-series), so this pairs first: at once
//! with a saved pairing, else the laser asks its user (its button or its screen). The pairing is kept under the
//! laser's address, where the first connection finds it, so the button is pressed only once. Nothing moves or fires.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::AppHandle;

/// Set by "Pick it myself" while the laser waits for its button.
pub static CANCEL: AtomicBool = AtomicBool::new(false);

/// What the laser said it is. Empty `machine_type` when it doesn't answer `machineInfo` (the X1's request set).
#[derive(serde::Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Identified {
    /// e.g. "P3", "P2S", "GS004" (F2 Ultra), "GS009" (F2 Ultra UV)
    pub machine_type: String,
    /// e.g. "xTool-P3"
    pub device_name: String,
    /// e.g. ["CO2"], ["UV"]
    pub laser_type: Vec<String>,
    /// watts, one per laser type
    pub laser_power: Vec<f64>,
}

/// Pair with the xTool at `address` (an IP, or "usb") and read what it is.
pub fn identify(app: &AppHandle, address: &str) -> Result<Identified, String> {
    CANCEL.store(false, Ordering::SeqCst);
    let host = if crate::linktest::is_usb(address) { crate::linktest::find_xtool_usb()? } else { address.trim().to_string() };
    let mut c = xtool::v2::XtoolV2::connect(&host).map_err(|e| format!("Could not reach the laser at {host}: {e}"))?;
    let saved = crate::session::load_pairing(app, &host, &host);
    let token = c
        .pair(&saved, Duration::from_secs(120), |_| {}, || CANCEL.load(Ordering::SeqCst))
        .map_err(|e| if CANCEL.load(Ordering::SeqCst) { "canceled".to_string() } else { format!("The laser didn't let LaserDog in: {e}") })?;
    if !token.is_empty() {
        crate::session::save_pairing(app, &host, &token);
    }
    let Ok(v) = c.request("GET", "/v1/device/machineInfo", serde_json::json!({})) else { return Ok(Identified::default()) };
    Ok(parse(&v))
}

fn parse(v: &serde_json::Value) -> Identified {
    if v.get("code").and_then(|c| c.as_i64()) != Some(0) {
        return Identified::default();
    }
    let d = v.get("data").cloned().unwrap_or_default();
    let s = |k: &str| d.get(k).and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    let list = |k: &str| d.get(k).and_then(|x| x.as_array()).cloned().unwrap_or_default();
    Identified {
        machine_type: s("machineType"),
        device_name: s("deviceName"),
        laser_type: list("laserType").iter().filter_map(|x| x.as_str().map(str::to_string)).collect(),
        laser_power: list("laserPower").iter().filter_map(|x| x.as_f64()).collect(),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_machine_info() {
        // as the user's P3 answered (2026-12-02), private fields left out
        let v = serde_json::json!({"code": 0, "data": {"machineType": "P3", "deviceName": "xTool-P3", "laserType": ["CO2"], "laserPower": [80], "capability": ["gcodePause"]}});
        let i = super::parse(&v);
        assert_eq!((i.machine_type.as_str(), i.device_name.as_str()), ("P3", "xTool-P3"));
        assert_eq!(i.laser_type, vec!["CO2"]);
        assert_eq!(i.laser_power, vec![80.0]);
        assert!(super::parse(&serde_json::json!({"code": 404})).machine_type.is_empty());
    }
}
