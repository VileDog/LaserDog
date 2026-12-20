# Designing

The design area is where you draw, import and arrange what the laser will burn. This page goes through every drawing
tool, the toolbars along the top, and the commands for shaping, lining up and copying your work.

Lengths are in mm. You can switch to inches (and speeds per minute) in **Preferences… ▸ General ▸ Units**; every field
on this page follows that choice.

## The design area

The big area in the middle is your laser's work area: the space the laser head (or a galvo laser's beam) can reach.
Coordinates are shown the way the laser counts them: 0, 0 is the lower-left corner and Y goes up. The readout at the
bottom of the design area shows where the pointer is.

<!-- screenshot: the PiLight window with the tool rail on the left, the toolbars along the top and a small design on the work area -->

- **Zoom** with **⌘=** (Ctrl+=) and **⌘-** (Ctrl+-), or pinch on a trackpad. **⌘0** (Ctrl+0) shows the whole work
  area and **View ▸ Zoom to Selection** (**⇧⌘0**, Ctrl+Shift+0) fills the view with what's selected.
- **Pan** (move the view) by holding Space and dragging, or with the scroll wheel. Whether scrolling pans or zooms is
  set in **Preferences… ▸ General ▸ Mouse wheel**.
- **Snapping** pulls what you draw or drag onto the grid and onto the edges and centers of other objects. Turn either
  on or off in **Preferences… ▸ Workspace ▸ Grid & snapping**. Hold Alt while dragging to skip snapping for that move.

You can also drop files from your computer straight onto the window to import them (see
[Importing artwork](#importing-artwork)).

### Selecting, moving and resizing

With the {{tools.select}} **Select & move** tool (**V**):

- Click an object to select it. Shift-click adds it to the selection, or takes it out.
  With several selected, a click on one of them selects just that one; dragging moves them all.
- Selected objects glow in the accent color along their outlines, with a dashed box and handles round them all, so
  you can tell a selected shape from an unselected one inside or on top of it.
- Drag a box round objects to select them. Drag left to right to pick only what sits completely inside the box; drag
  right to left to pick everything it touches (that box is drawn dashed). Shift-drag adds to what's selected. To have
  it work one way whichever way you drag, change **Box selection** in **Preferences ▸ Workspace**.
- Clicking any part of a group selects the whole group (see [Groups](#groups)). Double-click it to
  work on its parts.
- Drag a selected object to move it. Arrow keys nudge the selection 1 mm (0.1 in when working in inches); hold Shift
  for 10 times that, or Alt for a tenth.
- Drag a handle to resize. While the {{size.lock}} lock on the **Position & Size** toolbar is closed, the proportions
  are kept, from a corner or from a side (the other way grows or shrinks by as much). Click it to {{size.unlock}}
  unlock and stretch freely: a corner changes both ways, and the handles in the middle of each side one way only. With
  the lock open, hold Shift while dragging to keep the proportions.
- Drag the round handle above the selection to rotate it. Hold Shift to turn in 15° steps.
- **Esc** deselects (and, with nothing selected, leaves a group you're editing). **⌘A** (Ctrl+A) selects everything; **Delete** or **Backspace** deletes the selection.

The point that stays put while you resize or rotate is the selection's anchor point; see
[Position & Size](#the-position-and-size-toolbar).

## The tool rail

The column of buttons down the left side holds the drawing tools. Hover over a button to see its name and its
keyboard key. Buttons with a small solid triangle in the corner open a flyout with more choices.

| Button | Key | What it does |
|---|---|---|
| {{tools.select}} Select & move / {{tools.pan}} Pan (flyout) | **V**, **H** | Select, move, resize and rotate objects; or drag to move the view |
| {{shape.rect}} Shapes (flyout) | **R**, **E**, **O**, **S** | Rectangle, Ellipse, Polygon, Star, and a library of ready-made shapes |
| {{tools.text}} **Text** | **T** | Place a line of text and type it |
| {{tools.pen}} Freehand pen / {{tools.line}} Line / polyline / {{tools.curves}} Curves (flyout) | **F**, **L**, **B** | Freehand pen draws whatever your hand does; Line draws straight lines from point to point; Curves places curves and corners point by point |
| {{tools.node}} Edit nodes / {{tools.nodeAdd}} Add / {{tools.nodeDelete}} Delete (flyout) | **N** | Change a shape's outline point by point |
| {{tools.measure}} Measure / {{tools.nodeCut}} Scissors / {{tools.eraser}} Eraser (flyout) | **M**, **X** (Eraser) | Measure the distance between two points; cut a line out of a shape; or swipe over shapes to erase them |
| {{tools.array}} Arrays & nesting (flyout) | | Copies in a grid, round a circle or along a path; nest parts |
| {{tools.apps}} Apps (flyout) | | QR code / barcode, Box Maker, Art library |

The keys work whenever you aren't typing in a field. After you draw a shape, the tool stays on so you can draw
several in a row. If you'd rather go back to Select & move each time, turn on **Preferences… ▸ Workspace ▸ Drawing ▸
Switch to the Select tool after drawing a shape**.

New shapes, lines and text go on the layer you're working on (the one last clicked in the Layers panel, or the layer
of the object last selected). Layers hold the laser settings; see [Layers](05-layers.md).

### Shapes

The Shapes button shows the shape you used last (a rectangle to start with). Click it to draw that shape; click it
again, or click its corner triangle, to open the flyout.

To draw a shape, drag on the design area from one corner to the opposite one. Hold Shift to keep it 1:1 (a square, a
circle, a regular polygon).

The top row of the flyout has the basic shapes:

- {{shape.rect}} **Rectangle** (**R**)
- {{shape.ellipse}} **Ellipse** (**E**)
- {{shape.polygon}} **Polygon** (**O**): six sides to start with; change them with the pencil button.
- {{shape.star}} **Star** (**S**): five points to start with; change them with the pencil button.

Below them is the shape library:

- {{shape.triangle}} **Triangle**
- {{shape.rtriangle}} **Right triangle**
- {{shape.diamond}} **Diamond**
- {{shape.trapezoid}} **Trapezoid**
- {{shape.arrow}} **Arrow**
- {{shape.darrow}} **Double arrow**
- {{shape.cross}} **Cross**
- {{shape.speech}} **Speech bubble**
- {{shape.tag}} **Gift tag** (a tag with a hole for the string)
- {{shape.gear}} **Gear**
- {{shape.heart}} **Heart**
- {{shape.shield}} **Shield**
- {{shape.crescent}} **Crescent**
- {{shape.ring}} **Ring / washer**
- {{shape.scallop}} **Scalloped circle**
- {{shape.spiral}} **Spiral**

Each is drawn to fill the box you drag out.

A selected shape that has settings shows a small {{edit.pencil}} pencil button at its top-right corner. Click it for a panel with
everything that shape can change: **Corner radius** for a rectangle, **Sides** for a polygon, **Points** and **Inner
radius** for a star, **Teeth**, **Root depth** and **Corner radius** for a gear, and so on. The changes show on the
design as you make them. Click elsewhere or press **Esc** to close it. An ellipse or a heart has nothing to change, so
it has no button.

<!-- screenshot: the Shapes flyout open, with the basic shapes on top and the shape library below -->

#### Rounded corners

Select a rectangle, polygon, star, closed line shape or a library shape whose tooltip says "corners can be rounded",
click its pencil button and set **Corner radius**, in mm. This rounds every corner. Circles, open lines, text and pictures
can't take a corner radius this way.

**To round a single corner**, select the shape with the {{tools.select}} **Select** tool. A small dot sits just inside each corner:
drag it inward. The corner becomes a true arc, and its radius shows as you drag, in steps of 0.1 mm. Hold **Alt**
for a slower drag and finer steps. Drag the dot back out to the corner to make it sharp again.

- It works on corners between two straight lines, also on imported art, turned shapes and open lines. For a shape in a group,
  [enter the group](#groups) first.
- The arc can use as much of the two lines as the neighboring corners leave.
- Rectangles, polygons, stars and other shapes with a **Corner radius** setting keep true arcs when you resize them.
- Setting **Corner radius** with the pencil button gives all corners the same radius again.
- No dots? Zoom in: they only show where the lines are long enough on screen.

### Freehand pen

With the {{tools.pen}} **Freehand pen** (**F**), press the mouse button and draw, as with a pen on paper. Let go to finish.

- PiLight steadies your line and turns it into smooth curves with only a few nodes. Sharp corners stay corners.
- **To close the shape**, let go near where you started. A ring shows when you're close enough. Fill layers only engrave closed
  shapes.
- **To carry on an open line**, start or let go near its end node, on the same layer: the stroke becomes part of that line. Draw
  from one end of it to the other to close the shape.
- Zoom in for finer detail: the smoothing works at the size you see on screen.
- Any other stroke is its own object. To adjust one, [edit its nodes](#editing-nodes).

### Curves

The {{tools.curves}} **Curves** tool (**B**) draws outlines made of curves and corners, point by point:

1. Click to place a corner point.
2. Click and drag to place a smooth point; the drag pulls out the curve's handles.
3. Click the first point to close the shape, or press **Esc**, **Enter** or double-click to finish an open line.

### Line / polyline

{{tools.line}} **Line / polyline** (**L**) draws straight segments. Click to add each point. Click the first point to close it into a
shape (its pencil button then rounds the corners), or press **Esc**, **Enter** or double-click to finish an
open line. Hold Shift for straight lines.

### Text

{{tools.text}} **Text** (**T**): click where the text should go. PiLight places a word there with all of it selected, so just type
to replace it. See [Text and fonts](#text-and-fonts).

### Measure

{{tools.measure}} **Measure** (**M**): drag between two points. The bar at the bottom of the design area shows the distance, how far
across (Δx) and down (Δy), and the angle. It snaps to objects and the grid (Alt skips that); Shift keeps the line
straight or at 45°. **Esc** clears it. Measuring changes nothing in the design.

### Pan

{{tools.pan}} **Pan** (**H**): drag to move the view. It shares the top button of the tool rail with **Select & move**: click that
button again (or its corner) and pick Pan. You can also hold Space and drag with any tool.

## The toolbars

The toolbars along the top of the window hold buttons for the commands in the menus. Out of the box they are
**File**, **Edit**, **Settings**, **Design / Preview** and **Shape Tools** on the first row, and **Position & Size**
and **Arrange** on the second.

- Drag a toolbar by its grip (the handle on its left) to move it, put it in another row, or start a new row.
- Right-click the toolbar area to show or hide toolbars. The **Zoom** toolbar is hidden to start with.
  **Reset Toolbars** puts them back the way they were.
- When a toolbar doesn't fit, a **»** button at its end shows the rest.

Buttons are grayed out until the selection suits them (two objects to align, three to space evenly, and so on).

## The Position and Size toolbar

The **Position & Size** toolbar shows where the selection is and how big it is, and lets you type exact values.

<!-- screenshot: the Position & Size toolbar with X, Y, the lock, Width, Height, the 3 × 3 anchor grid and Rotate -->

- **X** and **Y**: where the anchor point is. X is measured from the left edge of the work area, Y up from the bottom.
  Type a value to move the selection there.
- **Width** and **Height**: the size of the selection. Type a value to resize it.
- The lock between them: when it's {{size.lock}} closed, width and height change together so nothing gets stretched,
  whether you type a size or drag a handle. Click it to {{size.unlock}} unlock and set them separately. PiLight
  remembers it.
- The **anchor** (the 3 × 3 grid of squares): picks which point of the selection X and Y refer to, and which point
  stays put when you resize or rotate. The middle square is the center; the corners and sides are the box's corners
  and sides. Each object remembers its own anchor; when the selected objects have different anchors, no square is
  lit. The anchor you pick last is used for new objects.
- **Rotate**: type an angle in degrees and press **Enter** to turn the selection about its anchor point. A positive
  angle turns counterclockwise, a negative one clockwise.

> **Tip:** Imported pictures can get a center anchor of their own: turn on **Preferences… ▸ Workspace ▸ Imported
> images ▸ Anchor new images from their center**.

## Text and fonts

Text in PiLight is turned into outlines as you type, so the laser can burn any font installed on your computer.

### Adding and changing text

1. Choose **Text** (**T**) and click on the design area.
2. Type. **Enter** starts a new line.
3. Press **Esc** or click somewhere else to finish.

To change the words later, double-click the text with Select & move and type. If you delete every letter, the text
is removed.

New text starts with the font, height, bold and italic settings from **Preferences… ▸ Workspace ▸ New text**
(**Default font**, **Default height**, **Bold**, **Italic**).

### Text settings

A selected text shows a small **A** button at its top-right corner. Click it for the text's settings, which apply to
the whole text:

- **Font**: pick from the fonts on your computer, with a search box. If a project uses a font that isn't installed,
  the font box says so and a fallback font is used.
- **Orientation**: **Horizontal** (the usual) or **Vertical**: the letters stand upright one under the other, and each
  line becomes a column, left to right (right to left when the text has Chinese, Japanese or Korean letters). In vertical text the alignment buttons put shorter columns at the top, middle
  or bottom, letter spacing adds space down a column, and line spacing becomes column spacing.
- **Size**: the height of the text, in mm.
- **Style**: **B** (bold), **I** (italic), and whether lines are aligned left, centered or right.
- **Letter spacing**: extra space between letters, in mm (a negative value tightens them).
- **Line spacing**: the distance between lines, as a multiple of the text size.

Resizing a text with its handles changes its size setting to match.

<!-- screenshot: a selected text with the A badge open showing Font, Size, Style, Letter spacing and Line spacing -->

### Variable text

The **A** button also has **Variable text**: codes you can put in a text that change from job to job. Click a code to
add it:

- `{n}`: a serial number (`{n:4}` pads it to 4 digits, such as 0042). **Next serial** and **Step** set the numbers.
- `{date}` and `{time}`: today's date and the time. `{date:DD/MM/YY}` sets the date's layout.
- `{csv:Name}`: the "Name" column of the current row of a spreadsheet (CSV file), for names on tags and the like.

Turn on **Advance after each job** to move on to the next serial number and row each time you start a job. The badge
shows what the next job will burn.

### Text on a path

You can lay text along a curve, such as round a circle:

1. Draw the text and the shape it should follow.
2. Select both.
3. Click {{tools.textOnPath}} **Put text on path** on the **Shape Tools** toolbar, or right-click and choose **Put Text on Path**.

The shape is now the text's path. It's hidden and isn't engraved, but PiLight keeps it with the text, and shows it as a
dotted line while the text is selected. If you want the shape engraved too, duplicate it first.

A selected text on a path has two small buttons at its top-right corner. **A** has the text's own settings, and
double-clicking the text lets you type in it. The {{tools.textOnPath}} button below it is for the path. Click it to show
the path: move it, resize it, or double-click it to change its nodes, and the text follows. Click the button again, press
**Esc** or select something else to hide the path again.

While the path is shown, a small window beside it has these settings:

- **Slide**: moves the text along the curve.
- **Offset**: the gap between the curve and the bottom of the letters.
- **Letter spacing**: extra space between letters.
- **Flip to other side**: puts the text on the other side of the curve (on a circle: inside, along the bottom).
- **Remove Path**: makes the text straight again. The path becomes a shape of its own. (Deleting the path while it's
  shown also makes the text straight.)

### Turning text into plain outlines

**Arrange ▸ Convert to Path** (**⇧⌘P**, Ctrl+Shift+P) turns text, QR codes and shapes into plain outlines. You can
then edit their nodes, but you can no longer type in the text or change the shape's settings.

## Editing nodes

Every outline is made of nodes (points) joined by straight or curved segments. Node editing lets you change an outline
point by point.

To start, select one shape and choose {{tools.node}} **Edit nodes** (**N**), or double-click the shape. (Double-clicking a text types
in it instead; convert the text to a path first to edit its nodes.) Editing the nodes of a rectangle, polygon or other
drawn shape turns it into a plain outline, so its corner radius can't be changed afterwards.

<!-- screenshot: a curve in node editing, with selected nodes and their orange handles -->

### The node tools

Click the node button again, or its corner triangle, to open the flyout. The top row has the tools:

- {{tools.node}} **Edit nodes**: select and move nodes, handles and lines.
- {{tools.nodeAdd}} **Add nodes**: click a line of the shape to add a node there. A dot shows where it will go. The shape
  stays the same until you move the node, which you can do with this tool too.
- {{tools.nodeDelete}} **Delete nodes**: click a node to delete it. Its neighbors are joined.

The {{tools.nodeCut}} **Scissors** are in the flyout of the {{tools.measure}} Measure button. Click a shape to show its nodes, then
click a line to cut it out of the shape, from one node to the next. It turns red before you click. To cut out a shorter
piece, add a node at each end of it first.

Cutting a piece out of a closed shape leaves it open. That's fine for Line and Cut layers, but Fill layers only engrave
closed shapes.

### Moving and selecting nodes

With {{tools.node}} **Edit nodes**:

- Drag a node to move it. Drag an orange handle to change the curve next to it. Hold Alt while dragging a handle to
  move it on its own, which makes a sharp corner from a smooth one.
- Click a node to select it; Shift-click or drag a box to select several.
- Click a line to select the nodes at both its ends. Drag a line to bend it.
- Double-click a line to add a node there.
- **Delete** or **Backspace** removes the selected nodes.
- Arrow keys nudge the selected nodes (Shift ×10, Alt ×0.1).
- **Esc** finishes.

### Changing the selected nodes

The rest of the flyout works on the nodes you've selected. It stays open while you click on the design.

- {{tools.nodeCorner}} **Corner**: makes nodes sharp corners.
- {{tools.nodeSmooth}} **Smooth**: the curve runs through the node without a corner.
- {{tools.nodeSym}} **Symmetric**: smooth, and both handles keep the same length.
- {{tools.nodeToLine}} **Make straight** / {{tools.nodeToCurve}} **Make curved**: changes the lines between the selected nodes.
- {{tools.nodeJoin}} **Join into one node**: joins two end nodes of open lines halfway between them.
- {{tools.nodeJoinLine}} **Join with a line**: draws a line between two end nodes.
- {{tools.nodeBreak}} **Break path**: opens a closed outline at the node, or splits an open line in two there.
- {{tools.nodeCutSeg}} **Delete segment**: cuts out the lines between the selected nodes.
- {{tools.nodeDelete}} **Delete nodes**: the same as the Delete key.
- **X** and **Y**: with one node selected, type exactly where it should be.

While editing nodes, right-click a node, a line or a shape for the same actions and a few more. They work on the node or
line you clicked (or on everything selected, if it's part of that). On a line, **Add Node Here** adds a node right there.
Right-clicking another shape switches to that one. **Smooth**, **Symmetric**, **Corner**, **Make
Straight** and **Make Curved** work on the whole outline when no node is selected.

- **Open / Close Path**: closes an open line into a shape, or opens a closed one.
- **Simplify** (**Light**, **Medium**, **Strong**): removes nodes that hardly change the shape. Outlines that already
  have curves are left alone.
- **Fit Curves**: replaces jagged outlines with smooth curves.
- **Done Editing Nodes**: back to Select & move.

## Shape tools

The **Shape Tools** toolbar and the **Tools** menu change outlines. Most need closed shapes (outlines that end where
they start).

### Weld, Subtract, Intersect and Exclude

Select two or more shapes, then:

- {{tools.union}} **Weld** (**Tools ▸ Weld / Union**): merges them into one outline, with the lines where they overlap removed.
- {{tools.subtract}} **Subtract**: cuts the shapes you selected later out of the first one you selected.
- {{tools.intersect}} **Intersect**: keeps only the area where they overlap.
- {{tools.exclude}} **Exclude**: keeps everything except where they overlap.

The result is one new object on the layer of the first shape you selected, and the originals are removed.

On the Shape Tools toolbar, rest the pointer on one of these buttons to see the result on the canvas before you
click: it's shaded in, and the shapes it replaces fade back. Move to another button to compare. On a Mac, highlighting
them in the **Tools** menu or the right-click **Shape Tools** menu shows the result the same way.

### Combine and Break Apart

- {{arrange.combine}} **Combine** (**Arrange ▸ Combine**, **⌥⌘C**, Ctrl+Alt+C) makes several objects into one, so shapes inside other
  shapes act as holes when engraved. Unlike Weld, the outlines themselves don't change.
- {{arrange.breakApart}} **Break Apart** (**Arrange ▸ Break Apart**, **⌥⌘B**, Ctrl+Alt+B) does the opposite: one object per shape. Holes
  stay with the shape they're in; break a single shape apart and its holes become objects too. Text isn't broken apart.

### Auto-join and Delete Duplicates

These fix artwork from other programs, especially DXF and SVG files. They work on the selection, or on everything when
nothing is selected, except objects on locked and hidden layers.

- {{tools.join}} **Auto-join** (**Tools ▸ Auto-join Shapes**) joins open lines whose ends touch (within 0.1 mm) into continuous
  outlines.
- {{tools.dedupe}} **Delete Duplicates** (**Tools ▸ Delete Duplicates**) removes shapes and lines lying on top of each other, so nothing
  is cut twice.

Both join the selected objects on each layer into one object.

### Tangent circles

{{tools.tangent}} **Tools ▸ Tangent Circles** draws a circle that touches three circles you already have, handy for
filling the gaps between round parts or laying out rings and medallions.

1. Select exactly three circles (shapes as wide as they are tall, such as circles drawn with the Ellipse tool and Shift).
2. Choose **Tools ▸ Tangent Circles**. Every circle that touches all three shows in light red: up to eight, some
   between the three, some round them.
3. Click the one you want. It's added as a circle on the current layer. Shift-click to add one and keep the others
   on offer; press Esc when you're done.

The circles you add are circles too, so you can select them with others to make more.

### Offset

An offset draws an outline again a set distance further out, further in or both, for example a border round a sign or
a wider margin for a sticker. (To make up for the width the beam burns away, use
[Kerf offset](05-layers.md#kerf-offset-cut-layers) on a Cut layer instead.) Select the shapes, then click the {{tools.offset}} Offset
button on the **Shape Tools** toolbar or choose **Tools ▸ Offset Shapes…** (**⇧⌘O**, Ctrl+Shift+O):

- **Outward**, **Inward** or **Both**: which side of the shape. **Both** makes one outline on each side.
- **Distance**: how far.
- **Corners**: **Round**, **Bevel** (cut off straight) or **Sharp**.
- **Outer outlines only**: leaves out holes and shapes that lie inside another one, for example for a border round
  lettering. It's there only when the selection has some.
- **Keep original**: keep the original shape as well; off, the offset takes its place.

The design shows the result as you change the settings. Click **Offset** to make it: the new outlines are selected, ready
to move to another layer. Only closed shapes can be offset. Both places remember the values you used last, until you quit.

### Smooth to curves

The {{tools.smooth}} Smooth button on the **Shape Tools** toolbar turns jagged outlines (from traced pictures, offsets, polylines) into
smooth curves; sharp corners stay sharp. **Tolerance** is how far the curve may stray from the outline: bigger gives
fewer nodes and smoother curves. Click **Smooth**.

### Eraser

The {{tools.eraser}} **Eraser** (**X**) is in the flyout of the {{tools.measure}} Measure button on the tool rail. A ring at the mouse shows how much it
covers.

- **To make it bigger or smaller**, hold **⌘** (Ctrl on Windows and Linux) and scroll, or press **]** and **[**. PiLight remembers
  the size. It's a size on screen, so zooming in erases something finer. The bar below the design shows the real width.
- **To zoom with the eraser in hand**, pinch on a trackpad or use **⌘=** and **⌘-** (Ctrl+= and Ctrl+-).

Swipe over shapes to erase what it passes over: the design shows the cut as you go. Hold **Shift** for a straight swipe, or click
once to erase a round spot. **Esc** puts the eraser away.

What happens depends on how you swipe:

- **Across a shape** cuts a path through it, with new lines along both sides of the eraser, so the pieces are closed shapes. A swipe
  that ends inside leaves a notch.
- **Along a line** only takes the line away: nothing is cut and no lines are added. PiLight sees that most of the swipe follows the
  line. On Fill layers it shaves the edge off instead, so the shape stays closed and filled.
- **Gaps from earlier erasing** in a shape you swipe through are mended first, so you end up with whole shapes. So are other
  small gaps in its outline.
- **Open shapes** are cut the same way and keep a wide opening. A swipe through the opening runs the new lines out to it.
- **Separate lines** are connected along both sides too, when the swipe crosses two of them on the same layer.
- **A line with nothing to connect to** just gets a gap.
- **On Fill layers** a swipe in the middle of a shape makes a hole. On Line and Cut layers a swipe that touches no lines
  does nothing.

Everything under the eraser is erased, selected or not, so hide or lock layers you want to keep safe. Pictures aren't
erased. Press **Esc** before you let go to change your mind, or undo afterward.

Text, barcodes and shapes with settings become plain outlines once you've erased part of them. When a
shape comes apart, each piece is an object of its own, so you can select, move or delete it. **Group** keeps them together.

### Convert to Bitmap

Right-click shapes or text and choose **Convert to Bitmap** to turn them into one picture in the same place, on an
Image layer. Shapes on line layers come out as thin outlines, everything else filled.

## Align and distribute

Select two or more objects, then use the **Arrange** toolbar or the **Arrange** menu:

- {{arrange.alignLeft}} **Align Left**, {{arrange.alignRight}} **Align Right**, {{arrange.alignTop}} **Align Top**,
  {{arrange.alignBottom}} **Align Bottom**: line up those edges with the edge of the whole selection.
- {{arrange.alignHCenter}} **Align Centers Horizontally**: lines the centers up in a column.
- {{arrange.alignVCenter}} **Align Centers Vertically**: lines the centers up in a row.
- {{arrange.alignCenter}} **Center on Each Other**: lines the centers up both ways.

With three or more objects selected:

- {{arrange.distH}} **Distribute Horizontally** (**Space evenly across** on the toolbar) and {{arrange.distV}} **Distribute Vertically** (**Space evenly
  down**) spread the centers evenly between the two outermost objects.

{{arrange.centerBed}} **Center on Work Area** (**P** or **C**) moves the selection to the middle of the work area.

### Moving to a spot on the work area

The {{arrange.move}} button with a ▾ at the end of the **Arrange** toolbar moves the selection, as one block, to a spot on the work
area: **Center**, a corner, or an edge. **Laser Position** puts its center where the laser head is (connect to the
laser first, so PiLight knows where that is).

On GRBL lasers (GRBL is the control software many lasers with a moving head run), the same menu can also move the
laser head, with the beam off, to a spot on the selection: its center, a corner or the middle of a side. This also
needs the laser connected.

## Flip and rotate

- {{arrange.flipH}} **Flip Horizontal** and {{arrange.flipV}} **Flip Vertical** (Arrange menu and toolbar) mirror the selection about its center.
- {{arrange.rotate90}} **Rotate 90°** turns it a quarter turn clockwise.
- For any other angle, use the **Rotate** box on the Position & Size toolbar, or drag the rotate handle above the
  selection.

Rotating turns the selection about its anchor point (the 3 × 3 grid on the Position & Size toolbar).

## Groups

A group keeps objects together: a click selects them all, and they move, resize and copy as one.

- {{arrange.group}} **Arrange ▸ Group** (**⌘G**, Ctrl+G) groups the selected objects.
- {{arrange.ungroup}} **Arrange ▸ Ungroup** (**⇧⌘G**, Ctrl+Shift+G) takes them apart again.

Groups can sit inside other groups. Grouping a group with other objects keeps the first group inside the new one, and
Ungroup takes off one level at a time, so the inner group comes back as it was.
On imported artwork that's one object with several outlines and isn't in a group, Ungroup does the same as
[Break Apart](#combine-and-break-apart).

**To change something inside a group** without taking it apart, double-click the group, or right-click it and choose
{{arrange.enterGroup}} **Enter Group** (also in the **Arrange** menu). A dotted frame shows round the group and
everything else turns faint. Now each part is an object of its own:

- Click a part to select, move, resize or delete it, or to put it on another layer. Double-click it to edit its nodes or
  its text. Double-click a group inside the group to enter that one too.
- What you draw, paste or duplicate goes into the group. **⌘A** (Ctrl+A) selects only what's in the group.
- To leave, click an object outside the group, press **Esc** (the first press deselects), double-click an empty spot
  outside it, or choose {{arrange.exitGroup}} **Exit Group** from the right-click or **Arrange** menu. Exit Group goes up one level and
  selects the group you were in.

Grouping doesn't change layers: objects in one group can be on different layers and burn with different settings.

## Arrays and nesting

The {{tools.array}} Arrays & nesting button on the rail makes copies of the selection in a pattern, with a live preview on the
design. **Tools ▸ Grid / Circular Array…** opens it too. Pick the kind at the top of the flyout
({{tools.array}} grid, {{array.circular}} circular, {{array.path}} along a path or {{arrange.nest}} nest), change the settings,
and click **OK** to add the copies. **Cancel**, **Esc**, clicking the button again or opening
another flyout closes it without changing anything.

While the flyout is open you can still click on the design to change what's selected. When you copy several objects
at once, each copy is grouped, so the copies move as units.

**Group**, beside **OK**, is on to start with: everything the array makes goes into one group, the original included, so
it all moves together. (Along a path, only the copies are grouped, as the original stays off to the side.) Turn it off to
get separate copies, or choose **Arrange ▸ Ungroup** later.

<!-- screenshot: the Arrays flyout on Grid array, with ghost copies previewed on the design -->

### Grid array

- **Columns** and **Rows**: how many across and down, counting the original.
- **Gap X** and **Gap Y**: the space between copies, in mm.

### Circular array

- **Copies**: how many, counting the original.
- **Angle to fill**: 360 spreads them evenly round a full circle; less makes an arc with a copy at each end.
- **Radius**: the size of the circle. Its center is placed straight below the selection, so the original sits at 12
  o'clock.
- **Rotate copies**: on, the copies turn to face the center, like spokes; off, they keep their direction.
- **Clockwise**: the direction the copies go round.
- **Custom center**: set the circle's center yourself with **Center X** and **Center Y**.

### Copies along a path

1. Select the object to copy.
2. Shift-click the line or shape to follow. It must be picked last.
3. Set **Copies** (evenly spaced; an open line gets one at each end), **Slide** (moves them all along the path) and
   **Turn to follow the path**.

The original and the path stay where they are; delete them afterwards if you don't need them.

### Nest parts

Nesting packs parts by their real shape into the smallest rectangle it can find, to save material. The packed parts stay
about where they were, inside the work area. The design shows the result live as you change the settings; nothing is
kept until you click **OK**, and **Start** and **Frame** wait until then. It works on the selection, or
on everything when nothing is selected. Then objects on locked and hidden layers stay where they are, and so does a
group with such an object in it.

- **Packing style**: how parts may turn to take up the smallest area.
  **Any angle** turns each part whichever way packs best. **90 degree increments** allows 0, 90, 180 and 270 degrees.
  **Maintain orientation** doesn't turn anything, for example to keep the wood's grain running one way.
- **Page margin**: the space kept free along the edges of the work area or the piece of material, for example for clamps
  or a rough edge. It's the same on every page.
- **Part margin**: the least distance between any two parts' outlines. At 0 they touch. Allow for the kerf.
- **Nest into**: **Work area** packs the parts anywhere on it. **Measured material** packs them into a piece of the
  **Width** and **Height** you give: the piece is drawn dashed, with its size, where the parts were, and the parts go in
  its top-left corner, so what's left of the piece stays in one part. Lay the material there on the laser, or move the
  nested parts to where it is.
- **Multipage**: on, parts that don't fit go onto new pages after this one and are nested there, as many pages as it
  takes. While the panel is open the canvas zooms out and draws the new pages beside this one; **OK** adds them. Each has
  this page's layers and settings, and you run them one by one: put in a new sheet, pick the next page and press **Start**.
  One **Undo** on this page takes the new pages away and puts all the parts back.
  Each page is made as full as possible before the next one starts, so you can stop after any of them with little waste.
- **Group**: on, the nested parts go into one group, so they move together (one group on each page).

The first result comes at once. For a tighter one, press **Keep Improving**: PiLight goes on trying other layouts and shows
each better one it finds, with how much smaller it is or how many more parts fit. The longer it runs, the better the
result tends to be. It stops when you press **Stop** or click **OK**, when you change the design or a setting, or after a
minute without finding anything better. With more pages it searches them one after another, 20 seconds without anything
better on each, and packs the later pages again when more parts fit on an earlier one. It uses most of the computer's processor while it looks.

Click **OK** to keep the result, or **Cancel** to put everything back. Groups nest as one piece, except the ones arrays and nesting make with their own **Group** setting: those
are opened first, so you can nest an array's copies, or nest again. Nothing is placed inside holes.

With **Multipage** off, parts that don't fit are lined up to the right of the work area, and the view zooms out to show them. They aren't burned
there, so you can run the job, put in a new sheet, delete the parts that are done and nest the rest. On a rotary
that's past the object's end. With it on, only parts too big for any page go there. If no part fits at all, nothing moves.

**Arrange ▸ Nest Parts…** (**⌥⌘N**, Ctrl+Alt+N), also on an object's right-click menu, opens the same panel with the settings
you used last and the first result already showing.

## Importing artwork

Choose **File ▸ Import Artwork…** (**⌘I**, Ctrl+I), the {{file.import}} import button on the **File** toolbar, or drop files onto the
window. You can pick several files at once. PiLight imports:

- **SVG** drawings. Text and embedded pictures in an SVG are skipped; convert text to paths in the program that made
  the file first. A drawing that fits the work area keeps its place; otherwise it's centered.
  Each shape in the file is an object of its own, and they come in as one group. **Ungroup** it, or
  [enter the group](#groups), to select single shapes, put them on other layers and so on.
  Some files draw everything as one shape, with the openings as holes in it. **Ungroup** takes that apart too, into one
  object per outline.
- **DXF** drawings (from CAD programs).
- **PDF** and **AI** (Adobe Illustrator) files. When a file has several pages, PiLight shows them so you can pick which
  to import; several pages go in side by side, each grouped. Pages with only text or pictures can't be imported.
- **LightBurn projects** (**.lbrn**, **.lbrn2**): see below.
- **Pictures**: PNG, JPG, BMP, GIF, TIFF and WebP.

Drawings go on the layer you're working on. A file with several layers comes in grouped. If what you import is
larger than the work area, PiLight warns you: scale it down, or check that the file was saved in the units you
expected.

Pictures go on an Image layer (a new one is made if there isn't one). They start at the size set by
**Preferences… ▸ Workspace ▸ Imported images**:

- **Resolution**: sets their starting size. At 254 dpi each pixel is 0.1 mm.
- **Shrink large imports to fit the work area**: pictures bigger than the work area are scaled down to about 60 % of
  it.
- **Convert color images to grayscale**: shows color pictures in gray, the way they engrave. It's off to start with. The
  laser always engraves them in gray.
- **Show images with adjustments**: shows pictures as they'll engrave, dithering and all. It's off to start with.

> **Tip:** Open lines from DXF and SVG files often don't quite meet. Run **Auto-join** and **Delete Duplicates** (see
> [Shape tools](#auto-join-and-delete-duplicates)) before cutting.

### LightBurn projects

PiLight reads LightBurn project files (.lbrn and .lbrn2), so you can keep using designs you already have.

- **File ▸ Open Project…** opens one as a new design, with its layers and their settings. It isn't a PiLight file, so
  **Save** asks where to keep it as a PiLight project.
- **File ▸ Import Artwork…** adds its layers and objects to the design that's open.

Each LightBurn layer becomes a PiLight layer with its settings (sub-layers too). LightBurn's tool layers, T1 and T2,
become **Tool** layers, which the laser never runs. Shapes, pictures and groups keep
their places. A line layer with a kerf offset comes in as a **Cut** layer with the same number. A 3D sliced
picture's cleanup comes in as a Fill sub-layer that cleans after the same number of slices; where it was switched off,
so is the sub-layer. Text comes in as the outlines LightBurn saved with it, so it can't be retyped. Text with no saved
outlines is skipped. Barcodes come in as PiLight barcodes you can still edit, at the same size and place; a turned one
comes in as outlines, and types PiLight doesn't make (Aztec or PDF417, say) are skipped. PiLight tells you what it
skipped. If the design doesn't fit your work area where it was, it's centered.

## Pictures

Photos and other pictures are engraved dot by dot. How they're turned into dots (the image mode) and how fine the
lines are is set on their layer; see [Layers](05-layers.md).

### Adjust Image

Select a picture and click the small {{edit.pencil}} pencil button at its top-right corner to change its
tones, with a preview of the dots the laser will burn.

<!-- screenshot: the Adjust Image dialog, picture as imported beside how it will engrave -->

- At the top, choose **Side by side**, **Before | after** (drag the divider) or **As engraved only**, and the
  material to show the burn on: **Light material**, **Wood**, or **Dark (slate, anodized)**. Scroll on the preview to
  zoom; **Fit** shows the whole picture and **1:1 dots** one dot per screen pixel.
- **Tones**: the chart shows how much of the picture is at each shade. Drag its ▲ markers to set the black and white
  points, or click **Auto levels** to stretch the darkest and lightest tones to black and white.
- **Brightness** and **Contrast**.
- **Gamma**: below 1 lightens the mid-tones, above 1 darkens them.
- **Sharpen** brings back detail the laser spot softens (0 = off, 1 = moderate, 2–3 = strong), with **Sharpen
  radius** for the size of the detail.
- **Negative (burn the light parts)**: for dark materials where the burn comes out light, such as slate or anodized
  aluminum.

Under **Engraving** are the picture's layer settings: **Image mode**, **Line interval** (the distance between
engraved lines; **DPI** is the same setting counted in dots per inch), and for halftone **Halftone cell** and
**Halftone angle**. These change the whole layer, including any other pictures on it.

**Reset** clears the tone settings and puts the layer settings back as they were when the dialog opened. **OK** keeps
the changes (one step to undo); **Cancel** throws them away.

### Tracing a picture

Tracing turns a picture into outlines you can cut or mark along. Right-click a picture and choose:

- **Trace Image Simple** (also **Tools ▸ Trace Image Simple**, **⌥T**, Alt+T): smooth outlines round the dark areas.
- **Trace Image Centerlines**: one line down the middle of each stroke, for line drawings and handwriting. Put the
  result on a line layer to mark each stroke once.
- **Trace Image Exact**: outlines that follow the pixels exactly.

The picture stays; the outlines are added on top of it.

### Masking a picture to a shape

To engrave a picture only inside a shape (a photo in a heart, for example), select the picture and one or more closed
shapes, then click {{tools.mask}} **Mask image to shape** on the Shape Tools toolbar or choose **Tools ▸ Mask Image to Shape**. The
shape stays, so you can cut the piece out round the photo. Right-click the picture and choose **Remove Mask** to undo
it.

## Art Library

The Art Library keeps designs you use again and again (a logo, a jig, a border) ready for every project, with their
layer settings. Open it with **Tools ▸ Art Library…** (**⇧⌘A**, Ctrl+Shift+A), from the {{tools.apps}} Apps button on the rail, or by
right-clicking.

- **To save:** select the objects, type a name in the Art Library and click **Save selection** (or right-click them
  and choose **Save to Art Library…**). Whole groups are saved. Pick a **Category** for it too if you like, or type a
  new one.
- **To add a saved design:** click it. It goes in the middle of the work area, and its layers are added if the design
  doesn't have them.
- **Categories:** choose one under any design, or **New category…** to start one. Once you have a category, a row of
  buttons above the designs shows everything, one category, or what's in none. With a category showing, click
  **rename** or **remove** beside its button; removing one keeps its designs in the library.
- Double-click a name to rename it; click **delete** to remove it from the library. A search box appears once there
  are more than six designs; it looks in names and categories.

## Apps

The {{tools.apps}} Apps button on the rail opens three built-in tools:

- {{tools.barcode}} **QR code / barcode**: makes a scannable code from text or a link. Pick the **Type**:
  - **Square codes:** QR code; Micro QR for small parts; Data Matrix, the code marked on tools, electronics and
    machined parts.
  - **Shop barcodes:** EAN-13, UPC-A (US and Canada) and EAN-8 for small packs. Type the digits and PiLight adds the
    check digit, or tells you the right one if yours is wrong.
  - **Other barcodes:** Code 128, Code 39, Code 93, Interleaved 2 of 5 for cartons, and Codabar.

  Right-click one later and choose **Edit Barcode…** to change it.
- {{tools.boxMaker}} **Box Maker**: designs boxes with finger joints, or tabs and slots, ready to cut.
- {{tools.artLibrary}} **Art library**: see [Art Library](#art-library).

## Pages

A project can hold several pages, each a design of its own with its own layers and undo history: the front and back of
a sign, or different jobs for the same customer. The page controls are at the bottom left of the design area.

- Click the page name to see all pages with small pictures of them, and click one to switch to it.
- {{page.rename}} **Rename this page** (the pencil button), or double-click the page name.
- {{page.add}} **Add a page**: a new empty page that starts with this page's layer settings.
- {{page.duplicate}} **Duplicate this page**: a copy of everything on it.
- {{page.remove}} **Remove this page**: asks first if the page has anything on it. The last page can't be removed.

The page you're on is the one you see, and the one the laser runs.

## Moving objects to another layer

Each object belongs to one layer, and the layer's settings decide how it burns. To move objects to another layer,
select them, right-click and choose the layer under **Move to Layer**. A tick shows the layer they're all on already.

Pictures can only go on Image layers, and shapes and text only on other kinds of layer, so layers that don't suit the
selection are grayed out. See [Layers](05-layers.md) for setting up layers.

## The right-click menu

Right-click the design area for the commands that suit what's under the pointer.

On an empty spot: **Paste**, **Select All**, **Import Artwork…**, **Insert from Art Library…**, **QR Code /
Barcode…**, **Zoom to Work Area** and **Zoom to Design**.

On an object (right-clicking something that isn't selected selects it first):

- **Cut**, **Copy**, **Paste**, **Duplicate**, **Delete**.
- **Group** / **Ungroup**.
- **Arrange**: the align commands, **Center on Work Area**, **Flip Horizontal**, **Flip Vertical**, **Rotate 90°**
  and **Nest Parts…**.
- **Move to Layer**.
- Depending on what's selected: **Edit Nodes**, **Edit Path**, **Remove Path**, **Edit Barcode…**, **Put Text on Path**,
  **Mask Image to Shape**, the three **Trace** commands and **Remove Mask**.
- **Shape Tools**: **Weld / Union**, **Subtract**, **Intersect**, **Exclude**, **Combine**, **Break Apart**,
  **Auto-join** and **Delete Duplicates**.
- **Convert to Path** and **Convert to Bitmap**.
- **Zoom to Selection**, **Save to Art Library…** and **Insert from Art Library…**.

While editing nodes, right-clicking opens the node menu instead (see [Editing nodes](#editing-nodes)).

## Copying and undoing

- **Edit ▸ Undo** (**⌘Z**, Ctrl+Z) and **Edit ▸ Redo** (**⇧⌘Z**, Ctrl+Y) step back and forward through your changes.
- **Cut**, **Copy** and **Paste** (**⌘X**, **⌘C**, **⌘V**; Ctrl+X, Ctrl+C, Ctrl+V). Pasted objects land a little
  below and to the right of the originals.
- **Edit ▸ Duplicate** (**⌘D**, Ctrl+D) makes a copy just beside the original in one step.

Copies of grouped objects get groups of their own, so they never join the originals' groups.

## Keyboard shortcuts for drawing

**Tools ▸ Keyboard Shortcuts…** lists every command's key, with a search box, and lets you give any command a key of
your own.

| Key | What it does |
|---|---|
| **V** | Select & move |
| **N** | Edit nodes |
| **F** | Freehand pen |
| **X** | Eraser |
| **B** | Curves |
| **L** | Line / polyline |
| **R**, **E**, **O**, **S** | Rectangle, Ellipse, Polygon, Star |
| **T** | Text |
| **M** | Measure |
| **H** | Pan |
| **P** or **C** | Center the selection on the work area |
| Shift while drawing | Square, circle, regular shape, straight lines |
| Shift while rotating | Turn in 15° steps |
| Shift while dragging a handle | Keep the proportions, with the size lock open |
| Alt while dragging | Don't snap |
| Shift-click | Add to or take out of the selection |
| Arrow keys | Nudge 1 mm (Shift ×10, Alt ×0.1) |
| **Enter** | Finish a line or curve |
| **Esc** | Finish a line or curve / cancel / deselect / clear the measurement |
| **Delete** / **Backspace** | Delete the selection (or the selected nodes) |
| Double-click a shape | Edit its nodes (a text: type in it) |
| **⌘G** (Ctrl+G) / **⇧⌘G** (Ctrl+Shift+G) | Group / Ungroup |
| **⌥⌘C** (Ctrl+Alt+C) / **⌥⌘B** (Ctrl+Alt+B) | Combine / Break Apart |
| **⇧⌘P** (Ctrl+Shift+P) | Convert to Path |
| **⇧⌘O** (Ctrl+Shift+O) | Offset Shapes… |
| **⌥T** (Alt+T) | Trace Image Simple |
| **⌥⌘N** (Ctrl+Alt+N) | Nest Parts… |
| **⇧⌘A** (Ctrl+Shift+A) | Art Library… |
| **⌘I** (Ctrl+I) | Import Artwork… |
| **⌘=** / **⌘-** / **⌘0** (Ctrl+= / Ctrl+- / Ctrl+0) | Zoom in / out / to the work area |
| **⇧⌘0** (Ctrl+Shift+0) | Zoom to Selection |

If you're used to LightBurn's keys, choose **LightBurn** in **Preferences… ▸ General ▸ Keyboard shortcuts**. Single
keys then align (**L**, **R**, **T**, **B**, **C**, **E**), **P** centers, **,** and **.** rotate, and **⌘** (Ctrl)
with **L**, **R**, **E**, **T** picks the drawing tools; some menu keys change too. **Tools ▸ Keyboard Shortcuts…** shows
the keys for the style you've picked.

## See also

- [Layers and settings](05-layers.md)
- [Keyboard and mouse](12-shortcuts.md)
- [Running a job](06-running-jobs.md)
