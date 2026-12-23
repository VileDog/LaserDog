// Offset: the selected outlines again, further out, further in or both, shown on the design as it will be. The same
// form sits in the Shape Tools toolbar's pop-up and in Tools ▸ Offset Shapes… (⌘⇧O); both remember the last values.
// What LightBurn's window has, with less to set (the user, 2026-12-13): results are always selected and simplified,
// and Outer outlines only is there only when the selection has holes or shapes inside others.
import { useEffect, useState } from "react";
import { clearBooleanPreview, offsetSelection, previewOffset, type Offset } from "../lib/actions";
import { t } from "../lib/i18n";
import { setState, useStore } from "../lib/store";
import { Num, Segmented, Toggle } from "./fields";

let last: Offset = { distance: 1, direction: "out", corners: "round", outerOnly: false, keep: true };

/** The offset fields and button; `done` is called after offsetting (to close a pop-up or dialog). */
export function OffsetForm({ done, buttonClass = "btn small primary" }: { done: () => void; buttonClass?: string }) {
  const [v, setV] = useState(last);
  const [found, setFound] = useState<{ out: boolean; in: boolean; hasInner: boolean } | null>(null);
  const selection = useStore((s) => s.selection);
  const items = useStore((s) => s.doc.items);
  /** a distance still being typed: the preview follows it */
  const [typing, setTyping] = useState<number | null>(null);
  const set = (p: Partial<Offset>) => { setTyping(null); setV((o) => (last = { ...o, ...p })); };
  // the result on the design while the form is open
  useEffect(() => {
    let stale = false;
    previewOffset(typing == null ? v : { ...v, distance: typing }).then((r) => { if (!stale) setFound(r); });
    return () => { stale = true; };
  }, [v, typing, selection, items]);
  useEffect(() => clearBooleanPreview, []);
  const anyClosed = items.some((i) => i.kind === "vector" && selection.includes(i.id) && i.paths.some((p) => p.closed));
  const nothing = !!found && !found.out && !found.in;
  return (
    <div className="offset-form">
      <Segmented value={v.direction} onChange={(direction) => set({ direction })} options={[
        ["out", t("Outward"), t("Bigger than the shape; holes get smaller")],
        ["in", t("Inward"), t("Smaller than the shape; holes get bigger")],
        ["both", t("Both"), t("One outline on each side of the shape")],
      ]} />
      <Num label={t("Distance")} unit="mm" pick="offset.distance" value={v.distance} min={0.01} step={0.1} onChange={(distance) => set({ distance })} onTyping={setTyping} />
      <div className="field">
        <span className="field-label">{t("Corners")}</span>
        <Segmented value={v.corners} onChange={(corners) => set({ corners })} options={[
          ["round", t("Round")],
          ["bevel", t("Bevel"), t("Corners cut off straight")],
          ["sharp", t("Sharp")],
        ]} />
      </div>
      {found?.hasInner && (
        <Toggle label={t("Outer outlines only")} value={v.outerOnly} onChange={(outerOnly) => set({ outerOnly })} hint={t("Leave out holes and shapes that lie inside another one")} />
      )}
      <Toggle label={t("Keep original")} value={v.keep} onChange={(keep) => set({ keep })} hint={t("Off: the offset takes the original's place")} />
      {nothing && <div className="offset-note">{v.direction !== "in" || !anyClosed ? t("Only closed shapes can be offset.") : t("Nothing fits inside at this distance. Try a smaller one.")}</div>}
      {v.direction === "both" && found?.out && !found.in && <div className="offset-note">{t("Too far to fit inside: you'll get the outward one only.")}</div>}
      <button className={buttonClass} disabled={nothing} onClick={() => { void offsetSelection(v); done(); }}>{t("Offset")}</button>
    </div>
  );
}

/** Tools ▸ Offset Shapes…: beside the design, not over it, so the preview can be seen. */
export function OffsetDialog() {
  const open = useStore((s) => s.offsetOpen);
  if (!open) return null;
  const close = () => setState({ offsetOpen: false });
  return (
    <div className="modal-back offset-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal offset-dialog" tabIndex={-1} ref={(el) => { if (el && !el.contains(document.activeElement)) el.focus(); }}>
        <header>
          <h2>{t("Offset Shapes")}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="offset-body">
          <OffsetForm done={close} buttonClass="btn primary" />
        </div>
      </div>
    </div>
  );
}
