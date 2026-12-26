// Preferences ▸ Customize Shortcuts…: a key for any command (every menu item, toolbar button and drawing tool).
// One list, searchable, grouped by menu; click a command's key and press the new one. The user's keys sit over the
// PiLight or LightBurn style's (prefs `customKeys`); a key another command has can be moved to this one.
import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openFile, save as saveFile } from "@tauri-apps/plugin-dialog";
import { setState, toast, useStore } from "../lib/store";
import { getPrefs, setPrefs, usePrefs } from "../lib/prefs";
import { api } from "../lib/api";
import { t } from "../lib/i18n";
import { accelFromEvent, commandList, effectiveKeys, keysMatch, keyUsers, normAccel, prettyKey, reservedKey, typedCombo } from "../lib/shortcuts";

const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const show = (a: string) => prettyKey(a, mac);

/** Only what differs from the style's keys is kept. */
function tidy(draft: Record<string, string>, defaults: Record<string, string[]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, k] of Object.entries(draft)) {
    const d = defaults[id] ?? [];
    if (k === "" ? d.length > 0 : !(d.length === 1 && d[0] === normAccel(k))) out[id] = k && normAccel(k);
  }
  return out;
}

export function ShortcutsEditor() {
  const open = useStore((s) => s.shortcutsOpen);
  const menuItems = useStore((s) => s.menuItems);
  const { lightburnKeys } = usePrefs();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [q, setQ] = useState("");
  const [recording, setRecording] = useState<string | null>(null);
  // a message on one row: a key that's kept, or one another command has (with the key, to move it here)
  const [note, setNote] = useState<{ id: string; text: string; take?: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft({ ...getPrefs().customKeys }); setQ(""); setRecording(null); setNote(null);
    // the menus give up their keys while this is open, so ⌘S and the rest reach the window
    if (inTauri) invoke("pause_menu_keys", { paused: true }).catch(() => {});
    return () => { if (inTauri) invoke("pause_menu_keys", { paused: false }).catch(() => {}); };
  }, [open]);

  const defaults = useMemo(() => effectiveKeys(menuItems, lightburnKeys, {}), [menuItems, lightburnKeys]);
  const keys = useMemo(() => effectiveKeys(menuItems, lightburnKeys, draft), [menuItems, lightburnKeys, draft]);
  const commands = useMemo(() => commandList(menuItems), [menuItems]);
  const names = useMemo(() => Object.fromEntries(commands.map((c) => [c.id, c.name])), [commands]);

  // the next key pressed is the recording row's new key
  useEffect(() => {
    if (!recording) return;
    const down = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) return setRecording(null);
      const a = accelFromEvent(e);
      if (!a) return; // a modifier on its own: wait for the key
      const id = recording;
      setRecording(null);
      const kept = reservedKey(a);
      if (kept) return setNote({ id, text: t("{key} is kept for {what}.", { key: show(a), what: kept }) });
      const users = keyUsers(keys, a, id);
      if (users.length) return setNote({ id, text: t("{key} is used by {what}.", { key: show(a), what: users.map((u) => names[u] ?? u).join(", ") }), take: a });
      setNote(null);
      setDraft((d) => ({ ...d, [id]: normAccel(a) }));
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  }, [recording, keys, names]);

  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    if (!n) return commands;
    const typed = typedCombo(n, mac);
    return commands.filter((c) => `${c.group} ${c.name}`.toLowerCase().includes(n) || (typed && keysMatch((keys[c.id] ?? []).map(show).join(" / "), typed, mac)));
  }, [commands, q, keys]);

  if (!open) return null;
  const close = () => setState({ shortcutsOpen: false });
  const ok = () => {
    setPrefs({ ...getPrefs(), customKeys: tidy(draft, defaults) });
    close();
  };
  /** Give `id` the key `a`, taking it from every other command that has it. */
  const take = (id: string, a: string) => {
    const d = { ...draft, [id]: normAccel(a) };
    for (const u of keyUsers(keys, a, id)) d[u] = (keys[u] ?? []).filter((k) => k !== normAccel(a))[0] ?? "";
    setDraft(d);
    setNote(null);
  };
  const exportKeys = async () => {
    const path = await saveFile({ defaultPath: "LaserDog shortcuts.json", filters: [{ name: t("Keyboard shortcuts"), extensions: ["json"] }] });
    if (!path) return;
    await api.writeText(path, JSON.stringify({ pilightShortcuts: 1, style: lightburnKeys ? "lightburn" : "pilight", keys: tidy(draft, defaults) }, null, 2))
      .then(() => toast(t("Shortcuts saved.")))
      .catch((e) => toast(String(e), "error"));
  };
  const importKeys = async () => {
    const path = await openFile({ filters: [{ name: t("Keyboard shortcuts"), extensions: ["json"] }] });
    if (typeof path !== "string") return;
    try {
      const f = JSON.parse(await api.readText(path));
      if (!f || typeof f.keys !== "object" || Array.isArray(f.keys)) throw new Error(t("That isn't a LaserDog shortcuts file."));
      setDraft(Object.fromEntries(Object.entries(f.keys as Record<string, unknown>).filter(([, v]) => typeof v === "string")) as Record<string, string>);
      toast(t("Shortcuts loaded. Press OK to keep them."));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const groups = [...new Set(rows.map((r) => r.group))];
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal shortcuts-editor">
        <header>
          <h2>{t("Customize Shortcuts")}</h2>
          <input autoFocus placeholder={mac ? t("Search: a command, or a key like cmd+u") : t("Search: a command, or a key like ctrl+u")} value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="shortcuts-body">
          <div className="sc-cols">
          {groups.map((g) => (
            <section key={g}>
              <h3>{g}</h3>
              {rows.filter((r) => r.group === g).map((c) => {
                const ks = keys[c.id] ?? [];
                const changed = c.id in draft && JSON.stringify(ks) !== JSON.stringify(defaults[c.id] ?? []);
                return (
                  <div key={c.id} className={"sc-row" + (recording === c.id ? " recording" : "")}>
                    <span className="sc-name">{c.name}</span>
                    <button className="sc-key" title={t("Click, then press the new key")} onClick={() => { setNote(null); setRecording(recording === c.id ? null : c.id); }}>
                      {recording === c.id ? t("Press a key… (Esc to cancel)") : ks.length ? ks.map((k) => <kbd key={k}>{show(k)}</kbd>) : <span className="sc-none">{t("None")}</span>}
                    </button>
                    <button className="icon-btn sc-act" title={t("No key")} disabled={!ks.length} onClick={() => setDraft({ ...draft, [c.id]: "" })}>✕</button>
                    <button className="icon-btn sc-act" title={t("Back to the standard key")} disabled={!changed} onClick={() => { const d = { ...draft }; delete d[c.id]; setDraft(d); }}>↺</button>
                    {note?.id === c.id && (
                      <div className="sc-note">
                        {note.text}
                        {note.take && <button className="btn small" onClick={() => take(c.id, note.take!)}>{t("Use it here instead")}</button>}
                        <button className="btn small" onClick={() => setNote(null)}>{t("Cancel")}</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </section>
          ))}
          </div>
          {!rows.length && <div className="muted-text">{t("No command matches “{q}”.", { q })}</div>}
        </div>
        <div className="muted-text sc-hint">
          {mac
            ? t("Keys with ⌘, ⌃ or ⌥ work everywhere. A single key or ⇧ + key works on the design only, so it never gets in the way of typing.")
            : t("Keys with Ctrl or Alt work everywhere. A single key or Shift + key works on the design only, so it never gets in the way of typing.")}
          {" "}{lightburnKeys ? t("Starting from LightBurn's keys (Preferences ▸ General).") : t("Starting from LaserDog's keys (Preferences ▸ General).")}
        </div>
        <div className="row sc-foot">
          <button className="btn" onClick={() => { setDraft({}); setNote(null); }}>{t("Reset All")}</button>
          <button className="btn" onClick={() => void exportKeys()}>{t("Export…")}</button>
          <button className="btn" onClick={() => void importKeys()}>{t("Import…")}</button>
          <span className="spacer" />
          <button className="btn" onClick={close}>{t("Cancel")}</button>
          <button className="btn primary" onClick={ok}>{t("OK")}</button>
        </div>
      </div>
    </div>
  );
}
