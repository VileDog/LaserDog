//! The USB connection to a BSL galvo card (ComMarker COX): bulk endpoints 0x02 → 0x84 for commands
//! and job data, 0x06 → 0x88 for status (our recording, `captures/COX-PROTOCOL-NOTES.md`). Packets
//! are built in `pilight_core::bsl`. Every transfer has a timeout, so a card that stops answering
//! can't hang PiLight.
//!
//! macOS and Linux need no driver for the card's vendor interface; nusb talks to it. On Windows nusb needs
//! the WinUSB driver, but LightBurn and the manufacturers' apps put Cypress's CyUSB3 driver on the card, so there
//! PiLight talks to that driver instead (`cyusb3.rs`) and the card stays as those apps need it.

use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll, Waker};
use std::time::{Duration, Instant};

use nusb::transfer::RequestBuffer;

const EP_CMD_OUT: u8 = 0x02;
const EP_CMD_IN: u8 = 0x84;
const EP_STATUS_OUT: u8 = 0x06;
const EP_STATUS_IN: u8 = 0x88;

/// Why a transfer failed.
pub(crate) enum PipeErr {
    /// nothing came back in time (the transfer was cancelled)
    Timeout,
    Failed(String),
}

/// The card's USB pipes: bulk transfers on an endpoint, each with a timeout.
pub(crate) trait Pipe: Send {
    fn bulk_out(&self, ep: u8, data: &[u8], timeout: Duration) -> Result<(), PipeErr>;
    /// At most `max` bytes.
    fn bulk_in(&self, ep: u8, max: usize, timeout: Duration) -> Result<Vec<u8>, PipeErr>;
}

/// nusb: macOS, Linux, and Windows when the card has the WinUSB driver.
struct NusbPipe(nusb::Interface);

impl Pipe for NusbPipe {
    fn bulk_out(&self, ep: u8, data: &[u8], timeout: Duration) -> Result<(), PipeErr> {
        wait(self.0.bulk_out(ep, data.to_vec()), timeout)
            .ok_or(PipeErr::Timeout)?
            .into_result()
            .map(|_| ())
            .map_err(|e| PipeErr::Failed(e.to_string()))
    }
    fn bulk_in(&self, ep: u8, max: usize, timeout: Duration) -> Result<Vec<u8>, PipeErr> {
        wait(self.0.bulk_in(ep, RequestBuffer::new(max)), timeout)
            .ok_or(PipeErr::Timeout)?
            .into_result()
            .map_err(|e| PipeErr::Failed(e.to_string()))
    }
}

/// Which way to reach the card, from the driver Windows has on it (nusb's `DeviceInfo::driver`; None elsewhere).
#[derive(Debug, PartialEq)]
enum Way {
    Nusb,
    /// Cypress's CyUSB3 driver (Windows only)
    CyUsb3,
}

fn way_for(driver: Option<&str>) -> Way {
    match driver {
        Some(d) if d.to_ascii_lowercase().starts_with("cyusb") => Way::CyUsb3,
        _ => Way::Nusb,
    }
}

const TIMEOUT: Duration = Duration::from_secs(2);

pub struct BslLink {
    pipe: Box<dyn Pipe>,
    /// every packet sent and received, for the connection log
    pub trace: bool,
}

/// Wait for a transfer, at most `d`; dropping it on timeout cancels it.
fn wait<F: Future + Unpin>(mut f: F, d: Duration) -> Option<F::Output> {
    let mut cx = Context::from_waker(Waker::noop());
    let end = Instant::now() + d;
    loop {
        if let Poll::Ready(v) = Pin::new(&mut f).poll(&mut cx) {
            return Some(v);
        }
        if Instant::now() > end {
            return None;
        }
        std::thread::sleep(Duration::from_micros(200));
    }
}

impl BslLink {
    /// Open the first BSL card plugged in.
    pub fn open() -> Result<BslLink, String> {
        let info = nusb::list_devices()
            .map_err(|e| format!("Couldn't list USB devices: {e}"))?
            .find(|d| crate::usbscan::identify(d.vendor_id(), d.product_id(), d.product_string().unwrap_or("")).map(|c| c.0) == Some("bsl"))
            .ok_or("LaserDog can't see the BSL galvo card on USB. Is the laser switched on and plugged in to this computer?")?;
        #[cfg(target_os = "windows")]
        let driver = info.driver();
        #[cfg(not(target_os = "windows"))]
        let driver: Option<&str> = None;
        if way_for(driver) == Way::CyUsb3 {
            #[cfg(target_os = "windows")]
            {
                let pipe = crate::cyusb3::CyUsb3Pipe::open(info.instance_id()).map_err(|e| {
                    format!("Couldn't open the laser's USB card through its Cypress driver ({}): {e}. Is LightBurn or the laser's own app still connected to it?", driver.unwrap_or("?"))
                })?;
                crate::connlog::line("·", "BSL card: through the Cypress CyUSB3 driver");
                return Ok(BslLink { pipe: Box::new(pipe), trace: true });
            }
        }
        let dev = info.open().map_err(|e| claim_failed(&e.to_string(), "Couldn't open"))?;
        let iface = dev
            .detach_and_claim_interface(0)
            .or_else(|_| dev.claim_interface(0))
            .map_err(|e| claim_failed(&e.to_string(), "Couldn't use"))?;
        Ok(BslLink { pipe: Box::new(NusbPipe(iface)), trace: true })
    }

    /// A stand-in card (tests).
    #[cfg(test)]
    pub(crate) fn on(pipe: Box<dyn Pipe>) -> BslLink {
        BslLink { pipe, trace: false }
    }

    fn out(&self, ep: u8, p: &[u8]) -> Result<(), String> {
        if self.trace {
            crate::connlog::line("→", &format!("[{}] {}", if ep == EP_CMD_OUT { "cmd" } else { "status" }, short_hex(p)));
        }
        self.pipe.bulk_out(ep, p, TIMEOUT).map_err(|e| match e {
            PipeErr::Timeout => "the laser didn't take the data (timed out)".to_string(),
            PipeErr::Failed(e) => format!("USB send failed: {e}"),
        })
    }

    fn input(&self, ep: u8) -> Result<Vec<u8>, String> {
        let r = self.pipe.bulk_in(ep, 512, TIMEOUT).map_err(|e| match e {
            PipeErr::Timeout => "the laser didn't answer (timed out)".to_string(),
            PipeErr::Failed(e) => format!("USB read failed: {e}"),
        })?;
        if self.trace {
            crate::connlog::line("←", &format!("[{}] {}", if ep == EP_CMD_IN { "cmd" } else { "status" }, short_hex(&r)));
        }
        Ok(r)
    }

    /// Send a command / job packet and read the card's answer (`fa 01` = taken).
    pub fn command(&self, p: &[u8]) -> Result<Vec<u8>, String> {
        self.out(EP_CMD_OUT, p)?;
        let r = self.input(EP_CMD_IN)?;
        if r.len() >= 8 && r[4] == p[4] && r[6..8] != [0xfa, 0x01] {
            return Err(format!("the laser refused a packet ({})", short_hex(&r)));
        }
        Ok(r)
    }

    /// Send a status-channel packet and read the reply.
    pub fn status(&self, p: &[u8]) -> Result<Vec<u8>, String> {
        self.out(EP_STATUS_OUT, p)?;
        self.input(EP_STATUS_IN)
    }

    /// Poll the status without filling the log (it's asked ~10×/s).
    pub fn poll(&mut self) -> Result<Option<pilight_core::bsl::Status>, String> {
        let t = std::mem::replace(&mut self.trace, false);
        let r = self.status(&pilight_core::bsl::status_poll());
        self.trace = t;
        Ok(pilight_core::bsl::parse_status(&r?))
    }
}

/// What to say when nusb can't open or claim the card. On Windows a driver other than WinUSB and Cypress's CyUSB3
/// (`Device driver is "…", not WinUSB`) can't be helped by closing other apps, so it's named instead.
fn claim_failed(e: &str, what: &str) -> String {
    if e.contains("not WinUSB") {
        let driver = e.split('"').nth(1).unwrap_or("another");
        return format!(
            "This laser's USB card uses the {driver} driver. On Windows LaserDog can reach a BSL card through the WinUSB driver or Cypress's CyUSB3 driver (the one the manufacturer's software and LightBurn install), but not through this one, so it can't connect to this laser here yet."
        );
    }
    format!("{what} the laser's USB card: {e}. Close the manufacturer's software or LightBurn and try again.")
}

fn short_hex(p: &[u8]) -> String {
    let n = p.len().min(48);
    let mut s: String = p[..n].iter().map(|b| format!("{b:02x} ")).collect();
    if p.len() > n {
        s.push_str(&format!("… ({} bytes)", p.len()));
    }
    s.trim_end().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cypress_driver_goes_through_cyusb3() {
        assert_eq!(way_for(Some("CYUSB3")), Way::CyUsb3);
        assert_eq!(way_for(Some("cyusb3")), Way::CyUsb3);
        assert_eq!(way_for(Some("WinUSB")), Way::Nusb);
        assert_eq!(way_for(None), Way::Nusb);
    }

    #[test]
    fn a_driver_it_cant_use_is_named() {
        let m = claim_failed(r#"Device driver is "libusbK", not WinUSB"#, "Couldn't use");
        assert!(m.contains("libusbK driver") && !m.contains("try again"), "{m}");
        let m = claim_failed("Access denied", "Couldn't use");
        assert!(m.starts_with("Couldn't use the laser's USB card: Access denied") && m.contains("try again"), "{m}");
    }
}
