# Translating PiLight

PiLight's interface can be shown in other languages. English is built in; each
other language is one file in `src/locales/`:

| File | Language |
|---|---|
| `de.json` | Deutsch |
| `es.json` | Español |
| `fr.json` | Français |
| `it.json` | Italiano |
| `uk.json` | Українська |
| `zh-CN.json` | 简体中文 (Simplified Chinese) |

Pick a language from the flag menu at the end of the menu bar (right of Help). Each one shows how much is translated (for example "Deutsch (40 %)"); text
that isn't translated yet shows in English. PiLight offers to restart, since the
new language shows from the start.

Until someone picks one, PiLight uses **Match the system**: the computer's language
if it's one of the languages above, and English otherwise.

## Translating

German, Spanish, French, Italian and Chinese have a complete first translation (Italian 2026-12-18; German, Spanish, French and Chinese
2026-12-19), written by an AI
assistant from the English. They haven't been checked by a native speaker yet:
corrections are the most useful help right now, especially laser terms (cut,
engrave, score, kerf, lead-in, overcut, air assist, frame…).

Ukrainian has a complete machine translation. It has not yet been reviewed by a native speaker; corrections to laser terminology and phrasing are welcome.

Each file lists every piece of English text with a place for its translation:

```json
{
 "Add Laser…": "Laser hinzufügen…",
 "Connect": "Verbinden",
 "Delete {count} items": "{count} Objekte löschen",
 "Layers": ""
}
```

- Fill in the right-hand side. Leave it `""` and PiLight shows the English.
- Keep anything in braces, like `{count}` or `{name}`, exactly as it is: PiLight
  puts a number or a name there. You can move it within the sentence.
- Keep "…" at the end of menu items and buttons that open a window.
- Keyboard keys (⌘, Ctrl, Shift), units (mm, %, mm/s) and names (PiLight,
  LightBurn, xTool, GRBL) aren't in the files: they stay as they are.
- Don't change the left-hand side: it's how PiLight finds the text.
- Some keys end in a note after `||`, such as `"Line||layer type"`: the same English
  word used with another meaning (here the layer type, not a drawn line).
  Translate only the part before `||`; the note is never shown.

### See your work

Pick **Pseudo (shows untranslated text, for translators)** at the bottom of the
🌐 menu and restart PiLight: every piece of text that's ready for
translating shows in accented letters inside ⟦ ⟧. Anything still in plain
English isn't in the files yet: please report it.

## For developers

- Every piece of interface text goes through `t("English text")` from
  `src/lib/i18n.ts`; the Rust menus use `tr("…")` (`src-tauri/src/menu.rs`).
- Only a plain string literal inside `t(…)`: not `t(someVariable)`, not
  `` t(`…${x}…`) ``. Use placeholders: `t("Saved {name}", { name })`, and keep the
  whole sentence in one piece. The same English with two meanings (Cut: the Edit
  menu command and the layer type) gets a note after `||`: `t("Fill||layer type")`. Plurals: `n === 1 ? t("{n} layer", { n }) : t("{n} layers", { n })`.
- Run `npm run i18n` after adding or changing text: it collects every `t("…")`
  and `tr("…")` into the language files (keeping what's translated, dropping
  what's gone) and writes how much of each language is done.
  `npm run i18n -- --check` changes nothing and fails if the files are out of date.
- The language file is read once, before the interface loads, so text in tables
  made when a module loads (`t("…")` at the top of a file) is translated too.
  Don't call `t()` at the top of `main.tsx`, `prefs.ts`, `themes.ts`, `simLink.ts`
  or `i18n.ts`: they run before the language is read.
- Numbers and dates: use `Intl` with `language()` from i18n.ts.
- Ready for translating (2026-12-18): the native menus, toolbars, panels, the design canvas, and the dialogs, wizards
  and messages made in TypeScript. Messages from the Rust side and the help pages are still English-only. All five
  languages cover all of it.
