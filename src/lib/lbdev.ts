// Read a LightBurn device file (.lbdev, JSON with a "DeviceList") into PiLight
// laser settings. Pure functions, so they can be tested in node.
import { t } from "./i18n";
import type { Controller, GcodeBlocks, Machine } from "./types";

export interface LbDevice {
  /** what LightBurn called it */
  name: string;
  /** the settings PiLight could take from it */
  patch: Partial<Machine>;
  /** what was read, for the user to check */
  found: string[];
  /** things PiLight couldn't carry over */
  notes: string[];
}

const num = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : typeof v === "string" && v.trim() && isFinite(+v) ? +v : undefined);

/** Every device in the file. Throws with a readable message if it isn't one. */
export function parseLbdev(text: string): LbDevice[] {
  let raw: { DeviceList?: Record<string, unknown>[] };
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(t("That file isn't a LightBurn device file (.lbdev)."));
  }
  const list = Array.isArray(raw?.DeviceList) ? raw.DeviceList : [];
  if (!list.length) throw new Error(t("No devices were found in that LightBurn file."));
  return list.map(readDevice);
}

function readDevice(d: Record<string, unknown>): LbDevice {
  const s = (d.Settings ?? {}) as Record<string, unknown>;
  const patch: Partial<Machine> = {};
  const found: string[] = [];
  const notes: string[] = [];
  const name = String(d.DisplayName || d.Name || t("LightBurn laser")).trim();

  // controller: LightBurn's device type ("GRBL", "GRBL-M3", "Ruida", "EZCAD2"…)
  const kind = `${d.Name ?? ""} ${d.ProfilePath ?? ""}`.toLowerCase();
  let controller: Controller = "grbl";
  if (kind.includes("ruida")) controller = "ruida";
  else if (kind.includes("topwisdom")) controller = "topwisdom";
  else if (kind.includes("trocen")) controller = "trocen";
  else if (kind.includes("bsl")) controller = "bsl";
  else if (kind.includes("ezcad") || kind.includes("jcz") || kind.includes("galvo")) controller = "bjjcz";
  else if (!kind.includes("grbl") && !kind.includes("gcode") && !kind.includes("marlin") && !kind.includes("smoothie"))
    notes.push(t("LightBurn's “{Name}” controller is treated as GRBL G-code.", { Name: String(String(d.Name)) }));
  patch.controller = controller;
  found.push(`controller: ${controller === "grbl" ? (kind.includes("custom gcode") ? "custom G-code" : "GRBL") : controller === "ruida" ? "Ruida" : controller === "topwisdom" ? "TopWisdom" : controller === "trocen" ? "Trocen" : controller === "bsl" ? t("BSL galvo") : t("EZCAD galvo")}`);
  if (controller === "bjjcz" || controller === "bsl") Object.assign(patch, { motion: "galvo", origin: "center", kind: "fiber" } satisfies Partial<Machine>);

  const w = num(d.Width), h = num(d.Height);
  if (w && h) {
    patch.bedW = w;
    patch.bedH = h;
    found.push(t("work area {w} × {h} mm", { w: String(w), h: String(h) }));
  }
  // LightBurn mirrors X / Y for machines whose origin is on the right / at the back (Ruida CO2 lasers: both)
  if (patch.motion !== "galvo") {
    const right = d.MirrorX === true, rear = d.MirrorY === true;
    patch.origin = rear ? (right ? "rearRight" : "rearLeft") : "frontLeft";
    if (right && !rear) notes.push("Its origin is at the front right; LaserDog places it at the front left. Check the origin in Device Settings.");
    found.push(`origin ${{ rearRight: "rear right", rearLeft: "rear left", frontLeft: "front left", center: "center" }[patch.origin]}`);
  }

  const baud = num(s.BaudRate);
  if (baud && s.AllowComms !== false) {
    patch.baud = baud;
    found.push(t("baud rate {v}", { v: String(baud.toLocaleString()) }));
  }
  // the manufacturer's macros (LightBurn's Macro0…Macro9); ones that set up Wi-Fi carry a network name and password
  // from the manufacturer's own computer, so they're left out
  const macros: NonNullable<Machine["macros"]> = [];
  let privateMacros = 0;
  // older files keep them as Settings ▸ MacroN_Content / MacroN_Label, newer ones as a "Macros" list of
  // { Content, Label } beside the settings (Acmer's X1 package, 2026-12-05)
  const listed = Array.isArray(d.Macros) ? (d.Macros as Record<string, unknown>[]) : [];
  const raw = listed.length
    ? listed.map((m) => [m?.Content, m?.Label])
    : Array.from({ length: 10 }, (_, i) => [s[`Macro${i}_Content`], s[`Macro${i}_Label`]]);
  raw.forEach(([content, title], i) => {
    const gcode = String(content ?? "").replace(/\r\n?/g, "\n").trim();
    const label = String(title ?? "").trim();
    if (!gcode) return;
    if (/password|ssid|\bsta\//i.test(gcode)) { privateMacros++; return; }
    macros.push({ id: `lb${i}`, name: label || `Macro ${i + 1}`, gcode });
  });
  if (macros.length) {
    patch.macros = macros;
    found.push(`${macros.length} macro${macros.length > 1 ? "s" : ""} (${macros.map((m) => m.name).join(", ")})`);
  }
  if (privateMacros) notes.push(t("Left out {v} with Wi-Fi network details.", { v: String(privateMacros === 1 ? "a macro" : `${privateMacros} macros`) }));
  // the manufacturer's own G-code (LightBurn "Custom GCode" devices such as the Bambu Lab R1)
  const blocks = readBlocks(s.GCodeBlocks);
  if (blocks) {
    patch.gcode = blocks;
    const parts = [blocks.header && "file header", blocks.start && "start", blocks.end && "end", blocks.afterRapid && t("after each rapid move")].filter(Boolean);
    if (parts.length) found.push(t("its own G-code ({v})", { v: String(parts.join(", ")) }));
    if (!blocks.fireCodes) found.push(t("power set on each move (no M3/M5)"));
    const g = s.GCodeBlocks as Record<string, unknown>;
    if (String(g.print_progress ?? "").trim()) notes.push(t("Progress reports in the file (M73) aren't written yet."));
  }
  // devices LightBurn doesn't talk to: it only saves files for them
  if (s.AllowComms === false) {
    patch.fileOnly = true;
    patch.connKind = "file";
    patch.address = "";
    found.push(t("jobs saved as G-code files"));
  } else if (controller === "topwisdom" || controller === "trocen") {
    patch.connKind = "file";
    patch.address = "";
    found.push(t("jobs saved as files for a USB stick"));
  } else if (controller === "ruida") {
    patch.connKind = "ruida";
    patch.address = "";
  } else {
    const type = String(d.Type ?? "Serial").toLowerCase();
    patch.connKind = type.includes("tcp") || type.includes("ethernet") || type.includes("network") || type.includes("udp") ? "tcp" : "serial";
    // the file's port (CommPort: COM3, /dev/…) is ignored: it was saved on whichever computer made the file, so the
    // person picks or finds their own (the user, 2026-12-05)
    patch.address = "";
  }

  const sMax = num(s.S_Scale);
  if (sMax) {
    patch.sMax = sMax;
    found.push(t("max power S{sMax}", { sMax: String(sMax) }));
  }
  // LightBurn's preview settings (Sim_…), only for its time estimates: not the laser's real limits. Used until a GRBL
  // laser connects and reports its own ($110 / $120, `syncFromController` in actions/laser.ts)
  const speed = num(s.Sim_MaxSpeedX) ?? num(s.Sim_RapidSpeed);
  const acc = num(s.Sim_MaxAccelX);
  if (speed) patch.maxRate = Math.round(speed * 60); // LightBurn: mm/s; LaserDog: mm/min
  if (acc) patch.accel = acc;
  if (speed || acc) notes.push(t("Speed and acceleration ({v}) are LightBurn's time-estimate settings, used until the laser reports its own when it connects.", { v: String([speed && `${speed} mm/s`, acc && `${acc} mm/s²`].filter(Boolean).join(", ")) }));
  if (s.EnableZ === true) {
    patch.zAxis = true;
    // LightBurn's "negative Z" = deeper is −Z (PiLight's normal direction)
    patch.zReverse = s.NegativeZ === false;
    found.push("motorized Z");
  }
  if (d.HomeOnStartup === true) {
    patch.homeOnConnect = true;
    found.push(t("homes when connected"));
  }
  // power, when the name says (e.g. "Aliencell X1 20W")
  const watts = /(\d+(?:\.\d+)?)\s*w(?:att)?s?\b/i.exec(name);
  if (watts) patch.watts = +watts[1];
  if (d.EnableProcessOffset === true) notes.push(t("Its laser / pointer offset isn't carried over."));
  if (d.ReverseIntervalCompensation === true && Array.isArray(d.ReverseIntervals) && d.ReverseIntervals.length)
    notes.push(t("Its scan offset table (lining up back-and-forth engraving) isn't used yet."));
  return { name, patch, found, notes };
}

/** LightBurn's GCodeBlocks → PiLight's, or null when it has nothing PiLight uses. */
function readBlocks(raw: unknown): GcodeBlocks | null {
  if (!raw || typeof raw !== "object") return null;
  const g = raw as Record<string, unknown>;
  const text = (k: string) => (typeof g[k] === "string" ? (g[k] as string).replace(/\r\n/g, "\n").trim() : "");
  const fireOn = text("fire_on");
  const b: GcodeBlocks = {
    header: text("header"),
    start: text("start_user"),
    // LightBurn sends its own end commands after the user's end block
    end: [text("end_user"), text("end_cmd")].filter(Boolean).join("\n"),
    // LightBurn leaves fire_on empty when power is only the S on each move
    fireCodes: "fire_on" in g ? fireOn !== "" : true,
    airOn: text("air_on"),
    airOff: text("air_off"),
    // the rapid-move template's lines after the move itself (WeCreat: M16)
    afterRapid: text("move_rapid").split("\n").slice(1).map((l) => l.trim()).filter(Boolean).join("\n"),
  };
  return b.header || b.start || b.end || !b.fireCodes || b.airOn || b.airOff || b.afterRapid ? b : null;
}
