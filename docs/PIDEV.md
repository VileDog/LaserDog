# PiLight laser device packages (`.pidev`) — draft specification

Status: **draft for discussion** (2026-12-05). Nothing here is built yet. Format version: `pidev: 1`.

For a laser whose protocol PiLight doesn't speak yet, see [DRIVER-TUTORIAL.md](DRIVER-TUTORIAL.md).

A `.pidev` file describes one laser product completely enough for PiLight to set it up, show the right layer fields with the right ranges, drive it through one of PiLight's controller drivers, and start the user off with the manufacturer's materials, settings pages and corrections. Anyone can write one: a manufacturer for its lasers, a user for a laser nobody has added yet, or PiLight's own developers for the lasers PiLight ships with.

## 1. Why

Before devices (until 2026-12-06), a laser was spread over several places in PiLight's code: a Rust preset (`machine.rs`), a catalog entry with a patch (`laserCatalog.ts`, `galvoLasers.ts`, `grblLasers.ts`), lens files (`src/lib/lensFiles`), manufacturer material tables, manufacturer Device Settings pages (`deviceTabs.ts`), and rules in the layer pane that switch fields on by controller, family and kind (`jcz`, `twoSources`, `airLevels`, `fixedPower` in `LayersPanel.tsx`). Adding a laser means a code change and a release, and it is easy for one laser to end up borrowing another's settings.

A device package turns all of that into one data file per laser:

- **Drivers are services; devices are data.** A driver (GRBL, xTool V2, JCZ, BSL, Ruida) knows how to talk to a controller and what it can send. A device says which driver, which of its fields, what ranges, which corrections. No device refers to another device.
- **PiLight doesn't interpret field values.** It shows the fields the device asks for, keeps each value within the device's min / max, and the driver sends it as set. The laser's source knows its job.
- **Manufacturers and users can add lasers without a PiLight release.** Drop a file in, or import it, and the laser joins Add Laser's manufacturer / model lists.
- **Easier to verify.** A device is reviewed as one readable file. A test can load every shipped device and plan a job on each.

Most files will be small. A generic GRBL diode laser is a dozen lines. A galvo like the ComMarker Titan 1 carries its lens field, correction tables, frequency and pulse ranges, and the manufacturer's material library.

## 2. What PiLight already has to build on

| Piece in this spec | Exists today as |
| --- | --- |
| Device metadata, power choices, variants (lenses) | `CatalogModel` (`model`, `powers`, `group` / `variant`, `verified`, `note`) |
| Machine parameters | `Machine` / `GalvoSettings` (Rust `machine.rs`, TS `types.ts`) |
| Manufacturer Device Settings pages, as data | `MakerPage` / `MakerSection` / `MakerField` (`deviceTabs.ts`), values in `Machine.makerSettings` |
| Manufacturer material library | `CatalogModel.makerMaterials` (by watts), `SharedMaterial` |
| Lens corrections | `GalvoSettings.cor` (EZCAD `.cor` reader in `jcz.rs`), `GalvoSettings.correction` (PiLight's field calibration) |
| Reading manufacturer files | `jcz::MarkCfg` (EZCAD `markcfg`), `.cor`, LightBurn `.lbdev` / `.lbvendor` / `.lbzip` (`lbdev.ts`, `lbvendor.ts`) |
| A laser written out as a file | Share This Laser (`sharedLasers.ts`), contributed lasers (`src/lib/contributed/*.json`) |
| Find my Laser matching | USB card numbers, GRBL banner (`guessMaker`), network family |

So `.pidev` mostly gives these a single, documented, versioned home.

## 3. The file

A `.pidev` is always **a zip** (deflate-compressed), even for a laser that needs nothing but its description:

- `device.json` at the zip's root, plus any files it refers to: correction tables, the manufacturer's own setting
  files, pictures, material libraries.
- Paths inside `device.json` are relative to the zip's root and may not leave it (`..` and absolute paths are
  refused).
- Limits: 32 MB per package, 2,000 files, no nested zips.

One form means one way to read it, a device can gain a picture or a materials file without changing format, and
the manufacturer's correction tables and material libraries compress well. A GRBL laser's package is about 1 KB.
`device.json` itself stays plain, readable JSON: unzip the package (or rename it to `.zip`) to read it.

**Unpacked device folders.** PiLight's loader also accepts a folder laid out like the zip (`device.json` at its
top). That's for development and for source control: PiLight's repo keeps each shipped device as a folder, such
as `devices/com.commarker.titan1/`, so pull requests show readable changes, and the build packs each one into a
`.pidev`. A manufacturer can work the same way. The Laser Device Editor always saves a zip.

## 4. `device.json`

Everything is optional unless marked **required**. Units: mm, mm/s, %, kHz, ns, µs, W.

```
{
  "pidev": 1,                                  // required: format version
  "id": "com.commarker.titan1",                // required: stable id, reverse-domain style, never reused
  "version": "1.0.0",                          // required: this file's version (semver); newer replaces older
  "manufacturer": "ComMarker",                 // required
  "model": "Titan 1",                          // required
  "author": "ComMarker",                       // who wrote the file (a manufacturer, a user, "PiLight")
  "license": "CC-BY-4.0",
  "about": "60–200 W MOPA galvo, JCZ (EZCAD) card",
  "image": "titan1.png",                       // in the zip
  "supportUrl": "https://…",
  "app": "ComMarker Studio",                   // the manufacturer's own app (named in the laser test); LightBurn if not given
  "verified": false,                           // true only once run on a real laser with PiLight

  "laser": {                                   // what the laser is
    "kind": "mopa",                            // required: diode | co2 | fiber | mopa | uv
    "motion": "galvo",                         // required: gantry | galvo
    "watts": [60, 100, 200],                   // power choices; the first is the default
    "spot": 0.03,
    "workArea": { "x": 110, "y": 110, "origin": "center" },
    "maxHeight": 0,
    "features": { "zAxis": true, "rotary": true, "airAssist": false, "camera": false, "autoFocus": false }
  },

  "driver": {                                  // required: which PiLight driver, and that driver's own settings
    "id": "jcz",                               // grbl | xtool-v2 | xtool-d | jcz | bsl | ruida | topwisdom | trocen
    "minDriverVersion": 1,                     // refuse to load on a PiLight whose driver is older
    "settings": { … }                          // checked against the driver's schema (§6)
  },

  "connect": {                                 // every way it can connect; the user picks and can switch (§4.1)
    "start": "usb",                            // the link Add Laser sets up first
    "usb":  { "ids": [{ "vid": "0x9588", "pid": "0x9899" }] }
  },

  "layerFields": { … },                        // §5
  "corrections": { … },                        // §7
  "variants": [ … ],                           // §8
  "settingsPages": [ … ],                      // MakerPage, exactly as deviceTabs.ts
  "materials": { … },                          // §9
  "macros": [ … ]                              // the manufacturer's starting macros (kept apart from the user's)
}
```

### 4.1 Connections

Many lasers can connect more than one way, and the user may change their mind later. An xTool starts on USB, and
the user may move it to Wi-Fi a month later. So the device lists **every link it supports** and how each one works,
and the link in use is **the user's choice**, not part of the device.

```
"connect": {
  "start": "usb",                                   // what Add Laser sets up first; default: the first link listed
  "usb":      { "ids": [{ "vid": "0x…", "pid": "0x…" }], "baud": 115200 },   // ids illustrative
  "wifi":     { "discover": { "family": "xtool", "nameStartsWith": "F1" },
                "setupVia": "usb",                  // its Wi-Fi is joined over USB or the manufacturer's app first
                "note": "Join the laser to your Wi-Fi in xTool Studio or over USB first." },
  "ethernet": { "port": 8080 },
  "file":     { "extension": "gc" },                // jobs saved to a file or card instead of sent live
  "grblBanner": ["D10"],                            // GRBL only: text in the welcome / $I that names this laser
  "reportsAs": ["GS004"]                            // what the laser answers when asked its model (a newer xTool's machineType)
}
```

- **Links**: `usb`, `wifi`, `ethernet`, `file`. Each key present is a link the laser has. Its block holds only
  what PiLight needs to find and open it: USB ids and baud, or network discovery hints and a port.
- **The driver must support the link.** Each driver's descriptor lists its links (§6). A device can't offer a link
  its driver can't speak, so the file is refused rather than failing on the user's first job.
- **The chosen link and address are the user's.** `machines.json` keeps them with the laser (today's `link`,
  `connKind` and `address`), like any other user change (§10). A device update never moves the user to another link.
- **Switching keeps everything else.** Device Settings ▸ Connection offers the device's links. Changing it keeps the
  laser, its settings, materials, corrections and every layer value; only how PiLight reaches it changes. It's the
  same laser, not a new one.
- **`setupVia`** says a link needs setting up through another one first, such as joining Wi-Fi. PiLight shows the
  `note` and, where the driver can do it, offers to do the setup over the current link.
- **Find my Laser looks on every link.** If it finds a laser the user already has, on a link other than the one
  saved, it offers to switch that laser to it instead of adding a second copy. Drivers that can read a serial
  number use it to tell that it's the same laser.

## 5. Layer fields

Every driver publishes the **layer fields it can send** (§6) with sensible defaults. The device file only says what differs: fields to hide, fields to add from the driver's optional list, and ranges.

```
"layerFields": {
  "hide": ["airAssist", "zOffset"],            // standard fields this laser doesn't use
  "show": ["frequency", "qPulse"],             // optional fields the driver offers, switched on
  "ranges": {
    "speed":     { "min": 1,  "max": 10000, "step": 1,   "default": 1000 },
    "power":     { "min": 0,  "max": 100,   "default": 50 },
    "frequency": { "min": 1,  "max": 4000,  "step": 5,   "default": 40 },
    "qPulse":    { "min": 2,  "max": 500,   "step": 1,   "default": 200, "hint": "Pulse width (shorter for color marking)" }
  },
  "custom": [                                  // new fields, only where the driver has a way to send them (§6.2)
    { "key": "fan", "label": "Fan", "kind": "number", "unit": "%", "min": 0, "max": 100, "default": 100,
      "send": { "gcodeBefore": "M106 S{fan*2.55}" } }
  ]
}
```

Rules:

- Most fields (speed, power, passes, interval, overscan, tabs…) show on every laser. The laser-specific ones
  (`frequency`, `qPulse`, `laserSource`, `airLevel`, `zOffset`, `zStep`, `wobble`) show only where the driver lists
  them, for all its lasers or by kind and motion (`when`: the xTool V2 driver adds frequency and wobble to its
  galvos, and Q-pulse and laser source to its MOPA galvo), or the device `show`s them. Z fields come with
  `features.zAxis`. Then the device's `hide` applies.
- Built (2026-12-06): the layer pane, the material test and the material library ask `layerFieldsFor` (in
  `src/lib/pidev/layerFields.ts`) instead of checking controllers. A test checks it shows every catalog laser the
  same fields as before.
- For galvos, `ranges.frequency` is the card's frequency range and `ranges.speed.max` its top speed, so they're
  given once, here, and not again in the driver settings.
- Before a job is sent, every value is held to its range. Out-of-range values are sent at the limit, and Start says
  which ones (a message and a console line). PiLight doesn't change values for any other reason.
- `ranges` can narrow a driver's limits, never widen them (the driver's are what the controller accepts).
- Standard field keys: `speed`, `power`, `powerMin`, `passes`, `interval`, `scanAngle`, `overscan`, `bidir`, `dither`, `airAssist`, `airLevel`, `zOffset`, `zStep`, `frequency`, `qPulse`, `laserSource`, `wobble`, `crosshatch`, `tabs`, `overcut`, `leadIn`, `perforate`… (the `Layer` struct's fields; the spec's appendix lists them). Today's hard-coded rules become device data, e.g. the Omni 1's `"hide": ["power"]` replaces `fixedPower`.

## 6. Drivers (PiLight's side of the contract)

Drivers stay code in PiLight, so a device file can't add new behaviour on its own. Each driver publishes a **descriptor**:

```
{
  "id": "jcz", "version": 1, "name": "JCZ (EZCAD) galvo card",
  "motion": ["galvo"], "kinds": ["fiber", "mopa", "uv"],
  "links": ["usb"],                                          // the links this driver can speak (§4.1)
  "layerFields": {
    "default":  ["speed", "power", "passes", "frequency", "interval", "scanAngle", "crosshatch", "wobble"],
    "optional": ["qPulse"],                                  // a device turns these on with "show"
    "limits":   { "frequency": { "min": 1, "max": 4000 }, "qPulse": { "min": 1, "max": 65535 }, "power": { "min": 0, "max": 100 } }
  },
  "settings": { "$schema": "…" },                            // JSON Schema for driver.settings
  "custom": []                                               // how custom layer fields can be sent, if at all
}
```

### 6.1 Driver settings, per driver

| Driver | `driver.settings` holds |
| --- | --- |
| `grbl` | `sMax`, `maxRate`, `accel`, `baud`, `dynamicPower`, `arcFitting`, `homeOnConnect`, `zReverse`, `gcode` (header / start / end, air on / off, after each rapid move). Gantries, and galvos whose controller takes G-code and moves its own mirrors (WeCreat Lumos, Longer Nano); diode, CO2 and fiber |
| `xtool-v2` / `xtool-d` | `profile` (§6.3), its options (`rasterRules`, `jobFormat`, `jobStart`, `camera`, `focus`), `homeFirst`, camera and Measure data (today's `XtoolProfile`), red-dot offset |
| `jcz` | `maxRate` (top travel speed, mm/min, for time estimates), `fieldSize`, `galvo2IsX`, axis `reverse` / `scale`, `offset` / `angle`, delays, jump speeds, `frameSpeed`, `maxSpeed`, `tickle`, `fpk`, red-dot settings |
| `bsl` | the same galvo block as `jcz`, plus `pwm` |
| `ruida` | `maxRate`, `accel`, `homeOnConnect`, and its options: `jobStart` (`panel`: Start stores the job and the laser's panel starts it; `run`: the laser runs it as it arrives) and `magic` (`auto`, or the controller's scrambling key as two hex digits). CO2 gantries on the network; a prototype |
| `topwisdom` | `maxRate`, `accel`. CO2 gantries with a TopWisdom controller. PiLight saves `.out` files for a USB stick and can't connect (`connect`: `file` only); a prototype |
| `trocen` | `maxRate`, `accel`. CO2 gantries with a Trocen controller. PiLight saves `.ud5` files for a USB stick and can't connect (`connect`: `file` only); a prototype |

### 6.2 Custom layer fields

A device can add a layer field only when its driver says how it gets to the laser:

- **`grbl`**: G-code templates around the layer (`gcodeBefore` / `gcodeAfter`), with `{key}` and simple arithmetic. This covers fans, extra air valves, accessory outputs, Z moves and the like.
- **`jcz` / `bsl`**: none for now. Their card commands are fixed, and new ones need driver code.
- **`xtool-v2`**: none for now.

The start and end of each job (`driver.settings.gcode`: header, start, end, air on / off, and `afterRapid`, lines
after every rapid move as LightBurn's rapid-move template allows: WeCreat's M16) take any G-code, as the
user can type in Device Settings ▸ G-code (the user, 2026-12-06). Templates that fill in values from fields (custom layer
fields, page fields) are limited to what a layer needs:

- **Allowed**: air, fan and accessory outputs (M-codes such as `M7`/`M8`/`M9`, `M62`–`M65`, `M106`/`M107`),
  dwell (`G4`), and Z moves. The exact list is part of the `grbl` driver's descriptor.
- **Refused**: `$` commands and anything else that changes the controller's own settings (`$$` values such as
  limit switches, steps/mm or max rates), firmware or EEPROM commands, and anything not on the allowed list.
  A device whose templates use them is refused on import with the offending line named.
- On import they're shown in plain words ("turns on output 2", "moves Z down 1 mm"), with the raw G-code
  available beneath (§12).

### 6.3 One driver, many models: profiles and options

Lasers from one manufacturer often share a protocol but differ inside. An xTool P3 needs its lid opened for a
camera photo, sends jobs in a different format and measures focus differently from an X1. Those differences are
**driver code**, kept inside the driver, and a device chooses among them by name:

- **Profiles.** A driver's descriptor lists the profiles it has code for (for `xtool-v2`: `x1`, `p3`, `f1`, `p2s`…).
  The device picks one: `"driver": { "id": "xtool-v2", "settings": { "profile": "p3" } }`.
- **Options.** Where a difference is really a choice, the driver publishes it as an option with a default from each
  profile: `camera.capture` (`auto` | `lidOpen`), `focus` (`measure` | `ir` | `manual`), `jobFormat` (`gcode` |
  `bgcode`). A new model that combines things the driver already does is then only a `.pidev`, with no release.
- **The driver never checks manufacturer or model names.** It branches on the profile and options alone, so a
  device file is the only place a model is described.
- **New behaviour means driver code.** The descriptor gains the profile or option, and devices that use it set
  `minDriverVersion`, so an older PiLight refuses them cleanly instead of misbehaving.
- **Measured data is a file.** The X1's camera targets, red dot and Measure data are `driver.settings.camera`, a
  JSON file in the package.
- **Screens stay general.** Behaviour comes from the driver or the laser itself. The P3 already works this way:
  the laser asks for the lid to be opened, and PiLight shows its general "the laser needs you to do something"
  prompt, so the camera screen knows nothing about P3s.

The same pattern fits JCZ (whose settings such as `galvo2IsX` and `fpk` already work like options) and GRBL
variants (grblHAL, FluidNC).

**As built (2026-12-06).** The `xtool-v2` descriptor publishes six options, each with a default. The `p2` and `p3`
profiles set their own; every other profile takes the defaults.

| Option | Values (default first) | `p2` (P2, P2S) | `p3` | Used by |
|---|---|---|---|---|
| `rasterRules` | `x1`, `pSeries` | `pSeries` | `pSeries` | the planner: run-ups, accelerations per layer, start / end time, the X1's raster speed cap |
| `jobFormat` | `xf`, `gcode` | `gcode` | `gcode` | the session: an `.xf` job or one packed G-code file |
| `jobStart` | `liftTable`, `upload` | `upload` | `liftTable` | the session: how a G-code job is sent |
| `camera` | `auto`, `lidOpen`, `overview` | `overview` | `lidOpen` | the session: which camera a photo comes from |
| `focus` | `measure`, `bedLift` | `bedLift` | `bedLift` | Measure: the laser's own, or the IR sensor with the bed raised |
| `passes` | `inJob`, `repeat` | `inJob` | `inJob` | the planner: every pass written into the job, or one pass and the layer's repeat count (the `f2-ultra` and `f2-ultra-uv` profiles: `repeat`, 2026-12-08) |
| `jobZ` | `none`, `focus` | `none` | `none` | jobs: with the `zAxis` feature, the head moves between passes and layers, from where Measure focused it (the `f2-ultra` and `f2-ultra-uv` profiles: `focus`, 2026-12-17) |

- A device may choose differently with `driver.settings.options` (checked against the descriptor). The Laser Device
  Editor shows each option on its Driver page and writes only those that differ from the profile.
- A laser keeps its `profile` and full `options` (`Machine.options`, in Rust too). The Rust planner reads
  `rasterRules`, and the xTool session gets the options when it connects. Neither looks at model names any more:
  `is_p_series`, `p_family` and the app's `isPSeries` are gone.
- Lasers saved earlier get their device's options at start (`fillDriverOptions`), or else the profile their model and
  settings fit best. These join the device's remembered values (§10), so they don't show as the user's changes.
- An xTool added by hand reports its model when it connects. If a catalog device has that model, the laser takes
  that device's profile and options (`reportedModelPatch`); the match uses the devices' model names, not names
  written into the driver. The session uses the new options from the next connection.

### 6.4 No code in a `.pidev`

A `.pidev` is data only, and stays that way. A manufacturer that needs behaviour PiLight's drivers don't have
works on the driver itself: it can contribute to it, or take over maintaining its own driver and add whatever it
needs there. Drivers are reviewed, built and tested with PiLight on every platform; code shipped inside device
files would not be. A driver's code is its plug-in (docs/PLUGINS.md), built into PiLight. Separate sandboxed
plug-ins are parked out of the app (PLUGINS §6.0): if a manufacturer asks, they'd run in a separate *PiLight for
Developers*. Either way, never inside a `.pidev`.

## 7. Corrections

```
"corrections": {
  "lens": {                                    // galvo lasers
    "fieldSize": 122.5,
    "cor": "lens/110.json",                    // the lens corrections table, PiLight's JSON form {unitsPerMm, dx, dy}
    "calibration": "110mm/pilight-cal.json"    // optional: a PiLight field calibration measured on top
  },
  "scale": { "x": 1.0, "y": 1.0, "skew": 0 }   // gantry lasers: small scale / squareness fixes, if needed
}
```

(Built so far: the JSON form. Reading the manufacturer's EZCAD `.cor` and `markcfg` straight from the package,
below, comes later.)

A manufacturer can ship its own files as they are. `"import"` names files PiLight already knows how to read, so nobody has to retype them:

```
"import": [
  { "format": "ezcad-markcfg", "file": "110mm/markcfg7" },  // fills driver.settings and corrections.lens
  { "format": "ezcad-cor",     "file": "110mm/jcz110.cor" },
  { "format": "lightburn-clb", "file": "materials/Titan1-60W.clb", "watts": 60 }
]
```

Explicit values in `device.json` win over imported ones. Formats PiLight reads today: `ezcad-markcfg`, `ezcad-cor`, `lightburn-lbdev`, `lightburn-clb`.

## 8. Variants

One product often comes in versions: lenses, sources, powers. Variants are versions of **this** device, each changing only what differs. They never point at another device.

```
"variants": [
  { "id": "110", "label": "110 mm lens", "default": true,
    "set": { "laser.workArea": { "w": 110, "h": 110 }, "corrections.lens": { "fieldSize": 122.5, "cor": "110mm/jcz110.cor" } },
    "materials": "110" },
  { "id": "200", "label": "200 mm lens",
    "set": { "laser.workArea": { "w": 200, "h": 200 }, "corrections.lens": { "fieldSize": 220, "cor": "200mm/jcz200.cor" } },
    "materials": "200" }
]
```

`set` takes dotted paths. An object merges into what's there (so `"driver.settings": {…}` adds settings), anything
else replaces it. This replaces today's `group` / `variant` pairs of catalog models. Add Laser asks which version you have, and still offers to add the others too.

## 9. Materials

```
"materials": {
  "source": "ComMarker",                       // default for sets without their own
  "sets": {
    "110": { "source": "ComMarker's LightBurn library for the 110 mm lens",
             "byWatts": { "60": "materials/110-60W.json", "100": "materials/110-100W.json" } },
    "200": { "byWatts": { "60": "materials/200-60W.json" } }
  }
}
```

A variant names its set (`"materials": "110"`); a device without variants uses the set named `default`. Each file is a list of `SharedMaterial` entries (material, thickness, name, `cut`, layer settings, notes; `cut: true` marks a line setting that cuts through, and a line setting without it counts as a cut when its name says so), or a LightBurn `.clb` through `import`. Settings hold only what differs from the layer defaults. They go into the new laser's library tagged with the manufacturer as the source, and stay apart from the user's own settings.

## 10. Where devices come from, and updates

| Source | Where | Notes |
| --- | --- | --- |
| Shipped with PiLight | `devices/<id>/` folders in the repo, packed into `.pidev` files at build time | reviewed in pull requests |
| Installed by the user | `devices/` in PiLight's app data folder | Drag a file onto the window |
| Made in PiLight | the Laser Device Editor (§11), from scratch, a LightBurn file or a laser already set up | saved as a `.pidev` in app data, and can be saved to a file to share or ship |
| Shared | Share This Laser writes a `.pidev` | sent to PiLight or saved as a file |
| PiLight's online list | a public repo (`PiLight-devices`), signed by PiLight (§10.1) | Look Online…, only when asked |

- When two have the same `id`, the higher `version` wins. A user-installed file beats a shipped one of the same version.
- **The user's changes are kept apart from the device.** A laser in `machines.json` records the device `id`, its version and variant, plus only the settings the user changed. When the device file is updated, the user gets the manufacturer's new values everywhere they haven't changed something, and Device Settings can show "manufacturer's value" next to anything they did. The manufacturer's macros and materials work the same way. This is what the 2026-12-01 macros note asked for.
- A user's laser keeps working if its device file goes away: PiLight keeps a copy of the device it was set up from.

**As built (2026-12-06, `src/lib/pidev/deviceUpdates.ts`):**

- A laser keeps all its settings in `machines.json`, as before. That is the copy that keeps it working if its device goes away.
- It also keeps `device` (id, version, variant) and `deviceBase`: a stamp of each setting its device gave it, by path (`bedW`, `galvo.frameSpeed`, `macros#<id>`). Big values (lens corrections) are stamped as a short hash.
- **The user's changes** are the settings whose value no longer matches its stamp. Some things are always the user's own and are never compared: name, power, how it's connected, where jobs start, rotary, test presets, choices on the manufacturer's Device Settings pages. Values the laser reports itself (a GRBL board's `$$`) count as the user's, so they win over the manufacturer's.
- **Updates** happen at start (after installed devices load) and after a dropped .pidev brings a newer version. A laser whose device is newer takes the new value wherever the user hasn't changed it, and keeps the user's own. Console lists what was taken and kept, and a toast says which lasers were updated.
- **Macros** go by id. A manufacturer's changed macro is taken unless the user edited it, one the user deleted stays deleted, and new ones are added at the end. The Macros list marks the manufacturer's macros by name (and "edited"), can put one back as the manufacturer made it, and can restore deleted ones. Materials already in the library are the user's: an update doesn't touch them.
- **Lasers set up before this**, including from the old built-in tables, find their device by manufacturer and model at the next start and remember its current values. Nothing changes on them then.
- **Device Settings ▸ Machine ▸ Manufacturer's settings** lists each setting the user changed, with a button showing the manufacturer's value, which puts it back, and "Use all the manufacturer's settings" puts them all back.

### 10.1 The online list (2026-12-06)

Devices made after a PiLight release, and those manufacturers send in, are listed online so people needn't wait for
the next release. Decided with the user: a public GitHub repo, signed by PiLight alone, and read only when asked.

- **The repo** (`stevemakeseverything/PiLight-devices`, public): `packages/<id>-<version>.pidev` (one version of
  each device), `from.json` (who sent each one: `{ "<id>": { "kind": "manufacturer", "name": "ComMarker" } }`; a
  device not named there is PiLight's own), and `index.json` with `index.json.sig`.
- **index.json** (`format: 1`) lists each package: id, manufacturer, model, version, kind, motion, driver, its
  versions' names, about, verified, `from`, and `file`, `size` and `sha256`.
- **Signing.** One PiLight key (Ed25519) signs `index.json`; the signature is `index.json.sig` (base64). The key
  never goes in a repo. Manufacturers never hold keys: a package they sent shows as "from ComMarker" because
  PiLight's signed list says so. Its public half is built into PiLight (`INDEX_KEYS` in
  `src-tauri/src/device_index.rs`), and more than one lets a new key take over.
- **Reading it** (`device_index.rs`): Look Online… fetches `index.json` and its signature, and uses the list only if
  the signature is from one of PiLight's keys and the format is one it knows. A package is fetched only if it's in
  that list, and used only if its size and SHA-256 match. It's then checked like any import (`checkDevice`) and
  must be the id and version listed. It's kept with the user's devices, noting who sent it, and lasers set up from
  an older version update as in §10.
- **Where:** Add Laser's "Not listed? Look Online…". Each device shows
  Add, Update from (the version PiLight has), or You have it.
- **Keeping the list** (`npm run -s device-index -- …`, `scripts/device-index.ts`):
  - `new-key <file>`: once, makes PiLight's key and prints its public half.
  - `add <repo> <file.pidev>`: checks a package and puts it in, in place of an older version.
  - `build <repo> <key>`: checks every package, writes `index.json` and signs it. It refuses misnamed packages, two
    of one id, warnings and `from.json` mistakes.
  - `verify <repo> <public key>`: checks the signature and every checksum.
- **Debug builds only:** `PILIGHT_DEVICE_INDEX` (an address or a folder) and `PILIGHT_DEVICE_INDEX_KEY` (a public
  key) point at a test list.

## 11. Making a device: the Laser Device Editor

Anyone who has a laser PiLight doesn't know needs a way to describe it, and the result should be a `.pidev`, not
a one-off laser that only exists on their computer. So today's **Set it up myself** step in Add Laser becomes the
**Laser Device Editor**, and **Import LightBurn Laser Definitions** merges into it as one of its starting points.
The same tool serves:

- **A manufacturer** writing the file to ship with a new laser.
- **A user with a laser nobody has added**, including one they built themselves.
- **Anyone improving a device**: a manufacturer releasing a new version, or a user fixing a range.

### 11.1 Add Laser after the change

Add Laser becomes one path that falls through three steps, instead of four ways in to choose from:

1. **Look it up in the device library.** Search or pick by manufacturer and model among every `.pidev` PiLight
   has: shipped, installed, and PiLight's online list (§10.1). Most people stop here.
   The library is shown as a **tree, manufacturer ▸ model ▸ variant** (lens, source, power), with a search box
   above it, in place of today's row of pulldowns (the user, 2026-12-06).
2. **Not listed? Find my Laser.** PiLight scans USB and the network. If what it finds matches a device in the
   library (USB ids, GRBL banner, network name), it offers that device. If not, it keeps what it read for step 3.
3. **Still not known? Set it up myself.** The Laser Device Editor opens, with anything Find my Laser read already
   filled in. Once saved, the new device is in the library and is added like any other.

Each step has a way to go straight to the next ("It's not listed", "Set it up myself"), and a device file the
user already has can be opened from step 1 (dropping a .pidev on the window does the same).

Everything the editor makes goes through the same path as a known laser: device file → library → Add Laser's
connection and name steps. There's no second way to build a `Machine`, so a laser set up by hand behaves exactly
like a shipped one, and a test can check that the editor's output loads.

**As built (2026-12-06):**

- **The list** (`src/ui/LaserTree.tsx`) is a tree, manufacturer ▸ model ▸ version, with a search box that matches
  manufacturer, model and version names ("titan 150"). A device's versions are one model, opened when it's picked
  or matched. Unverified lasers say so beside their name. By manufacturer and model and Find my Laser's "Which
  laser is it?" both use it. "Not listed? Look Online…" is under it (§10.1).
- **Find my Laser offers matching devices** (`src/lib/pidev/match.ts`, `devicesMatching`): a device recognises its
  laser by `connect.usb.ids` (a USB serial port's or galvo card's ids), `connect.grblBanner` (words in what a GRBL
  board says), `wifi` / `ethernet` `discover.nameStartsWith` (its network name) or `reportsAs` (what the laser says
  when asked; a model name works without it). A newer xTool says its model only once paired, so Find my Laser pairs
  with one it found (its button, the first time; the pairing is kept for connecting) and asks it (Rust
  `xtool_identify.rs`); the X1 doesn't answer and is still picked by hand. One match is picked for the
  user ("It looks like the Ortur Aufero 2 S2, going by “OLF” in what it says"). Several are listed alone, with
  Show every laser; ids many lasers share (the common JCZ card) only narrow the list. With no match, PiLight
  guesses the manufacturer from what was said, as before.
- Today's devices give little to match on (JCZ cards' ids and Ortur's banner); manufacturers' devices are expected
  to add their own.

### 11.2 Starting points

- **From scratch.** The driver's defaults fill everything; the user only answers what's needed.
- **From a LightBurn file** (`.lbdev`, `.lbvendor`, `.lbzip`). PiLight converts it and fills the editor, and the
  user reviews it. A `.lbvendor` with several lasers makes one device each (the user picks which). An `.lbzip`'s
  material settings become the device's materials. What LightBurn can't describe (layer fields, ranges,
  connections) starts from the driver's defaults.
- **From a `.pidev`**, to edit it (same `id`, next version) or to make a new device based on it (new `id`, so the
  two never depend on each other).
- **From a laser already set up in PiLight**, including what Find my Laser read from it (USB ids, GRBL banner,
  network name). This is how a manufacturer can capture a working laser's settings, and how Share This Laser works.

### 11.3 Steps

The short path is what Set it up myself asks today; the rest is under **More** and has sensible defaults, so a
DIY user can save after step 4.

1. **Name it**: manufacturer and model (a DIY builder can put their own name), picture, support link. The `id` is
   suggested from these, and the version starts at 1.0.0.
2. **The laser**: type, gantry or galvo, power choices, work area and origin, max height, features.
3. **Driver**: pick one. Its settings form is generated from the driver's descriptor (§6), so a new driver
   setting appears here without editor changes. For galvos, choose the manufacturer's markcfg and `.cor` files,
   which are imported as they are (§7).
4. **Connections**: tick the links the laser has and pick the one to start on. USB ids, GRBL banner and network
   names can be read from a connected laser rather than typed (§4.1).
5. **More** (optional, shown to everyone; nothing in it is required):
   - **Layer fields**: the driver's fields as a checklist, optional ones included; ranges and defaults for each.
     GRBL custom fields with their G-code templates.
   - **Corrections**: lens files, gantry scale.
   - **Variants**: lenses, sources and powers, each changing only what differs.
   - **Device Settings pages, materials and macros**: pages from a simple builder; materials from a `.clb`, a JSON
     file or the user's own library for this laser.
6. **Check and save**: the file is checked against the schema and the driver's descriptor, with every problem
   shown in plain words. Then **Add this laser** (continue to connection and name), **Save the device file…**
   (to ship or share), or both.

### 11.4 Afterwards

- **Device Settings ▸ Edit Device…** opens the same editor outside Add Laser (File ▸ New Laser Device… was removed 2026-12-07; Add Laser ▸ Set it up myself makes a new one).
- For a device the user made themselves, Device Settings offers **Save to the device**, so a change they made
  while tuning becomes the device's value (and its version goes up) rather than an override.
- A device made by a user starts `verified: false` and stays on their computer until they share it. Reporting
  "This laser works" in Device Settings sets it to `true` in their device file.

### 11.5 As built (first version, 2026-12-06)

- **Code.** `src/ui/LaserDeviceEditor.tsx` works on device.json itself. `src/lib/pidev/write.ts` turns a laser into a device (`deviceFromMachine`: only what differs from the driver's starting profile, lens files beside it) and a device into a `.pidev` zip (`zipPidev`, deflated). `installDevice` / `saveDeviceFile` in `pidev/installed.ts` save it.
- **The test** writes every catalog laser back as a device and checks that it sets up the same laser, at every power. It also checks that a blank device on every driver and laser kind is valid, and that a written zip reads back.
- **Add Laser** now offers three ways, in order: By manufacturer and model, Find my Laser, Set it up myself. Set it up myself is the editor. The separate Import LightBurn Laser Definitions path is gone: it's the editor's "From a LightBurn file…".
- **Find my Laser** passes what it read into the editor.
- **Add this laser** installs the device and goes on to the connection and name steps, with the laser set up from the device like any other.
- **Starting points:** from scratch; from a LightBurn file (`.lbdev`, `.lbvendor`, `.lbzip`; a file with several lasers asks which); from a `.pidev` (edit it as the next version, or make a new device based on it); from one of my lasers.
- **Steps:**
  - **Name it:** id suggested as `user.<manufacturer>.<model>` until typed, version.
  - **The laser:** kind, motion, power choices, work area, origin, max height, spot, features, fixed power.
  - **Driver:** the settings form is generated from the descriptor, empty means the driver's value, and galvos read the manufacturer's markcfg and `.cor`.
  - **Connections:** links, start, USB ids, GRBL banner.
  - **More:** the layer field checklist, ranges, macros, verified.
  - **Check and save:** problems in plain words; Add this laser / Save to Add Laser's list / Save the device file….
- **Elsewhere:** Device Settings ▸ Edit Device… opens the laser's own device: the user's next version if it's theirs, or a new device based on it if it's PiLight's. A laser with no device starts from its settings.
- **Added later the same day:**
  - **Picture:** Name it ▸ Picture (`.png`, `.jpg`, `.webp`, up to 2 MB) is kept in the package as it is, named by
    `image`, and shown in Add Laser. A device whose picture is missing or of another kind is refused.
  - **Save to the Device** (§11.4): in Device Settings ▸ Manufacturer's settings, for a laser from the user's own
    device (one without variants). The laser's settings become the device's next version. Its materials, pages,
    connections and layer fields stay as they were, and the laser then has no changes of its own.
  - **"It works"** on a laser from the user's own device also sets `verified` in that device file (same version).
  - **The Laser Devices window** (off the File menu since 2026-12-07, the user: Add Laser covers adding, Look Online… and new devices; Device Settings ▸ Edit Device… edits; Add Laser ▸ By manufacturer and model's "Remove from list" removes an installed device file) lists the devices the user installed or made: Edit… (as the next version), Save as
    File…, and Remove… After a removal, PiLight's own version comes back if it ships one, and lasers set up from it
    keep their settings.
  - **Drag and drop:** a `.pidev` dropped on the window is imported after a check of what it adds.
  - **Add Laser** lists a device's variants as one model with a Version choice (manufacturer ▸ model ▸ version).
  - **Custom layer fields** (§6.2, GRBL): the editor's More step adds them (name, key, number or on / off, range,
    starting value, G-code before and after the layer). Template values are checked: only numbers, the fields'
    keys, + − × ÷ and brackets. A laser keeps them as `customFields` (TS and Rust) and its layers' values as
    `Layer.custom`. The layer pane shows them, values are held to their range before a job, and the G-code writer
    (`gcode.rs`, `expand_template`) sends the before-code ahead of each layer's first section and the after-code
    after its last. Lines with `$` are dropped there too.
  - **Versions** (§8): More ▸ Versions turns one version into several. Each has a name, id, work area, power
    choices and, on galvos, its lens field and lens corrections (`.cor`), and one is picked first.
  - **Materials** (§9): More ▸ Material settings fills each version's list per power: from one of the user's lasers'
    library, a LightBurn `.clb` or PiLight's JSON. Settings are kept only where they differ from the defaults.
  - **USB ids:** Connections ▸ Read from the laser… lists plugged-in USB serial devices (or galvo cards) with
    their vendor and product ids. `list_ports` now returns them.
  - **Share This Laser** saves a `.pidev` (Save as File…) or opens the laser in the editor (Edit as a Device…),
    with its USB card's ids and, if chosen, the user's material settings. Send to PiLight is unchanged.
  - **Device Settings pages** (`settingsPages`, deviceTabs.ts `MakerPage`): More ▸ Device Settings pages builds tabs
    of sections and fields (number, on / off, choice, text, G-code). A device's pages are now checked: page ids and
    field keys unique, known kinds, choices with options, G-code starting values within the template rules. Their
    values are kept with the laser and shown in Device Settings; fields can send G-code with each job (§11.6).
  - **Versions** also take an "About this version" note and other changes as JSON (dotted paths a version may
    change, e.g. `{"driver.settings": {"maxRate": 6000}}`).

### 11.6 Page fields that send G-code (2026-12-06)

A field on a manufacturer's Device Settings page can send G-code with every job, so its value reaches the laser:

```jsonc
{ "key": "lift", "label": "Lift", "kind": "number", "min": 0, "max": 10, "default": 2,
  "send": { "at": "start", "gcode": "G0 Z{value}" } }
```

- `at` is `"start"` (after the job's setup, before the first move) or `"end"` (after the last layer, before the
  laser parks).
- `{…}` works as in custom layer fields (§6.2): numbers, + − × ÷ and brackets, `{value}` for the field's own value
  and the page's other fields by their keys. Numbers count; on / off fields count as 1 or 0; choices count only if
  every option's value is a number.
- **Each kind:**
  - A number field or a number-valued choice sends `gcode`.
  - An on / off field sends `gcode` while on and `gcodeOff` while off.
  - A G-code field without `gcode` sends its own text, which is what the user typed or else its starting value. An
    empty one sends nothing.
  - A text field can't send.
- **Checks:** sent G-code follows the device template rules. A `$` line is refused on import and dropped when
  written. A key the page doesn't have is refused, and so is a choice of words used as a number.
- **Where it's sent:** only drivers that send plain G-code: GRBL, xTool D-series and S1. Elsewhere the device gets
  a warning and the fields stay information only. The xTool V2 G-code jobs (P-series) are their own packed format
  and don't take it.
- **Code:** `MakerField.send` (deviceTabs.ts), `pageSendsFor` → `Machine.pageSends`, filled in just before a job
  (`placedMachine` in actions/laser.ts) and never saved. Rust: `PageSend`, written by `gcode.rs` `page_gcode`. The
  editor's Device Settings pages step has a "Sends G-code" choice per field, and Device Settings says so in the
  field's tooltip.

## 12. Safety

- A `.pidev` is data only. It has no scripts and nothing to run.
- PiLight checks it against the schema and the driver's descriptor. Unknown keys are kept but ignored (forward compatibility). A file that fails is refused with a readable reason.
- Ranges can only narrow the driver's limits, so a device can't raise power or speed past what the driver allows.
- G-code templates may only use the driver's allowed commands. `$` setting changes and firmware commands are
  refused (§6.2).
- On import PiLight shows what it will add: manufacturer, model, driver, connection, any G-code templates in plain words ("turns on output 2") with the raw G-code beneath, and the number of material settings. The user confirms.
- Unverified devices show as "unverified", as catalog models do today. `verified` is information, not a
  security mark: it records that someone has run a real laser with this device and PiLight's driver. Anyone can
  copy a file and set it, so nothing about safety depends on it.
- A `.pidev` never contains or names code (§6.4). New behaviour goes into a driver.

## 13. Examples

### 13.1 A generic GRBL diode laser

`example-d10.pidev` holds just its `device.json`:

```
{
  "pidev": 1,
  "id": "com.example.diode-10w",
  "version": "1.0.0",
  "manufacturer": "Example",
  "model": "D10",
  "laser": { "kind": "diode", "motion": "gantry", "watts": [10], "workArea": { "x": 400, "y": 400, "origin": "frontLeft" } },
  "driver": { "id": "grbl", "settings": { "sMax": 1000, "maxRate": 10000 } },
  "connect": { "usb": {}, "grblBanner": ["D10"] }
}
```

Everything else comes from the GRBL driver: Speed, Power, Passes, Air assist, the image fields and the usual ranges.

### 13.2 ComMarker Titan 1

```
commarker-titan1.pidev
├── device.json
├── titan1.png
├── 110mm/markcfg7      110mm/jcz110.cor
├── 200mm/markcfg7      200mm/jcz200.cor
└── materials/          110-60W.json  110-100W.json  200-60W.json …
```

```
{
  "pidev": 1,
  "id": "com.commarker.titan1",
  "version": "1.0.0",
  "manufacturer": "ComMarker",
  "model": "Titan 1",
  "author": "ComMarker",
  "image": "titan1.png",
  "laser": { "kind": "mopa", "motion": "galvo", "watts": [60, 100, 200], "features": { "rotary": true } },
  "driver": {
    "id": "jcz",
    "settings": { "galvo2IsX": true, "frameSpeed": 3000, "maxSpeed": 10000, "tickle": true, "fpk": true }
  },
  "connect": { "usb": { "ids": [{ "vid": "0x9588", "pid": "0x9899" }] } },
  "layerFields": {
    "show": ["qPulse"],
    "ranges": {
      "speed":     { "max": 10000 },
      "frequency": { "min": 1, "max": 4000 },
      "qPulse":    { "min": 2, "max": 500 }
    }
  },
  "variants": [
    { "id": "110", "label": "110 mm lens", "default": true,
      "import": [{ "format": "ezcad-markcfg", "file": "110mm/markcfg7" }, { "format": "ezcad-cor", "file": "110mm/jcz110.cor" }],
      "materials": "110" },
    { "id": "200", "label": "200 mm lens",
      "import": [{ "format": "ezcad-markcfg", "file": "200mm/markcfg7" }, { "format": "ezcad-cor", "file": "200mm/jcz200.cor" }],
      "materials": "200" }
  ],
  "materials": {
    "source": "ComMarker",
    "sets": {
      "110": { "60": "materials/110-60W.json", "100": "materials/110-100W.json" },
      "200": { "60": "materials/200-60W.json", "100": "materials/200-100W.json" }
    }
  }
}
```

(The Q-pulse range here is a placeholder: the Titan 1's markcfg doesn't say; the source's datasheet would. The USB ids shown are the common JCZ ones.) Manufacturer files like these go in a manufacturer's package; PiLight's own repo keeps only the converted JSON, as today.

## 14. Is it worth it?

**Yes.** Reasons:

1. **It fixes the coupling at the root.** Lasers can't borrow from each other, because a device can only refer to a driver.
2. **The layer pane's special cases become data.** `jcz`, `twoSources`, `airLevels` and `fixedPower` go away, and the next laser needs no new condition.
3. **Most of the work exists.** The settings pages, manufacturer materials, `.cor` / markcfg / LightBurn readers, Share This Laser and the contributed-lasers folder already do the parts. This gives them one format.
4. **It's an advantage over LightBurn.** `.lbdev` describes a machine's settings. It can't carry layer fields, ranges, manufacturer settings pages or a material library, and manufacturers can't ship corrections in their own formats.
5. **Manufacturer updates without wiping the user's changes** (§10) is something users get straight away.

Costs and risks:

- **The schema has to stay stable.** Once manufacturers write files, changing a key breaks them. Hence `pidev: 1`, "unknown keys ignored", and a schema test in CI.
- **Drivers need descriptors** (§6). That's new work per driver, mostly listing what each already does.
- **Moving \~200 shipped lasers** (≈160 GRBL from a table, \~30 galvos, the xTools) needs a script plus a test proving each converted file sets up the same `Machine` as today's code.
- **The xTool camera and Measure profiles** are data, but only xTool code reads them. They stay inside the `xtool-v2` driver settings, which is fine.
- **Data only goes so far.** A laser that needs new behaviour still needs driver code (§6.3, §6.4).

## 15. Suggested order of work

1. **Schema and descriptors**: write the JSON Schema for `device.json` and a descriptor for each driver (layer fields, limits, settings schema). Add a test that validates every device in `devices/`, and a build step that packs each folder into a `.pidev`.
2. **Loader**: `.pidev` → today's `CatalogModel` / `Machine`, so Add Laser and Find my Laser work unchanged. Add File ▸ Import Laser Device… (removed from the File menu 2026-12-07; a dropped .pidev imports)
3. **Proof with three lasers**: a GRBL diode, the Titan 1, the xTool X1 (one per driver style). Write them as files, load them, and compare against the built-in entries in a test.
4. **Layer pane from the device**: replace the hard-coded field rules with the device's field list and ranges, and clamp to ranges before sending.
5. **Move the shipped lasers out**: generate `devices/<id>/` folders from today's tables, check that they match, then delete the tables. *Done 2026-12-06*: 208 device folders (220 lasers, lenses as variants), each checked to set up the identical laser at every power before the tables were deleted; sources in `devices/README.md`.
6. **User changes as overrides** and device updates (§10). *Done 2026-12-06* (see §10, "As built").
7. **The Laser Device Editor** (§11): Set it up myself becomes the editor, writing a `.pidev`; Import LightBurn
   Laser Definitions becomes one of its starting points; Share This Laser saves through it. *Done 2026-12-06* (§11.5; page fields that send G-code: §11.6).
8. **Driver profiles** (§6.3): give `xtool-v2` named profiles and options in place of its model checks. *Done
   2026-12-06* (§6.3, "As built").
9. **Signed online list**: PiLight signs an online list of devices; manufacturers' packages are marked as theirs.
   *Done 2026-12-06* (§10.1): the repo is live, signed with PiLight's key, empty for now.

## 16. Open questions

- Should a package hold several models (a manufacturer's whole range, like `.lbvendor`), or one model with variants? This draft is one model per file. A `.pivendor` zip of several `.pidev` files could come later.
- Device ids for users' own lasers: `user.<name>.<model>`, or a random id they never see?
- Signing: decided 2026-12-06 (§10.1). PiLight signs the list, and a manufacturer's package shows as "from ComMarker".
- Do we keep EZCAD's own field names (FIELDSIZE…) out of the spec entirely, as here, and support them only through `import`?
