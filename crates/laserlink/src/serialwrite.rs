//! Writing to a laser's serial port without giving up when the port is only busy.

use std::io::{self, ErrorKind, Write};
use std::time::{Duration, Instant};

/// How long a port may take nothing at all before the laser counts as gone.
pub const PATIENCE: Duration = Duration::from_secs(5);

/// Write all of `b`, waiting while the port is busy. Laser ports have a timeout of a few milliseconds, so that
/// reading never holds PiLight up, and it counts for writing too: a full buffer ends a write early (Windows: 0 bytes
/// written; macOS and Linux can say TimedOut). `write_all` takes that as a failure, which ended jobs on Windows
/// (issues 101 and 102).
pub fn write_patiently(port: &mut (impl Write + ?Sized), b: &[u8], patience: Duration) -> io::Result<()> {
    let mut rest = b;
    let mut moved = Instant::now();
    while !rest.is_empty() {
        match port.write(rest) {
            Ok(n) if n > 0 => {
                rest = &rest[n..];
                moved = Instant::now();
                continue;
            }
            Ok(_) => {}
            Err(e) if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock | ErrorKind::Interrupted) => {}
            Err(e) => return Err(e),
        }
        if moved.elapsed() >= patience {
            return Err(io::Error::new(ErrorKind::TimedOut, format!("the laser took no data for {} seconds", patience.as_secs())));
        }
        // the port's own timeout has usually waited already; never spin if it didn't
        std::thread::sleep(Duration::from_millis(1));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A port that's busy for its first `busy` writes, then takes up to 3 bytes at a time.
    struct Busy {
        busy: usize,
        windows: bool,
        got: Vec<u8>,
    }
    impl Write for Busy {
        fn write(&mut self, b: &[u8]) -> io::Result<usize> {
            if self.busy > 0 {
                self.busy -= 1;
                return if self.windows { Ok(0) } else { Err(ErrorKind::TimedOut.into()) };
            }
            let n = b.len().min(3);
            self.got.extend_from_slice(&b[..n]);
            self.busy = 2;
            Ok(n)
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_busy_port_gets_every_byte_once() {
        for windows in [true, false] {
            let mut p = Busy { busy: 10, windows, got: vec![] };
            write_patiently(&mut p, b"G1X190Y191.8S100\n", PATIENCE).unwrap();
            assert_eq!(p.got, b"G1X190Y191.8S100\n");
        }
    }

    #[test]
    fn a_port_that_never_takes_anything_is_given_up_on() {
        let mut p = Busy { busy: usize::MAX, windows: true, got: vec![] };
        let e = write_patiently(&mut p, b"G0X1\n", Duration::from_millis(30)).unwrap_err();
        assert_eq!(e.kind(), ErrorKind::TimedOut);
    }

    #[test]
    fn an_unplugged_port_fails_at_once() {
        struct Gone;
        impl Write for Gone {
            fn write(&mut self, _: &[u8]) -> io::Result<usize> {
                Err(ErrorKind::BrokenPipe.into())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        assert_eq!(write_patiently(&mut Gone, b"?", PATIENCE).unwrap_err().kind(), ErrorKind::BrokenPipe);
    }
}
