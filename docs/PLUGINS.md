# PiLight laser plug-ins — extension points (design)

Status: Phase 1 built (§5). Phase 2 (sandboxed plug-ins) is **parked out of the app** (the user, 2026-12-06, §6.0): the sandbox host and a sample plug-in are built and tested in the repo, but PiLight doesn't include them. Originally a design (2026-12-06). Decided with the user: *built-in first, sandbox later*. One plug-in
interface; PiLight's own model-specific code (xTool, BSL, JCZ) moves behind it inside the app first, with
manufacturers contributing reviewed code as today. The plan was that the same interface would later open to separate plug-ins that run
sandboxed (WebAssembly), can only talk to their own laser, and are signed through PiLight's online list; that part is
parked (§6.0): it would only come in a separate *PiLight for Developers*, if a manufacturer asks. A `.pidev`
stays data only (docs/PIDEV.md §6.4, §12).

To add a laser with its own protocol, follow [DRIVER-TUTORIAL.md](DRIVER-TUTORIAL.md). This document is the design behind it.

## 1. Why

The user's direction (CLAUDE.md, "Direction", 2026-12-01): model-specific behaviour should become plug-in libraries,
so a manufacturer can ship its own for its lasers, and PiLight becomes much more flexible than LightBurn. Today that
behaviour is spread through the app and chosen by `controller`, `family`, `connKind`, driver options and, in a few
places, by manufacturer + model (§9). Adding a laser that behaves differently means editing many files.

## 2. Words

- **Device** (`.pidev`): data about one laser product. Names a driver, its profile and options. Never code.
- **Driver**: what PiLight uses to work a kind of controller. Today a *descriptor* (data: `DRIVERS` in
  `src/lib/pidev/drivers.ts`: connections, layer fields, settings, profiles, options) plus code scattered through
  Rust and TS.
- **Plug-in**: the code half of a driver, behind the interface in this document. A driver = descriptor + plug-in.
  `grbl`, `xtool-v2`, `xtool-d`, `xtool-s1`, `bsl` and `jcz` become the first plug-ins.
- **Host**: PiLight itself: the design, planning, preview, UI, safety rules and transports.

## 3. Rules

1. **Data picks, code does.** A device chooses a driver and sets its options; a plug-in branches only on its
   options and the device's data, never on manufacturer or model names (PIDEV §6.3). The places that still key on
   names (§9) move to options or device data as part of this work.
2. **The host owns safety.** The laser fires only from a user's action in PiLight: Start, Frame (where framing
   fires, it is the laser's red dot or low power the user chose), a macro or test the user confirmed. A plug-in
   cannot start a job, frame or fire on its own; it answers host commands. MCP assistants never fire the laser
   (unchanged). **Stop always works**: the host sends Stop to the plug-in and, if it doesn't answer in time, closes
   the transport.
3. **The host owns the transport.** A plug-in gets a link to its own laser (serial, TCP, HTTP/WebSocket to the
   laser's address, USB device by the ids its descriptor lists) and nothing else: no files, no other addresses.
   Built-in plug-ins keep to this too, so moving them into the sandbox later changes nothing.
4. **Capabilities, not checks.** The UI asks the plug-in what it can do (§4.1) instead of testing controller or
   family names.
5. **Data in the device, not constants in code.** Bed constants, camera targets, red-dot offsets and the like are
   device data (the F2 Ultra's bare-bed lift is now the xTool V2 driver's `caps.bedZ`, which a device's `bedZ`
   setting overrides).

## 4. Extension points

Each hook: what the host gives, what the plug-in returns, and where that code lives today. Rust signatures are
sketches.

### 4.1 Capabilities

```rust
fn capabilities(&self, m: &Machine) -> Caps
struct Caps {
  connect: Vec<ConnKind>,            // ways to connect (today connKindsFor / linksFor)
  job: JobDelivery,                  // Stream (line by line) | Upload (whole file, then start)
  progress: Progress,                // Acked (lines) | ByTime (estimate) | Reported (the laser says)
  has_position: bool,                // status reports head position (xTool Wi-Fi / V2 don't)
  pause: Pause,                      // None | PauseResume | PauseOnly (resumes from the laser's button)
  frame: Frame,                      // Lines (host sends G-code) | Plugin (plug-in builds it) | Loops (galvo)
  measure: Measure,                  // None | AtPoint (red dot) | Center (galvo) | BedLift (sensor + bed)
  auto_focus: bool,                  // Focus button (BSL today)
  cameras: Vec<CameraKind>,          // Overview | Field (pre-warped) | Head (close-up) | LidOpen (asks first)
  sends_lines: bool,                 // macros and the console command box (GRBL-like)
}
```

Replaces: `setsOwnFocus`, `canMeasureHeight`, `focusesByBedLift`, `canAutoFocus`, `autoFocusMatters`,
`cameraFromDriver` (`src/lib/actions/laser.ts`), `UPLOADS` and the upload decider in `startJob`, `buttonResumes`
(`LaserPanel.tsx`), `headCamOk` / `fieldCam` / `hasCamera` (`CameraPanel.tsx`), `isGrbl` for macros, `xtoolProfileFor`
used as a capability.

### 4.2 Connect and session

```rust
fn connect(&self, link: Link, m: &Machine, events: Events) -> Result<Box<dyn Session>>
trait Session {
  fn job(&mut self, payload: Payload, est_s: f64) -> Result<()>;
  fn frame(&mut self, path: FramePath, looping: bool) -> Result<()>;
  fn stop(&mut self);  fn pause(&mut self);  fn resume(&mut self);
  fn line(&mut self, s: &str) -> Result<()>;           // when caps.sends_lines
  fn measure(&mut self, at: Option<Pt>) -> Result<()>;  // result as an event
  fn camera(&mut self, which: CameraKind) -> Result<()>;// photo as an event
  fn prompt_ok(&mut self);                              // the user answered a prompt (lid open…)
}
Events: status, progress, console line, measured height, photo, prompt ("Open the lid…"), laser model reported
```

The host opens the link (`Link` in `src-tauri/src/link.rs`: serial, TCP, virtual; plus HTTP/WebSocket and USB),
logs it (`link::Logged`, the connection log) and runs the session on its own thread, as today.

Built (2026-12-06, §5 step 3): each plug-in's session side is a `Connect` (`src-tauri/src/connect.rs`, the impls
next to their sessions): `opens(kind, laser)` says whether it takes a connection kind (or its own reason not to),
and `open` opens the link and starts the session. It lives in the app rather than on `LaserPlugin` because
sessions need Tauri and `crates/core` doesn't. `connect::route` finds it by plug-in id; `trait Session`
(`src-tauri/src/session/mod.rs`) is the `Cmd` enum as methods, run by `session::run`, and every session implements
it. `is_gs()` (protocol detected at connect) stays inside the xTool plug-in.

### 4.3 Planning rules

```rust
fn layer_for_job(&self, l: &Layer, m: &Machine) -> Layer   // speed caps, run-ups (X1 ≤ 600 mm/s, P-series rules)
fn min_overscan(&self, l: &Layer, m: &Machine) -> Option<f64>
fn rapid_feed(&self, m: &Machine) -> f64                    // X1 travel at 30000 mm/min
fn accel_for(&self, l: &Layer, m: &Machine) -> f64          // P-series 420 / 2700
```

Today: `plan.rs` (`x1_layer_for_job`, `p3_layer_for_job`, `min_overscan`, `rapid_feed`), `gcode.rs` accel per
layer. (The duplicate rewrite in `send_xtool_v2_job` is gone since 2026-12-06; see §6 step 3.) The host still does all planning; the plug-in only adjusts
a layer's values, and the result still goes through the layer field ranges (PIDEV §5).

### 4.4 Job output

```rust
fn emit(&self, job: &Job, m: &Machine, ctx: &JobCtx) -> Result<Payload>   // ctx: material height, bed focus …
enum Payload { Text(String), Binary(Vec<u8>), Files(Vec<(String, Vec<u8>)>) }
fn file_ext(&self) -> &str
```

Today: `LaserPlugin::emit` (`crates/core/src/plugin.rs`, step 2) covers GRBL and xTool G-code and the X1 zip, and
`LaserPlugin::job_file` (step 3) every file a session sends; the X1 zip
(`xtool_v2::build_job_zip`), P-series bgcode (`xtool_p3::build_bgcode`), F2 Ultra `.xf` (`xtool_gs::build_xf`), BSL
(`bsl::encode_job`) and JCZ (`jcz::encode_job`) are built inside their sessions instead. All of them become `emit`,
so Save Machine Code, the preview and the job size limit (`MAX_MOVES`) treat every laser the same.

### 4.5 Estimate

```rust
fn job_overhead_s(&self, m: &Machine) -> f64     // X1 15 s, P-series 30 s
```

Today: `lib.rs` `generate` and `xtool_v2::job_overhead_s`. The host's estimate stays the base; progress by time
(§4.1) uses it.

### 4.6 Framing

`frame` in the session (§4.2), with `caps.frame` saying who builds it. Today: TS `frameJob` builds G-code for
GRBL / xTool D (with xTool's `M28` / `G92`), `build_frame_zip` with the red-dot offset for the X1,
`gs_frame_gcode` for the F2 Ultra, `bsl::encode_frame` and `jcz::frame_loops` loop until Stop.

### 4.7 Focus and Measure

`caps.measure` / `caps.auto_focus` and `Session::measure` (today: `Cmd::Measure` with a `MeasureHow`, step 4). The bed constants become device data (`focus` block in the
driver settings): `bedBelowFocus` (X1, today in the catalog's xTool profile), the F2 Ultra's bed height (today
`GS_BED_Z` in `laser.ts`), P-series bed lift values (today `xtool_p3::BED_FOCUS_V` etc.), BSL focus target.

### 4.8 Cameras

`caps.cameras` and `Session::camera`, answered with a photo event: the image plus how to straighten it
(`Identity` when the laser straightened it, `Grid` with the targets found, `Profile` with the device's camera data).
The host does the warping and the overlay (`crates/core/src/xcam.rs`, `CameraPanel`); the plug-in only takes the
picture. X1 extras (look at a spot, learn camera) are `CameraKind::Head` with a target.

### 4.9 Discovery

```rust
fn usb_ids(&self) -> &[(u16, u16, &str)]               // today usbscan.rs's table
fn probe(&self, link: &mut Link) -> Option<Found>      // banner / $I / machineInfo → model, firmware
fn network_ports(&self) -> &[u16]                      // today linktest's port list
```

The match from what a laser reports to a device stays data: the devices' USB ids, `grblBanner`, model names
(`devicesMatching`, `reportedModelPatch`).

### 4.10 Device Settings pages and macros

Stay data: device pages (`MakerPage`, PIDEV §11.6, including fields that send G-code), driver settings in the
descriptor, macros in the device. Built-in plug-ins may still register a custom tab (`registerDeviceTab`) where data
can't describe it (the galvo calibration); sandboxed plug-ins get data pages only, no UI code.

## 5. Phase 1: built in

Order (each step leaves PiLight working and tested):

1. **Capabilities in TS.** *Done 2026-12-06.* `capsFor(machine)` and `linkCaps(state)` in `src/lib/caps.ts`, from
   each driver descriptor's `caps` (and its options' `caps`: the P-series' `focus: bedLift`) in `pidev/drivers.ts`
   plus the device's camera data. They replace the Measure, own-focus, Auto focus, camera, upload and button-resumes
   checks in `laser.ts`, `MachineDialog`, `LaserPanel`, `CameraPanel`, `CameraAlign`, `HeadCamera`,
   `cameraRuntime` and the laser test's camera step. `GS_BED_Z` became the driver's `caps.bedZ` (7.62) with a
   device setting `bedZ` over it. `npm run test-devices` checks the new answers against copies of the old checks for
   every catalog laser on every link. Left for later steps: how a job is sent (`startJob`/`sendJob` key on
   family + link: step 3), jogging in the laser test, and the X1's `bedBelowFocus` and P-series lift values, which
   are still in the camera data and Rust (step 4).
2. **Rust plug-in registry.** *Done 2026-12-06.* `trait LaserPlugin` in `crates/core/src/plugin.rs` with one
   plug-in per driver id (grbl, xtool-v2, xtool-d, xtool-s1, jcz, bsl, ruida); `plugin_for(machine)` and
   `plugin_by_id` replace `output::driver_for(Controller)`. Behind it: the planning rules (`layer_for_job`,
   `min_overscan`, `rapid_feed`, `accel_for`), `job_overhead_s` and `emit`; `plan.rs`, `gcode.rs` and `lib.rs`
   no longer test the family. The app's driver list (`output_drivers`) gives each plug-in's id, so the G-code
   pane names the X1's plug-in instead of the D-series'. Checked with `examples/job_bytes.rs`: all 220 catalog
   lasers give the same output, preview, estimate and job file (X1 zip, P-series bgcode, F2 `.xf`, BSL, JCZ)
   before and after. Still in the sessions, for step 3: the session-built job files (`.xf`, bgcode, BSL, JCZ)
   and `send_xtool_v2_job`, which applies the X1 layer rule a second time before planning (with Overscan in %,
   its run-ups follow the capped speed while the preview's follow the layer's speed: left as it is so the X1's
   jobs don't change unseen).
3. **Sessions.** *Seams done 2026-12-06* (the user chose seams only, so nothing on the wire changes):
   `src-tauri/src/connect.rs` picks what to open and which session runs it by the laser's plug-in id and the
   connection kind (was `connect_inner`, by controller and family); `LaserPlugin::job_file(job, m, JobCtx)` builds
   what a session sends (X1 zip, P-series packed G-code, F-series `.xf`, BSL records, JCZ lists), and the sessions
   call it instead of the builders. `job_bytes` now fingerprints the plug-ins' `job_file`: all 220 catalog lasers
   unchanged. Checked on the virtual laser (connect, a job, disconnect); not on real lasers. Small differences:
   a USB galvo connection for a laser not on a BSL / JCZ card is refused (it fell through to the JCZ session), and
   a serial / TCP connection for a non-GRBL laser is refused before the port is opened. *Session trait done 2026-12-06:* `trait Session` in `src-tauri/src/session/mod.rs` is the `Cmd` set as methods
   (`line`, `realtime`, `job`, `frame`, `planned_job`, `planned_frame`, `measure`, `photo`, `look_at`,
   `learn_camera`, `prompt_ok`, `stop`), plus `poll` (send ahead, listen, keep alive) and `close` (leave the laser
   safe). A command a session doesn't take is ignored, as the loops did. One runner, `session::run`, owns the thread's
   loop: each command to its method, then `poll`; it ends on Disconnect or when a method or `poll` says
   `Next::Quit`, calls `close`, then tells the UI. (2026-12-12: `close` also stops a running job on the lasers PiLight feeds, and
   `main.rs` `end_all_sessions` runs it for every laser when PiLight quits. `LaserPlugin::no_rotary(m)`: why a
   driver's job files can't turn a rotary; its jobs are then refused. In the UI: `noRotary` in the driver's caps.)
   Every session is on it: GRBL (and the virtual laser), xTool D
   over Wi-Fi, xTool V2, BSL, JCZ (whose clean-up at disconnect is its `close`). The 790-line `run_xtool_v2` loop is
   now `session/xtool_v2/`: `mod.rs` (connect, pair, state, the small commands), `jobs.rs`, `measure.rs`,
   `photos.rs`, `events.rs` (what the laser reports); `is_gs()` stays inside it. The code moved as it was: the
   same requests in the same order, the same Console text. Tests (`session/runner_tests.rs`, a mock app from
   tauri's `test` feature, a dev-dependency only): a job and a Stop on the virtual laser through the runner, and a
   stand-in session for the runner's order, `Quit` and `close`. Not tried on the real lasers yet (X1, P3, F2 Ultra,
   ComMarker): one small job, a frame, Measure and a photo on each before calling it done. *Real-laser checks:* X1 passed 2026-12-06 (saved pairing, red-dot frame, tiny job, Measure, photo, Stop; the photo was ~2 mm off, fixed with the Camera panel's Fine-tune: calibration drift, the camera values are unchanged); P3 passed 2026-12-06 (connect, tiny job, Measure with the lift, lid-camera photo, Stop; photo fine-tuned −0.4 / −0.5 mm); F2 Ultra passed 2026-12-06 (connect, looping frame, tiny job, Measure at the center, photo); F2 Ultra UV passed 2026-12-06 over Wi-Fi (first time on Wi-Fi; frame, tiny job, Measure and photo, the last two also firsts on the UV). It found an older bug in `gs_motion_gcode`: a design starting exactly at the field's center (the planner's start) lost its first jump and burned a line from the corner where the job parks the beam; fixed (the writer jumps whenever the beam isn't where the cut starts) and burned right after; ComMarker Omni 1 (JCZ) passed 2026-12-06 (connect, looping frame, tiny job, Disconnect during a frame turned the beam off: the session's `close`); Sculpfun (GRBL, USB) passed 2026-12-06 (connect, tiny job, Stop, Console). ComMarker COX (BSL) passed 2026-12-06. Every laser kind on the shop Mac has now run on the new runner. Still as before: the
   session's upload path follows the protocol the laser answered with (`gs`) while the file follows its device data
   (the same for every catalog laser). *Plug-ins connect themselves, 2026-12-06:* `connect.rs` no longer starts
   sessions by name: each plug-in's `Connect` (next to its session) says which connection kinds it opens for a
   laser and starts its session; `connect::route` picks by plug-in id, and the refusals for a kind no plug-in takes
   are the app's. The routing test compares every preset with every controller, family and connection kind
   against a copy of the old table (same session or the same message). The xTool D plug-in's check that a laser is
   really a D-series (`family`) is inside its connector. Checked on the virtual laser (connect, a job,
   disconnect); nothing on the wire changed. Phase 1 is done. *X1 double cap fixed 2026-12-06:* `send_xtool_v2_job` used to apply the X1 layer rule
   before planning and the planner applied it again, so a layer's Overscan % was taken of the capped 600 mm/s on
   the laser but of the layer's own speed in the preview, estimate and frame. Now the planner takes the % of the
   speed the laser runs the layer at (`layer_for_job`), `send_xtool_v2_job` just plans, and the Overscan field asks
   `min_overscan` (now `api.layerRun`: the run speed and the minimum). The X1's bytes are unchanged (the
   `x1_overscan_pct` test plans both ways at 0–40 %; `job_bytes` unchanged for all 220 lasers); what changed is
   that the preview now shows what was sent.
4. **Cameras and Measure** behind `Session::camera` / `measure` with the photo / height events. *Measure seam done
   2026-12-06:* a Measure request says how (`MeasureHow`: `atPoint` with the device's dot level, `center` with the
   bare-bed lift, `bedLift`, `sensor`), built by `measureHow(capsFor(m))` in `src/lib/caps.ts`; the xTool session
   picks its branch from it instead of from its `focus` option, and the one number that meant three things
   (`bed_below_focus`) is gone. A request the laser doesn't answer to is refused with a message. Same values on
   the wire for every catalog laser (checked in `test-devices`); not tried on the lasers. Cameras stay as they are:
   which photo call is used follows the protocol the laser answered with (the M1 / M2 take the X1's photo path
   though PiLight shows them a field camera), which belongs inside the xTool plug-in's session, as §4.2 says of
   `is_gs()`. The P-series lift values (`xtool_p3::BED_FOCUS_V`, `APPROACH_MARGIN`) stay in its protocol code.
5. **Discovery** tables into the plug-ins. *Done 2026-12-06.* The galvo cards' USB ids and the network ports
   (xTool V2 28900, xTool D 8080, GRBL 23) are `LaserPlugin::usb_ids` / `network` (`usb_device`,
   `network_finds`); `usbscan.rs` and `linktest.rs` (Look on the network, the connection checker) read them, and
   keep the checks that talk to what answered, by connection kind (`linktest::check`: a V2 ping, a D-series
   model request, GRBL `$I`). The connection types and physical links each laser offers (`connKindsFor`,
   `linksFor`) come from the driver descriptors' `connect` (`ownDriver(m)` in drivers.ts; lasers on no driver get
   `DEFAULT_CONNECT`). Tests: the ports and their order as before (Rust); the connection lists against copies of
   the old checks for every catalog laser and built-in profile, also as virtual, file-only, on no family and with
   the other motion (`test-devices`). Serial-port probing (`probe.rs`, GRBL `$I` at the usual speeds) is GRBL's
   own and stays as it is.

Each move is checked on the lasers PiLight has been tried on (X1, F2 Ultra, P3, ComMarker Omni 1, the virtual lasers)
before the old path is deleted; the laser runs only on the user's say-so.

## 6. Phase 2: sandboxed plug-ins (parked)

### 6.0 Parked out of the app (the user, 2026-12-06)

The user: "So we're going to haul a lot of baggage around on the the off-chance that a manufacturer wants to create
a plugin?? … they will be 0.1% of all users." The runtime added about 1.7 MB per architecture to a release build
(about 10% of the Mac download), plus a "Runs with" choice every G-code laser's Device Settings showed. So PiLight
ships **without** plug-in support:

- `crates/plugin-host` and `plugins/sample-stream` stay in the repo, built and tested by `cargo test --workspace`
  (the sample on the GRBL emulator, the misbehaving plug-ins). Nothing in `src-tauri` uses them: the app doesn't
  link wasmi.
- The app's plug-in session (`src-tauri/src/session/wasm.rs`, tested on the virtual laser) was removed from main;
  it is in commit dc85ad6. Step 2 (a laser runs with a plug-in: Device Settings ▸ Controller ▸ Runs with, Install
  Plug-in…, a device's `driver.settings.plugin`, installed plug-ins in `<app data>/plugins/<id>/`) is on the branch
  `parked/plugin-picker` (commit 7b066c8), never on main; §6.2 below describes it.
- **If a manufacturer asks** (the user, 2026-12-06): give them **PiLight for Developers**, a separate version of
  the app with plug-in support built in (the name is the user's), not the regular PiLight. Otherwise, a plug-in runner downloaded on demand (a
  small helper program fetched the first time someone installs a plug-in; PiLight relays the laser's link to it)
  keeps it out of everyone else's copy. Both need the same ABI (§6.1), so a plug-in written now still works.

- **What it is:** a WebAssembly module (wasmtime) implementing the same interface, with a small manifest (id,
  version, the driver ids it serves, `pluginApi` version, USB ids, network ports).
- **What it can do:** only call host functions: read / write its link, emit events, ask the user a question (shown
  by PiLight), log to the Console. No files, no network beyond its link, no clock beyond what the host gives, memory
  and time limits; Stop closes the link if the plug-in doesn't answer.
- **How it arrives:** listed in PiLight's signed online list (docs/PIDEV.md §10.1, the PiLight-devices repo) with
  its size and SHA-256, like a device package, after review. A device names a plug-in by driver id and version
  range; PiLight offers to install it, never silently.
- **Where it stops:** no UI code (pages are data), no access to the design or other lasers, no firing outside
  host commands (§3).

### 6.1 Step 1 (built 2026-12-06, in the repo, not in the app): the host and a sample plug-in

- **Runtime: wasmi** (the user chose it 2026-12-06 over wasmtime): a pure-Rust interpreter, small, quick to build,
  runs on every platform, counts instructions. Plug-ins mostly talk to a link and planning stays in PiLight, so an
  interpreter is fast enough.
- **`crates/plugin-host`** (`pilight-plugin-host`, no Tauri): loads a module, links it to an `Io` (its link, the
  Console, status, progress) and runs its exports under the limits. The ABI (version 1) is documented at the top of
  its `lib.rs`: exports `pilight_api`, `pilight_alloc`, `memory`, `poll` (required), `open`, `line`, `job`, `stop`,
  `close`; imports from module `pilight`: `link_write`, `link_read`, `console`, `status`, `progress`, `job_done`. A
  module importing anything else (WASI files, sockets) doesn't load. `plugin.json` (`Manifest`): id, name, version,
  `pluginApi`, `drivers`, `wasm` (a file name next to it).
- **Limits:** 64 MiB of memory (a bigger `memory.grow` fails), 50 M instructions and 2 s per call (1 s for `stop`),
  64 KiB per message. A plug-in that breaks a limit, traps, points outside its memory or sends unreadable JSON is
  stopped for good (`Fault`); the session says why in the Console and closes the link.
- **Firing (§3 rule 2) is enforced:** `link_write` works while the plug-in handles a host command (`open`, `line`,
  `job`, `stop`, `close`) and in `poll` only while a job PiLight gave it runs (from `job` until it calls `job_done`
  or the user stops). Otherwise it is refused (-2) and the Console says so once. Stop always works: if `stop` fails,
  the link closes.
- **Sample:** `plugins/sample-stream` (Rust, built with `npm run build-plugins` to `plugin.wasm`, 46 KB, committed
  so the tests don't need the wasm32 target): streams G-code a line at a time, waiting for each `ok`; Stop sends a
  GRBL soft reset. Its `src/pilight.rs` is the ABI's Rust side, for manufacturers to copy. Building it needs
  `rustup target add wasm32-unknown-unknown`.
- **In the app (removed, §6.0):** `src-tauri/src/session/wasm.rs` (commit dc85ad6): `WasmSession` (a `Session`)
  and `run_plugin`, tested with the sample on the virtual laser (a job runs to the end and burns, Stop mid-job, a
  module that won't load).
- **Tests:** `cargo test -p pilight-plugin-host` (the sample on the GRBL emulator; misbehaving plug-ins written as
  WebAssembly text: endless loop, endless waiting on the link, writing with no job, a `stop` that never returns,
  traps, wild pointers, bad JSON, too much memory, wrong API, missing exports, WASI imports).

### 6.2 Step 2 (built 2026-12-06, parked on branch `parked/plugin-picker`): a laser runs with a plug-in

Never on main. The user and a device could both pick one: Device Settings ▸ Machine ▸ Controller ▸
"Runs with" (PiLight's own driver or an installed plug-in), Install Plug-in… (a plug-in's `plugin.json`, loaded
first to check it) and Remove; a GRBL device's `driver.settings.plugin`; `Machine.plugin`; `connect::with_plugin`
over USB, the network or the virtual laser; installed plug-ins in `<app data>/plugins/<id>/`
(`src-tauri/src/plugins.rs`). Only G-code lasers; no pause, no planned jobs, a frame runs as a job. Tested in Rust
and test-devices, never seen on screen.

Next steps if this is ever picked up (in *PiLight for Developers*, §6.0, not the main app): a laser names a sandboxed plug-in (a device's driver id served by an installed plug-in, plus a TS driver
descriptor for it from data), installing one from a file (then from the signed list, §6 "How it arrives"), pause /
resume, frames and planned jobs in the ABI, and the plug-in's own Device Settings data pages.

## 7. Places that key on names today

To clear in Phase 1 (from a survey on 2026-12-06):

- ~~`xtoolProfileFor(m)` used as a capability~~: now only inside `capsFor` (as the device's camera data).
- ~~`family == "xtool-v2"` in `plan.rs`, `lib.rs`, `output.rs`~~ (step 2); ~~`controller` / `family` checks across the
  UI~~ (*cleared 2026-12-06*). They are driver capabilities in `DriverCaps` (read through `capsFor`): `jog`,
  `grblCommands` ($ settings read on connect, $H, macros, the G-code tab, the USB speed probe), `headOrigin` (frames
  start with G92 at the head), `homeFirstSwitch`, `buttonStart`, `lastJob`, `recorder` ("xtool" / "grbl"),
  `powerKnown`, `corFile`. Or they are driver data: `label`, `makerApp`, `galvoCard`, `note`, whether `baud` is one of
  its settings, and its Laser source field (two sources in one head). Two link capabilities moved too: `linkCaps().plannedJob`
  (Start and Frame hand the session the planned job, only on a connection the laser's driver offers) and
  `familyFor` / `fitsFound` in connKinds.ts (an xTool found answering on its other protocol switches to it). Test:
  `test-devices` compares each with a copy of the old check, on every catalog laser and built-in profile, with the
  other motion and every laser kind, and on every connection each one offers. Small differences: the Add Laser
  summary names a BSL card "BSL" (was "EZCAD") and a JCZ "JCZ (EZCAD)". An xTool on no protocol family gets no xTool
  capabilities (it can't connect anyway). Left as they are: Ruida's
  recorder (by its controller; the driver came 2026-12-14), the device-file reader / writer's per-driver settings
  (now keyed on `galvoCard` and the driver's `camera` setting; GRBL is the plain case), LightBurn import
  (`lbdev.ts`, LightBurn's names), the JCZ default-delay migration (`machineSettings.ts`) and the xTool start
  profile for shared lasers (`sharedLasers.ts`).
- ~~`GS_BED_Z` constant in `laser.ts`~~: driver data (step 1).
- `knownLasers.ts` (maker + model patterns → facts such as laser kind): stays as import help for files that don't
  say, but devices should carry the facts.

## 8. Open questions

- ~~Phase 2 runtime~~: wasmi (the user, 2026-12-06), §6.1.
- Review: who reviews a manufacturer's plug-in before it is listed, and whether manufacturers can list updates
  without a PiLight release (probably yes, as for devices).
- Whether a manufacturer can take over a built-in plug-in's maintenance (PIDEV §6.4 allows it for drivers).
