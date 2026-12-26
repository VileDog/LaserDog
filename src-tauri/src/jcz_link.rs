//! The USB connection to a JCZ galvo card (BJJCZ "USBLMCV4", 9588:9899; the ComMarker Omni 1): bulk
//! OUT 0x02 carries 12-byte commands and 3072-byte lists, IN 0x88 answers each command with 8 bytes
//! (lists get no answer). From our recording, `captures/OMNI1-PROTOCOL-NOTES.md`; messages are built
//! in `pilight_core::jcz`. Every transfer has a timeout, so a card that stops answering can't hang
//! PiLight. macOS needs no driver; on Windows nusb needs WinUSB (the manufacturer's driver is another one;
//! not tried there).

use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll, Waker};
use std::time::{Duration, Instant};

use nusb::transfer::RequestBuffer;
use pilight_core::jcz;

const EP_OUT: u8 = 0x02;
const EP_IN: u8 = 0x88;

pub struct JczLink {
    iface: nusb::Interface,
    /// commands in the connection log (status polls never are)
    pub trace: bool,
}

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
        std::thread::sleep(Duration::from_micros(100));
    }
}

/// Why the card couldn't be claimed, in words for the user. On Windows the usual reason is that the card uses the
/// driver EZCAD and LightBurn install, not WinUSB (a tester's Windows log, 2026-12-17): closing them doesn't help then.
fn claim_failed(e: &str) -> String {
    if e.contains("not WinUSB") {
        let driver = e.split('"').nth(1).unwrap_or("another one");
        return format!(
            "This laser's USB card uses the {driver} driver, the one EZCAD and LightBurn install. On Windows LaserDog can only reach the card through the WinUSB driver, so it can't connect to this laser here yet."
        );
    }
    format!("Couldn't use the laser's USB card: {e}. Close EZCAD or LightBurn and try again.")
}

impl JczLink {
    /// Open the first JCZ card plugged in.
    pub fn open() -> Result<JczLink, String> {
        let info = nusb::list_devices()
            .map_err(|e| format!("Couldn't list USB devices: {e}"))?
            .find(|d| crate::usbscan::identify(d.vendor_id(), d.product_id(), d.product_string().unwrap_or("")).map(|c| c.0) == Some("bjjcz"))
            .ok_or("LaserDog can't see the laser's JCZ galvo card on USB. Is the laser switched on and plugged in to this computer?")?;
        let dev = info.open().map_err(|e| format!("Couldn't open the laser's USB card: {e}. Is EZCAD or LightBurn still connected to it?"))?;
        let iface = dev
            .detach_and_claim_interface(0)
            .or_else(|_| dev.claim_interface(0))
            .map_err(|e| claim_failed(&e.to_string()))?;
        Ok(JczLink { iface, trace: true })
    }

    fn out(&self, p: &[u8]) -> Result<(), String> {
        wait(self.iface.bulk_out(EP_OUT, p.to_vec()), Duration::from_secs(2))
            .ok_or("the laser didn't take the data (timed out)")?
            .into_result()
            .map(|_| ())
            .map_err(|e| format!("USB send failed: {e}"))
    }

    /// Send a command and read its 8-byte answer.
    pub fn command(&self, c: &[u8; 12]) -> Result<Vec<u8>, String> {
        self.out(c)?;
        let r = wait(self.iface.bulk_in(EP_IN, RequestBuffer::new(512)), Duration::from_secs(2))
            .ok_or("the laser didn't answer (timed out)")?
            .into_result()
            .map_err(|e| format!("USB read failed: {e}"))?;
        if self.trace {
            crate::connlog::line("→", &hex(c));
            crate::connlog::line("←", &hex(&r));
        }
        Ok(r)
    }

    /// Send a 3072-byte list (no answer comes back).
    pub fn list(&self, b: &[u8]) -> Result<(), String> {
        if self.trace {
            crate::connlog::line("→", &format!("[list] {} … ({} bytes)", hex(&b[..b.len().min(36)]), b.len()));
        }
        self.out(b)
    }

    /// The status word, quietly (it's asked every few ms).
    pub fn status(&mut self) -> Result<u16, String> {
        let t = std::mem::replace(&mut self.trace, false);
        let r = self.command(&jcz::c0(jcz::OP_STATUS));
        self.trace = t;
        jcz::status(&r?).ok_or_else(|| "the laser sent a short answer".to_string())
    }

    /// Wait until the card can take another list (status bit 0x20), at most `max`.
    pub fn wait_ready(&mut self, max: Duration) -> Result<(), String> {
        let end = Instant::now() + max;
        loop {
            if self.status()? & jcz::ST_READY != 0 {
                return Ok(());
            }
            if Instant::now() > end {
                return Err("the laser didn't get ready for more (timed out)".into());
            }
            std::thread::sleep(Duration::from_millis(2));
        }
    }
}

fn hex(p: &[u8]) -> String {
    p.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod claim_tests {
    use super::claim_failed;

    #[test]
    fn a_driver_other_than_winusb_is_named() {
        let m = claim_failed(r#"Device driver is "lmcv2u", not WinUSB"#);
        assert!(m.contains("uses the lmcv2u driver") && !m.contains("Close EZCAD"), "{m}");
        let m = claim_failed("Access denied");
        assert!(m.contains("Close EZCAD or LightBurn"), "{m}");
    }
}
