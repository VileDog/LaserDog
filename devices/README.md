# PiLight's laser devices

Every laser in Add Laser's "By manufacturer and model" list is a folder here: `<id>/device.json` plus the files it
refers to (lens corrections, calibrations, camera data, material settings). The format is in `docs/PIDEV.md`; a
`.pidev` is the same folder zipped. Vite gathers the folders at build time (`src/lib/pidev/shipped.ts`) and
`npm run test-devices` checks them all.

A device names one driver and says only what differs from that driver's starting profile. It never refers to another
laser, even one that shares its controller (the user, 2026-12-05).

On 2026-12-06 the lasers that were tables in the code (`laserCatalog.ts`, `grblLasers.ts`, `galvoLasers.ts`,
`src/lib/lensFiles/`) were written out as these folders by a one-off converter. Each was checked to set up exactly the
same laser as before, for every power. Where the data came from:

## GRBL lasers (mostly diode gantries)

- Model names and work areas from Bernie's laser catalog (2026-12-05, with the user's OK). Each brand was checked to run
  GRBL-compatible firmware (GRBL 1.1, Ortur OLF, ESP32 / MKS DLC32 GRBL) from manufacturers' manuals and LightBurn's
  GRBL device pages. The work area the laser reports (`$130` / `$131`) wins when found.
- Left out on purpose:
  - galvos (AtomStack P2);
  - CO2 machines on Ruida;
  - proprietary systems (LaserPecker, FLUX, Emblaser, Snapmaker 2.0 / Artisan);
  - CNC laser modules;
  - models whose controller couldn't be confirmed (AtomStack Wand / Wand Mini / Flex / P3 Pro / AE85, BlazeX M2 Pro,
    FABOOL).
- Longer Nano / Nano Pro and Nano Duo: 921600 baud, from Longer's LightBurn files (the user's, 2026-12-05). The Nano Pro's
  macros (carving / rotary / slide mode, Wi-Fi reset) are from the same file. The Nano Duo's macros (pick the laser,
  then the work mode) and its Z axis are from Longer's file on the LightBurn forum.
- Acmer X1, X1 Plus and X1 Ultra: the autofocus probe macro and work light from Acmer's LightBurn files (the user's,
  2026-12-05). The X1's motorized Z is from its file.
- Verified (run with PiLight):
  - Longer Nano / Nano Pro: the user's, 2026-12-05.
  - Every Sculpfun diode laser: the user's S30 covers the family (2026-12-05).
  - Mecpow X3 Pro and X5, Longer Ray5 mini / miniS, AlgoLaser Pixi (3 W): confirmed by owners, 2026-12-18 and 19.
  - Sculpfun V5, 150 mm lens: an owner's shared settings and confirmation (2026-12-20). Its mirror scale (about 91 %) and
    delays are theirs, rounded; what belongs to that one laser (field calibration, red dot) is left out. The 70 mm lens,
    powers and top speed are from Sculpfun's product page; that lens hasn't been tried.
  - NEJE 3 Pro, Creality Falcon2 and the ComMarker Omni 1's 70 mm lens: confirmed by owners, 2026-12-20.
  - Mecpow X1: an owner ran both sources, the fan and Stop with PiLight (pull request 55). Another owner's shared settings
    (2026-12-20) are the same. The mirror scales come from one laser's factory settings; the top speed is from the product
    pages. Its Z isn't set up: the steps per mm aren't known.
  - Cloudray MP-60 MOPA: an owner's laser test (connect, frame, run, stop), 2026-12-20.
- AlgoLaser Pixi (2026-12-19): work area and powers from AlgoLaser's site. The 15 W infrared Pixi isn't included.
- Sculpfun C2, E1 Pro, G20, G60 and V12 (2026-12-20): powers, work areas and lenses from Sculpfun's product pages and
  G60 manual. The G20's mirrors (galvo 2 reversed) and frequency range are from the LightBurn guide on Sculpfun's wiki,
  which says it's for all its galvos, so the G60 uses the same mirrors. The V12 shares the V5's manual, so it uses the
  V5's mirrors and frequencies (also on the wiki). BSL card: LightBurn lists it for the V5 and G9; the others run on the
  same Sculpfun software and weren't confirmed. The C2 and E1 Pro count as verified with the other Sculpfun diodes. The
  E1 and E1 Pro come with a camera. The G9 (blue and infrared) is left out until the level that picks blue is known: the
  wrong one fires the invisible beam.
- iKier (2026-12-20): powers and work areas from iKier's shop and wiki.ikier.com. The wiki's LightBurn guides give GRBL at
  460800 baud for the Flex, Flex Pro, K2 Pro and Master. The screenshots
  are partly shared between models: the K2 Pro's shows a top power of S100, the Flex's and Master's S1000, and all have
  the origin at the front left (the laser's own `$30` wins when PiLight reads it). The wiki gives the K2 Pro 500 × 300 mm in one place and
  500 × 320 in another; the smaller is used. The K40 / K70 Max and X5 / X10 Pro match Atomstack's lasers of the same
  names. The NOVA (fiber and blue galvo) is left out: its controller isn't documented.
- Artilume T1 (2026-12-19): from an owner's shared settings and the manufacturer's manual (3 W and 7 W). An owner set
  theirs up with these settings and confirmed it works (the user, 2026-12-19). 12 W and infrared modules couldn't be
  confirmed for the T1, so they aren't included.
- WeCreat Vision, Vision Pro and Vista, Aliencell X1 (2026-12-06, from the manufacturers' LightBurn files the user has,
  `~/Developer/lbdevs`): work areas, origin (rear left), USB speed (WeCreat 500000 baud), max power S1000, and the
  manufacturers' macros. WeCreat's start / end G-code and M4 power mode come from the files' G-code blocks (`start_user`,
  then `end_user` + `end_cmd`); their files also send M16 after every rapid move, which the devices do too (`gcode.afterRapid`, 2026-12-06: Vision
  and Vista 1.2.0, Vision Pro 1.1.0; only these three lasers' output changed). The
  Vision homes on connect, as its file says. The Aliencell X1 comes in 20 / 40 / 60 W versions with slightly different
  work areas, and its macros (Detect, IR offset, focal length) and end G-code come from the 2026-01-30 files.
  Checked against those files on 2026-12-06: the first version had guessed G-code and macros, so the three are at
  version 1.1.0 (Vision Pro new at 1.0.0).
- Ortur (2026-12-08, the user): no Ortur laser has a motorized Z. The Aufero 2 S2 said it had one; 1.1.0 turns it off,
  and test-devices checks every Ortur.
- Aliencell E1 and X1 Lite (2026-12-08): no LightBurn files for them; built from the X1 (same driver and protocol,
  the user) with Aliencell's published work areas and powers (E1 305 × 305 mm, 10 / 20 W; X1 Lite 610 × 465 mm,
  20 / 40 / 60 W, 60 W 595 × 455). Not yet seen by PiLight.
- WeCreat Lumos Fiber 50W and Lumos Flex (2026-12-06, from WeCreat's LightBurn bundles in `~/Developer/lbdevs`): galvos
  whose controller moves its own mirrors and takes G-code, so they're on the GRBL driver (1000000 baud, 116 mm field from
  the rear-left corner, as LightBurn lays it out). Start / end G-code from the files; the Flex's macros pick the 455 nm or
  1064 nm laser and vector or image mode. `WeCreat-Lumos-v1.5.lbdev` (a renamed Lumos copy whose start code differs:
  M16, a 60 mm offset) wasn't used; the bundle was. Their LightBurn layer lists are blank defaults, so there are no material settings to take.
- G-code galvos on the GRBL driver (2026-12-06, the user): the Longer Nano / Nano Pro and Nano Duo are galvo diode lasers
  too, so they're galvo at version 1.1.0 (no jogging; the controller moves its own mirrors). Galvo-card settings (lens
  corrections, delays, the Advanced tab) don't apply to these.
- Monport Mega S, Mega and Mega Lite (2026-12-18): 70 W CO2 on grblHAL. The Mega S is from Monport's LightBurn file (work
  area 690 × 350, rear left, 230400 baud, S1000, `MEGAAUTOFOCUS` at the start of each job, 0, 0, 0 at the end, with M2
  added); the Mega and Mega Lite use the same settings because Monport's wiki gives them the same commands. The firmware
  and baud notes, Wi-Fi port 5000 and the red light macros are from that wiki. Left out: the file's FOCUS-CALIBRATION
  macro (it calibrates to a fixed 1 mm), FOCUS-SET_THICKNESS 0 (its effect isn't documented) and the camera capture
  macro. The built-in camera is a USB webcam on the laser's own board: over Wi-Fi its picture is at
  `http://<laser's IP>:8001/correctCapture` (Monport's LightBurn 2.1 guide for the Mega and Mega S), so it's lined up as a
  network camera, or as a USB camera when it's rewired to the computer. The rotary is on the A axis. Not tried on a
  laser yet.
- K40 on a GRBL board (MKS DLC32, FluidNC…): the stock M2 Nano board isn't supported.

## JCZ and BSL galvos

- Model names and lens sizes from Bernie's catalog (2026-12-05, with the user's OK) and manufacturers' / LightBurn pages.
  Each laser's card was checked from manufacturers' manuals and LightBurn forum reports.
- Left out:
  - EZCAD3 cards (Thunder Aurora 8 PRO);
  - lasers whose card couldn't be found (WorldStarTech MOPA, AtomStack P2, ComMarker Titan 2).
- The Omni X is BSL (the user, 2026-12-05). It's a fixed-power UV, 20–40 kHz, frame 3000 / jumps 4000 mm/s, with the
  Omni 1's lenses (150 mm reaches 165, 70 mm reaches 80).
- Lens sizes are not all confirmed. Field calibration (Device Settings ▸ Advanced) corrects them, and a manufacturer's EZCAD
  files load in Add Laser.

- Monport GA, GM Pro, GT, GPro Vision, GM UV, GM Pro UV and X3 (2026-12-20): powers, lens sizes and frequency ranges from
  Monport's own user manuals. The manuals of the GA, GM Pro, GT, GM UV and X3 name BslAppSimple, so a BSL card. The GPro
  Vision and GM Pro UV come with SapphireMark instead; their manuals install the same Cypress USB driver, so BSL is the
  likely card, not confirmed. Left out: GA MINI and AutoForge XPro (card not known), and the older GQ, GM and GPro
  (owners report both JCZ and BSL cards). None tried.

- Cloudray QS-50, GM, CLM30F / CLM50F, CLM60F, UV-10, MP Neo and TR / UV-P (2026-12-20): cards from LightBurn's hardware
  list, lens sizes, powers and frequencies from Cloudray's product pages, QS manual and shop listings (the CLMs'). Not all
  are JCZ: the MP Neo's USB stick has BslApp and BSL's driver, the TR's has RayCraft and the same driver. The UV-10 is JCZ
  because Cloudray's page says EZCAD2. The older MP-60 on a JCZ card is the one an owner ran. Left out: EC-30 and EC-60 (CO2
  on a JCZ card, which the JCZ driver doesn't do), GM-2.5D-100 (EZCAD3), the 5 W crystal engraver (Cloudray's own program,
  no LightBurn), FM1 and FM1 Pro (power and lens not found). None of the new ones tried.

## Ruida

- Monport Effi7, Effi10S, Effi13S, Effi16S, 60W and Onyx 55W (2026-12-20): work areas and speeds from Monport's manual (Effi
  S series) and product pages (the Onyx's from reviews). Monport names the Effi7's controller (KT332N); the others come with
  RDWorks, Ruida's own program (LightBurn's hardware list has the Onyx on an RDC-6422S). X from the right, as the Effi9S, which an owner has run. None of these tried.

- OMTech Polar Lite, Polar S, Polar 2, Maker, Pronto, Pronto U1, Pro 2440, Pro 3655 and Pro Quantum (2026-12-20): powers,
  work areas and speeds from OMTech's product pages (the Polar 2's work area and speeds, and the Quantum's work area, from
  resellers and reviews). OMTech or owners name Ruida for the Polar Lite (KT332N), Polar S (RD8445), Pronto 35 (KT332N),
  Maker MF1624, AF2028 / MF2028, AF2435 and AF3555, Pro 2440 and Quantum (8845); the others come with RDWorks, Ruida's own program. Origin
  at the rear right, as owners of a Polar and a 2440 describe and as the SH-G350 an owner has run; not confirmed for
  each. None of these tried. Left out: Pro 3655 Hybrid (metal cutting head), Pro Flying Galvo and K60 (controller not
  known).

- Thunder Laser Bolt, Odin, Nova, Nova Plus, Nova Pro and Titan (2026-12-20): powers, work areas and speeds from
  thunderlaser.com and, for the Odin and the Bolt Pro 22 / 32, thunderlaser.ca and the Odin manual. The Nova 35's 100
  W and the Nova 51's 130 W are from owners. Controller: the Odin manual names Ruida and says zero is always at the
  top left; owners name Ruida for the Nova (RDC6442G), Nova Plus, Bolt (RDC6442G) and Bolt Pro, and set a Nova's
  origin at the top left. The Nova Pro and Titan come with RDWorks, Ruida's own program, and the rear left zero is
  assumed for them and the Bolt. LightBurn's manual says the Titan's controller starts from the user origin when told
  to start from the current position. None tried. Left out: Titan Pro (a CO2 and a MOPA laser on one head: how the
  controller picks one isn't known), CO2 Galvo Marker (CO2 on an EZCAD2 card, which PiLight doesn't drive yet).
- Aurora lenses: 110, 150 (standard) and 200 mm, from thunderlaser.com.

- Aeon Mira, Mira S, Mira S RF, Mira X, Nova and Nova S / Elite (2026-12-20): powers, work areas and speeds from
  aeonlaser.net, aeonlaser.com and resellers; the Nova 7's 90 W and Nova 14's 130 W from owners. Controller: Aeon's US
  distributor and a Canadian reseller tell LightBurn users to pick Ruida with the origin at the rear right, and owners name
  Ruida for the Mira and Nova. The S and X models come with RDWorks, Ruida's own program. One owner's Mira 7 has a Trocen AWC708S.
  None tried. Left out: Super Nova (a glass and an RF tube behind a switching mirror: PiLight can't choose the tube yet).

## Aeon galvos

- Pulsar UV (2026-12-20): 10 W, 110 mm, EZCAD2, from aeonlaser.us. Left out: Pulsar MOPA (three-axis, card not known).

## OMTech, other

- K40+ (2026-12-20): owners' console logs show GRBL 1.1h, and they set the origin at the rear left. Not tried.
- Galvo Split and Compact, MOPA Split and Compact (2026-12-20): powers, lenses and frequencies from OMTech's product pages,
  which name EZCAD2; an owner reports a BJJCZ card. The autofocus MOPA's page gives 175 mm, so it's no longer 150. None
  tried. Left out: M2S (its own kind of GRBL for a galvo; how it sets the pulse isn't known), G3 and Solis Duo (controller
  not known).

## Monport Reno

- Reno45 and Reno65 (2026-12-20): GRBL at 115200 baud, origin rear right, homed on connecting, from Monport's quick start
  guide. The Pro, Pro Vision and SE come with AutoLaser, so they're on a TopWisdom: saved files only. None tried.

## TopWisdom

- TopWisdom CO2 laser (2026-12-19): the `.out` job file was worked out only by saving our own drawings with AutoLaser
  V3.5.4 and comparing the files (`crates/core/src/topwisdom_job.rs`). Origin at the rear right, as AutoLaser's default
  machine. The work area is a common size, for the user to change. Never run on a real one.

## Trocen

- Trocen CO2 laser (2026-12-19): the `.ud5` job file was worked out only by saving our own drawings with LaserCAD V8.29.6
  and comparing the files (`crates/core/src/trocen_job.rs`). Origin at the rear right, as LaserCAD's default machine. The
  work area is a common size, for the user to change. Never run on a real one; not known whether the AWC608 and AWC708
  read the same file.

## Lens files (`lens/*.json`)

A lens file holds the manufacturer's lens corrections (`.cor`, read into `{unitsPerMm, dx, dy}` as `jcz::CorTable`),
made for the lens field in `corrections.lens.fieldSize` (rounded to 0.01 mm, as `chooseCor` does). A calibration file
is a PiLight Field calibration measured over it. Its `basis` must match `calBasis` for a laser fresh from the list, or
it shows as needing redoing.

- **ComMarker Omni 1**
  - 150 mm lens: `jcz15.cor` from the user's Omni 1 USB stick, plus the user's calibration (2026-12-04).
  - 70 mm lens: ComMarker's `jcz7.cor` only.
- **ComMarker B6 MOPA, 150 mm lens** (2026-12-05): `jcz15.cor` from the EZCAD folder that came with the user's B6. It was
  made for a 170 mm field, as its `markcfg7` FIELDSIZE says; the work area is 150 × 150 from EZCAD.CFG. The markcfg7
  values are its driver settings: 1–4000 kHz, galvo 2 is X, red light 3000 mm/s, up to 10000 mm/s, tickle and first
  pulse killer on.
- **ComMarker B6, 150 mm lens** (2026-12-20): verified because it's the same hardware as the B6 MOPA (the user). It has
  the B6 MOPA's lens corrections, field, galvo 2 is X, red light and top speed, but not the settings for its MOPA source.
- **ComMarker Titan 1, 110 and 200 mm lenses** (2026-12-05): `jcz110.cor` and `jcz200.cor` from ComMarker's Titan 1
  EZCAD folders (from the user). They were made for 122.5 and 220 mm fields; the work areas are 110 and 200 from
  EZCAD.CFG. The markcfg7 values are the same as the B6's. The 300 mm lens has no files.

## Material settings (`materials/*.json`)

ComMarker Titan 1 (2026-12-05): ComMarker's LightBurn material libraries (`MarkParam.clb`, in their Titan 1 download's
`Parameter-FIBER/For Lightburn`) for 60 W and 100 W, by lens. They were read with `importLightBurn` and kept only where
they differ from `DEFAULT_SETTINGS`. Add Laser puts the chosen power's list into the new laser's library, untested.
There's no 200 W library.

ComMarker B4, B4 MOPA, B6 and B6 MOPA (2026-12-07): ComMarker's LightBurn libraries for each lens and power
(`<watts>w_<lens>mm_Lightburn.clb`, from the user), converted with `npm run -s clb-to-materials -- <file.clb> <out.json>`.
The B4 MOPA's 150 mm lens and the plain B6 (150 mm, 20 / 30 W) were added with them. The user's Titan 1 files match the
100 W ones already here.

ComMarker Omni 1, Omni X and COX (2026-12-07): ComMarker's settings sheets (PDFs, from the user), typed in row by row:
Omni 1 5 W (70 and 150 mm; the newer "Speed" tables plus the 4 extra rows of the general table) and 10 W (150 mm),
Omni X 6 W (70 and 150 mm) and 12 W (70 and 250 mm; the 250 mm lens was added for it, 12 W only, field 275 mm by the
same 1.1 ratio as the other lenses), COX 40 W (140 and 200 mm). How the columns map:
- Pulse-Width / Q-pulse is the layer's Q-Pulse (`pulseNs`), as printed; the sheets give no unit.
- A photo row's "NNN us" is a dot time, not a speed: its speed is the interval ÷ dot time (same time per dot), and
  ComMarker's figure stays in the setting's name. DPI is interval = 25.4 / DPI.
- "3D Slice" is grayscale (as `importLightBurn` reads LightBurn's 3D Slice). Defocus, depth and "negative image" notes
  have no field, so they're in the name. The sheets give no power (the UV lasers are fixed power).
- Mode isn't printed: rows with a line distance are fill, cut rows are line, photo rows are image.

## xTool

- P2, P2S and P3 work the same way (the user, 2026-12-02): the F2 Ultra's request set over the V2 connection, and their
  own camera.
- The X1's `camera.json` holds its camera targets, red dot and Measure data, measured on the user's X1.
- The BWM 60F (`com.bwm.60f`) comes from its owner's shared settings (PiLight#113), which they copied from the
  settings BWM supplies with the laser; they framed and marked brass with them.
