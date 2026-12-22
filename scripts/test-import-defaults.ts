import assert from "node:assert/strict";
import { parseLbrn } from "../src/lib/lbrn";
import { defaultText, textStylePrefs } from "../src/lib/textDefaults";
import { DEFAULT_PREFS, sanitizePrefs } from "../src/lib/prefs";
import { DEFAULT_ANCHOR, anchorOf, anchorPoint } from "../src/lib/anchor";
import type { Item } from "../src/lib/types";

const rect = '<Shape Type="Rect" CutIndex="0" W="10" H="5"><XForm>1 0 0 1 10 20</XForm></Shape>';
const project = parseLbrn(`<LightBurnProject Page0Name="Front" CurrentPage="1">
${rect}<Shape Type="Group" SubType="Page" Name="Back"><XForm>1 0 0 1 5 0</XForm><Children>${rect}</Children></Shape>
<Shape Type="Group" SubType="Page" Name="Empty"><Children/></Shape></LightBurnProject>`);
assert.deepEqual(project.pages, ["Front", "Back", "Empty"]);
assert.equal(project.currentPage, 1);
assert.deepEqual(project.items.map(i => i.page ?? 0), [0, 1]);
assert.deepEqual(project.warnings, []);
assert.deepEqual(parseLbrn(`<LightBurnProject CurrentPage="99">${rect}</LightBurnProject>`).pages, ["Page 1"]);
assert.equal(parseLbrn('<LightBurnProject CurrentPage="99"/>').currentPage, 0);

const style = { content: "First", font: "Arial", size: 24, bold: true, italic: true,
  optimized: true, orientation: "vertical" as const, align: "center" as const,
  lineSpacing: 1.5, letterSpacing: 0.4, rotation: 90 };
const saved = JSON.stringify({ ...DEFAULT_PREFS, ...textStylePrefs(style) });
const restored = defaultText(sanitizePrefs(JSON.parse(saved)));
assert.deepEqual(restored, { content: "LaserDog", font: "Arial", size: 24, bold: true, italic: true,
  optimized: true, orientation: "vertical", align: "center", lineSpacing: 1.5, letterSpacing: 0.4 });
assert.equal(sanitizePrefs({ textMore: { align: "bad", lineSpacing: -100 } }).textMore.lineSpacing, 0.5);
assert.equal(sanitizePrefs({ textMore: { align: "bad" } }).textMore.align, undefined);
assert.deepEqual(DEFAULT_ANCHOR, [0, 1]);
assert.deepEqual(anchorOf([{} as Item]), [0, 1]);
assert.deepEqual(anchorPoint([{} as Item], { minX: 2, minY: 3, maxX: 8, maxY: 9 }), { x: 2, y: 9 });
assert.deepEqual(anchorOf([{ anchor: [1, 0] } as Item]), [1, 0]);
console.log("LightBurn pages, text preferences and anchors passed");
