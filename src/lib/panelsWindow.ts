// The right-hand panels in a window of their own (the user, 2026-12-18). The window ("panels") has no code of its
// own: this page opens it (window.open; `on_new_window` in main.rs makes it a PiLight window) and draws the dock into
// it, so the panels there work on the same state as the design here. Code for a panel therefore mustn't take for
// granted that it's in `window` / `document`: `useWin()` says which window it's in.
import { createContext, useContext } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Window as TauriWindow, getCurrentWindow } from "@tauri-apps/api/window";
import type { Menu } from "@tauri-apps/api/menu";
import { uiScale } from "./uiScale";

/** A page's window, with the constructors the DOM types leave out. */
export type PageWindow = Window & typeof globalThis;

const here = (typeof window === "undefined" ? undefined : window) as PageWindow;
/** The window the component is drawn in. */
export const WinContext = createContext<PageWindow>(here);
export const useWin = () => useContext(WinContext);

let panels: PageWindow | null = null;
let opened = 0;
/** The panels' window, while it's open. */
export const panelsWin = () => (panels && !panels.closed ? panels : null);
/** The page the keyboard is in. */
export const activeDoc = (): Document => {
  const d = panelsWin()?.document;
  return d?.hasFocus() ? d : document;
};
/** Show a native menu over the window in use. */
export async function popupMenu(menu: Menu) {
  const at = activeDoc() === document ? null : await TauriWindow.getByLabel("panels").catch(() => null);
  await (at ? menu.popup(undefined, at) : menu.popup());
}

type Hook = (w: PageWindow) => () => void;
const hooks = new Map<Hook, (() => void) | null>();
/** Have `f` set up every page of the panels' window, now and later (keys, copy and paste…); it returns the clean-up. */
export function onPanelsPage(f: Hook): () => void {
  const w = panelsWin();
  hooks.set(f, w && w.document.getElementById("root") ? f(w) : null);
  return () => { hooks.get(f)?.(); hooks.delete(f); };
}
const dropPage = () => hooks.forEach((off, f) => { off?.(); hooks.set(f, null); });

/** Where a window's page is on the screen: its top-left corner, and screen units per pixel of the page. From the system,
 *  as a page in macOS's web view doesn't know (window.screenX is 0 there); null when it won't say (Wayland). */
type PagePlace = { x: number; y: number; k: number };
let places: { main: PagePlace; panels: PagePlace | null } | null = null;
/** Ask where the windows are now: at the start of a drag that may go from one to the other, as they can't move during it. */
export async function learnPlaces() {
  places = null;
  const of = async (w: TauriWindow): Promise<PagePlace> => {
    const [p, s] = [await w.innerPosition(), await w.scaleFactor()];
    // macOS lays its screens out in points, Windows and Linux in real pixels
    // (on Windows the panels' own window doesn't get the theme's size)
    const z = /Win/.test(navigator.platform) && w.label === "panels" ? 1 : uiScale();
    return /Mac/.test(navigator.platform) ? { x: p.x / s, y: p.y / s, k: z } : { x: p.x, y: p.y, k: s * z };
  };
  try {
    const own = panelsWin() && (await TauriWindow.getByLabel("panels"));
    const [main, panels] = [await of(getCurrentWindow()), own ? await of(own) : null];
    if (![main, panels].every((p) => !p || (p.x === 0 && p.y === 0))) places = { main, panels };
  } catch {
    /* a drag then stays in its own window */
  }
}
const placeOfPage = (w: Window) => (w === window ? places?.main : places?.panels) ?? null;

/** The mouse event's place on the screen, in its units; null when that's not known. */
export function onScreen(ev: MouseEvent): { x: number; y: number; k: number } | null {
  const p = placeOfPage(ev.view as unknown as Window);
  return p && { x: p.x + ev.clientX * p.k, y: p.y + ev.clientY * p.k, k: p.k };
}
/** The mouse event's place on `w`'s page, or null when it's outside it. */
export function placeIn(w: Window, ev: MouseEvent): { x: number; y: number } | null {
  let at: { x: number; y: number } | null = { x: ev.clientX, y: ev.clientY };
  if ((ev.view as unknown) !== w) {
    const s = onScreen(ev), p = placeOfPage(w);
    at = s && p && { x: (s.x - p.x) / p.k, y: (s.y - p.y) / p.k };
  }
  return at && at.x >= 0 && at.y >= 0 && at.x < w.innerWidth && at.y < w.innerHeight ? at : null;
}

/** The main page's styles, theme and language, on the panels' page. */
function dress(w: PageWindow) {
  const from = document.documentElement, to = w.document.documentElement;
  for (const a of ["style", "class", "lang", "data-theme"]) {
    const v = from.getAttribute(a);
    if (v == null) to.removeAttribute(a); else if (to.getAttribute(a) !== v) to.setAttribute(a, v);
  }
}
/** A linked style sheet's rules as text, with its own addresses written out; null if they can't be read. */
function sheetText(el: HTMLLinkElement): string | null {
  try {
    const rules = el.sheet?.cssRules;
    if (!rules) return null;
    const base = el.href;
    return [...rules].map((r) => r.cssText.replace(/url\((['"]?)(?!data:|https?:|#)([^'")]+)\1\)/g, (_m, q, u) => `url(${q}${new URL(u, base).href}${q})`)).join("\n");
  } catch {
    return null;
  }
}

function copyStyles(w: PageWindow) {
  const old = [...w.document.head.querySelectorAll("[data-copied]")];
  for (const el of document.head.querySelectorAll<HTMLElement>("link[rel=stylesheet], style")) {
    // a style sheet file is copied as its text: on Windows the panels' window is the web view's own, which can't load
    // PiLight's files (the user, 2026-12-20: it came out unstyled)
    let c: HTMLElement;
    const rules = el instanceof HTMLLinkElement ? sheetText(el) : null;
    if (rules != null) { c = w.document.createElement("style"); c.textContent = rules; }
    else {
      c = w.document.importNode(el, true);
      if (el instanceof HTMLLinkElement) (c as HTMLLinkElement).href = el.href; // written out: that page has no address
    }
    c.dataset.copied = "";
    w.document.head.append(c);
  }
  old.forEach((e) => e.remove());
}

/** Open the window; `ready` gets the element to draw in (again if the page is replaced), `failed` when there's no window
 *  to be had. Returns what closes it. */
export function openPanels(size: { w: number; h: number }, title: string, ready: (root: HTMLElement | null, w: PageWindow | null) => void, failed: () => void, gone: () => void): () => void {
  const n = Math.round;
  // a window's size is in screen units, the panels' in the page's (not on Windows: that window doesn't get the size)
  if (!/Win/.test(navigator.platform)) size = { w: size.w * uiScale(), h: size.h * uiScale() };
  // where the panels were (on Windows the web view places the window itself; elsewhere main.rs moves it)
  const left = window.screenX + window.outerWidth - size.w, top = window.screenY + window.outerHeight - size.h;
  // a new name each time: on Windows, the name of a panels window that was closed stays taken, and opening it again
  // hung PiLight (the user, 2026-12-20, PiLight#108)
  const w = window.open("about:blank", `panels-${++opened}`, `popup,width=${n(size.w)},height=${n(size.h)},left=${n(left)},top=${n(top)}`) as PageWindow | null;
  if (!w) {
    failed();
    return () => {};
  }
  panels = w;
  let page: Document | null = null;
  // the web view may still swap the page it opened with for another empty one: draw in the one that stays
  const look = () => {
    // closed with its own close button (Windows: the web view's window, main.rs) puts the panels back
    if (w.closed) return gone();
    if (w.document === page && w.document.getElementById("root")) return;
    dropPage();
    const d = w.document;
    d.open();
    d.write("<!doctype html><html><head><meta charset='utf-8'></head><body><div id='root' class='panels-page'></div></body></html>");
    d.close();
    d.title = title;
    page = d;
    dress(w);
    copyStyles(w);
    ready(d.getElementById("root")!, w);
    for (const f of hooks.keys()) hooks.set(f, f(w));
  };
  look();
  const watch = setInterval(look, 200);
  const attrs = new MutationObserver(() => dress(w));
  attrs.observe(document.documentElement, { attributes: true });
  const styles = new MutationObserver(() => copyStyles(w));
  styles.observe(document.head, { childList: true, characterData: true, subtree: true });
  return () => {
    clearInterval(watch);
    attrs.disconnect();
    styles.disconnect();
    dropPage();
    panels = null;
    ready(null, null);
    // once React has taken the panels out of it: PiLight's own window goes, or on Windows the web view's
    setTimeout(() => void TauriWindow.getByLabel("panels").then((own) => (own ? invoke("close_panels_window") : w.close())).catch(() => {}), 0);
  };
}
