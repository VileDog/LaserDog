# The PiLight window

This page is a tour of the PiLight window: what each part is for, how to move around your design, and how to make
PiLight look and behave the way you like. It also covers saving your work.

<!-- screenshot: the whole PiLight window, with the toolbars, tool rail, laser tabs, work area and right-hand panels labeled -->

## A quick tour

From top to bottom and left to right, the window has:

- **The menu bar:** at the top of the screen on a Mac, at the top of the window on Windows and Linux.
- **The toolbars:** rows of buttons under the title bar, starting with the PiLight name. Click the name to see
  **About PiLight** and the version you have. At the other end, **Discord** opens PiLight's community server in your
  browser: ask questions, share settings that work and show what you made. Beside it, the yellow coffee cup (Buy me a
  coffee) is a completely optional way to help cover PiLight's costs.
- **The tool rail:** a column of drawing tools down the left side.
- **The laser tabs:** one tab per laser and its design, above the work area.
- **The work area:** the big canvas in the middle. It's drawn to the size of your laser's bed, with rulers, a grid,
  and the **Pages** bar and pointer position along the bottom.
- **The panels:** the **Layers**, **Laser**, **Job** and other panels down the right side.

Every button has a tooltip: rest the pointer on it to see what it does and its keyboard shortcut.

## The toolbars

Out of the box there are two rows of toolbars:

- **File:** {{file.new}} New, {{file.open}} Open…, {{file.save}} Save, {{file.import}} Import artwork… and
  {{file.export}} Save machine code….
- **Edit:** {{edit.undo}} Undo, {{edit.redo}} Redo, {{edit.cut}} Cut, {{edit.copy}} Copy, {{edit.paste}} Paste and
  {{edit.delete}} Delete.
- **Settings:** {{app.prefs}} **Preferences…**, {{app.settings}} **Device Settings…** (work area, origin, power and speed
  limits), {{tools.calibrate}} **Calibrate Laser…** (only while a laser is connected) and
  {{tools.materialTest}} **Material Test…**.
- **Design / Preview:** switch between {{view.design}} drawing your design and {{view.gcode}} previewing the job (see
  [Design and Preview](#design-and-preview)).
- **Shape Tools:** combine and clean up shapes: {{tools.union}} Weld, {{tools.subtract}} Subtract, {{tools.intersect}} Intersect,
  {{tools.exclude}} Exclude, {{arrange.breakApart}} Break apart, {{arrange.combine}} Combine, {{tools.join}} Auto-join,
  {{tools.dedupe}} Delete duplicates, {{tools.offset}} Offset, {{tools.smooth}} Smooth to curves,
  {{tools.mask}} Mask image to shape and {{tools.textOnPath}} Put text on path.
- **Position & Size:** the selection's **X**, **Y**, **Width**, **Height** and **Rotate**, with a
  {{size.lock}} lock to keep its proportions and a 3 × 3 grid that picks the *anchor* (the point that X and Y refer to, and that stays put when
  you resize).
- **Arrange:** {{arrange.group}} group, {{arrange.ungroup}} ungroup, flip ({{arrange.flipH}} horizontal,
  {{arrange.flipV}} vertical), {{arrange.rotate90}} rotate 90°, align and space objects evenly (each button is shown in
  [Align and distribute](04-designing.md#align-and-distribute)), and a {{arrange.move}} button that moves the selection to a spot on the work area, such as its center or a corner.

Buttons that need a selection stay greyed out until you select something.

There is also a **Zoom** toolbar, hidden at first: {{view.zoomIn}} zoom in, {{view.zoomOut}} zoom out,
{{view.zoomFit}} zoom to the work area and {{view.zoomSel}} zoom to the selection.

**To rearrange the toolbars:**

- Drag a toolbar by the grip at its left end to move it along its row, to another row, or below the others to start
  a new row.
- Right-click anywhere in the toolbar area to show or hide each toolbar (a ✓ marks the ones showing), or choose
  **Reset Toolbars** to put them back as they came.
- When a window is too narrow for a whole toolbar, it ends with **»**: click it for the buttons that didn't fit.

PiLight remembers your toolbars between runs.

## The tool rail

The column down the left side holds the drawing tools. Click one, or press its key:

| Tool | Key | What it does |
|---|---|---|
| {{tools.select}} Select & move / {{tools.pan}} Pan | **V**, **H** | Select objects, then move, resize or rotate them; or drag to move your view of the work area. The top button shows the one you used last: click it again for the other |
| {{shape.rect}} Shapes | **R**, **E**, **O**, **S** | {{shape.rect}} Rectangle, {{shape.ellipse}} Ellipse, {{shape.polygon}} Polygon, {{shape.star}} Star; click the button again for more shapes |
| {{tools.text}} Text | **T** | Click on the design and type |
| {{tools.pen}} Freehand pen / {{tools.line}} Line / polyline / {{tools.curves}} Curves | **F**, **L**, **B** | Freehand pen: press and draw. Line: click to add points. Curves: click for corners, drag for curves. One button: it shows the one you used last, click it again for the others |
| {{tools.node}} Edit nodes (flyout: add, delete) | **N** | Change a shape's points and curves (or double-click the shape) |
| {{tools.measure}} Measure / {{tools.nodeCut}} Scissors / {{tools.eraser}} Eraser | **M**, **X** (Eraser) | Drag between two points to measure them; click a line to cut it out of a shape; or swipe over shapes to erase them. One button: it shows the one you used last, click it again for the others |

Below them are {{tools.array}} **Arrays & nesting** (copies in a grid, round a circle or along a path, and packing parts tightly
onto the bed) and {{tools.apps}} **Apps** (QR code / barcode, Box Maker and your art library). A shape's corner radius, sides,
points or teeth are changed with the small {{edit.pencil}} pencil button by the selected shape
([Designing](04-designing.md#shapes)).

> **Tip:** In [Preferences](#preferences) you can switch to LightBurn's keyboard shortcuts if your fingers already
> know them. **Tools ▸ Keyboard Shortcuts…** shows the keys in use and lets you change them.

## The work area

The work area is your laser's bed, drawn to scale. What you draw inside it is where the laser will burn (on most
lasers; see [Lasers](03-lasers.md) for ways to start a job from where the head is).

- **Rulers** run along the bottom and left edges of the work area, in millimeters or inches.
- **The pointer position** is shown at the bottom of the window as **X** and **Y**. PiLight measures from the
  lower-left corner of the work area, with Y going up, as most lasers do.
- **A small dot** marks your laser's origin: the corner (or center) it counts its positions from.
- **The grid** helps you line things up. New and moved objects snap to the grid and to other objects' edges and
  centers. Hold **Alt** while you drag to place something without snapping. You can turn the grid and snapping off
  in [Preferences](#preferences).
- **Right-click** an object for a menu of things you can do with it.

When the work area is empty, it reminds you how to start: draw with the tools on the left, choose
**File ▸ Import Artwork…**, or drop a file onto it.

<!-- screenshot: the work area with a few shapes selected, the rulers, the origin dot and the X / Y readout -->

### Pages

A project can hold several *pages*: separate designs that share one file, for example the front and back of a
sign, or a set of parts for different materials. The **Pages** bar sits at the bottom left of the work area.

- Click the current page's name (with its small picture) to see every page and pick another one.
- Double-click a page's name to rename it, or use the {{page.rename}} pencil button.
- The buttons beside it {{page.add}} **add** a page (it starts empty, with this page's layer settings),
  {{page.duplicate}} **duplicate** this page, and {{page.remove}} **remove** this page. The last page can't be removed.

Each page has its own layers and its own undo history. A job burns the page you're looking at.

## Moving around: zoom and pan

| To | Do this |
|---|---|
| Zoom in / out | **⌘=** / **⌘-** (Ctrl+= / Ctrl+-), or **⌘** + scroll (Ctrl + scroll), or pinch on a trackpad |
| See the whole work area | **⌘0** (Ctrl+0) |
| Zoom to the selection | **View ▸ Zoom to Selection**, **⇧⌘0** (Ctrl+Shift+0); with nothing selected, it zooms to the whole design |
| Pan (move the view) | Scroll, or hold **Space** and drag, or use Pan (**H**), in the top button's flyout |

If you use a mouse with a wheel, you may prefer the wheel to zoom. In
**Preferences ▸ General ▸ Mouse wheel**, choose **Scroll zooms · ⌘ + scroll pans** (Ctrl on Windows and Linux).
**Invert the zoom direction** turns the wheel's zoom the other way round; it doesn't change trackpad pinching.

The **Zoom** toolbar has buttons for all of these: right-click the toolbar area to show it.

## Design and Preview

PiLight has two views of your job, in the **View** menu and on the **Design / Preview** toolbar:

- {{view.design}} **Design** (**⌘1** / Ctrl+1): where you draw and arrange the job.
- {{view.gcode}} **Preview & Machine Code** (**⌘3** / Ctrl+3): the moves the laser will make, how long they take, and the machine
  code PiLight sends to the laser. Use it to check a job before you burn it.

**View ▸ Virtual Laser** (**⌘2** / Ctrl+2) simulates your laser in a window of its own, or brings that window back if you closed it (see
[Try it with the Virtual Laser](01-getting-started.md#try-it-with-the-virtual-laser)).

## Laser tabs

Each tab above the work area holds one laser and its design: the work area, the panels on the right, the pages, the
undo history and the connection are all the tab's own. With tabs you can run two lasers at once, or keep two
designs open side by side. The toolbars, the tool rail and the menus work on the tab in front.

Each tab shows:

- a dot: grey when the laser isn't connected, green when it's connected and ready, blue while it runs a job, and red
  if the laser reports an alarm,
- the file name (**Untitled** until you save it) and the laser's name,
- how far a running job has got, as a percentage,
- a **•** when it has unsaved changes.

**To work with tabs:**

- **File ▸ New Tab** (**⌘T** / Ctrl+T) or the **+** at the end of the tabs opens a new tab. It starts with an empty
  design and no laser: choose one in the **Laser** panel.
- Click a tab to bring it to the front, or press **⌃⇥** / Ctrl+Tab for the next tab and **⌃⇧⇥** / Ctrl+Shift+Tab for
  the previous one.
- Drag a tab left or right to change the order.
- **File ▸ Close Tab** (**⌘W** / Ctrl+W), the tab's **×**, or a middle-click closes a tab. PiLight asks first if it
  has unsaved changes. A tab with a running job can't be closed: stop the job first. The last tab never closes.

A job in a tab at the back keeps running. PiLight tells you when it finishes, stops or runs into a problem. One
laser can only be connected in one tab at a time.

<!-- screenshot: three laser tabs, one running a job with its percentage -->

## The panels

The right side of the window holds the panels, in two groups: one at the top and one at the bottom. Click a
panel's tab to bring it forward.

| Panel | What it's for |
|---|---|
| **Layers** | Your layers and their cut and engrave settings. See [Layers](05-layers.md). |
| **Laser** | Choose your laser, connect to it, and open its Device Settings. See [Lasers](03-lasers.md). |
| **Job** | Frame, start, pause and stop the job; where the job starts; the estimated time. |
| **Move** | Jog (move) the laser head and send it home. |
| **Console** | Messages from the laser, a box to type commands to it, and macros. Use **↑** and **↓** in the box for earlier commands. |
| **History** | The jobs you've run and how long they took. |
| **Rotary** | Settings for a rotary attachment, for engraving round things like cups. |
| **Print & Cut** | Line up cuts with artwork you've printed on paper or vinyl stickers. |

At first, **Layers** and **Console** share the top group, and **Laser**, **Job**, **Move**, **Rotary** and
**History** share the bottom one. **Print & Cut** is hidden.

**To arrange the panels:**

- **Show or hide a panel:** use the **View** menu, where a ✓ marks the panels showing. Or click **＋** in a group
  to bring a hidden panel into it, and the **×** on a panel's tab to close it.
- **Move a panel:** drag its tab to the other group, or to another place among the tabs.
- **Float a panel:** drag its tab out over the design. It becomes a small window of its own that you can move and
  resize. Its title bar has buttons to dock it at the top or the bottom again, or close it.
- **Resize:** drag the line between the two groups to share the height differently, or the left edge of the panels
  to make them wider or narrower.
- **Move all the panels to their own window:** click the window button beside the top group's **＋**, or choose
  **View ▸ Panels in Their Own Window**. You can also drag the empty part of a group's tab strip off the panels. Put
  the window anywhere, also on another screen; the work area fills the room they leave. It always opens with all of it
  on a screen. To put the panels back, click
  the same button, choose the menu item again, or close their window.
- **Start again:** click **＋** in either group and choose **Reset Panel Layout**.

PiLight remembers your panels between runs.

## Units

PiLight works in millimeters (mm), and speeds in millimeters per second (mm/s), unless you choose otherwise. To
change them, open [Preferences](#preferences) and use **Units** on the **General** tab:

- **Millimeters** or **Inches** for lengths.
- **Speed**: **mm/s**, **mm/min**, **in/s** or **in/min**, whichever length unit you use. Until you pick one, speeds are in
  mm/s with millimeters and in/min with inches. The one you pick stays when you switch between millimeters and inches.

Rulers, fields and readouts all follow your choice. Your designs themselves don't change: a 50 mm square stays
50 mm when you switch to inches. The Welcome window (**Help ▸ Getting Started**) also has a quick
**Millimeters** / **Inches** choice.

## Language

PiLight speaks English, Deutsch, Español, Français and 简体中文. To choose, use the **🌐** menu at the right end of
the menu bar. It's a globe, so you can find it even if you can't read the menus yet.

- **Match the system** (the first choice) uses your computer's language when PiLight has it, and English when it
  doesn't. The menu shows in brackets which language that is.
- A language that isn't fully translated yet shows how much is done, such as **(80 %)**. The rest stays in English.

PiLight shows the new language after it starts again: choose **Restart now** to do that straight away, or **Later**.
If you have unsaved changes, PiLight asks before it restarts.

> **Note:** The translations are new and haven't all been checked by native speakers yet. Some windows are still in
> English. If you spot something wrong, **Help ▸ Send Feedback…** helps get it fixed.

## Themes

A theme sets every color in the window. PiLight comes with many, each in a light and a dark version: Drafting
Paper (the one it starts with), Slate, Workshop, Moss, Anodized Blue, Copper, Patina, Amethyst, Garnet, Ember, Laser
Orange, Brass, Denim Apron and Phosphor. There are also **Midnight Blue** (dark only) and **High Contrast** (black
on white, strong borders, for bright rooms and tired eyes).

To pick one, open [Preferences](#preferences) and use **Themes** on the **General** tab:

1. Choose a theme in the **Theme** list. It's grouped into **Custom** (your own), **Light** and **Dark**, and each
   theme has a small chip of its colors. The window changes as you choose, so you can try a few.
2. Turn on **Match the system's light or dark mode** if you'd like PiLight to switch between the theme's light and
   dark versions as your computer does.
3. Click **OK** to keep it, or **Cancel** to go back to the theme you had.

### Making your own theme

1. Choose the theme closest to what you want and click **Edit colors…**. The theme editor opens at the side of the
   window. (This saves your other preferences first.)
2. Every color is listed by what it paints, each with a color picker and a box you can type a color into.
   See-through colors also have a slider for how solid they are. **Light** / **Dark** sets whether text boxes,
   scroll bars and menus are drawn light or dark. **Start again from…** replaces every color with a built-in
   theme's.
3. Give it a **Name** and click **Save theme**. **Cancel** (or Esc) puts everything back.

Editing a built-in theme saves your own copy, so the built-in one never changes. Your own themes have a **Delete**
button in the editor.

You can also work with theme files directly. **Make editable copy** writes the theme in use to a file in your themes
folder, **Themes folder** shows that folder, and **Reload** reads the files again after you've edited them. Theme
files can be shared: put one in your themes folder and click **Reload** to use it.

### Icons

**Icons**, under Themes on the **General** tab, changes how PiLight's icons look: in the toolbars, the tool bar on
the left, the panels and the menus.

- **Icon set** picks a set of icons. **PiLight** is PiLight's own; any other set is a folder of SVG files in your
  icons folder (**Icons folder** shows it). A set doesn't have to have every icon: the ones it leaves out stay
  PiLight's own.
- **Line weight** draws PiLight's own icons **Thin**, **Regular** or **Bold**.

To change single icons, click **Customize icons…**. Every icon is listed by group with its name. Click one and choose
an SVG file to use instead. If you were using PiLight's own icons, the new one is kept in a new set, "My icons". An
icon you've replaced has a ↺ button that puts PiLight's back.

To make a whole set, click **Make editable copy** in Customize Icons. It writes every icon, as it looks now, into a
new set: a folder of SVG files named after the icons (`file.save.svg`, `tools.pen.svg`…). Edit them in any drawing
app (Inkscape, Illustrator, Figma, Affinity), then click **Reload** in Preferences. Draw in `currentColor` and an icon
follows the theme's text color; other colors stay as drawn. Share a set by zipping its folder.

A theme file can name an icon set (`"icons": "Rounded"`), and choosing that theme switches to the set too, if you
have it. You can still pick other icons afterwards.

## Preferences

Open Preferences with **PiLight ▸ Preferences…** on a Mac (**⌘,**), **File ▸ Preferences…** on Windows and Linux
(**Ctrl+,**), or the {{app.prefs}} **Preferences…** button on the **Settings** toolbar. It has two tabs, **General** and
**Workspace**. Your changes take effect when you click **OK**; **Cancel** leaves everything as it was.

**Reset to Defaults** puts every preference, the toolbars, the panels and the window size back to how PiLight came.
It happens straight away, without waiting for **OK**.

<!-- screenshot: the Preferences window on its General tab -->

### General

- **Themes:** see [Themes](#themes).
- **Units:** **Millimeters** or **Inches**, and the unit for **Speed**. See [Units](#units).
- **Keyboard shortcuts:** **PiLight** (single keys such as V, N, B, R and E pick the tools) or **LightBurn**
  (LightBurn's keys for the commands PiLight has: L, R, T, B, C and E align, and ⌘ / Ctrl + L, R, E and T pick
  drawing tools). The laser keys stay the same either way. **Tools ▸ Keyboard Shortcuts…** gives any command a key of
  your own (see [Your own shortcuts](12-shortcuts.md#your-own-shortcuts)).
- **Mouse wheel:** **Scroll pans · ⌘ + scroll zooms** (best for trackpads) or **Scroll zooms · ⌘ + scroll pans**
  (best for a mouse wheel), and **Invert the zoom direction**.
- **Saving:** **Autosave every** so many minutes keeps your unsaved work safe. It starts at half a minute; 0 turns it
  off. See [Autosave and recovering unsaved work](#autosave-and-recovering-unsaved-work).
- **When PiLight opens:** **Check for updates** looks for a newer PiLight each time it opens, and
  **Show Getting Started** shows the Welcome window every time.
- **AI Assistant:** **Let AI assistants work in PiLight** lets an AI assistant on your computer read and edit the
  open design, set up layers and prepare the job. It can never start the laser: only you can, with **Start**.
  **AI assistants can move laser (laser will not fire)** also lets it home, jog and frame; leave it off if anyone
  might have their hands in the machine. **How it works and how to connect…** explains the setup.

### Workspace

- **Work area:** its **Color** on screen: the theme's own, white, or light, medium or dark gray. It stays when you change
  themes.
- **Grid & snapping:** **Show the grid**, **Snap to the grid**, **Grid snap step** (0 picks one for you: 1 mm, or
  1/16 in when you work in inches), and **Snap to objects (edges and centers)**. Hold **Alt** while dragging to skip
  snapping for that move.
- **Drawing:** **Switch to the Select tool after drawing a shape**. With it off, the drawing tool stays on so you can
  draw several shapes in a row.
- **Box selection:** what dragging a box round objects selects. **Fully inside** picks only what sits
  completely inside the box; **Touching** picks everything the box touches, even just an edge; **By direction** (how it starts) picks
  what's fully inside when you drag left to right, and what it touches when you drag right to left. A box that selects
  what it touches is drawn dashed.
- **New text:** the **Default font**, **Default height**, **Bold** and **Italic** for text you add.
- **Imported images:**
  - **Resolution** in dpi sets a picture's starting size: at 254 dpi, each pixel is 0.1 mm.
  - **Anchor new images from their center** gives each imported picture a center anchor.
  - **Shrink large imports to fit the work area** scales pictures bigger than the bed down to about 60 % of it.
  - **Convert color images to grayscale** turns color pictures gray when they come in. It's off to start with, so
    they keep their colors on screen and in your project; the laser always engraves them in gray.
  - **Show images with adjustments** shows pictures as they'll engrave, with their brightness, contrast and
    dithering applied. It's off to start with, so they look as they did when you imported them. It only changes what you see: the laser always uses the settings.

## Saving and opening projects

A PiLight project is a **.pilight** file. It holds every page of your design with its layers and settings, the
pictures in it, and which laser it was made for. When you open it again, PiLight switches to that laser if it's on
your list.

| To | Choose |
|---|---|
| Start a new, empty project | **File ▸ New Project** (**⌘N** / Ctrl+N) |
| Open a project | **File ▸ Open Project…** (**⌘O** / Ctrl+O) |
| Open one of the last ten projects | **File ▸ Open Recent** (**Clear Menu** empties the list) |
| Save | **File ▸ Save Project** (**⌘S** / Ctrl+S) |
| Save under a new name or place | **File ▸ Save Project As…** (**⇧⌘S** / Ctrl+Shift+S) |

On a Mac or Windows PC you can also double-click a **.pilight** file: PiLight starts and opens it. If PiLight is already
running, the project opens there, or PiLight shows the tab that already has it.

**Open Project…** opens PiLight projects and LightBurn projects (**.lbrn2** and **.lbrn**). A LightBurn project
opens as a new, unsaved design; save it to keep it as a PiLight project. If the tab in front is empty, the project
opens there; otherwise it opens in a new tab.

**New Project** asks first if you have unsaved changes.

Other ways in and out:

- **File ▸ Import Artwork…** (**⌘I** / Ctrl+I) adds a drawing or picture to the open design: SVG, DXF, PDF, AI, PNG,
  JPG and more. You can also drop files onto the window.
- **File ▸ Export G-Code File…** (**⌘E** / Ctrl+E) saves the job as a file of machine code, for lasers you load from a
  file or card.
- **File ▸ Export Artwork as SVG…** saves the design as an SVG drawing.

## Autosave and recovering unsaved work

PiLight keeps a safe copy of your unsaved work every half a minute (you can change how often in
[Preferences](#preferences)). It covers every tab. If PiLight or your computer stops unexpectedly, the next time
PiLight opens it shows **Recover unsaved work**, naming the files and when they were saved:

- **Recover** brings the work back, each in its own tab. It's still unsaved, so save it to keep it.
- **Discard** throws the copy away.

When you quit PiLight normally, your tabs come back next time with their lasers and files. If you choose
**Close without saving** when you quit, PiLight doesn't keep that unsaved work, and it won't offer it back.

> **Tip:** Autosave is a safety net, not a replacement for saving. Save your project with **⌘S** (Ctrl+S) whenever
> you've done something you'd hate to lose.

## Undo and redo

**Edit ▸ Undo** (**⌘Z** / Ctrl+Z) takes back your last change to the design. **Edit ▸ Redo** (**⇧⌘Z** on a Mac,
Ctrl+Y on Windows and Linux) puts it back. The **Edit** toolbar has the same buttons.

- PiLight remembers up to 200 steps.
- Each page in each tab has its own history, so undo on one page never changes another.
- Opening a project or starting a new one starts a fresh history.
- While you're typing in a box, undo and redo work on the text in that box.

## See also

- [Getting started](01-getting-started.md)
- [Keyboard and mouse](12-shortcuts.md)
- [Designing](04-designing.md)
