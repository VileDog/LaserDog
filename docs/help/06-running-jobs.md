# Running a job

This page covers everything between a finished design and a finished piece: picking and connecting your laser,
placing the job, checking it, starting it, and what to do when something goes wrong.

> **Warning:** Wear eye protection made for your laser's wavelength, keep a fire extinguisher close, run your
> ventilation, and never leave a running laser alone. Never burn PVC or vinyl: they give off a gas that harms you
> and the laser.

The panes on this page (**Laser**, **Job**, **Move**, **Console** and **History**) sit in the panel on the right of
the window. If one isn't showing, open it from the **View** menu or with the **＋** button at the top of the panel.
You can drag a pane's tab to move it, or out over the design to float it.

## The Laser pane

The **Laser** pane says which laser you're working with and connects to it.

- **Laser**: the list of your lasers. Pick the one you're about to use. The line under it shows its type (Diode,
  CO2, Fiber, MOPA or UV), whether it's a **Gantry** (a head that moves on rails) or a **Galvo** (mirrors that steer
  the beam), its work area, its power in watts, and whether it's connected.
- **＋** adds a laser and **−** removes the one shown (disconnect it first). Removing a laser keeps its material
  library settings.
- **Laser Settings…** opens the laser's own settings: work area, origin, speeds and more. It's also in the menus:
  **PiLight ▸ Laser Settings…** on a Mac, **File ▸ Laser Settings…** on Windows and Linux, **⌘⇧,** (Ctrl+Shift+,).
- **Connects by …** says how PiLight reaches the laser, for example "Wi-Fi · 192.168.1.42" or "USB". To change it,
  go to **Laser Settings… ▸ Machine & Work Area ▸ Connection**.
- **Connect** / **Disconnect**. If PiLight can't connect, it says why and offers to simulate the laser instead or try
  again (see [The Virtual Laser](#the-virtual-laser)). While simulating, the button is **Stop Simulating**.
- **Laser won't connect? Test it…** walks you through connecting, framing and a tiny test burn, and can send a report.

Some lasers have extra lines here:

- **Home before each job**: on lasers that offer it, the head goes to its home position before every job and frame,
  and designs are placed by where they sit on the bed. With it off, the top-left corner of the work area on screen
  is wherever the head is when you press **Start** or **Frame**, so move the head there first.
- Lasers that take jobs as a file rather than over a connection show **Save G-code file…** instead of **Connect**.
  See [Saving the job as a file](#saving-the-job-as-a-file).

> **Tip:** With **Laser automatically connects** on (in **Laser Settings… ▸ Machine & Work Area ▸ Features**),
> PiLight connects to your last laser when it opens, and picking another laser in the list disconnects the first
> and connects the new one.

## The Job pane

The **Job** pane is where you place, start and watch a job. From top to bottom:

<!-- screenshot: the Job pane with Estimated time, Start from, Runs, and the Frame / Start / Pause / Stop buttons -->

### Estimated time

**Estimated time** is how long the job should take on this laser, worked out from its speeds and acceleration. It
says *updating…* for a moment after you change the design. The **History** pane later shows how long jobs really
took, so you can see how close the estimate is on your laser.

### Start from

**Start from** decides where on the material the job goes. The origin is the point the laser measures every move
from.

- **Absolute**: the job burns exactly where it sits on the work area on screen. Use this when the laser homes itself
  and you place your material by the bed's rulers or a jig.
- **Current position**: the job is placed at wherever the head is now. Use the nine-point grid that appears to choose
  which point of the design lands on the head (for example **Bottom left** or **Center**). Move the head over the
  material first (see [The Move pane](#the-move-pane)). PiLight needs to know where the head is: if the laser hasn't
  reported its position yet, **Start** says so and does nothing.
- **User origin**: the job is placed at an origin you saved. Move the head to the spot, press **Set origin here**,
  and pick the point of the design that lands on it with the nine-point grid. The origin stays until you set it
  again, which makes it handy for a jig you use over and over.

With **Current position** or **User origin**, a green square on the design marks the point that lands on the head or
the origin, so you can see what the nine-point grid is set to. For a picture with white edges it's the point on the
whole picture, while the job goes by the part that burns.

With **Current position** or **User origin**, the head goes back to where it was before the job or frame when it's done,
so you can frame, start and repeat without moving it again. With **Absolute** it goes to the laser's
[finish position](03-lasers.md#work-area). This works on GRBL and Ruida lasers. Other lasers finish where their own
software puts them, and so does a job on a laser whose **Laser Settings ▸ G-code ▸ End of job** isn't empty.

### Height and Measure

Lasers that focus themselves (some xTool models, for example) show **Height**: how thick the material is, in mm.
The laser sets its focus from it. Where the laser can measure, **Measure** does it for you: press it, then click the
spot on the design where the material should be measured. On a galvo it measures at the middle of the field.

On a laser whose jobs focus from this height, **Start** checks it first. If PiLight doesn't know the height yet, it
asks you to measure or type it. If you set it before the last job, it asks whether that's still the material on the
laser.

### Runs

**Runs** repeats the job. Set it above 1 to make a batch:

- **Pause between runs**: PiLight waits after each run for you to load the next piece, then you press **Start next**.
- **Delay**: with **Pause between runs** off, the seconds to wait before the next run starts by itself. **Start now**
  skips the wait.
- **End series** stops repeating.

A series belongs to the laser, connection and page it began on. If you switch to another one, open another project, or
the laser disconnects before the next run, the series ends and nothing starts by itself.

If your design has variable text (serial numbers or rows from a CSV file), it moves on to the next value with each
run.

### Macros

On GRBL lasers (the most common controller in diode and hobby lasers, which takes G-code commands), **Macros ▾**
sits beside **Start from**. A macro is a saved set of commands you send with one click: unlock after an alarm, home,
go to origin, air on or off, and so on.

- Click a macro to send it. Macros that would turn the laser on are marked ✸ and always ask first.
- **＋ New macro…** makes one. You can start from a ready-made one or write your own, give it a **Button name** and
  a **Color**, and **Try it** before you save.
- Right-click a macro to run, edit, duplicate, move or delete it.

Each laser keeps its own macros. The same **Macros ▾** button is in the **Console** pane.

### Frame

**Frame** moves the head around the job, beam off, so you can see where it will burn before you burn it. The small
button to its left chooses what's traced:

- **▭**: the job's bounding box (the rectangle round everything).
- **⬠**: the outline round everything that burns, like a rubber band stretched round it. This shows round or odd
  shapes better.

Things on a **Tool** layer are never engraved but are framed when their layer's output is on, so a guide or jig
outline shows you where the work goes. They don't change where the job is placed: **Current position** and **User
origin** go by what burns.

On galvo lasers the frame keeps looping with the red dot: the button reads **Framing…** while it runs, and pressing
it again (or **Stop**) ends it. On some lasers PiLight sends the frame and the laser waits for you to press its
button; the Console tells you when.

> **Tip:** GRBL lasers can frame with a faint visible beam instead: turn on **Frame with the laser** in
> **Laser Settings…** and keep its power as low as still shows. It can mark some materials.

### Start, Pause and Stop

- **Start** runs the job (see [What happens when you press Start](#what-happens-when-you-press-start)). While the job
  goes to the laser it reads **Sending…**.
- **Pause** holds the job and becomes **Resume**. Press **Resume** to carry on.
- **Stop** ends the job and any repeat series. Press it while the job is still being prepared and the job isn't sent.

While a job runs, **Start** and **Frame** do nothing, from the keyboard either.

Under the buttons a bar shows progress, how long it's been running, about how long is left, and the estimate. When
it ends it says **Finished** or **Stopped**.

A red circle and cross on the work area shows where the head is, on lasers that report it (not with a rotary on).
While a job runs, it shows only on the page the job was started from.

Lasers with a camera or auto focus have a second row of buttons under **Start**: **Focus**, **Take photo**,
**Show photo** and **Head camera…**. See [Using a camera](07-camera.md).

## The laser's own buttons

Some lasers are run partly from their own button:

- On some network lasers (such as several xTool models), **Start** sends the job and the Console says
  "Ready ✓ — press the button on the laser to start." Frames can work the same way.
- On some, **Pause** works from PiLight but the job only carries on when you press the laser's button. The Pause
  button then reads **Paused**.
- On some (such as Aliencell lasers on Wi-Fi), only the laser's button pauses, carries on and stops. PiLight's
  **Pause** and **Stop** are greyed out, and the pane says so.
- On galvo lasers connected by USB, PiLight can't pause a job: **Pause** is greyed out. Use **Stop**. On a rotary, a
  turn that has begun is finished first; nothing more burns.

Read the Console when you start a job on a laser you haven't used with PiLight before: it tells you when the laser
is waiting for you.

## The Move pane

The **Move** pane moves the head by hand. Moving the head in small steps is called jogging.

- **Laser Position** shows where the head is, measured like the rulers: X from the left, Y up from the front edge. **Load from laser** asks the laser again.
- The arrows jog the head one step in that direction.
- **⌂** homes the head: it moves to its home switches so PiLight and the laser agree where it is. Your laser needs
  home (limit) switches for this.
- The step buttons set how far each jog goes: **0.1 mm**, **1 mm**, **10 mm** or **50 mm** (or **0.01 in**,
  **0.1 in**, **1 in** and **2 in** if you work in inches; choose units in **Preferences…**).
- With a rotary turned on, **Rotary** ▲ ▼ turns the object by the step size, measured on its surface.

Galvo lasers have no head to move, so the Move pane is greyed out on them. Use **Frame** to see where a job goes.

> **Tip:** To set a new origin, jog the head to the spot, then use **Set origin here** in the Job pane (with
> **Start from** set to **User origin**). On GRBL lasers, **Go to origin** (one of the ready-made macros under
> **＋ New macro…**) moves the head back to 0, 0.

You can also move the head from the design: select something, open the {{arrange.move}} ▾ move menu at the end of the Arrange
toolbar, and pick a point under **Move laser to the selection's…** (the laser must be connected).

## What happens when you press Start

When you press **Start**, PiLight:

1. Checks you're connected, and that the head's position is known if **Start from** is **Current position**.
2. On lasers that focus themselves, checks the material height (see [Height and Measure](#height-and-measure)).
3. Updates variable text such as dates and times to now.
4. Generates the job: turns your design into the moves and laser settings this laser understands. This is the same
   job the preview and the estimate come from.
5. Checks each layer's settings against what this laser accepts. A value outside its range is sent at the laser's
   limit, and PiLight tells you which ones.
6. Sends the job and records it in the **History** pane.

If there's nothing to burn, you see "Nothing to burn — add shapes and enable a layer." Check that your shapes are on
a layer whose output is on.

### When a job is too big

A job with a very large number of moves would make machine code hundreds of megabytes long, so PiLight refuses it
and names the layer to change, for example:

> This job is too big: layer "Photo" would make about 30 million moves (4 passes), and PiLight stops at 20 million
> in a job.

On that layer, try one or more of these:

- Fewer **passes** (or, for 3D slices pictures, fewer slices).
- A wider **line interval** (the gap between engraved lines), which also means a lower DPI.
- A smaller area: make the picture or fill smaller.

Galvo lasers connected by USB (fiber, MOPA, CO2 and UV) and the xTool F-series take far bigger jobs, such as a relief
with hundreds of slices: PiLight makes the moves a few rows at a time as the laser needs them. For a job like that the
preview shows a share of its rows, taken evenly from the whole job, and the G-code tab lists only the beginning. The
laser still burns every row.

## Previewing the job

Look at the job before you burn it. There are two ways.

### Preview & Machine Code

<!-- screenshot: Preview & Machine Code with the timeline part-way through a job -->

**View ▸ Preview & Machine Code** (**⌘3**, Ctrl+3) shows the job as PiLight has planned it. **View ▸ Design**
(**⌘1**, Ctrl+1) takes you back.

- Press **▶** to play the job in the order it will burn, or drag the slider to any point. The line under it shows
  the time, how much is left and which layer is burning.
- Zoom in to look closely, as on the design: pinch, or **⌘ / Ctrl + scroll** (a plain scroll pans, unless
  Preferences sets scrolling to zoom). Drag to move around. Double-click, or press **Fit**, to see the whole bed again.
- The speed list plays it faster (**Auto**, **1×**, **10×**, **50×**, **200×**).
- **Travel** shows the moves where the laser is off.
- The side shows **Estimated time**, **Burn length**, **Travel**, **Lines**, **Arcs (G2/G3)** and **File size**, any
  warnings about the job, and the start of the machine code itself.

### The Virtual Laser

**View ▸ Virtual Laser** opens a 3D view of your laser in its own window. **Instant preview** draws
the whole job burned onto the material at once, so you can see roughly how dark and how deep it will look. Pick the
material from the list, **Fresh material** clears the burn, and **Show travel moves** draws the laser-off moves in
blue. Drag to turn the view, right-drag to pan and scroll to zoom.

Press **Start simulation** to watch the job run, in real time or faster with the **Speed** slider.
It's a safe way to try PiLight without burning anything.

## Saving the job as a file

PiLight can save the job as G-code, the text commands most hobby lasers run:

- **File ▸ Export G-Code File…** (**⌘E**, Ctrl+E).
- **Export machine file…** in **Preview & Machine Code**.
- **Save G-code file…** in the Laser and Job panes, on lasers that take jobs as a file (you send it with the
  manufacturer's app, or copy it to the laser's memory card or USB stick). The laser's own start and end code are
  added for you.

## Running the same job again

PiLight doesn't keep a separate copy of a job to replay. Press **Start** again and it generates the job afresh from
the design on screen, with the same settings. Save the project (**File ▸ Save Project**, **⌘S**, Ctrl+S) to run it
again another day.

For several of the same piece in a row, use [Runs](#runs).

## Burning only some of the design

To run only certain shapes, select them and tick **Selected only** in the Job pane (it's there while something is
selected). **Start**, **Frame**, the preview and saved job files then use just those shapes, for example to redo a part
that didn't cut through, or to engrave only the spots in a jig that have a blank in them.

- The shapes go where the whole design would put them, also with **Start from** set to Current position or User origin.
  On a rotary they're a job of their own, starting where the object is now.
- Change the selection and the job changes with it. With nothing selected, nothing runs until you select something or
  turn **Selected only** off.
- It's off again in each new tab and the next time you open PiLight.

Otherwise every job, frame and preview is the whole design, but only the layers whose output is on. To leave a layer out,
click its output dot in the Layers pane ("Output on — click to skip this layer"). Turning a layer's output off also
turns off its sub-layers. Hiding a layer on the canvas doesn't stop it burning: only the output dot does.

To leave out the same part every time, put it on its own layer and turn that layer's output off. See
[Layers](05-layers.md).

## If a job stops halfway

A job can stop because you pressed **Stop**, the laser raised an alarm or lost its connection, or (on USB lasers
that are sent one line at a time) the laser stopped answering. PiLight can't carry on a job from the middle, so:

1. Don't move the material. If you keep it where it is, a new job burns in the same place.
2. Read the **Console** for the laser's message. On a GRBL laser in alarm, an **Unlock** macro (or the command `$X`
   typed in the Console) clears the alarm; you may need to home it after.
3. If whole layers already finished, turn their output off so they don't burn twice.
4. Frame to check the job still lines up, then press **Start**.

> **Note:** With **Start from** set to **Current position**, the job is placed from wherever the head is when you
> press Start. After a stop the head is somewhere else, so set it up again, or use **User origin** for jobs you may
> need to restart.

## The History pane

The **History** pane lists every job sent to a laser: when, the project's name, how long it really took against
the estimate, and how it ended (**Done**, **Stopped**, **Errors** or **No report**). Hold the pointer over a row to
see the laser, the connection, the layers and how much it burned.

Under the list is your total laser time and, after a few jobs, how long jobs take compared with the estimate.
**All** shows the whole list (PiLight keeps the last 500 jobs), with **Export CSV…** to save it as a spreadsheet and
**Clear** to empty it.

## The Console

The **Console** pane shows what PiLight and the laser say to each other: messages, warnings and errors. Lines you
sent start with ›.

On G-code lasers you can type a command in the box and press Return to send it, for example `$$` to list a GRBL
laser's settings, `$I` for its firmware version, or `G0 X10` to move the head. ↑ and ↓ step back through what you
sent. **Clear** empties the Console, and **Macros ▾** is here too.

> **Warning:** Commands go straight to the laser. A command that turns the laser on (such as `M3` with a power)
> fires the beam, so only send commands you understand.

## See also

- [Layers and settings](05-layers.md)
- [Using a camera](07-camera.md)
- [Troubleshooting and getting help](13-troubleshooting.md)
