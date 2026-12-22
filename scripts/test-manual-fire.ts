import assert from "node:assert/strict";
import { api } from "../src/lib/api";
import { manualFireActive, setManualFire, stopManualFire } from "../src/lib/manualFire";

const lines: string[] = [];
api.sendLine = async (_session, line) => { lines.push(line); };
const on = setManualFire(42, 12);
assert.equal(manualFireActive(42), true);
const off = stopManualFire(42);
assert.equal(manualFireActive(42), false);
await Promise.all([on, off]);
assert.deepEqual(lines, ["M3 S0", "G1 F100 S12", "S0", "G0", "M5"]);
await stopManualFire(42);
assert.equal(lines.length, 5);

let failures = 2;
api.sendLine = async (_session, line) => {
  lines.push(line);
  if (line === "M5" && failures-- > 0) throw new Error("offline");
};
await setManualFire(43, 5);
await assert.rejects(stopManualFire(43));
assert.equal(manualFireActive(43), true);
await stopManualFire(43);
assert.equal(manualFireActive(43), false);
console.log("Manual fire ordering and recovery checks passed");
