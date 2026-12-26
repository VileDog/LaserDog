// Checks that a removed laser's calibration comes back when the same model is added again (src/lib/keptLaser.ts,
// machineSettings.ts), and a laser's backup file (laserBackup.ts, actions/backup.ts). Tauri's calls are stood in for. Run with `npm run test-kept`.
let file = "";
const disk: Record<string, string> = {};
const pics: Record<string, string> = {};
const invoke = async (cmd: string, a: any) => {
  if (cmd === "plugin:dialog|save") return "/b.pilaser";
  if (cmd === "write_text_file") disk[a.path] = a.contents;
  if (cmd === "read_text_file") return disk[a.path];
  if (cmd === "library_load") return "";
  if (cmd === "material_photo_save") pics[a.id] = a.b64;
  if (cmd === "material_photo_delete") delete pics[a.id];
  if (cmd === "material_photo_load") { if (!pics[a.id]) throw "gone"; return pics[a.id]; }
  if (cmd === "appdata_load") return a.name === "machines.json" ? file : "";
  if (cmd === "appdata_save" && a.name === "machines.json") file = a.json;
  return null;
};
Object.assign(globalThis, {
  window: Object.assign(globalThis, {
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } },
  }),
});
let failed = 0, checks = 0;
const check = (ok: unknown, what: string) => { checks++; if (!ok) { failed++; console.error(`✗ ${what}`); } };

(async () => {
  const { getState, setState } = await import("../src/lib/store");
  const M = await import("../src/lib/machineSettings");
  const K = await import("../src/lib/keptLaser");
  const { calBasis, calStale } = await import("../src/lib/galvoCal");
  const ax = { reverse: false, scale: 1, bulge: 1, skew: 1, trapezoid: 1 };
  const rot = { enabled: false, kind: "roller", axis: "y", objectDiameter: 50, rollerDiameter: 20, stepsPerRotation: 3200, yStepsPerMm: 80, reverse: false };
  const base = (id: string, more: any = {}): any => ({
    id, name: "COX", kind: "co2", motion: "galvo", controller: "bsl", family: "", maker: "ComMarker", model: "COX (lens A)", bedW: 140, bedH: 140, watts: 40,
    options: {}, rotary: rot, startFrom: { headX: 0, headY: 0 }, connKind: "usb-galvo", address: "",
    galvo: { offsetX: 0, offsetY: 0, angle: 0, galvo2IsX: true, galvo1: ax, galvo2: ax, redDotOffsetX: 0, polygonDelay: 80, correction: null },
    ...more,
  });
  const none = { camera: false, materials: 0 };

  // the COX as calibrated: its own work area, lens calibration, rollers' steps; the rotary left on
  const old = base("old", { bedW: 141, rotary: { ...rot, enabled: true, stepsPerRotation: 4000 }, macros: [{ name: "x" }], jobDone: true, address: "before" });
  old.galvo = { ...old.galvo, polygonDelay: 130, correction: { on: true, basis: calBasis(old) } };
  const fresh = base("new", { name: "Mine", address: "now" });
  const what = K.whatComesBack(old, fresh, { camera: true, materials: 1 });
  check(what.join() === "lens calibration,laser timing,camera alignment,rotary settings,macros,1 material setting", `what comes back: ${what}`);
  const m = K.giveBack(fresh, old);
  check(m.id === "old" && m.name === "Mine" && m.address === "now", "old id, new name and connection");
  check(m.galvo!.correction && !calStale(m) && m.bedW === 141, "the lens calibration still fits the laser");
  check(m.rotary.stepsPerRotation === 4000 && !m.rotary.enabled, "rotary steps back, rotary off");
  check(K.whatComesBack(base("old"), fresh, none).length === 0, "nothing of its own: nothing offered");
  check(K.whatComesBack(base("old", { rotary: { ...rot, enabled: true } }), fresh, none).length === 0, "a rotary only left on isn't worth offering");

  // a gantry: position and scale, its own (just read) work area kept
  const g = (id: string, more: any = {}) => base(id, { motion: "gantry", controller: "grbl", galvo: undefined, maker: "xTool", model: "P3", bedW: 915, ...more });
  const gm = K.giveBack(g("n", { bedW: 900 }), g("o", { offsetX: -1.95, scaleYPct: 0.4 }));
  check(gm.offsetX === -1.95 && gm.scaleYPct === 0.4 && gm.bedW === 900 && !gm.galvo, "gantry: offset and scale back, work area as set up");
  check(K.whatComesBack(g("o", { offsetX: 0 }), g("n"), none).length === 0, "an offset of 0 is no offset");

  // which removed laser
  const r = (x: any, at: string) => ({ machine: x, at });
  const list = [r(base("a"), "2026-01-01"), r(base("b"), "2026-02-01"), r(base("c", { model: "COX (lens B)" }), "2026-03-01"), r(g("d"), "2026-04-01")];
  check(K.removedLike(list, fresh)?.machine.id === "b", "the newest of the same maker and model, not another lens");
  check(!K.removedLike(list, base("x", { model: "Omni 1" })), "another model: none");
  check(K.withRemoved(list, base("a"), "2026-05-01").map((x) => x.machine.id).join() === "a,b,c,d", "removed twice: there once");
  check(K.withRemoved(Array.from({ length: 30 }, (_, i) => r(base(`n${i}`), "2026")), base("z"), "2027").length === K.KEEP_REMOVED, "only so many kept");

  // through the list itself: remove, restart, add again
  setState({ machines: [old, g("p3")], machine: old });
  M.rememberMachine(old);
  M.deleteMachine("old");
  check(getState().machine?.id === "p3" && !JSON.parse(file).mine.includes("old"), "off the list");
  await M.loadMachineSettings();
  const back = M.removedLaserLike(fresh);
  check(back?.machine.galvo?.correction && back.machine.bedW === 141, "still kept after a restart");
  const again = { ...K.giveBack(fresh, back!.machine), name: "Mine" };
  setState({ machines: [...getState().machines, again] });
  M.rememberMachine(again);
  M.forgetRemoved(again.id);
  const f = JSON.parse(file);
  check(!M.removedLaserLike(fresh) && f.removed.length === 0 && f.mine.includes("old") && f.custom.some((c: any) => c.id === "old" && c.galvo.correction), "back on the list with its calibration, no longer kept aside");

  // Laser Settings open while its device is edited
  const was = g("x"), now = g("x", { maxRate: 9, accel: 5, deviceBase: { v: 2 } });
  const merged = K.withSaved({ ...was, accel: 7, name: "typed" }, was, now) as any;
  check(merged.maxRate === 9 && merged.deviceBase.v === 2 && merged.accel === 7 && merged.name === "typed", "the device's new values come in, what was typed stays");

  // ---- a galvo's Scale from the Scale and Galvo lens tests
  const G = await import("../src/lib/galvoCal");
  const { scaleSides } = await import("../src/lib/alignSquares");
  // where the card aims for a design point: bsl.rs `Field::units_f`, from its middle, at 1 unit per mm
  const aims = (w: any, x: number, y: number): [number, number] => {
    const gg = w.galvo, c = gg.correction, a = Math.cos(gg.angle * Math.PI / 180), s = Math.sin(gg.angle * Math.PI / 180);
    let [cx, cy] = [x, y];
    if (c) {
      const u = x / c.hx, v = y / c.hy, t = [1, u, v, u * u, u * v, v * v, u ** 3, u * u * v, u * v * v, v ** 3];
      const f = (q: number) => Math.min(c.n - 1, Math.max(0, ((q + 1) / 2) * (c.n - 1)));
      const fx = f(u), fy = f(v), i = Math.min(c.n - 2, Math.floor(fx)), j = Math.min(c.n - 2, Math.floor(fy));
      const grid = (q: number[]) => [[0, 0], [1, 0], [0, 1], [1, 1]].reduce((sum, [p, r]) => sum + q[(j + r) * c.n + i + p] * (p ? fx - i : 1 - fx + i) * (r ? fy - j : 1 - fy + j), 0);
      cx = t.reduce((q, k, n) => q + k * c.px[n], 0) + grid(c.gx);
      cy = t.reduce((q, k, n) => q + k * c.py[n], 0) + grid(c.gy);
    }
    const dx = cx + gg.offsetX, dy = -cy + gg.offsetY, u = dx * a - dy * s, v = dx * s + dy * a;
    const m1 = (val: number, ax: any) => (ax.reverse ? -val : val) * ax.scale / 100;
    return gg.galvo2IsX ? [m1(v, gg.galvo1), m1(u, gg.galvo2)] : [m1(u, gg.galvo1), m1(v, gg.galvo2)];
  };
  const near = (a: number, b: number, e = 1e-9) => Math.abs(a - b) < e;
  // a field that burned 25 % too wide and 10 % too high, bowed and uneven
  const c9 = { on: true, hx: 60, hy: 50, n: 3, basis: "", date: "",
    px: [0.3, 48, 0.4, 0.2, 0, 0.1, 1.5, 0, -2, 0], py: [-0.2, 0.5, 45.5, 0, 0.1, 0, 0, -1.8, 0, 1.1],
    gx: [0.1, -0.1, 0.05, 0, 0.1, 0, -0.1, 0, 0.1], gy: [0, 0.1, -0.1, 0.05, 0, 0.1, 0, -0.1, 0] } as any;
  const galvo = (more: any = {}) => base("gs", { galvo: { ...base("z").galvo, galvo1: { ...ax, scale: 98, reverse: true }, galvo2: { ...ax, scale: 101 }, ...more } });
  for (const more of [{ galvo2IsX: false }, { galvo2IsX: true }, { galvo2IsX: false, offsetX: 3, offsetY: -2 }, { galvo2IsX: true, offsetX: 3, offsetY: -2, angle: 7 }, { galvo2IsX: false, angle: 90 }]) {
    const burned = galvo(more), whole = { ...burned, galvo: { ...burned.galvo, correction: c9 } };
    const split: any = { ...burned, galvo: G.lensResult(burned, burned.galvo, c9, G.scalesOf(burned.galvo)) };
    const pts = [[0, 0], [60, 50], [-60, 20], [33, -41], [-70, -55]];
    check(pts.every(([x, y]) => aims(whole, x, y).every((v, i) => near(v, aims(split, x, y)[i]))), `lens test: Scale and correction together aim where the whole correction did ${JSON.stringify(more)}`);
    check(!calStale(split) && split.galvo.galvo1.reverse, "lens test: the calibration fits its new Scale");
    if (!more.angle) {
      const [x, y] = more.galvo2IsX ? [split.galvo.galvo2.scale / 101, split.galvo.galvo1.scale / 98] : [split.galvo.galvo1.scale / 98, split.galvo.galvo2.scale / 101];
      check(near(x, 0.8, 0.02) && near(y, 0.92, 0.02), `lens test: the size is in the right mirrors' Scale ${x} ${y}`);
      const again = G.lensResult(split, split.galvo, c9, G.scalesOf(burned.galvo));
      check(JSON.stringify(again) === JSON.stringify(split.galvo), "lens test: saved twice is saved once");
    }
  }
  // the Scale test: 25 mm burned 30, with a lens calibration in use
  const lensed: any = galvo({ galvo2IsX: false, correction: { ...c9 } });
  lensed.galvo.correction.basis = calBasis(lensed);
  const sc = G.scaleResult(lensed, lensed.galvo, [98, 101], 25 / 30, 1.1);
  check(near(sc.galvo1.scale, 81.667) && near(sc.galvo2.scale, 111.1) && !calStale({ ...lensed, galvo: sc }), "Scale test: each mirror's, and the lens calibration still fits");
  check(G.scaleResult(galvo({ galvo2IsX: true }), galvo({ galvo2IsX: true }).galvo, [100, 100], 0.5, 1).galvo2.scale === 50, "Scale test: the mirror that moves X");
  check(near(G.scaleResult(galvo({ galvo2IsX: false, angle: 90 }), galvo({ galvo2IsX: false, angle: 90 }).galvo, [100, 100], 0.5, 1).galvo2.scale, 50), "Scale test: a field turned a quarter");
  lensed.galvo.correction.basis = "other";
  check(calStale({ ...lensed, galvo: G.scaleResult(lensed, lensed.galvo, [98, 101], 1, 1) }), "Scale test: a lens calibration that didn't fit isn't passed off as fitting");
  check(scaleSides({ bedW: 110, bedH: 110 }).join() === "25,55,80" && scaleSides({ bedW: 10, bedH: 10 }).join() === "5", "Scale test: the squares' sizes");
  const sq = (...v: number[]) => [25, 55, 80].map((side, i) => ({ side, w: v[i], h: 0 }));
  const even = G.squaresRatio(sq(30, 66, 96), "w"), one = G.squaresRatio(sq(0, 0, 96), "w"), misread = G.squaresRatio(sq(30, 60, 96), "w");
  check(near(even.ratio, 1.2) && !even.odd.length && !even.wild.length && near(one.ratio, 1.2), "Scale test: 20 % too big is taken, from three squares or one");
  check(misread.odd.join() === "55" && G.squaresRatio(sq(30, 60, 0), "w").odd.join() === "25,55" && G.squaresRatio(sq(3, 0, 80), "w").wild.join() === "25" && G.squaresRatio(sq(0, 0, 0), "h").ratio === 0, "Scale test: misreads are pointed out");
  check(K.whatComesBack(galvo(), base("n"), none).includes("galvo scale"), "a removed galvo's Scale is offered back");

  // ---- backup files
  const B = await import("../src/lib/laserBackup");
  const A = await import("../src/lib/actions/backup");
  const entry = (id: string, more: any = {}): any => ({ id, material: "Slate", thickness: null, name: "", machineId: "", machineName: "", settings: { mode: "fill", speed: 100, power: 20, passes: 1 }, notes: "", tested: true, source: "user", created: "", updated: "", ...more });
  const calib: any = { machineId: "cox", source: "xtool-field", h: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const cox = { ...old, id: "cox", name: "My COX", address: "here", offsetX: 0, testPresets: [{ name: "p" }], testDefaults: { cut: { speed: 4 } } };
  const lib = [
    entry("mine", { machineId: "cox", favoriteFor: ["cox", "p3"] }),
    entry("model", { maker: cox.maker, model: cox.model }),
    entry("any"),
    entry("p3s", { machineId: "p3" }),
  ];
  const at = (machines: any[], entries: any[], calibs: any) => setState({ machines, machine: machines[0] ?? null, library: { version: 1, entries }, cameraCalibs: calibs, connected: false, toast: null, restoreLaser: null });
  at([cox, g("p3")], lib, { cox: calib });
  await A.backUpLaser(cox);
  const raw = disk["/b.pilaser"];
  const b = B.readBackup(raw);
  check(JSON.stringify(b.machine) === JSON.stringify(cox), "the laser is in the file whole: name, connection, calibration, rotary, presets");
  check(b.camera?.machineId === "cox" && b.materials.map((e) => e.id).join() === "mine,model", "with its camera alignment and its own materials only");
  check(b.materials[0].favoriteFor!.join() === "cox", "stars for other lasers stay out");
  check(B.backupName({ ...cox, name: "A/B: 1" }, "2026-12-13") === "A-B- 1 2026-12-13.pilaser", "a file name every system takes");

  // another computer: nothing there yet
  at([], [], {});
  await A.openLaserBackup("/b.pilaser");
  check(getState().restoreLaser && !getState().machines.length, "opening only asks");
  check(A.restoreLaser(getState().restoreLaser!, false), "restored");
  let s = getState();
  check(s.machine?.id === "cox" && s.machine.name === "My COX" && s.machine.rotary.stepsPerRotation === 4000 && !calStale(s.machine) && s.machine.galvo!.correction, "the laser as it was, its calibration fitting");
  check(s.cameraCalibs.cox && s.library.entries.length === 2 && !s.restoreLaser, "camera alignment and materials too");

  // still on the list: replaced, the library's own newer settings kept
  at([{ ...cox, name: "Renamed", rotary: rot }, g("p3")], [entry("mine", { machineId: "cox", notes: "newer" })], {});
  A.restoreLaser(b, false);
  s = getState();
  check(s.machines.length === 2 && s.machine!.name === "My COX" && s.machine!.rotary.stepsPerRotation === 4000, "replaced in place");
  check(s.library.entries.length === 2 && s.library.entries.find((e) => e.id === "mine")!.notes === "newer", "materials already there are left alone");

  // a copy beside it
  A.restoreLaser(b, true);
  s = getState();
  const c = s.machine!;
  check(s.machines.length === 3 && c.id !== "cox" && c.name === "My COX (restored)" && s.machines.some((x) => x.id === "cox"), "a copy has an id and name of its own");
  check(s.cameraCalibs[c.id]?.machineId === c.id && s.library.entries.filter((e) => e.machineId === c.id).length === 1 && new Set(s.library.entries.map((e) => e.id)).size === s.library.entries.length, "and its own camera alignment and materials");

  // connected: refused
  setState({ machine: s.machines.find((x) => x.id === "cox")!, connected: true });
  check(!A.restoreLaser(b, false) && /Disconnect/.test(getState().toast?.text ?? JSON.stringify(getState().toast)), "not while that laser is connected");

  for (const [bad, why] of [["{oops", "damaged"], ["{}", "isn't a LaserDog"], [JSON.stringify({ ...b, pilightLaserBackup: 2 }), "newer"], [JSON.stringify({ ...b, machine: { ...cox, bedW: null } }), "missing"], ["null", "isn't a LaserDog"]]) {
    let msg = "";
    try { B.readBackup(bad); } catch (e) { msg = (e as Error).message; }
    check(msg.includes(why), `refused, saying why: ${why} (${msg})`);
  }

  // ---- photos in the Material Library (2026-12-19)
  const P = await import("../src/lib/materialPhotos");
  const LA = await import("../src/lib/libraryActions");
  const L = await import("../src/lib/library");
  const { shareMaterials } = await import("../src/lib/sharedLasers");
  await LA.initLibrary();
  const jpg = "/9j/4AAQ";
  pics.one = pics.two = jpg;
  const ph = (id: string, more: any = {}) => ({ id, note: `note ${id}`, taken: "2026-12-19T12:00:00.000Z", ...more });
  const withPics = entry("a", { machineId: "cox", photos: [ph("one", { shows: { mode: "fill", speed: 100 } }), ph("two"), ph("lost")] });
  at([cox], [withPics, entry("b", { photos: [ph("two")] })], {});
  const packed = await P.packPhotos([withPics]);
  check(packed[0].photos!.map((p) => p.data).join() === `${jpg},${jpg}`, "an export holds the pictures, less one whose file is gone");
  const imported = P.unpackPhotos(L.importJson(L.exportJson(packed)), () => {});
  const ids = imported[0].photos!.map((p) => p.id);
  check(ids.length === 2 && !ids.includes("one") && ids.every((i) => /^[a-z0-9]+$/.test(i) && pics[i] === jpg) && !imported[0].photos!.some((p) => p.data) && imported[0].photos![0].note === "note one", "an import stores them under ids of its own, the note with them");
  check(!P.unpackPhotos([entry("x", { photos: [ph("../../x", { data: "PGh0bWw+" }), null, 3] })], () => {})[0].photos, "only JPEGs are taken from a file");
  check(!/photos|note one/.test(JSON.stringify(shareMaterials([withPics], cox))), "a shared laser leaves them out");
  await A.backUpLaser(cox);
  check(B.readBackup(disk["/b.pilaser"]).materials[0].photos?.[0].data === jpg, "a laser's backup holds them");
  LA.duplicateEntry("a");
  check(getState().library.entries.filter((e) => e.photos).length === 2, "a duplicate starts without them");
  LA.updatePhoto("a", "one", { note: "new" });
  LA.deletePhoto("a", "two");
  check(pics.two && getState().library.entries[0].photos!.map((p) => p.note).join() === "new,note lost", "a photo another setting has keeps its file");
  LA.deleteEntry("b");
  LA.deleteEntry("a");
  await new Promise((r) => setTimeout(r, 0));
  check(!pics.two && !pics.one, "deleting the setting deletes its photos");
  const set: any = { mode: "line", speed: 10, powerMax: 50, passes: 1, interval: 0.1 };
  check(!P.changedSince({ ...ph("q"), shows: P.showsOf(set) }, { ...set, interval: 0.2 }) && P.changedSince({ ...ph("q"), shows: P.showsOf(set) }, { ...set, speed: 12 }), "a setting changed since its photo is told, by what matters to its type");

  console.log(failed ? `${failed} of ${checks} checks failed` : `${checks} checks passed`);
  process.exit(failed ? 1 : 0);
})();
