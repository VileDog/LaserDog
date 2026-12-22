import assert from "node:assert/strict";
import { canHome } from "../src/lib/actions/laser";
import type { getState } from "../src/lib/store";

type State = ReturnType<typeof getState>;
const idle = { connected: true, machine: { virtualLaser: true, motion: "gantry" },
  status: { state: "Idle" }, progress: null, framing: false, upload: null, measuring: false } as unknown as State;
assert.equal(canHome(idle), true);
assert.equal(canHome({ ...idle, status: { ...idle.status!, state: "Alarm" } }), true);
for (const state of ["Run", "Hold", "Jog", "Home", "Door", "Sleep", "Check"])
  assert.equal(canHome({ ...idle, status: { ...idle.status!, state } }), false, state);
assert.equal(canHome({ ...idle, status: null }), false);
assert.equal(canHome({ ...idle, connected: false }), false);
assert.equal(canHome({ ...idle, progress: { running: true } as State["progress"] }), false);
assert.equal(canHome({ ...idle, framing: true }), false);
assert.equal(canHome({ ...idle, upload: { state: "sending", since: 0 } }), false);
assert.equal(canHome({ ...idle, measuring: true }), false);
assert.equal(canHome({ ...idle, machine: { ...idle.machine!, motion: "galvo" } }), false);
assert.equal(canHome({ ...idle, machine: { ...idle.machine!, virtualLaser: false, controller: "ruida" } }), true);
assert.equal(canHome({ ...idle, machine: { ...idle.machine!, virtualLaser: false, controller: "xtool", family: "xtool-d" } }), false);
console.log("Home availability checks passed");
