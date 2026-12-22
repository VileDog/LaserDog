import assert from "node:assert/strict";
import { defaultText, textStylePrefs } from "../src/lib/textDefaults.ts";

const prefs = { textFont: "Helvetica", textSize: 12, textBold: true, textItalic: false };
assert.deepEqual(defaultText(prefs), { content: "LaserDog", font: "Helvetica", size: 12, bold: true, italic: false });
const style = { content: "First", font: "Arial", size: 24, bold: false, italic: true,
  optimized: true, orientation: "vertical", align: "center", lineSpacing: 1.5, letterSpacing: 0.4,
  rotation: 90 };
const saved = JSON.stringify({ ...prefs, ...textStylePrefs(style) });
const next = defaultText(JSON.parse(saved));
assert.deepEqual(next, { content: "LaserDog", font: "Arial", size: 24, bold: false, italic: true,
  optimized: true, orientation: "vertical", align: "center", lineSpacing: 1.5, letterSpacing: 0.4 });
next.font = "Changed";
assert.equal(defaultText(JSON.parse(saved)).font, "Arial");
console.log("Text defaults tests passed");
