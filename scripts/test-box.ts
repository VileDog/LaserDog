// Box Maker geometry checks: npm run test-box
import { DEFAULT_BOX, makeBox, type Panel } from "../src/lib/boxMaker";
import { DEFAULT_HEX, makeHexBox } from "../src/lib/hexBox";

let bad = 0, n = 0;
const ok = (c: boolean, what: string) => { n++; if (!c) { bad++; console.log("FAIL " + what); } };
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

function checkPanel(p: Panel, what: string) {
  ok(p.paths.length >= 1, what + ": has an outline");
  const pts = p.paths[0].pts;
  ok(p.paths[0].closed, what + ": closed");
  ok(pts.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y)), what + ": finite points");
  const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
  ok(Math.min(...xs) >= -1e-6 && Math.max(...xs) <= p.w + 1e-6, what + ": inside width " + p.w);
  ok(Math.min(...ys) >= -1e-6 && Math.max(...ys) <= p.h + 1e-6, what + ": inside height " + p.h);
  ok(Math.min(...xs) <= 1e-6 && Math.max(...xs) >= p.w - 1e-6, what + ": reaches both sides");
  ok(Math.min(...ys) <= 1e-6 && Math.max(...ys) >= p.h - 0.35, what + ": reaches top/bottom");
  for (let i = 1; i < pts.length; i++) {
    if (Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y) < 1e-9) { ok(false, what + ": no repeated points"); break; }
  }
}

// Rectangular box still works
const box = makeBox(DEFAULT_BOX);
ok(box.panels.length === 5, "default box: 5 panels");
box.panels.forEach((pn, i) => checkPanel(pn, "box panel " + i));

// Hex box: open top = hex bottom + 6 identical walls
const side = DEFAULT_HEX.across / Math.sqrt(3);
const hex = makeHexBox(DEFAULT_HEX);
ok(hex.panels.length === 7, "open hex: 7 panels (bottom + 6 walls)");
ok(near(hex.panels[0].w, 2 * side) && near(hex.panels[0].h, DEFAULT_HEX.across), "hex bottom is 2s wide (across corners) by across flats");
hex.panels.forEach((pn, i) => checkPanel(pn, "hex panel " + i));
ok(hex.panels.slice(1).every((pn) => near(pn.w, side) && near(pn.h, DEFAULT_HEX.height)), "six walls are side x height");
const wall0 = JSON.stringify(hex.panels[1].paths[0].pts);
ok(hex.panels.slice(1).every((pn) => JSON.stringify(pn.paths[0].pts) === wall0), "all six walls are identical");
ok(near(hex.outer.across, DEFAULT_HEX.across) && near(hex.outer.corners, 2 * side), "outer across flats and corners");
ok(near(hex.inner.across, DEFAULT_HEX.across - 2 * DEFAULT_HEX.thickness), "inside across flats");

// Hex box: fitted lid and inside dimensions round-trip
const h2 = makeHexBox({ ...DEFAULT_HEX, across: 100, height: 50, inside: true, closedTop: true });
ok(h2.panels.length === 8, "closed hex: 8 panels (bottom + 6 walls + lid)");
ok(near(h2.outer.across, 106) && near(h2.outer.height, 56), "inside sizes add 2t (height 2t with lid)");
ok(near(h2.inner.across, 100) && near(h2.inner.height, 50), "inside sizes come back");
ok(h2.panels[0].name !== h2.panels[1].name && h2.panels[2].name !== h2.panels[3].name, "panels have distinct names");
const honey = makeHexBox({ ...DEFAULT_HEX, thickness: 3, finger: 2 });
ok(honey.warnings.some((w) => w.includes("fragile")), "thin fingers warn");

// Manual finger counts: fewer fingers -> fewer outline points; even counts round up with a warning
const bManual = makeBox({ ...DEFAULT_BOX, fingerCountW: 5, fingerCountD: 3, fingerCountH: 3 });
ok(bManual.panels[0].paths[0].pts.length < box.panels[0].paths[0].pts.length, "manual finger counts change the outline");
const bEven = makeBox({ ...DEFAULT_BOX, fingerCountW: 4 });
const bOdd = makeBox({ ...DEFAULT_BOX, fingerCountW: 5 });
ok(JSON.stringify(bEven.panels[0].paths[0].pts) === JSON.stringify(bOdd.panels[0].paths[0].pts), "even count rounds to the next odd");
ok(bEven.warnings.some((w) => w.includes("odd")), "even count warns");
ok(bManual.warnings.length === 0, "reasonable manual counts do not warn");
const bFragile = makeBox({ ...DEFAULT_BOX, fingerCountW: 99 });
ok(bFragile.warnings.some((w) => w.includes("fragile")), "too many manual fingers warn");
const bManualThin = makeBox({ ...DEFAULT_BOX, finger: 1, fingerCountW: 5, fingerCountD: 3, fingerCountH: 3 });
ok(bManualThin.warnings.every((w) => !w.includes("fragile")), "manual counts ignore the unused auto finger width");

// Lid hole: fitted and sliding, centered, and refused when too big
const circle = (pts: { x: number; y: number }[]) => {
  const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
  return { cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2, r: (Math.max(...xs) - Math.min(...xs)) / 2 };
};
const bHole = makeBox({ ...DEFAULT_BOX, closedTop: true, lidHole: 10 });
ok(bHole.panels[1].paths.length === 2, "fitted lid gets a hole path");
const c1 = circle(bHole.panels[1].paths[1].pts);
ok(near(c1.cx, 60, 1e-6) && near(c1.cy, 40, 1e-6) && near(c1.r, 5, 1e-6), "fitted lid hole is centered with diameter 10");
const bSlide = makeBox({ ...DEFAULT_BOX, slidingLid: true, lidHole: 8 });
const slide = bSlide.panels.find((pn) => pn.name.toLowerCase().includes("sliding lid"))!;
ok(!!slide && slide.paths.length === 2, "sliding lid gets a hole path");
ok(slide.paths[0].pts.length > 0 && Math.min(...slide.paths[0].pts.map((q) => q.x)) >= -1e-6, "sliding lid hole inside lid");
const bBig = makeBox({ ...DEFAULT_BOX, closedTop: true, lidHole: 1000 });
ok(bBig.warnings.some((w) => w.includes("too big")) && bBig.panels[1].paths.length === 1, "too-big lid hole is refused with a warning");
ok(box.panels[0].paths.length === 1, "bottom gets no hole");

// Hex: manual counts and centred lid hole
const hManual = makeHexBox({ ...DEFAULT_HEX, fingerCountSide: 5, fingerCountH: 3 });
ok(hManual.panels[1].paths[0].pts.length < hex.panels[1].paths[0].pts.length, "hex manual finger counts change walls");
const hEven = makeHexBox({ ...DEFAULT_HEX, fingerCountSide: 4 });
const hOdd = makeHexBox({ ...DEFAULT_HEX, fingerCountSide: 5 });
ok(JSON.stringify(hEven.panels[0].paths[0].pts) === JSON.stringify(hOdd.panels[0].paths[0].pts), "hex even count rounds to odd");
ok(hEven.warnings.some((w) => w.includes("odd")), "hex even count warns");
const hHole = makeHexBox({ ...DEFAULT_HEX, closedTop: true, lidHole: 12 });
ok(hHole.panels[0].paths.length === 1, "hex bottom gets no hole");
ok(hHole.panels[1].paths.length === 2, "hex lid gets a hole path");
const hc = circle(hHole.panels[1].paths[1].pts);
ok(near(hc.cx, side, 1e-6) && near(hc.cy, DEFAULT_HEX.across / 2, 1e-6) && near(hc.r, 6, 1e-6), "hex lid hole is centered with diameter 12");
const hBig = makeHexBox({ ...DEFAULT_HEX, closedTop: true, lidHole: 1000 });
ok(hBig.warnings.some((w) => w.includes("too big")) && hBig.panels[1].paths.length === 1, "too-big hex lid hole is refused");

console.log(`${n - bad}/${n} checks passed`);
if (bad) process.exit(1);
