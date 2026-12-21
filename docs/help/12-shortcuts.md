# Keyboard and mouse

Most of PiLight's commands have a keyboard shortcut, and the canvas has single-letter keys for the drawing tools. This
page lists them. Inside PiLight, **Tools ▸ Keyboard Shortcuts…** shows every command's key for the shortcut style
you've chosen, and lets you change them.

Keys are shown as the Mac key first, then the Windows / Linux key. On a Mac, ⌘ is Command, ⌥ is Option, ⇧ is Shift
and ⌃ is Control.

## Shortcut style

If you're used to LightBurn's keys, PiLight can use them instead.

1. Open Preferences: **PiLight ▸ Preferences…** (**⌘,**) on a Mac, or **File ▸ Preferences…** (Ctrl+,) on Windows and
   Linux.
2. On the **General** tab, under **Keyboard shortcuts**, pick **PiLight** or **LightBurn**.
3. Click **OK**.

The LightBurn style uses LightBurn's keys for the commands PiLight has. The laser keys stay the same in both styles.
The tables below are for the **PiLight** style; [LightBurn style](#lightburn-style) lists what changes.

## Your own shortcuts

You can give any command a key of your own: every menu command, every toolbar button and every drawing tool.

1. Open **Tools ▸ Keyboard Shortcuts…**.
2. Find the command. The list is grouped by menu, and the search box finds a command by name ("weld", "zoom") or by
   its key, such as `cmd+u`, `ctrl shift s` or `alt left`.
3. Click the command's key (or **None**), then press the new key. **Esc** cancels.
4. Click **OK** to keep your changes, or **Cancel** to forget them.

- **✕** takes a command's key away. **↺** puts back the standard key. **Reset All** puts back every standard key.
- If another command already has the key, PiLight says which one. **Use it here instead** moves the key to this
  command.
- Some keys can't be changed: Copy, Cut and Paste, the arrow keys (nudging), Delete, Esc, Enter, Space, Tab and the
  system's own keys (such as **⌘H** and **⌘M** on a Mac).
- Keys with ⌘ / Ctrl or ⌥ / Alt work everywhere and show in the menus. A single key, or Shift and a key, works only on
  the design, so it never gets in the way when you type in a box.
- Your keys sit on top of the style you chose. Switching between **PiLight** and **LightBurn** keeps them.
- **Export…** saves your keys to a file, and **Import…** loads them, for example on another computer. Press **OK**
  after importing to keep them.

The lists on this page show the standard keys. **Tools ▸ Keyboard Shortcuts…** shows the keys you're using, your own
included.

<!-- screenshot: Tools ▸ Keyboard Shortcuts… with the search box and the three columns -->

## App and window

| Command | Mac | Windows / Linux |
| --- | --- | --- |
| {{app.prefs}} Preferences… | ⌘, | Ctrl+, |
| {{app.settings}} Device Settings… | ⇧⌘, | Ctrl+Shift+, |
| Quit PiLight | ⌘Q | (no key: **File ▸ Exit**) |
| Hide PiLight | ⌘H | |
| Hide Others | ⌥⌘H | |
| Close Window | ⇧⌘W | |
| Minimize | ⌘M | |
| Toggle Full Screen | ⌃⌘F | |
| Next tab | ⌃⇥ (Control+Tab) | Ctrl+Tab |
| Previous tab | ⌃⇧⇥ (Control+Shift+Tab) | Ctrl+Shift+Tab |

On Windows and Linux, **Preferences…** and **Device Settings…** are in the **File** menu; on a Mac they're in the
**PiLight** menu.

## File

| Command | Mac | Windows / Linux |
| --- | --- | --- |
| New Tab | ⌘T | Ctrl+T |
| Close Tab | ⌘W | Ctrl+W |
| {{file.new}} New Project | ⌘N | Ctrl+N |
| {{file.open}} Open Project… | ⌘O | Ctrl+O |
| {{file.save}} Save Project | ⌘S | Ctrl+S |
| Save Project As… | ⇧⌘S | Ctrl+Shift+S |
| {{file.import}} Import Artwork… | ⌘I | Ctrl+I |
| {{file.export}} Export G-Code File… | ⌘E | Ctrl+E |

## Edit

| Command | Mac | Windows / Linux |
| --- | --- | --- |
| {{edit.undo}} Undo | ⌘Z | Ctrl+Z |
| {{edit.redo}} Redo | ⇧⌘Z | Ctrl+Y |
| {{edit.cut}} Cut | ⌘X | Ctrl+X |
| {{edit.copy}} Copy | ⌘C | Ctrl+C |
| {{edit.paste}} Paste | ⌘V | Ctrl+V |
| Duplicate | ⌘D | Ctrl+D |
| Select All | ⌘A | Ctrl+A |

## Arrange

| Command | Mac | Windows / Linux |
| --- | --- | --- |
| {{arrange.group}} Group | ⌘G | Ctrl+G |
| {{arrange.ungroup}} Ungroup | ⇧⌘G | Ctrl+Shift+G |
| {{arrange.breakApart}} Break Apart | ⌥⌘B | Ctrl+Alt+B |
| {{arrange.combine}} Combine | ⌥⌘C | Ctrl+Alt+C |
| Convert to Path | ⇧⌘P | Ctrl+Shift+P |
| {{arrange.nest}} Nest Parts… | ⌥⌘N | Ctrl+Alt+N |

## Tools menu

| Command | Mac | Windows / Linux |
| --- | --- | --- |
| {{tools.offset}} Offset Shapes… | ⇧⌘O | Ctrl+Shift+O |
| Trace Image Simple | ⌥T | Alt+T |
| {{tools.boxMaker}} Box Maker (finger joints)… | ⇧⌘B | Ctrl+Shift+B |
| {{tools.artLibrary}} Art Library… | ⇧⌘A | Ctrl+Shift+A |
| {{tools.library}} Material Library… | ⇧⌘L | Ctrl+Shift+L |

## View

| Command | Mac | Windows / Linux |
| --- | --- | --- |
| {{view.design}} Design | ⌘1 | Ctrl+1 |
| {{view.sim}} Virtual Laser | ⌘2 | Ctrl+2 |
| {{view.gcode}} Preview & Machine Code | ⌘3 | Ctrl+3 |
| {{view.zoomSel}} Zoom to Selection | ⇧⌘0 | Ctrl+Shift+0 |
| {{view.zoomIn}} Zoom in | ⌘= | Ctrl+= |
| {{view.zoomOut}} Zoom out | ⌘- | Ctrl+- |
| {{view.zoomFit}} Zoom to the work area | ⌘0 | Ctrl+0 |

## Laser

These keys work the laser from the keyboard. They do the same as the buttons in the Laser panel.

| Command | Mac | Windows / Linux |
| --- | --- | --- |
| Connect | ⌘K | Ctrl+K |
| Frame the job | ⌘F | Ctrl+F |
| Start the job | ⌘↩ (Command+Return) | Ctrl+Enter |
| Pause / resume | ⌘P | Ctrl+P |
| Stop | ⌘. | Ctrl+. |

"Frame" traces round the outside of the job, with the laser off or a faint beam, so you can check where it will burn
before you start.

> **Warning:** **Start the job** fires the laser. Only press it when the material is in place, you have the right eye
> protection on, and you'll stay with the laser while it runs.

## Drawing tools

Press a single key on the canvas to pick a tool. These keys don't work while you're typing in a field.

| Key | Tool |
| --- | --- |
| V | {{tools.select}} Select & move |
| X | {{tools.eraser}} Eraser |
| N | {{tools.node}} Edit nodes |
| F | {{tools.pen}} Freehand pen |
| B | {{tools.curves}} Curves |
| R | {{shape.rect}} Rectangle |
| E | {{shape.ellipse}} Ellipse |
| O | {{shape.polygon}} Polygon |
| S | {{shape.star}} Star |
| L | {{tools.line}} Line / polyline |
| T | {{tools.text}} Text |
| H | {{tools.pan}} Pan |
| M | {{tools.measure}} Measure |

## Canvas

| Key | What it does |
| --- | --- |
| P or C | Center the selection on the work area |
| Delete or Backspace | Delete the selection (or the selected nodes) |
| Arrow keys | Nudge the selection 1 mm (0.1 in when you work in inches) |
| Shift + arrow keys | Nudge 10 times as far |
| Alt (⌥) + arrow keys | Nudge a tenth as far |
| Esc | Finish the line or curve being drawn, cancel, deselect, or clear the measurement |
| Enter | Finish a line or curve |
| Double-click a shape | Edit its nodes |

Nudging works on selected nodes too, when you're editing nodes.

## While drawing and dragging

| Key | What it does |
| --- | --- |
| Shift while drawing | Square, circle or straight lines |
| Shift while rotating | Rotate in 15° steps |
| Alt (⌥) while dragging | Don't snap |
| Shift-click | Add to or remove from the selection |

## Console

In the Console's command box, **↑** and **↓** bring back the commands you typed before.

## LightBurn style

With **LightBurn** chosen under **Keyboard shortcuts**, these keys change. Everything not listed here stays as in the
tables above, including the laser keys.

### Menu commands

| Command | Mac | Windows / Linux |
| --- | --- | --- |
| Ungroup | ⌘U | Ctrl+U |
| Break Apart | ⌥B | Alt+B |
| Convert to Path | ⇧⌘C | Ctrl+Shift+C |
| Flip Horizontal | ⇧⌘H | Ctrl+Shift+H |
| Flip Vertical | ⇧⌘V | Ctrl+Shift+V |
| Weld / Union | ⌘W | Ctrl+W |
| Offset Shapes… | ⌥O | Alt+O |
| Auto-join Shapes | ⌥J | Alt+J |
| Delete Duplicates | ⌥D | Alt+D |
| Export G-Code File… | ⌥X | Alt+X |
| Zoom to Selection | ⇧⌘A | Ctrl+Shift+A |
| Close Tab | ⇧⌘W | Ctrl+Shift+W |
| Art Library… | no key | no key |
| Close Window (Mac) | no key | |

### Canvas keys

| Key | What it does |
| --- | --- |
| L | Align left |
| R | Align right |
| T | Align top |
| B | Align bottom |
| C | Align centers horizontally (in a column) |
| E | Align centers vertically (in a row) |
| P | Center the selection on the work area |
| . (period) | Rotate 90° clockwise |
| , (comma) | Rotate 90° counter-clockwise |
| Shift + > | Rotate 45° clockwise |
| Shift + < | Rotate 45° counter-clockwise |
| Alt (⌥) + ← → ↑ ↓ | Align left, right, top, bottom |
| Alt (⌥) + PgUp | Align centers horizontally (in a column) |
| Alt (⌥) + PgDn | Align centers vertically (in a row) |

On a Mac keyboard without Page Up and Page Down keys, use ⌥ + fn + ↑ and ⌥ + fn + ↓.

In the LightBurn style, Alt + arrow keys align instead of nudging a tenth as far. When you're editing nodes, Alt +
arrow keys still nudge the nodes.

### Drawing tools

L, R, T, B and E align in this style, so those tools move to ⌘ (Ctrl):

| Key (Mac) | Windows / Linux | Tool |
| --- | --- | --- |
| ⌘L | Ctrl+L | Line / polyline |
| ⌘R | Ctrl+R | Rectangle |
| ⌘E | Ctrl+E | Ellipse |
| ⌘T | Ctrl+T | Text |
| ⌘` | Ctrl+` | Edit nodes |

The Curves tool has no key in this style. V, N, F, X, O, S, H and M pick their tools as before.

## Mouse and trackpad

### Zoom and pan

How the scroll wheel works is a preference, under **Mouse wheel** on the **General** tab of Preferences:

- **Scroll pans · ⌘ + scroll zooms** (the default, best for trackpads): scrolling moves the view; hold ⌘ (Ctrl on
  Windows and Linux) while you scroll to zoom.
- **Scroll zooms · ⌘ + scroll pans** (best for a mouse wheel): scrolling zooms in and out where the pointer is; hold ⌘
  while you scroll to move the view.

With the eraser in hand, ⌘ + scroll (Ctrl on Windows and Linux) changes its size instead, and so do **[** and **]**.

**Invert the zoom direction** turns the wheel's zoom the other way round. It doesn't change trackpad pinch-to-zoom.

Other ways to zoom and pan, whatever the setting:

- **Pinch** on a trackpad to zoom.
- **Hold Space and drag** to pan, or drag with the **middle mouse button**, or pick the **Pan** tool (**H**) and drag.
- Use the zoom keys: **⌘=** (Ctrl+=) zooms in, **⌘-** (Ctrl+-) zooms out, **⌘0** (Ctrl+0) shows the whole work area,
  and **⇧⌘0** (Ctrl+Shift+0) zooms to the selection.

> **Tip:** On Windows and Linux with **Scroll zooms** chosen, Ctrl + scroll zooms too. Pan with Space + drag or the
> middle mouse button.

### Clicking

- **Click** an object to select it; **Shift-click** to add it to the selection or take it out.
- **Double-click** a shape to edit its nodes.
- **Right-click** for a menu of the commands that fit what you clicked. The menu shows each command's key, in the
  shortcut style you've chosen.

## Nudging with the arrow keys

Arrow keys move the selected objects a small, exact step, which is handy for lining things up.

1. Select the objects (or, with **Edit nodes**, the nodes) you want to move.
2. Press an arrow key to move them 1 mm, or 0.1 in if you work in inches.
3. Hold **Shift** for 10 times the step (10 mm or 1 in), or **Alt** (⌥) for a tenth of it (0.1 mm or 0.01 in).

Each nudge is one step of **Undo**. In the LightBurn style, Alt + arrow keys align objects instead (see
[LightBurn style](#lightburn-style)).

## See also

- [The PiLight window](02-interface.md)
- [Designing](04-designing.md)
