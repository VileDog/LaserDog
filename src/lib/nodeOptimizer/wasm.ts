// PiLight 1.2.0, src/lib/plugins/wasm.ts. See THIRD_PARTY_NOTICES.md.
// A plugin's compiled code (Rust and the like, as WebAssembly), beside its JavaScript in the same sandbox. It can't
// reach anything: the one thing it may ask for is to write in the plugin's log. Before it runs it's rewritten here, so
// that it counts its own work and lets PiLight stop it, and its memory has a limit: ending the thread isn't enough,
// because Safari's engine lets a WebAssembly loop run on after that (seen in the Mac's web view, 2026-12-24).

/** how much work between two looks at the clock, in instructions: some hundredths of a second */
const CHUNK = 20_000_000;
const PAGE = 65536;
/** the most that goes in or comes out of one call, bytes */
const MOST_DATA = 32 << 20;
/** what its functions for JavaScript are called: pilight_fn_<name> */
const PREFIX = "pilight_fn_";
const OWN = "pilight:tick";

const bad = (what: string) => new Error(`The plugin's WebAssembly can't be used: ${what}`);

class Out {
  private a = new Uint8Array(1 << 16);
  n = 0;
  private room(k: number) {
    if (this.n + k <= this.a.length) return;
    const b = new Uint8Array(Math.max(this.a.length * 2, this.n + k));
    b.set(this.a.subarray(0, this.n));
    this.a = b;
  }
  byte(...v: number[]) { this.room(v.length); for (const x of v) this.a[this.n++] = x; return this; }
  bytes(v: Uint8Array) { this.room(v.length); this.a.set(v, this.n); this.n += v.length; return this; }
  u32(v: number) { do { const b = v & 127; v >>>= 7; this.byte(v ? b | 128 : b); } while (v); return this; }
  /** a whole number that's filled in later (`set`), always five bytes */
  later() { this.byte(0x80, 0x80, 0x80, 0x80, 0); return this.n - 5; }
  set(at: number, v: number) { for (let i = 0; i < 5; i++) { this.a[at + i] = (v & 127) | (i < 4 ? 128 : 0); v >>>= 7; } }
  i32(v: number) { this.set(this.later(), v); return this; }
  name(s: string) { const b = new TextEncoder().encode(s); return this.u32(b.length).bytes(b); }
  done() { return this.a.slice(0, this.n); }
}

class In {
  constructor(readonly a: Uint8Array, public p = 0, readonly end = a.length) {}
  byte() { if (this.p >= this.end) throw bad("it's cut short."); return this.a[this.p++]; }
  u32() { let v = 0; for (let s = 0; s < 35; s += 7) { const b = this.byte(); v |= (b & 127) << s; if (b < 128) return v >>> 0; } throw bad("a number in it is too long."); }
  leb() { for (let i = 0; i < 10; i++) if (this.byte() < 128) return; throw bad("a number in it is too long."); }
  skip(k: number) { if (k > this.end - this.p) throw bad("it's cut short."); this.p += k; }
  take(k: number) { this.skip(k); return this.a.subarray(this.p - k, this.p); }
  name() { return new TextDecoder().decode(this.take(this.u32())); }
  rest() { return this.a.subarray(this.p, this.end); }
}

/** the order sections come in */
const ORDER = [1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 10, 11];
const VALUE = [0x7f, 0x7e, 0x7d, 0x7c, 0x70, 0x6f]; // i32, i64, f32, f64, funcref, externref

/** Check a WebAssembly file and put in the counting and the memory limit. Throws if there's anything in it PiLight
 *  doesn't know: what isn't known can't be counted. */
export function metered(file: Uint8Array, memory: number): { code: Uint8Array<ArrayBuffer>; names: string[] } {
  // it has to be right as it is, so that nothing in it can point at what's added below
  if (!WebAssembly.validate(file as Uint8Array<ArrayBuffer>)) throw bad("it isn't a WebAssembly file, or it needs something this computer doesn't have.");
  const r = new In(file, 8), sections = new Map<number, In>();
  while (r.p < r.end) {
    const id = r.byte(), size = r.u32(), at = r.p;
    r.skip(size);
    if (!id) continue; // names and the like
    if (!ORDER.includes(id)) throw bad(`it has a section PiLight doesn't know (${id}).`);
    sections.set(id, new In(file, at, at + size));
  }
  const count = (id: number) => sections.get(id)?.u32() ?? 0;
  const parts = new Map<number, Out>();
  const again = (id: number, n: number) => { const o = new Out().u32(n); parts.set(id, o); return o; };

  // ---- types: two more, () and (i32, i32, i32), for what's added
  const types = count(1), ty = sections.get(1);
  if (ty) {
    const from = ty.p;
    for (let i = 0; i < types; i++) {
      if (ty.byte() !== 0x60) throw bad("it uses garbage-collected types.");
      for (let half = 0; half < 2; half++) for (let n = ty.u32(); n > 0; n--) if (!VALUE.includes(ty.byte())) throw bad("it uses a kind of value PiLight doesn't take (build it without SIMD).");
    }
    ty.p = from;
  }
  again(1, types + 2).bytes(ty?.rest() ?? new Uint8Array()).byte(0x60, 0, 0, 0x60, 3, 0x7f, 0x7f, 0x7f, 0);

  // ---- imports: the log, or nothing
  let funcs = 0;
  const im = sections.get(2);
  if (im) {
    const n = im.u32(), from = im.p;
    for (let i = 0; i < n; i++) {
      const mod = im.name(), name = im.name(), kind = im.byte();
      if (mod !== "pilight" || name !== "log" || kind !== 0) throw bad(`it asks for ${mod}.${name}, which PiLight doesn't have.`.slice(0, 200));
      im.u32();
      funcs++;
    }
    im.p = from;
    again(2, n).bytes(im.rest());
  }
  const defined = count(3), fn = sections.get(3);
  funcs += defined;
  const TICK = funcs, COPY = funcs + 1, FILL = funcs + 2;
  again(3, defined + 3).bytes(fn?.rest() ?? new Uint8Array()).u32(types).u32(types + 1).u32(types + 1);

  // ---- tables: one more, holding the way back to PiLight
  const tables = count(4), tb = sections.get(4);
  if (tables > 4) throw bad("it has too many tables.");
  const to = again(4, tables + 1);
  for (let i = 0; i < tables; i++) {
    const kind = tb!.byte();
    if (kind !== 0x70 && kind !== 0x6f) throw bad("it has a kind of table PiLight doesn't take.");
    const flag = tb!.byte(), min = tb!.u32();
    if (flag > 1) throw bad("it has a kind of table PiLight doesn't take.");
    if (flag) tb!.u32();
    if (min > 100_000) throw bad("it has too big a table.");
    to.byte(kind, 1).u32(min).u32(min);
  }
  to.byte(0x70, 1, 1, 1);

  // ---- memory: held to the limit
  const me = sections.get(5), most = Math.floor(memory / PAGE);
  if (count(5) !== 1) throw bad("it has no memory of its own.");
  const flag = me!.byte(), min = me!.u32();
  if (flag > 1) throw bad("it has a kind of memory PiLight doesn't take (shared or 64-bit).");
  if (min > most) throw bad(`it wants more than ${memory >> 20} MB of memory.`);
  again(5, 1).byte(1).u32(min).u32(flag ? Math.min(most, me!.u32()) : most);

  // ---- globals: one more, the work left until the next look at the clock
  const globals = count(6), LEFT = globals;
  again(6, globals + 1).bytes(sections.get(6)?.rest() ?? new Uint8Array()).byte(0x7f, 1, 0x41).i32(CHUNK).byte(0x0b);

  // ---- exports
  const exports = count(7), ex = sections.get(7), names: string[] = [];
  let hasMemory = false;
  if (ex) {
    const from = ex.p;
    for (let i = 0; i < exports; i++) {
      const name = ex.name(), kind = ex.byte();
      ex.u32();
      if (name === OWN) throw bad("it has a name in it that's PiLight's.");
      if (kind === 2 && name === "memory") hasMemory = true;
      if (kind === 0 && name.startsWith(PREFIX)) names.push(name.slice(PREFIX.length));
    }
    ex.p = from;
  }
  if (!hasMemory) throw bad("it doesn't export its memory.");
  if (!names.length || names.length > 100 || names.some((n) => !/^[a-zA-Z]\w{0,60}$/.test(n) || n === "then")) throw bad(`it has no functions for the plugin (named ${PREFIX}…), or names that can't be used.`);
  again(7, exports + 1).bytes(ex!.rest()).name(OWN).byte(1).u32(tables);

  if (sections.has(8)) throw bad("it starts by itself (a start function).");
  if (sections.has(9)) again(9, count(9)).bytes(sections.get(9)!.rest());
  if (sections.has(12)) again(12, count(12));
  if (sections.has(11)) again(11, count(11)).bytes(sections.get(11)!.rest());

  // ---- code
  const co = sections.get(10), out = again(10, defined + 3);
  if (count(10) !== defined) throw bad("it has no code.");
  for (let i = 0; i < defined; i++) {
    const size = co!.u32(), body = new In(file, co!.p, co!.p + size);
    co!.skip(size);
    const w = new Out();
    rewrite(body, w, LEFT, TICK, COPY, FILL);
    out.u32(w.n).bytes(w.done());
  }
  const func = (w: Out) => { out.u32(w.n).bytes(w.done()); };
  // look at the clock: PiLight stops it there if its time is up
  func(new Out().byte(0, 0x41).i32(CHUNK).byte(0x24).u32(LEFT).byte(0x41, 0, 0x11).u32(types).u32(tables).byte(0x0b));
  // copying and filling memory, counted by how much
  for (const op of [[0x0a, 0, 0], [0x0b, 0]]) {
    const w = new Out().byte(0, 0x23).u32(LEFT).byte(0x20, 2, 0x41, 6, 0x76, 0x6b, 0x24).u32(LEFT).byte(0x23).u32(LEFT).byte(0x41, 0, 0x48, 0x04, 0x40, 0x10).u32(TICK).byte(0x0b);
    func(w.byte(0x20, 0, 0x20, 1, 0x20, 2, 0xfc, ...op, 0x0b));
  }

  const file2 = new Out().bytes(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  for (const id of ORDER) { const p = parts.get(id); if (p) file2.byte(id).u32(p.n).bytes(p.done()); }
  return { code: file2.done(), names };
}

/** One function's code, with its work counted where it begins and at the top of every loop. */
function rewrite(r: In, w: Out, LEFT: number, TICK: number, COPY: number, FILL: number) {
  // locals
  const from = r.p;
  let locals = 0;
  for (let n = r.u32(); n > 0; n--) { locals += r.u32(); if (!VALUE.includes(r.byte())) throw bad("it uses a kind of value PiLight doesn't take (build it without SIMD)."); }
  if (locals > 10_000) throw bad("a function in it is too big.");
  w.bytes(r.a.subarray(from, r.p));

  // blocks we're in: a loop (or the function) has its own count, a plain block adds to the one round it
  const counts: { at: number; n: number }[] = [], blocks: (0 | 1)[] = [];
  const count = () => {
    w.byte(0x23).u32(LEFT).byte(0x41);
    counts.push({ at: w.later(), n: 0 });
    w.byte(0x6b, 0x24).u32(LEFT).byte(0x23).u32(LEFT).byte(0x41, 0, 0x48, 0x04, 0x40, 0x10).u32(TICK).byte(0x0b);
  };
  const close = () => { const c = counts.pop()!; w.set(c.at, Math.min(c.n + 1, CHUNK)); };
  blocks.push(1);
  count();
  while (blocks.length) {
    const at = r.p, op = r.byte();
    counts[counts.length - 1].n++;
    if (op === 0x02 || op === 0x03 || op === 0x04) {
      r.leb();
      w.bytes(r.a.subarray(at, r.p));
      blocks.push(op === 0x03 ? 1 : 0);
      if (op === 0x03) count();
      continue;
    }
    if (op === 0x0b) { if (blocks.pop()) close(); w.byte(op); continue; }
    if (op <= 0x01 || op === 0x05 || op === 0x0f || op === 0x1a || op === 0x1b || (op >= 0x45 && op <= 0xc4) || op === 0xd1) { /* nothing after it */ }
    else if (op === 0x0c || op === 0x0d || op === 0x10 || (op >= 0x20 && op <= 0x26) || op === 0x41 || op === 0x42 || op === 0xd0 || op === 0xd2) r.leb();
    else if (op === 0x0e) for (let n = r.u32() + 1; n > 0; n--) r.leb();
    else if (op === 0x11) { r.leb(); r.leb(); }
    else if (op === 0x1c) for (let n = r.u32(); n > 0; n--) r.byte();
    else if (op >= 0x28 && op <= 0x3e) { if (r.u32() >= 32) throw bad("it uses more than one memory."); r.leb(); }
    else if (op === 0x3f || op === 0x40) r.byte();
    else if (op === 0x43) r.skip(4);
    else if (op === 0x44) r.skip(8);
    else if (op === 0xfc) {
      const sub = r.u32();
      if (sub === 10) { r.skip(2); w.byte(0x10).u32(COPY); continue; }
      if (sub === 11) { r.skip(1); w.byte(0x10).u32(FILL); continue; }
      if (sub > 7) throw bad(`it uses an instruction PiLight doesn't take (fc ${sub.toString(16)}).`);
    } else throw bad(`it uses an instruction PiLight doesn't take (${op.toString(16)}).`);
    w.bytes(r.a.subarray(at, r.p));
  }
}

// ---------------------------------------------------------------- running it

/** What goes in and comes out: bytes, text, a value as JSON, numbers (f64) or one number; or what went wrong */
export const KINDS = { bytes: 0, text: 1, json: 2, numbers: 3, error: 4, number: 5 } as const;
export type Kind = keyof typeof KINDS;
export type Value = { kind: number; data: Uint8Array | string | number };

/** wraps a function of PiLight's as one WebAssembly takes in a table: (import "a" "t" (func)) (export "t" (func 0)) */
const WRAP = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 2, 7, 1, 1, 0x61, 1, 0x74, 0, 0, 7, 5, 1, 1, 0x74, 0, 0]);

interface Exports { memory: WebAssembly.Memory; pilight_alloc(n: number): number; pilight_free(p: number, n: number): void; [k: string]: unknown }

export class Native {
  private run: Exports | null = null;
  private why = "";
  private logged = 0;
  private constructor(private module: WebAssembly.Module, readonly names: string[], private tick: () => void, private log: (kind: "info" | "error", text: string) => void) {}

  /** `tick` is called every so often while it works, and throws to stop it. */
  static async create(file: Uint8Array, memory: number, tick: () => void, log: (kind: "info" | "error", text: string) => void) {
    const { code, names } = metered(file, memory);
    return new Native(await WebAssembly.compile(code), names, tick, log);
  }

  private start(): Exports {
    const x: Exports = new WebAssembly.Instance(this.module, {
      pilight: {
        log: (kind: number, at: number, n: number) => {
          this.tick();
          const text = new TextDecoder().decode(new Uint8Array(x.memory.buffer, at >>> 0, Math.min(n >>> 0, 8000)));
          if (kind === 2) this.why = text; // why it's about to stop
          else if (++this.logged <= 100) this.log(kind === 1 ? "error" : "info", text);
        },
      },
    }).exports as unknown as Exports;
    (x[OWN] as unknown as WebAssembly.Table).set(0, new WebAssembly.Instance(new WebAssembly.Module(WRAP), { a: { t: this.tick } }).exports.t as () => void);
    if (typeof x.pilight_alloc !== "function" || typeof x.pilight_free !== "function") throw bad("pilight_alloc or pilight_free is missing.");
    if (typeof x._initialize === "function") (x._initialize as () => void)(); // C++ sets itself up here
    return x;
  }

  /** Call one of its functions. After anything goes wrong inside, the next call starts it afresh. */
  call(name: string, args: Value[]): Value {
    if (!this.names.includes(name)) throw new Error(`The plugin's WebAssembly has no function “${name.slice(0, 60)}”.`);
    const data = args.map((a) => (typeof a.data === "string" ? new TextEncoder().encode(a.data) : typeof a.data === "number" ? new Uint8Array(new Float64Array([a.data]).buffer) : a.data));
    // how many; then each: its kind, its length and its bytes, on multiples of 8
    const size = 8 + data.reduce((s, d) => s + 8 + ((d.length + 7) & ~7), 0);
    if (size > MOST_DATA) throw new Error("That's too much data for one call.");
    this.why = "";
    this.logged = 0;
    try {
      const x = (this.run ??= this.start());
      const at = x.pilight_alloc(size) >>> 0;
      if (at & 7) throw new Error("pilight_alloc must give multiples of 8.");
      const view = new DataView(x.memory.buffer, at, size), all = new Uint8Array(x.memory.buffer, at, size);
      view.setUint32(0, args.length, true);
      let p = 8;
      data.forEach((d, i) => { view.setUint32(p, args[i].kind, true); view.setUint32(p + 4, d.length, true); all.set(d, p + 8); p += 8 + ((d.length + 7) & ~7); });
      const back = (x[PREFIX + name] as (p: number, n: number) => number)(at, size) >>> 0;
      const [kind, n] = new Uint32Array(x.memory.buffer.slice(back, back + 8));
      if (n > MOST_DATA) throw new Error("That's too much data for one call.");
      const got = new Uint8Array(x.memory.buffer, back + 8, n).slice();
      x.pilight_free(back, 8 + n);
      const text = () => new TextDecoder().decode(got);
      if (kind === KINDS.error) throw new Told(text());
      if (kind === KINDS.number || kind === KINDS.numbers) {
        if (n % 8 || (kind === KINDS.number && n !== 8)) throw new Error("the numbers it gave back are cut short.");
        return { kind, data: kind === KINDS.number ? new Float64Array(got.buffer)[0] : got };
      }
      if (kind > KINDS.json) throw new Error("what it gave back isn't of a known kind.");
      return { kind, data: kind === KINDS.bytes ? got : text() };
    } catch (e) {
      if (e instanceof Told) throw new Error(e.message.slice(0, 2000));
      this.run = null;
      const why = this.why || (e instanceof WebAssembly.RuntimeError ? "it stopped part-way: a mistake in it, or it used too much memory." : e instanceof Error ? e.message : String(e));
      throw new Error(`${name}: ${why}`.slice(0, 2000));
    }
  }
}
/** An error its code gives back in the ordinary way: it can go on */
class Told extends Error {}
