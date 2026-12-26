// Laser test (ui/LaserTestWizard.tsx): which steps it has, and how a laser's own app can be recorded. No UI here.
import { t as tr } from "./i18n";
import type { NetLaser, UsbLaser } from "./api";
import { capsFor, linkCaps } from "./caps";
import { isIp, isUsbAddress } from "./connKinds";
import type { Machine } from "./types";

/** A laser to record, by how it's reached: "serial" (GRBL on USB), "grbl" and "ruida" (network), "xtool", "network"
 *  (anything else on the network) or "usb" (a galvo card on raw USB: not yet). */
export interface Target {
  kind: "serial" | "grbl" | "ruida" | "xtool" | "network" | "usb";
  /** what it says it is, or its name in PiLight */
  name: string;
  /** USB port, or IP address (with :port when it isn't the usual one); "usb" for an xTool on its USB cable */
  address: string;
  baud: number;
}

/** How it's recorded: "bridge" (the app talks to PiLight, which passes everything on; no password), "listen" (the Mac's
 *  own network recorder) or "redirect" (xTool Studio through PiLight). The last two change nothing in the app. */
export type Way = "bridge" | "listen" | "redirect";
export type Os = "mac" | "windows" | "linux";

export const STEPS = [
  { id: "connect", title: tr("Connect the laser"), mark: "Connect" },
  { id: "frame", title: tr("Frame a 20 mm square"), mark: "Frame" },
  { id: "run", title: tr("Run the square"), mark: "Run" },
  { id: "pause", title: tr("Run it, pause, resume"), mark: "Pause and resume" },
  { id: "stop", title: tr("Run it, stop partway"), mark: "Stop" },
] as const;

/** The steps of PiLight's own test of this laser: no pausing where PiLight can't pause it, or the test says it failed
 *  (a galvo, issue 90), and no pausing or stopping where only the laser's own button does (Aliencell over Wi-Fi, the
 *  user, 2026-12-23). A recording of another app has them all. */
export const stepsFor = (m: Machine | null | undefined, mine: boolean) => {
  const link = linkCaps({ machine: m, connKind: m?.connKind });
  return STEPS.filter((x) => !(mine && ((x.id === "pause" && (link.noPause || link.controlsOnLaser)) || (x.id === "stop" && link.controlsOnLaser))));
};

/** What has to be pressed in a step of PiLight's own test before it can count as worked (the user, 2026-12-23: tests
 *  came in with steps marked as worked that were never run). */
export const pressFor = (id: (typeof STEPS)[number]["id"]): "Frame" | "Start" | null => (id === "connect" ? null : id === "frame" ? "Frame" : "Start");

/** PiLight's laser as something to record; null while its address isn't known (it has to be found or typed). */
export function targetOf(m: Machine): Target | null {
  const base = { name: m.name, address: m.address ?? "", baud: m.baud || 115200 };
  if (m.connKind === "usb-galvo" || m.controller === "bsl" || m.controller === "bjjcz") return { ...base, kind: "usb", address: "" };
  const net = isIp(base.address);
  if (m.controller === "ruida") return net ? { ...base, kind: "ruida" } : null;
  const rec = capsFor(m).recorder;
  if (rec === "xtool") return net || isUsbAddress(base.address) ? { ...base, kind: "xtool" } : null;
  if (m.connKind === "serial") return base.address ? { ...base, kind: "serial" } : null;
  return net ? { ...base, kind: rec === "grbl" && m.connKind === "tcp" ? "grbl" : "network" } : null;
}

export function targetsFound(usb: { port: string; desc: string; baud: number; firmware: string }[], net: NetLaser[], cards: UsbLaser[]): Target[] {
  return [
    ...usb.map((f): Target => ({ kind: "serial", name: `${f.desc} ${f.firmware}`.trim(), address: f.port, baud: f.baud })),
    ...net.map((n): Target => {
      const xtool = n.connKind.startsWith("xtool");
      return {
        kind: n.connKind === "tcp" ? "grbl" : n.connKind === "ruida" ? "ruida" : xtool ? "xtool" : "network",
        name: !xtool || /xtool/i.test(n.model) ? n.model : `xTool ${n.model}`.trim(),
        address: n.usb ? "usb" : n.address, baud: 115200,
      };
    }),
    ...cards.map((u): Target => ({ kind: "usb", name: u.name, address: "", baud: 0 })),
  ];
}

/** The app to suggest for a laser just picked: xTool Studio runs only xTools; any other choice stays. */
export const appFor = (kind: Target["kind"], now: string): string =>
  kind === "xtool" ? "xTool Studio" : now === "xTool Studio" ? "LightBurn" : now;

/** The least a step records when its work was done. An xTool connection says about 150 bytes every few seconds with
 *  nothing going on; a frame or a job is 17 KB and up (the user's P3, 2026-12-16). */
export const leastBytes = (kind: Target["kind"]): number => (kind === "xtool" ? 2000 : 1);

export const wayFor = (t: Target, listen: boolean): Way =>
  t.kind === "xtool" ? "redirect" : t.kind === "network" || (listen && t.kind !== "serial") ? "listen" : "bridge";

/** Why this laser's app can't be recorded on this computer: [heading, text]; null when it can. */
export function cantRecord(t: Target, os: Os): [string, string] | null {
  // Windows' own USB trace has no data bytes (tried 2026-12-17); seeing them takes an extra driver (USBPcap)
  if (t.kind === "usb")
    return [tr("This laser can't be recorded"), os === "linux"
      ? tr("LaserDog can't yet see what another app sends over USB to a galvo laser like this one. You can still test the laser with LaserDog itself.")
      : tr("LaserDog can't see what another app sends over USB to a galvo laser like this one: {os} doesn't allow it without an extra driver. You can still test the laser with LaserDog itself.", { os: os === "windows" ? "Windows" : "macOS" })];
  if (os !== "mac" && (t.kind === "xtool" || t.kind === "network"))
    return [tr("This laser needs a Mac to record"), t.kind === "xtool" ? tr("LaserDog can record xTool lasers only on a Mac so far.") : tr("LaserDog can record this kind of laser only on a Mac so far.")];
  return null;
}

/** What `api.recorderStart` needs: the address, the laser's ports and the way. */
export function startArgs(t: Target, listen: boolean): { host: string; ports: number[]; way: "redirect" | "point" | "serial" | "ruida" | "listen"; baud: number } {
  const baud = t.baud || 115200;
  if (t.kind === "serial") return { host: t.address, ports: [], way: "serial", baud };
  const [host, port] = t.address.split(":");
  const w = wayFor(t, listen);
  if (w !== "bridge") return { host, ports: [], way: w, baud };
  return t.kind === "ruida" ? { host, ports: [], way: "ruida", baud } : { host, ports: [Number(port) || 23], way: "point", baud };
}
