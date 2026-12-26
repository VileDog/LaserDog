// JCZ (EZCAD) lasers: the manufacturer's files. The settings file (`markcfg<N>`, N = the lens) is read once,
// when someone adds a JCZ laser of their own; the lens corrections file (`.cor`) can also be chosen later in
// Device Settings ▸ Advanced. Both come on the laser's USB stick or the manufacturer's download.
import { t } from "./i18n";
import { open as openFile } from "@tauri-apps/plugin-dialog";
import { api } from "./api";
import { toast } from "./store";
import type { GalvoSettings } from "./types";

/** Ask for a lens corrections file; `suggest` is the one the settings file names (found next to it). Returns the
 *  galvo settings with it, or null if none was chosen. A file for another lens field is warned about, still used. */
export async function chooseCor(g: GalvoSettings, suggest?: { name: string | null; path: string | null }): Promise<GalvoSettings | null> {
  const f = await openFile({
    multiple: false,
    title: suggest?.name ? t("Now choose the lens corrections file (the settings name {name})", { name: String(suggest.name) }) : t("Choose the lens corrections file (.cor)"),
    defaultPath: suggest?.path ?? undefined,
    filters: [{ name: "Lens corrections", extensions: ["cor", "COR"] }],
  });
  if (typeof f !== "string") {
    if (suggest) toast(t("No lens corrections file: you can choose one later in Device Settings, or run Field calibration."));
    return null;
  }
  try {
    const [cor, warn] = await api.jczLoadCor(f, g.fieldSize ?? 0);
    // as LightBurn: the lens field comes from the corrections file itself (65536 ÷ its units per mm)
    const fieldSize = Math.round((65536 / cor.unitsPerMm) * 100) / 100;
    toast(warn ? t("{v}. LaserDog uses the file's {fieldSize} mm.", { v: String(warn.split(".")[0]), fieldSize: String(fieldSize) }) : t("Lens corrections loaded ({v}, {fieldSize} mm field).", { v: String(f.split(/[\\/]/).pop()), fieldSize: String(fieldSize) }), warn ? "error" : "info");
    return { ...g, cor, fieldSize };
  } catch (e) {
    toast(String(e), "error");
    return null;
  }
}

/** Ask for the manufacturer's settings file, then its lens corrections file. Returns the galvo settings, the
 *  work area if the files say it, and what was read; null if canceled or unreadable. */
export async function chooseManufacturerSettings(g: GalvoSettings): Promise<{ galvo: GalvoSettings; workArea: [number, number] | null; found: string[] } | null> {
  const f = await openFile({ multiple: false, title: t("Choose the manufacturer's settings file (markcfg…)") });
  if (typeof f !== "string") return null;
  try {
    const r = await api.jczLoadSettings(f, g);
    toast(t("Manufacturer's settings read: {v}.", { v: String(r.found.join(", ")) }));
    const withCor = await chooseCor(r.galvo, { name: r.corName, path: r.corPath });
    return { galvo: withCor ?? r.galvo, workArea: r.workArea, found: r.found };
  } catch (e) {
    toast(String(e), "error");
    return null;
  }
}
