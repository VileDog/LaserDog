import assert from "node:assert/strict";
import { canFire, firePower } from "../src/lib/actions/laser";
import type { getState } from "../src/lib/store";
import type { Machine } from "../src/lib/types";
type State = ReturnType<typeof getState>;
const idle = { connected: true, machine: { virtualLaser: true, motion: "gantry" },
  status: { state: "Idle" }, progress: null, framing: false, upload: null, measuring: false } as unknown as State;
assert.equal(canFire(idle), true);
for (const state of ["Run", "Hold", "Jog", "Home", "Alarm", "Door"])
  assert.equal(canFire({ ...idle, status: { ...idle.status!, state } }), false);
assert.equal(canFire({ ...idle, connected: false }), false);
assert.equal(canFire({ ...idle, progress: { running: true } as State["progress"] }), false);
assert.equal(canFire({ ...idle, framing: true }), false);
assert.equal(canFire({ ...idle, measuring: true }), false);
assert.equal(canFire({ ...idle, machine: { ...idle.machine!, motion: "galvo" } }), false);
assert.equal(canFire({ ...idle, machine: { ...idle.machine!, virtualLaser: false, controller: "ruida" } }), false);
const machine = (firePower?: number) => ({ firePower } as Machine);
assert.equal(firePower(machine()), 1);
assert.equal(firePower(machine(2.5)), 2.5);
assert.equal(firePower(machine(200)), 100);
assert.equal(firePower(machine(NaN)), 1);
console.log("Fire availability and power checks passed");
