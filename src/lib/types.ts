// Mirrors the Rust types in crates/core (serde camelCase).

export type Pt = { x: number; y: number };
/** Bézier anchor; `in`/`out` are absolute control points. */
/** `smooth`: the handles stay in line. `sym`: and the same length. */
export type CurveNode = { x: number; y: number; in?: Pt; out?: Pt; smooth?: boolean; sym?: boolean };
/** `pts` is the flattened polyline; `nodes`, when present, is the true curve. */
export type Path = { pts: Pt[]; closed: boolean; nodes?: CurveNode[] };

export type LayerMode = "line" | "fill" | "image" | "tool";
export type Dither = "threshold" | "floyd" | "atkinson" | "jarvis" | "norton" | "stucki" | "ordered" | "grayscale" | "halftone" | "slices";

export interface Layer {
  id: string;
  name: string;
  color: string;
  mode: LayerMode;
  /** a Line layer labelled Cut: it goes through the material. The same line settings, and the only one with `kerfOffset`
   *  (the user, 2026-12-15). Read it through `modeChoice` */
  cut?: boolean;
  speed: number; // mm/s
  powerMax: number; // %
  powerMin: number; // %
  passes: number;
  interval: number; // mm
  scanAngle: number; // deg
  dither: Dither;
  bidir: boolean;
  overscan: number; // mm (layers from before 2026-12-02, or when overscanPct is unset)
  /** overscan as a % of the speed, as LightBurn (run-out mm = speed × % / 100); wins over `overscan` */
  overscanPct?: number;
  /** work the overscan out from speed and the machine's acceleration */
  overscanAuto?: boolean;
  airAssist: boolean;
  /** air assist strength, % (lasers that set it per layer, e.g. the xTool X1) */
  airLevel?: number;
  /** values of the laser's own layer fields (`Machine.customFields`), by key */
  custom?: Record<string, number>;
  enabled: boolean;
  frequencyKhz: number;
  pulseNs: number;
  /** which source burns the layer on lasers with two (xTool F2 Ultra): "" / "mopa" = MOPA, "diode";
   *  BSL cards with a source output: "ir" = infrared, else blue */
  laserSource?: string;
  wobble: boolean;
  wobbleSize: number;
  wobbleStep: number;
  /** galvo delays for this layer alone (µs; unset = the laser's): only the delay test sets them */
  galvoDelays?: { laserOn?: number; laserOff?: number; polygon?: number };
  /** holding tabs on closed cut shapes (line mode) */
  tabs: boolean;
  tabCount: number;
  tabSize: number; // mm
  tabsSkipInner: boolean;
  /** fill mode: a second pass at 90° */
  crosshatch: boolean;
  /** fill mode: trace inward outlines instead of scan lines */
  /** older files only (Cut / Score before they became Line, 2026-12-08): a library entry's Score keeps the word in
   *  its name (`normalizeEntry`); otherwise ignored */
  score?: boolean;
  offsetFill: boolean;
  /** offset pattern: the innermost outline first, working out to the edge (unset: from the edge in) */
  offsetFromInside?: boolean;
  /** fill: turn the scan angle this many degrees on each further pass */
  angleStep: number;
  /** fill each shape on its own, nearest next */
  fillIndividually: boolean;
  /** focus offset, mm deeper into the material, and extra depth per pass (Z-axis machines) */
  zOffset: number;
  zStep: number;
  /** lower the focus by zStep after every this many passes (1 = every pass) */
  zEvery: number;
  /** fill + line: trace the outlines after filling, at their own speed (mm/s) / power (%) */
  outline: boolean;
  outlineSpeed: number;
  outlinePower: number;
  /** fill mode: power rises from rampMin % at the edges to full over rampLength mm */
  ramp: boolean;
  rampLength: number;
  rampMin: number;
  /** image mode: fire each burned run this many mm shorter (beam wider than the interval) */
  dotWidth: number;
  /** halftone dot cell, mm, and screen angle, degrees */
  halftoneCell: number;
  halftoneAngle: number;
  /** Cut layers: how far the job's cuts move out to the waste side, mm, as entered (LightBurn's Kerf offset; negative:
   *  the other way; 0: on the line). Kept on other layers but not used (crates/core/src/kerf.rs) */
  kerfOffset: number;
  /** plasma cutters: kerf, side, heights and pierce (none = the defaults, src/lib/plasma.ts) */
  plasma?: import("./plasma").PlasmaCut;
  /** blade cutters: blade offset, overcut, weeding box (none = the defaults, src/lib/blade.ts) */
  blade?: import("./blade").BladeCut;
  /** mm to carry closed cuts past their start */
  overcut: number;
  /** start closed cuts at sharp corners */
  startAtCorners: boolean;
  /** closed cuts go this way round (as seen on screen) */
  cutDirection: "any" | "clockwise" | "anticlockwise";
  /** mm to start closed cuts out in the waste (0 = off), and leave the same way */
  leadIn: number;
  leadOut: boolean;
  /** dashed cuts: burn perfCut mm, skip perfSkip mm */
  perforate: boolean;
  perfCut: number;
  perfSkip: number;
  /** not drawn on the canvas (output is still `enabled`) */
  hidden?: boolean;
  /** drawn, but can't be selected or moved */
  locked?: boolean;
  /** library entry these settings came from (cleared when you start from scratch) */
  material?: { entryId: string; label: string };
  /** a Tool layer drawn as a line for a frame: traced, but the job isn't placed by it (set by Frame, never saved) */
  guide?: boolean;
  /** sub-layers (LightBurn's): more passes over this layer's objects, each with its own type and settings, run in
   *  order after this layer (src/lib/subLayers.ts) */
  subs?: SubLayer[];
}

/** A sub-layer: a layer's settings without a color, objects or sub-layers of its own (its parent's are used) */
export type SubLayer = Omit<Layer, "subs" | "color" | "hidden" | "locked"> & {
  /** burns after every layer instead of right after its own (a cut that has to wait for another layer's engraving) */
  runLast?: boolean;
  /** a Fill under a 3D slices layer: clean after every this many slices, and after the last (unset or 0: only then) */
  cleanEvery?: number;
  /** …the whole picture each time, not only what the slices since the last clean burned */
  cleanWhole?: boolean;
};

export interface TextSpec {
  content: string;
  font: string;
  size: number; // cap height-ish, mm
  bold: boolean;
  italic: boolean;
  /** Weld overlapping outlines and reduce editable nodes when possible. */
  optimized?: boolean;
  /** "vertical": letters stacked upright, top to bottom, each line a column, left to right (default horizontal) */
  orientation?: "horizontal" | "vertical";
  /** multi-line alignment (default left); in vertical text left / center / right = top / middle / bottom */
  align?: "left" | "center" | "right";
  /** line pitch as a multiple of the size (default 1.2) */
  lineSpacing?: number;
  /** extra mm between letters (default 0) */
  letterSpacing?: number;
  /** set when the text follows a curve */
  onPath?: import("./textPath").OnPath;
  /** degrees it has been turned (clockwise on screen), so re-drawing it after typing keeps it turned */
  rotation?: number;
}

export type BarKind = "qr" | "microqr" | "datamatrix" | "code128" | "code39" | "code93" | "codabar" | "itf" | "ean13" | "ean8" | "upca";

/** A QR code / barcode that stays editable (data may use variable-text tokens). */
export interface BarcodeSpec {
  kind: BarKind;
  data: string;
  /** module (QR square / narrowest bar) width, mm */
  module: number;
  /** 1-D bar height, mm */
  height: number;
  /** QR / Micro QR error correction */
  ec: "L" | "M" | "Q" | "H";
  /** burn the light parts (slate, anodized aluminum) */
  invert: boolean;
  quiet: boolean;
  /** top-left, mm (filled in when rendering) */
  x: number;
  y: number;
}

export type ShapeType = "rect" | "ellipse" | "polygon" | "star" | "path" | import("./shapeLibrary").LibType;

/** Parameters for shapes that stay editable after drawing. */
export interface ShapeSpec {
  type: ShapeType;
  x: number;
  y: number;
  w: number;
  h: number;
  /** rect corner radius, mm */
  radius: number;
  /** corners with a radius of their own, mm, by "path:point" of the sharp outline (lib/corners.ts) */
  radii?: Record<string, number>;
  /** polygon sides / star points */
  sides: number;
  /** star inner radius ratio 0.1..0.95 */
  inner: number;
  /** "path" shapes: the un-rounded outline, normalized to the 0..1 box */
  base?: Path[];
}

export interface VectorItem {
  kind: "vector";
  id: string;
  layerId: string;
  name: string;
  paths: Path[];
  text?: TextSpec;
  barcode?: BarcodeSpec;
  shape?: ShapeSpec;
  /** outermost group (see lib/groups.ts) */
  groupId?: string;
  /** groups it was in before groupId, innermost first; Ungroup brings the last back */
  innerGroups?: string[];
  /** Position & Size anchor, 0 / 0.5 / 1 across and down (none: bottom left, `DEFAULT_ANCHOR`) */
  anchor?: [number, number];
}

export interface ImageItem {
  kind: "image";
  id: string;
  layerId: string;
  name: string;
  imageId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  brightness: number;
  contrast: number;
  gamma: number;
  invert: boolean;
  /** levels, 0..1: gray at or below blackPoint turns black, at or above whitePoint white */
  blackPoint?: number;
  whitePoint?: number;
  /** unsharp-mask strength (0 = off) and radius, mm */
  sharpen?: number;
  sharpenRadius?: number;
  /** only engrave inside these closed outlines (design mm) */
  mask?: Path[];
  /** degrees about the image center (clockwise on screen); x/y/w/h are the unrotated picture */
  rotation?: number;
  /** mirrored in the image's own frame */
  flipX?: boolean;
  flipY?: boolean;
  /** outermost group (see lib/groups.ts) */
  groupId?: string;
  /** groups it was in before groupId, innermost first; Ungroup brings the last back */
  innerGroups?: string[];
  /** Position & Size anchor, 0 / 0.5 / 1 across and down (none: bottom left, `DEFAULT_ANCHOR`) */
  anchor?: [number, number];
}

export type Item = VectorItem | ImageItem;

/** Where the two registration marks were found on the bed, mm. */
export interface MarkSpots { m1: Pt; m2: Pt }

/** A guideline (src/lib/guides.ts): upright at x = `at` ("x"), or level at y = `at` ("y"), mm */
export interface Guideline {
  axis: "x" | "y";
  at: number;
}

export interface Doc {
  layers: Layer[];
  items: Item[];
  guides?: Guideline[];
  /** variable text state (serial number, CSV row) — saved with the project */
  vars?: import("./variableText").VarText;
  /** Print & Cut: where the two registration marks are in the design */
  /** Print & Cut: the temporary layer its cut line is on, and the layers it turned off to run only that one */
  cutLine?: { layer: string; off?: string[] };
  regMarks?: { p1: Pt; p2: Pt; /** the shapes that make up each mark: their place counts when they've been moved */ ids?: [string[], string[]]; /** the layers picked marks were on, by shape: Reset puts them back */ from?: Record<string, string> };
}

/** "plasma": a plasma torch on a GRBL board, not a laser (src/lib/plasma.ts) */
/** "blade": a drag knife or vinyl cutter (src/lib/blade.ts) */
export type LaserKind = "diode" | "co2" | "fiber" | "mopa" | "uv" | "plasma" | "blade";
export type Controller = "grbl" | "bjjcz" | "bsl" | "ruida" | "topwisdom" | "trocen" | "xtool";

/** One galvo mirror: direction, scale (%) and distortion corrections (1 = none). */
export interface GalvoAxis {
  reverse: boolean;
  scale: number;
  bulge: number;
  skew: number;
  trapezoid: number;
}

/** A galvo laser's scan head and laser source (LightBurn's galvo device pages). Speeds mm/s, delays µs. */
export interface GalvoSettings {
  offsetX: number;
  offsetY: number;
  angle: number;
  /** which mirror moves X: galvo 2 when true */
  galvo2IsX: boolean;
  galvo1: GalvoAxis;
  galvo2: GalvoAxis;
  corFile: string;
  /** the lens's full field, mm (0 = the work area's width); from the manufacturer's EZCAD markcfg */
  fieldSize?: number;
  /** the manufacturer's lens correction table (EZCAD .cor), read in by Rust; PiLight only checks it's there */
  cor?: { unitsPerMm: number; dx: number[]; dy: number[] } | null;
  frameSpeed: number;
  maxSpeed: number;
  jumpSpeed: number;
  minJumpDelay: number;
  maxJumpDelay: number;
  jumpDistanceLimit: number;
  laserOnDelay: number;
  laserOffDelay: number;
  endDelay: number;
  polygonDelay: number;
  pwm: boolean;
  minFreqKhz: number;
  maxFreqKhz: number;
  fiberType: string;
  qPulse: boolean;
  tickle: boolean;
  ticklePulseUs: number;
  tickleKhz: number;
  fpk: boolean;
  fpkStartPower: number;
  fpkIncrement: number;
  /** the powered Z's motor steps per mm (BSL cards; 0 or none = not known, so jobs don't move Z) */
  zStepsPerMm?: number;
  /** BSL cards in lasers with two sources: the card output (from 0) that picks the source; −1 or none = not used */
  sourceOutput?: number;
  /** the level that picks the blue source (none = high); the infrared one is picked by the other */
  sourceHigh?: boolean;
  /** the mirrors' scales (%) with the infrared source; 0 or none = as the blue one */
  irScale1?: number;
  irScale2?: number;
  /** BSL cards: an output (from 0) held high while a job burns, such as the exhaust fan's; −1 or none = not used */
  jobOutput?: number;
  redDotOffsetX: number;
  redDotOffsetY: number;
  redDotScaleX: number;
  redDotScaleY: number;
  /** PiLight's own field calibration (burned grid + photo; `crates/core/src/galvo_cal.rs`) */
  correction?: FieldCorrection | null;
}

/** A galvo field correction: mm from the field center, design orientation (see galvo_cal.rs). */
export interface FieldCorrection {
  /** not looked at any more: a calibration is always used */
  on: boolean;
  hx: number;
  hy: number;
  px: number[];
  py: number[];
  n: number;
  gx: number[];
  gy: number[];
  /** when it was made (YYYY-MM-DD) */
  date: string;
  beforeMaxMm: number;
  beforeRmsMm: number;
  afterMaxMm: number;
  afterRmsMm: number;
  scaleXPct: number;
  scaleYPct: number;
  dots: number;
  /** the galvo settings it was made with (`calBasis`); a change means calibrating again */
  basis: string;
}

/** A layer field a laser's device adds (docs/PIDEV.md §6.2). Yes/no fields hold 1 or 0. */
export interface CustomField {
  key: string;
  label: string;
  kind: "number" | "boolean";
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  default: number;
  hint?: string;
  send: { gcodeBefore?: string; gcodeAfter?: string };
}

export interface Machine {
  id: string;
  name: string;
  kind: LaserKind;
  motion: "gantry" | "galvo";
  controller: Controller;
  bedW: number;
  bedH: number;
  origin: "frontLeft" | "rearLeft" | "rearRight" | "center";
  /** scale compensation, % (Rust `scale_x_pct`): jobs, frames and positions on a gantry are stretched by it */
  scaleXPct?: number;
  scaleYPct?: number;
  /** position compensation, mm (Rust `offset_x`): jobs, frames and positions on a gantry move by it (+X right, +Y
   *  towards the front), before the scale; set by Calibrate Laser… */
  offsetX?: number;
  offsetY?: number;
  sMax: number;
  maxRate: number;
  accel: number;
  spot: number;
  watts: number;
  dynamicPower: boolean;
  /** a gantry laser's red dot or crosshair pointer on the head (the user, 2026-12-20): where it shines from the beam,
   *  design mm (+x right, +y towards the front), and whether Frame traces with it instead of the beam's spot */
  redDot?: { on: boolean; x: number; y: number; frame: boolean };
  /** GRBL: Frame traces with the laser on at `framePower` % (off unless the user turns it on) */
  frameLowPower?: boolean;
  /** % of full power for a low-power frame (FRAME_POWER_MAX at most) */
  framePower?: number;
  /** Power for a short manual Fire pulse, as a percentage of full power. */
  firePower?: number;
  baud: number;
  arcFitting: boolean;
  /** protocol family: "xtool-d", "xtool-s1", "xtool-v2" or "" */
  family: string;
  /** its driver profile (drivers that have them: xTool), from its device */
  profile?: string;
  /** its driver's options (docs/PIDEV.md §6.3): the driver branches on these, never on the model's name */
  options?: Record<string, string>;
  /** layer fields of its own (GRBL devices, docs/PIDEV.md §6.2): shown in the layer pane, sent as G-code around
   *  each layer */
  customFields?: CustomField[];
  /** xTool: home first and use absolute coordinates */
  homeFirst: boolean;
  rotary: Rotary;
  startFrom: StartFrom;
  /** where the head goes after a job or frame placed as on the design (unset: `finishOf` in frame.ts) */
  finishAt?: FinishAt;
  /** motorized Z (head or bed) */
  zAxis: boolean;
  /** deeper focus is +Z on this machine (bed moves up) */
  zReverse: boolean;
  /** the manufacturer's own G-code around each job (LightBurn "Custom GCode" devices) */
  gcode?: GcodeBlocks;
  /** galvo lasers: scan head and laser source settings */
  galvo?: GalvoSettings;
  /** the user's macros for this laser (GRBL); unset = the starting list (macros.ts) */
  macros?: import("./macros").Macro[];
  /** the user's saved material test presets for this laser (Material Test dialog), by name */
  testPresets?: import("./materialTest").TestSpec[];
  /** the outline round a material test, as last set on this laser */
  testOutline?: import("./materialTest").TestCut;
  /** what the user set for a material test's Cut and Engrave squares and its labels on this laser, by `defaultsKey` */
  testDefaults?: Record<string, Partial<import("./materialTest").TestBase>>;
  /** values from the manufacturer's own Device Settings pages (deviceTabs.ts), by page id then field key */
  /** G-code from the manufacturer's Device Settings pages, filled in just before a job (deviceTabs.ts `pageSendsFor`);
   *  never saved with the laser */
  pageSends?: import("./deviceTabs").PageSend[];
  makerSettings?: Record<string, Record<string, number | string | boolean>>;
  /** Print & Cut on this laser: prints go in the same place every time (a jig), and where the two marks were last found
   *  on the bed, on the laser itself and on the virtual one */
  printCut?: { jig?: boolean; last?: MarkSpots; simLast?: MarkSpots };
  /** a job has finished on this laser in PiLight (an unverified catalog laser then asks whether it works) */
  jobDone?: boolean;
  /** the user told PiLight this laser works (sent once; hides the question) */
  worksSent?: boolean;
  // ---- set up by the Add Laser wizard (the planner doesn't use these)
  /** maker and model, when it came from the catalog */
  maker?: string;
  model?: string;
  /** the laser device file (.pidev) it was set up from: its id, version and variant (docs/PIDEV.md §10) */
  device?: { id: string; version: string; variant?: string };
  /** a stamp of each setting its device gave it (pidev/deviceUpdates.ts): a value that differs is the user's own */
  deviceBase?: Record<string, string>;
  /** tallest object that fits under the head, mm (0 = not known / doesn't matter) */
  maxHeight?: number;
  autoFocus?: boolean;
  camera?: boolean;
  /** galvos that measure at the center: the lift position the laser reports on the bare bed, mm (its device's
   *  `bedZ`; else its driver's) */
  bedZ?: number;
  /** the laser's power can't be set (ComMarker Omni 1: speed, frequency and Q-pulse only): no Power field */
  fixedPower?: boolean;
  /** home the head as soon as PiLight connects */
  homeOnConnect?: boolean;
  /** "Home when connected" was set by hand in Device Settings: the laser's own $22 no longer changes it. */
  homeChosen?: boolean;
  /** a virtual laser added before any laser could be simulated (until 2026-12-12): it can only be simulated */
  virtualLaser?: boolean;
  /** how PiLight connects to it by default; editable in the Laser panel */
  connKind?: "virtual" | "serial" | "tcp" | "xtool-wifi" | "xtool-v2" | "aliencell" | "ruida" | "usb-galvo" | "file";
  /** jobs go to it as a saved G-code file (sent with the manufacturer's app or a card), not a live connection */
  fileOnly?: boolean;
  /** plasma cutters: travel height, plunge and probe */
  plasma?: import("./plasma").PlasmaMachine;
  /** blade cutters: HPGL or G-code, and how the blade goes down */
  blade?: import("./blade").BladeMachine;
  /** how it is physically connected (Add Laser wizard): USB, Wi-Fi or Ethernet */
  link?: "usb" | "wifi" | "ethernet";
  /** serial port, host:port or IP address for connKind */
  address?: string;
}

/** G-code a laser needs around every job. Empty strings mean PiLight's usual output. */
export interface GcodeBlocks {
  /** the very top of the file */
  header: string;
  /** machine setup before the job */
  start: string;
  /** after the job (replaces the park and M2) */
  end: string;
  /** switch the laser with M3/M4 … M5; false: power is only the S on each move */
  fireCodes: boolean;
  /** air assist on / off (empty: M8 / M9) */
  airOn: string;
  airOff: string;
  /** after every rapid (G0) move, as some manufacturers' LightBurn files add (WeCreat: M16); empty: nothing */
  afterRapid?: string;
}

export type StartMode = "absolute" | "current" | "user";

/** Where a job runs: as placed on the bed, or anchored to the head / a saved origin. */
export interface StartFrom {
  mode: StartMode;
  /** 0..8 row by row from the design's top-left; 4 = center */
  anchor: number;
  userX: number;
  userY: number;
  /** filled in when the job is generated (Current position mode) */
  headX: number;
  headY: number;
  /** the laser had said where its head is */
  headKnown?: boolean;
}

/** "Return to finish position": in the laser's own coordinates, mm. */
export interface FinishAt {
  on: boolean;
  x: number;
  y: number;
}

export interface Rotary {
  enabled: boolean;
  kind: "roller" | "chuck";
  axis: "y" | "a";
  objectDiameter: number;
  rollerDiameter: number;
  /** motor steps per full turn of the rollers (and of the chuck until it has its own) */
  stepsPerRotation: number;
  /** motor steps per full turn of the chuck, when it's geared differently from the rollers */
  chuckStepsPerRotation?: number;
  /** controller Y steps per mm ($101) */
  yStepsPerMm: number;
  reverse: boolean;
  /** galvo lasers: each strip burned across the field's middle before the object turns, mm along the surface
   *  (5 when not set) */
  stripWidth?: number;
  /** galvo lasers: the object lies front to back in the field (the design's X runs round it) */
  frontToBack?: boolean;
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Stats {
  timeS: number;
  cutMm: number;
  travelMm: number;
  moves: number;
  arcs: number;
  bbox: BBox;
}

export interface Output {
  gcode: string;
  /** the laser's own code is binary (a Ruida's .rd): `gcode` only says so */
  binary?: boolean;
  stats: Stats;
  /** x0,y0,x1,y1,power(−1 rapid),section */
  preview: number[][];
  /** the job's moves when `preview` holds only a share of its rows (a job too big to show whole) */
  previewOf?: number;
  /** `gcode` is only the job's beginning: the laser gets it all, in its own format */
  listedOnly?: boolean;
  moved?: [number, number];
  layerIds: string[];
  warnings: string[];
  /** the job burns or runs off the work area: shown at Start (also in warnings) */
  offBed?: string | null;
  /** convex hull of what burns (design mm), for rubber-band framing */
  hull: number[][];
}

export interface DriverInfo {
  /** the plug-in's driver id (as `DRIVERS` in pidev/drivers.ts) */
  id: string;
  controller: Controller;
  name: string;
  ext: string;
  ready: boolean;
}

export interface LaserStatus {
  state: string;
  x: number;
  y: number;
  mx: number;
  my: number;
  mz: number;
  feed: number;
  s: number;
  hasPos: boolean;
  /** speed and power in % of the job's own, on lasers that can change them while it runs (GRBL) */
  overrides?: [number, number];
}

export interface Progress {
  running: boolean;
  /** acked/total is the share of the estimated time (lasers that don't report progress, e.g. the xTool X1) */
  byTime?: boolean;
  /** the job's estimated running time, s (sent by lasers PiLight times itself; else the job panel's estimate) */
  estimateS?: number;
  sent: number;
  acked: number;
  total: number;
  errors: number;
  elapsedS: number;
}

export interface ConsoleMsg {
  dir: "tx" | "rx" | "info" | "error";
  text: string;
}
