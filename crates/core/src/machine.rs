//! Machine profiles. One profile describes any laser PiLight can drive:
//! gantry machines (diode, CO2) and galvo machines (fiber, MOPA, UV).

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LaserKind {
    Diode,
    Co2,
    Fiber,
    Mopa,
    Uv,
    /// a plasma torch on a GRBL board, not a laser (`crate::plasma`)
    Plasma,
    /// a drag knife or vinyl cutter, not a laser (`crate::blade`)
    Blade,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Motion {
    Gantry,
    Galvo,
}

/// Where machine (0,0) sits relative to the work area as seen from above.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Origin {
    FrontLeft,
    RearLeft,
    /// big CO2 lasers (Ruida): machine X runs right → left
    RearRight,
    Center,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Controller {
    /// GRBL 1.1 / grblHAL / FluidNC — G-code over serial or TCP
    Grbl,
    /// BJJCZ / EZCAD2-class galvo boards over USB (driver planned)
    Bjjcz,
    /// BSL galvo boards ("BSLFiber" in LightBurn; ComMarker COX…): a Cypress USB card (driver planned)
    Bsl,
    /// xTool machines (proprietary protocol over USB / Wi-Fi; driver planned)
    Xtool,
    /// Ruida DSP controllers over the network or USB (prototype)
    Ruida,
    /// TopWisdom controllers: jobs saved as `.out` files (prototype)
    Topwisdom,
    /// Trocen controllers: jobs saved as `.ud5` files (prototype)
    Trocen,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Machine {
    pub id: String,
    pub name: String,
    pub kind: LaserKind,
    pub motion: Motion,
    pub controller: Controller,
    /// work area, mm
    pub bed_w: f64,
    pub bed_h: f64,
    pub origin: Origin,
    /// scale compensation, % (the user, 2026-12-08: a laser that burns 100 mm as 98 takes +2.04): every job, frame
    /// and position on a gantry is stretched by it about the machine's origin (galvo cards have their own field scale)
    pub scale_x_pct: f64,
    pub scale_y_pct: f64,
    /// position compensation, mm (the user, 2026-12-08, measured by the Align tool from burned squares): every job,
    /// frame and position on a gantry is moved by it in design coordinates (+X to the right, +Y towards the front),
    /// before the scale
    pub offset_x: f64,
    pub offset_y: f64,
    /// GRBL $30 — S value that means 100 %
    pub s_max: f64,
    /// mm/min, used for rapids and time estimates
    pub max_rate: f64,
    /// mm/s²
    pub accel: f64,
    /// beam spot diameter, mm
    pub spot: f64,
    /// laser output, watts (informational, used by the virtual laser)
    pub watts: f64,
    /// M4 dynamic power (true) or M3 constant power
    pub dynamic_power: bool,
    pub baud: u32,
    /// Emit G2/G3 arcs for curves instead of many short lines
    pub arc_fitting: bool,
    /// Protocol family within a controller, e.g. "xtool-d", "xtool-s1",
    /// "xtool-v2" (empty for plain GRBL)
    pub family: String,
    /// The driver's options for this laser (docs/PIDEV.md §6.3), set from its device's driver profile: how an
    /// xTool gantry plans rasters (`rasterRules`), its job format, camera and focus. Drivers branch on these and
    /// never on manufacturer or model names. Missing options take the driver's default.
    pub options: std::collections::BTreeMap<String, String>,
    /// layer fields of the laser's own (GRBL devices, docs/PIDEV.md §6.2): G-code sent around each layer
    pub custom_fields: Vec<CustomField>,
    /// G-code from the manufacturer's Device Settings pages (docs/PIDEV.md §11.6), with this laser's values; the app
    /// fills it in just before a job
    pub page_sends: Vec<PageSend>,
    /// Manufacturer and model, for showing; drivers never branch on them (docs/PIDEV.md §6.3)
    pub maker: String,
    pub model: String,
    /// xTool: home (M28) and run in absolute coordinates instead of starting
    /// from the current head position
    pub home_first: bool,
    /// rotary attachment (gantry machines)
    pub rotary: Rotary,
    /// where the job is placed when it runs
    pub start_from: StartFrom,
    /// where the head goes after a job or a frame placed as on the design (Start From: Absolute); unset: `rest_at`
    pub finish_at: Option<FinishAt>,
    /// motorized Z (head or bed): layers may set a focus offset / step per pass
    pub z_axis: bool,
    /// deeper focus is +Z on this machine (bed moves up) rather than −Z (head moves down)
    pub z_reverse: bool,
    /// the manufacturer's own G-code around the job (e.g. from a LightBurn "Custom GCode" device)
    pub gcode: GcodeBlocks,
    /// galvo scan-head settings (galvo lasers; as LightBurn's galvo device settings)
    pub galvo: GalvoSettings,
    /// plasma cutters: heights and probe (`crate::plasma`)
    pub plasma: crate::plasma::PlasmaMachine,
    /// blade cutters: output and blade lift (`crate::blade`)
    pub blade: crate::blade::BladeMachine,
}

/// A layer field a laser's device adds (docs/PIDEV.md §6.2): its key, its value when a layer hasn't set one, and the
/// G-code sent before and after each layer. `{…}` in the G-code is worked out from the layer's values (`{fan*2.55}`).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomField {
    pub key: String,
    pub default: f64,
    pub send: CustomSend,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomSend {
    pub gcode_before: String,
    pub gcode_after: String,
}

/// G-code a field on a manufacturer's Device Settings page sends with every job: at its "start" or "end". `{…}` is
/// worked out from `values` (the page's numbers, `value` for the field's own).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PageSend {
    pub key: String,
    pub at: String,
    pub gcode: String,
    pub values: std::collections::BTreeMap<String, f64>,
}

/// A galvo laser's scan head and laser source, as LightBurn's "Galvo and Basic Settings" and
/// "Ports and Device Settings" pages describe them. Drivers for galvo cards (BSL, EZCAD) use them;
/// a catalog entry fills them in so people needn't. Speeds mm/s, delays µs, distances mm.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct GalvoSettings {
    /// field offset and rotation (degrees)
    pub offset_x: f64,
    pub offset_y: f64,
    pub angle: f64,
    /// which mirror moves X: false = galvo 1, true = galvo 2 ("Galvo 2 is X axis")
    pub galvo2_is_x: bool,
    pub galvo1: GalvoAxis,
    pub galvo2: GalvoAxis,
    /// lens correction file (.cor), if any
    pub cor_file: String,
    /// framing and fastest marking speed
    pub frame_speed: f64,
    pub max_speed: f64,
    /// jumps (laser-off moves) and their settle delays
    pub jump_speed: f64,
    pub min_jump_delay: f64,
    pub max_jump_delay: f64,
    pub jump_distance_limit: f64,
    /// laser timing ("TC") delays
    pub laser_on_delay: f64,
    pub laser_off_delay: f64,
    pub end_delay: f64,
    pub polygon_delay: f64,
    /// PWM frequency range, kHz (CO2 RF tubes; fiber sources use the layer frequency)
    pub pwm: bool,
    pub min_freq_khz: f64,
    pub max_freq_khz: f64,
    /// fiber sources: the source's make, Q-pulse width per layer, standby tickle, first pulse killer
    pub fiber_type: String,
    pub q_pulse: bool,
    pub tickle: bool,
    pub tickle_pulse_us: f64,
    pub tickle_khz: f64,
    pub fpk: bool,
    pub fpk_start_power: f64,
    pub fpk_increment: f64,
    /// the powered Z's motor steps per mm (0 = not known: PiLight then won't move Z in a job). 800 on the COX
    pub z_steps_per_mm: f64,
    /// BSL cards in lasers with two sources (blue and infrared): the card output, counted from 0, that picks the
    /// source, set at the start of each job. Below 0: none, and nothing is sent
    pub source_output: i32,
    /// the level that picks the main source (blue), high unless set; the infrared one is picked by the other
    pub source_high: bool,
    /// the mirrors' scales (%) with the infrared source, whose lens field differs a little; 0 = as the blue one
    pub ir_scale1: f64,
    pub ir_scale2: f64,
    /// BSL cards: an output, counted from 0, held high while a job burns and set low at its end or a Stop (the
    /// Mecpow X1's software does so with output 3). Below 0: none
    pub job_output: i32,
    /// red dot pointer: offset and scale against the beam
    pub red_dot_offset_x: f64,
    pub red_dot_offset_y: f64,
    pub red_dot_scale_x: f64,
    pub red_dot_scale_y: f64,
    /// PiLight's own field calibration (burned grid + photo), applied before the card's units
    pub correction: Option<crate::galvo_cal::FieldCorrection>,
    /// the lens's full field, mm, which the card's 0…65535 spans (0 = the work area's width). From the
    /// manufacturer's EZCAD `markcfg` (FIELDSIZE): the Omni 1's 150 mm lens is a 165 mm field
    pub field_size: f64,
    /// the manufacturer's lens correction table (EZCAD `.cor`), read in when its settings file is loaded
    pub cor: Option<crate::jcz::CorTable>,
}

impl GalvoSettings {
    /// These settings with a layer's own delays (the delay test) in place of the laser's.
    pub fn for_layer(&self, l: &crate::model::Layer) -> GalvoSettings {
        let mut g = self.clone();
        if let Some(d) = l.galvo_delays {
            g.laser_on_delay = d.laser_on.unwrap_or(g.laser_on_delay);
            g.laser_off_delay = d.laser_off.unwrap_or(g.laser_off_delay);
            g.polygon_delay = d.polygon.unwrap_or(g.polygon_delay);
        }
        g
    }
}

/// One mirror's direction, scale (%) and distortion corrections (1 = none).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct GalvoAxis {
    pub reverse: bool,
    pub scale: f64,
    pub bulge: f64,
    pub skew: f64,
    pub trapezoid: f64,
}

impl Default for GalvoAxis {
    fn default() -> Self {
        GalvoAxis { reverse: false, scale: 100.0, bulge: 1.0, skew: 1.0, trapezoid: 1.0 }
    }
}

/// LightBurn's defaults for a new galvo device.
impl Default for GalvoSettings {
    fn default() -> Self {
        GalvoSettings {
            offset_x: 0.0,
            offset_y: 0.0,
            angle: 0.0,
            galvo2_is_x: false,
            galvo1: GalvoAxis::default(),
            galvo2: GalvoAxis::default(),
            cor_file: String::new(),
            frame_speed: 4000.0,
            max_speed: 7000.0,
            jump_speed: 4000.0,
            min_jump_delay: 200.0,
            max_jump_delay: 400.0,
            jump_distance_limit: 10.0,
            laser_on_delay: 0.0,
            laser_off_delay: 100.0,
            end_delay: 50.0,
            polygon_delay: 80.0,
            pwm: false,
            min_freq_khz: 5.0,
            max_freq_khz: 30.0,
            fiber_type: String::new(),
            q_pulse: false,
            tickle: false,
            tickle_pulse_us: 1.0,
            tickle_khz: 5.0,
            fpk: false,
            fpk_start_power: 10.0,
            fpk_increment: 10.0,
            z_steps_per_mm: 0.0,
            source_output: -1,
            source_high: true, // the Mecpow X1's; the other way round, the invisible infrared beam would fire instead of blue
            ir_scale1: 0.0,
            ir_scale2: 0.0,
            job_output: -1,
            red_dot_offset_x: 0.0,
            red_dot_offset_y: 0.0,
            red_dot_scale_x: 1.0,
            red_dot_scale_y: 1.0,
            correction: None,
            field_size: 0.0,
            cor: None,
        }
    }
}

/// G-code a laser needs around every job, as LightBurn's Custom GCode devices
/// supply it. Empty means PiLight's usual output.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct GcodeBlocks {
    /// the very top of the file (some firmware reads a comment header here)
    pub header: String,
    /// machine setup before the job
    pub start: String,
    /// after the job; replaces PiLight's park and M2
    pub end: String,
    /// switch the laser with M3/M4 … M5 (false: power is only the S on each move)
    pub fire_codes: bool,
    /// air assist on / off (empty: M8 / M9)
    pub air_on: String,
    pub air_off: String,
    /// written after every rapid (G0) move, as some manufacturers' LightBurn files add to theirs (WeCreat: M16)
    pub after_rapid: String,
}

impl Default for GcodeBlocks {
    fn default() -> Self {
        Self { header: String::new(), start: String::new(), end: String::new(), fire_codes: true, air_on: String::new(), air_off: String::new(), after_rapid: String::new() }
    }
}

impl GcodeBlocks {
    /// a block's lines, without blank ones
    pub fn lines(block: &str) -> Vec<String> {
        block.lines().map(|l| l.trim_end().to_string()).filter(|l| !l.trim().is_empty()).collect()
    }
}

/// LightBurn-style "Start From": run the job where it sits on the bed, or move
/// it so one of its nine anchor points lands on the head / a saved origin.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StartMode {
    #[default]
    Absolute,
    Current,
    User,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StartFrom {
    pub mode: StartMode,
    /// 0..8, row by row from the design's top-left; 4 = center
    pub anchor: u8,
    /// saved user origin, design mm
    pub user_x: f64,
    pub user_y: f64,
    /// head position when the job was generated, design mm (Current mode)
    pub head_x: f64,
    pub head_y: f64,
    /// the laser had said where its head was (Current mode always has it)
    pub head_known: bool,
}

/// "Return to finish position" (issue 39): a place on the work area in the laser's own coordinates, mm.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct FinishAt {
    pub on: bool,
    pub x: f64,
    pub y: f64,
}

impl Default for FinishAt {
    fn default() -> Self {
        Self { on: true, x: 0.0, y: 0.0 }
    }
}

impl Default for StartFrom {
    fn default() -> Self {
        Self { mode: StartMode::Absolute, anchor: 6, user_x: 0.0, user_y: 0.0, head_x: 0.0, head_y: 0.0, head_known: false }
    }
}

impl StartFrom {
    /// Where the anchor should land, or None to leave the job where it is.
    pub fn target(&self) -> Option<(f64, f64)> {
        match self.mode {
            StartMode::Absolute => None,
            StartMode::Current => Some((self.head_x, self.head_y)),
            StartMode::User => Some((self.user_x, self.user_y)),
        }
    }
    /// The anchor point of a box (design coords: y grows toward the front).
    pub fn anchor_of(&self, min_x: f64, min_y: f64, max_x: f64, max_y: f64) -> (f64, f64) {
        let a = self.anchor.min(8);
        let fx = [0.0, 0.5, 1.0][(a % 3) as usize];
        let fy = [0.0, 0.5, 1.0][(a / 3) as usize];
        (min_x + (max_x - min_x) * fx, min_y + (max_y - min_y) * fy)
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RotaryKind {
    /// object rests on driven rollers — only the roller size matters
    Roller,
    /// object is gripped and turned directly — the object size matters
    Chuck,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RotaryAxis {
    /// rotary motor plugged into the Y port (most diode / CO2 lasers)
    Y,
    /// a real 4th axis on the controller (grblHAL, FluidNC), in degrees
    A,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Rotary {
    pub enabled: bool,
    pub kind: RotaryKind,
    pub axis: RotaryAxis,
    /// mm
    pub object_diameter: f64,
    /// mm (roller type)
    pub roller_diameter: f64,
    /// motor steps for one full turn of the rollers (incl. microstepping and gearing); also the chuck's until it has
    /// its own (`chuck_steps_per_rotation`): the two can be geared differently (the user, 2026-12-09)
    pub steps_per_rotation: f64,
    /// motor steps for one full turn of the chuck; `None`: the same as the rollers' (the panel gives the chuck its own
    /// before the rollers' change, so the two stay independent)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chuck_steps_per_rotation: Option<f64>,
    /// the controller's Y steps per mm ($101 on GRBL) — Y-port rotaries move in "Y millimeters"
    pub y_steps_per_mm: f64,
    /// turn the other way
    pub reverse: bool,
    /// galvo lasers: the height of each strip burned flat across the field's middle before the object turns, mm
    /// along the surface (narrower strips follow the curve more closely)
    pub strip_width: f64,
    /// galvo lasers: the object lies front to back in the field (its surface runs along the design's X), not left
    /// to right (along the design's Y)
    pub front_to_back: bool,
}

impl Default for Rotary {
    fn default() -> Self {
        Rotary {
            enabled: false,
            kind: RotaryKind::Roller,
            axis: RotaryAxis::Y,
            object_diameter: 70.0,
            roller_diameter: 20.0,
            steps_per_rotation: 3200.0,
            chuck_steps_per_rotation: None,
            y_steps_per_mm: 80.0,
            reverse: false,
            strip_width: 5.0,
            front_to_back: false,
        }
    }
}

impl Rotary {
    /// Motor steps for one full turn of the rollers or the chuck, whichever is in use.
    pub fn steps(&self) -> f64 {
        match self.kind {
            RotaryKind::Chuck => self.chuck_steps_per_rotation.unwrap_or(self.steps_per_rotation),
            RotaryKind::Roller => self.steps_per_rotation,
        }
    }
    /// Surface distance traveled for one turn of the driven part.
    pub fn surface_per_rotation(&self) -> f64 {
        std::f64::consts::PI * match self.kind {
            RotaryKind::Roller => self.roller_diameter,
            RotaryKind::Chuck => self.object_diameter,
        }
    }
    /// Machine units (Y mm, or A degrees) per mm along the object's surface.
    pub fn units_per_surface_mm(&self) -> f64 {
        let per_rot = match self.axis {
            RotaryAxis::Y => self.steps() / self.y_steps_per_mm.max(1e-9),
            RotaryAxis::A => 360.0,
        };
        per_rot / self.surface_per_rotation().max(1e-9)
    }
    /// The object's circumference: the tallest design that fits once round.
    pub fn circumference(&self) -> f64 {
        std::f64::consts::PI * self.object_diameter
    }
}

impl Machine {
    /// A driver option's value ("" when the laser's device doesn't set it: the driver's default).
    pub fn option(&self, key: &str) -> &str {
        self.options.get(key).map(String::as_str).unwrap_or("")
    }
}

impl Default for Machine {
    fn default() -> Self {
        presets().remove(0)
    }
}

pub fn presets() -> Vec<Machine> {
    vec![
        Machine {
            id: "diode-10w".into(),
            name: "Diode 10 W · 400×400 · GRBL".into(),
            kind: LaserKind::Diode,
            motion: Motion::Gantry,
            controller: Controller::Grbl,
            bed_w: 400.0,
            bed_h: 400.0,
            origin: Origin::FrontLeft,
            scale_x_pct: 0.0,
            scale_y_pct: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
            s_max: 1000.0,
            max_rate: 6000.0,
            accel: 1000.0,
            spot: 0.08,
            watts: 10.0,
            dynamic_power: true,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            options: Default::default(),
            custom_fields: Vec::new(),
            page_sends: Vec::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            finish_at: None,
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
            galvo: GalvoSettings::default(),
            plasma: Default::default(),
            blade: Default::default(),
        },
        Machine {
            id: "co2-60w".into(),
            name: "CO2 60 W · 600×400 · GRBL".into(),
            kind: LaserKind::Co2,
            motion: Motion::Gantry,
            controller: Controller::Grbl,
            bed_w: 600.0,
            bed_h: 400.0,
            origin: Origin::RearLeft,
            scale_x_pct: 0.0,
            scale_y_pct: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
            s_max: 1000.0,
            max_rate: 24000.0,
            accel: 3000.0,
            spot: 0.15,
            watts: 60.0,
            dynamic_power: true,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            options: Default::default(),
            custom_fields: Vec::new(),
            page_sends: Vec::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            finish_at: None,
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
            galvo: GalvoSettings::default(),
            plasma: Default::default(),
            blade: Default::default(),
        },
        Machine {
            id: "co2-ruida".into(),
            name: "CO2 80 W · 900×600 · Ruida (prototype)".into(),
            kind: LaserKind::Co2,
            motion: Motion::Gantry,
            controller: Controller::Ruida,
            bed_w: 900.0,
            bed_h: 600.0,
            origin: Origin::RearRight,
            scale_x_pct: 0.0,
            scale_y_pct: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
            s_max: 1000.0,
            max_rate: 24000.0,
            accel: 3000.0,
            spot: 0.15,
            watts: 80.0,
            dynamic_power: true,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            options: Default::default(),
            custom_fields: Vec::new(),
            page_sends: Vec::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            finish_at: None,
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
            galvo: GalvoSettings::default(),
            plasma: Default::default(),
            blade: Default::default(),
        },
        Machine {
            id: "co2-topwisdom".into(),
            name: "CO2 80 W · 900×600 · TopWisdom (prototype)".into(),
            kind: LaserKind::Co2,
            motion: Motion::Gantry,
            controller: Controller::Topwisdom,
            bed_w: 900.0,
            bed_h: 600.0,
            origin: Origin::RearRight,
            scale_x_pct: 0.0,
            scale_y_pct: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
            s_max: 1000.0,
            max_rate: 24000.0,
            accel: 3000.0,
            spot: 0.15,
            watts: 80.0,
            dynamic_power: true,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            options: Default::default(),
            custom_fields: Vec::new(),
            page_sends: Vec::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            finish_at: None,
            z_axis: false,
            plasma: Default::default(),
            blade: Default::default(),
            z_reverse: false,
            gcode: GcodeBlocks::default(),
            galvo: GalvoSettings::default(),
        },
        Machine {
            id: "co2-trocen".into(),
            name: "CO2 80 W · 900×600 · Trocen (prototype)".into(),
            kind: LaserKind::Co2,
            motion: Motion::Gantry,
            controller: Controller::Trocen,
            bed_w: 900.0,
            bed_h: 600.0,
            origin: Origin::RearRight,
            scale_x_pct: 0.0,
            scale_y_pct: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
            s_max: 1000.0,
            max_rate: 24000.0,
            accel: 3000.0,
            spot: 0.15,
            watts: 80.0,
            dynamic_power: true,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            options: Default::default(),
            custom_fields: Vec::new(),
            page_sends: Vec::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            finish_at: None,
            z_axis: false,
            plasma: Default::default(),
            blade: Default::default(),
            z_reverse: false,
            gcode: GcodeBlocks::default(),
            galvo: GalvoSettings::default(),
        },
        xtool("xtool-d1pro", "xTool D1 Pro / D1 Pro 2.0 · 430×400", "xtool-d", LaserKind::Diode, Motion::Gantry, 430.0, 400.0, 20.0, 230400),
        xtool("xtool-s1", "xTool S1 · 498×319 (USB)", "xtool-s1", LaserKind::Diode, Motion::Gantry, 498.0, 319.0, 20.0, 115200),
        xtool("xtool-f1", "xTool F1 / F1 Ultra · galvo (planned)", "xtool-v2", LaserKind::Fiber, Motion::Galvo, 115.0, 115.0, 20.0, 115200),
        xtool("xtool-p2", "xTool P2 / P2S · CO2 600×305 (planned)", "xtool-v2", LaserKind::Co2, Motion::Gantry, 600.0, 305.0, 55.0, 115200),
        xtool("xtool-m1", "xTool M1 / M1 Ultra · 385×300 (planned)", "xtool-v2", LaserKind::Diode, Motion::Gantry, 385.0, 300.0, 10.0, 115200),
        xtool("xtool-m2", "xTool M2 · diode 426×320 (planned)", "xtool-v2", LaserKind::Diode, Motion::Gantry, 426.0, 320.0, 10.0, 115200),
        xtool("xtool-x1", "xTool X1 · CO2 615×320", "xtool-v2", LaserKind::Co2, Motion::Gantry, 615.0, 320.0, 55.0, 115200),
        xtool("xtool-f2", "xTool F2 · diode + IR galvo 115×115 (planned)", "xtool-v2", LaserKind::Diode, Motion::Galvo, 115.0, 115.0, 15.0, 115200),
        xtool("xtool-f2ultra", "xTool F2 Ultra · MOPA + diode galvo 220×220 (planned)", "xtool-v2", LaserKind::Mopa, Motion::Galvo, 220.0, 220.0, 60.0, 115200),
        xtool("xtool-f2ultra-uv", "xTool F2 Ultra UV · UV galvo 200×200", "xtool-v2", LaserKind::Uv, Motion::Galvo, 200.0, 200.0, 5.0, 115200),
        Machine {
            id: "fiber-30w".into(),
            name: "Fiber Galvo 30 W · 110×110 lens".into(),
            kind: LaserKind::Fiber,
            motion: Motion::Galvo,
            controller: Controller::Bjjcz,
            bed_w: 110.0,
            bed_h: 110.0,
            origin: Origin::Center,
            scale_x_pct: 0.0,
            scale_y_pct: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
            s_max: 1000.0,
            max_rate: 300000.0,
            accel: 100000.0,
            spot: 0.03,
            watts: 30.0,
            dynamic_power: false,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            options: Default::default(),
            custom_fields: Vec::new(),
            page_sends: Vec::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            finish_at: None,
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
            galvo: GalvoSettings::default(),
            plasma: Default::default(),
            blade: Default::default(),
        },
        Machine {
            id: "mopa-60w".into(),
            name: "MOPA Galvo 60 W · 150×150 lens".into(),
            kind: LaserKind::Mopa,
            motion: Motion::Galvo,
            controller: Controller::Bjjcz,
            bed_w: 150.0,
            bed_h: 150.0,
            origin: Origin::Center,
            scale_x_pct: 0.0,
            scale_y_pct: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
            s_max: 1000.0,
            max_rate: 300000.0,
            accel: 100000.0,
            spot: 0.03,
            watts: 60.0,
            dynamic_power: false,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            options: Default::default(),
            custom_fields: Vec::new(),
            page_sends: Vec::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            finish_at: None,
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
            galvo: GalvoSettings::default(),
            plasma: Default::default(),
            blade: Default::default(),
        },
        Machine {
            id: "uv-5w".into(),
            name: "UV Galvo 5 W · 110×110 lens".into(),
            kind: LaserKind::Uv,
            motion: Motion::Galvo,
            controller: Controller::Bjjcz,
            bed_w: 110.0,
            bed_h: 110.0,
            origin: Origin::Center,
            scale_x_pct: 0.0,
            scale_y_pct: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
            s_max: 1000.0,
            max_rate: 200000.0,
            accel: 100000.0,
            spot: 0.02,
            watts: 5.0,
            dynamic_power: false,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            options: Default::default(),
            custom_fields: Vec::new(),
            page_sends: Vec::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            finish_at: None,
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
            galvo: GalvoSettings::default(),
            plasma: Default::default(),
            blade: Default::default(),
        },
        // ComMarker Omni 1: 5 W 355 nm UV galvo on a JCZ (EZCAD, "USBLMCV4", 9588:9899) card, the user's
        // (2026-12-04); 150 × 150 mm lens (70 mm optional), up to 10000 mm/s, manual focus (two red dots)
        Machine {
            id: "commarker-omni1".into(),
            name: "ComMarker Omni 1 · UV galvo 150×150 lens".into(),
            kind: LaserKind::Uv,
            motion: Motion::Galvo,
            controller: Controller::Bjjcz,
            bed_w: 150.0,
            bed_h: 150.0,
            origin: Origin::Center,
            scale_x_pct: 0.0,
            scale_y_pct: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
            s_max: 1000.0,
            max_rate: 600000.0,
            accel: 100000.0,
            spot: 0.02,
            watts: 5.0,
            dynamic_power: false,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            options: Default::default(),
            custom_fields: Vec::new(),
            page_sends: Vec::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            finish_at: None,
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
            // as recorded from the manufacturer's software (2026-12-04): frame 3000 mm/s, jumps 4000 mm/s, up to
            // 40 kHz; which mirror is X and the directions are a first guess (a frame shows them)
            galvo: GalvoSettings {
                galvo2_is_x: true,
                frame_speed: 3000.0,
                jump_speed: 4000.0,
                min_freq_khz: 20.0,
                max_freq_khz: 40.0,
                q_pulse: true,
                // LightBurn's JCZFiber defaults for it (the user's screenshot, 2026-12-04), which the recording
                // sent: laser on / off 300 / 100 µs, end 300, polygon 100, jumps 10 / 85 µs over 10 mm, max 7000 mm/s
                laser_on_delay: 300.0,
                laser_off_delay: 100.0,
                polygon_delay: 100.0,
                end_delay: 300.0,
                min_jump_delay: 10.0,
                max_jump_delay: 85.0,
                jump_distance_limit: 10.0,
                max_speed: 7000.0,
                // the 150 mm lens reaches 165 mm (the manufacturer's markcfg7 / jcz15.cor)
                field_size: 165.0,
                ..GalvoSettings::default()
            },
            plasma: Default::default(),
            blade: Default::default(),
        },
        // ComMarker COX: RF CO2 galvo on a BSL card, set up as its manual sets LightBurn (2026-12-02):
        // galvo 2 is X, delays on/off/end/polygon 0/100/50/80 µs, PWM 5–30 kHz; 140 mm lens A
        // (200 mm lens B in the catalog), auto focus with a motorized head
        Machine {
            id: "commarker-cox".into(),
            name: "ComMarker COX · CO2 galvo 140×140 lens".into(),
            kind: LaserKind::Co2,
            motion: Motion::Galvo,
            controller: Controller::Bsl,
            bed_w: 140.0,
            bed_h: 140.0,
            origin: Origin::Center,
            scale_x_pct: 0.0,
            scale_y_pct: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
            s_max: 1000.0,
            max_rate: 420000.0,
            accel: 100000.0,
            spot: 0.1,
            watts: 40.0,
            dynamic_power: false,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            options: Default::default(),
            custom_fields: Vec::new(),
            page_sends: Vec::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            finish_at: None,
            z_axis: false,
            plasma: Default::default(),
            blade: Default::default(),
            z_reverse: false,
            gcode: GcodeBlocks::default(),
            galvo: GalvoSettings { galvo2_is_x: true, pwm: true, min_freq_khz: 5.0, max_freq_khz: 30.0, ..GalvoSettings::default() },
        },
    ]
}

#[allow(clippy::too_many_arguments)]
fn xtool(id: &str, name: &str, family: &str, kind: LaserKind, motion: Motion, w: f64, h: f64, watts: f64, baud: u32) -> Machine {
    Machine {
        id: id.into(),
        name: name.into(),
        kind,
        motion,
        controller: Controller::Xtool,
        bed_w: w,
        bed_h: h,
        // xTool gantry machines work from the rear-left corner, Y down
        origin: if motion == Motion::Galvo { Origin::Center } else { Origin::RearLeft },
        scale_x_pct: 0.0,
        scale_y_pct: 0.0,
        offset_x: 0.0,
        offset_y: 0.0,
        s_max: 1000.0,
        max_rate: if motion == Motion::Galvo { 300000.0 } else { 24000.0 },
        accel: if motion == Motion::Galvo { 100000.0 } else { 3000.0 },
        spot: 0.08,
        watts,
        dynamic_power: true,
        baud,
        // G2/G3 support on xTool firmware is not documented — send lines
        arc_fitting: false,
        family: family.into(),
        options: Default::default(),
        custom_fields: Vec::new(),
        page_sends: Vec::new(),
        maker: String::new(),
        model: String::new(),
        home_first: false,
        rotary: Rotary::default(),
            start_from: StartFrom::default(),
            finish_at: None,
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
            galvo: GalvoSettings::default(),
            plasma: Default::default(),
            blade: Default::default(),
    }
}

impl Machine {
    /// Galvo cards whose power control PiLight hasn't learned for this laser source refuse to burn
    /// (the user, 2026-12-05). JCZ: UV as recorded on the Omni 1; fiber and MOPA from the published EZCAD (LMC)
    /// command list (the user's choice, 2026-12-05: power, Q-switch period, MOPA pulse width, master oscillator;
    /// the layer's values are sent as set, within the model's ranges). BSL: fiber and MOPA
    /// have records of their own (`bsl::FiberSet`, not yet tried with PiLight); CO2 and UV use the mapping worked out
    /// on the ComMarker COX's RF CO2 tube (`bsl::pulse`). Framing (red light) is unaffected. Returns why, or None when burning is allowed.
    pub fn power_unknown(&self) -> Option<String> {
        let known = match self.controller {
            Controller::Bjjcz => matches!(self.kind, LaserKind::Uv | LaserKind::Fiber | LaserKind::Mopa),
            _ => true,
        };
        if known {
            return None;
        }
        let card = "JCZ (EZCAD)";
        Some(format!(
            "PiLight doesn't know how this laser's {card} card sets the power of its {} source yet, so it won't burn with it: \
             framing works. PiLight still has to learn it from the manufacturer's software.",
            match self.kind { LaserKind::Fiber => "fiber", LaserKind::Mopa => "MOPA", LaserKind::Uv => "UV", LaserKind::Co2 => "CO2", LaserKind::Diode => "diode", LaserKind::Plasma => "plasma", LaserKind::Blade => "blade" }
        ))
    }

    /// What to do about a job or frame that runs off the work area. Placed at the head or a user origin it isn't where
    /// it's drawn, so moving the design wouldn't help (PiLight#179).
    pub fn how_to_move_in(&self) -> &'static str {
        match self.start_from.mode {
            StartMode::Absolute => "Move the design in from the edge",
            StartMode::Current => "Start from is set to Current position, so the job goes where the laser's head is, not where it's drawn. Move the head, or set Start from to Absolute",
            StartMode::User => "Start from is set to User origin, so the job goes to the origin you set, not where it's drawn. Set the origin somewhere else, or set Start from to Absolute",
        }
    }
    /// Design (top-left, Y down) → machine coordinates.
    pub fn to_machine(&self, x: f64, y: f64) -> (f64, f64) {
        let (x, y) = self.to_machine_unscaled(x + self.offset_x, y + self.offset_y);
        (x * (1.0 + self.scale_x_pct / 100.0), y * (1.0 + self.scale_y_pct / 100.0))
    }
    fn to_machine_unscaled(&self, x: f64, y: f64) -> (f64, f64) {
        match self.origin {
            Origin::FrontLeft => (x, self.bed_h - y),
            Origin::RearLeft => (x, y),
            Origin::RearRight => (self.bed_w - x, y),
            Origin::Center => (x - self.bed_w / 2.0, self.bed_h / 2.0 - y),
        }
    }
    /// Where the head goes when a job or frame is done (machine coordinates), or None to stay where it ended. Started from
    /// the head or a user origin: back where it was before. Placed as on the design: the laser's finish position; with
    /// none set, its zero (`start`, the planner's), but a Ruida is left to do as its own settings say.
    pub fn rest_at(&self, start: crate::model::Pt) -> Option<(f64, f64)> {
        let sf = &self.start_from;
        match sf.mode {
            StartMode::Current => Some(self.to_machine(sf.head_x, sf.head_y)),
            StartMode::User if sf.head_known => Some(self.to_machine(sf.head_x, sf.head_y)),
            StartMode::User => Some(self.to_machine(sf.user_x, sf.user_y)),
            StartMode::Absolute => match self.finish_at {
                Some(f) => f.on.then(|| {
                    // on the work area, whatever was typed
                    let (x0, y0) = if self.origin == Origin::Center { (-self.bed_w / 2.0, -self.bed_h / 2.0) } else { (0.0, 0.0) };
                    (f.x.clamp(x0, x0 + self.bed_w), f.y.clamp(y0, y0 + self.bed_h))
                }),
                None if self.controller == Controller::Ruida => None,
                None => Some(self.to_machine(start.x, start.y)),
            },
        }
    }
    /// A design point with the laser's Offset X / Y and Scale X / Y in it, still in design coordinates: for job files
    /// written in those (xTool's P-series). Galvo cards have their own field settings, so there it's the point itself.
    pub fn corrected(&self, x: f64, y: f64) -> (f64, f64) {
        if self.motion != Motion::Gantry {
            return (x, y);
        }
        let (mx, my) = self.to_machine(x, y);
        match self.origin {
            Origin::FrontLeft => (mx, self.bed_h - my),
            Origin::RearLeft => (mx, my),
            Origin::RearRight => (self.bed_w - mx, my),
            Origin::Center => (mx + self.bed_w / 2.0, self.bed_h / 2.0 - my),
        }
    }
    /// Machine → design coordinates.
    pub fn to_design(&self, x: f64, y: f64) -> (f64, f64) {
        let (x, y) = (x / (1.0 + self.scale_x_pct / 100.0), y / (1.0 + self.scale_y_pct / 100.0));
        let (x, y) = match self.origin {
            Origin::FrontLeft => (x, self.bed_h - y),
            Origin::RearLeft => (x, y),
            Origin::RearRight => (self.bed_w - x, y),
            Origin::Center => (x + self.bed_w / 2.0, self.bed_h / 2.0 - y),
        };
        (x - self.offset_x, y - self.offset_y)
    }
}

#[cfg(test)]
mod power_tests {
    use super::*;
    #[test]
    fn galvo_power_known_only_where_recorded() {
        let ps = presets();
        let get = |id: &str| ps.iter().find(|m| m.id == id).unwrap().clone();
        assert!(get("commarker-omni1").power_unknown().is_none());
        assert!(get("commarker-cox").power_unknown().is_none());
        assert!(get("diode-10w").power_unknown().is_none());
        assert!(get("fiber-30w").power_unknown().is_none());
        assert!(get("mopa-60w").power_unknown().is_none());
        // BSL: every source burns
        let mut bsl = get("commarker-cox");
        for kind in [LaserKind::Fiber, LaserKind::Mopa, LaserKind::Uv] {
            bsl.kind = kind;
            assert!(bsl.power_unknown().is_none());
        }
        // JCZ: a CO2 tube on an EZCAD card still isn't known
        let mut jcz_co2 = get("fiber-30w");
        jcz_co2.kind = LaserKind::Co2;
        assert!(jcz_co2.power_unknown().unwrap().contains("JCZ"));
    }
}

#[cfg(test)]
mod origin_tests {
    use super::*;

    #[test]
    fn rear_right_mirrors_x_only() {
        let mut m = presets().into_iter().next().unwrap();
        m.bed_w = 1400.0;
        m.bed_h = 900.0;
        m.origin = Origin::RearRight;
        assert_eq!(m.to_machine(1400.0, 0.0), (0.0, 0.0), "the rear-right corner is machine 0,0");
        assert_eq!(m.to_machine(100.0, 50.0), (1300.0, 50.0));
        assert_eq!(m.to_design(1300.0, 50.0), (100.0, 50.0));
    }

    #[test]
    fn scale_compensation_stretches_about_the_origin() {
        let mut m = presets().into_iter().find(|m| m.id == "diode-10w").unwrap();
        m.origin = Origin::RearLeft;
        m.scale_x_pct = 10.0;
        m.scale_y_pct = -20.0;
        let (x, y) = m.to_machine(100.0, 50.0);
        assert!((x - 110.0).abs() < 1e-9 && (y - 40.0).abs() < 1e-9);
        let (dx, dy) = m.to_design(x, y);
        assert!((dx - 100.0).abs() < 1e-9 && (dy - 50.0).abs() < 1e-9);
        m.origin = Origin::FrontLeft;
        let (dx, dy) = m.to_design(m.to_machine(30.0, 70.0).0, m.to_machine(30.0, 70.0).1);
        assert!((dx - 30.0).abs() < 1e-9 && (dy - 70.0).abs() < 1e-9);
    }

    #[test]
    fn offset_moves_the_burn_in_design_coordinates() {
        let mut m = presets().into_iter().find(|m| m.id == "diode-10w").unwrap();
        m.origin = Origin::FrontLeft;
        m.offset_x = 1.5;
        m.offset_y = -0.8;
        // +X right, +Y towards the front (design y down; machine y up from the front)
        let (x, y) = m.to_machine(100.0, 50.0);
        assert!((x - 101.5).abs() < 1e-9 && (y - (m.bed_h - 49.2)).abs() < 1e-9, "{x} {y}");
        m.scale_x_pct = 2.0;
        for origin in [Origin::FrontLeft, Origin::RearLeft, Origin::RearRight, Origin::Center] {
            m.origin = origin;
            let (mx, my) = m.to_machine(30.0, 70.0);
            let (dx, dy) = m.to_design(mx, my);
            assert!((dx - 30.0).abs() < 1e-9 && (dy - 70.0).abs() < 1e-9);
        }
    }
}
