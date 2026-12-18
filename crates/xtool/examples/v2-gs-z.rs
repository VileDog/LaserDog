//! Find out how an xTool F2 Ultra (or F2 Ultra UV) moves its head up and down. The laser stays off.
//! Usage: cargo run -p xtool --example v2-gs-z -- <host>
//!
//! It measures (the laser's own auto-focus), so it knows where the head is, then tries to raise the head 1 mm and bring
//! it back: once by asking the laser directly, once in G-code, as a job would. Both are guesses, from how xTool's other
//! lasers do it (P-series `laser_head go_to`, P2S `G0 Z`), in the numbers the F2 Ultra itself reports: its `z` is
//! bigger on thicker material, so bigger is higher. Every try is asked for first, only ever goes up from where the
//! laser focused, and back to there; if the head goes the wrong way the test ends.
use std::io::Write;
use std::time::Duration;
use xtool::v2::XtoolV2;

/// How far it goes, mm.
const STEP: f64 = 1.0;

/// What the test needs of a laser.
trait Head {
    /// Auto-focus; where the head is then (z, mm).
    fn focus(&mut self) -> Result<f64, String>;
    /// Where the laser says the head is, in its own words (moves nothing).
    fn position(&mut self) -> Result<String, String>;
    fn go_to(&mut self, how: How, z: f64) -> Result<(), String>;
}

/// The person at the laser.
trait Person {
    fn say(&mut self, text: &str);
    /// One of `answers`.
    fn ask(&mut self, question: &str, answers: &[&str]) -> String;
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum How {
    Request,
    Gcode,
}

impl How {
    fn name(self) -> &'static str {
        match self {
            How::Request => "a direct request (laser_head go_to z)",
            How::Gcode => "G-code (G0 Z), as in a job",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Found {
    /// up and back down again
    Works,
    /// up, but not back
    OnlyUp,
    WrongWay,
    Nothing,
    Refused,
    Skipped,
}

/// A height move in a frame file, with nothing to burn: power 0, no laser source picked, no line drawn.
/// The laser repeats a frame until it's stopped, so the height is where to be, never how far to go.
fn z_gcode(z: f64) -> String {
    format!("\n# GS004-4 HEAD\nG0 F180000\nM4 S0\nG1 F180000\nG90\nG0 S0\nG0 Z{z:.3} F600\nG0 F180000\n# END\n# GS004-4 TAIL\nG90\nG0 S0\nG1 F180000\nM536 U0\nM6 P1\n\n")
}

fn try_moves(head: &mut dyn Head, me: &mut dyn Person) -> Result<Vec<(How, Found)>, String> {
    me.say("Measuring (the head moves, the laser stays off)...");
    let z0 = head.focus()?;
    me.say(&format!("Focused at z = {z0:.2} mm."));
    if !(3.0..=60.0).contains(&z0) {
        return Err(format!("z = {z0:.2} isn't a height this test expects, so nothing more was moved"));
    }
    match head.position() {
        Ok(p) => me.say(&format!("The laser says its position is {p}")),
        Err(e) => me.say(&format!("The laser doesn't give its position: {e}")),
    }
    let mut found = vec![];
    for how in [How::Request, How::Gcode] {
        me.say(&format!("\nNext: raise the head {STEP} mm with {}.", how.name()));
        if me.ask("Try it?", &["yes", "no"]) == "no" {
            found.push((how, Found::Skipped));
            continue;
        }
        if let Err(e) = head.go_to(how, z0 + STEP) {
            me.say(&format!("It didn't take it: {e}"));
            // it may have moved all the same: the answer decides, not the reply
            match me.ask("Did the head move?", &["up", "down", "no"]).as_str() {
                "no" => {
                    found.push((how, Found::Refused));
                    continue;
                }
                a => found.push((how, if a == "up" { Found::OnlyUp } else { Found::WrongWay })),
            }
            return Ok(found);
        }
        match me.ask("Did the head move?", &["up", "down", "no"]).as_str() {
            "up" => {}
            "no" => {
                found.push((how, Found::Nothing));
                continue;
            }
            _ => {
                found.push((how, Found::WrongWay));
                return Ok(found);
            }
        }
        let back = head.go_to(how, z0);
        if let Err(e) = &back {
            me.say(&format!("It didn't take the move back: {e}"));
        }
        let down = me.ask("Did it come back down by the same amount?", &["yes", "no"]) == "yes";
        found.push((how, if down { Found::Works } else { Found::OnlyUp }));
        if !down {
            return Ok(found);
        }
    }
    Ok(found)
}

struct Laser(XtoolV2);

impl Head for Laser {
    fn focus(&mut self) -> Result<f64, String> {
        self.0.gs_autofocus()?;
        self.0.gs_wait_focus(Duration::from_secs(60))
    }
    fn position(&mut self) -> Result<String, String> {
        let v = self.0.p3_param("laser_head", serde_json::json!({"action": "get_coord", "waitTime": 3000}), Duration::from_secs(8))?;
        Ok(v["data"].to_string())
    }
    fn go_to(&mut self, how: How, z: f64) -> Result<(), String> {
        match how {
            How::Request => {
                let to = serde_json::json!({"action": "go_to", "waitTime": 10000, "f": 600, "z": z});
                self.0.p3_param("laser_head", to, Duration::from_secs(15)).map(|_| ())
            }
            How::Gcode => {
                let sent = self.0.gs_send_frame(&z_gcode(z));
                std::thread::sleep(Duration::from_secs(3));
                // a frame repeats until stopped, so stop it even if the answer went missing
                let stopped = self.0.gs_processing("stop");
                sent.and(stopped)
            }
        }
    }
}

struct Terminal;

impl Person for Terminal {
    fn say(&mut self, text: &str) {
        println!("{text}");
    }
    fn ask(&mut self, question: &str, answers: &[&str]) -> String {
        loop {
            print!("{question} ({}) ", answers.join(" / "));
            let _ = std::io::stdout().flush();
            let mut line = String::new();
            if std::io::stdin().read_line(&mut line).unwrap_or(0) == 0 {
                println!("\nNo answer, so the test ends here.");
                std::process::exit(1);
            }
            let a = line.trim().to_lowercase();
            if answers.contains(&a.as_str()) {
                return a;
            }
        }
    }
}

fn run(host: &str) -> Result<(), String> {
    let mut me = Terminal;
    me.say("This finds out how the laser moves its head up and down. The laser stays off, and nothing burns.");
    me.say("Before you start: disconnect PiLight and close xTool Studio, put a flat piece of scrap in the middle,");
    me.say("close the lid, and keep a hand near the power switch. Watch the head, not the screen.");
    if me.ask("Ready?", &["yes", "no"]) == "no" {
        return Ok(());
    }
    let saved = std::env::var("HOME")
        .ok()
        .and_then(|h| std::fs::read_to_string(format!("{h}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json")).ok())
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|j| j.get(host).and_then(|t| t.as_str()).map(str::to_string))
        .unwrap_or_default();
    let mut c = XtoolV2::connect(host)?;
    c.pair(&saved, Duration::from_secs(60), |m| println!("{m}"), || false)?;
    let kind = c.gs_machine_type().unwrap_or_default();
    if !["GS004", "GS009"].contains(&kind.as_str()) {
        return Err(format!("this is a \"{kind}\", not an F2 Ultra, so nothing was moved"));
    }
    match c.gs_cur_mode() {
        Some((mode, _, _)) if mode == "Idle" => {}
        Some((mode, sub, _)) => return Err(format!("the laser is busy ({mode} {sub}), so nothing was moved")),
        None => return Err("the laser didn't say whether it's idle, so nothing was moved".into()),
    }
    let found = try_moves(&mut Laser(c), &mut me)?;
    println!("\nResult for {kind} (send this back, with the lines above):");
    for (how, f) in &found {
        println!("  {}: {f:?}", how.name());
    }
    if found.iter().any(|(_, f)| matches!(f, Found::WrongWay | Found::OnlyUp)) {
        println!("The head isn't where it started. Run Measure in PiLight before you burn anything.");
    }
    Ok(())
}

fn main() {
    let Some(host) = std::env::args().nth(1) else {
        eprintln!("Usage: cargo run -p xtool --example v2-gs-z -- <the laser's IP address>");
        std::process::exit(2);
    };
    if let Err(e) = run(&host) {
        eprintln!("Stopped: {e}.");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stand-in: which ways of moving it knows, and whether it refuses the others.
    struct Fake {
        z: f64,
        knows: Vec<How>,
        refuses: bool,
        went: Vec<(How, f64)>,
    }
    impl Head for Fake {
        fn focus(&mut self) -> Result<f64, String> {
            Ok(self.z)
        }
        fn position(&mut self) -> Result<String, String> {
            Err("not known".into())
        }
        fn go_to(&mut self, how: How, z: f64) -> Result<(), String> {
            self.went.push((how, (z * 100.0).round() / 100.0));
            if self.knows.contains(&how) { Ok(()) } else if self.refuses { Err("refused".into()) } else { Ok(()) }
        }
    }
    /// Answers from what the stand-in really did.
    struct Watcher(std::collections::VecDeque<&'static str>);
    impl Person for Watcher {
        fn say(&mut self, _: &str) {}
        fn ask(&mut self, _: &str, answers: &[&str]) -> String {
            let a = self.0.pop_front().expect("no more questions than expected");
            assert!(answers.contains(&a));
            a.into()
        }
    }
    fn fake(z: f64, knows: &[How], refuses: bool) -> Fake {
        Fake { z, knows: knows.to_vec(), refuses, went: vec![] }
    }

    #[test]
    fn only_goes_up_one_step_and_back() {
        let mut l = fake(7.62, &[How::Request, How::Gcode], false);
        let r = try_moves(&mut l, &mut Watcher(["yes", "up", "yes", "yes", "up", "yes"].into())).unwrap();
        assert_eq!(r, [(How::Request, Found::Works), (How::Gcode, Found::Works)]);
        assert_eq!(l.went, [(How::Request, 8.62), (How::Request, 7.62), (How::Gcode, 8.62), (How::Gcode, 7.62)]);
    }

    #[test]
    fn refused_or_ignored_goes_on_to_the_next() {
        let mut l = fake(13.3, &[How::Gcode], true);
        let r = try_moves(&mut l, &mut Watcher(["yes", "no", "yes", "no"].into())).unwrap();
        assert_eq!(r, [(How::Request, Found::Refused), (How::Gcode, Found::Nothing)]);
        assert!(l.went.iter().all(|(_, z)| *z == 14.3));
    }

    #[test]
    fn the_wrong_way_ends_it() {
        for answers in [vec!["yes", "down"], vec!["yes", "up", "no"]] {
            let mut l = fake(7.62, &[How::Request, How::Gcode], false);
            let moves = answers.len() - 1;
            try_moves(&mut l, &mut Watcher(answers.into())).unwrap();
            assert_eq!(l.went.len(), moves);
        }
    }

    #[test]
    fn odd_heights_and_no_move_nothing() {
        for z in [0.0, -4.0, 200.0, f64::NAN] {
            let mut l = fake(z, &[], false);
            assert!(try_moves(&mut l, &mut Watcher([].into())).is_err() && l.went.is_empty());
        }
        let mut l = fake(7.62, &[], false);
        try_moves(&mut l, &mut Watcher(["no", "no"].into())).unwrap();
        assert!(l.went.is_empty());
    }

    #[test]
    fn the_gcode_burns_nothing() {
        let g = z_gcode(8.62);
        assert!(g.contains("\nG0 Z8.620 F600\n") && g.contains("M4 S0"));
        for l in g.lines().filter(|l| !l.starts_with('#')) {
            // no source picked, no power, no line to burn, no relative moves
            assert!(!["G21", "G22", "G91"].contains(&l) && !(l.starts_with("G1") && l.contains(['X', 'Y', 'Z'])), "{l}");
            assert!(!l.contains('S') || l.ends_with("S0"), "{l}");
        }
    }
}
