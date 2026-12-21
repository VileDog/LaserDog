# Add your laser to PiLight: build a driver, step by step

This is for laser manufacturers (and anyone who knows a laser's protocol). At the end, your laser is in PiLight's Add a
laser list, PiLight finds it on the network, and frames, jobs, Pause and Stop work the way your laser wants them.

We build a whole driver for a made-up laser, the **Acme Beam 300**, then you swap in your own. The finished example is in
[driver-tutorial/](driver-tutorial/): four new files and a patch with the small edits. It has its own pretend laser,
so you can run everything here before you connect a real one.

You need to read and write some Rust and a little TypeScript. You don't need to know PiLight.

**Contents:** [Do you need a driver?](#do-you-need-a-driver) ·
[How it fits together](#how-it-fits-together) ·
[Before you start](#before-you-start) ·
[Write down your protocol](#write-down-your-protocol) ·
Steps [1](#step-1-the-job-file) [2](#step-2-the-plug-in) [3](#step-3-talk-to-the-laser)
[4](#step-4-the-session) [5](#step-5-test-link-and-find-my-laser) [6](#step-6-tell-the-app-about-the-driver)
[7](#step-7-the-device-file) [8](#step-8-the-add-laser-window) [9](#step-9-the-checks)
[10](#step-10-try-it-with-the-pretend-laser) [11](#step-11-the-real-laser) [12](#step-12-send-it-in) ·
[Safety rules](#safety-rules) · [More your laser can do](#more-your-laser-can-do) ·
[If something doesn't work](#if-something-doesnt-work)

## Do you need a driver?

| Your laser | What to make |
|---|---|
| Takes standard GRBL G-code line by line, over USB or a network port | **A laser device file only.** No code. See [PIDEV.md](PIDEV.md), and the GRBL example in its §13.1 |
| Runs on a controller PiLight already drives (a JCZ / EZCAD or BSL galvo card, a Ruida) | **A laser device file** that names that driver |
| Has its own protocol: its own job file, its own commands, a start button that must be pressed | **A driver** (this tutorial) **and a device file** |

Many lasers are a mix: plain GRBL over USB, and their own protocol on Wi-Fi. The Acme is one of those, and so is the
driver this tutorial is modeled on, Aliencell's.

## How it fits together

PiLight does the design, the planning and the window. Your driver does three things: turns a planned job into what
your laser takes, talks to the laser, and tells PiLight what the laser is doing.

```text
  design ──► PiLight plans the job ──► your plug-in writes the job file ──► your session sends it ──► laser
             (moves, power, speed)      (step 1 and 2)                       (steps 3 and 4)            │
  Job panel, Console, progress bar  ◄──────────── events ◄──────────── your session asks how it's going ┘
```

| Part | What it is | In the example |
|---|---|---|
| Job file | Turns moves into your laser's format. No network, so it's easy to test | `crates/core/src/acme.rs` |
| Plug-in | Tells PiLight how to make this laser's jobs and which network port to look for | `crates/core/src/plugin.rs` |
| Client | Your laser's commands: connect, status, upload, stop. And the pretend laser | `src-tauri/src/acme.rs` |
| Session | What PiLight does with them: Frame, Start, Pause, Stop, progress, losing the laser | `src-tauri/src/session/acme.rs` |
| Descriptor | What the app may show for this laser: connections, layer settings, abilities | `src/lib/pidev/drivers.ts` |
| Device file | One model: its name, work area and powers. Data only, no code | `devices/com.acme.beam-300/device.json` |

One driver serves all your models that speak the same protocol. Each model gets its own device file.

Drivers are built into PiLight and reviewed like the rest of its code. A device file can never contain code.

## Before you start

You need [Rust](https://rustup.rs), [Node.js](https://nodejs.org) and, for your system,
[Tauri's prerequisites](https://tauri.app/start/prerequisites/). Then, in your copy of PiLight's source:

```bash
npm install
```

```bash
npm run app
```

The first start takes several minutes. When PiLight opens, you're ready. Quit it again.

**Want to see the finished thing first?** Put the example in, on its own branch, then go to
[step 10](#step-10-try-it-with-the-pretend-laser):

```bash
git switch -c acme-example
cp -R docs/driver-tutorial/files/. .
git apply --3way docs/driver-tutorial/edits.patch
```

(On Windows, run these in Git Bash.)

**To build your own**, you can start from the same branch and rename things as you go. Pick a short id for your driver,
in lower case, such as `acme`. Use it everywhere: it's the plug-in's id, the family, the connection kind and the
descriptor's id.

## Write down your protocol

Answer these before you write code. Every one becomes a line in the driver, and most trouble later comes from one that
was guessed.

| Question | The Acme's answer |
|---|---|
| How do you connect? | TCP, port 7755. One line of JSON per request, one per answer |
| How do you recognize the laser without changing anything on it? | `{"cmd":"info"}` gives model, firmware and watts |
| Where is 0, 0, and which way do X and Y go? | Rear left corner; Y grows toward the front; mm |
| What does a job look like? | A text file: `M` moves with the beam off, `L` burns |
| How are power and speed written? | Tenths of a percent (500 is 50 %), mm/min |
| What starts the beam? | Only the laser's button, after `arm` |
| How do you frame with the beam off? | `frame` with a box; the red dot traces it |
| How do you pause, carry on and stop? | `pause`, `resume`, `stop` |
| Is Stop taken in every state, also while a job waits for the button? | Yes |
| Which states can it report? | idle, framing, ready, running, paused, alarm |
| How do you know a job has finished, and not been stopped? | It goes from running to idle by itself |
| What happens to a running job when the connection drops? | It carries on: the laser holds all of it |
| How many connections does it take at once? | Several |

If there's a command you aren't sure about, leave that feature out. PiLight never sends a laser something nobody has
checked.

## Step 1: the job file

**New file:** `crates/core/src/acme.rs` · **Edit:** `crates/core/src/lib.rs`

PiLight hands you a finished plan. A `Job` is a list of sections (one per layer pass, in burning order), and each
section is a list of moves:

| Field of a move | Meaning |
|---|---|
| `x`, `y` | Where it goes, in design mm: 0, 0 is the rear left of the bed, Y grows toward the front |
| `rapid` | `true`: travel, beam off |
| `power` | 0 to 1. It can be 0 on a burning move too (the run-up before an engraved row) |
| `feed` | mm per minute |

Passes, fills, pictures, kerf and tabs are already worked out. You only write the moves down:

```rust
    for v in moves() {
        let (x, y) = m.to_machine(v.x, v.y);
        if v.rapid {
            out += &format!("M {} {}\n", num(x), num(y));
        } else {
            // power is 0 to 1 in the plan. It can be 0 on a line too: that's the run-up before an engraved row
            let power = (v.power.clamp(0.0, 1.0) * 1000.0).round() as i64;
            out += &format!("L {} {} {power} {}\n", num(x), num(y), num(v.feed));
        }
    }
```

- **Always go through `m.to_machine(x, y)`.** It turns design mm into your laser's, using the corner your device file
  names as the origin, and the user's offset and scale corrections.
- **Refuse what mustn't burn.** Return `Err("…")` for a job that leaves the bed or has nothing to burn. The text is
  shown to the user, so write it as a sentence that says what to do.
- `num` writes a number without needless zeros.

Keep this file free of networking. Then its tests take no time and need no laser. The important one compares a small job
with the exact bytes your laser expects:

```rust
        assert_eq!(text, "ACME 1\nBOX 20 30 60 70\nM 20 30\nL 60 30 500 3000\nL 60 70 500 3000\nEND\n");
```

For your own format, take those bytes from a job file your own software made, and draw the same shape here.

Add the file to `crates/core/src/lib.rs`:

```rust
pub mod acme;
```

**Check:**

```bash
cargo test -p pilight-core acme
```

## Step 2: the plug-in

**Edit:** `crates/core/src/plugin.rs`

The plug-in tells PiLight how this laser's jobs are made:

```rust
impl LaserPlugin for Acme {
    fn id(&self) -> &'static str {
        "acme"
    }
    fn name(&self) -> &'static str {
        "Acme"
    }
    fn controller(&self) -> Controller {
        Controller::Grbl
    }
    fn file_ext(&self) -> &'static str {
        "gcode"
    }
    /// What the G-code pane shows, Save Machine Code saves, and USB sends.
    fn emit(&self, job: &Job, m: &Machine) -> Result<Payload, String> {
        Ok(Payload::Text(crate::gcode::emit_grbl(job, m)))
    }
    /// What the Wi-Fi session sends.
    fn job_file(&self, job: &Job, m: &Machine, _ctx: &JobCtx) -> Result<JobFile, String> {
        if let Some(why) = self.no_rotary(m) {
            return Err(why);
        }
        Ok(JobFile::Upload(crate::acme::build_job(job, m)?))
    }
    fn no_rotary(&self, m: &Machine) -> Option<String> {
        rotary_refused(m)
    }
    fn network(&self) -> Option<NetFind> {
        Some(NetFind { port: ACME_PORT, conn_kind: "acme" })
    }
}
```

- **`emit`** is the G-code path: USB here, and the preview. Your laser has no G-code at all? Keep `emit_grbl` anyway.
  It's what lets a job be shown and simulated.
- **`job_file`** is what your session sends.
- **`no_rotary`**: keep this until your job file can turn a rotary. Without it a rotary job would burn flat.
- **`network`** is the port Find My Laser knocks on.
- The trait has more you can override, each with a comment: the shortest run-up your laser allows, its travel speed, a
  fixed start-up time for the estimate, and whether it repeats passes itself.

Then register it, in the same file. Three places:

```rust
static ACME: Acme = Acme;
```

```rust
pub fn plugins() -> [&'static dyn LaserPlugin; 9] {
    [&XTOOL_V2, &XTOOL_D, &ALIENCELL, &ACME, &GRBL, &XTOOL_S1, &JCZ, &BSL, &RUIDA]
}
```

```rust
        Controller::Grbl if m.family == "acme" => &ACME,
```

Raise the number in `plugins()` by one. If your laser also answers as GRBL on the network, put yours **before** `&GRBL`:
the first one to recognize a laser gets it. The third line goes in `plugin_for`, above the plain `Controller::Grbl` line.

**Check:** `cargo test -p pilight-core` passes.

## Step 3: talk to the laser

**New file:** `src-tauri/src/acme.rs` · **Edit:** `src-tauri/src/main.rs` (`mod acme;`)

One small type with a method for each command, and nothing about PiLight's window in it:

```rust
    /// Get the uploaded job ready. It burns only when someone presses the laser's button.
    pub fn arm(&mut self) -> Result<(), String> {
        self.ask(json!({ "cmd": "arm" })).map(|_| ())
    }
```

Two things here are easy to get wrong:

- **Put a short time limit on everything.** The session handles one thing at a time, so while it waits for the laser it
  can't hear Stop. The example uses 2 seconds. If your laser needs longer for something (a big upload, a photo), send it
  in pieces and listen for Stop in between.
- **Don't trust a connection after a lost answer.** Say `status` times out, and then you send `stop`. The next line you
  read may be the late answer to `status`, and you'd believe Stop worked. The example marks the connection `broken`
  until each answer is in, and opens a new one if an answer never came.

### The pretend laser

The same file has a pretend Acme in `mod fake`. It keeps a state, refuses what the real one would refuse ("can't upload
while running"), and has a `press()` for the button. It's built only for tests and never ends up in the app.

Write one for your laser. It's about a hundred lines, and it lets you try losing the connection, a refused job or a Stop
at a bad moment, over and over, with nothing burning. Make it behave as your laser really does, also where that's
awkward. It only tests what you tell it, so it doesn't replace step 11.

**Check:** `cargo test -p pilight --no-run` builds. Warnings about code that's never used go away in the next step.

## Step 4: the session

**New file:** `src-tauri/src/session/acme.rs` · **Edits:** `src-tauri/src/session/mod.rs`, `src-tauri/src/connect.rs`

This is the heart of the driver. It has two parts.

**Connect** opens the laser. `opens` says which connection kinds are yours. USB here is plain GRBL, and PiLight already
has that (`stream`):

```rust
    fn open(&self, cx: &Cx, kind: &str, address: &str, machine: Machine) -> Result<(), String> {
        if kind == "serial" {
            return stream(cx, kind, address, machine, Flow::grbl());
        }
```

For Wi-Fi, connect and ask who's there **before** `cx.start`. A wrong address then gives an error straight away.

**The session** answers what the user does. PiLight calls these, one at a time:

| Method | When | The Acme's |
|---|---|---|
| `planned_frame` | Frame | Check it's on the bed, then send the box |
| `planned_job` | Start | Check the laser is idle, write the file, upload, arm |
| `realtime` | Pause sends `b'!'`, Resume sends `b'~'` | `pause`, `resume` |
| `stop` | Stop | `stop`, whatever the laser is doing |
| `line` | A typed command in the Console | "doesn't take typed commands" |
| `poll` | All the time, in between | Ask for the status five times a second |
| `close` | The connection ends, however it ends | Take back a job nobody started |

And this is what your session says back:

| Say it with | What the user sees |
|---|---|
| `h.console("info", …)` or `"error"` | A line in the Console. If it starts with `Ready ✓`, it's also shown over the window |
| `h.alert(…)` | A message over the whole app. For things they must act on **at the laser, now** |
| `laser-status` (`Status`) | The state next to the laser's name, and where the head is |
| `laser-progress` (`Progress`) | The progress bar |
| `upload_event` | "sending", then "done" or "failed" |

The states PiLight knows are `Idle`, `Run`, `Hold` and `Alarm`. Turn each of yours into one of these.

Four rules that the app relies on:

1. **Every job ends with a `laser-progress` that says `running: false`.** Finished, stopped, alarm: always. PiLight
   waits for it before the next job may start. In the example, `end_job` is the only way out.
2. **`poll` must come back quickly.** It's called in a loop, and Stop is heard between two calls. Sleep 10 ms when
   there's nothing to do.
3. **Change your own state as soon as you've sent something**, rather than at the next status report. Otherwise a
   second Start slips in between.
4. **Return `Next::Quit` from `poll` when the laser is gone**, after saying why.

The part to read twice is what happens when things go wrong halfway. If `arm` fails, the laser may still have heard it,
with only the answer lost. The user sees "Could not send the job", and the laser is waiting for its button:

```rust
        if let Err(e) = self.client.arm() {
            // it may have heard that, with only its answer lost: never leave a job the button would start
            return Err(match self.client.stop() {
```

Register it: `mod acme;` and `pub use acme::ACME_CONNECT;` in `session/mod.rs`, and in `connect.rs` add
`&session::ACME_CONNECT` to `connectors()` (raise its number by one) and a line to `refused`:

```rust
        "acme" => "This connection is for Acme lasers on Wi-Fi.".into(),
```

The example's tests run the real session against the pretend laser. Write these five for yours at least:

| Test | Why |
|---|---|
| `a_job_waits_for_the_button_then_runs_to_the_end` | Nothing burns before the button, and the job is reported as over |
| `stop_ends_a_running_job` | Stop gets through, and a stopped job isn't called complete |
| `a_job_whose_answer_got_lost_is_taken_back` | The button can't start a job PiLight called failed |
| `losing_the_laser_during_a_job_is_an_alert` | The user goes and looks at the laser |
| `disconnecting_takes_back_a_job_nobody_started` | Nothing is left armed |

**Check:**

```bash
cargo test -p pilight session::acme
```

## Step 5: Test link and Find My Laser

**Edit:** `src-tauri/src/linktest.rs`

Four small additions, each next to Aliencell's:

- **`test`**: the Test link button. Connect, ask for the laser's info, answer with a sentence.
- **`check`**: Find My Laser. Is the thing on this port really yours? Return its name, or `None`.
- **`investigate`**: the words used when a user tries the wrong connection type on your laser.
- The list of ports in this file's test.

These run on every device in the user's network that has the port open. **Only send what changes nothing**, such as a
status or info request.

**Check:** `cargo test -p pilight linktest`

## Step 6: tell the app about the driver

**Edit:** `src/lib/pidev/drivers.ts`, and five one-line edits

The descriptor says what the window may show for this laser:

```ts
    id: "acme", version: 1, name: "Acme", controller: "grbl", label: "Acme", makerApp: "Acme Studio",
    motion: ["gantry"], kinds: ["diode"], links: ["usb", "wifi"],
    profiles: { beam: { base: "diode-10w", family: "acme" } },
    caps: { gcodeJobs: true, buttonStart: true },
    connect: { kinds: [["acme", "Wi-Fi"], ["serial", "USB"]], links: { usb: "serial", wifi: "acme" } },
```

- **`profiles`**: a starting point for a family of models. `family` is what `plugin_for` looked at in step 2.
- **`caps`**: what the laser can do. `DriverCaps`, at the top of the file, lists them all. Leave out whatever you
  haven't made work: PiLight then doesn't show it.
- **`connect`**: the connections, and which one belongs to USB, Wi-Fi and Ethernet.
- **`layerFields`**: the layer settings the user gets. **List only those your job file uses.** A setting that does
  nothing costs people material.
- **`settings`**: what a device file may set, with its limits.

Add the family to `driverOf`, in the same file:

```ts
    case "grbl": return driverById(m.family === "aliencell" || m.family === "acme" ? m.family : "grbl");
```

Then say what the connection does, in `src/lib/caps.ts`:

```ts
  acme: { upload: true, plannedJob: true },
```

`plannedJob` is what sends Start and Frame to your `planned_job` and `planned_frame`. Without it your session gets
G-code lines instead. If your laser can't be paused or stopped from outside, say so here (`noPause`, `controlsOnLaser`),
and PiLight doesn't offer it.

Last, add `"acme"` where connection kinds are listed: `connKind` in `src/lib/types.ts`, `ConnKind` in
`src/lib/store.ts`, `NetLaser` in `src/lib/api.ts`, `linkOf` in `src/lib/connKinds.ts` and `onNet` in
`src/lib/machineSettings.ts`.

**Check:** `npx tsc --noEmit`

## Step 7: the device file

**New file:** `devices/com.acme.beam-300/device.json`

One folder for each model. This is all a model needs:

```json
{
  "pidev": 1,
  "id": "com.acme.beam-300",
  "version": "1.0.0",
  "manufacturer": "Acme",
  "model": "Beam 300",
  "author": "Acme",
  "about": "Diode laser. On Wi-Fi PiLight uses Acme's own connection: jobs go to the laser and start with its button. On USB it takes GRBL G-code.",
  "laser": {
    "kind": "diode",
    "motion": "gantry",
    "watts": [10, 20],
    "workArea": { "x": 300, "y": 200, "origin": "rearLeft" }
  },
  "driver": { "id": "acme", "settings": { "profile": "beam" } },
  "connect": { "start": "wifi", "wifi": {}, "usb": {} }
}
```

- **`origin`** is the corner where your laser's 0, 0 is: `rearLeft`, `frontLeft`, `rearRight` or `center`. If a job
  comes out mirrored or upside down, this is the line to look at.
- **`watts`**: every power you sell it with. The first is the one picked by default.
- **`id`** never changes once it's out.
- There's no `"verified": true` yet. That comes in step 11.

It can also hold tested material settings, pictures and your own pages in Device Settings. [PIDEV.md](PIDEV.md) has all
of it.

If two models behave differently, give them different profiles or options in the driver, and choose those here. Driver
code never asks for a model by name.

**Check:** your laser is in **Add a laser ▸ By manufacturer and model** when you run the app.

## Step 8: the Add Laser window

**Edit:** `src/ui/AddLaserWizard.tsx`

When Find My Laser finds your laser, it should arrive already set up. `useNet` turns what `check` said in step 5 ("Acme
Beam 300 · 10 W") into the right model and power:

```ts
      const w = Number(/(\d+) W/.exec(n.model)?.[1]);
      const pick = LASER_CATALOG.find((c) => c.maker === "Acme")?.models.find((x) => n.model.includes(x.model));
```

If it finds a model it doesn't know, the window lets the user choose. Two more lines in this file name what was found
in the list: look for `n.connKind === "aliencell"`.

If you add words to the window, put them in `t("…")` so they can be translated ([TRANSLATING.md](TRANSLATING.md)).

## Step 9: the checks

`scripts/test-devices.ts` goes through every laser PiLight has. Add a few lines for yours, so that nobody breaks it
later without noticing:

```ts
  ok(ac.length > 0 && ac.every((m) => driverOf(m)?.id === "acme"), "every Acme is on the Acme driver");
```

Three older checks in that file compare each laser with how PiLight used to treat it, from before your driver existed.
Skip your family there, where Aliencell's is skipped.

Then run all of them:

```bash
npx tsc --noEmit
```

```bash
npm run test-devices
```

```bash
npm run i18n -- --check
```

```bash
cargo test --workspace --no-fail-fast
```

## Step 10: try it with the pretend laser

In one terminal, start the pretend laser. It "presses" its own button three seconds after a job is ready:

```bash
cargo test -p pilight fake_acme_laser -- --ignored --nocapture
```

In another, start PiLight:

```bash
npm run app
```

1. **Add a laser ▸ By manufacturer and model ▸ Acme ▸ Beam 300**, then **Next**.
2. Connection **Wi-Fi**, IP address `127.0.0.1`. Press **Test link**: "Acme Beam 300 (10 W) answered at 127.0.0.1."
   (Find My Laser looks at other devices only, so it doesn't find a laser on your own computer.)
3. Finish, then **Connect** in the Laser panel. The Console says what it connected to, and the state is **Idle**.
4. Draw a rectangle. In the Job panel, press **Frame**. The terminal says `framing`, then `idle`.
5. Press **Start**. PiLight says "Ready ✓ Press the button on the laser to start." Three seconds later the job runs and
   the progress bar moves.
6. Press **Start** again when it's done. While it runs, press **Pause**, **Resume**, then **Stop**. The terminal shows
   `paused`, `running`, `idle`, and the Job panel says Stopped.
7. Start once more, and end the pretend laser with Ctrl-C while the job runs. PiLight says that it lost the laser and
   that the job may still be running. End it before its button is "pressed" instead, and PiLight says not to press it.

## Step 11: the real laser

Work down this list, with scrap on the bed, safety glasses on and a hand near the laser's own off switch. Don't go on
when a line fails.

1. **Connect and disconnect.** Nothing moves, nothing lights up.
2. **Frame** a small square near the middle. No beam. It's where the design shows it, and the right way round (use a
   shape that isn't symmetrical, such as an F).
3. **Stop during a frame.**
4. **Start, and don't press the button.** Nothing burns. Press Stop in PiLight, then the laser's button: still nothing.
5. **Start again, then Disconnect.** Press the button: nothing.
6. **A 20 mm square at low power.** Measure it.
7. **Stop during a job.** The beam goes off at once.
8. **Pause and Resume.** The beam is off while paused, and the line carries on where it left off.
9. **Turn off the Wi-Fi during a job.** What the laser does matches what PiLight says.
10. **An engraved picture, a fill and a cut** in one job: right order, right powers.
11. **The far corners.** A frame along the edge of the work area stays inside the laser's limits. A design past the edge
    is refused.
12. **The laser's own errors** (lid open, button held, no material): PiLight says something useful.
13. **Find My Laser** finds it and picks the right model and power.

When a model has passed, put `"verified": true` in its device file. Until then PiLight marks it *unverified*, which is
fine: it tells people to start carefully. Verify each model on its own.

## Step 12: send it in

Send your branch as a pull request, or write to us with **Help ▸ Send Feedback…** in PiLight. Please include:

- Your answers to [Write down your protocol](#write-down-your-protocol), and a link to the protocol's document if it's
  public.
- Which models you tried, with which firmware, and how far down the list in step 11 each one got.
- What you left out on purpose.
- Whom to ask when a user has trouble with one of your lasers.

PiLight's code is licensed MIT or Apache-2.0, and yours would be too. Only send code and commands you're allowed to
publish, and leave out keys, tokens and serial numbers.

## Safety rules

A driver that breaks one of these won't be accepted.

1. **Only the user starts the beam.** The driver acts on Frame and Start and never begins anything by itself. Nothing
   burns on connecting, on finding or on testing the link.
2. **Frame has the beam off**, or shows the red dot.
3. **Stop always works**, in every state. A Stop that didn't get through is an `alert`, never just a line in the
   Console.
4. **Resume only resumes.** It must never start a job that waits for the button.
5. **Never leave an armed job behind.** Take it back on Stop, on disconnecting and when sending fails. If you can't,
   alert.
6. **Losing the laser during a job is an alert.**
7. **Refuse rather than guess.** Off the bed, nothing to burn, a rotary your file can't turn: say why and send nothing.
8. **Nothing waits longer than about 2 seconds** without listening for Stop.
9. **Send only commands you know.** No trying things out on a user's laser.
10. **Say it plainly.** Every message says what happened and what to do, in words someone without your manual
    understands.

## More your laser can do

Get the basics through step 11 first. Then add one thing at a time:

| Feature | Where to look |
|---|---|
| A bed camera | `photo` in the session and `cameras: true` in the descriptor. Aliencell's `take_photo` (`src-tauri/src/session/aliencell.rs`) fetches the laser's pictures and lays them over the bed |
| Material height and autofocus | `measure` in the session; `ownFocus`, `measure` and `autoFocus` in the descriptor; `src-tauri/src/session/xtool_v2/` |
| A rotary | Leave out `no_rotary` once your job file turns it |
| Air assist, Z moves | Each `Section` carries its `layer` with all the settings. Write them in the job file, then add the field to `layerFields` |
| Streaming G-code over your own connection | `connect::stream` and a `Link` (`src-tauri/src/link.rs`) |
| A galvo laser | `src-tauri/src/jcz_session.rs`, and `galvoCard` in the descriptor |
| UDP instead of TCP | Ruida's driver: `src-tauri/src/session/ruida.rs` |
| Your own pages in Device Settings | The device file ([PIDEV.md](PIDEV.md)) |

[PLUGINS.md](PLUGINS.md) explains the design behind all of this.

## If something doesn't work

| What you see | Look at |
|---|---|
| Your laser isn't in the list | The device file: `npm run test-devices` says what's wrong with it |
| "This connection is for Acme lasers on Wi-Fi." on your own laser | The family. The profile's `family`, `driverOf` and `plugin_for` must all have the same word |
| Start sends G-code to your session | `plannedJob: true` is missing from your line in `src/lib/caps.ts` |
| The job is mirrored or upside down | `origin` in the device file, or a move that didn't go through `to_machine` |
| After a job, Start stays gray | No `laser-progress` with `running: false` at the end |
| Stop comes late | Something in the session waits too long |
| "expected an array with a size of 8, found one with a size of 9" | The number in `plugins()` or `connectors()` |
| Find My Laser misses it | `network()` in the plug-in and `check` in `linktest.rs`. Both computers on the same network? |
| Find My Laser calls it a GRBL laser | Put your plug-in before `&GRBL` in `plugins()` |
