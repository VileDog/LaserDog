import assert from "node:assert/strict";
import { createTextDefaults } from "../src/lib/textDefaults.ts";

const prefs = { textFont: "Helvetica", textSize: 12, textBold: true, textItalic: false };
const defaults = createTextDefaults();
assert.deepEqual(defaults.get(prefs), { content: "PiLight", font: "Helvetica", size: 12, bold: true, italic: false });
defaults.remember(prefs, {
  content: "First", font: "Arial", size: 24, bold: false, italic: true,
  orientation: "vertical", align: "center", lineSpacing: 1.5, letterSpacing: 0.4,
  rotation: 90, onPath: {},
});
const next = defaults.get(prefs);
assert.deepEqual(next, {
  content: "PiLight", font: "Arial", size: 24, bold: false, italic: true,
  orientation: "vertical", align: "center", lineSpacing: 1.5, letterSpacing: 0.4,
});
next.font = "Changed";
assert.equal(defaults.get(prefs).font, "Arial");
assert.equal(defaults.get({ ...prefs, textSize: 30 }).size, 30);
assert.equal(defaults.get(prefs).size, 12);
console.log("Text defaults tests passed");
