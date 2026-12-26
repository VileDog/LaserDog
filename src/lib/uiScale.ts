// A theme's text and interface size (themes.ts `size`): everything PiLight draws, larger or smaller. The web view's own
// page zoom does it (`set_ui_scale` in main.rs), not CSS: the page then simply gets fewer pixels to lay itself out in, so
// its mouse positions, its measurements and its layout all stay in one and the same unit. The menus are the system's, and
// keep its size.
import { invoke } from "@tauri-apps/api/core";

/** The sizes to choose from, in %. */
export const UI_SCALES = [90, 100, 110, 125, 150, 175, 200] as const;

/** Whether PiLight has this size. */
export const isUiScale = (v: unknown): v is number => (UI_SCALES as readonly unknown[]).includes(v);

const KEY = "pilight.uiScale";
let scale = 1;
let sent: number | null = null;
let follows = false;
/** Screen units (points on macOS) per pixel of the page. */
export const uiScale = () => scale;

/** The Virtual Laser's window: it only notes the size, the main window sets it for them all. */
export const followUiScale = () => { follows = true; };

/** Show every PiLight window at this size, in %. */
export function applyUiScale(percent: number) {
  scale = percent / 100;
  if (follows || sent === percent) return;
  sent = percent;
  invoke("set_ui_scale", { scale }).catch(() => {});
}

/** The size PiLight had last, for the moment before your own theme files are read; it tells the Virtual Laser's window too. */
export const lastUiScale = () => {
  const v = typeof localStorage === "undefined" ? 100 : Number(localStorage.getItem(KEY));
  return isUiScale(v) ? v : 100;
};
export const keepUiScale = (percent: number) => {
  if (!follows && typeof localStorage !== "undefined" && lastUiScale() !== percent) localStorage.setItem(KEY, String(percent));
};

/** Screen pixels per pixel of the page, for drawing on a canvas. Windows' web view counts its zoom in devicePixelRatio;
 *  WebKit (macOS and Linux) doesn't, and a canvas would come out blurred. */
export const pixelRatio = () => (window.devicePixelRatio || 1) * (/Win/.test(navigator.platform) ? 1 : scale);
