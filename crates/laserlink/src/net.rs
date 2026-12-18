//! Looking for lasers on this computer's networks.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

/// The address "usb": an xTool network model on its USB cable (it shows up as a network adapter).
pub const USB_ADDRESS: &str = "usb";

/// Find my Laser on the network: a laser PiLight found, with the connection it answered on.
#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NetLaser {
    /// IP address (GRBL: with :port when not 23)
    pub address: String,
    /// "xtool-v2", "xtool-wifi" or "tcp"
    pub conn_kind: String,
    /// what it said it is: an xTool D-series model name, GRBL firmware; empty for newer xTools (they say after pairing)
    pub model: String,
    /// true for an xTool on its USB cable (a network adapter, 172.25.N.1)
    pub usb: bool,
}

/// What a look round the network found.
#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NetScan {
    pub lasers: Vec<NetLaser>,
    /// the port Ruidas answer to is taken (LightBurn or RDWorks is open), so none could be found
    pub ruida_port_busy: bool,
}

/// The addresses to knock on: every other address on this computer's local IPv4 networks (at most the /24
/// around each of its own addresses, so a big office network isn't swept), plus 172.25.N.1 for an xTool on USB.
fn scan_targets() -> Vec<(std::net::Ipv4Addr, bool)> {
    let mut out: Vec<(std::net::Ipv4Addr, bool)> = Vec::new();
    for i in if_addrs::get_if_addrs().unwrap_or_default() {
        if i.is_loopback() {
            continue;
        }
        let if_addrs::IfAddr::V4(v4) = &i.addr else { continue };
        let me = v4.ip.octets();
        if me[0] == 169 && me[1] == 254 {
            continue; // no address from a router: nothing to find
        }
        if me[0] == 172 && me[1] == 25 {
            let a = std::net::Ipv4Addr::new(172, 25, me[2], 1);
            if !out.iter().any(|t| t.0 == a) && me[3] != 1 {
                out.push((a, true));
            }
            continue;
        }
        let mask = u32::from(v4.netmask).max(0xffff_ff00);
        let net = u32::from(v4.ip) & mask;
        for host in 1..(!mask) {
            let a = std::net::Ipv4Addr::from(net | host);
            if a != v4.ip && !out.iter().any(|t| t.0 == a) {
                out.push((a, false));
            }
        }
    }
    out
}

/// Look for lasers on this computer's networks. Read-only: TCP knocks on the ports PiLight's connections use,
/// then for what answered an xTool V2 ping, an xTool D model request or a GRBL `$I`. No pairing, nothing moves.
/// `aliencell` says what an Aliencell at an address calls itself; `ruida` which of the addresses are Ruidas, or that
/// it couldn't look (`NetScan::ruida_port_busy`).
pub fn scan(aliencell: &(dyn Fn(&str) -> Option<String> + Sync), ruida: &(dyn Fn(&[std::net::Ipv4Addr]) -> std::io::Result<Vec<(String, String)>> + Sync)) -> NetScan {
    use std::sync::{Arc, Mutex};
    let finds = pilight_core::plugin::network_finds();
    let ports: Vec<u16> = finds.iter().map(|f| f.port).collect();
    let jobs: Vec<(std::net::Ipv4Addr, bool, u16)> =
        scan_targets().into_iter().flat_map(|(a, usb)| ports.iter().map(move |&p| (a, usb, p))).collect();
    let jobs = Arc::new(Mutex::new(jobs));
    let open = Arc::new(Mutex::new(Vec::new()));
    let workers: Vec<_> = (0..128)
        .map(|_| {
            let (jobs, open) = (jobs.clone(), open.clone());
            std::thread::spawn(move || loop {
                let Some((a, usb, p)) = jobs.lock().unwrap().pop() else { break };
                let sa = std::net::SocketAddr::from((a, p));
                if TcpStream::connect_timeout(&sa, Duration::from_millis(700)).is_ok() {
                    open.lock().unwrap().push((a, usb, p));
                }
            })
        })
        .collect();
    for w in workers {
        let _ = w.join();
    }
    // Ruidas answer on UDP, so they're asked on their own
    let hosts: Vec<_> = scan_targets().into_iter().filter(|t| !t.1).map(|t| t.0).collect();
    std::thread::scope(|s| {
    let ruidas = s.spawn(|| ruida(&hosts));
    let mut open = open.lock().unwrap().clone();
    open.sort();
    // check each answer for what it is, in parallel
    let checks: Vec<_> = open
        .into_iter()
        .map(|(a, usb, p)| {
            s.spawn(move || -> Option<NetLaser> {
                let host = a.to_string();
                let f = pilight_core::plugin::network_finds().into_iter().find(|f| f.port == p)?;
                let model = check(&host, p, f.conn_kind, aliencell)?;
                // an xTool on its USB cable is reached by the "usb" address (its adapter's address can change)
                let address = if usb && f.conn_kind == "xtool-v2" { USB_ADDRESS.into() } else { host };
                Some(NetLaser { address, conn_kind: f.conn_kind.into(), model, usb })
            })
        })
        .collect();
    let mut out: Vec<NetLaser> = checks.into_iter().filter_map(|h| h.join().ok().flatten()).collect();
    // one entry per laser: an xTool answering on both of its connections is listed once, as the newer one
    out.sort_by(|a, b| a.address.cmp(&b.address).then(a.conn_kind.cmp(&b.conn_kind)));
    out.dedup_by(|b, a| a.address == b.address && a.conn_kind.starts_with("xtool") && b.conn_kind.starts_with("xtool"));
    // an Aliencell also answers GRBL's port (its "LightBurn Mode"): listed once, on its own connection
    let aliencells: Vec<String> = out.iter().filter(|l| l.conn_kind == "aliencell").map(|l| l.address.clone()).collect();
    out.retain(|l| l.conn_kind != "tcp" || !aliencells.contains(&l.address));
    let ruidas = ruidas.join().unwrap_or_else(|_| Ok(Vec::new()));
    let ruida_port_busy = ruidas.is_err();
    out.extend(ruidas.unwrap_or_default().into_iter().map(|(address, model)| NetLaser { address, conn_kind: "ruida".into(), model, usb: false }));
    NetScan { lasers: out, ruida_port_busy }
    })
}

/// Is what answered on `port` a laser on connection `conn_kind`? Its model (an xTool D-series name, GRBL firmware;
/// empty for newer xTools, which say after pairing). Read-only: a ping, a model request or GRBL's `$I`.
pub fn check(host: &str, port: u16, conn_kind: &str, aliencell: &(dyn Fn(&str) -> Option<String> + Sync)) -> Option<String> {
    match conn_kind {
        "xtool-v2" => {
            let mut c = xtool::v2::XtoolV2::connect(host).ok()?;
            c.ping().ok()?;
            Some(String::new())
        }
        "xtool-wifi" => {
            let c = xtool::XtoolD::new(host);
            c.ping().ok()?;
            Some(c.machine_type().unwrap_or_default())
        }
        "tcp" => grbl_firmware(reach(host, port).ok()?),
        "aliencell" => aliencell(host),
        _ => None,
    }
}

/// Ask a network GRBL board what it is (`$I`); its firmware line, or None if it didn't say it's GRBL.
pub fn grbl_firmware(mut sock: TcpStream) -> Option<String> {
    // ask what it is; GRBL boards over the network (grblHAL, FluidNC) answer $I
    sock.set_read_timeout(Some(Duration::from_millis(100))).ok();
    let _ = sock.write_all(b"\r\n$I\r\n");
    let mut text = Vec::new();
    let mut buf = [0u8; 512];
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(1500) {
        if let Ok(n) = sock.read(&mut buf) {
            if n == 0 {
                break;
            }
            text.extend_from_slice(&buf[..n]);
        }
    }
    let s = String::from_utf8_lossy(&text);
    s.lines()
        .map(str::trim)
        .find(|l| {
            let low = l.to_lowercase();
            low.starts_with("grbl") || low.starts_with("[ver:") || low.contains("fluidnc") || low.contains("grblhal")
        })
        .map(str::to_string)
}

/// A TCP connection to host:port within 4 seconds.
pub fn reach(host: &str, port: u16) -> Result<TcpStream, String> {
    if host.is_empty() {
        return Err("Enter the laser's IP address first.".into());
    }
    let sa = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("Bad address {host}: {e}"))?
        .next()
        .ok_or_else(|| format!("Bad address {host}"))?;
    TcpStream::connect_timeout(&sa, Duration::from_secs(4)).map_err(|e| {
        if e.kind() == std::io::ErrorKind::TimedOut {
            format!("Nothing answered at {host}:{port}. Check the IP address and that the laser is on and on this network.")
        } else {
            format!("Couldn't reach {host}:{port}: {e}")
        }
    })
}

/// The address of an xTool on its USB cable (172.25.N.1), if one answers.
pub fn usb_xtool() -> Option<String> {
    scan_targets().into_iter().filter(|t| t.1).map(|t| t.0.to_string()).find(|h| reach(h, xtool::v2::PORT).is_ok())
}
