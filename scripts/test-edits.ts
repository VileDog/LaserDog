// Checks edits to the design that take a while (Weld, Offset, Auto-join, nesting): they keep what was changed
// meanwhile, go to the tab and page they began in, and leave locked and hidden layers alone; and that ids never
// repeat. Tauri's calls are stood in for. Run with `npm run test-edits` (bundled by esbuild, run by node).
let during: () => void = () => {};
let fits = Infinity; // how many parts the stand-in nesting finds room for
let asked = 0; // how often it was
let nested: any = null; // what nesting was last asked for
let improved: ((r: any) => void) | null = null; // the search for a tighter nesting: sends a better one
let improvedFrom: any[] = [];
let endSearch: () => void = () => {};
const invoke = async (cmd: string, a: any) => {
  if (cmd === "nest_improve") {
    improvedFrom = a.from;
    improved = a.better.onmessage;
    return new Promise<void>((r) => (endSearch = r));
  }
  if (cmd === "nest_stop") return endSearch();
  if (/nest/.test(cmd)) { nested = a.options; asked++; }
  await new Promise((r) => setTimeout(r, 5));
  during();
  during = () => {};
  const box = [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }] }];
  if (/offset_items/.test(cmd)) return { items: a.items.map(() => ({ outward: a.options.outward ? box : [], inward: a.options.inward ? box : [] })), hasInner: false };
  if (/boolean|offset/.test(cmd)) return box;
  if (/clean/.test(cmd)) return [box, { pathsBefore: 4, pathsAfter: 1, openBefore: 2, openAfter: 0, duplicatesRemoved: 1, overlapMm: 1 }];
  if (/nest/.test(cmd)) return a.parts.map((p: any, i: number) => (i < fits && p[0].pts[1].x - p[0].pts[0].x < 100 ? { dx: 100 + i * 20, dy: 0, rotation: 0 } : null));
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

(async () => {
  const S = await import("../src/lib/store");
  const A = await import("../src/lib/actions/arrange");
  const C = await import("../src/lib/actions/shapes");
  const { startJob } = await import("../src/lib/actions/laser");
  const { newLaserTab } = await import("../src/lib/tabs");
  const { getState, setState, commit } = S;
  const sq = (id: string, x: number, layerId = "L1", more = {}): any => ({
    kind: "vector", id, layerId, name: id, ...more,
    paths: [{ closed: true, pts: [{ x, y: 0 }, { x: x + 5, y: 0 }, { x: x + 5, y: 5 }, { x, y: 5 }] }],
  });
  const x = (id: string) => (getState().doc.items.find((i) => i.id === id) as any)?.paths[0].pts[0].x;
  const ids = () => getState().doc.items.map((i) => i.id);
  const layers = [S.makeLayer(0, { id: "L1" }), S.makeLayer(1, { id: "locked", locked: true }), S.makeLayer(2, { id: "hidden", hidden: true })];
  const G = await import("../src/lib/groups");
  const reset = (items: any[], selection: string[] = []) =>
    setState({ doc: { ...getState().doc, layers, items }, selection, toast: null, machine: { id: "m", bedW: 400, bedH: 400, options: {} } as any });

  // ids
  check(S.newId() !== S.newId(), "ids differ");
  check(parseInt(S.newId().slice(1), 36) > 1.7e12, "ids count on from now, past any saved earlier");
  const own = S.ownIds([sq("a", 0), sq("b", 1), sq("a", 2)]);
  check(own[0].id === "a" && own[1].id === "b" && own[2].id !== "a" && new Set(own.map((i) => i.id)).size === 3, "a repeated id in a file: the second object gets its own");

  // what burns last is on top: the list's order first, then the order made
  const order = (ls: string[]) => S.inBurnOrder({ layers: ls.map((id) => ({ id })), items: [sq("g", 0, "green"), sq("r1", 0, "red"), sq("r2", 0, "red")] } as any).map((i) => i.id).join();
  check(order(["red", "green"]) === "r1,r2,g" && order(["green", "red"]) === "g,r1,r2", "objects lie in the layer list's order");

  // each edit: another object added and one moved meanwhile stay; then one that uses a changed object does nothing
  const edits: [string, () => Promise<unknown>][] = [
    ["Weld", () => A.booleanSelection("union")],
    ["Offset", () => A.offsetSelection({ distance: 1, direction: "out", corners: "round", outerOnly: false, keep: false })],
    ["Auto-join", () => C.cleanUp("join")],
    ["Delete Duplicates", () => C.cleanUp("dedupe")],
    ["Nest", () => C.nestSelection({ ...C.nestSettings(), group: false })],
  ];
  const home = getState().tabId;
  for (const [name, run] of edits) {
    const keeps = name === "Nest";
    reset([sq("a", 0), sq("b", 10), sq("c", 20)], ["a", "b"]);
    during = () => { S.updateItems(["c"], () => sq("c", 77)); commit({ ...getState().doc, items: [...getState().doc.items, sq("new", 50)] }); };
    await run();
    check(x("c") === 77 && ids().includes("new"), `${name}: edits made meanwhile stay`);
    check(keeps ? x("b") - x("a") === 30 : !ids().includes("b") , `${name}: and it's done`);

    reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
    during = () => S.updateItems(["a"], () => sq("a", 33));
    await run();
    check(x("a") === 33 && x("b") === 10 && ids().length === 2, `${name}: an object changed meanwhile isn't changed back`);
    check(getState().toast?.kind === "error", `${name}: and a message says so`);

    // another tab in front by then
    reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
    let other = "";
    during = () => { other = newLaserTab()!; };
    await run();
    check(getState().tabId === other && getState().doc.items.length === 0, `${name}: nothing goes into another tab`);
    const back = S.tabState(home)!.doc.items as any[];
    check(keeps ? back.find((i) => i.id === "b").paths[0].pts[0].x - back.find((i) => i.id === "a").paths[0].pts[0].x === 30 : !back.some((i) => i.id === "b"), `${name}: its own tab gets it`);
    S.switchTab(home);

    // another page by then
    reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
    const page = getState().pageId;
    during = () => S.addPage("Page 2", { ...getState().doc, items: [] });
    await run();
    check(getState().pageId !== page && getState().doc.items.length === 0, `${name}: nothing goes onto another page`);
    S.switchPage(page);
  }

  // nothing selected: locked and hidden layers are left alone
  for (const op of ["join", "dedupe"] as const) {
    const l = sq("l", 20, "locked"), h = sq("h", 30, "hidden");
    reset([sq("a", 0), sq("b", 10), l, h]);
    await C.cleanUp(op);
    check(getState().doc.items.includes(l) && getState().doc.items.includes(h) && ids().length === 3, `${op} with nothing selected leaves locked and hidden objects alone`);
  }
  const l = sq("l", 20, "locked", { groupId: "g1" }), h = sq("h", 30, "hidden"), g = sq("g", 40, "L1", { groupId: "g1" });
  reset([sq("a", 0), sq("b", 10), l, h, g]);
  await C.nestSelection({ ...C.nestSettings(), group: false });
  check(x("b") - x("a") === 30, "nesting with nothing selected moves the free parts");
  check([l, h, g].every((i) => getState().doc.items.includes(i)), "and leaves locked and hidden ones, and a group with one in it");

  // parts that don't fit go off the work area (400 × 400 with no laser), clear of each other and of what's there
  const { itemBox, unionBox } = await import("../src/lib/geom");
  const boxOf = (id: string) => itemBox(getState().doc.items.find((i) => i.id === id)!);
  fits = 1;
  const there = sq("there", 450);
  reset([sq("a", 0), sq("b", 10), sq("c", 20), there], ["a", "b", "c"]);
  await C.nestSelection({ ...C.nestSettings(), group: true });
  check(x("a") === 10, "a part that fits is nested, where the parts were");
  const [b1, c1] = [boxOf("b"), boxOf("c")];
  check(b1.minX > itemBox(there).maxX && c1.minX > 400, "parts that don't fit go off the work area, past what's parked there");
  check(b1.maxY < c1.minY || c1.maxY < b1.minY || b1.maxX < c1.minX || c1.maxX < b1.minX, "and not on top of each other");
  check(getState().doc.items.includes(there), "what wasn't nested stays");
  fits = 0;
  reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
  await C.nestSelection({ ...C.nestSettings(), group: true });
  check(x("a") === 0 && x("b") === 10 && getState().toast?.kind === "error", "when nothing fits, nothing moves and a message says so");
  // the packed parts sit where they were, inside the work area, and only the style and margin are asked for
  fits = Infinity;
  reset([sq("a", 100), sq("b", 160)], ["a", "b"]);
  const mid = (Math.min(boxOf("a").minX, boxOf("b").minX) + Math.max(boxOf("a").maxX, boxOf("b").maxX)) / 2;
  await C.nestSelection({ style: "keep", margin: 5, group: false });
  check(nested.style === "keep" && nested.margin === 5 && nested.areaW === 390, `what the packer is asked (${JSON.stringify(nested)})`);
  check(Math.abs((Math.min(boxOf("a").minX, boxOf("b").minX) + Math.max(boxOf("a").maxX, boxOf("b").maxX)) / 2 - mid) < 1e-6, "the packed parts' middle is where it was");
  // a piece of material: packed inside it, less the margin, in its top-left corner; the piece lies where the parts were
  reset([sq("a", 100), sq("b", 160)], ["a", "b"]);
  const was = unionBox(getState().doc.items.filter((i) => i.id === "a" || i.id === "b"))!;
  const pr = await C.previewNest({ style: "keep", margin: 5, group: false, into: "piece", pieceW: 120, pieceH: 80 });
  const pc = getState().nestPreview?.piece;
  check(!!pr && nested.areaW === 110 && nested.areaH === 70, `the packer gets the piece less the margin (${JSON.stringify(nested)})`);
  check(!!pc && pc.maxX - pc.minX === 120 && Math.abs((pc.minX + pc.maxX) / 2 - (was.minX + was.maxX) / 2) < 1e-6, `the piece lies where the parts were (${JSON.stringify(pc)})`);
  const pk = unionBox([...S.packedPreview()!.values()])!;
  await C.previewNest({ style: "keep", margin: 5, pageMargin: 12, group: false, into: "piece", pieceW: 120, pieceH: 80 });
  const pk2 = unionBox([...S.packedPreview()!.values()])!, pc2 = S.packedPiece()!;
  check(nested.margin === 5 && nested.areaW === 96 && nested.areaH === 56 && Math.abs(pk2.minX - pc2.minX - 12) < 1e-6 && Math.abs(pk2.minY - pc2.minY - 12) < 1e-6, `a page margin of its own (${JSON.stringify(nested)})`);
  reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
  await C.nestSelection({ style: "keep", margin: 1, pageMargin: 30, group: false });
  check(nested.margin === 1 && nested.areaW === 340 && Math.abs(Math.min(boxOf("a").minX, boxOf("b").minX) - 30) < 1e-6 && Math.abs(boxOf("a").minY - 30) < 1e-6, "kept from the work area's edges too");
  check(!!pc && Math.abs(pk.minX - pc.minX - 5) < 1e-6 && Math.abs(pk.minY - pc.minY - 5) < 1e-6, "the parts sit in its top-left corner, the margin in from its edges");
  C.clearNestPreview();
  // the panel's live preview: shown, not in the design, gone once the design changes; OK puts in exactly that
  reset([sq("a", 100), sq("b", 160), sq("z", 300)], ["a", "b"]);
  const set = { style: "any" as const, margin: 2, group: false };
  const r0 = await C.previewNest(set);
  const seen = S.packedPreview()!;
  check(r0?.placed === 2 && r0.total === 2 && seen.size === 2 && !seen.has("z"), "the preview shows the parts packed");
  check(x("a") === 100 && x("b") === 160, "and the design isn't changed by it");
  const toastBefore = getState().toast;
  await startJob();
  check(getState().toast !== toastBefore && getState().toast?.kind === "error" && /preview/.test(getState().toast!.text), "Start is refused while it shows");
  nested = null;
  const want = (seen.get("b") as any).paths[0].pts[0].x;
  await C.nestSelection(set);
  check(nested === null && x("b") === want, "OK puts in what was shown, without working it out again");
  check(S.packedPreview() === null, "and the preview is over");
  await C.previewNest(set);
  S.updateItems(["a"], () => sq("a", 33));
  check(S.packedPreview() === null, "an edit ends the preview until it's worked out again");
  nested = null;
  await C.nestSelection(set);
  check(nested !== null, "and OK then works it out from the design as it is");
  // asked twice: only the newest shows
  const [first, second] = await Promise.all([C.previewNest(set), C.previewNest({ ...set, margin: 4 })]);
  check(first === null && second !== null, "an older preview never replaces a newer one");
  C.clearNestPreview();
  check(getState().nestPreview === null, "closing the panel clears it");
  // "Packing the parts…" shows while it's worked out, and goes with the panel
  const p1 = C.previewNest(set);
  check(getState().packing, "the canvas says the parts are being packed");
  C.clearNestPreview();
  check(!getState().packing, "closing the panel ends that");
  await p1;
  const p2 = C.previewNest({ ...set, margin: 6 });
  asked = 0;
  const p3 = C.nestSelection({ ...set, margin: 6 });
  C.clearNestPreview();
  check(getState().packing, "OK pressed meanwhile keeps saying so");
  await Promise.all([p2, p3]);
  check(asked === 0 && !getState().packing && getState().nestPreview === null && /^Nested 2/.test(getState().toast!.text), "and takes the packing already running");
  // Keep Improving: each better one shows, OK puts in the newest, and what comes after a stop or an edit doesn't
  reset([sq("a", 100), sq("b", 160), sq("z", 300)], ["a", "b"]);
  const spot = (gap: number) => [{ dx: 0, dy: 0, rotation: 0 }, { dx: -60 + gap, dy: 0, rotation: 0 }];
  const apart = () => (S.packedPreview()!.get("b") as any).paths[0].pts[0].x - (S.packedPreview()!.get("a") as any).paths[0].pts[0].x;
  await C.previewNest(set);
  const gains: any[] = [];
  const s1 = C.improveNest((g) => gains.push(g));
  improved!(spot(14));
  check(apart() === 14 && gains.at(-1).going && gains.at(-1).smaller > 0 && x("b") === 160, `a tighter layout is shown, not put in (${JSON.stringify(gains.at(-1))})`);
  improved!(spot(12));
  C.stopImproving();
  await s1;
  const s1b = C.improveNest((g) => gains.push(g));
  check(improvedFrom[1].dx === -48 && gains.at(-1).smaller > 0, "improving again goes on from what's shown, against the quick one");
  improved!(spot(11));
  const shown = (S.packedPreview()!.get("b") as any).paths[0].pts[0].x;
  await C.nestSelection(set);
  C.clearNestPreview();
  await s1b;
  check(x("b") === shown && !gains.at(-1).going, "OK puts in the newest and ends the search");
  reset([sq("a", 100), sq("b", 160)], ["a", "b"]);
  await C.previewNest(set);
  const s2 = C.improveNest(() => {});
  C.stopImproving();
  await s2;
  const before = apart();
  improved!(spot(11));
  check(apart() === before, "nothing changes once it's stopped");
  const s3 = C.improveNest(() => {});
  S.updateItems(["a"], () => sq("a", 33));
  improved!(spot(11));
  check(S.packedPreview() === null, "or once the design has changed");
  C.clearNestPreview();
  await s3;
  // more pages: what doesn't fit is nested on new pages after this one, as one undo step
  const many = { style: "any" as const, margin: 2, group: true, pages: true };
  const wide = (id: string): any => ({ ...sq(id, 0), paths: [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 5 }] }] });
  const home1 = getState().pageId, had = getState().pages.length;
  const five = () => reset(["a", "b", "c", "d", "e"].map((id, i) => sq(id, i * 10)).concat([wide("big"), sq("z", 300)]), ["a", "b", "c", "d", "e", "big"]);
  fits = 2;
  five();
  const pf = await C.previewNest(many);
  const sh = S.packedSheets()!;
  check(nested.fill === true, "with more pages, each is to be as full as possible");
  check(pf?.pages === 3 && pf.placed === 5 && pf.total === 6 && sh.frames.length === 2, `the preview says how many pages it takes (${JSON.stringify(pf)})`);
  const drawnAt = (id: string) => itemBox(S.packedPreview()!.get(id)!);
  const inside = (id: string, f: { x: number; y: number }) => drawnAt(id).minX >= f.x && drawnAt(id).maxX <= f.x + 400 && drawnAt(id).minY >= f.y && drawnAt(id).maxY <= f.y + 400;
  check(inside("a", { x: 0, y: 0 }) && inside("c", sh.frames[0]) && inside("d", sh.frames[0]) && inside("e", sh.frames[1]), "each page's parts are drawn on it");
  check(getState().pages.length === had && x("c") === 20, "and nothing is added by the preview");
  asked = 0;
  await C.nestSelection(many);
  C.clearNestPreview();
  const at1 = S.allPages().findIndex((p) => p.id === home1);
  const now = S.allPages().slice(at1, at1 + 3);
  check(asked === 0 && getState().pages.length === had + 2 && getState().pageId === home1, "OK adds the pages shown and stays on this one");
  check(now.map((p) => p.doc.items.map((i) => i.id).join("")).join("|") === "abbigz|cd|e", `every part is on one page (${now.map((p) => p.doc.items.map((i) => i.id).join("")).join("|")})`);
  check(now.slice(1).every((p) => p.doc.layers.length === layers.length && p.doc.items.every((i) => { const b = itemBox(i); return b.minX >= 0 && b.maxX <= 400; })), "on the work area there, with this page's layers");
  check(boxOf("big").minX > 400, "what fits no page goes beside the work area");
  check(now[0].doc.items[0].groupId !== now[1].doc.items[0].groupId && !!now[1].doc.items[0].groupId && now[1].doc.items[0].groupId === now[1].doc.items[1].groupId && !now[2].doc.items[0].groupId, "each page's parts are a group of their own");
  check(new Set(S.allPages().map((p) => p.name)).size >= 3 && getState().selection.join() === "a,b,big" && /on 3 pages/.test(getState().toast!.text), `and it says so (${getState().toast!.text})`);
  S.undo();
  check(getState().pages.length === had && ids().join("") === "abcdebigz" && x("c") === 20, "undo takes the pages away and puts the parts back");
  S.redo();
  check(getState().pages.length === had + 2 && S.allPages()[at1 + 1].id === now[1].id && ids().join("") === "abbigz", "redo brings them back");
  S.switchPage(now[1].id);
  S.updateItems(["c"], () => sq("c", 5));
  S.switchPage(home1);
  S.undo();
  check(getState().pages.length === had && /changes on them/.test(getState().toast!.text), "undo says so when the pages had been changed since");
  S.redo();
  check((S.allPages()[at1 + 1].doc.items[0] as any).paths[0].pts[0].x === 5, "and redo brings the changes back");
  S.undo();
  five();
  await C.nestSelection({ ...many, pages: false });
  check(getState().pages.length === had && ids().length === 7 && nested.fill === false, "off: no pages are added");
  // a tighter first page: the pages after it are packed anew
  five();
  await C.previewNest(many);
  const g4: any[] = [];
  const s4 = C.improveNest((g) => g4.push(g));
  improved!([0, 1, 2, 3, 4, 5].map((i) => (i < 3 ? { dx: 100 + i * 20, dy: 0, rotation: 0 } : null)));
  await new Promise((r) => setTimeout(r, 30));
  check(g4.at(-1).fewer === 1 && g4.at(-1).pages === 2 && S.packedSheets()!.frames.length === 1, `more on the first page: fewer pages (${JSON.stringify(g4.at(-1))})`);
  // now "e" is on the first page in place of "a" and "b": fuller, but it would take a page more
  fits = 1;
  improved!([0, 1, 2, 3, 4, 5].map((i) => (i === 4 ? { dx: 100, dy: 0, rotation: 0 } : null)));
  await new Promise((r) => setTimeout(r, 30));
  check(g4.at(-1).pages === 2, "a fuller page isn't taken when it costs a page");
  fits = 2;
  endSearch();
  // The next page starts after the asynchronous repack has finished.
  for (let i = 0; i < 100 && improvedFrom.length !== 3; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  check(g4.at(-1).going && improvedFrom.length === 3, "then the next page is searched");
  C.stopImproving();
  await s4;
  check(!g4.at(-1).going, "until it's stopped");
  // closing the panel ends a long one
  five();
  asked = 0;
  const p5 = C.previewNest(many);
  C.clearNestPreview();
  await p5;
  check(asked === 1 && getState().nestPreview === null, "closing the panel packs no further pages");
  fits = Infinity;
  const { speedUnitFor } = await import("../src/lib/units");
  const su = (u: "mm" | "in", speedTime: string, speedLen: "auto" | "mm" | "in") => speedUnitFor(u, { speedTime, speedLen });
  check([su("mm", "auto", "auto"), su("in", "auto", "auto"), su("in", "s", "auto"), su("mm", "min", "auto")].join() === "mm/s,in/min,in/s,mm/min", "speeds follow the length unit until one is picked");
  check((["mm", "in"] as const).every((u) => [su(u, "s", "mm"), su(u, "min", "mm"), su(u, "s", "in"), su(u, "min", "in")].join() === "mm/s,mm/min,in/s,in/min"), "a picked speed stays with either length unit");
  const { sanitizePrefs } = await import("../src/lib/prefs");
  check([sanitizePrefs({ speedMm: true }), sanitizePrefs({ speedMm: false }), sanitizePrefs({ speedLen: "in", speedMm: true }), sanitizePrefs({ speedLen: "ft" })].map((x) => x.speedLen).join() === "mm,auto,in,auto", "speeds kept in mm by 0.29 stay so");
  const { parseThemeFile, themeFileJson } = await import("../src/lib/themes");
  const sized = (size: unknown) => { const x = parseThemeFile("a.json", JSON.stringify({ base: "moss", size })); return typeof x === "string" ? "refused" : x.size ?? 100; };
  check([undefined, 100, 150, 0, 1e9, "150"].map(sized).join() === "100,100,150,refused,refused,refused", "a theme's size is one of the choices, 100% when it doesn't say");
  const big = parseThemeFile("a.json", JSON.stringify({ base: "moss", size: 150 }));
  check(typeof big !== "string" && sized(JSON.parse(themeFileJson(big)).size) === 150, "a copy of a theme keeps its size");
  const { placeBox } = await import("../src/lib/parkParts");
  const off = placeBox({ minX: 0, minY: 0, maxX: 100, maxY: 50 }, { minX: 380, minY: -40, maxX: 500, maxY: 0 }, { w: 400, h: 300 });
  check(off.dx === 300 && off.dy === 0, `parts lying off the work area are packed at its edge (${JSON.stringify(off)})`);
  const inset = placeBox({ minX: 0, minY: 0, maxX: 100, maxY: 50 }, { minX: 380, minY: -40, maxX: 500, maxY: 0 }, { w: 400, h: 300 }, 5);
  check(inset.dx === 295 && inset.dy === 5, `and kept the part margin from the edges (${JSON.stringify(inset)})`);
  const { parkParts } = await import("../src/lib/parkParts");
  const box = (w: number, h: number) => ({ minX: 5, minY: 5, maxX: 5 + w, maxY: 5 + h });
  const at = parkParts([box(30, 60), box(30, 60), box(10, 500)], { w: 200, h: 100 }, [], 2).map((d) => [d.dx + 5, d.dy + 5].join());
  check(at.join(" ") === "210,0 245,0 280,0", `full columns go on to the right (${at.join(" ")})`);

  // resize handles: free without Shift, proportions kept with it (corner or side)
  {
    const { resizeBy } = await import("../src/lib/anchor");
    const b = { minX: 0, minY: 0, maxX: 40, maxY: 20 };
    const tl: [number, number] = [0, 0];
    const free = resizeBy(b, 4, tl, { x: 60, y: 22 }, false);
    check(free.sx === 1.5 && Math.abs(free.sy - 1.1) < 1e-9, "a corner without Shift stretches freely");
    const kept = resizeBy(b, 4, tl, { x: 60, y: 22 }, true);
    check(kept.sx === 1.5 && kept.sy === 1.5 && kept.ox === 0 && kept.oy === 0, "a corner with Shift keeps the proportions, the larger change winning");
    const side = resizeBy(b, 3, tl, { x: 60, y: 5 }, false);
    check(side.sx === 1.5 && side.sy === 1, "a side without Shift changes only its own way");
    const sideKept = resizeBy(b, 3, tl, { x: 60, y: 5 }, true);
    check(sideKept.sx === 1.5 && sideKept.sy === 1.5 && sideKept.ox === 0 && sideKept.oy === 10, "a side with Shift scales the other way as much, about its middle");
    const bottom = resizeBy(b, 5, [1, 1], { x: 0, y: 30 }, true);
    check(bottom.sx === 1.5 && bottom.sy === 1.5 && bottom.ox === 40 && bottom.oy === 0, "a bottom side with Shift keeps a right-hand anchor's line");
    const shrink = resizeBy(b, 0, tl, { x: 30, y: 18 }, true);
    check(shrink.sx === shrink.sy && shrink.ox === 40 && shrink.oy === 20, "the top-left corner with Shift scales evenly about the far corner");
  }

  // A deliberately asymmetric outline distinguishes the oriented frame's
  // center from the center of the axis-aligned bounds after a turn.
  {
    const F = await import("../src/lib/selectionFrame");
    const step = (rotationStep: unknown) => sanitizePrefs({ rotationStep }).rotationStep;
    check(sanitizePrefs({}).rotationStep === 15 && step("45") === 15 && step(NaN) === 15, "missing or corrupt rotation step defaults to 15 degrees");
    check(step(0) === 0.1 && step(300) === 180, "bound rotation increments to usable angles");
    const settings = sanitizePrefs(JSON.parse(JSON.stringify(sanitizePrefs({ rotationStep: 7.5, snapStep: 0.25 }))));
    check(settings.rotationStep === 7.5 && settings.snapStep === 0.25, "degree and grid steps are saved separately");
    check(F.snapTurn(12, 15) === 15 && F.snapTurn(12, 5) === 10 && F.snapTurn(-12, 7.5) === -15, "Shift follows the selected rotation step in either direction");
    check(F.snapTurn(0.31, 0.1) === 0.3, "decimal steps do not accumulate floating point tails");
    const rad = Math.PI / 180;
    check(F.snapTurn(F.continuousTurn(179 * rad, -177 * rad, 0), 7) === 7 &&
      F.snapTurn(F.continuousTurn(-179 * rad, 177 * rad, 0), 7) === -7, "steps that do not divide 360 cross the angle seam in either direction");
    const geom = await import("../src/lib/geom");
    const { resizeBy } = await import("../src/lib/anchor");
    const triangle = { ...sq("asym", 10), anchor: [0, 1],
      paths: [{ closed: true, pts: [{ x: 10, y: 20 }, { x: 50, y: 20 }, { x: 10, y: 40 }] }] };
    const close = (x: number, y: number) => Math.abs(x - y) < 1e-8;
    const original = F.selectionFrame([triangle])!;
    const pivot = original.center;
    const { snapDragAxis } = await import("../src/lib/snap");
    const area = [0, 100, 200].map(at => ({ at, what: "area" as const }));
    const point = { x: 21, y: 8 };
    check(snapDragAxis(point, "x", -20.8, area, 1, null).delta === -21, "the center grip aligns to the zero axis");
    check(snapDragAxis(point, "y", 91.8, area, 1, null).delta === 92, "the center grip aligns to half the work area");
    const guide = [{ at: 29, what: "guide" as const }];
    check(!snapDragAxis(point, "x", 0, guide, 1, null).line &&
      snapDragAxis({ minX: 13, minY: 3, maxX: 29, maxY: 13 }, "x", 0, guide, 1, null).line?.at === 29,
      "the center grip ignores edges, ordinary movement still uses them");
    check(snapDragAxis(point, "x", 3.6, [], 1, Math.round).delta === 4, "snap the grip itself to the grid");
    const rotated = geom.rotateAbout(triangle, pivot.x, pivot.y, 37);
    const live = F.turnFrame(original, 37), after = F.selectionFrame([rotated])!;
    const { box, center } = after;
    check(close(box.maxX - box.minX, 40) && close(box.maxY - box.minY, 20), "rotation keeps both selection dimensions");
    check(close(center.x, 30) && close(center.y, 30), "the selection center stays fixed during rotation");
    const corner = F.turnPoint({ x: -20, y: 10 }, 37);
    check(close(after.resizeAnchor.x, 30 + corner.x) && close(after.resizeAnchor.y, 30 + corner.y) &&
      close(live.resizeAnchor.x, after.resizeAnchor.x) && close(live.resizeAnchor.y, after.resizeAnchor.y),
      "the resize anchor follows the turning corner in the preview and after release");
    check(close(live.center.x, center.x) && close(live.center.y, center.y) && close(live.angle, after.angle), "frame stays in place after releasing the grip");
    check(F.insideFrame(after, center) && !F.insideFrame(after, { x: center.x, y: center.y + 19 }), "empty-space drag uses the turned frame");
    const moved = F.selectionFrame([geom.translate(rotated, -center.x, -center.y)])!;
    check(close(moved.center.x, 0) && close(moved.center.y, 0) && close(moved.angle, 37), "place the frame center at the origin without resetting its angle");
    const stretch = F.scaleInFrame(rotated, after.angle, box.minX, box.maxY, 2, 1);
    const stretched = F.selectionFrame([stretch])!;
    check(close(stretched.box.maxX - stretched.box.minX, 80) && close(stretched.box.maxY - stretched.box.minY, 20) &&
      close(stretched.resizeAnchor.x, after.resizeAnchor.x) && close(stretched.resizeAnchor.y, after.resizeAnchor.y), "stretch along the rotated edge about a fixed anchor");
    const grab = { x: 54, y: 30 };
    check(resizeBy({ minX: 10, minY: 20, maxX: 50, maxY: 40 }, 3, [0,1], grab, false, grab).sx === 1,
      "starting the drag off the outline produces no size jump");
    for (const zoom of [0.01, 2, 12]) {
      const controls = F.frameControls(after, zoom);
      const hit = (q: { x: number; y: number }) => F.frameHit(after, zoom, F.turnPoint(q, after.angle));
      check(controls.resize.every((p, i) => hit(p) === i), "eight rotated scale grips work at zoom " + zoom);
      check(controls.rotate.length === 4 && controls.rotate.every(p => hit(p) === F.TURN), "four outer rotation grips at zoom " + zoom);
      check(hit({x:0, y:0}) === F.MOVE_CENTER, "center move grip at zoom " + zoom);
    }
    const group = [triangle, sq("second", 70)];
    const combined = F.selectionFrame(group)!;
    const turned = F.selectionFrame(group.map(it => geom.rotateAbout(it, combined.center.x, combined.center.y, -40)))!;
    check(close(turned.box.maxX - turned.box.minX, 65) && close(turned.box.maxY - turned.box.minY, 40), "group rotates in one fixed frame");
    for (const x of [0, 0.5, 1]) for (const y of [0, 0.5, 1]) {
      const part = { ...triangle, anchor: [x, y] };
      reset([part], [part.id]);
      for (const degrees of [90, -37, -53]) {
        A.rotateSelection(degrees);
        const f = F.selectionFrame(S.selectedItems())!;
        check(close(f.center.x, 30) && close(f.center.y, 30), "rotation ignores the resize grid " + [x, y, degrees]);
      }
    }
    reset(group, group.map(it => it.id));
    A.rotateSelection(-45);
    const groupTurn = F.selectionFrame(S.selectedItems())!;
    check(close(groupTurn.center.x, combined.center.x) && close(groupTurn.center.y, combined.center.y), "the group turns around its shared center");
    check(F.selectionFrame([triangle])!.angle === 0 && !JSON.stringify(rotated).includes("frameAngle"), "frame axes are transient and undo keeps the previous orientation");
  }

  // The node frame uses anchors only, even when the handles reach past its bounds.
  {
    const N = await import("../src/lib/actions/nodes");
    const F = await import("../src/lib/selectionFrame");
    const { resizeBy } = await import("../src/lib/anchor");
    const close = (x: number, y: number) => Math.abs(x - y) < 1e-8;
    const curve = N.fromNodes([
      { x: 0, y: 0, in: { x: -2, y: 0 }, out: { x: 2, y: 0 }, smooth: true },
      { x: 10, y: 0, in: { x: 8, y: 4 } },
      { x: 50, y: 20 },
    ], true);
    const line = { closed: false, pts: [{ x: 10, y: 0 }, { x: 30, y: 40 }] };
    const untouched = sq("other", 100).paths[0];
    const it = { ...sq("nodes", 0), paths: [curve, line, untouched] };
    const keys = ["0:0", "1:0"];
    check(!N.nodeFrame(it, ["0:0"]) && !N.nodeFrame(it, ["0:1", "1:0"]), "single or coincident nodes have no frame");
    const frame = N.nodeFrame(it, keys)!;
    check(frame.center.x === 5 && frame.center.y === 0 && frame.box.minX === 0, "frame spans only selected anchors across paths");
    const controls = F.frameControls(frame, 10);
    check(F.frameHit(frame, 10, { x: -50, y: 0 }) === -1 && F.frameHit(frame, 10, controls.resize[3]) === 3,
      "the horizontal line retains separate node and resize targets");
    const moved = N.transformNodes(it, keys, p => ({ x: p.x + 1, y: p.y + 3 }));
    check(moved.paths[0].nodes![0].in!.x === -1 && moved.paths[1].pts[0].y === 3 && moved.paths[1].pts[1].y === 40,
      "moving across paths carries the handles and leaves other points fixed");
    const turned = N.transformNodes(it, keys, F.rotatePoints(frame.center, 90), 90);
    const a = turned.paths[0].nodes![0];
    check(close(a.x, 5) && close(a.y, -5) && close(a.in!.y, -7) && close(a.out!.y, -3) && a.smooth,
      "rotation uses the frame center and preserves smooth handles");
    check(turned.paths[0].nodes![1].in!.x === 8 && turned.paths[0].nodes![1].y === 0 && turned.paths[2] === untouched &&
      turned.paths[0].closed && !turned.paths[1].closed && curve.nodes![0].x === 0, "no edits to neighbors, unrelated paths, closure or the starting document");
    const after = N.nodeFrame(turned, keys)!;
    check(after.angle === 90 && close(after.center.x, 5) && N.nodeFrame(turned, ["0:0", "0:2"])!.angle === 0 &&
      F.selectionFrame([turned])!.angle === 0, "turning a subset preserves only that selection's axes");
    reset([turned], [turned.id]);
    S.setState({ nodeSel: keys });
    N.nudgeNodes(3, -4);
    const nudged = N.nodeFrame(S.selectedItems()[0] as typeof turned, keys)!;
    check(nudged.angle === 90 && close(nudged.center.x, 8) && close(nudged.center.y, -4),
      "keyboard movement keeps the rotated node frame");
    S.undo();
    check(close(N.nodeFrame(S.selectedItems()[0] as typeof turned, keys)!.center.x, 5), "one undo restores the prior node geometry");
    S.setState({ nodeSel: [] });
    const grab = { x: after.box.maxX, y: after.box.maxY };
    const { sx, sy, ox, oy } = resizeBy(after.box, 4, [0, 0], { x: grab.x - 5, y: grab.y + 2 }, true, grab);
    const scaled = N.transformNodes(turned, keys, F.scalePoints(after.angle, ox, oy, sx, sy));
    check(close(sx, 0.5) && close(sy, 0.5) && close(scaled.paths[1].pts[0].y, 0) && close(scaled.paths[0].nodes![0].out!.y, -4),
      "a rotated horizontal pair shrinks in its own axes without drift");
    const upright = resizeBy({ minX: 3, maxX: 3, minY: 0, maxY: 20 }, 4, [0, 0], { x: 30, y: 10 }, true);
    check(upright.sx === 0.5 && upright.sy === 0.5, "a vertical pair ignores horizontal corner drag distance");
  }

  // tangent circles: every answer touches all three; three equal separate circles have all 8
  {
    const { tangentCircles, touches, circleOf } = await import("../src/lib/tangent");
    const { shapePaths } = await import("../src/lib/geom");
    const three: [any, any, any] = [{ x: 0, y: 0, r: 10 }, { x: 40, y: 0, r: 10 }, { x: 20, y: 30, r: 10 }];
    const sol = tangentCircles(three);
    check(sol.length === 8, `three equal separate circles have 8 tangent circles (got ${sol.length})`);
    check(sol.every((c) => three.every((g) => touches(c, g, 1e-6))), "every tangent circle touches all three");
    const odd: [any, any, any] = [{ x: 3, y: 7, r: 4 }, { x: 31, y: 2, r: 9 }, { x: 18, y: 26, r: 2.5 }];
    const s2 = tangentCircles(odd);
    check(s2.length === 8 && s2.every((c) => odd.every((g) => touches(c, g, 1e-6))), `uneven circles: 8 that all touch (got ${s2.length})`);
    const line: [any, any, any] = [{ x: 0, y: 0, r: 5 }, { x: 20, y: 0, r: 5 }, { x: 40, y: 0, r: 5 }];
    const s3 = tangentCircles(line);
    check(s3.length > 0 && s3.every((c) => line.every((g) => touches(c, g, 1e-6))), `centers in a line still give touching circles (got ${s3.length})`);
    const nested: [any, any, any] = [{ x: 0, y: 0, r: 30 }, { x: 0, y: 0, r: 10 }, { x: 0, y: 20, r: 3 }];
    check(tangentCircles(nested).every((c) => nested.every((g) => touches(c, g, 1e-6))), "nested circles: whatever comes back touches all three");
    const ring = { kind: "vector", id: "c", layerId: "", name: "", paths: shapePaths({ type: "ellipse", x: 10, y: 20, w: 30, h: 30, radius: 0, sides: 0, inner: 0 }) } as any;
    const c = circleOf(ring);
    check(c && Math.abs(c.x - 25) < 0.01 && Math.abs(c.y - 35) < 0.01 && Math.abs(c.r - 15) < 0.05, "an ellipse shape drawn round is a circle");
    const oval = { ...ring, paths: shapePaths({ type: "ellipse", x: 10, y: 20, w: 30, h: 20, radius: 0, sides: 0, inner: 0 }) };
    check(circleOf(oval) === null, "an oval isn't a circle");
    const box = { ...ring, paths: shapePaths({ type: "rect", x: 0, y: 0, w: 20, h: 20, radius: 0, sides: 0, inner: 0 }) };
    check(circleOf(box) === null, "a square isn't a circle");
  }

  // box selection that touches: real outlines, not just the object's box
  {
    const { touchesBox, shapePaths } = await import("../src/lib/geom");
    const ring = { kind: "vector", id: "r", layerId: "", name: "", paths: shapePaths({ type: "ellipse", x: 0, y: 0, w: 40, h: 40, radius: 0, sides: 0, inner: 0 }) } as any;
    check(touchesBox(ring, { minX: 35, minY: 15, maxX: 50, maxY: 25 }), "a box across a circle's edge touches it");
    check(!touchesBox(ring, { minX: 0, minY: 0, maxX: 4, maxY: 4 }), "a box in the empty corner of a circle's bounds doesn't touch it");
    check(!touchesBox(ring, { minX: 15, minY: 15, maxX: 25, maxY: 25 }), "a box inside a line circle doesn't touch it");
    check(touchesBox(ring, { minX: 15, minY: 15, maxX: 25, maxY: 25 }, true), "a box inside a filled circle touches it");
    check(touchesBox(ring, { minX: -10, minY: -10, maxX: 50, maxY: 50 }), "a box round the whole circle touches it");
    check(!touchesBox(ring, { minX: 60, minY: 0, maxX: 70, maxY: 10 }), "a box off to the side doesn't");
    const pic = { kind: "image", id: "i", layerId: "", name: "", x: 0, y: 0, w: 20, h: 10, rotation: 45 } as any;
    check(touchesBox(pic, { minX: 9, minY: 4, maxX: 11, maxY: 6 }), "a box in the middle of a rotated picture touches it");
    check(!touchesBox(pic, { minX: -0.6, minY: -5.6, maxX: 0.4, maxY: -4.6 }), "a box in a rotated picture's empty corner doesn't");
  }

  // Customize Shortcuts: key presses read by place, the user's keys over the style's, clashes, kept keys
  {
    const sc = await import("../src/lib/shortcuts");
    const ev = (code: string, m: Partial<KeyboardEvent> = {}) => ({ code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m });
    check(sc.accelFromEvent(ev("KeyK", { metaKey: true, shiftKey: true }), true) === "CmdOrCtrl+Shift+K", "⇧⌘K reads as CmdOrCtrl+Shift+K");
    check(sc.accelFromEvent(ev("KeyE", { altKey: true }), true) === "Alt+E", "⌥E reads as Alt+E (not the accent it types)");
    check(sc.accelFromEvent(ev("ShiftLeft", { shiftKey: true }), true) === null, "a modifier on its own isn't a key");
    check(sc.normAccel("Cmd+Shift+z", true) === "CmdOrCtrl+Shift+Z" && sc.normAccel("Shift+CmdOrCtrl+Z", true) === "CmdOrCtrl+Shift+Z", "keys written either way match");
    check(sc.isMenuKey("CmdOrCtrl+J") && sc.isMenuKey("Alt+J") && sc.isMenuKey("F5") && !sc.isMenuKey("J") && !sc.isMenuKey("Shift+J"), "only ⌘ / Alt / function keys go on the menus");
    check(sc.reservedKey("CmdOrCtrl+C", true) === "Copy" && sc.reservedKey("Left", true) && !sc.reservedKey("CmdOrCtrl+J", true), "Copy and the arrows are kept");
    const items: [string, string, string][] = [["arrange.group", "Group", "CmdOrCtrl+G"], ["arrange.flipH", "Flip Horizontal", ""]];
    const base = sc.effectiveKeys(items, false, {});
    check(base["arrange.group"][0] === "CmdOrCtrl+G" && base["tool.rect"].includes("R") && base["laser.start"].length === 1, "the style's keys: menus, tools and laser");
    const mine = sc.effectiveKeys(items, false, { "arrange.flipH": "H", "tool.pan": "", "arrange.group": "" });
    check(mine["arrange.flipH"][0] === "H" && !mine["tool.pan"].length && !mine["arrange.group"].length, "the user's keys replace the style's, \"\" is none");
    const menuIds = new Set(items.map(([i]) => i));
    check(sc.commandForKey(mine, menuIds, "H", false) === "arrange.flipH", "a single key given to a menu command works on the design");
    check(sc.commandForKey(base, menuIds, "CmdOrCtrl+G", true) === null, "a menu's own key is left to the menu");
    check(sc.commandForKey(base, new Set(), "CmdOrCtrl+G", true) === "arrange.group", "where the menus don't get their keys (Windows), the page runs them");
    const blocked = "Couldn't send to the laser: No route to host (os error 65) (192.168.1.12)";
    check(sc.maybeNoLocalNetwork(blocked, true) && !sc.maybeNoLocalNetwork(blocked, false) && !sc.maybeNoLocalNetwork("Nothing answered (os error 60)", true), "only a Mac's \"No route to host\" points to its Local Network permission");
    const first = sc.oncePerPress();
    check(first("edit.duplicate", "key", 0) && !first("edit.duplicate", "menu", 20), "a press both the page and the menu get counts once");
    check(first("edit.duplicate", "key", 40) && first("edit.duplicate", "menu", 900), "a held key repeats, and the menu works again after it");
    check(sc.commandForKey(base, menuIds, "R", true) === null && sc.commandForKey(base, menuIds, "R", false) === "tool.rect", "single keys only on the design");
    const laser = base["laser.start"][0];
    check(sc.commandForKey(base, menuIds, laser, true) === "laser.start", "a laser key works anywhere");
    check(sc.keyUsers(base, "r", "tool.select").includes("tool.rect"), "a clash names the command that has the key");
    check(!sc.commandList([["app.about", "About PiLight", ""]]).some((c) => c.id === "app.about"), "About PiLight isn't offered a key");
    const names = sc.commandList(items);
    check(names.some((c) => c.id === "laser.frame") && names.some((c) => c.id === "tool.text") && names[0].id === "arrange.group", "every command is listed, menus first");
  }

  {
    // a LightBurn circle saved as a path whose edges lie on 0: LightBurn leaves out a handle's coordinate when it's 0
    // (issue 83: the circle came in with flat sides)
    {
      const { parseLbrn } = await import("../src/lib/lbrn");
      const k = 22.385763, K = 77.614237;
      const round = (shape: string) => {
        const it = parseLbrn(`<?xml version="1.0"?><LightBurnProject><Shape Type="Path" CutIndex="0" VertID="0" PrimID="0"><XForm>1 0 0 1 10 10</XForm>${shape}</Shape></LightBurnProject>`).items[0];
        if (it?.kind !== "vector") return 99;
        return Math.max(...it.paths.flatMap((pa) => pa.pts.map((q) => Math.abs(Math.hypot(q.x - 60, q.y + 60) - 50))));
      };
      const now = round(`<VertList>V0 50c0y${K}c1y${k}V50 100c0x${K}c0y100c1x${k}c1y100V100 50c0x100c0y${k}c1x100c1y${K}V50 0c0x${k}c1x${K}</VertList><PrimList>B0 1B1 2B2 3B3 0</PrimList>`);
      const old = round(`<V vx="0" vy="50" c0y="${K}" c1y="${k}"/><V vx="50" vy="100" c0x="${K}" c0y="100" c1x="${k}" c1y="100"/><V vx="100" vy="50" c0x="100" c0y="${k}" c1x="100" c1y="${K}"/><V vx="50" vy="0" c0x="${k}" c1x="${K}"/><P T="B" p0="0" p1="1"/><P T="B" p0="1" p1="2"/><P T="B" p0="2" p1="3"/><P T="B" p0="3" p1="0"/>`);
      check(now < 0.05 && old < 0.05, `a LightBurn circle touching 0 stays round, .lbrn2 and .lbrn (${now.toFixed(3)}, ${old.toFixed(3)} mm off)`);
      const flat = parseLbrn(`<LightBurnProject><Shape Type="Path" CutIndex="0"><VertList>V0 0c0x1c1x1V9 0c0x1c1x1V9 9c0x1c1x1</VertList><PrimList>L0 1L1 2L2 0</PrimList></Shape></LightBurnProject>`).items[0];
      check(flat?.kind === "vector" && flat.paths[0].nodes!.every((n) => !n.in && !n.out), "corners LightBurn marks as having no handles get none");
    }
    // LightBurn barcodes come in as barcodes PiLight can make again (Zint's type numbers), the rest are skipped with a note
    const { parseLbrn } = await import("../src/lib/lbrn");
    const p = parseLbrn(`<?xml version="1.0"?><LightBurnProject AppVersion="1.7" FormatVersion="1">
<Shape Type="BarCode" CutIndex="0" W="18" H="18" Content="https://example.com/" BarCodeType="58" Option_1="4"><XForm>0.5 0 0 0.5 60 150</XForm></Shape>
<Shape Type="BarCode" CutIndex="1" W="40" H="15" Content="9638507" BarCodeType="13"><XForm>1 0 0 1 20 20</XForm></Shape>
<Shape Type="BarCode" CutIndex="1" W="40" H="15" Content="SN-1" BarCodeType="71"><XForm>1 0 0 1 20 20</XForm></Shape>
<Shape Type="BarCode" CutIndex="1" W="40" H="15" Content="x" BarCodeType="92"><XForm>1 0 0 1 20 20</XForm></Shape>
</LightBurnProject>`);
    const bars = p.items.filter((i) => i.kind === "barcode") as Extract<(typeof p.items)[number], { kind: "barcode" }>[];
    check(bars.map((b) => b.barKind).join() === "qr,ean8,datamatrix", "LightBurn QR, EAN (8 digits) and Data Matrix read as barcodes");
    check(bars[0].ec === "H" && Math.abs(bars[0].w - 9) < 1e-9 && bars[0].cx === 60, "QR error correction, size and place from the file");
    check(p.warnings.some((w) => w.includes("barcode of a kind LaserDog doesn't make")), "an Aztec code is skipped with a note");
  }

  // the open laser tab and the ruler numbers can be read on every theme's surround
  {
    const { BUILTIN_THEMES, contrast, onCanvas } = await import("../src/lib/themes");
    const solid = (c: string) => c.replace(/^rgba\((\d+), (\d+), (\d+).*/, "rgb($1, $2, $3)");
    const low = BUILTIN_THEMES.filter((t) => {
      const o = onCanvas(t.colors), bg = t.colors["canvas-bg"];
      return (contrast(o["on-canvas"], bg) ?? 0) < 4.5 || (contrast(solid(o["on-canvas-muted"]), bg) ?? 0) < 3;
    });
    check(!low.length, `tab and ruler text readable in every theme ${low.map((t) => t.id).join()}`);
    const denim = BUILTIN_THEMES.find((t) => t.id === "denim-apron")!;
    check(onCanvas(denim.colors)["on-canvas"] === "#ffffff", "Denim Apron's open tab has white text on its blue");
  }

  // the library tells cuts from other lines
  {
    const { DEFAULT_SETTINGS, importLightBurn, libraryType, libraryTypePatch, normalizeEntry, settingsToApply, typeAndName } = await import("../src/lib/library");
    const of = (name: string | undefined, mode = "line", more = {}) => normalizeEntry({ name, settings: { ...DEFAULT_SETTINGS, mode } as any, ...more } as any) as any;
    const label = (...a: Parameters<typeof of>) => typeAndName(of(...a));
    check(label("Cut") === "Cut" && label("Cut (10 W)") === "Cut · 10 W" && label("Cut; Mind the heat") === "Cut · Mind the heat", "settings named Cut become cuts, without the word twice");
    check(label("Kiss cut") === "Cut · Kiss cut" && label("Thin Sheet") === "Line · Thin Sheet" && label("") === "Line" && label("Cut-out") === "Line · Cut-out", "other lines stay lines");
    check(label("Cut", "fill") === "Fill · Cut" && of("Cut", "fill").cut === undefined, "only lines are cuts");
    check(label(undefined, "line", { operation: "Cut" }) === "Cut" && label(undefined, "line", { operation: "Score" }) === "Line · Score", "older files' operation read as Cut or Line");
    const kept = normalizeEntry({ ...of("x"), name: "Cut lines" });
    check(libraryType(kept) === "line" && kept.name === "Cut lines", "a setting the user made a Line stays one");
    const c = of("Cut");
    check(JSON.stringify(normalizeEntry(c)) === JSON.stringify(c), "reading a library again changes nothing");
    const line = { ...c, ...libraryTypePatch(c, "line") }, fill = { ...c, ...libraryTypePatch(c, "fill") };
    check(libraryType(line) === "line" && libraryType(fill) === "fill" && libraryTypePatch(fill, "cut").settings.mode === "line", "the type can be changed");
    check(settingsToApply(c.settings).mode === "line", "a cut runs as a line");
    const S = await import("../src/lib/store"), A = await import("../src/lib/libraryActions"), M = await import("../src/lib/layerMode");
    const { differences } = await import("../src/lib/library"), { findLayer, subKey } = await import("../src/lib/subLayers");
    const lay = S.makeLayer(0);
    S.setState({ doc: { ...S.getState().doc, layers: [lay] }, activeLayerId: lay.id });
    const now = (k = lay.id) => findLayer(S.getState().doc.layers, k)!;
    const entry = { ...c, id: "cut1", material: "Ply", thickness: 3, machineId: "", machineName: "", notes: "", tested: false, source: "user", created: "", updated: "" };
    check(M.modeChoice(now()) === "line", "a new layer is a Line");
    S.setState({ library: { version: 1, entries: [entry] } });
    A.applyEntry(lay.id, entry);
    check(M.modeChoice(now()) === "cut" && now().mode === "line" && !differences(now(), entry).length, "a Cut from the library makes the layer a Cut, which runs as a line");
    S.updateLayer(lay.id, M.modePatch("line"));
    check(M.modeChoice(now()) === "line" && differences(now(), entry).join() === "mode", "changing Cut to Line shows as a changed type");
    A.updateEntryFromLayer("cut1", lay.id);
    check(libraryType(S.getState().library.entries[0]) === "line", "Update entry takes the layer's type");
    for (const want of ["cut", "line", "fill"] as const) {
      S.updateLayer(lay.id, M.modePatch(want));
      A.saveLayerAsEntry(lay.id, { material: "Ply", thickness: 3, name: "", notes: "" });
      check(libraryType(S.getState().library.entries.at(-1)!) === want, `a ${want} layer is saved as a ${want} setting`);
    }
    // kerf: saved with cuts only, and a cut saved without one sets 0
    S.updateLayer(lay.id, { ...M.modePatch("cut"), kerfOffset: 0.1 });
    check(differences(now(), entry).join() === "kerfOffset", "a kerf the setting doesn't have shows as changed");
    A.saveLayerAsEntry(lay.id, { material: "Ply", thickness: 3, name: "", notes: "" });
    const withKerf = S.getState().library.entries.at(-1)!;
    A.applyEntry(lay.id, entry);
    check(now().kerfOffset === 0 && !differences(now(), entry).length, "a Cut without a kerf sets it to 0");
    A.applyEntry(lay.id, withKerf);
    check(withKerf.settings.kerfOffset === 0.1 && now().kerfOffset === 0.1, "a Cut brings its kerf");
    S.updateLayer(lay.id, M.modePatch("line"));
    A.saveLayerAsEntry(lay.id, { material: "Ply", thickness: 3, name: "", notes: "" });
    check(S.getState().library.entries.at(-1)!.settings.kerfOffset === 0, "a Line is saved without a kerf");
    // the Box Maker's layer
    let box = S.cutLayerFor(0.15, "Box");
    check(box.id === lay.id && box.layers.length === 1 && M.modeChoice(box.layers[0]) === "cut" && box.layers[0].kerfOffset === 0.15, "a box goes on the current layer while it's empty");
    const before = S.getState().doc;
    S.setState({ doc: { ...before, items: [{ kind: "vector", id: "v", layerId: lay.id, name: "v", paths: [] }] } });
    box = S.cutLayerFor(0.15, "Box");
    check(box.layers.length === 2 && box.id !== lay.id && box.layers[0] === before.layers[0] && box.layers[1].kerfOffset === 0.15 && box.layers[1].speed === now().speed, "a layer in use keeps its kerf: the box gets its own");
    S.setState({ doc: before });
    S.updateLayer(lay.id, M.modePatch("cut"));
    S.addSubLayer(lay.id);
    const key = subKey(lay.id, S.getState().doc.layers[0].subs![0].id);
    check(M.modeChoice(now(key)) === "line", "a new sub-layer is a Line, under a Cut too");
    A.applyEntry(key, entry);
    check(M.modeChoice(now(key)) === "cut", "a Cut can go on a sub-layer");
    const { subs: _s, ...plain } = JSON.parse(JSON.stringify(now()));
    check(M.modeChoice(plain) === "cut", "a saved project keeps Cut");
    const lb = importLightBurn(`<LightBurnLibrary><Material name="Ply"><Entry Thickness="3" Desc="Cut"><CutSetting type="Cut"><speed Value="10"/></CutSetting></Entry><Entry Thickness="3" Desc="Score"><CutSetting type="Cut"><speed Value="90"/></CutSetting></Entry></Material></LightBurnLibrary>`, null).entries;
    const lk = importLightBurn(`<LightBurnLibrary><Material name="Ply">${[["Cut", "0.05"], ["Cut", "-0.1"], ["Cut", "0"], ["Scan", "0.05"]].map(([k, v]) => `<Entry Thickness="3" Desc="Edge"><CutSetting type="${k}"><kerf Value="${v}"/></CutSetting></Entry>`).join("")}</Material></LightBurnLibrary>`, null).entries;
    check(lk.map((e) => `${libraryType(e)} ${e.settings.kerfOffset}`).join() === "cut 0.05,cut -0.1,line 0,fill 0", "LightBurn library settings bring their kerf offset, as Cut");
    const { parseLbrn } = await import("../src/lib/lbrn");
    const lp = parseLbrn(`<LightBurnProject>${[["Cut", "0.038"], ["Cut", "-0.1"], ["Cut", "0"], ["Scan", "0.05"]].map(([k, v], i) => `<CutSetting type="${k}"><index Value="${i}"/><kerf Value="${v}"/><SubLayer type="Cut" index="1"><kerf Value="0.2"/></SubLayer></CutSetting>`).join("")}</LightBurnProject>`);
    check(lp.layers.map((l) => `${M.modeChoice(l.settings as any)} ${l.settings.kerfOffset ?? 0}`).join() === "cut 0.038,cut -0.1,line 0,fill 0", "LightBurn designs bring their kerf offset, as Cut layers");
    check(lp.layers.every((l) => l.subs[0].cut && l.subs[0].kerfOffset === 0.2), "and so do their sub-layers");
    const lt = importLightBurn(`<LightBurnLibrary><Material name="Gold">${[["Base", "14K Rose", "Scan"], ["Cut", "10-14K Cut", "Cut"], ["Thin Sheet", "Cut", "Cut"], ["Dark", "General", "Scan"]].map(([d, n, k]) => `<Entry Thickness="-1.0000" Desc="${d}" NoThickTitle="${n}"><CutSetting type="${k}"><speed Value="10"/></CutSetting></Entry>`).join("")}</Material></LightBurnLibrary>`, null).entries;
    check(lt.map((e) => typeAndName(e)).join("|") === "Fill · 14K Rose, Base|Cut · 10-14K|Cut · Thin Sheet|Fill · Dark", "LightBurn's titles tell settings apart and say which are cuts");
    check(lb.map((e) => libraryType(e)).join() === "cut,line", "LightBurn settings named Cut come in as cuts");
  }

  // node editing: Add, Delete, Scissors and what can be done to selected nodes
  {
    const N = await import("../src/lib/actions/nodes");
    const B = await import("../src/lib/bezier");
    const base = S.getState().doc;
    const layerId = base.layers[0].id;
    const square = { closed: true, pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }] };
    const circle = B.withNodes(B.ellipseNodes(0, 0, 10, 10), true);
    const line = (...xy: [number, number][]) => ({ closed: false, pts: xy.map(([x, y]) => ({ x, y })) });
    const put = (paths: any[], nodeSel: string[] = []) => S.setState({ doc: { ...base, items: [{ id: "n", kind: "vector", name: "n", layerId, paths } as any] }, selection: ["n"], nodeSel });
    const paths = () => (S.getState().doc.items[0] as any)?.paths as any[];
    const xy = (p: any) => (p.nodes ?? p.pts).map((q: any) => `${+q.x.toFixed(3)},${+q.y.toFixed(3)}`).join(" ");

    {
      put([square, circle], ["0:0"]);
      const original = S.getState().doc;
      const item = original.items[0] as any;
      const preview = (r: number, invert = true) => N.roundedNodePaths(item, ["0:0"], r, invert)!;
      const plain = preview(2, false), cut = preview(2), again = preview(3);
      const midArc = (path: any, i = 0) => B.cubicAt(B.segment(path.nodes, i)!, 0.5);
      const notch = midArc(cut[0]), fillet = midArc(plain[0]);
      check(Math.abs(Math.hypot(notch.x, notch.y) - 2) < 1e-6 && fillet.x < 0.6 && notch.x > 1.4, "Invert: vertex is the center of the cutout, standard keeps its tangent fillet");
      check(xy(cut[0]) === "0,2 2,0 10,0 10,10 0,10" && cut[0].closed && cut[1] === circle, "Invert: keep the other vertices and paths intact");
      check(S.getState().doc === original && again[0].nodes![0].y === 3 && !square.pts[0].x, "Radius: previews always use the original and do not edit the document");
      check(!N.roundedNodePaths(item, ["1:0"], 2, true) && !N.roundedNodePaths(item, [], 2, true), "Radius: skip already smooth joins and empty selections");
      const all = N.roundedNodePaths(item, ["0:0","0:1","0:2","0:3"], 20, true)![0];
      check(all.nodes!.length === 4 && all.nodes!.every((p, i, a) => p.in && p.out && Math.hypot(p.x - a[(i + 1) % a.length].x, p.y - a[(i + 1) % a.length].y) > 0), "Invert: adjacent notches share the available length without duplicate nodes");
      const reverse = N.roundedNodePaths({ ...item, paths: [{ ...square, pts: [...square.pts].reverse() }] }, ["0:3"], 2, true)![0];
      check(Math.abs(Math.hypot(midArc(reverse, 3).x, midArc(reverse, 3).y) - 2) < 1e-6, "Invert: winding does not change the cut");
      const inner = { ...square, pts: square.pts.map((p) => ({ x: 3 + p.x / 3, y: 3 + p.y / 3 })) };
      const hole = N.roundedNodePaths({ ...item, paths: [square, inner] }, ["1:0"], 1, true)![1];
      check(hole.nodes!.length === 7 && midArc(hole, 1).x < 3 && midArc(hole, 1).y < 3, "Invert: the cut around a hole follows the material side");
      const open = line([0, 0], [8, 0], [8, 8]);
      const openResult = N.roundedNodePaths({ ...item, paths: [open] }, ["0:0", "0:1", "0:2"], 2, true)![0];
      check(!openResult.closed && xy(openResult) === "0,0 6,0 8,2 8,8", "Invert: leave open ends alone");
      // The control handles at the neighboring anchors also make these segments cubic.
      const curved = B.withNodes([
        { x: 0, y: 0, out: { x: 4, y: 2 }, smooth: true },
        { x: 10, y: 0 },
        { x: 10, y: 10, in: { x: 8, y: 6 }, smooth: true },
      ], false);
      const filletPath = (path: typeof curved, keys = ["0:1"], invert = false, r = 2) =>
        N.roundedNodePaths({ ...item, paths: [path] }, keys, r, invert)?.[0];
      const result = filletPath(curved)!;
      const anchors = result.nodes!;
      const dist = (a: any, b: any) => Math.hypot(a.x - b.x, a.y - b.y);
      check(anchors.length >= 4 && !result.closed && !curved.nodes![1].out, "Radius: preview between two curves preserves input");
      const tangent = (p: any) => {
        const a = p.in, b = p.out;
        return a && b && Math.abs((p.x-a.x)*(b.y-p.y)-(p.y-a.y)*(b.x-p.x)) < 1e-5 &&
          (p.x-a.x)*(b.x-p.x)+(p.y-a.y)*(b.y-p.y) > 0;
      };
      check(tangent(anchors[1]) && tangent(anchors[anchors.length - 2]), "Radius: both arc ends tangent to the trimmed cubics");
      const u = anchors[0].out!.x / 4;
      for (const t of [0.2, 0.6, 1]) {
        check(dist(B.cubicAt(B.segment(anchors, 0)!, t), B.cubicAt(B.segment(curved.nodes!, 0)!, t * u)) < 1e-6,
          "Radius: retained cubic stays on the original curve");
      }
      const inverted = filletPath(curved, ["0:1"], true)!.nodes!;
      check([inverted[1], inverted[inverted.length - 2]].every(p => Math.abs(dist(p, curved.nodes![1]) - 2) < 1e-6),
        "Invert: both curves are trimmed on the circle centered at the node");
      const mixed = B.withNodes([{ x: 0, y: 0 }, { x: 10, y: 0, out: { x: 10, y: 4 } }, { x: 13, y: 10 }], false);
      const mixedResult = filletPath(mixed)!.nodes!;
      check(mixedResult[1].y === 0 && tangent(mixedResult[mixedResult.length - 2]), "Radius: a line meets a curved segment");
      const shared = B.withNodes([{x:0,y:0},{x:10,y:0,out:{x:11,y:3}},{x:10,y:10,in:{x:11,y:7}},{x:0,y:10}], true);
      for (const invert of [true, false]) {
        const trimmed = filletPath(shared, ["0:1","0:2"], invert)!;
        check(trimmed.closed && trimmed.pts.every(p => Number.isFinite(p.x + p.y)) &&
          trimmed.nodes!.some(p => p.x > 10 && p.y < 5) && trimmed.nodes!.some(p => p.x > 10 && p.y > 5),
          "Radius: adjacent corners trim both ends of a shared Bézier");
      }
      const limited = filletPath(shared, ["0:1", "0:2"], true, 500)!.nodes!;
      check(limited.filter(p => Math.abs(p.x - 10.75) < 1e-7 && Math.abs(p.y - 5) < 1e-7).length === 1,
        "Invert: oversized notches meet once at the shared curve midpoint");
      const tiny = B.withNodes([{ x: 0, y: 0 }, { x: 0.02, y: 0, out: { x: 0.02, y: 0.002 } }, { x: 0.021, y: 0.005 }], false);
      check(!filletPath(tiny, ["0:1"], true, 1), "Radius: leave a curve shorter than the minimum notch radius intact");
      N.roundSelectedNodes(2, true);
      check(xy(paths()[0]) === xy(cut[0]), "Radius: Apply matches the last preview");
      S.undo();
      check(xy(paths()[0]) === xy(square), "Radius: a single undo restores the original");
    }

    put([square]); N.insertNodeAt(0, 3, 0.5);
    check(xy(paths()[0]) === "0,0 10,0 10,10 0,10 0,5" && paths()[0].closed, "Add: a node on the closing side of a closed shape");
    put([circle]); N.insertNodeAt(0, 0, 0.5);
    check(paths()[0].nodes.length === 5 && paths()[0].pts.every((q: any) => Math.abs(Math.hypot(q.x, q.y) - 10) < 0.03), "Add: a circle keeps its shape");
    put([square]); N.deleteNodeAt("0:1");
    check(xy(paths()[0]) === "0,0 10,10 0,10" && paths()[0].closed, "Delete: one node, and the shape stays closed");

    put([square]); N.cutSegmentAt(0, 1);
    check(paths().length === 1 && !paths()[0].closed && xy(paths()[0]) === "10,10 0,10 0,0 10,0", "Scissors: a closed shape opens where it was cut");
    put([square]); N.cutSegmentAt(0, 3);
    check(xy(paths()[0]) === "0,0 10,0 10,10 0,10" && !paths()[0].closed, "Scissors: the closing side too");
    N.cutSegmentAt(0, 1);
    check(paths().map(xy).join(" | ") === "0,0 10,0 | 10,10 0,10", "Scissors: an open line comes apart in two");
    N.cutSegmentAt(0, 0);
    check(paths().map(xy).join() === "10,10 0,10", "Scissors: one of two lines goes");
    N.cutSegmentAt(0, 0);
    check(S.getState().doc.items.length === 0, "Scissors: the last line takes the shape with it");
    S.undo();
    check(paths().length === 1, "and Undo brings it back");
    put([circle]); N.cutSegmentAt(0, 0);
    check(paths()[0].nodes.length === 4 && !paths()[0].nodes[0].in && !paths()[0].nodes[3].out && paths()[0].pts.every((q: any) => Math.abs(Math.hypot(q.x, q.y) - 10) < 0.03), "Scissors: what's left of a circle is still round");
    put([square], ["0:0", "0:1", "0:2"]); N.deleteSegments();
    check(paths().map(xy).join("|") === "10,10 0,10 0,0", "Delete segment: every one between selected nodes, and no node left on its own");
    put([square], ["0:0", "0:2"]); N.deleteSegments();
    check(paths()[0].closed, "Delete segment: nodes that aren't neighbors leave it alone");

    put([line([0, 0], [10, 0]), line([20, 2], [30, 0])], ["0:1", "1:0"]); N.joinEnds("node");
    check(paths().map(xy).join("|") === "0,0 15,1 30,0", "Join: two ends become one node halfway");
    put([line([10, 0], [0, 0]), line([30, 0], [20, 2])], ["0:0", "1:1"]); N.joinEnds();
    check(paths().map(xy).join("|") === "0,0 10,0 20,2 30,0", "Join with a line: whichever way the lines run");
    put([line([0, 0], [10, 0], [10, 10], [0, 2])], ["0:0", "0:3"]); N.joinEnds("node");
    check(paths()[0].closed && paths()[0].pts.length === 3 && xy(paths()[0]).includes("0,1"), "Join: a line's own two ends close it");
    put([line([0, 0], [10, 0], [10, 10])], ["0:0", "0:2"]); N.joinEnds();
    check(paths()[0].closed && xy(paths()[0]) === "0,0 10,0 10,10", "Join with a line: a line's own two ends");
    put([line([0, 0], [10, 0])], ["0:0", "0:1"]); N.joinEnds();
    check(!paths()[0].closed, "a single straight line can't be closed");

    put([square], ["0:0", "0:1"]); N.setSegmentKind("curve");
    check(paths()[0].nodes[0].out && paths()[0].nodes[1].in && !paths()[0].nodes[1].out && paths()[0].pts.every((q: any) => q.y >= -1e-9), "Make curved: handles on that side only, the shape unchanged");
    N.setSegmentKind("line");
    check(!paths()[0].nodes, "Make straight: back to a plain outline");
    put([square], ["0:0"]); N.setNodeKind("symmetric");
    const n0 = paths()[0].nodes[0], len = (h: any) => Math.hypot(h.x - n0.x, h.y - n0.y);
    check(n0.sym && Math.abs(len(n0.in) - len(n0.out)) < 1e-9, "Symmetric: both handles the same length");
    const mv = B.moveHandle(n0, "out", { x: 6, y: 0 }, false);
    check(Math.abs(mv.in!.x + 6) < 1e-9 && Math.abs(mv.in!.y) < 1e-9, "and they stay so when one is dragged");
    N.setNodeKind("smooth");
    check(!paths()[0].nodes[0].sym, "Smooth undoes Symmetric");

    for (const t of [0.3, 0.5, 0.7]) {
      const was = B.cubicAt(B.segment(B.ellipseNodes(0, 0, 10, 10), 1)!, t);
      const now = B.cubicAt(B.segment(B.bendSegment(B.ellipseNodes(0, 0, 10, 10), 1, t, { x: 2, y: -3 }), 1)!, t);
      check(Math.hypot(now.x - was.x - 2, now.y - was.y + 3) < 1e-9, `dragging a line keeps it under the mouse (${t})`);
    }
    check(B.bendSegment([{ x: 0, y: 0 }, { x: 9, y: 0 }], 0, 0.5, { x: 0, y: 3 })[0].out!.y > 0, "dragging a straight line bends it");
    S.setState({ doc: base, selection: [], nodeSel: [] });
  }

  // the eraser: what came apart is an object of its own (the cutting itself is tested in crates/core/tests/erase.rs)
  {
    const { api } = await import("../src/lib/api");
    const { eraseAlong } = await import("../src/lib/actions/erase");
    const base = S.getState().doc;
    const layerId = base.layers[0].id;
    const sq = (x: number) => ({ closed: true, pts: [{ x, y: 0 }, { x: x + 10, y: 0 }, { x: x + 10, y: 10 }, { x, y: 10 }] });
    const item = (id: string, x: number) => ({ id, kind: "vector", name: id, layerId, paths: [sq(x)], shape: { type: "rect" } }) as any;
    S.setState({ doc: { ...base, items: [item("a", 0), item("b", 20), item("gone", 40), item("far", 500)] }, selection: ["a", "b", "gone"], nodeSel: [] });
    let asked = 0;
    const real = api.eraseShapes;
    api.eraseShapes = async (items) => { asked = items.length; return [{ rest: [], pieces: [[sq(0)], [sq(5)]] }, { rest: [sq(20)], pieces: [] }, { rest: [], pieces: [] }]; };
    await eraseAlong([{ x: -5, y: 5 }, { x: 60, y: 5 }], 2);
    api.eraseShapes = real;
    const now = S.getState().doc.items as any[];
    check(asked === 3, "Eraser: only what's near the swipe is worked on");
    check(now.length === 4 && new Set(now.map((i) => i.id)).size === 4 && now[0].id === "a" && now[0].paths.length === 1 && now[1].paths.length === 1, "Eraser: each piece is an object of its own");
    check(!now[0].shape && !now[2].shape && now[3].shape, "Eraser: what it cut is no longer a rectangle with settings; the rest is untouched");
    check(S.getState().selection.join() === "b", "Eraser: the pieces aren't left selected together");
    S.undo();
    check(S.getState().doc.items.map((i) => i.id).join() === "a,b,gone,far", "Eraser: one Undo takes back the swipe");
    S.setState({ doc: base, selection: [], nodeSel: [] });
  }

  // freehand pen: what was drawn → a steadied outline
  {
    const { strokePath } = await import("../src/lib/freehand");
    const px = 0.2; // mm per screen pixel
    const snap = (x: number, y: number) => ({ x: Math.round(x / px) * px, y: Math.round(y / px) * px });
    const arc = (turn: number) => Array.from({ length: 400 }, (_, i) => snap(50 + 30 * Math.cos((i / 399) * turn), 50 + 30 * Math.sin((i / 399) * turn)));
    const open = strokePath(arc(Math.PI), px)!;
    const ink = arc(Math.PI);
    check(!open.closed && open.pts[0].x === ink[0].x && open.pts.at(-1)!.x === ink.at(-1)!.x && open.pts.at(-1)!.y === ink.at(-1)!.y, "Freehand: a stroke starts and ends exactly where it was drawn");
    check(open.pts.every((q) => Math.abs(Math.hypot(q.x - 50, q.y - 50) - 30) < px), "Freehand: steadied, it stays within a pixel of the hand");
    const shut = strokePath(arc(2 * Math.PI - 0.03), px)!;
    check(shut.closed && shut.pts.every((q) => Math.abs(Math.hypot(q.x - 50, q.y - 50) - 30) < px), "Freehand: ending where it started closes the shape");
    check(!strokePath([], px) && !strokePath([{ x: 1, y: 1 }], px) && !strokePath([{ x: 1, y: 1 }, { x: 1.2, y: 1 }, { x: 1, y: 1 }], px), "Freehand: a click draws nothing");
    check(strokePath([{ x: 0, y: 0 }, { x: 40, y: 0 }], px)!.pts.length === 2, "Freehand: a quick flick is a line");
    // merging: with its own start, and with the ends of other open lines
    const { attach, attachDrawn, freeEnds, mergesWith, pullTo } = await import("../src/lib/freehand");
    const wide = arc(2 * Math.PI - 0.08); // let go 12 pixels short
    const w = strokePath(wide, px)!;
    check(mergesWith(wide, [], px).stop === "own" && w.closed && w.pts.every((q) => Math.abs(Math.hypot(q.x - 50, q.y - 50) - 30) < 2 * px), "Freehand: letting go near the start closes the shape");
    check(mergesWith(arc(2 * Math.PI - 0.15), [], px).stop === null, "Freehand: further off it stays open");
    const it = (id: string, ...paths: any[]) => ({ id, kind: "vector", name: id, layerId: "L", paths }) as any;
    const u = { closed: false, pts: [{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 50, y: 50 }, { x: 50, y: 0 }] };
    const other = { closed: false, pts: [{ x: 100, y: 0 }, { x: 150, y: 0 }] };
    const items = [it("u", u), it("other", other), it("shut", { closed: true, pts: u.pts })];
    const ends = freeEnds(items, "L");
    check(ends.length === 4 && freeEnds(items, "M").length === 0, "Freehand: only open lines on its layer have ends to merge with");
    const run = (from: [number, number], to: [number, number]) => {
      const drawn = Array.from({ length: 60 }, (_, i) => snap(from[0] + ((to[0] - from[0]) * i) / 59, from[1] + ((to[1] - from[1]) * i) / 59));
      const m = mergesWith(drawn, ends, px);
      const p = strokePath(pullTo(drawn, m.start, m.stop as any, px), px, false)!;
      return { m, p, r: attach(items, p, m.start, m.stop as any) };
    };
    const a = run([1, 1], [49, -1]);
    const up = a.r!.items.find((i) => i.id === "u") as any;
    check(a.r!.items.length === 3 && up.paths.length === 1 && up.paths[0].closed && new Set(up.paths[0].pts.map((q: any) => `${q.x},${q.y}`)).size === up.paths[0].pts.length && u.pts.every((c) => up.paths[0].pts.some((q: any) => q.x === c.x && q.y === c.y)), "Freehand: from one end of a line to its other end closes the shape");
    const b = run([51, 1], [99, 1]);
    const one = b.r!.items.find((i) => i.id === "u") as any;
    check(b.r!.items.length === 2 && !one.paths[0].closed && one.paths[0].pts[0].x === 0 && one.paths[0].pts.at(-1).x === 150, "Freehand: between two lines makes them one");
    const c = run([75, 40], [101, 1]);
    const far = c.r!.items.find((i) => i.id === "other") as any;
    check(!c.m.start && c.r!.id === "other" && far.paths[0].pts[0].x === 75 && far.paths[0].pts.at(-1).x === 150, "Freehand: ending on a line makes the stroke part of it");
    check(run([10, 20], [40, 20]).r === null, "Freehand: away from any end it's on its own");
    // the line and curve tools: right on an end, not just near one
    const line = (...pts: [number, number][]) => ({ closed: false, pts: pts.map(([x, y]) => ({ x, y })) });
    const got = (r: any, id: string) => r?.items.find((i: any) => i.id === id)?.paths[0];
    const side = attachDrawn(items, line([50, 0], [0, 0]), ends);
    check(side!.items.length === 3 && got(side, "u").closed && got(side, "u").pts.length === 4, "Line: the missing side closes the shape, with no doubled nodes");
    const round = attachDrawn(items, line([0, 0], [25, -20], [50, 0]), ends);
    check(got(round, "u").closed && got(round, "u").pts.length === 5, "Line: so does one with a point on the way");
    const on = attachDrawn(items, line([50, 0], [70, 20]), ends);
    check(on!.items.length === 3 && !got(on, "u").closed && got(on, "u").pts.length === 5 && got(on, "u").pts.at(-1).x === 70, "Line: from an end carries that line on");
    const into = attachDrawn(items, line([70, 20], [100, 0]), ends);
    check(into!.id === "other" && got(into, "other").pts.length === 3, "Line: ending on an end does too");
    const both = attachDrawn(items, line([50, 0], [100, 0]), ends);
    check(both!.items.length === 2 && got(both, "u").pts.length === 6, "Line: between two lines makes them one");
    check(attachDrawn(items, line([49, 0], [0, 1]), ends) === null && attachDrawn(items, { ...line([50, 0], [60, 9], [0, 0]), closed: true }, ends) === null, "Line: only near an end, or a closed shape, stays on its own");
    const back2 = attachDrawn(items, line([100, 0], [150, 0]), ends);
    check(!got(back2, "other").closed, "Line: back over a single line isn't a shape");
    const bow = attachDrawn(items, { closed: false, pts: line([50, 0], [25, -9], [0, 0]).pts, nodes: [{ x: 50, y: 0, out: { x: 40, y: -12 } }, { x: 0, y: 0, in: { x: 10, y: -12 } }] } as any, ends);
    check(got(bow, "u").closed && got(bow, "u").nodes.length === 4 && got(bow, "u").nodes.some((n: any) => n.in || n.out), "Curve: closes it with its curve kept");
  }

  // one corner's radius, dragged in
  {
    const { cornersOf, handleOf, radiusAt, roundCorner } = await import("../src/lib/corners");
    const { shapePaths, scaleAbout, rotateAbout, distSeg } = await import("../src/lib/geom");
    const { filletNodes } = await import("../src/lib/bezier");
    const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) < tol;
    const make = (shape: any) => ({ id: "c", kind: "vector", name: "c", layerId: "L", shape, paths: shapePaths(shape) }) as any;
    const spec = { type: "rect", x: 0, y: 0, w: 100, h: 60, radius: 0, sides: 0, inner: 0 };
    // every point of the arc is as far from its center
    const trueArc = (it: any, cx: number, cy: number, r: number) => {
      const on = it.paths[0].pts.filter((q: any) => q.x <= cx + 1e-6 && q.y <= cy + 1e-6);
      return on.length > 4 && on.every((q: any) => near(Math.hypot(q.x - cx, q.y - cy), r, 0.02));
    };
    const rect = make(spec), cs = cornersOf(rect);
    check(cs.length === 4 && cs.every((c) => c.r === 0 && near(c.max, 60)), "Corner: a rectangle has four, each with room for its shorter side");
    const one = roundCorner(rect, cs[0], 20);
    check(one.paths[0].nodes!.length === 5 && trueArc(one, 20, 20, 20), "Corner: only the one dragged becomes a true arc");
    check(near(cornersOf(one)[0].r, 20) && near(cornersOf(one)[1].max, 60) && near(cornersOf(one)[3].max, 40), "Corner: its neighbors get the room it leaves");
    check(trueArc(scaleAbout(one, 0, 0, 2, 1), 20, 20, 20), "Corner: resizing the shape keeps the arc round");
    check(roundCorner(one, cornersOf(one)[0], 0).paths[0].pts.length === 4, "Corner: dragged back it's sharp again");
    check(roundCorner(rect, cs[0], 500).paths[0].pts.every((q) => q.x > -1e-6 && q.y > -1e-6 && q.x < 100 + 1e-6 && q.y < 60 + 1e-6), "Corner: the radius stops at what fits");
    // no settings left (turned): the arc is found in the outline and can still be changed
    const turned = rotateAbout(one, 50, 30, 30) as any;
    const tc = cornersOf(turned), arc = tc.find((c) => c.r > 1)!;
    check(!turned.shape && tc.length === 4 && near(arc.r, 20, 0.01), "Corner: a turned shape's rounded corner is still known");
    const sharp = roundCorner(turned, arc, 0);
    const back = rotateAbout(sharp, 50, 30, -30) as any;
    check(back.paths[0].pts.length === 4 && back.paths[0].pts.some((q: any) => near(q.x, 0, 0.01) && near(q.y, 0, 0.01)), "Corner: and can be made sharp again");
    let plain = { ...rect, shape: undefined } as any;
    for (let k = 0; k < 4; k++) plain = roundCorner(plain, cornersOf(plain).find((c) => c.r === 0)!, 10);
    check(cornersOf(plain).length === 4 && cornersOf(plain).every((c) => near(c.r, 10, 0.01)), "Corner: every corner of a plain outline, one after the other");
    for (const c of cornersOf(plain)) { const again = roundCorner(plain, c, 15); check(cornersOf(again).length === 4 && cornersOf(again).filter((x) => near(x.r, 15, 0.01)).length === 1, `Corner: changing the one at ${c.at.x}, ${c.at.y} leaves the rest`); }
    const open = { id: "o", kind: "vector", name: "o", layerId: "L", paths: [{ closed: false, pts: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }] }] } as any;
    const bent = roundCorner(open, cornersOf(open)[0], 10);
    check(cornersOf(open).length === 1 && bent.paths[0].nodes!.length === 4 && !bent.paths[0].closed && bent.paths[0].pts.at(-1)!.y === 50, "Corner: an open line's bend rounds, its ends stay");
    check(cornersOf(make({ ...spec, type: "ellipse" })).length === 0 && cornersOf({ ...open, paths: [{ closed: true, pts: Array.from({ length: 90 }, (_, i) => ({ x: Math.cos((i * Math.PI) / 45), y: Math.sin((i * Math.PI) / 45) })) }] }).length === 0, "Corner: circles have none");
    const c0 = cs[0];
    check([0, 3, 25].every((r) => near(radiusAt(c0, handleOf(c0, 4, r), 4), r)), "Corner: the handle stays under the mouse");
    // on a hexagon's wide corner too, the handle keeps its distance from the curve
    const hex = make({ ...spec, type: "polygon", w: 60, h: 60, sides: 6 }), h0 = cornersOf(hex)[0], round = roundCorner(hex, h0, 20);
    const dot = handleOf(h0, 4, 20), line = round.paths[0].pts, gap = Math.min(...line.map((q: any, i: number) => distSeg(dot, q, line[(i + 1) % line.length])));
    check(Math.abs(gap - 4) < 0.05, "Corner: the handle moves only as far as the curve");
    // one radius for all still comes out as before
    const tri = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 0, y: 10 }];
    check(filletNodes(tri, 50).length === 6 && near(filletNodes(tri, 50)[1].x, 5), "Corner: one radius for all still stops at half of each line");
  }

  // editing inside a group (the user, 2026-12-18): g1 holds a, b and the group g2 (c, d); e is outside, f in g3
  {
    const g2 = { groupId: "g1", innerGroups: ["g2"] }, g1 = { groupId: "g1" };
    const fresh = (selection: string[] = []) => { setState({ inGroup: null }); reset([sq("a", 0, "L1", g1), sq("b", 10, "L1", g1), sq("c", 20, "L1", g2), sq("d", 30, "L1", g2), sq("e", 40), sq("f", 50, "L1", { groupId: "g3" }), sq("h", 60, "L1", { groupId: "g3" })], selection); };
    const it = (id: string) => getState().doc.items.find((i) => i.id === id)!;
    const path = (id: string) => G.groupPath(it(id)).join(">");
    const now = () => `${getState().inGroup}:${getState().selection.join()}`;
    fresh(["a", "b", "c", "d"]);
    check(A.selectedGroup() === "g1", "Enter Group: one group selected");
    A.enterGroup();
    check(now() === "g1:", "Enter Group: nothing selected in it yet");
    check(A.withGroups(["a"]).join() === "a" && A.withGroups(["c"]).join() === "c,d", "in a group: a part is picked alone, a group in it whole");
    setState({ selection: ["c", "d"] });
    A.enterGroup();
    check(now() === "g2:", "a group in the group is entered too");
    setState({ selection: ["c"] });
    A.deleteSelection();
    check(!ids().includes("c") && now() === "g2:", "in a group: one part is deleted alone");
    setState({ selection: ["d"] });
    A.duplicateSelection();
    const dup = getState().selection[0];
    check(dup !== "d" && path(dup) === "g1>g2", "in a group: a copy goes into it");
    A.exitGroup();
    check(now() === `g1:d,${dup}`, "Exit Group: one level up, with the group selected");
    A.exitGroup();
    check(now() === `null:a,b,d,${dup}`, "Exit Group: and out, with the group selected");
    // clicking outside
    fresh(); A.enterGroup("g1"); A.enterGroup("g2", "c");
    check(now() === "g2:c", "double-click: the part clicked is selected");
    setState({ selection: ["a"] });
    check(now() === "g1:a", "a click on the outer group's part goes up to it");
    setState({ selection: ["e"] });
    check(now() === "null:e", "a click outside leaves the group");
    // paste, group and ungroup inside
    setState({ selection: ["f", "h"] }); A.copySelection();
    A.enterGroup("g1"); A.pasteClipboard();
    const [p1, p2] = getState().selection;
    check(path(p1) === path(p2) && /^g1>(?!g3)/.test(path(p1)), "in a group: a pasted group goes in as a group of its own");
    A.ungroupSelection();
    check(path(p1) === "g1" && path("a") === "g1", "in a group: Ungroup takes off the inner group only");
    setState({ selection: ["a", "b"] }); A.groupSelection();
    check(/^g1>./.test(path("a")) && path("a") === path("b") && path("c") === "g1>g2", "in a group: Group makes a group inside it");
    S.undo();
    check(path("a") === "g1" && getState().inGroup === "g1", "undo stays in the group");
    // edits that replace objects stay in the group
    setState({ selection: ["a", "b"] });
    await A.booleanSelection("union");
    check(getState().selection.length === 1 && path(getState().selection[0]) === "g1" && getState().inGroup === "g1", "in a group: a weld's result stays in it");
    fresh(); A.enterGroup("g1"); setState({ selection: ["a"] });
    A.commitCopies(A.gridCopies([it("a")], 3, 1, 1, 0), "all", [it("a")]);
    check(getState().selection.every((id) => /^g1>auto[^>]*$/.test(path(id))), "in a group: an array goes into it, in one group");
    fresh(); A.enterGroup("g1");
    await C.nestSelection({ style: "any", margin: 2, group: true, into: "area", pieceW: 100, pieceH: 100 });
    check(x("e") === 40 && x("a") !== 0 && /^g1>auto[^>]*$/.test(path("a")) && /^g1>auto[^>]*>g2$/.test(path("c")), "in a group: nesting packs its parts only, and keeps them in it");
    // the group goes away
    fresh(); A.enterGroup("g1"); A.enterGroup("g2"); setState({ selection: ["c", "d"] }); A.deleteSelection();
    check(getState().inGroup === "g1", "an emptied group is left for the one round it");
    A.enterGroup("g1"); S.switchPage("none"); S.addPage("Other", { layers, items: [] });
    check(getState().inGroup === null, "another page: not in a group");
    setState({ inGroup: null });
    // a picture's own box shows only when it's picked on its own, not as part of a group (the user, 2026-12-23)
    const gi = (id: string, groupId?: string, innerGroups?: string[]) => ({ ...sq(id, 0), groupId, innerGroups } as any);
    const some = [gi("a", "g"), gi("b", "g"), gi("c"), gi("d", "alone"), gi("e", "o", ["i"]), gi("f", "o", ["i"]), gi("h", "o")];
    check([...G.groupedIds(some, null)].join() === "a,b,e,f,h" && [...G.groupedIds(some, "o")].join() === "a,b,e,f" && [...G.groupedIds(some, "i")].join() === "a,b", `groupedIds (${[...G.groupedIds(some, "i")]})`);
    // joined inside out again: the order of the groups holds
    check(G.groupPath(G.putIn(G.takeOut({ ...sq("z", 0), groupId: "o", innerGroups: ["i", "m"] } as any, "o"), ["o"])).join() === "o,m,i", "groups keep their order");
  }

  // an imported SVG: an object per element, all in one group (the user, 2026-12-18)
  {
    const { placeSvg } = await import("../src/lib/actions/importing");
    const el = (name: string, at: number) => ({ name, paths: sq("", at).paths });
    setState({ inGroup: null }); reset([]);
    placeSvg("logo.svg", [el("star", 10), el("", 30), el("", 50)]);
    const its = () => getState().doc.items;
    check(its().length === 3 && new Set(its().map((i) => i.groupId)).size === 1 && !!its()[0].groupId && getState().selection.length === 3, "SVG: its elements come in as one group");
    check(its()[0].name === "logo.svg · star" && its()[1].name === "logo.svg" && (its()[1] as any).paths[0].pts[0].x === 30, "SVG: named, and where the file has them");
    A.ungroupSelection();
    check(its().every((i) => !i.groupId), "SVG: one Ungroup frees every element");
    setState({ selection: [its()[1].id] });
    A.moveSelectionToLayer(S.getState().doc.layers[1].id);
    check(its().map((i) => i.layerId === "locked").join() === "false,true,false", "SVG: one element goes to another layer alone");
    reset([]); placeSvg("far.svg", [el("", 1000), el("", 1020)]);
    check((its()[1] as any).paths[0].pts[0].x - (its()[0] as any).paths[0].pts[0].x === 20 && (its()[0] as any).paths[0].pts[0].x === 187.5, "SVG: too far out, it's centered as a whole");
    reset([]); placeSvg("one.svg", [el("x", 10)]);
    check(its().length === 1 && !its()[0].groupId && its()[0].name === "one.svg", "SVG: a single shape needs no group");
  }

  // an import larger than the work area is scaled down to it, proportions kept (the user, 2026-12-23)
  {
    const { placeSvg, placeVector, fitScale } = await import("../src/lib/actions/importing");
    const { workArea } = await import("../src/lib/workArea");
    const { unionBox } = await import("../src/lib/geom");
    const { getPrefs, setPrefs } = await import("../src/lib/prefs");
    const { w: W, h: H } = workArea(getState().machine);
    const box = (w: number, h: number, x = 0) => ({ name: "", paths: [{ closed: true, pts: [{ x, y: 0 }, { x: x + w, y: 0 }, { x: x + w, y: h }, { x, y: h }] }] });
    const at = () => { const b = unionBox(getState().doc.items)!; return [b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY]; };
    const is = (...want: number[]) => at().every((v, i) => Math.abs(v - want[i]) < 1e-6);
    check(fitScale(W, H) === 1 && fitScale(W * 0.9, H) === 1 && fitScale(W * 2, H) === 0.5 && fitScale(W * 2, H * 4) === 0.25 && fitScale(W * 2, 0) === 0.5, "fit: only what's larger than the work area, by the side that needs it most");
    reset([]); let note = placeSvg("big.svg", [box(W * 2, H / 2, 500), box(W, H / 2, 500)]);
    check(is(0, H * 0.375, W, H / 4) && note.includes("50%"), `fit: an SVG, scaled as a whole and centered (${at()} ${note})`);
    reset([]); note = placeSvg("full.svg", [box(W, H)]);
    check(is(0, 0, W, H) && note === "", "fit: one exactly the size of the work area is left alone");
    const part = (w: number, h: number) => ({ label: "", r: { groups: [["", box(w, h).paths, null]], widthMm: w, heightMm: h, warnings: [] } as any });
    reset([]); placeVector("big.dxf", [part(W, H * 4)]);
    check(is(W * 0.375, 0, W / 4, H), `fit: a DXF (${at()})`);
    reset([]); placeVector("two.pdf", [part(W * 2, 10), part(W * 0.2, 10)]);
    check(is(0, H / 2 - 2.5, W * 1.1 + 10, 5), `fit: pages by the same, for the largest (${at()})`);
    setPrefs({ ...getPrefs(), fitImports: false });
    reset([]); note = placeSvg("big.svg", [box(W * 2, 10)]);
    check(is(-W / 2, H / 2 - 5, W * 2, 10) && note === "", "fit: turned off, it keeps its size");
    setPrefs({ ...getPrefs(), fitImports: true });
    check(getPrefs().fitImports, "fit: on again");
  }

  // a drawing's colors get layers of the same colors (the user, 2026-12-22)
  {
    const { placeSvg, placeVector } = await import("../src/lib/actions/importing");
    const { cssHex, shapeColor, MAX_LAYERS } = await import("../src/lib/importColors");
    const { eyeColor, freeLayerColor, LAYER_COLORS, PICKER_COLUMNS } = await import("../src/lib/layerColors");
    const { contrast } = await import("../src/lib/themes");
    const el = (color: string | undefined, at: number) => ({ name: "", paths: sq("", at).paths, color });
    const its = () => getState().doc.items;
    const colors = () => its().map((i) => getState().doc.layers.find((l) => l.id === i.layerId)!.color).join();
    const was = getState().doc.layers, wasActive = getState().activeLayerId;
    const line = (id: string, color: string, over = {}) => S.makeLayer(0, { id, color, speed: 77, ...over });
    const start = (layers: any[], active = layers[0].id) => { reset([]); setState({ inGroup: null, doc: { ...getState().doc, layers, items: [] }, activeLayerId: active }); };
    start([line("a", "#123456")]);
    placeSvg("c.svg", [el("#ff0000", 0), el("#0000ff", 20), el("#FF0000", 40), el("#fe0201", 60)]);
    check(colors() === "#ff0000,#0000ff,#ff0000,#fe0201" && getState().doc.layers.length === 3, `colors: a layer for each, shared by the same color (${colors()})`);
    check(getState().doc.layers[0].id === "a" && getState().doc.layers[0].speed === 77, "colors: the empty layer worked on takes the first, settings kept");
    S.undo();
    check(its().length === 0 && getState().doc.layers.length === 1 && getState().doc.layers[0].color === "#123456", "colors: one undo takes the shapes and layers back");
    // a layer with something on it isn't recolored; one with the color is used
    start([line("a", "#123456"), line("b", "#00ff00")]);
    setState({ doc: { ...getState().doc, items: [{ ...sq("mine", 0), layerId: "a" } as any] } });
    placeSvg("c.svg", [el("#00ff00", 20), el("#ff0000", 40)]);
    check(colors() === "#123456,#00ff00,#ff0000" && its()[1].layerId === "b", `colors: layers in use keep theirs (${colors()})`);
    // image, tool, hidden and locked layers aren't used, whatever their color
    for (const over of [{ mode: "image" }, { mode: "tool" }, { hidden: true }, { locked: true }]) {
      start([line("a", "#123456"), line("b", "#ff0000", over)], "b");
      placeSvg("c.svg", [el("#ff0000", 0)]);
      check(its()[0].layerId !== "b" && new Set(getState().doc.layers.map((l) => l.color)).size === getState().doc.layers.length, `colors: not on a layer that's ${JSON.stringify(over)}`);
    }
    // no color: the layer worked on, which then keeps its own
    start([line("a", "#123456")]);
    placeSvg("c.svg", [el(undefined, 0), el("#ff0000", 20)]);
    check(colors() === "#123456,#ff0000", "colors: a shape with none goes on the layer worked on");
    start([line("a", "#123456")]);
    placeSvg("c.svg", [el("#ff0000", 0), el("#ffffff", 20)]);
    check(!colors().includes("#ffffff") && getState().doc.layers.length === 2, "colors: white gets a layer that shows");
    start([line("a", "#123456")]);
    placeSvg("c.svg", Array.from({ length: 200 }, (_, k) => el(`#${(k * 80000 + 4096).toString(16).padStart(6, "0")}`, k)));
    check(its().length === 200 && getState().doc.layers.length <= MAX_LAYERS, `colors: not hundreds of layers (${getState().doc.layers.length})`);
    const far = (n: number) => Array.from({ length: n }, (_, k) => el(`#${[k % 5, Math.floor(k / 5) % 5, Math.floor(k / 25)].map((v) => (v * 45 + 20).toString(16).padStart(2, "0")).join("")}`, k));
    start([line("a", "#123456")]);
    const t0 = performance.now();
    check(placeSvg("c.svg", far(MAX_LAYERS)) === "" && getState().doc.layers.length === MAX_LAYERS, "colors: nothing to say when each has its layer");
    console.log(`(${MAX_LAYERS} layers took ${Math.round(performance.now() - t0)} ms)`);
    check(new Set(colors().split(",")).size === MAX_LAYERS, "colors: a hundred layers, each its own color");
    start([line("a", "#123456")]);
    const said = placeSvg("c.svg", far(MAX_LAYERS + 5));
    check(said.includes("100") && said.endsWith(": 5"), `colors: says how many joined another layer (${said})`);
    start([line("a", "#123456")]);
    check(placeSvg("c.svg", Array.from({ length: 90 }, (_, k) => el(`#0000${(k + 1).toString(16).padStart(2, "0")}`, k))) === "" && new Set(colors().split(",")).size === 90, "colors: a program's numbered shades each get a layer");
    start([line("a", "#123456")]);
    placeVector("d.dxf", [{ label: "", r: { groups: far(MAX_LAYERS + 5).map((e, k) => [`${k}`, e.paths, e.color]), widthMm: 30, heightMm: 10, warnings: [] } as any }]);
    check(!!getState().toast?.text.includes("closest one: 5"), "colors: said for a PDF, AI or DXF too");
    // PDF, AI and DXF: a group for each color
    start([line("a", "#123456")]);
    placeVector("d.ai", [{ label: "", r: { groups: [["Page 1", sq("", 0).paths, "#00ffff"], ["Page 1", sq("", 20).paths, "#000000"]], widthMm: 30, heightMm: 10, warnings: [] } as any }]);
    check(colors() === "#00ffff,#000000" && new Set(its().map((i) => i.groupId)).size === 1 && !!its()[0].groupId && its()[0].name === "d.ai", `colors: a PDF's too, in one group (${colors()})`);
    // a hundred layers that can be told apart (the user, 2026-12-24)
    {
      const eye = LAYER_COLORS.map(eyeColor);
      const least = (n: number) => Math.min(...eye.slice(0, n).flatMap((a, i) => eye.slice(0, i).map((b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]))));
      check(LAYER_COLORS.length === 100 && least(10) > 0.2 && least(40) > 0.1 && least(100) > 0.07, `layer colors: far apart (${[10, 40, 100].map((n) => least(n).toFixed(3)).join()})`);
      check(LAYER_COLORS.every((c) => contrast(c, "#ffffff")! >= 1.6 && contrast(c, "#141516")! >= 1.8), "layer colors: each shows on a white and on a dark work area");
      check(new Set(PICKER_COLUMNS.flat()).size === 100 && PICKER_COLUMNS.every((c) => c.length === 10), "layer colors: the picker has them all");
      const ls = [S.makeLayer(0)];
      while (ls.length < 130) ls.push(S.makeLayer(ls.length, { color: freeLayerColor(ls) }));
      check(ls.slice(0, 100).map((l) => l.color).join() === LAYER_COLORS.join() && new Set(ls.map((l) => l.color)).size === 130, "layer colors: new layers take them in order, then made-up ones");
      const lb = [S.makeLayer(0, { color: "#ff0000" })];
      check(!["#ff3d1a", "#dd2200", "#cc0044"].includes(freeLayerColor(lb)) && freeLayerColor(lb, "#00e000") === "#00e000", "layer colors: a new one stands out from those in use; a wanted one is kept when free");
    }
    check(cssHex("rgb(255, 0, 16)") === "#ff0010" && cssHex("rgba(1, 2, 3, 0)") === null && cssHex("none") === null && cssHex("color(srgb 1 0.5 0)") === "#ff8000", "colors: read as the browser writes them");
    check(shapeColor("#000000", "#00ff00") === "#00ff00" && shapeColor("#ff0000", null) === "#ff0000" && shapeColor("#000000", "#ffffff") === "#000000" && shapeColor(null, "#ffffff") === "#ffffff" && shapeColor(null, null) === undefined, "colors: the fill's, else the outline's");
    reset([]); setState({ doc: { ...getState().doc, layers: was }, activeLayerId: wasActive });
  }

  // pictures inside an SVG (the user, 2026-12-22)
  {
    const { pictureFrame, dataPicture } = await import("../src/lib/svg");
    const { placeSvg } = await import("../src/lib/actions/importing");
    const id = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const pic = (over = {}) => ({ name: "", mime: "image/png", b64: "x", box: { x: 10, y: 20, w: 100, h: 50 }, fit: "xMidYMid meet", m: id, ...over });
    const say = (f: any) => [f.x, f.y, f.w, f.h, f.rotation].map((v) => +v.toFixed(4)).join();
    check(say(pictureFrame(pic(), 200, 100)) === "10,20,100,50,0", "SVG picture: in its box");
    check(say(pictureFrame(pic(), 100, 100)) === "35,20,50,50,0", "SVG picture: whole and in the middle of a box of another shape");
    check(say(pictureFrame(pic({ fit: "none" }), 100, 100)) === "10,20,100,50,0", "SVG picture: stretched when the file says so");
    const cut = pictureFrame(pic({ fit: "xMinYMin slice" }), 100, 100);
    check(say(cut) === "10,20,100,100,0" && cut.crop?.map((p) => `${p.x} ${p.y}`).join() === "10 20,110 20,110 70,10 70", "SVG picture: cut off at a box it fills");
    // scaled by 2 and turned a quarter: about its own middle
    const turned = pictureFrame(pic({ m: { a: 0, b: 2, c: -2, d: 0, e: 300, f: 0 } }), 200, 100);
    check(say(turned) === "110,70,200,100,90" && !turned.flipY, `SVG picture: scaled and turned (${say(turned)})`);
    check(pictureFrame(pic({ m: { ...id, d: -1 } }), 200, 100).flipY, "SVG picture: mirrored");
    check(dataPicture("data:image/png;base64,iV Bo\nRw==")?.b64 === "iVBoRw==" && dataPicture("photo.png") === null && dataPicture("https://a.b/c.png") === null && dataPicture("data:image/svg+xml;base64,PHN2Zz4=") === null, "SVG picture: only ones inside the file");
    setState({ inGroup: null }); reset([]);
    const image = { kind: "image", id: "pic", layerId: "locked", name: "p", imageId: "i", x: 40, y: 40, w: 10, h: 10, brightness: 0, contrast: 0, gamma: 1, invert: false } as any;
    placeSvg("p.svg", [{ name: "", paths: sq("", 10).paths }], [image]);
    const its = getState().doc.items;
    check(its.length === 2 && its[1].kind === "image" && !!its[0].groupId && its[0].groupId === its[1].groupId, "SVG picture: in one group with the shapes");
    reset([]); placeSvg("p.svg", [], [image]);
    check(getState().doc.items.length === 1 && !getState().doc.items[0].groupId, "SVG picture: alone, no group");
    reset([]);
  }

  // artwork drawn as one shape full of holes comes apart with Ungroup or Break Apart (issue 85)
  {
    const { placeSvg } = await import("../src/lib/actions/importing");
    const its = () => getState().doc.items as any[];
    const ring = (x: number, y: number, r: number) => ({ closed: true, pts: [{ x: x - r, y: y - r }, { x: x + r, y: y - r }, { x: x + r, y: y + r }, { x: x - r, y: y + r }] });
    const M = await import("../src/lib/actions/menu");
    const ornament = [ring(50, 50, 40), ring(30, 50, 5), ring(50, 50, 5), ring(70, 50, 5)];
    for (const how of ["arrange.ungroup", "arrange.breakApart"]) {
      setState({ inGroup: null }); reset([]);
      placeSvg("4.svg", [{ name: "", paths: ornament }]);
      check(its().length === 1 && its()[0].paths.length === 4, "one shape with holes comes in as one object");
      M.handleMenu(how);
      check(its().length === 4 && its().every((i) => i.paths.length === 1 && !i.groupId) && getState().selection.length === 4, `${how}: an object for each outline`);
      S.undo();
      check(its().length === 1 && its()[0].paths.length === 4, `${how}: one undo puts it back`);
    }
    // two shapes with holes: they part first, holes and all; a second time the holes come off
    reset([]);
    placeSvg("two.svg", [{ name: "", paths: [ring(50, 50, 10), ring(50, 50, 5), ring(90, 50, 10), ring(90, 50, 5)] }]);
    M.handleMenu("arrange.breakApart");
    check(its().map((i) => i.paths.length).join() === "2,2", "Break Apart: holes stay with their shapes first");
    M.handleMenu("arrange.breakApart");
    check(its().map((i) => i.paths.length).join() === "1,1,1,1", "Break Apart again: the holes come off");
    // a real group is undone first, and its shapes keep their holes
    reset([]);
    placeSvg("grouped.svg", [{ name: "", paths: ornament }, { name: "", paths: [ring(150, 50, 5)] }]);
    M.handleMenu("arrange.ungroup");
    check(its().map((i) => i.paths.length).join() === "4,1" && its().every((i) => !i.groupId), "Ungroup: a group's shapes keep their holes");
    // text stays whole
    reset([]);
    placeSvg("t.svg", [{ name: "", paths: ornament }]);
    setState({ doc: { ...getState().doc, items: its().map((i) => ({ ...i, text: { text: "o" } })) } });
    M.handleMenu("arrange.ungroup"); M.handleMenu("arrange.breakApart");
    check(its().length === 1 && its()[0].paths.length === 4, "text isn't taken apart into holes");
  }

  // LightBurn's tool layers T1 and T2 are guides: never a layer the laser runs (issue 67)
  {
    const { parseLbrn } = await import("../src/lib/lbrn");
    const lp = parseLbrn(`<LightBurnProject><CutSetting type="Cut"><index Value="0"/></CutSetting><CutSetting type="Tool"><index Value="30"/><name Value="T1"/><tabsEnabled Value="1"/><SubLayer type="Cut" index="1"/></CutSetting><CutSetting type="Cut"><index Value="31"/></CutSetting></LightBurnProject>`);
    check(lp.layers.map((l) => `${l.settings.name} ${l.settings.mode} ${l.settings.color} ${l.subs.length}`).join() === "C00 line #000000 0,T1 tool #f36926 0,T2 tool #0c96d9 0", "LightBurn's tool layers come in as Tool layers");
  }

  // pictures come in as they are; the work area's color (issue 67)
  {
    const P = await import("../src/lib/prefs");
    const T = await import("../src/lib/themes");
    check(!P.DEFAULT_PREFS.grayImports && !P.DEFAULT_PREFS.showImageAdjustments, "pictures keep their look unless asked");
    const kept = P.sanitizePrefs({ grayImports: true, showImageAdjustments: true, bedShade: "medium" });
    check(kept.grayImports && kept.showImageAdjustments && kept.bedShade === "medium", "saved choices stay");
    check(P.sanitizePrefs({ bedShade: "toString" }).bedShade === "theme" && P.sanitizePrefs({}).bedShade === "theme", "a work area color that isn't one is the theme's");
    check(Object.values(T.BED_SHADES).every((c) => T.contrast(c["canvas-ink"], c.bed)! > 4.5 && T.contrast(c["grid-major"], c.bed)! > 1.3 && T.contrast(c.grid, c.bed)! > 1.1), "the grid shows on every work area color");
  }

  // File ▸ Open Recent (issue 67)
  {
    const R = await import("../src/lib/recent");
    let l: string[] = [];
    for (let i = 0; i < 12; i++) l = R.withRecent(l, `/a/${i}.pilight`);
    check(l.length === 10 && l[0] === "/a/11.pilight" && l[9] === "/a/2.pilight", "recent: the last ten, newest first");
    l = R.withRecent(l, "/a/5.pilight");
    check(l.length === 10 && l[0] === "/a/5.pilight" && l.filter((p) => p === "/a/5.pilight").length === 1, "recent: opened again, it moves to the top");
    check(R.recentNames(["/x/Sign.pilight", "C:\\jobs\\Sign.pilight", "/x/Tag.lbrn2"]).join() === "Sign.pilight (x),Sign.pilight (jobs),Tag.lbrn2", "recent: the folder tells two of one name apart");
  }

  // the Art Library's categories (issue 82)
  {
    const L = await import("../src/lib/artLibrary");
    const art = (id: string, name: string, category?: string) => ({ id, name, items: [], layers: [], images: {}, width: 1, height: 1, savedAt: 0, ...(category ? { category } : {}) });
    const all = [art("1", "Logo", "Shop"), art("2", "Coin jig", "Jigs"), art("3", "Border"), art("4", "Tag jig", "Jigs")];
    check(JSON.stringify(L.artCategories(all)) === '[{"name":"Jigs","count":2},{"name":"Shop","count":1}]', "art: categories by name, with their counts");
    check(L.categoryFor(all, "  jigs ") === "Jigs" && L.categoryFor(all, "Big  signs") === "Big signs" && L.categoryFor(all, "  ") === undefined, "art: a typed category matches one there, or is new, or none");
    check(L.searchArt(all, "jigs").length === 2 && L.searchArt(all, "coin jigs").length === 1 && L.searchArt(all, "border").length === 1, "art: search looks in names and categories");
    const cat = (l: any[]) => l.map((e) => e.category ?? "-").join();
    check(cat(L.moveCategory(all, "Jigs", "Fixtures")) === "Shop,Fixtures,-,Fixtures", "art: a category is renamed");
    check(cat(L.moveCategory(all, "Jigs", "JIGS")) === "Shop,JIGS,-,JIGS", "art: its capitals can be changed");
    check(cat(L.moveCategory(all, "Jigs", "shop")) === "Shop,Shop,-,Shop", "art: renamed onto another, they merge");
    const gone = L.moveCategory(all, "Jigs", "");
    check(cat(gone) === "Shop,-,-,-" && gone.length === 4 && !("category" in gone[1]), "art: removing one keeps its designs");
  }

  // a text on a path keeps the path, hidden (the user, 2026-12-19)
  {
    const P = await import("../src/lib/pathText");
    const G = await import("../src/lib/geom");
    const S = await import("../src/lib/store");
    const { runDoc } = await import("../src/lib/runOnly");
    await import("../src/lib/actions");
    const spec = { type: "ellipse", x: 0, y: 0, w: 40, h: 40, radius: 0, sides: 0, inner: 0 } as any;
    const circle = { kind: "vector", id: "c", layerId: "a", name: "Circle", shape: spec, paths: G.shapePaths(spec), groupId: "g" } as any;
    const shape = P.keptShape(circle);
    check(!shape.groupId && shape.shape === spec, "path text: the shape is kept as it was, out of its group");
    const letter = [{ advance: 4, paths: [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: -5 }] }] }];
    const text = { kind: "vector", id: "t", layerId: "a", name: "T", paths: [{ closed: true, pts: [{ x: 18, y: 0 }, { x: 22, y: 0 }, { x: 22, y: -5 }] }],
      text: { content: "A", font: "Arial", size: 5, bold: false, italic: false, onPath: { guide: P.guideOf(shape), offset: 0, spacing: 1, lift: 2, flip: false, shape } } } as any;
    const of = (d: any) => d.items.find((i: any) => i.id === "t");
    const moved = G.translate(text, 10, 5) as any;
    check(moved.text.onPath.shape.shape.x === 10 && moved.text.onPath.shape.shape.type === "ellipse" && moved.text.onPath.guide.pts[0].x === text.text.onPath.guide.pts[0].x + 10, "path text: moved, its circle goes along and stays a circle");
    const big = G.scaleAbout(text, 0, 0, 2, 2) as any;
    check(big.text.size === 10 && big.text.onPath.lift === 4 && big.text.onPath.shape.shape.w === 80, "path text: resized, its settings and circle follow");

    const doc = { layers: [{ id: "a", name: "A", mode: "line", enabled: true }], items: [text] } as any;
    const path = P.pathItem(text, "p", doc);
    const shown = { ...doc, items: [{ ...text, text: { ...text.text, onPath: { ...text.text.onPath, shape: path, shown: "p" } } }, path] };
    check(P.followPaths(shown, ["p"], () => letter) === shown, "path text: nothing changes until the path does");
    check(runDoc(shown, { selectedOnly: false } as any).items.length === 1, "path text: the path never runs");
    const dragged = { ...shown, items: shown.items.map((i: any) => (i.id === "p" ? G.translate(i, 100, 0) : i)) };
    const followed = P.followPaths(dragged, ["p"], () => letter);
    check(Math.abs(G.itemBox(of(followed)).minX - 118) < 0.5 && followed.items.length === 2, "path text: the text follows the path as it's dragged");
    check(P.followPaths(dragged, ["p"], () => null) === dragged, "path text: it waits for its letters");
    const folded = P.followPaths(followed, [], () => letter);
    check(folded.items.length === 1 && !of(folded).text.onPath.shown && of(folded).text.onPath.shape.shape.x === 100, "path text: select something else and the path is hidden again");
    check(P.followPaths(dragged, ["t"], () => letter).items.length === 1 && G.itemBox(of(P.followPaths(dragged, ["t"], () => letter))).minX > 117, "path text: changed and left at once, it still follows");
    const old = { ...text, text: { ...text.text, onPath: { ...text.text.onPath, shape: undefined } } };
    check(P.pathItem(old, "q", doc).paths[0].pts.length === text.text.onPath.guide.pts.length, "path text: one from before has its line to edit");
    check(P.pathItem(text, "q", { ...doc, layers: [{ ...doc.layers[0], id: "b" }] } as any).layerId === "a", "path text: a layer that's gone gives the text's");

    // in the app's own design
    S.setState({ doc: shown, selection: ["p"], inGroup: null } as never);
    check(S.getState().doc === shown, "path text: shown while it's selected");
    S.setState({ selection: ["t"] });
    check(S.getState().doc.items.length === 1, "path text: hidden when the text is");
  }

  // each imported picture on an image layer of its own (PiLight#106)
  {
    const S = await import("../src/lib/store");
    const line = S.makeLayer(0);
    S.setState({ doc: { ...S.getState().doc, layers: [line], items: [] }, activeLayerId: line.id });
    const img = (layerId: string, id: string) => ({ kind: "image", id, layerId, name: id, imageId: id, x: 0, y: 0, w: 1, h: 1, brightness: 0, contrast: 0, gamma: 1, invert: false }) as any;
    const a = S.ownImageLayer();
    S.setState({ doc: { ...S.getState().doc, items: [img(a, "a")] } });
    const b = S.ownImageLayer();
    const names = () => S.getState().doc.layers.map((l) => l.name).slice(1).join(", ");
    check(a !== b && S.getState().doc.layers.length === 3 && names() === "Image, Image 2", `a second picture gets its own layer (${names()})`);
    check(S.ownImageLayer() === b && S.getState().doc.layers.length === 3, "an image layer with nothing on it yet is used, not another made");
    check(S.layerFor("image") === a, "with the preference off, the first image layer");
  }

  // a detailed object being dragged (PiLight#165): its outline and box follow it without being worked out again
  {
    const D = await import("../src/lib/drawPath"), B = await import("../src/lib/geom");
    const it = { kind: "vector", id: "v", layerId: "l", name: "v", paths: [{ closed: true, pts: [{ x: 1, y: 2 }, { x: 11, y: 2 }, { x: 6, y: 22 }] }] } as any;
    B.itemBox(it).minX = -99;
    check(B.itemBox(it).minX === 1, "a box asked for is the caller's own to change");
    const a = B.translate(it, 5, -1) as any, b = B.translate(a, 2, 3) as any;
    D.movedFrom(a.paths, it.paths, 5, -1);
    D.movedFrom(b.paths, a.paths, 2, 3);
    const from = D.baseOf(b.paths), box = B.itemBox(b), fresh = B.itemBox({ ...b, paths: structuredClone(b.paths) });
    check(from.base === it.paths && from.dx === 7 && from.dy === 2, "an outline moved twice is the first one, shifted by both");
    check(box.minX === 8 && box.minY === 4 && box.maxX === 18 && box.maxY === 24 && JSON.stringify(box) === JSON.stringify(fresh), "the box moves with the object");
    check(D.baseOf(it.paths).base === it.paths && D.baseOf(it.paths).dx === 0, "an object that wasn't moved is its own");
  }

  // Print & Cut: the two selected marks, which one is 1, and marks that follow the artwork
  {
    const S = await import("../src/lib/store");
    const G = await import("../src/lib/geom");
    const M = await import("../src/lib/printCut");
    const P = await import("../src/lib/actions/printAndCut");
    const cut = S.makeLayer(0);
    const dot = (id: string, x: number, y: number, groupId?: string) => ({ kind: "vector", id, layerId: cut.id, name: id, groupId, paths: M.markPaths(x, y).slice(2) }) as any;
    const cross = (id: string, x: number, y: number, groupId?: string) => ({ ...dot(id, x, y, groupId), paths: M.markPaths(x, y).slice(0, 2) }) as any;
    const start = (items: any[], selection = items.map((i) => i.id)) => S.setState({ doc: { layers: [cut], items } as any, selection, inGroup: null } as never);
    const at = () => { const m = M.marksOf(S.getState().doc); return m && [m.p1.x, m.p1.y, m.p2.x, m.p2.y].map((v) => Math.round(v)).join(","); };
    start([dot("a", 100, 80), dot("b", 10, 20), dot("c", 50, 50)], ["a", "b"]);
    P.useSelectedAsMarks();
    const d = S.getState().doc, off = d.layers.find((l) => l.name === "Registration marks");
    check(at() === "10,20,100,80", `print and cut: the two selected are the marks, the top one first (${at()})`);
    check(off?.enabled === false && d.items.filter((i) => i.layerId === off.id).map((i) => i.id).join() === "a,b", "print and cut: picked marks go on the layer that isn't burned");
    S.setState({ doc: { ...d, items: d.items.map((i) => G.translate(i, 5, 7)) } });
    check(at() === "15,27,105,87", `print and cut: moved artwork takes its marks along (${at()})`);
    P.alignToPrint({ x: 15, y: 27 }, { x: 105, y: 87 }, false);
    check(at() === "15,27,105,87" && Math.abs(G.itemBox(S.getState().doc.items[2]).minX + 2.1 - 55) < 0.1, "print and cut: a print lying where it's drawn moves nothing");
    P.alignToPrint({ x: 25, y: 27 }, { x: 115, y: 87 }, false);
    check(at() === "25,27,115,87", `print and cut: aligned, the marks are where they were found (${at()})`);
    // the steps: marks, printed, found, aligned
    const on = () => M.stepsDone(S.getState().doc, M.runFor(S.getState().doc, S.getState().printCut)).indexOf(false);
    check(on() === 4, `print and cut: aligned, on to framing (step ${on()})`);
    P.nextPrint();
    check(on() === 2, "print and cut: the next print is on to finding its marks");
    const was = S.getState();
    S.setState({ connected: true, status: { x: 30, y: 40, hasPos: true, state: "Idle" }, machine: { id: "m", motion: "gantry", bedW: 400, bedH: 400, redDot: { on: true, x: 3, y: -2, frame: true }, startFrom: { mode: "absolute" } } } as never);
    P.recordMark(1);
    check(on() === 2 && S.getState().printCut?.m1?.x === 33 && S.getState().printCut?.m1?.y === 38, "print and cut: a mark found with the red dot is where the dot is");
    P.recordMark(2);
    check(on() === 3, "print and cut: both found, on to aligning");
    // in a photo: how the marks look, and a click where there's no photo to look closer in
    {
      const own = { ...S.getState().doc.items[0], name: "Registration mark 1" } as any, doc = S.getState().doc;
      const looks = P.markLooks(doc, 1), xs = looks[0].paths.flatMap((p) => p.pts.map((q) => q.x));
      check(looks.map((l) => l.filled).join() === "false,true" && Math.abs(Math.min(...xs) + Math.max(...xs)) < 0.01, "marks in a photo: the user's own, about its middle, as lines or filled");
      const id = doc.regMarks!.ids![0][0];
      check(P.markLooks({ ...doc, items: doc.items.map((i) => (i.id === id ? { ...own, id } : i)) } as any, 1).length === 1, "marks in a photo: PiLight's own are printed as lines");
      S.setState({ markPicking: 1 } as never);
      P.markClicked({ x: 12, y: 34 });
      check(S.getState().printCut?.m1?.x === 12 && S.getState().markPicking === 0, "marks in a photo: the spot clicked, and no other mark left to click");
      S.setState({ markPicking: 2 } as never);
      P.markClicked({ x: 500, y: 34 });
      check(S.getState().printCut?.m2?.x !== 500 && S.getState().markPicking === 0, "marks in a photo: a click off the work area is no mark");
      const C = await import("../src/lib/caps");
      check(C.linkCaps({ connKind: "xtool-v2", machine: null }).noJog && !C.linkCaps({ connKind: "serial", machine: null }).noJog && !C.linkCaps({ connKind: "virtual", machine: null }).noJog, "print and cut: no arrows where the head can't be moved");
    }
    const back = S.getState().doc;
    P.alignToPrint({ x: 40, y: 27 }, { x: 130, y: 87 }, false);
    check(on() === 4, "print and cut: aligned");
    S.setState({ doc: back });
    check(on() === 3, "print and cut: undone, it's to be aligned again");
    S.setState({ connected: was.connected, status: was.status, machine: was.machine });
    S.setState({ doc: { ...S.getState().doc, items: S.getState().doc.items.filter((i) => i.id !== "a") } });
    check(at() === null && on() === 0, "print and cut: a deleted mark isn't one any more");
    // marks at the other two corners, each a circle and a separate cross
    const four = [dot("a", 100, 20), cross("a2", 100, 20), dot("b", 10, 80), cross("b2", 10, 80)];
    start(four);
    P.useSelectedAsMarks();
    check(at() === "100,20,10,80", `print and cut: a cross in a circle is one mark (${at()})`);
    check(M.twoMarks([dot("a", 0, 0, "g"), cross("a2", 9, 0, "g"), dot("b", 90, 0, "h"), cross("b2", 99, 0, "h")])?.map((m) => m.length).join() === "2,2", "print and cut: a group is one mark");
    check(!M.twoMarks([dot("a", 0, 0)]) && !M.twoMarks([dot("a", 0, 0), dot("b", 50, 0), dot("c", 99, 0)]), "print and cut: one or three aren't two marks");
    start([dot("c", 50, 50)]);
    P.addRegistrationMarks();
    const own = S.getState().doc.items.filter((i) => i.name.startsWith("Registration"));
    check(M.twoMarks(own)?.map((m) => m[0].id).join() === S.getState().doc.regMarks?.ids?.map((i) => i[0]).join(), "print and cut: PiLight's own two marks, though grouped, are two");
    P.resetPrintAndCut();
    check(!S.getState().doc.regMarks && S.getState().doc.items.map((i) => i.id).join() === "c" && S.getState().doc.layers.length === 1, "print and cut: Reset takes PiLight's marks and their layer off");
    start([dot("a", 100, 80), dot("b", 10, 20), dot("c", 50, 50)], ["a", "b"]);
    P.useSelectedAsMarks();
    S.setState({ selection: ["a", "c"] });
    P.useSelectedAsMarks();
    check(S.getState().doc.items.map((i) => (i.layerId === cut.id ? "cut" : "mark")).join() === "mark,cut,mark", "print and cut: a mark no longer used goes back to its layer");
    const mach = S.getState().machine;
    S.setState({ machine: { id: "m", startFrom: { mode: "current", anchor: 4, userX: 0, userY: 0, headX: 0, headY: 0 } } } as never);
    P.alignToPrint({ x: 50, y: 50 }, { x: 100, y: 80 }, false);
    check(S.getState().machine?.startFrom.mode === "absolute" && S.getState().machine?.startFrom.anchor === 4, "print and cut: aligning sets Start from to Absolute");
    S.setState({ machine: mach });
    P.resetPrintAndCut();
    check(S.getState().doc.items.every((i) => i.layerId === cut.id) && S.getState().doc.items.length === 3 && !S.getState().doc.regMarks, "print and cut: Reset puts picked marks back on their layers");
    // the cut line: on a temporary layer, the only one that runs, gone when the job is done (the user, 2026-12-22)
    {
      const J = await import("../src/lib/jobLog");
      const { api } = await import("../src/lib/api");
      const real = api.cutLine, asked: any[] = [];
      api.cutLine = (async (items: any[], distance: number) => { asked.push([items.length, distance]); return [M.markPaths(50, 50)[2]]; }) as never;
      const quiet = S.makeLayer(1, { enabled: false }), art = S.makeLayer(2);
      S.setState({ doc: { layers: [cut, quiet, art], items: [dot("a", 100, 80), dot("b", 10, 20), { ...dot("c", 50, 50), layerId: art.id }, dot("d", 60, 50)] } as any, selection: ["a", "b"], printCut: null, series: { kind: "idle" }, activeLayerId: art.id } as never);
      P.useSelectedAsMarks();
      P.alignToPrint({ x: 10, y: 20 }, { x: 100, y: 80 }, false);
      const o = { distance: 2, corners: "round", holes: false } as const;
      const doc = () => S.getState().doc, line = () => M.cutLayer(doc());
      const outputs = () => doc().layers.filter((l) => l.enabled).map((l) => l.id).join();
      const was = outputs();
      check(on() === 4 && M.cutAround(doc(), ["a", "d"]).map((i) => i.id).join() === "d" && M.cutAround(doc(), ["a"]).map((i) => i.id).join() === "c,d", "cut line: round what's selected or everything, never the marks");
      await P.makeCutLine(o, []);
      check(!!line() && line()!.mode === "line" && !!line()!.cut && asked.at(-1).join() === "2,2" && S.getState().activeLayerId === line()!.id, "cut line: on a cut layer of its own");
      check(on() === 5, "cut line: its settings come next");
      P.cutLineSet();
      check(on() === 6, "cut line: on to cutting");
      S.updateLayer(line()!.id, { speed: 7, powerMax: 65 });
      const id = line()!.id;
      await P.makeCutLine({ ...o, distance: 3 }, []);
      check(line()!.id === id && line()!.speed === 7 && doc().items.filter((i) => i.layerId === id).length === 1, "cut line: made again, it takes the old one's place and keeps the settings");
      check(!M.runsOnlyCutLine(doc()), "cut line: an ordinary job isn't the cut");
      const only = M.onlyCutLine(doc());
      check(only.layers.filter((l) => l.enabled).map((l) => l.id).join() === id && M.onlyCutLine(only) === only, "cut line: every other layer is off");
      check(M.withoutCutLine(only).layers.filter((l) => l.enabled).map((l) => l.id).join() === was, "cut line: only the layers that were on come back on");
      const unwatch = P.watchCutLine();
      const run = (how: "done" | "stop") => {
        J.jobStarted({ project: "", machine: "", connection: "", layers: [], estimateS: 1, cutMm: 1 });
        J.jobProgress({ running: true, acked: 0, total: 9, errors: 0, elapsedS: 0 } as never);
        J.jobProgress({ running: false, acked: how === "done" ? 9 : 4, total: 9, errors: 0, elapsedS: 1 } as never);
      };
      run("done");
      check(!!line(), "cut line: another job finishing leaves it");
      S.setState({ doc: only });
      run("stop");
      check(line()?.id === id && outputs() === id, "cut line: a stopped cut can be started again");
      run("done");
      check(line()?.id === id && outputs() === id && !!S.getState().printCut?.cutDone && on() === 6, "cut line: done, everything stays set for the next print");
      await P.nextPrint();
      check(on() === 2 && line()?.id === id && outputs() === id && !S.getState().printCut?.cutDone, "cut line: the next print keeps the line, with the other layers off");
      const kept = S.getState();
      P.finishPrintAndCut();
      check(!line() && outputs() === was && M.stepsDone(doc(), S.getState().printCut!).every(Boolean), "cut line: Next Print pressed by mistake, Finished still ends it");
      S.setState({ doc: kept.doc, printCut: kept.printCut });
      P.alignToPrint({ x: 10, y: 20 }, { x: 100, y: 80 }, false);
      run("done");
      P.finishPrintAndCut();
      check(!line() && !doc().cutLine && outputs() === was && doc().items.map((i) => i.id).join() === "a,b,c,d" && M.stepsDone(doc(), S.getState().printCut!).every(Boolean), "cut line: Finished, its layer is gone and the others are on again");
      check(S.getState().activeLayerId !== id && doc().layers.some((l) => l.id === S.getState().activeLayerId), "cut line: another layer is active then");
      await P.nextPrint();
      check(on() === 2 && line()?.speed === 7 && line()?.powerMax === 65 && asked.at(-1).join() === "2,3", "cut line: a print after Finished has it again, with its settings");
      P.alignToPrint({ x: 10, y: 20 }, { x: 100, y: 80 }, false);
      check(on() === 6, "cut line: the next print goes from aligning to cutting");
      // a jig: the next print lies where the last one did (the user, 2026-12-22)
      const laser = S.getState().machine;
      S.setState({ machine: { id: "m", startFrom: { mode: "absolute" } } } as never);
      P.setJig(true);
      P.alignToPrint({ x: 12, y: 20 }, { x: 102, y: 80 }, false);
      S.setState({ doc: M.onlyCutLine(doc()) });
      run("done");
      check(!!S.getState().printCut?.cutDone, "jig: a cut is done");
      await P.nextPrint();
      check(on() === 6 && !S.getState().printCut?.cutDone && !!line(), "jig: Next Print goes straight to cutting");
      P.finishPrintAndCut();
      await P.nextPrint();
      check(on() === 6 && !!line(), "jig: also after Finished");
      P.setJig(false);
      await P.nextPrint();
      check(on() === 2 && P.lastSpots()?.m1.x === 12, "jig: off, the marks are to be found again; the last positions are kept");
      P.useLastSpots();
      check(on() === 3 && S.getState().printCut?.m2?.x === 102, "jig: the last positions are used, on to aligning");
      S.setState({ machine: laser });
      S.commit(M.onlyCutLine(doc()));
      P.resetPrintAndCut();
      check(!doc().cutLine && doc().items.length === 4 && doc().layers.filter((l) => l.enabled).map((l) => l.id).join() === was, "cut line: Start Over takes it off too");
      unwatch();
      api.cutLine = real;
    }
    check(M.marksOf({ layers: [], items: [], regMarks: { p1: { x: 1, y: 2 }, p2: { x: 3, y: 4 } } } as any)?.p2.y === 4, "print and cut: marks from an older project");
  }

  // LightBurn's Offset Fill is a fill, with its line interval (PiLight#194)
  {
    const { parseLbrn } = await import("../src/lib/lbrn");
    const l = parseLbrn(`<LightBurnProject><CutSetting type="Offset"><index Value="1"/><speed Value="100"/><interval Value="0.0423"/></CutSetting><CutSetting type="Scan"><index Value="2"/></CutSetting><CutSetting type="Cut"><index Value="3"/></CutSetting></LightBurnProject>`).layers.map((x) => x.settings);
    check(l[0].mode === "fill" && l[0].offsetFill === true && l[0].interval === 0.0423 && !l[0].outline, "a LightBurn Offset Fill layer stays one, with its line interval");
    check(l[1].mode === "fill" && !l[1].offsetFill && l[2].mode === "line", "its Fill and Line layers are as before");
  }

  // a letter's hole that is an object of its own is filled with the letter, so it stays empty (the user, 2026-12-24)
  {
    const { fillsTogether } = await import("../src/lib/drawPath"), { itemBox } = await import("../src/lib/geom");
    const sq = (id: string, layerId: string, x: number, y: number, w: number, h = w, closed = true) => ({ kind: "vector", id, layerId, name: id, paths: [{ closed, pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] }] }) as any;
    const of = (...items: any[]) => { const g = fillsTogether(items, itemBox); return items.map((i) => `${i.id}:${(g.get(i.id) ?? []).map((x: any) => x.id).join("")}`).join(" "); };
    check(of(sq("a", "l", 0, 0, 10), sq("b", "l", 2, 2, 4), sq("c", "l", 50, 0, 5)) === "a:ab b:ab c:", "a hole goes with its letter, a shape by itself doesn't");
    check(of(sq("a", "l", 0, 0, 10), sq("b", "m", 2, 2, 4)) === "a: b:", "not with another layer's");
    check(of(sq("a", "l", 0, 0, 10), sq("b", "l", 2, 2, 4, 4, false)) === "a: b:", "an open line isn't filled");
    check(of(sq("a", "l", 0, 0, 10, 2), sq("b", "l", 1, 8, 10, 2), sq("c", "l", 5, 0, 2, 10)) === "a:abc b:abc c:abc", "a shape joins two that didn't meet");
    check(of(sq("a", "l", 0, 0, 30, 2), sq("b", "l", 1, 20, 30, 2), sq("c", "l", 2, 10, 30, 11), sq("d", "l", 3, 1, 5, 10)) === "a:abcd b:abcd c:abcd d:abcd", "…and what the joined ones meet");
  }

  // centers line up on the first object selected, which stays put (PiLight#183); edges on the whole selection's
  {
    const S = await import("../src/lib/store");
    const A = await import("../src/lib/actions/arrange");
    const G = await import("../src/lib/geom");
    const box = (id: string, x: number, y: number, w: number, group?: string) => ({ kind: "vector", id, layerId: "a", name: id, ...(group ? { groupId: group } : {}), paths: [{ closed: true, pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + w }, { x, y: y + w }] }] });
    const layer = { ...S.getState().doc.layers[0], id: "a" };
    const run = (how: string, selection: string[]) => {
      S.setState({ doc: { layers: [layer], items: [box("small", 0, 0, 10), box("big", 100, 50, 40)] } as any, selection, inGroup: null } as never);
      A.align(how);
      return S.getState().doc.items.map((i) => { const b = G.itemBox(i); return `${(b.minX + b.maxX) / 2},${(b.minY + b.maxY) / 2}`; }).join(" ");
    };
    check(run("alignCenter", ["big", "small"]) === "120,70 120,70", `centered on the first one selected (${run("alignCenter", ["big", "small"])})`);
    check(run("alignCenter", ["small", "big"]) === "5,5 5,5", "…whichever that is");
    check(run("alignHCenter", ["big", "small"]) === "120,5 120,70", "across only");
    check(run("alignLeft", ["big", "small"]) === "5,5 20,70", "edges still line up on the outermost");
  }

  // a held arrow: short jogs, never far ahead of the clock (PiLight#178), and where Go to Origin goes
  {
    const { nextChunks, chunkMm, AHEAD_MS } = await import("../src/lib/holdJog");
    check(chunkMm(3000) === 5, "50 mm/s is 5 mm a time");
    let plan = { until: 0, gone: 0 }, sent = 0, far = 0;
    for (let now = 1000; now <= 2000; now += 40) { const r = nextChunks(plan, now, 3000, 400); plan = r.plan; sent += r.n; far = Math.max(far, plan.until - now); }
    check(sent * 5 >= 50 && sent * 5 <= 65, `a second's hold is about 50 mm (${sent * 5})`);
    check(far >= AHEAD_MS && far < AHEAD_MS + 100, `never more than that ahead (${far} ms)`);
    check(nextChunks(plan, 60_000, 3000, 400).n === 3, "after a stall it doesn't catch up");
    check(nextChunks({ until: 0, gone: 398 }, 0, 3000, 400).n === 0, "no further than the bed is long");
  }

  // where a click will put a point (PiLight#204)
  {
    const { snapPoint, nearestLine, closesAt } = await import("../src/lib/snap");
    const lines = { x: [{ at: 0, what: "area" }, { at: 50, what: "edge" }, { at: 53, what: "guide" }], y: [{ at: 20, what: "center" }] } as any;
    const whole = (v: number) => Math.round(v);
    const s = snapPoint({ x: 52, y: 90.4 }, lines, 3, whole);
    check(s.at.x === 53 && s.x?.what === "guide" && s.at.y === 90 && !s.y && s.grid, "the nearest line one way, the grid the other");
    const c = snapPoint({ x: 49, y: 21 }, lines, 3, whole);
    check(c.at.x === 50 && c.at.y === 20 && c.x?.what === "edge" && c.y?.what === "center" && !c.grid, "lined up both ways: not the grid's");
    const f = snapPoint({ x: 30.3, y: 90.4 }, lines, 3, null);
    check(f.at.x === 30.3 && f.at.y === 90.4 && !f.grid, "nothing near and no grid: where the mouse is");
    check(nearestLine([10, 49], lines.x, 2)?.d === 1 && nearestLine([10], lines.x, 2) === null, "any of a box's lines");
    {
      // SVG export keeps the curves (2026-12-26)
      const { svgData, svgShape } = await import("../src/lib/svgExport"), { parsePathNodes } = await import("../src/lib/svg"), B = await import("../src/lib/bezier");
      const same = (a: any, b: any) => (!a && !b) || (!!a && !!b && Math.hypot(a.x - b.x, a.y - b.y) < 1e-4);
      const back = (p: any, x0 = 0, y0 = 0) => { const [q] = parsePathNodes(svgData([p], x0, y0)), f = (h: any) => h && { x: h.x + x0, y: h.y + y0 }; return q.closed === p.closed && q.nodes!.length === p.nodes.length && q.nodes!.every((n, i) => same(f(n), p.nodes[i]) && same(f(n.in), p.nodes[i].in) && same(f(n.out), p.nodes[i].out)); };
      const slot = B.withNodes(B.filletNodes([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 10 }, { x: 0, y: 10 }], 4), true);
      const wave = B.withNodes([{ x: 1, y: 2, out: { x: 3.33333, y: -4 } }, { x: 9, y: 2, in: { x: 7, y: 8 } }, { x: 20, y: 2 }], false);
      check(back(slot, 5, -3) && back(wave), "curves and straight sides come back the same from the exported SVG");
      check((svgData([slot]).match(/C/g) ?? []).length === 4 && !/[ML]\S+ \S+L.*L.*L.*L/.test(svgData([slot])), "a rounded corner is one curve");
      check(svgData([{ closed: true, pts: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 1e-9 }] }], 1, 0) === "M-1 0L4 0L4 0Z", "points without curves stay lines");
      check(svgShape([B.withNodes(B.ellipseNodes(30, 20, 10, 5), true)], "a", 10, 0) === '<ellipse cx="20" cy="20" rx="10" ry="5" a/>', "an ellipse is an ellipse");
      check(svgShape([B.withNodes(B.ellipseNodes(3, 2, 1.5, 1.5), true)], "a").startsWith('<circle cx="3" cy="2" r="1.5"'), "a circle is a circle");
      const turned = B.ellipseNodes(0, 0, 10, 5).map((n) => B.mapNode(n, (p) => ({ x: p.x * 0.8 - p.y * 0.6, y: p.x * 0.6 + p.y * 0.8 })));
      check(svgShape([B.withNodes(turned, true)], "a").startsWith("<path d=\"M8 6C"), "a turned one keeps its curves");
      const bent = B.ellipseNodes(0, 0, 10, 5); bent[1] = { ...bent[1], out: { x: -4, y: 6 } };
      check(svgShape([B.withNodes(bent, true)], "a").startsWith("<path"), "an edited one isn't an ellipse");
      const [a0, a1, a2, a3] = B.ellipseNodes(0, 0, 12, 9);
      check(svgShape([B.withNodes([a0, a2, a1, a3], true)], "a").startsWith("<path"), "reordered ellipse anchors keep their crossing curves");
      const ring = [B.withNodes(B.ellipseNodes(0, 0, 10, 10), true), B.withNodes(B.ellipseNodes(0, 0, 5, 5), true)];
      check((svgShape(ring, "a").match(/M/g) ?? []).length === 2, "a ring is one shape, so its hole stays a hole");
    }
    // an outline's own points: ends, corners and middles
    const { nearestEdge, spotsOf, nearestSpot } = await import("../src/lib/snap");
    const { ellipseNodes, withNodes } = await import("../src/lib/bezier");
    const said = (paths: any[]) => spotsOf(paths).map((q) => `${q.what} ${+q.x.toFixed(2)},${+q.y.toFixed(2)}`).join(" | ");
    const open = [{ closed: false, pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 20 }] }];
    check(said(open) === "end 0,0 | mid 5,0 | end 10,0 | mid 10,10 | end 10,20", `an open line's ends, corner and middles (${said(open)})`);
    const box4 = [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 }, { x: 0, y: 0 }] }];
    check(spotsOf(box4).length === 8 && spotsOf(box4) === spotsOf(box4), "a box that repeats its first point: four corners, four middles, worked out once");
    const round = [{ closed: true, pts: Array.from({ length: 90 }, (_, i) => ({ x: Math.cos((i * Math.PI) / 45), y: Math.sin((i * Math.PI) / 45) })) }];
    check(spotsOf(round).length === 0, "a curve made of short lines has none of its own");
    const circle = [withNodes(ellipseNodes(0, 0, 10, 10), true)];
    check(spotsOf(circle).filter((q) => q.what === "end").length === 4 && spotsOf(circle).every((q) => Math.abs(Math.hypot(q.x, q.y) - 10) < 0.01), "a circle's quarters and their middles, on the circle");
    const near = nearestSpot({ x: 9.2, y: 0.5 }, [spotsOf(open)], 2);
    check(near?.what === "end" && near.x === 10 && nearestSpot({ x: 5, y: 0.5 }, [spotsOf(open)], 2)?.what === "mid" && !nearestSpot({ x: 5, y: 0.5 }, [spotsOf(open)], 4), "the nearest one; not the middle of a short line");
    const oblique = [{ closed: false, pts: [{ x: 0, y: 0 }, { x: 20, y: 20 }] }];
    const foot = nearestEdge({ x: 4, y: 6 }, oblique, 2);
    check(foot?.what === "edge" && foot.x === 5 && foot.y === 5, "a diagonal snaps to its perpendicular projection, away from the midpoint");
    check(!nearestEdge({ x: 4, y: 6 }, oblique, 1), "ignore distant edges");
    check(!nearestEdge({ x: 2, y: 2 }, oblique, 1, (_, i) => i === 1), "no snapping to the edge that moves with the node");
    const q = nearestEdge({ x: -0.5, y: 3 }, box4, 1);
    check(q?.x === 0 && q.y === 3, "the closing side of a polygon is a snap target");
    const arc = nearestEdge({ x: 6.03, y: 8.04 }, circle, 0.1);
    check(!!arc && Math.abs(Math.hypot(arc.x, arc.y) - 10) < 0.005 && Math.hypot(arc.x - 6, arc.y - 8) < 0.01, "snap to the cubic arc, not its chord");
    check(!nearestEdge({ x: 5, y: 5 }, circle, 0.5), "the chord inside a circle is not a target");
    check(!nearestEdge({ x: 4, y: 4 }, open, 0.5), "open lines have no closing edge");
    const on = snapPoint({ x: 9.2, y: 0.5 }, lines, 3, whole, near);
    check(on.at.x === 10 && on.at.y === 0 && on.x?.what === "end" && !on.grid, "before the lines and the grid");
    const tri = [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }];
    check(closesAt(tri, { x: 1, y: 1 }, 2) === tri[0] && !closesAt(tri, { x: 3, y: 1 }, 2) && !closesAt(tri.slice(0, 2), { x: 0, y: 0 }, 2), "closes near the first point, once there are three");
  }

  // guidelines, and a layer's settings copied to another (PiLight#186)
  {
    const S = await import("../src/lib/store");
    const G = await import("../src/lib/guides");
    const L = await import("../src/lib/layerSettings");
    let d: any = { layers: [], items: [] };
    d = G.placeGuide(d, "x", null, 50);
    check(G.placeGuide(d, "x", null, 50) === d && G.placeGuide(d, "y", null, null) === d, "no second one in the same place, none let go outside");
    d = G.placeGuide(d, "y", null, 20);
    check(JSON.stringify(d.guides) === '[{"axis":"x","at":50},{"axis":"y","at":20}]', "one each way");
    check(G.guideNear(d, { x: 50.5, y: 90 }, 1) === 0 && G.guideNear(d, { x: 52, y: 20.2 }, 3) === 1 && G.guideNear(d, { x: 60, y: 60 }, 1) === null, "the nearest one is grabbed");
    check(G.placeGuide(d, "x", 0, 50) === d && G.placeGuide(d, "x", 0, 70).guides![0].at === 70, "moved, or left as it was");
    const one = G.placeGuide(d, "x", 0, null);
    check(one.guides!.length === 1 && G.placeGuide(one, "y", 0, null).guides === undefined, "dragged off the work area it's gone");
    const a = { x: 100, y: 50 }, z = { x: 500, y: 350 };
    check(G.rulerAt({ x: 80, y: 200 }, a, z) === "x" && G.rulerAt({ x: 300, y: 360 }, a, z) === "y" && !G.rulerAt({ x: 80, y: 360 }, a, z) && !G.rulerAt({ x: 300, y: 200 }, a, z), "the rulers are beside the work area, not its corner");

    const cut = { ...S.makeLayer(0, { id: "a", name: "Cut", color: "#111111", speed: 7, powerMax: 90, passes: 3, mode: "line", cut: true, subs: [{ ...S.makeLayer(1, { id: "s", name: "Sub", mode: "fill", speed: 99 }), runLast: true }] as any }) };
    const fill = S.makeLayer(1, { id: "b", name: "Fill", color: "#222222", mode: "fill", enabled: false, locked: true, laserSource: "diode" });
    const pic = S.makeLayer(2, { id: "c", name: "Photo", mode: "image" });
    const doc: any = { layers: [cut, fill, pic], items: [{ id: "p", kind: "image", layerId: "c" }, { id: "v", kind: "vector", layerId: "b" }] };
    check(!L.canPaste(doc, "b") && L.pasteSettings(doc, "b") === doc, "nothing copied yet");
    L.copySettings(doc.layers, "a");
    const b = L.pasteSettings(doc, "b").layers[1];
    check(b.speed === 7 && b.powerMax === 90 && b.passes === 3 && b.mode === "line" && b.cut && b.laserSource === undefined, "every setting comes along, and what the copied layer doesn't have goes");
    check(b.id === "b" && b.name === "Fill" && b.color === "#222222" && b.enabled === false && b.locked && !b.subs, "it stays its own layer");
    check(!L.canPaste(doc, "c") && L.canPaste({ ...doc, items: [] }, "c"), "pictures keep an Image layer");
    const s = L.pasteSettings(doc, "a~s").layers[0].subs![0] as any;
    check(s.speed === 7 && s.id === "s" && s.runLast && !("color" in s && s.color === "#111111"), "onto a sub-layer, which still runs last");
    L.copySettings(doc.layers, "a~s");
    check(L.pasteSettings(doc, "b").layers[1].speed === 99 && !("runLast" in L.pasteSettings(doc, "b").layers[1]), "and from one");
    L.copySettings(doc.layers, "c");
    check(!L.canPaste(doc, "b") && L.canPaste(doc, "a"), "an Image layer's settings don't go on shapes");
  }

  {
    const { parsePathNodes } = await import("../src/lib/svg");
    check(parsePathNodes("M0 0 L8 0 L8 8 Z 4 5").length === 1, "stray numbers after close do not loop");
    check(parsePathNodes("M0 0 L8 0 L8").length === 1, "an incomplete segment keeps the valid prefix");
    check(JSON.stringify(parsePathNodes("M0 0 A5 5 0 015 5")) === JSON.stringify(parsePathNodes("M0 0 A5 5 0 0 1 5 5")), "compact arc flags");
  }
  console.log(failed ? `${failed} of ${checks} edit checks failed.` : `All ${checks} edit checks passed.`);
  process.exit(failed ? 1 : 0);
})();
