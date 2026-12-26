// Checks when a job, frame or series may start and stop (src/lib/actions/laser.ts, production.ts): never twice, never
// over a running job, not after Stop, and never by itself after a lost connection or on another laser or page. Tauri's
// calls are stood in for, so nothing is sent anywhere. Run with `npm run test-jobs` (bundled by esbuild, run by node).
const calls: [string, any][] = [];
let genDelay = 0;
let sendDelay = 0;
let connectError = ""; // why connecting fails, if it does
let answer = true; // what the "are you sure" dialogs say
const bbox = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const invoke = async (cmd: string, a: any) => {
  calls.push([cmd, a]);
  if (cmd === "generate") {
    await sleep(genDelay);
    return { gcode: "G90", hull: null, layerIds: [], warnings: [], stats: { moves: 5, timeS: 1, cutMm: 1, travelMm: 1, bbox } };
  }
  if (cmd === "connect" && connectError) throw connectError;
  if (cmd === "simulated_gcode") return "SIM";
  if (/barcode/.test(cmd)) return [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 2, y: 2 }] }];
  if (cmd === "start_job" || cmd === "send_xtool_v2_job") await sleep(sendDelay);
  // the dialog plugin answers with the pressed button's own label
  if (cmd.startsWith("plugin:dialog")) return answer ? a.buttons?.OkCancelCustom?.[0] ?? "Yes" : a.buttons?.OkCancelCustom?.[1] ?? "No";
  return null;
};
Object.assign(globalThis, {
  window: Object.assign(globalThis, {
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } },
  }),
});

let failed = 0;
let checks = 0;
function check(ok: unknown, what: string) {
  checks++;
  if (!ok) {
    failed++;
    console.error(`✗ ${what}`);
  }
}
const sent = (c: string) => calls.filter((x) => x[0] === c);
const order = () => calls.map((x) => x[0]).filter((x) => /^(start_job|stop_job|frame_job|send_xtool_v2_job|frame_xtool_v2)$/.test(x)).join();

(async () => {
  const { getState, setState } = await import("../src/lib/store");
  const L = await import("../src/lib/actions/laser");
  const P = await import("../src/lib/actions/production");
  const J = await import("../src/lib/jobLog");
  const { handleMenu } = await import("../src/lib/actions/menu");
  const { capsFor, rotaryRefused } = await import("../src/lib/caps");
  P.initSeries();
  const m: any = {
    id: "g", name: "G", controller: "grbl", family: "", motion: "gantry", kind: "diode", bedW: 400, bedH: 400, maxRate: 6000, sMax: 1000,
    origin: "frontLeft", options: {}, rotary: { enabled: false },
  };
  let session = 1;
  const prog = (p: any) => {
    const q = { running: false, byTime: false, estimateS: 0, sent: 0, acked: 0, total: 5, errors: 0, elapsedS: 1, ...p };
    setState({ progress: q });
    J.jobProgress(q);
  };
  const reset = (x: any = {}) => {
    J.clearJobs();
    genDelay = sendDelay = 0;
    answer = true;
    setState({
      machine: m, connected: true, connKind: "tcp", session: ++session, progress: null, status: null, framing: false, paused: false, upload: null,
      toast: null, series: { kind: "idle" }, seriesCfg: { count: 1, waitForUser: true, delayS: 5 }, doc: { ...getState().doc }, ...x,
    });
    calls.length = 0;
  };
  const series = (delayS: number) => ({ seriesCfg: { count: 3, waitForUser: false, delayS } });

  // Real Move actions, mocked transport. An opt-in move may inherit Fire,
  // but must never light a beam that was off, or apply to a different session.
  {
    const { manualFireActive, setManualFire, stopManualFire } = await import("../src/lib/manualFire");
    const at = (x: number) => ({ state: "Idle", hasPos: true, x, y: 30 });
    reset({ connKind: "serial", status: at(10) });
    const commands = () => sent("send_line").map(([, args]) => args.line as string);
    await setManualFire(session, 10);
    calls.length = 0;
    L.jog(1, 0, 5, 600, true);
    await sleep(0);
    check(manualFireActive(session) && commands().length === 1 && commands()[0].startsWith("$J="), "opt-in arrow keeps Fire without rearming");
    calls.length = 0;
    L.moveHeadToPosition(20, 370, true);
    await sleep(0);
    check(manualFireActive(session) && commands().length === 1 && commands()[0].includes("X10.000"), "position keeps the active beam");
    calls.length = 0;
    L.startHoldJog(1, 0, 600, true);
    await sleep(5);
    L.stopHoldJog();
    check(manualFireActive(session) && commands().length > 0 && commands().every((line) => line.startsWith("$J=")), "held arrow preserves active Fire through release");
    const released = commands().length;
    await sleep(85);
    check(commands().length === released, "a released arrow queues no further motion");
    calls.length = 0;
    L.jog(1, 0, 5, 600);
    await sleep(0);
    check(!manualFireActive(session) && commands().join().startsWith("S0,G0,M5,$J="), "normal motion turns Fire off first");
    calls.length = 0;
    L.moveHeadToPosition(500, 370, true);
    await sleep(0);
    check(!commands().length, "keep laser on respects work area");
    setState({ status: at(399.6) as never });
    L.startHoldJog(1, 0, 3000, true);
    await sleep(10);
    L.stopHoldJog();
    check(commands().length === 1 && commands()[0].includes("X0.400") && !manualFireActive(session), "a hold stops at the near edge and never turns Fire on");
    check(sent("realtime").at(-1)?.[1].byte === 0x85, "release cancels a held jog");
    calls.length = 0;
    setState({ status: at(10) as never });
    L.startHoldJog(1, 0, 3000);
    L.stopHoldJog();
    await sleep(0);
    check(!commands().length, "released before ready: no deferred jog");
    // Delayed startup and a tab switch must not leak jogs to another laser.
    L.startHoldJog(1, 0, 3000);
    setState({ session: ++session });
    await sleep(5);
    check(!commands().length, "a held jog belongs to its session");
    reset({ connKind: "serial", status: { ...at(10), overrides: [100, 100] } });
    L.overrideJob("power", "up");
    check(!sent("realtime").length, "no power override outside a job");
    setState({ progress: { running: true } as never });
    L.overrideJob("speed", "down");
    L.overrideJob("power", "up");
    L.overrideJob("power", "reset");
    check(sent("realtime").map(([, args]) => args.byte).join() === [0x92, 0x9a, 0x99].join(), "running job uses GRBL override bytes");
    setState({ framing: true });
    L.overrideJob("power", "up");
    L.startHoldJog(0, 1, 3000);
    await sleep(5);
    L.stopHoldJog();
    check(!commands().length && sent("realtime").length === 3, "no override or jog while framing");
    await stopManualFire(session);
    reset();
  }

  // the head drawn over the design with Start From Current position / User origin (PiLight#86)
  {
    const { headOnDesign } = await import("../src/lib/frame");
    const sf = { mode: "current", anchor: 6, headX: 0, headY: 0, headKnown: true, userX: 0, userY: 0 };
    const m = { startFrom: sf } as unknown as import("../src/lib/types").Machine;
    const o = { x: 40, y: 150 }, idle = { progress: null, framing: false, runFrom: null };
    const at = (st: { x: number; y: number; state: string }, mm = m, s: Parameters<typeof headOnDesign>[3] = idle) => headOnDesign(st, o, mm, s);
    const p0 = at({ x: 3, y: 297, state: "Idle" });
    check(p0.x === 40 && p0.y === 150, "Current position, idle: the head is on the job's start point");
    const p1 = at({ x: 13, y: 287, state: "Run" }, m, { progress: { running: true }, framing: false, runFrom: { x: 3, y: 297 } });
    check(p1.x === 50 && p1.y === 140, `Current position, running: the head moves over the design (${p1.x}, ${p1.y})`);
    const u = { startFrom: { ...sf, mode: "user", userX: 100, userY: 100 } } as unknown as import("../src/lib/types").Machine;
    const p2 = at({ x: 110, y: 90, state: "Idle" }, u);
    check(p2.x === 50 && p2.y === 140, "User origin: the head is drawn relative to it");
    const a = { startFrom: { ...sf, mode: "absolute" } } as unknown as import("../src/lib/types").Machine;
    const p3 = at({ x: 7, y: 9, state: "Run" }, a);
    check(p3.x === 7 && p3.y === 9, "Absolute: the head is where the laser says");
  }

  // Start twice, and over a running job
  reset();
  await L.startJob();
  check(sent("start_job").length === 1, "Start sends the job");
  prog({ running: true, acked: 1 });
  await handleMenu("laser.start");
  await sleep(30);
  check(sent("start_job").length === 1, "⌘↩ during a job doesn't send another");
  await handleMenu("laser.frame");
  await sleep(30);
  check(sent("frame_job").length === 0, "⌘F during a job doesn't replace it");
  prog({ acked: 5 });
  await L.startJob();
  check(sent("start_job").length === 2, "after the job, Start works again");
  reset();
  genDelay = 80;
  await Promise.all([L.startJob(), L.startJob()]);
  check(sent("start_job").length === 1, "Start pressed twice while getting ready sends one job");

  // Stop while the job is got ready, and while it's handed over
  reset(series(0));
  genDelay = 100;
  let s = L.startJob();
  await sleep(30);
  await L.stopLaser();
  await s;
  check(order() === "stop_job", `Stop while getting ready: the job isn't sent (${order()})`);
  check(getState().series.kind === "idle", "and no series begins");
  await L.startJob();
  check(sent("start_job").length === 1, "Start after that Stop works");
  reset(series(0));
  sendDelay = 100;
  s = L.startJob();
  await sleep(40);
  await L.stopLaser();
  await s;
  check(order() === "start_job,stop_job,stop_job", `Stop while handing over: the laser is told again after the job (${order()})`);
  check(getState().series.kind === "idle", "and no series begins then either");

  // a series goes on by itself only where it began
  reset(series(0.05));
  await L.startJob();
  prog({ running: true, acked: 2 });
  prog({ acked: 5 });
  await sleep(150);
  check(sent("start_job").length === 2, "a series starts its next run");

  reset(series(0.05));
  await L.startJob();
  prog({ running: true, acked: 2 });
  L.connectionClosed();
  check(!getState().progress?.running && getState().series.kind === "idle" && J.jobList()[0].result === "stopped", "a lost connection ends the job and the series");
  setState({ connected: true, session: ++session, status: null, progress: null });
  calls.length = 0;
  await L.frameJob();
  prog({ running: true, acked: 1 });
  prog({ acked: 5 });
  await sleep(150);
  check(sent("frame_job").length === 1 && sent("start_job").length === 0, "framing after a reconnect starts nothing");

  const countdown = async () => {
    reset(series(0.1));
    await L.startJob();
    prog({ running: true, acked: 2 });
    prog({ acked: 5 });
    check(getState().series.kind === "countdown", "counting down to the next run");
    calls.length = 0;
  };
  await countdown();
  setState({ machine: { ...m, id: "h", name: "H" }, session: ++session });
  await sleep(200);
  check(sent("start_job").length === 0 && getState().series.kind === "idle", "the countdown doesn't carry over to another laser");
  await countdown();
  setState({ pageId: "another" });
  await sleep(200);
  check(sent("start_job").length === 0 && getState().series.kind === "idle", "nor to another page");
  await countdown();
  L.connectionClosed();
  await sleep(200);
  check(sent("start_job").length === 0 && getState().series.kind === "idle", "nor past a lost connection");
  reset(series(0.02));
  await L.startJob();
  prog({ running: true, acked: 2 });
  setState({ pageId: "a third" });
  prog({ acked: 5 });
  await sleep(100);
  check(sent("start_job").length === 1 && getState().series.kind === "idle", "a page changed during the run ends the series too");

  // Pause follows the laser
  const byte = () => sent("realtime").at(-1)?.[1].byte;
  reset();
  await L.pauseResume();
  check(sent("realtime").length === 0, "⌘P with nothing running sends nothing");
  await L.startJob();
  prog({ running: true });
  await L.pauseResume();
  check(byte() === 0x21 && getState().paused, "Pause pauses");
  await L.pauseResume();
  check(byte() === 0x7e && !getState().paused, "and then carries on");
  await L.pauseResume();
  L.connectionClosed();
  setState({ connected: true, session: ++session });
  await L.startJob();
  prog({ running: true });
  await L.pauseResume();
  check(byte() === 0x21, "after a lost connection, the next job's Pause pauses");
  setState({ paused: false, status: { state: "Hold" } as never });
  await L.pauseResume();
  check(byte() === 0x7e, "a laser that reports Hold is told to carry on");
  const cox = { ...m, id: "c", controller: "bsl", motion: "galvo" };
  reset({ machine: cox, connKind: "usb-galvo", progress: { running: true } });
  await L.pauseResume();
  check(sent("realtime").length === 0 && !getState().paused && getState().toast?.kind === "error", "a USB galvo says it can't pause");

  // Disconnect during a job asks
  reset();
  await L.startJob();
  prog({ running: true, acked: 1 });
  answer = false;
  check(!(await L.disconnectLaser()) && sent("disconnect").length === 0, "Disconnect during a job: keeping it running disconnects nothing");
  answer = true;
  check((await L.disconnectLaser()) && sent("disconnect").length === 1, "and agreeing disconnects");

  // date and time text: the planned job has the text as of now, not as it was when Start was pressed
  const dated: any = { kind: "vector", id: "v", layerId: getState().doc.layers[0].id, name: "v", paths: [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }] };
  dated.barcode = { kind: "qr", data: "{time}", size: 5 };
  reset({ machine: { ...cox, kind: capsFor(cox as any).powerKnown?.[0] ?? "fiber" }, connKind: "usb-galvo", doc: { ...getState().doc, items: [dated] } });
  await L.startJob();
  const job = sent("send_xtool_v2_job")[0]?.[1];
  check(job && job.doc.items[0] !== dated && job.doc.items[0].paths !== dated.paths, "a planned job burns the text worked out at Start");
  check(job && JSON.stringify(job.doc.items) === JSON.stringify(sent("generate").at(-1)![1].doc.items), "the same design as the preview's");
  reset({ doc: { ...getState().doc, items: [] } });

  // a rotary the job file can't turn
  const x1 = { ...m, id: "x", controller: "xtool", family: "xtool-v2", rotary: { enabled: true } };
  reset({ machine: x1, connKind: "xtool-v2" });
  check(rotaryRefused(getState()), "an xTool V2 gantry refuses a rotary job");
  await L.startJob();
  await L.frameJob();
  check(order() === "", "neither the job nor the frame is sent");
  check(!rotaryRefused({ machine: x1, connKind: "virtual" }) && !rotaryRefused({ machine: { ...m, rotary: { enabled: true } }, connKind: "tcp" }), "a simulation and G-code lasers take it");
  check(!rotaryRefused({ machine: { ...cox, rotary: { enabled: true } }, connKind: "usb-galvo" }), "a BSL galvo takes it");

  // any laser simulated (Simulate): nothing meant for the laser itself goes out, and its own connection stays
  const { realLink, simulating } = await import("../src/lib/connKinds");
  const V = await import("../src/lib/verifyLaser");
  V.watchFirstJobs();
  const own = { ...x1, rotary: { enabled: false }, connKind: "xtool-v2", address: "10.0.0.7", homeOnConnect: true };
  reset({ machine: own, machines: [own], connected: false, connKind: "xtool-v2", address: "10.0.0.7" });
  await L.simulateLaser();
  check(sent("connect").length === 1 && sent("connect")[0][1].kind === "virtual" && sent("connect")[0][1].address === "", "Simulate connects to the simulation only");
  check(simulating(getState()) && getState().machine!.connKind === "xtool-v2" && getState().machine!.address === "10.0.0.7", "the laser keeps its own connection");
  check(JSON.stringify(realLink(getState())) === JSON.stringify({ connKind: "xtool-v2", address: "10.0.0.7" }), "and that is what's remembered for the tab");
  await L.simulateLaser();
  check(sent("connect").length === 1, "Simulate again does nothing");
  await L.startJob();
  check(order() === "start_job" && sent("start_job")[0][1].gcode === "SIM", `an X1 simulated gets the simulation's G-code, not its job file (${order()})`);
  prog({ running: true, acked: 1 });
  prog({ acked: 5 });
  check(!getState().machine!.jobDone, "a simulated job isn't the laser's first job");
  await L.frameJob();
  check(sent("frame_job").length === 1 && !sent("frame_xtool_v2").length, "Frame too");
  await L.disconnectLaser();
  check(!getState().connected && getState().connKind === "xtool-v2" && getState().address === "10.0.0.7", "Stop Simulating: back to its own connection, not connected");
  // Connect finds no laser: it says why and offers to simulate, and doesn't by itself
  calls.length = 0;
  connectError = "Could not reach the xTool";
  await L.connectOrOffer();
  check(getState().connectFailed?.why === connectError && !getState().connected, "Connect fails: the dialog says why");
  check(sent("connect").length === 1 && sent("connect")[0][1].kind === "xtool-v2", "and nothing is simulated unasked");
  await L.connectLaser();
  check(getState().toast?.text === connectError, "elsewhere it's only a message");
  connectError = "";
  calls.length = 0;
  setState({ machine: { ...own, connKind: "tcp", controller: "grbl", family: "", address: "" }, connKind: "tcp", address: "" });
  await L.connectOrOffer();
  check(/no network address/.test(getState().connectFailed?.why ?? "") && !sent("connect").length, "no address yet: says so, without trying");
  setState({ machine: own, connKind: "xtool-v2", address: "10.0.0.7" });
  await L.connectOrOffer();
  check(getState().connected && !simulating(getState()) && !getState().connectFailed, "Try Again connects, and the dialog closes");
  handleMenu("view.sim");
  await sleep(20);
  check(!simulating(getState()), "View ▸ Virtual Laser leaves a connected laser alone");
  await L.disconnectLaser();
  handleMenu("view.sim");
  await sleep(20);
  check(simulating(getState()), "and simulates one that isn't");
  await L.disconnectLaser();
  // left on "virtual" somehow, Connect still goes to the laser
  setState({ connKind: "virtual", address: "" });
  calls.length = 0;
  await L.connectLaser();
  check(sent("connect")[0]?.[1].kind === "xtool-v2" && !simulating(getState()), "Connect never simulates");
  prog({ running: true, acked: 1 });
  // (no record of this one: a job on the laser itself counts)
  reset({ machine: own, connKind: "xtool-v2" });
  await L.startJob();
  prog({ running: true, acked: 1 });
  prog({ acked: 5 });
  check(getState().machine!.jobDone, "a real job is");
  reset({ machine: own });
  setState({ connKind: "virtual" });
  L.connectionClosed();
  check(getState().connKind === "xtool-v2", "a simulation that ends by itself goes back too");

  // Test My Laser on a laser that doesn't home: the job goes where the head is; its own Start From stays
  reset({ machine: { ...m, controller: "grbl", family: "" }, connKind: "serial" });
  setState({ status: { state: "Idle", hasPos: true, x: 31, y: 300, mx: 31, my: 90 } as never });
  const was = JSON.stringify(getState().machine!.startFrom);
  L.setJobsHere(true);
  calls.length = 0;
  await L.generateNow();
  const here = sent("generate").at(-1)![1].machine.startFrom;
  check(here.mode === "current" && here.anchor === 6 && here.headX === 31 && here.headY === 300, "without homing the test goes at the head");
  check(JSON.stringify(getState().machine!.startFrom) === was, "its own Start From stays");
  L.setJobsHere(false);
  calls.length = 0;
  await L.generateNow();
  check(sent("generate").at(-1)![1].machine.startFrom?.mode !== "current", "and counts again afterwards");

  // where a frame leaves the head
  const frameTail = async (startFrom: object, more: object = {}) => {
    reset({ machine: { ...m, controller: "grbl", family: "", origin: "frontLeft", bedW: 400, bedH: 400, startFrom: { ...m.startFrom, ...startFrom }, ...more } as never });
    setState({ connKind: "serial", status: { state: "Idle", hasPos: true, x: 31, y: 310, mx: 31, my: 90 } as never });
    calls.length = 0;
    await L.frameJob();
    return (sent("frame_job").at(-1)?.[1].gcode as string ?? "").split("\n");
  };
  check((await frameTail({ mode: "current", anchor: 4 })).at(-1) === "G0 X31.000 Y90.000", "a frame from the head goes back there");
  check((await frameTail({ mode: "user", userX: 5, userY: 5 })).at(-1) === "G0 X31.000 Y90.000", "and one from a user origin, to where the head was");
  const gen = sent("generate").at(-1)![1].machine.startFrom;
  check(gen.headKnown && gen.headX === 31 && gen.headY === 310 && gen.userX === 5, "its job is told where the head was");
  check((await frameTail({ mode: "absolute" })).at(-1) === "G0 X0.000 Y0.000", "one placed as on the design goes to the laser's zero");
  check((await frameTail({ mode: "absolute" }, { finishAt: { on: true, x: 20, y: 900 } })).at(-1) === "G0 X20.000 Y400.000", "or the finish position, on the work area");
  check((await frameTail({ mode: "absolute" }, { finishAt: { on: false, x: 20, y: 30 } })).at(-1)!.startsWith("G1 "), "or stays where it ended");
  const low = await frameTail({ mode: "current" }, { frameLowPower: true });
  check(low.at(-2) === "M5" && low.at(-1)!.startsWith("G0 "), "a frame with the laser on low goes back with it off");

  // a frame's guides are marked, so they don't move the job; the job itself never has them
  reset({ machine: { ...m, controller: "grbl", family: "" } as never });
  setState({ connKind: "serial" });
  const plain = getState().doc;
  setState({ doc: { ...plain, layers: [...plain.layers, { ...plain.layers[0], id: "jig", mode: "tool", enabled: true }] } });
  calls.length = 0;
  await L.frameJob();
  const framed = sent("generate").at(-1)![1].doc.layers;
  check(framed.at(-1).guide === true && framed.at(-1).mode === "line" && !framed[0].guide, "Frame marks tool layers as guides");
  check(!getState().doc.layers.some((l) => l.guide), "the design itself isn't marked");
  setState({ doc: plain });

  // the green square: the point of the design that lands on the head
  const { jobOrigin } = await import("../src/lib/frame");
  const box = (layerId: string, x: number, y: number, w: number, h: number) =>
    ({ kind: "image", id: `${layerId}${x}`, layerId, x, y, w, h }) as never;
  const layers = [{ id: "cut", mode: "cut", enabled: true }, { id: "jig", mode: "tool", enabled: true }, { id: "off", mode: "line", enabled: false, subs: [{ id: "s", mode: "line", enabled: true }] }];
  const design = { layers, items: [box("cut", 100, 50, 40, 20), box("jig", 0, 0, 300, 300), box("off", 0, 0, 10, 10), box("cut", 900, 0, 10, 10)] } as never;
  const from = (startFrom: object) => JSON.stringify(jobOrigin(design, { ...m, bedW: 400, bedH: 400, rotary: undefined, startFrom: { ...m.startFrom, ...startFrom } } as never));
  check(from({ mode: "current", anchor: 4 }) === '{"x":120,"y":60}', "its middle: only what burns counts, on the work area");
  check(from({ mode: "user", anchor: 6 }) === '{"x":100,"y":70}', "or the corner picked");
  check(from({ mode: "absolute", anchor: 4 }) === "null", "none when jobs go where they're drawn");

  // "Selected only" (issue 88)
  {
    const R = await import("../src/lib/runOnly");
    const line = (id: string, x: number) => ({ kind: "vector", id, layerId: "a", name: id, paths: [{ closed: false, pts: [{ x, y: 0 }, { x: x + 5, y: 0 }] }] });
    const two = { layers: [{ id: "a", name: "A", mode: "line", enabled: true, subs: [{ id: "s", name: "S", mode: "line", enabled: true }] }], items: [line("1", 0), line("2", 50)] } as never;
    const s = { selectedOnly: true, selection: ["2"], materialTestOpen: false, calibrateOpen: false, laserTest: null } as any;
    check(R.runDoc(two, { ...s, selectedOnly: false }) === two && R.runKey({ ...s, selectedOnly: false }) === "", "selected only, off: the design as it is");
    const part = R.runDoc(two, s);
    check(part.items.map((i) => i.id).join() === "2,2~s" && part.leftOut!.map((i) => i.id).join() === "1,1~s" && part.layers.length === 2, "selected only: the selection and its sub-layers run, the rest goes along left out");
    check(R.runKey(s) !== R.runKey({ ...s, selection: ["1"] }) && R.runKey({ ...s, selection: ["1", "2"] }) === R.runKey({ ...s, selection: ["2", "1"] }), "selected only: another selection is another job");
    check(R.runDoc(two, { ...s, materialTestOpen: true }) === two && R.runDoc(two, { ...s, calibrateOpen: "ruler" }) === two && R.runDoc(two, { ...s, laserTest: { machine: null } }) === two, "selected only: tests and calibrations run whole");

    const pair = { ...plain, items: [line("1", 10), line("2", 50)].map((i) => ({ ...i, layerId: plain.layers[0].id })) } as never as typeof plain;
    setState({ doc: pair, selectedOnly: true, selection: [], toast: null } as never);
    const before = [sent("generate").length, sent("start_job").length, sent("frame_job").length].join();
    await L.startJob();
    await L.frameJob();
    check([sent("generate").length, sent("start_job").length, sent("frame_job").length].join() === before && getState().toast?.kind === "error", "selected only with nothing selected: nothing runs or frames, and it says so");
    const first = pair.items[0].id;
    setState({ selection: [first] });
    await L.startJob();
    const went = sent("generate").at(-1)![1].doc;
    check(went.items.length === 1 && went.items[0].id === first && (went.leftOut?.length ?? 0) === 1, "selected only: Start sends just the selection");
    setState({ selectedOnly: false, selection: [], doc: plain });
  }

  // a unit picked at the field itself (the user, 2026-12-22)
  {
    const U = await import("../src/lib/units");
    const P = await import("../src/lib/prefs");
    check(U.pickedUnits("mm", "in", "mm", "mm/s").u === "in" && U.pickedUnits("mm/s", "in/min", "mm", "mm/s").su === "in/min", "a picked unit is used");
    check(U.pickedUnits("mm", undefined, "in", "in/min").u === "in" && U.pickedUnits("mm", "in/s", "mm", "mm/s").u === "mm", "without one, or with one that doesn't fit, the preferences' is");
    check(!U.unitChoices("%").length && !U.unitChoices("kHz").length && U.unitChoices("mm/s").length === 4, "only lengths and speeds can switch");
    P.setFieldUnit("size", "in");
    P.setFieldUnit("layer.speed", "mm/min");
    check(JSON.stringify(P.sanitizePrefs(JSON.parse(JSON.stringify(P.getPrefs()))).fieldUnits) === '{"size":"in","layer.speed":"mm/min"}', "picked units are remembered");
    P.setFieldUnit("size", null);
    P.setFieldUnit("layer.speed", null);
    check(!Object.keys(P.getPrefs().fieldUnits).length && !Object.keys(P.sanitizePrefs({ fieldUnits: [1] }).fieldUnits).length, "and forgotten when it's the default again");
  }

  if (failed) {
    console.error(`${failed} of ${checks} job checks failed.`);
    process.exit(1);
  }
  console.log(`All ${checks} job checks passed.`);
  process.exit(0);
})();
