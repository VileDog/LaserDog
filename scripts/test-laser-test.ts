// npm run test-laser-test: which lasers the laser test can record, and how (src/lib/laserTest.ts).
import { appFor, leastBytes, cantRecord, pressFor, startArgs, stepsFor, targetOf, targetsFound, wayFor, type Target } from "../src/lib/laserTest";
import type { Machine } from "../src/lib/types";

let n = 0, bad = 0;
const is = (what: string, got: unknown, want: unknown) => {
  n++;
  if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.error(`FAIL ${what}: ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`); }
};
const m = (p: Partial<Machine>) => ({ name: "L", baud: 115200, motion: "gantry", kind: "diode", controller: "grbl", ...p }) as Machine;
const kind = (p: Partial<Machine>) => targetOf(m(p))?.kind ?? null;

is("GRBL on USB", kind({ connKind: "serial", address: "/dev/cu.usbserial-1" }), "serial");
is("GRBL on USB, port not known", kind({ connKind: "serial", address: "" }), null);
is("GRBL on the network", kind({ connKind: "tcp", address: "192.168.1.5" }), "grbl");
is("GRBL on the network, no address", kind({ connKind: "tcp" }), null);
is("Ruida", kind({ controller: "ruida", connKind: "ruida", address: "10.0.0.2" } as Partial<Machine>), "ruida");
is("xTool on the network", kind({ controller: "xtool", family: "xtool-v2", connKind: "xtool-v2", address: "10.0.0.2" } as Partial<Machine>), "xtool");
is("xTool on its USB cable", targetOf(m({ controller: "xtool", family: "xtool-v2", connKind: "xtool-v2", address: "usb" } as Partial<Machine>))?.address, "usb");
is("a galvo card", kind({ controller: "bjjcz", connKind: "usb-galvo", motion: "galvo" } as Partial<Machine>), "usb");

const t = (kind: Target["kind"], address = "10.0.0.2"): Target => ({ kind, name: "", address, baud: 0 });
is("ways", [wayFor(t("serial"), true), wayFor(t("grbl"), false), wayFor(t("grbl"), true), wayFor(t("ruida"), false), wayFor(t("network"), false), wayFor(t("xtool"), true)],
  ["bridge", "bridge", "listen", "bridge", "listen", "redirect"]);
for (const os of ["mac", "windows", "linux"] as const) {
  is(`${os} can't`, (["serial", "grbl", "ruida", "xtool", "network", "usb"] as const).filter((k) => cantRecord(t(k), os)), os === "mac" ? ["usb"] : ["xtool", "network", "usb"]);
}
// a USB galvo can't be recorded on any system, and the reason doesn't promise what isn't coming (the user, 2026-12-17)
for (const os of ["mac", "windows", "linux"] as const) {
  const why = cantRecord(t("usb", ""), os)!;
  is(`${os}: a USB galvo, and what's left`, [why[0], /planned/.test(why[1]), /with LaserDog itself/.test(why[1])], ["This laser can't be recorded", false, true]);
}
is("USB start", startArgs({ ...t("serial", "COM3"), baud: 230400 }, false), { host: "COM3", ports: [], way: "serial", baud: 230400 });
is("network start", startArgs(t("grbl"), false), { host: "10.0.0.2", ports: [23], way: "point", baud: 115200 });
is("its own port", startArgs(t("grbl", "10.0.0.2:8080"), false), { host: "10.0.0.2", ports: [8080], way: "point", baud: 115200 });
is("listen start", startArgs(t("grbl", "10.0.0.2:8080"), true), { host: "10.0.0.2", ports: [], way: "listen", baud: 115200 });
is("Ruida start", startArgs(t("ruida"), false).way, "ruida");
is("xTool USB start", startArgs(t("xtool", "usb"), false), { host: "usb", ports: [], way: "redirect", baud: 115200 });

const f = targetsFound([{ port: "COM3", desc: "USB Serial", baud: 115200, firmware: "Grbl 1.1" }],
  [{ address: "10.0.0.3", connKind: "tcp", model: "Grbl 1.1h", usb: false }, { address: "172.25.3.1", connKind: "xtool-v2", model: "", usb: true },
    { address: "10.0.0.4", connKind: "xtool-wifi", model: "D1 Pro", usb: false }, { address: "10.0.0.5", connKind: "aliencell", model: "Aliencell X1", usb: false }],
  [{ controller: "bsl", name: "BSL card", maker: "", product: "", vid: 1, pid: 2 }]);
is("found kinds", f.map((x) => x.kind), ["serial", "grbl", "xtool", "xtool", "network", "usb"]);
is("found names", f.map((x) => x.name), ["USB Serial Grbl 1.1", "Grbl 1.1h", "xTool", "xTool D1 Pro", "Aliencell X1", "BSL card"]);
is("found xTool on USB", f[2].address, "usb");

is("app suggested", [appFor("serial", "xTool Studio"), appFor("xtool", "LightBurn"), appFor("serial", "Another app"), appFor("ruida", "LightBurn")],
  ["LightBurn", "xTool Studio", "Another app", "LightBurn"]);

// PiLight can't pause a USB galvo, so its own test doesn't ask for it (issue 90); other apps' recordings do
const steps = (p: Partial<Machine>, mine: boolean) => stepsFor(m(p), mine).map((x) => x.id).join(" ");
const card = { controller: "bjjcz", connKind: "usb-galvo", motion: "galvo" } as Partial<Machine>;
is("steps on a galvo card", steps(card, true), "connect frame run stop");
is("steps recording its app", steps(card, false), "connect frame run pause stop");
is("steps on GRBL", steps({ connKind: "serial" }, true), "connect frame run pause stop");
is("steps on an Aliencell", [steps({ connKind: "aliencell" } as Partial<Machine>, true), steps({ connKind: "aliencell" } as Partial<Machine>, false)], ["connect frame run", "connect frame run pause stop"]);
is("steps with no laser", stepsFor(null, true).length, 5);

// a step can't count as worked before the laser was asked to do it
is("pressed first", stepsFor(null, true).map((x) => pressFor(x.id)), [null, "Frame", "Start", "Start", "Start"]);

is("least recorded", [leastBytes("xtool"), leastBytes("serial")], [2000, 1]);

if (bad) process.exit(1);
console.log(`All ${n} laser test checks passed.`);
