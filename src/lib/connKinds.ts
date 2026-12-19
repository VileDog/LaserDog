// The ways PiLight can connect to a given laser.
import type { ConnKind } from "./store";
import type { Machine } from "./types";
import { DEFAULT_CONNECT, DRIVERS, ownDriver } from "./pidev/drivers";

export function connKindsFor(m: Pick<Machine, "controller" | "family" | "fileOnly" | "virtualLaser"> | null): [ConnKind, string][] {
  // a virtual laser added before any laser could be simulated (until 2026-12-12): it can only be simulated
  if (m?.virtualLaser) return [["virtual", "Virtual Laser"]];
  // lasers that take a G-code file (e.g. Bambu Lab R1: sent from the manufacturer's app or a card)
  if (m?.fileOnly) return [["file", "Save G-code file"]];
  // the laser's driver says (pidev/drivers.ts `connect`)
  return (ownDriver(m)?.connect ?? DEFAULT_CONNECT).kinds as [ConnKind, string][];
}

/** PiLight only saves job files for it: there's nothing to connect to or test. */
export const savesOnly = (m: Pick<Machine, "controller" | "family" | "fileOnly" | "virtualLaser">) => connKindsFor(m).every(([k]) => k === "file");

/** Its job files are the laser's own format, not G-code (a Ruida's .rd, a TopWisdom's .out, a Trocen's .ud5). */
export const ownJobFile = (m: Pick<Machine, "controller" | "family"> | null) => !!ownDriver(m) && !ownDriver(m)!.caps?.gcodeJobs;

/** How a laser connects when PiLight connects it by itself (at launch, or picked in the Laser pane): the connection it
 *  used last if its driver still offers it, else the driver's first with no address. `auto` only where it has connected
 *  there before (a USB serial laser's port is found again, also one never connected yet; the virtual laser always): a
 *  saved connection its driver doesn't offer (a galvo once set to serial) never connects by itself, so it can't pick up
 *  another laser's USB port. */
export function connectionOf(m: Pick<Machine, "controller" | "family" | "fileOnly" | "virtualLaser" | "connKind" | "address">): { kind: ConnKind; address: string; auto: boolean } {
  const ks = connKindsFor(m);
  const kind = ks.some(([x]) => x === m.connKind) ? m.connKind! : ks[0][0];
  const address = kind === m.connKind ? m.address ?? "" : "";
  const auto = kind !== "file" && !m.fileOnly && (kind === "virtual" || (kind === "serial" && (!m.connKind || m.connKind === "serial")) || !!address);
  return { kind, address, auto };
}

/** A laser found answering on a connection type that a driver for its controller offers: that driver's protocol
 *  family (an xTool set up as a D-series that answers as a V2 switches to the V2). Undefined when no driver with
 *  profiles offers it (a plain network laser stays as it is). */
export function familyFor(m: Pick<Machine, "controller">, kind: string): string | undefined {
  const d = DRIVERS.find((d) => d.controller === m.controller && d.profiles && d.connect?.kinds.some(([k]) => k === kind));
  return d?.profiles && Object.values(d.profiles)[0]?.family;
}

/** A laser found on the network at this connection type can be this laser: its own driver offers the type, or a
 *  driver of its controller does (`familyFor`). */
export function fitsFound(m: Pick<Machine, "controller" | "family" | "fileOnly" | "virtualLaser">, kind: string): boolean {
  return familyFor(m, kind) !== undefined || connKindsFor(m).some(([k]) => k === kind);
}

/** A tab whose laser is simulated (`simulateLaser`; any laser can be): connected to PiLight's own simulation,
 *  shown in the Virtual Laser window. Nothing burns. */
export const simulating = (s: { connected: boolean; connKind: string }) => s.connected && s.connKind === "virtual";

/** A tab's connection to the laser itself: what to go back to when a simulation ends, and what to remember. A simulation
 *  is never remembered, so PiLight doesn't start one by itself. */
export function realLink(s: { machine: Machine | null; connKind: ConnKind; address: string }): { connKind: ConnKind; address: string } {
  if (s.connKind !== "virtual" || !s.machine) return { connKind: s.connKind, address: s.address };
  const c = connectionOf(s.machine);
  return { connKind: c.kind, address: c.address };
}

export type LinkKind = "usb" | "wifi" | "ethernet";
export const LINK_LABEL: Record<LinkKind, string> = { usb: "USB", wifi: "Wi-Fi", ethernet: "Ethernet" };

/** The physical connections (USB, Wi-Fi, Ethernet) this laser has, and the PiLight connection each one uses.
 *  Empty for lasers that don't connect (virtual, file only). */
export function linksFor(m: (Pick<Machine, "controller" | "family" | "fileOnly" | "virtualLaser" | "motion"> & { profile?: string }) | null): Partial<Record<LinkKind, ConnKind>> {
  if (m?.virtualLaser || m?.fileOnly) return {};
  const d = ownDriver(m);
  const c = d?.connect ?? DEFAULT_CONNECT;
  const own = m?.profile ? d?.profiles?.[m.profile]?.links : undefined;
  return (own || (m?.motion === "galvo" && c.galvoLinks) || c.links) as Partial<Record<LinkKind, ConnKind>>;
}

/** The laser's physical connection: as chosen, or guessed from its connection type. */
export function linkOf(m: Pick<Machine, "link" | "connKind" | "address">): LinkKind | undefined {
  if (m.link) return m.link;
  if (isUsbAddress(m.address)) return "usb";
  if (m.connKind === "serial") return "usb";
  if (m.connKind === "tcp" || m.connKind === "xtool-wifi" || m.connKind === "xtool-v2" || m.connKind === "aliencell") return "wifi";
  if (m.connKind === "ruida") return "ethernet";
  return undefined;
}

/** An xTool network model on its USB cable: PiLight finds its address when connecting. */
export const USB_ADDRESS = "usb";
export function isUsbAddress(a?: string): boolean {
  return (a ?? "").trim().toLowerCase() === USB_ADDRESS;
}

/** An IPv4 address (each part 0–255), optionally with :port. */
export function isIp(a: string): boolean {
  const [ip, port, ...rest] = a.trim().split(":");
  if (rest.length || (port !== undefined && !(/^\d{1,5}$/.test(port) && +port > 0 && +port <= 65535))) return false;
  const parts = ip.split(".");
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && +p <= 255);
}
