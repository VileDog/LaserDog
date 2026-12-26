// Keys used on the design canvas (the menus' shortcuts come from the Rust
// menu builder). The canvas reads toolKeys / actionKeys, so these lists are what it does.
// Preferences ▸ Editor ▸ Keyboard shortcuts: LightBurn swaps in LightBurn's keys (from its hotkey list, 1.x docs):
// single keys align (L R T B C E), P centers, , and . rotate; ⌘/Ctrl + L R E T ` pick the drawing tools. The menu's own LightBurn keys are in menu.rs (LIGHTBURN_KEYS). The laser keys stay as they are.
import type { Tool } from "./store";
import { t } from "./i18n";

export const TOOL_KEYS: Record<string, Tool> = {
  v: "select", n: "node", f: "freehand", x: "eraser", b: "pen", r: "rect", e: "ellipse", o: "polygon", s: "star", l: "line", t: "text", h: "pan", m: "measure",
};

/** Single keys on the canvas that run a command (like the tool keys: never while typing in a field).
 *  P = Center on Work Area, as LightBurn (the user, 2026-12-05: Polygon moved to O); C does it too. */
export const ACTION_KEYS: Record<string, { id: string; what: string }> = {
  p: { id: "arrange.centerBed", what: "Center the selection on the work area" },
  c: { id: "arrange.centerBed", what: "Center the selection on the work area" },
};

/** LightBurn: these single keys run commands (and the tools on L R T B E lose their keys) */
export const LB_ACTION_KEYS: Record<string, { id: string; what: string }> = {
  l: { id: "arrange.alignLeft", what: "Align left" },
  r: { id: "arrange.alignRight", what: "Align right" },
  t: { id: "arrange.alignTop", what: "Align top" },
  b: { id: "arrange.alignBottom", what: "Align bottom" },
  c: { id: "arrange.alignHCenter", what: "Align centers horizontally (in a column)" },
  e: { id: "arrange.alignVCenter", what: "Align centers vertically (in a row)" },
  p: { id: "arrange.centerBed", what: "Center the selection on the work area" },
  ".": { id: "arrange.rotateCW", what: "Rotate 90° clockwise" },
  ",": { id: "arrange.rotateCCW", what: "Rotate 90° counter-clockwise" },
};
/** LightBurn: Alt + arrow (and PgUp / PgDn for the centers) aligns the selected shapes (PiLight's Alt + arrow nudge 0.1 mm gives way; nodes still nudge) */
export const LB_ALT_ARROWS: Record<string, { id: string; what: string }> = {
  ArrowLeft: { id: "arrange.alignLeft", what: "Align left" },
  ArrowRight: { id: "arrange.alignRight", what: "Align right" },
  ArrowUp: { id: "arrange.alignTop", what: "Align top" },
  ArrowDown: { id: "arrange.alignBottom", what: "Align bottom" },
  // LightBurn's "vertical center" is the vertical line through a shape's middle: Align Vertical Centers (Alt + PgUp,
  // ⌥ + fn + ↑ on a Mac keyboard) stacks them in a column, which is PiLight's Align Centers Horizontally
  PageUp: { id: "arrange.alignHCenter", what: "Align centers horizontally (in a column)" },
  PageDown: { id: "arrange.alignVCenter", what: "Align centers vertically (in a row)" },
};
/** LightBurn: Shift + > / < rotate 45° (its ⌘ / Ctrl + . 10° step is left out: ⌘. is Stop) */
export const LB_SHIFT_KEYS: Record<string, { id: string; what: string }> = {
  ">": { id: "arrange.rotate45CW", what: "Rotate 45° clockwise" },
  "<": { id: "arrange.rotate45CCW", what: "Rotate 45° counter-clockwise" },
};
/** LightBurn: ⌘ / Ctrl + key picks a tool */
export const LB_TOOL_KEYS: Record<string, Tool> = { l: "line", r: "rect", e: "ellipse", t: "text", "`": "node" };
/** ⌘ / Ctrl + key zooms (both styles; LightBurn's keys too) */
export const ZOOM_KEYS: Record<string, { id: string; what: string }> = {
  "=": { id: "view.zoomIn", what: "Zoom in" },
  "-": { id: "view.zoomOut", what: "Zoom out" },
  "0": { id: "view.zoomFit", what: "Zoom to the work area" },
  // ⇧⌘0 / LightBurn's ⇧⌘A (Zoom to Selection) are menu keys (menu.rs)
};

export const toolKeys = (lightburn: boolean): Record<string, Tool> =>
  lightburn ? Object.fromEntries(Object.entries(TOOL_KEYS).filter(([k]) => !LB_ACTION_KEYS[k])) : TOOL_KEYS;
export const actionKeys = (lightburn: boolean) => (lightburn ? LB_ACTION_KEYS : ACTION_KEYS);

/** A tool's key for its button's tooltip ("R", "⌘R"), from every command's keys (store `keyMap`), or "" when it has none. */
export function toolKeyLabel(tool: Tool, keys: Record<string, string[]>): string {
  const a = keys[`tool.${tool}`]?.[0];
  return a ? prettyKey(a, isMac) : "";
}

/** A tooltip with the key after it, when there is one. */
export const tipKey = (label: string, key: string) => (key ? t("{label} ({key})", { label, key }) : label);

const TOOL_NAMES: Record<string, string> = {
  select: "Select & move", node: "Edit nodes", nodeAdd: "Add nodes", nodeDelete: "Delete nodes", nodeCut: "Scissors", eraser: "Eraser", freehand: "Freehand pen", pen: "Curves", rect: "Rectangle", ellipse: "Ellipse", polygon: "Polygon",
  star: "Star", line: "Line / polyline", text: "Text", pan: "Pan", measure: "Measure",
};

/** Laser shortcuts. They have no menu (the Laser panel has the buttons), so
 *  the app listens for them itself; keep them for keyboard-only use. */
export const LASER_KEYS: { accel: string; key: string; id: string; what: string }[] = [
  { accel: "CmdOrCtrl+K", key: "k", id: "laser.connect", what: "Connect" },
  { accel: "CmdOrCtrl+F", key: "f", id: "laser.frame", what: "Frame the job" },
  { accel: "CmdOrCtrl+Enter", key: "Enter", id: "laser.start", what: "Start the job" },
  { accel: "CmdOrCtrl+P", key: "p", id: "laser.pause", what: "Pause / resume" },
  { accel: "CmdOrCtrl+.", key: ".", id: "laser.stop", what: "Stop" },
];
export const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
/** The Mac's error ("No route to host") when its Local Network permission keeps an app off the network. It gives the same one for a
 *  laser that's off, so this only says it may be that. */
export const maybeNoLocalNetwork = (why: string, mac = isMac): boolean => mac && /\(os error 65\)/.test(why);
export const isWindows = typeof navigator !== "undefined" && /^Win/.test(navigator.platform);

/** The laser shortcut a key press means, if any. */
export function laserKey(e: KeyboardEvent): string | null {
  if (e.shiftKey || e.altKey || !(isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return null;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  return LASER_KEYS.find((x) => x.key === k)?.id ?? null;
}


/** "CmdOrCtrl+Shift+S" → "⌘⇧S" on a Mac, "Ctrl+Shift+S" elsewhere. */
export function prettyKey(accel: string, mac: boolean): string {
  if (!mac) return accel.replace("CmdOrCtrl", "Ctrl").replace("Cmd", "Ctrl");
  const map: Record<string, string> = {
    CmdOrCtrl: "⌘", Cmd: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Enter: "↩", Left: "←", Right: "→", Up: "↑", Down: "↓",
    Escape: "Esc", Backspace: "⌫", Delete: "⌦", PageUp: "PgUp", PageDown: "PgDn", Tab: "⇥",
  };
  // modifiers in the Mac menus' order (⌃⌥⇧⌘), then the key: "CmdOrCtrl+Shift+Z" → "⇧⌘Z"
  const order = "⌃⌥⇧⌘";
  const parts = accel.split("+").map((p) => map[p] ?? p);
  const mods = parts.slice(0, -1).sort((x, y) => order.indexOf(x) - order.indexOf(y));
  return [...mods, parts[parts.length - 1]].join("");
}

// ---- searching Tools ▸ Keyboard Shortcuts by a typed key ("cmd+u", "ctrl shift s", "alt left", "⌘U", "pgup")

/** a key's other names, all to one: ↩ / return → enter, ← → left, page up → pgup, … */
const KEY_NAMES: Record<string, string> = {
  "↩": "enter", return: "enter", "←": "left", "→": "right", "↑": "up", "↓": "down", arrowleft: "left", arrowright: "right",
  arrowup: "up", arrowdown: "down", pageup: "pgup", pagedown: "pgdn", escape: "esc", "⌫": "backspace", del: "delete",
  period: ".", dot: ".", comma: ",", slash: "/", backtick: "`", grave: "`", plus: "=", equals: "=", minus: "-",
};
const MOD_NAMES: Record<string, string> = {
  "⌘": "cmd", cmd: "cmd", command: "cmd", meta: "cmd", super: "cmd", win: "cmd",
  "⌃": "ctrl", ctrl: "ctrl", control: "ctrl", "⌥": "alt", alt: "alt", option: "alt", opt: "alt", "⇧": "shift", shift: "shift",
};
type Combo = { mods: Set<string>; key: string };
/** > and < are Shift + . and , (as the canvas reads them) */
function combo(mods: string[], key: string): Combo {
  let k = key.toLowerCase();
  k = KEY_NAMES[k] ?? k;
  const m = new Set(mods);
  if (k === ">" || k === "<") { m.add("shift"); k = k === ">" ? "." : ","; }
  return { mods: m, key: k };
}
/** One key as the list shows it ("⇧⌘U", "⌥PgUp", "Ctrl+Shift+S", "L") → modifiers and key. */
function shownCombo(s: string, mac: boolean): Combo | null {
  s = s.trim();
  if (!s || /\s/.test(s)) return null; // "Space + drag", "Arrow keys": not one key
  if (mac) {
    let i = 0;
    while (i < s.length - 1 && MOD_NAMES[s[i]]) i++;
    return combo([...s.slice(0, i)].map((c) => MOD_NAMES[c]), s.slice(i));
  }
  const parts = s.split("+");
  const key = parts.pop() || "+";
  return combo(parts.map((p) => MOD_NAMES[p.toLowerCase()] ?? p.toLowerCase()), key);
}
/** What was typed in the search → modifiers and key, or null when it isn't a key ("weld", "zoom in"). */
export function typedCombo(q: string, mac: boolean): Combo | null {
  // ⌘U, ⌥←: the symbols are words of their own
  const words = q.toLowerCase().replace(/[⌘⌃⌥⇧]/g, (c) => ` ${c} `).split(/[\s+]+/).filter(Boolean);
  if (!words.length) return null;
  const mods: string[] = [];
  for (const w of words.slice(0, -1)) {
    const m = MOD_NAMES[w];
    if (!m) return null;
    // Ctrl is the command key off the Mac (and ⌘ on a Mac); "cmd" off the Mac means Ctrl
    mods.push(m === "cmd" && !mac ? "ctrl" : m);
  }
  const last = words[words.length - 1];
  if (MOD_NAMES[last]) return null; // still typing ("cmd+")
  // a lone word is a key only if it's one character or a key's name ("pgup", "esc"), so "weld" stays a word search
  if (!mods.length && last.length > 1 && !KEY_NAMES[last] && !["enter", "esc", "delete", "backspace", "space", "tab", "pgup", "pgdn", "left", "right", "up", "down"].includes(last)) return null;
  return combo(mods, last);
}
/** Does a row's keys ("L / ⌥←", "⇧⌘U") include the typed key? On a Mac a typed Ctrl also finds ⌘ (LightBurn's docs say Ctrl). */
export function keysMatch(keys: string, typed: Combo, mac: boolean): boolean {
  return keys.split(" / ").some((one) => {
    const c = shownCombo(one, mac);
    if (!c || c.key !== typed.key) return false;
    const want = new Set([...typed.mods].map((m) => (mac && m === "ctrl" && !c.mods.has("ctrl") && !typed.mods.has("cmd") ? "cmd" : m)));
    return want.size === c.mods.size && [...want].every((m) => c.mods.has(m));
  });
}

// ---- Customize Shortcuts (Preferences): every command's keys, the style's with the user's own over them

/** Commands that have a key but no menu item of their own, with what they're called. */
export const EXTRA_COMMANDS: Record<string, string> = {
  "tool.select": t("Select & move"), "tool.node": t("Edit nodes"), "tool.nodeAdd": t("Add nodes"), "tool.nodeDelete": t("Delete nodes"), "tool.nodeCut": t("Scissors"), "tool.eraser": t("Eraser"), "tool.freehand": t("Freehand pen"), "tool.pen": t("Curves"), "tool.rect": t("Rectangle"),
  "tool.ellipse": t("Ellipse"), "tool.polygon": t("Polygon"), "tool.star": t("Star"), "tool.line": t("Line / polyline"), "tool.text": t("Text"),
  "tool.pan": t("Pan"), "tool.measure": t("Measure"),
  "arrange.rotateCCW": t("Rotate 90° counter-clockwise"), "arrange.rotate45CW": t("Rotate 45° clockwise"),
  "arrange.rotate45CCW": t("Rotate 45° counter-clockwise"),
  "view.zoomIn": t("Zoom in"), "view.zoomOut": t("Zoom out"), "view.zoomFit": t("Zoom to the work area"), "view.units": t("Switch mm / inches"),
  "laser.connect": t("Connect"), "laser.disconnect": t("Disconnect"), "laser.home": t("Home"), "laser.frame": t("Frame the job"),
  "laser.start": t("Start the job"), "laser.pause": t("Pause / resume"), "laser.stop": t("Stop"),
};

/** The headings commands are listed under, by the start of their id. */
export const COMMAND_GROUPS: Record<string, string> = {
  file: t("File"), edit: t("Edit"), arrange: t("Arrange"), tools: t("Tools"), tool: t("Drawing tools"), view: t("View"),
  laser: t("Laser"), help: t("Help"), app: t("LaserDog"),
};

/** Every command a key can be given: the menus' items (their labels, in the interface language) and the ones with no
 *  menu item, in menu order. Cut, Copy and Paste are the system's. */
/** Menu items that never need a key (the user, 2026-12-15: About PiLight), left out of Customize Shortcuts. */
const NO_KEY = new Set(["app.about"]);

export function commandList(menuItems: [string, string, string][]): { id: string; name: string; group: string }[] {
  const order = Object.keys(COMMAND_GROUPS);
  const list = [
    ...menuItems.filter(([id]) => !NO_KEY.has(id)).map(([id, name]) => ({ id, name })),
    ...Object.entries(EXTRA_COMMANDS).filter(([id]) => !menuItems.some(([m]) => m === id)).map(([id, name]) => ({ id, name })),
  ].map((c) => ({ ...c, group: COMMAND_GROUPS[c.id.split(".")[0]] ?? t("Other") }));
  return list.sort((x, y) => order.indexOf(x.id.split(".")[0]) - order.indexOf(y.id.split(".")[0]));
}

/** "CmdOrCtrl+Shift+K" written one way whatever wrote it: ⌘ is CmdOrCtrl on a Mac and Ctrl elsewhere, modifiers in
 *  one order (Ctrl, CmdOrCtrl, Alt, Shift), letters capital. */
export function normAccel(a: string, mac = isMac): string {
  const parts = a.split("+");
  let key = parts.pop() || "+";
  if (key === "" && a.endsWith("+")) key = "+";
  const mods = new Set<string>();
  for (const m of parts) {
    const l = m.toLowerCase();
    if (l === "cmdorctrl" || l === "commandorcontrol") mods.add("CmdOrCtrl");
    else if (l === "cmd" || l === "command" || l === "super" || l === "meta") mods.add(mac ? "CmdOrCtrl" : "Super");
    else if (l === "ctrl" || l === "control") mods.add(mac ? "Ctrl" : "CmdOrCtrl");
    else if (l === "alt" || l === "option") mods.add("Alt");
    else if (l === "shift") mods.add("Shift");
  }
  if (key.length === 1) key = key.toUpperCase();
  const NAMES: Record<string, string> = { return: "Enter", esc: "Escape", arrowleft: "Left", arrowright: "Right", arrowup: "Up", arrowdown: "Down", pgup: "PageUp", pgdn: "PageDown" };
  key = NAMES[key.toLowerCase()] ?? key;
  return [...["Ctrl", "CmdOrCtrl", "Super", "Alt", "Shift"].filter((m) => mods.has(m)), key].join("+");
}

const CODE_KEYS: Record<string, string> = {
  Minus: "-", Equal: "=", Comma: ",", Period: ".", Slash: "/", Backquote: "`", BracketLeft: "[", BracketRight: "]", Semicolon: ";",
  Quote: "'", Backslash: "\\", ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down", Enter: "Enter",
  NumpadEnter: "Enter", Space: "Space", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Escape: "Escape", Home: "Home",
  End: "End", PageUp: "PageUp", PageDown: "PageDown", Insert: "Insert",
};

let keyboardLayout: Map<string, string> | null = null;
const readKeyboardLayout = () => {
  const keyboard = typeof navigator !== "undefined" ? (navigator as { keyboard?: { getLayoutMap?: () => Promise<Map<string, string>> } }).keyboard : undefined;
  keyboard?.getLayoutMap?.().then((map) => { keyboardLayout = map; }).catch(() => {});
};
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  readKeyboardLayout();
  window.addEventListener("focus", readKeyboardLayout);
}

function shortcutLetter(code: string, key?: string): string {
  if (key && /^[a-z]$/i.test(key)) return key.toUpperCase();
  const mapped = keyboardLayout?.get(code);
  return mapped && /^[a-z]$/i.test(mapped) ? mapped.toUpperCase() : code[3];
}

/** A key press as a shortcut, using the active keyboard layout when available. */
export function accelFromEvent(e: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"> & { key?: string }, mac = isMac): string | null {
  const c = e.code;
  const key = /^Key[A-Z]$/.test(c) ? shortcutLetter(c, e.key) : /^Digit\d$/.test(c) ? c[5] : /^Numpad\d$/.test(c) ? c[6] : /^F\d{1,2}$/.test(c) ? c : CODE_KEYS[c];
  if (!key) return null;
  if (!mac && e.metaKey) return null; // the Windows key is the system's
  const mods = [mac && e.ctrlKey && "Ctrl", (mac ? e.metaKey : e.ctrlKey) && "CmdOrCtrl", e.altKey && "Alt", e.shiftKey && "Shift"].filter(Boolean);
  return [...mods, key].join("+");
}

/** Does a key go on the menus (⌘ / Ctrl / Alt, or a function key)? Others (R, Shift + R) work on the design only,
 *  so they never stop typing in a field. Same rule as menu.rs `menu_key`. */
export function isMenuKey(a: string): boolean {
  const parts = a.split("+");
  const key = parts[parts.length - 1];
  return parts.slice(0, -1).some((m) => ["Cmd", "Ctrl", "CmdOrCtrl", "Alt", "Option", "Super"].includes(m)) || /^F\d{1,2}$/.test(key);
}

/** Keys PiLight or the system keeps for itself: why, or null when the key is free to give a command. */
export function reservedKey(a: string, mac = isMac): string | null {
  const n = normAccel(a, mac);
  const fixed: Record<string, string> = {
    "CmdOrCtrl+C": t("Copy"), "CmdOrCtrl+X": t("Cut"), "CmdOrCtrl+V": t("Paste"),
    ...(mac
      ? { "CmdOrCtrl+H": t("Hide LaserDog"), "CmdOrCtrl+Alt+H": t("Hide Others"), "CmdOrCtrl+M": t("Minimize"), "Ctrl+CmdOrCtrl+F": t("Toggle Full Screen"), "CmdOrCtrl+Tab": t("Switch apps"), "Ctrl+Tab": t("Next tab"), "Ctrl+Shift+Tab": t("Previous tab") }
      : { "CmdOrCtrl+Tab": t("Next tab"), "CmdOrCtrl+Shift+Tab": t("Previous tab") }),
  };
  if (fixed[n]) return fixed[n];
  const parts = n.split("+");
  const key = parts[parts.length - 1];
  const cmd = parts.includes("CmdOrCtrl") || parts.includes("Ctrl");
  if (!cmd && ["Left", "Right", "Up", "Down", "PageUp", "PageDown"].includes(key)) return t("Nudge / align");
  if (!cmd && ["Delete", "Backspace"].includes(key)) return t("Delete");
  if (!cmd && ["Escape", "Enter", "Space", "Tab"].includes(key)) return { Escape: t("Cancel / deselect"), Enter: t("Finish a line"), Space: t("Pan"), Tab: t("Move between fields") }[key]!;
  return null;
}

/** The keys PiLight's interface listens for itself (not the menus'), command id → keys, in the current style. */
export function builtInKeys(lightburn: boolean): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const add = (id: string, a: string) => (out[id] ??= []).push(normAccel(a));
  for (const [k, t] of Object.entries(toolKeys(lightburn))) add(`tool.${t}`, k);
  if (lightburn) for (const [k, t] of Object.entries(LB_TOOL_KEYS)) add(`tool.${t}`, `CmdOrCtrl+${k}`);
  // arrange.rotateCW is the menu's Rotate 90°
  for (const [k, a] of Object.entries(actionKeys(lightburn))) add(a.id === "arrange.rotateCW" ? "arrange.rotate90" : a.id, k);
  if (lightburn) for (const [k, a] of Object.entries(LB_SHIFT_KEYS)) add(a.id, `Shift+${k === ">" ? "." : ","}`);
  for (const [k, a] of Object.entries(ZOOM_KEYS)) add(a.id, `CmdOrCtrl+${k}`);
  for (const x of LASER_KEYS) add(x.id, x.accel);
  return out;
}

/** Every command's keys: the menus' (`menuItems` from menu.rs, the style's), the interface's own, then the user's
 *  (`custom`: id → key, "" = none) in their place. */
export function effectiveKeys(menuItems: [string, string, string][], lightburn: boolean, custom: Record<string, string>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [id, , a] of menuItems) out[id] = a ? [normAccel(a)] : [];
  for (const [id, ks] of Object.entries(builtInKeys(lightburn))) out[id] = [...new Set([...(out[id] ?? []), ...ks])];
  for (const [id, k] of Object.entries(custom)) out[id] = k ? [normAccel(k)] : [];
  return out;
}

/** The command a key press runs that the interface must run itself (a menu item's ⌘ / Alt key is the menu's own):
 *  `global` keys (⌘ / Ctrl / Alt) work anywhere, the others only on the design. */
export function commandForKey(keys: Record<string, string[]>, menuIds: Set<string>, accel: string, global: boolean): string | null {
  const n = normAccel(accel);
  if (isMenuKey(n) !== global) return null;
  for (const [id, ks] of Object.entries(keys)) {
    if (!ks.includes(n)) continue;
    if (global && menuIds.has(id)) return null; // the menu has it
    return id;
  }
  return null;
}

/** Windows: a menu's key pressed on the page goes to the page, not to the menu bar (it does only when the window's
 *  frame has the keyboard), so the page runs it. Should both ever get one press, only the first counts. */
export function oncePerPress(ms = 300): (id: string, by: "key" | "menu", now: number) => boolean {
  let last: { id: string; by: "key" | "menu"; at: number } | null = null;
  return (id, by, now) => {
    if (last && last.id === id && last.by !== by && now - last.at < ms) return false;
    last = { id, by, at: now };
    return true;
  };
}

/** Which commands already use a key (other than `except`). */
export function keyUsers(keys: Record<string, string[]>, accel: string, except?: string): string[] {
  const n = normAccel(accel);
  return Object.entries(keys).filter(([id, ks]) => id !== except && ks.includes(n)).map(([id]) => id);
}
