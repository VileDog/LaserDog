// Checks the AI's add_text and edit_text tools, horizontal and vertical: what they store in the text's settings,
// and where each letter is drawn (vertical text: upright letters down columns, left to right, or right to left for
// Chinese, Japanese or Korean; alignment = top / middle / bottom). Tauri's calls and the drawing canvas are stood in
// for: the canvas records each fillText, and tracing a picture gives back its frame. Run with `npm run test-text`.
type Drawn = { ch: string; x: number; y: number; align: string };
let drawn: Drawn[] = [];
const PNG = "iVBORw0KGgo=";
const read: string[] = [];
const fontPx = (font: string) => Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 10);
function fakeCanvas() {
  const ctx: any = {
    font: "10px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic",
    fillStyle: "#000",
    fillRect() {},
    measureText(t: string) { return { width: Array.from(t).length * fontPx(ctx.font) * 0.6 }; },
    fillText(t: string, x: number, y: number) {
      if (ctx.fillStyle !== "#000") return;
      // a whole line is drawn at once when there's no letter spacing: split it as measureText would
      let at = x;
      for (const ch of Array.from(t)) { drawn.push({ ch, x: at, y, align: ctx.textAlign }); at += fontPx(ctx.font) * 0.6; }
    },
  };
  return { width: 0, height: 0, getContext: () => ctx, toDataURL: () => "data:image/png;base64," };
}
const invoke = async (cmd: string, a: any) => {
  if (cmd === "trace_png") return [{ closed: true, pts: [{ x: a.x, y: a.y }, { x: a.x + a.w, y: a.y }, { x: a.x + a.w, y: a.y + a.h }, { x: a.x, y: a.y + a.h }] }];
  if (cmd === "fit_curves") return a.paths;
  if (cmd === "read_file_b64") { read.push(a.path); return PNG; }
  if (cmd === "import_image") return { id: "img1", w: 400, h: 200 };
  return null;
};
Object.assign(globalThis, {
  // pictures never load here: they're kept as they came
  Image: class { onerror?: () => void; set src(_: string) { setTimeout(() => this.onerror?.()); } },
  document: { createElement: () => fakeCanvas() },
  window: Object.assign(globalThis, {
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } },
  }),
});

let failed = 0;
let checks = 0;
function check(ok: unknown, what: string) {
  checks++;
  if (!ok) { failed++; console.error(`✗ ${what}`); }
}
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

(async () => {
  const S = await import("../src/lib/store");
  const { runTool } = await import("../src/lib/mcp");
  const item = (id: string) => S.getState().doc.items.find((i) => i.id === id) as any;
  const add = async (a: Record<string, unknown>) => {
    drawn = [];
    const r = (await runTool("add_text", { x: 10, y: 10, size: 10, ...a })) as { id: string };
    return { id: r.id, drawn: drawn.slice() };
  };
  const at = (d: Drawn[], ch: string) => d.find((g) => g.ch === ch)!;

  // horizontal (the default): no orientation stored, letters along a line
  {
    const { id, drawn: d } = await add({ text: "AB" });
    check(item(id).text.orientation === undefined, "horizontal text stores no orientation");
    check(near(at(d, "A").y, at(d, "B").y) && at(d, "B").x > at(d, "A").x, "horizontal letters go left to right on one line");
  }

  // vertical: stored, letters upright one under the other, lines as columns left to right
  {
    const { id, drawn: d } = await add({ text: "AB\nCDE", orientation: "vertical" });
    check(item(id).text.orientation === "vertical", "add_text stores orientation vertical");
    check(d.length === 5 && d.every((g) => g.align === "center"), "vertical text draws each letter on its own, centered in its column");
    check(near(at(d, "A").x, at(d, "B").x) && at(d, "B").y > at(d, "A").y, "vertical letters go down a column");
    check(at(d, "C").x > at(d, "A").x, "vertical columns go left to right");
    check(near(at(d, "A").y, at(d, "C").y), "vertical text aligned left starts its columns at the top");
  }

  // vertical alignment: center = middle, right = bottom
  {
    const mid = (await add({ text: "AB\nCDE", orientation: "vertical", align: "center" })).drawn;
    const bot = (await add({ text: "AB\nCDE", orientation: "vertical", align: "right" })).drawn;
    const step = at(mid, "D").y - at(mid, "C").y;
    check(near(at(mid, "A").y - at(mid, "C").y, step / 2), "align center puts a shorter column in the middle");
    check(near(at(bot, "B").y, at(bot, "E").y), "align right puts a shorter column at the bottom");
  }

  // Chinese: columns right to left
  {
    const { drawn: d } = await add({ text: "开门\n营业中", orientation: "vertical" });
    check(at(d, "开").x > at(d, "营").x, "Chinese vertical text runs its columns right to left");
    check(near(at(d, "开").y, at(d, "营").y), "Chinese columns start at the top too");
  }

  // something that isn't "vertical" stays horizontal
  {
    const { id } = await add({ text: "AB", orientation: "sideways" });
    check(item(id).text.orientation === undefined, "an unknown orientation is left out");
  }

  // choosing a font: the text shows in it, and nothing changes until it's picked (PiLight#175)
  {
    const A = await import("../src/lib/actions/text");
    const { id } = await add({ text: "Hi", font: "Arial" });
    const was = item(id);
    await A.tryFont(id, "Georgia");
    check(item(id).text.font === "Georgia", "trying a font shows the text in it");
    await Promise.all([A.tryFont(id, "Verdana"), A.tryFont(id, "Courier New")]);
    check(item(id).text.font === "Courier New", "running past fonts ends on the last one");
    await Promise.all([A.tryFont(id, "Verdana"), A.tryFont(id, null)]);
    check(item(id) === was, "closing the list puts the text back, also with one on its way");
    await A.tryFont(id, "Georgia");
    void A.tryFont(id, null);
    await A.patchText(id, { font: "Georgia" });
    check(item(id).text.font === "Georgia", "picking it changes the text");
    S.undo();
    check(item(id).text.font === "Arial", "…as one undo step");
    S.redo();
  }

  // edit_text switches it either way
  {
    const { id } = await add({ text: "AB" });
    await runTool("edit_text", { id, orientation: "vertical" });
    check(item(id).text.orientation === "vertical", "edit_text turns a text vertical");
    await runTool("edit_text", { id, orientation: "horizontal" });
    check(item(id).text.orientation === undefined, "edit_text turns it back to horizontal");
    await runTool("edit_text", { id, size: 12 });
    check(item(id).text.orientation === undefined && item(id).text.size === 12, "edit_text without orientation leaves it alone");
  }

  // pictures: placed and sized as asked, only on image layers, only from a full path on this computer
  {
    const before = S.getState().doc.items.length;
    const r = (await runTool("add_picture", { path: "/tmp/a b.png", x: 5, y: 7, width: 40 })) as { id: string; layer_id: string };
    const p = item(r.id);
    check(read.join() === "/tmp/a b.png" && p.kind === "image" && p.name === "a b.png", "add_picture reads the file");
    check(near(p.x, 5) && near(p.y, 7) && near(p.w, 40) && near(p.h, 20), "add_picture places it and keeps its proportions");
    check(S.getState().doc.layers.find((l) => l.id === r.layer_id)?.mode === "image", "add_picture uses an image layer");
    const q = item(((await runTool("add_picture", { data: "data:image/png;base64," + PNG, x: 50, y: 60, anchor: "center", width: 30, height: 30 })) as { id: string }).id);
    check(near(q.x, 35) && near(q.y, 45) && near(q.w, 30) && near(q.h, 30) && read.length === 1, "add_picture takes data, centered, both sizes");
    check(S.getState().doc.items.length === before + 2, "one object each");
    const line = S.getState().doc.layers.find((l) => l.mode !== "image")!;
    const bad: [Record<string, unknown>, string][] = [
      [{}, "nothing given"], [{ path: "/a.png", data: PNG }, "both given"], [{ path: "a.png" }, "not a full path"], [{ path: "/etc/passwd" }, "not a picture"],
      [{ path: "\\\\server\\share\\a.png" }, "a network path"], [{ path: "//server/share/a.png" }, "a network path with slashes"], [{ data: "aGVsbG8=" }, "data that isn't a picture"],
      [{ path: "/a.png", layer_id: line.id }, "a layer that isn't for pictures"], [{ path: "/a.png", width: 0 }, "no width"],
    ];
    for (const [args, what] of bad) check(await runTool("add_picture", args).then(() => false, () => true), `add_picture refuses ${what}`);
    check(read.length === 1 && S.getState().doc.items.length === before + 2, "what's refused isn't read or added");
  }

  // the tool list offers it on both tools
  {
    const tools = (await import("../src/lib/mcpTools.json")).default as { name: string; inputSchema: { properties: Record<string, { enum?: string[] }> } }[];
    for (const n of ["add_text", "edit_text"]) {
      const o = tools.find((t) => t.name === n)?.inputSchema.properties.orientation;
      check(o && o.enum?.join() === "horizontal,vertical", `${n} lists orientation horizontal / vertical`);
    }
  }

  if (failed) { console.error(`${failed} of ${checks} text checks failed.`); process.exit(1); }
  console.log(`All ${checks} text checks passed.`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
