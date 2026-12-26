// Help: reporting a problem or idea, and the laser test.
import { t } from "../i18n";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { getState, setState, toast } from "../store";
import type { Machine } from "../types";
import { galvoCard } from "../caps";
import { savesOnly, simulating } from "../connKinds";
import { disconnectLaser } from "./laser";

// ---------------------------------------------------------------- bug reports

/** LaserDog repository where people report problems and suggest features. */
export const ISSUES_REPO = "https://github.com/VileDog/LaserDog";
const CONNECTION: Record<string, string> = {
  serial: "USB", tcp: "Wi-Fi / network", "xtool-wifi": "Wi-Fi / network", "xtool-v2": "Wi-Fi / network",
  file: "Not connected / saving files", virtual: "Simulated",
};

/** Open a new LaserDog report in the browser with the app version, computer and laser filled in. */
/** Help ▸ Setup Checklist… (`SetupChecklist.tsx`): for the laser picked in the Laser panel. Galvo-card lasers keep
 *  theirs in Device Settings ▸ Advanced, so that opens there. */
export function openSetupChecklist() {
  const m = getState().machine;
  if (!m) return toast(t("Add a laser first (the + button in the Laser panel)."), "error");
  setState(galvoCard(m) ? { machineDraft: m, setupOpen: true } : { setupOpen: true });
}

/** Laser test: five short steps run by PiLight, or by another app while PiLight records it, and a report. For the given
 *  laser (just added), or the one picked in the Laser pane, or none yet. `runBy`: go straight to testing PiLight. */
export function openLaserTest(m?: Machine, runBy?: "pilight") {
  const s = getState();
  const now = s.machine && !s.machine.virtualLaser && !savesOnly(s.machine) ? { ...s.machine, connKind: s.connKind, address: s.address } : null;
  // the test is of the laser itself
  if (simulating(s)) return toast(t("Press Stop Simulating in the Laser panel first, then test the laser itself."), "info");
  if (s.connected && m && s.machine?.id !== m.id) disconnectLaser();
  setState({ laserTest: { machine: m ?? now, runBy } });
}

export async function reportIssue(kind: "bug" | "feature") {
  const q = new URLSearchParams({ template: `${kind}.yml` });
  const m = getState().machine;
  const laser = m ? (m.maker && m.model ? `${m.maker} ${m.model}` : m.name) : "none";
  if (kind === "bug") {
    const [version, os] = await Promise.all([
      import("@tauri-apps/api/app").then((a) => a.getVersion()).catch(() => ""),
      api.osVersion().catch(() => ""),
    ]);
    if (version) q.set("version", version);
    if (os) {
      q.set("os", os.startsWith("macOS") ? "macOS" : os.startsWith("Windows") ? "Windows" : "Linux");
      q.set("os_version", os);
    }
    q.set("laser", laser);
    const conn = CONNECTION[getState().connKind];
    if (conn) q.set("connection", conn);
  } else if (m) {
    q.set("laser", laser);
  }
  await browse(`${ISSUES_REPO}/issues/new?${q}`);
}

/** Help ▸ PiLight Help: the help pages on the website, in the browser. */
export const openHelp = () => browse("https://pilight.app/help/");

/** PiLight development Discord channel, in the browser (or Discord app, if it handles the link). */
export const DISCORD_URL = "https://discord.com/channels/1585676082130985093/1585676083406180544";
export const openDiscord = () => browse(DISCORD_URL);
export const COFFEE_URL = "https://buymeacoffee.com/VileDog";
export const openCoffee = () => browse(COFFEE_URL);

async function browse(url: string) {
  try {
    await api.openUrl(url);
  } catch (e) {
    toast(t("Couldn't open your browser: {e}", { e: String(e) }), "error");
  }
}
