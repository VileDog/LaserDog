import { useEffect } from "react";
import { onPanelsPage } from "./panelsWindow";

/** Drag modal headers in their own webview. Interactive header controls retain their normal behavior. */
function install(w: Window): () => void {
  const doc = w.document;
  const offsets = new WeakMap<HTMLElement, { x: number; y: number }>();
  let drag: { el: HTMLElement; id: number; x: number; y: number; ox: number; oy: number; rect: DOMRect } | null = null;
  const down = (e: PointerEvent) => {
    if (e.button !== 0 || drag) return;
    const target = e.target as Element | null;
    const header = target?.closest(".modal > header") as HTMLElement | null;
    if (!header || target?.closest("button, input, select, textarea, a, [contenteditable], [role=button]")) return;
    const el = header.parentElement!;
    const offset = offsets.get(el) ?? { x: 0, y: 0 };
    drag = { el, id: e.pointerId, x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y, rect: el.getBoundingClientRect() };
    header.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const move = (e: PointerEvent) => {
    if (!drag || drag.id !== e.pointerId) return;
    const { el, rect, ox, oy } = drag;
    const dx = Math.max(8 - rect.left, Math.min(w.innerWidth - 8 - rect.right, e.clientX - drag.x));
    const dy = Math.max(8 - rect.top, Math.min(w.innerHeight - 8 - rect.bottom, e.clientY - drag.y));
    const offset = { x: ox + dx, y: oy + dy };
    offsets.set(el, offset);
    el.style.translate = `${offset.x}px ${offset.y}px`;
  };
  const end = (e: PointerEvent) => { if (drag?.id === e.pointerId) drag = null; };
  const reset = (e: MouseEvent) => {
    const target = e.target as Element | null;
    const header = target?.closest(".modal > header") as HTMLElement | null;
    if (!header || target?.closest("button, input, select, textarea, a, [contenteditable], [role=button]")) return;
    const el = header.parentElement!;
    offsets.delete(el);
    el.style.translate = "";
  };
  doc.addEventListener("pointerdown", down, true);
  doc.addEventListener("pointermove", move, true);
  doc.addEventListener("pointerup", end, true);
  doc.addEventListener("pointercancel", end, true);
  doc.addEventListener("lostpointercapture", end, true);
  doc.addEventListener("dblclick", reset, true);
  return () => {
    doc.removeEventListener("pointerdown", down, true);
    doc.removeEventListener("pointermove", move, true);
    doc.removeEventListener("pointerup", end, true);
    doc.removeEventListener("pointercancel", end, true);
    doc.removeEventListener("lostpointercapture", end, true);
    doc.removeEventListener("dblclick", reset, true);
  };
}

export function useDraggableDialogs() {
  useEffect(() => {
    const off = install(window);
    const offPanels = onPanelsPage(install);
    return () => { off(); offPanels(); };
  }, []);
}
