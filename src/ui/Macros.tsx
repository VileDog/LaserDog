// Macros: the user's own saved commands for GRBL lasers, kept with each laser, behind
// one "Macros ▾" drop-down (Console and Job pane). Click one to send it; ✎ or a
// right-click to edit, duplicate, reorder or delete; "New macro…" at the bottom.
// The editor offers ready-made ones and says in plain words what the commands
// will do (laser on, relative moves left on, settings written). Macros that
// turn the laser on always ask first.
import { InMainWindow } from "./InMainWindow";
import { popupMenu, useWin } from "../lib/panelsWindow";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Menu } from "@tauri-apps/api/menu";
import { ask } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { getState, toast, useStore } from "../lib/store";
import { catalog, patchMachine } from "../lib/machineSettings";
import { makerMacros } from "../lib/pidev/deviceUpdates";
import { MACRO_COLORS, STARTERS, checkMacro, loadMacros, macroLines, newMacroId, isGrbl, type Macro } from "../lib/macros";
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
  const why = !connected ? "Connect to run a macro." : running ? "Macros wait until the job has finished." : "";
  const canRun = !why;

  const run = async (m: Macro) => {
    if (!canRun) return why ? toast(why) : undefined;
    setOpen(false);
    const lines = macroLines(m.gcode);
    const c = checkMacro(m.gcode);
    if (c.fires || m.confirm) {
      const msg = c.fires
        ? `“${m.name}” turns the laser on. Make sure the head is over scrap and the lid is closed.\n\nRun it?`
        : `Run “${m.name}”?\n\n${lines.join("\n")}`;
      if (!(await ask(msg, { title: "Run macro", kind: c.fires ? "warning" : "info", okLabel: "Run", cancelLabel: "Cancel" }))) return;
    }
    for (const line of lines) {
      try {
        await api.sendLine(getState().session, line);
      } catch (e) {
        toast(`Macro “${m.name}” stopped at ${line}: ${e}`, "error");
        return;
      }
    }
  };
  const edit = (m: Macro) => { setOpen(false); setEditing(m); };
  const remove = async (m: Macro) => {
    const back = theirs(m.id) ? `\n\nIt's ${mk!.by}'s: you can bring it back from the bottom of the Macros list.` : "";
    if (await ask(`Delete the macro “${m.name}”?${back}`, { title: "Delete macro", kind: "warning", okLabel: "Delete", cancelLabel: "Cancel" })) {
      store(macros.filter((x) => x.id !== m.id));
    }
  };
  const showMenu = async (m: Macro) => {
    const i = macros.indexOf(m);
    const move = (to: number) => { const l = [...macros]; l.splice(i, 1); l.splice(to, 0, m); store(l); };
    const menu = await Menu.new({
      items: [
        { text: "Run", enabled: canRun, action: () => run(m) },
        { text: "Edit…", action: () => edit(m) },
        { text: "Duplicate", action: () => store([...macros.slice(0, i + 1), { ...m, id: newMacroId(), name: `${m.name} copy` }, ...macros.slice(i + 1)]) },
        { item: "Separator" },
        { text: "Move Up", enabled: i > 0, action: () => move(i - 1) },
        { text: "Move Down", enabled: i < macros.length - 1, action: () => move(i + 1) },
        ...(mk?.edited.has(m.id)
          ? [{ item: "Separator" as const }, { text: `Back to ${mk.by}'s Version`, action: () => store(macros.map((x) => (x.id === m.id ? theirs(m.id)! : x))) }]
          : []),
        { item: "Separator" },
        { text: "Delete…", action: () => remove(m) },
      ],
    });
    await popupMenu(menu);
  };

  if (!grbl) return null; // macros send G-code: GRBL lasers only
  return (
    <div className="macro-drop" ref={wrap}>
      <button type="button" className={`btn macro-toggle ${open ? "on" : ""}`} title="Your macros: saved commands to send with one click" onClick={() => setOpen(!open)}>
        Macros ▾
      </button>
      {open && createPortal(
        <div className="macro-menu" role="menu" ref={menuRef} style={pos}>
          {macros.map((m) => {
            const c = checkMacro(m.gcode);
            return (
              <div
                key={m.id}
                className={`macro-item ${canRun ? "" : "off"}`}
                role="menuitem"
                title={`${macroLines(m.gcode).join("\n")}${c.fires ? "\n\nTurns the laser on: asks first" : ""}\n\nRight-click for more`}
                onClick={() => run(m)}
                onContextMenu={(e) => { e.preventDefault(); showMenu(m).catch(() => {}); }}
              >
                <span className="macro-dot" style={m.color ? { background: m.color } : undefined} />
                <span className="macro-name">{m.name}</span>
                {theirs(m.id) && (
                  <span className="macro-from" title={mk!.edited.has(m.id) ? `${mk!.by}'s macro, changed by you (right-click to put theirs back)` : `${mk!.by}'s macro, as they made it`}>
                    {mk!.by}{mk!.edited.has(m.id) ? " · edited" : ""}
                  </span>
                )}
                {c.fires && <span className="macro-fire" title="Turns the laser on">✸</span>}
                <span className="macro-cmds">{macroLines(m.gcode).join(" · ")}</span>
                <button type="button" className="icon-btn macro-edit" title="Edit" onClick={(e) => { e.stopPropagation(); edit(m); }}>✎</button>
              </div>
            );
          })}
          {!macros.length && <div className="macro-empty muted-text">No macros yet.</div>}
          {why && <div className="macro-why muted-text">{why}</div>}
          {!!mk?.missing.length && (
            <div className="macro-restore" role="menuitem" title={mk.missing.map((x) => x.name).join(", ")} onClick={() => store([...macros, ...mk.missing])}>
              ↺ Restore {mk.by}'s {mk.missing.length === 1 ? `macro “${mk.missing[0].name}”` : `${mk.missing.length} macros`}
            </div>
          )}
          <div className="macro-add" role="menuitem" onClick={() => edit({ id: newMacroId(), name: "", gcode: "" })}>＋ New macro…</div>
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
    c.fires && { warn: true, text: "Turns the laser on. PiLight always asks before running it." },
    c.leavesOn && { warn: true, text: "The laser is still on at the end: add M5 to turn it off." },
    c.leavesRelative && { warn: true, text: "Leaves the laser in relative moves (G91): add G90 at the end, or the next job lands in the wrong place." },
    c.writesSettings && { warn: false, text: "Changes a setting the laser remembers, even after it's switched off." },
  ].filter(Boolean) as { warn: boolean; text: string }[];

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal macro-editor">
        <header>
          <h2>{props.isNew ? "New macro" : "Edit macro"}</h2>
          <button className="icon-btn" onClick={props.onClose} title="Close (Esc)">✕</button>
        </header>
        <div className="macro-editor-body">
          {props.isNew && !m.gcode.trim() && (
            <div className="field">
              <span className="field-label">Start from a ready-made one, or write your own below</span>
              <div className="macro-starters">
                {STARTERS.map((s) => (
                  <button key={s.name} className="btn small" title={macroLines(s.gcode).join(" · ")} onClick={() => setM({ ...m, ...s })}>{s.name}</button>
                ))}
              </div>
            </div>
          )}
          <label className="field">
            <span className="field-label">Button name</span>
            <input autoFocus value={m.name} placeholder="e.g. Air on" onChange={(e) => setM({ ...m, name: e.target.value })} />
          </label>
          <div className="field">
            <span className="field-label">Color</span>
            <div className="macro-colors">
              {MACRO_COLORS.map((col) => (
                <button
                  key={col || "none"}
                  className={`macro-swatch ${(m.color ?? "") === col ? "on" : ""}`}
                  style={col ? { background: col } : undefined}
                  title={col ? "" : "Plain"}
                  onClick={() => setM({ ...m, color: col || undefined })}
                />
              ))}
            </div>
          </div>
          <label className="field">
            <span className="field-label">Commands, one per line (; starts a note)</span>
            <textarea className="mono" rows={7} spellCheck={false} value={m.gcode} placeholder={"G90\nG0 X0 Y0 F3000 ; park at the origin"} onChange={(e) => setM({ ...m, gcode: e.target.value })} />
          </label>
          <div className="muted-text">
            {lines.length ? `Sends ${lines.length} command${lines.length > 1 ? "s" : ""}, one after another. Replies show in the Console.` : "Nothing to send yet."}
          </div>
          {notes.map((n) => <div key={n.text} className={n.warn ? "macro-note warn" : "macro-note"}>{n.text}</div>)}
          {c.fires
            ? <Toggle label="Ask before running" value={true} onChange={() => {}} hint="Always on for macros that turn the laser on" />
            : <Toggle label="Ask before running" value={!!m.confirm} onChange={(confirm) => setM({ ...m, confirm })} hint="Show the commands and ask before sending them" />}
        </div>
        <footer>
          {!props.isNew && <button className="btn danger" onClick={props.onDelete}>Delete</button>}
          <button className="btn" disabled={!props.canRun || !lines.length} title={props.canRun ? "Send these commands now, without saving" : "Connect to a GRBL laser to try it"} onClick={() => props.onTry({ ...m, name: m.name.trim() || "New macro" })}>Try it</button>
          <span className="spacer" />
          <button className="btn" onClick={props.onClose}>Cancel</button>
          <button className="btn primary" disabled={!ok} onClick={save} title="⌘↩">Save</button>
        </footer>
      </div>
    </div>
  );
}
