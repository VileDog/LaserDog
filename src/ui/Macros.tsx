// Macros: the user's own saved commands for GRBL lasers, kept with each laser, behind
// one "Macros ▾" drop-down (Console and Job pane). Click one to send it; ✎ or a
// right-click to edit, duplicate, reorder or delete, or drag it to another place; "New macro…" at the bottom.
// The editor offers ready-made ones and says in plain words what the commands
// will do (laser on, relative moves left on, settings written). Macros that
// turn the laser on always ask first.
import { InMainWindow } from "./InMainWindow";
import { popupMenu, useWin } from "../lib/panelsWindow";
import { t } from "../lib/i18n";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Menu } from "@tauri-apps/api/menu";
import { ask } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { getState, toast, useStore } from "../lib/store";
import { catalog, patchMachine } from "../lib/machineSettings";
import { makerMacros } from "../lib/pidev/deviceUpdates";
import { MACRO_COLORS, STARTERS, checkMacro, loadMacros, macroLines, moveMacro, newMacroId, isGrbl, type Macro } from "../lib/macros";
import { Toggle } from "./fields";

/** The list drops down from the button, or pops up when there isn't room below (wherever the pane is). */
export function MacroButton() {
  const connected = useStore((s) => s.connected);
  const grbl = useStore((s) => isGrbl(s.machine));
  const running = useStore((s) => !!s.progress?.running);
  // each laser has its own macros; one without any starts from the shared starting list
  const own = useStore((s) => s.machine?.macros);
  const [starting, setStarting] = useState<Macro[]>([]);
  const macros = own ?? starting;
  // a laser from a manufacturer's device: its macros are marked, and can be put back as the manufacturer gave them
  const machine = useStore((s) => s.machine);
  const mk = useMemo(() => (machine ? makerMacros(catalog(), machine, macros) : undefined), [machine, macros]);
  const theirs = (id: string) => mk?.list.find((x) => x.id === id);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Macro | null>(null);
  const win = useWin();
  useEffect(() => { loadMacros().then(setStarting); }, []);
  const store = (list: Macro[]) => patchMachine({ macros: list });
  const wrap = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // the list floats over the whole window (not inside the pane, which would scroll), next to the button
  const [pos, setPos] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = wrap.current?.getBoundingClientRect();
      if (!r) return;
      const gap = 6, edge = 12;
      const below = win.innerHeight - r.bottom - gap - edge, above = r.top - gap - edge;
      // a pull-down where the pane happens to be; it pops up only when it doesn't fit below and there's more room above
      const need = menuRef.current?.scrollHeight ?? 0;
      const goDown = need <= below || below >= above;
      // line up with the button's left edge, or its right edge if the list would run off the window
      const w = menuRef.current?.offsetWidth ?? 360;
      const x = r.left + w <= win.innerWidth - edge ? { left: Math.max(edge, r.left) } : { right: Math.max(edge, win.innerWidth - r.right) };
      setPos(goDown ? { ...x, top: r.bottom + gap, maxHeight: below } : { ...x, bottom: win.innerHeight - r.top + gap, maxHeight: above });
    };
    place();
    const again = requestAnimationFrame(place); // now that the list has drawn, its height is known
    win.addEventListener("resize", place);
    // the pane scrolled or the dock moved: the list would be left behind, so close it
    const scrolled = (e: Event) => { if (!menuRef.current?.contains(e.target as Node)) setOpen(false); };
    win.addEventListener("scroll", scrolled, true);
    return () => { cancelAnimationFrame(again); win.removeEventListener("resize", place); win.removeEventListener("scroll", scrolled, true); };
  }, [open]);
  // close on a click outside or Esc
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node) && !menuRef.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    win.addEventListener("pointerdown", off);
    win.addEventListener("keydown", esc);
    return () => { win.removeEventListener("pointerdown", off); win.removeEventListener("keydown", esc); };
  }, [open]);

  // the list opens without a laser too (to edit, reorder or put the manufacturer's back); running needs one
  const why = !connected ? t("Connect to run a macro.") : running ? t("Macros wait until the job has finished.") : "";
  const canRun = !why;

  const run = async (m: Macro) => {
    if (!canRun) return why ? toast(why) : undefined;
    setOpen(false);
    const lines = macroLines(m.gcode);
    const c = checkMacro(m.gcode);
    if (c.fires || m.confirm) {
      const msg = c.fires
        ? t("“{name}” turns the laser on. Make sure the head is over scrap and the lid is closed.\n\nRun it?", { name: String(m.name) })
        : t("Run “{name}”?\n\n{v}", { name: String(m.name), v: String(lines.join("\n")) });
      if (!(await ask(msg, { title: t("Run macro"), kind: c.fires ? "warning" : "info", okLabel: t("Run"), cancelLabel: t("Cancel") }))) return;
    }
    for (const line of lines) {
      try {
        await api.sendLine(getState().session, line);
      } catch (e) {
        toast(t("Macro “{name}” stopped at {line}: {e}", { name: String(m.name), line: String(line), e: String(e) }), "error");
        return;
      }
    }
  };
  // drag a macro up or down to another place (PiLight#144); the click that ends a drag must never run it
  const [drag, setDrag] = useState<{ id: string; at: number } | null>(null);
  const dragged = useRef(false);
  const startDrag = (e: ReactPointerEvent, id: string) => {
    dragged.current = false;
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    const y0 = e.clientY;
    let at: number | null = null;
    const onMove = (ev: PointerEvent) => {
      if (!dragged.current && Math.abs(ev.clientY - y0) < 5) return;
      dragged.current = true;
      win.document.body.classList.add("dragging-layer");
      const menu = menuRef.current;
      if (!menu) return;
      const box = menu.getBoundingClientRect();
      if (ev.clientY < box.top + 20) menu.scrollTop -= 10;
      else if (ev.clientY > box.bottom - 20) menu.scrollTop += 10;
      const rows = [...menu.querySelectorAll(".macro-item")].map((r) => r.getBoundingClientRect());
      at = rows.filter((r) => ev.clientY > r.top + r.height / 2).length;
      setDrag({ id, at });
    };
    const end = (keep: boolean) => {
      win.removeEventListener("pointermove", onMove);
      win.removeEventListener("pointerup", onUp);
      win.removeEventListener("pointercancel", onCancel);
      win.document.body.classList.remove("dragging-layer");
      setDrag(null);
      if (!keep || at === null || !menuRef.current) return; // Esc closed the list: nothing moves
      const next = moveMacro(macros, id, at);
      if (next.some((m, i) => m !== macros[i])) store(next);
    };
    const onUp = () => end(true);
    const onCancel = () => end(false);
    win.addEventListener("pointermove", onMove);
    win.addEventListener("pointerup", onUp);
    win.addEventListener("pointercancel", onCancel);
  };
  const edit = (m: Macro) => { setOpen(false); setEditing(m); };
  const remove = async (m: Macro) => {
    const back = theirs(m.id) ? t("It's {by}'s: you can bring it back from the bottom of the Macros list.", { by: String(mk!.by) }) : "";
    if (await ask(t("Delete the macro “{name}”?{back}", { name: String(m.name), back: String(back) }), { title: t("Delete macro"), kind: "warning", okLabel: t("Delete"), cancelLabel: t("Cancel") })) {
      store(macros.filter((x) => x.id !== m.id));
    }
  };
  const showMenu = async (m: Macro) => {
    const i = macros.indexOf(m);
    const move = (to: number) => { const l = [...macros]; l.splice(i, 1); l.splice(to, 0, m); store(l); };
    const menu = await Menu.new({
      items: [
        { text: t("Run"), enabled: canRun, action: () => run(m) },
        { text: t("Edit…"), action: () => edit(m) },
        { text: t("Duplicate"), action: () => store([...macros.slice(0, i + 1), { ...m, id: newMacroId(), name: `${m.name} copy` }, ...macros.slice(i + 1)]) },
        { item: "Separator" },
        { text: t("Move Up"), enabled: i > 0, action: () => move(i - 1) },
        { text: t("Move Down"), enabled: i < macros.length - 1, action: () => move(i + 1) },
        ...(mk?.edited.has(m.id)
          ? [{ item: "Separator" as const }, { text: t("Back to {by}'s Version", { by: String(mk.by) }), action: () => store(macros.map((x) => (x.id === m.id ? theirs(m.id)! : x))) }]
          : []),
        { item: "Separator" },
        { text: t("Delete…"), action: () => remove(m) },
      ],
    });
    await popupMenu(menu);
  };

  if (!grbl) return null; // macros send G-code: GRBL lasers only
  return (
    <div className="macro-drop" ref={wrap}>
      <button type="button" className={`btn macro-toggle ${open ? "on" : ""}`} title={t("Your macros: saved commands to send with one click")} onClick={() => setOpen(!open)}>{t("Macros ▾")}</button>
      {open && createPortal(
        <div className="macro-menu" role="menu" ref={menuRef} style={pos}>
          {macros.map((m, i) => {
            const c = checkMacro(m.gcode);
            return (
              <div
                key={m.id}
                className={`macro-item ${canRun ? "" : "off"}${drag?.id === m.id ? " moving" : ""}${drag?.at === i ? " drop-above" : ""}${drag && drag.at === macros.length && i === macros.length - 1 ? " drop-below" : ""}`}
                role="menuitem"
                title={t("{v}{v2}\n\nDrag to change the order. Right-click for more", { v: String(macroLines(m.gcode).join("\n")), v2: String(c.fires ? ("\n\n" + t("Turns the laser on: asks first")) : "") })}
                onPointerDown={(e) => startDrag(e, m.id)}
                onClick={() => { if (!dragged.current) void run(m); }}
                onContextMenu={(e) => { e.preventDefault(); showMenu(m).catch(() => {}); }}
              >
                <span className="macro-dot" style={m.color ? { background: m.color } : undefined} />
                <span className="macro-name">{m.name}</span>
                {theirs(m.id) && (
                  <span className="macro-from" title={mk!.edited.has(m.id) ? t("{by}'s macro, changed by you (right-click to put theirs back)", { by: String(mk!.by) }) : t("{by}'s macro, as they made it", { by: String(mk!.by) })}>
                    {mk!.by}{mk!.edited.has(m.id) ? (" " + t("· edited")) : ""}
                  </span>
                )}
                {c.fires && <span className="macro-fire" title={t("Turns the laser on")}>✸</span>}
                <span className="macro-cmds">{macroLines(m.gcode).join(" · ")}</span>
                <button type="button" className="icon-btn macro-edit" title={t("Edit")} onClick={(e) => { e.stopPropagation(); edit(m); }}>✎</button>
              </div>
            );
          })}
          {!macros.length && <div className="macro-empty muted-text">{t("No macros yet.")}</div>}
          {why && <div className="macro-why muted-text">{why}</div>}
          {!!mk?.missing.length && (
            <div className="macro-restore" role="menuitem" title={mk.missing.map((x) => x.name).join(", ")} onClick={() => store([...macros, ...mk.missing])}>{t("↺ Restore")}{" "}{mk.by}'s {mk.missing.length === 1 ? t("macro “{v}”", { v: String(mk.missing[0].name) }) : t("{length} macros", { length: String(mk.missing.length) })}
            </div>
          )}
          <div className="macro-add" role="menuitem" onClick={() => edit({ id: newMacroId(), name: "", gcode: "" })}>{t("＋ New macro…")}</div>
        </div>,
        win.document.body,
      )}
      {editing && (
        <InMainWindow>
          <MacroEditor
            macro={editing}
            isNew={!macros.some((m) => m.id === editing.id)}
            canRun={canRun}
            onTry={(m) => run(m)}
            onDelete={() => { store(macros.filter((m) => m.id !== editing.id)); setEditing(null); }}
            onSave={(m) => {
              store(macros.some((x) => x.id === m.id) ? macros.map((x) => (x.id === m.id ? m : x)) : [...macros, m]);
              setEditing(null);
            }}
            onClose={() => setEditing(null)}
          />
        </InMainWindow>
      )}
    </div>
  );
}

function MacroEditor(props: {
  macro: Macro; isNew: boolean; canRun: boolean;
  onTry: (m: Macro) => void; onDelete: () => void; onSave: (m: Macro) => void; onClose: () => void;
}) {
  const win = useWin();
  const [m, setM] = useState<Macro>(props.macro);
  const lines = macroLines(m.gcode);
  const c = checkMacro(m.gcode);
  const ok = !!m.name.trim() && lines.length > 0;
  const save = () => ok && props.onSave({ ...m, name: m.name.trim(), confirm: c.fires ? true : m.confirm });
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
    };
    win.addEventListener("keydown", key);
    return () => win.removeEventListener("keydown", key);
  });
  const notes = [
    c.fires && { warn: true, text: t("Turns the laser on. LaserDog always asks before running it.") },
    c.leavesOn && { warn: true, text: t("The laser is still on at the end: add M5 to turn it off.") },
    c.leavesRelative && { warn: true, text: t("Leaves the laser in relative moves (G91): add G90 at the end, or the next job lands in the wrong place.") },
    c.writesSettings && { warn: false, text: t("Changes a setting the laser remembers, even after it's switched off.") },
  ].filter(Boolean) as { warn: boolean; text: string }[];

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal macro-editor">
        <header>
          <h2>{props.isNew ? t("New macro") : t("Edit macro")}</h2>
          <button className="icon-btn" onClick={props.onClose} title={t("Close (Esc)")}>✕</button>
        </header>
        <div className="macro-editor-body">
          {props.isNew && !m.gcode.trim() && (
            <div className="field">
              <span className="field-label">{t("Start from a ready-made one, or write your own below")}</span>
              <div className="macro-starters">
                {STARTERS.map((s) => (
                  <button key={s.name} className="btn small" title={macroLines(s.gcode).join(" · ")} onClick={() => setM({ ...m, ...s })}>{s.name}</button>
                ))}
              </div>
            </div>
          )}
          <label className="field">
            <span className="field-label">{t("Button name")}</span>
            <input autoFocus value={m.name} placeholder={t("e.g. Air on")} onChange={(e) => setM({ ...m, name: e.target.value })} />
          </label>
          <div className="field">
            <span className="field-label">{t("Color")}</span>
            <div className="macro-colors">
              {MACRO_COLORS.map((col) => (
                <button
                  key={col || "none"}
                  className={`macro-swatch ${(m.color ?? "") === col ? "on" : ""}`}
                  style={col ? { background: col } : undefined}
                  title={col ? "" : t("Plain")}
                  onClick={() => setM({ ...m, color: col || undefined })}
                />
              ))}
            </div>
          </div>
          <label className="field">
            <span className="field-label">{t("Commands, one per line (; starts a note)")}</span>
            <textarea className="mono" rows={7} spellCheck={false} value={m.gcode} placeholder={"G90\nG0 X0 Y0 F3000 ; park at the origin"} onChange={(e) => setM({ ...m, gcode: e.target.value })} />
          </label>
          <div className="muted-text">
            {lines.length ? t("Sends {length} command{s}, one after another. Replies show in the Console.", { length: String(lines.length), s: String(lines.length > 1 ? "s" : "") }) : t("Nothing to send yet.")}
          </div>
          {notes.map((n) => <div key={n.text} className={n.warn ? "macro-note warn" : "macro-note"}>{n.text}</div>)}
          {c.fires
            ? <Toggle label={t("Ask before running")} value={true} onChange={() => {}} hint={t("Always on for macros that turn the laser on")} />
            : <Toggle label={t("Ask before running")} value={!!m.confirm} onChange={(confirm) => setM({ ...m, confirm })} hint={t("Show the commands and ask before sending them")} />}
        </div>
        <footer>
          {!props.isNew && <button className="btn danger" onClick={props.onDelete}>{t("Delete")}</button>}
          <button className="btn" disabled={!props.canRun || !lines.length} title={props.canRun ? t("Send these commands now, without saving") : t("Connect to a GRBL laser to try it")} onClick={() => props.onTry({ ...m, name: m.name.trim() || "New macro" })}>{t("Try it")}</button>
          <span className="spacer" />
          <button className="btn" onClick={props.onClose}>{t("Cancel")}</button>
          <button className="btn primary" disabled={!ok} onClick={save} title="⌘↩">{t("Save")}</button>
        </footer>
      </div>
    </div>
  );
}
