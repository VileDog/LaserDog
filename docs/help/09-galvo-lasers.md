# Galvo and fiber lasers

A galvo laser has no head moving on rails. Instead, two small mirrors (galvanometers, "galvos") swing the beam around
through a lens, very fast. Fiber, MOPA and UV marking lasers are almost all galvos, and some CO2 lasers are too. This
page covers what's different about them in PiLight. Speeds are in mm/s and sizes in mm; you can switch to inches and
per-minute speeds in **Preferences**.

> **Warning:** Fiber, MOPA and UV beams are invisible or hard to see, and a reflection can damage your eyes before you
> notice. Wear safety glasses rated for your laser's wavelength, keep the enclosure or shield in place, and never
> leave the laser running. Never burn PVC or vinyl, and run your fume extraction.

## How a galvo laser is different

- **The field.** A galvo burns inside a square under the lens, the field. Its size comes from the lens: a 110 mm lens
  burns about 110 × 110 mm, a 300 mm lens a larger square, but less finely. In PiLight the work area is that square,
  with the origin in its middle. Change lens, and you change the work area.
- **No head to move.** The **Move** pane is greyed out: there's nothing to jog or home. You place the material under
  the lens and the design on the canvas.
- **Red dot framing.** A galvo shows where a job will go by tracing it with a red pointer, over and over, until you
  stop it.
- **Speed.** Mirrors are light, so galvos run at hundreds or thousands of mm/s.
- **Focus.** The beam is only sharp at one height under the lens. Most galvos have a hand crank or a motorized lift
  to set it, and many have two red dots that meet when you're in focus.

## Connecting a galvo laser

Galvo lasers with a JCZ (EZCAD) card or a BSL card connect by USB. PiLight finds the card itself: there's no port to
pick.

1. Plug the laser into the computer with its USB cable and switch it on.
2. Add it with **Add Laser…**. Pick **By manufacturer and model** if it's listed (that sets up its work area, lens and
   speeds for you). Or pick **Find my Laser**: PiLight lists the card and asks which laser it's in, since the card
   only says who made it. Pick it once and PiLight remembers.
3. Press **Connect** in the Laser pane.

Only one program can use the card at a time. If PiLight says it couldn't open the laser's USB card, close EZCAD,
LightBurn or the manufacturer's software and try again.

On a Mac, no driver is needed. On Windows, PiLight uses a BSL card through the Cypress driver that LightBurn or the
manufacturer's software installed on it, so you don't need to change the driver and those programs keep working. An
EZCAD card on Windows still needs the WinUSB driver, which is a different driver from the one the manufacturer's
software installs.

> **Note:** on a BSL card, power control works on CO2 (ComMarker COX) and fiber (Gweike G2) lasers. MOPA and UV
> lasers with a BSL card haven't been tried yet, so make your first engravings at a low power on scrap, and tell us how
> they came out (Help ▸ Test My Laser…).
>
> PiLight won't start a job on an EZCAD card when it doesn't yet know how that card sets the power of your laser's
> source. It tells you so when you press **Start**; framing still works.

Other galvo lasers, such as xTool's, connect the way their own manufacturer's lasers do, over Wi-Fi or USB.

## Layer settings on a galvo

Galvo layers have the same settings as any other laser ([Layers](05-layers.md)), plus a few of their own. Which ones
you see depends on your laser and its source; they sit right after **Speed** and **Power**, because they matter
most.

- **Laser source:** on lasers with two sources (such as a MOPA fiber with a blue diode beside it), which one burns
  this layer: **MOPA (fiber)** or **Diode (blue)**.
- **Frequency** (kHz): how many pulses the source fires each second. With a fixed speed, a higher frequency puts the
  pulses closer together. PiLight holds it to the range your laser takes.
- **Q-Pulse** or **Pulse width** (ns): how long each pulse lasts, on MOPA and some UV sources. Shorter pulses are used
  for color marking on steel and titanium. On a UV laser, frequency and speed matter far more.
- **Power:** missing on lasers with a fixed power (some UV lasers). Their layer list shows the frequency instead.
- **Speed:** held to the galvo's **Max speed** from its Advanced settings.
- **Wobble** (line layers): spirals along the line to widen it, for a wider cut or a bolder line. **Wobble size** is
  how wide the spiral is, **Wobble step** how far it moves along each loop.

Settings that matter a lot on galvos, described on the [Layers](05-layers.md) page: **Passes**, line interval or
**DPI**, **Scan angle**, **Crosshatch**, and **Use offset pattern** for fills (it traces each shape inward ring by
ring, which gives crisp edges and is fast on a galvo). For deep fills over several passes, **Rotate scan every pass**
turns the scan by the **Scan angle** again each pass, so the floor comes out smooth instead of ridged.

Good settings vary a lot between sources, lenses and materials. Run a **Material Test…** (Tools menu) on scrap before a
real job.

## Framing with the red dot

1. Put the material under the lens and focus.
2. Press **Frame** in the Job pane. The button changes to **Framing…** and the red pointer traces the job, over and
   over.
3. Move the material until the frame sits where you want it.
4. Press **Framing…** again (or **Stop**) to stop.

The small button left of **Frame** switches between the outline round what burns and the job's bounding box.

If the red frame and the burn don't line up, align them in **Tools ▸ Calibrate Laser… ▸ Red dot** (see
[Red dot](10-calibration.md#red-dot)).

## Field lens and lens calibration

A flat-field lens never maps the mirrors' angles onto the material perfectly: designs can come out slightly too big or
small, not quite square, or bowed toward the edges. There are two ways to correct this, and they work together.

**The manufacturer's lens correction file (JCZ cards).** Lasers on a JCZ (EZCAD) card come with EZCAD files on a USB
stick or as a download, including a `.cor` lens correction file for each lens. Models in PiLight's list often come set
up already. To load one yourself, open **Device Settings…** (**⌘⇧,**, Ctrl+Shift+, on Windows and Linux) ▸ **Advanced**
▸ **Lens calibration** ▸ **Load…**. The file also sets the **Field lens**, the lens's full reach, which can be bigger
than the work area. Without a file, you can type the **Field lens** yourself (0 means the work area's width).

**PiLight's own lens calibration.** **Tools ▸ Calibrate Laser… ▸ Galvo lens** burns a grid of dots, measures where
they landed from a photo, a scan or a ruler, and corrects the whole field in PiLight. It goes on top of the
manufacturer's file, if there is one. See [Galvo lens](10-calibration.md#galvo-lens).

**Device Settings ▸ Advanced ▸ Lens calibration** shows both. Whatever is there is always used:

- **Load…** (JCZ cards) reads a `.cor` file. It replaces the file and the calibration that were there.
- **Save…** (JCZ cards) saves everything there as one `.cor` file, to load again later or to use in EZCAD or LightBurn
  on the same laser. It's only right with the same field settings as when it was saved, **Scale** included.
- **Remove** clears both the file and the calibration. Each mirror's **Scale**, which the calibration also set, stays.

Loading and removing count once you press **Save** in Device Settings; **Cancel** leaves the laser as it was.

If you change the field settings on that page after calibrating, it tells you to calibrate again.

## Laser timing

A galvo's mirrors need a moment to speed up, slow down and change direction. Delays tell the card how long to wait so
lines start and stop cleanly and corners stay sharp. They live in **Device Settings ▸ Advanced ▸ Laser timing**:

- **Laser on delay:** waits for the mirrors before firing. Too short: a blob or hook where each line starts. Too long:
  the start is missing.
- **Laser off delay:** too short, lines stop short; too long, a dot where each line ends.
- **End delay**.
- **Corner delay:** a pause at sharp corners. Too short: rounded corners. Too long: a burned dot in each corner.

Your laser's values come with it. To find better ones, burn the test grid in **Tools ▸ Calibrate Laser… ▸ Laser
timing** and click the cleanest squares (see [Laser timing](10-calibration.md#laser-timing)).

The same page has **Speeds and jumps**: **Frame speed**, **Max speed**, **Jump speed** (laser-off moves between
shapes), **Jump distance limit**, **Short jump delay** and **Long jump delay**.

## Focus and motorized Z

On galvo lasers with auto focus, a **Focus** button sits under **Start** in the Job pane. It measures the material and
moves the lens to focus on it.

On the ComMarker COX, PiLight can also lower the head during a job, so the focus follows the laser into the material:
**Focus offset** and **Z step per pass** on a layer, and **Step Z down by** on a 3D slice layer. On another laser with a
BSL card and a motorized head, turn on **Motorized Z** in **Device Settings** and fill in **Z steps per mm**. PiLight
can't move the Z of other galvo lasers (JCZ cards, and xTool's F1 and F2) during a job yet: there, lower it by hand
between runs.

The xTool F2 Ultra and F2 Ultra UV have the same fields, and work a little differently:

- **This is new and hasn't been tried on these lasers yet.** Run the first job on scrap with small steps, watch the
  head, and stop the job if it goes up instead of down. Please report how it went with **Help ▸ Report a Problem…**.
- Press **Measure** before the job. PiLight moves the head from the height the laser focused at, and won't start the
  job without it.
- The head goes back up to that height when the job ends. After a job you stopped early, press **Measure** again.
- Layers can run in any order, up to 20 mm from the focus.

On the ComMarker COX and other BSL cards:

- **PiLight only lowers the head; it doesn't raise it.** When the job ends, a message says how far down the head is.
  Raise it with the laser's own button and press **Focus** before the next job.
- For the same reason, layers must run from shallow to deep. PiLight stops a job before it starts if a layer needs the
  head higher than the one before it, or more than 20 mm down.
- It doesn't work together with the rotary.

## 3D slices (relief engraving)

Galvo lasers can carve a picture into the material as a relief: dark areas deep, light areas shallow. PiLight does
this with the **3D slices (relief)** image mode, offered on galvo lasers.

1. Import a grayscale depth picture (often called a depth map or height map): black for the deepest parts, white for
   the surface.
2. Put it on an image layer and set **Image mode** to **3D slices (relief)**.
3. Set **Passes** to the number of slices, up to 256. Each pass burns at full power, but only where the picture is
   darker than that slice's level, so black gets every pass and white none. More slices give smoother steps but take
   longer.
4. Set **Speed**, **Power**, **Frequency** and the line interval as for deep engraving on your material.

Deep reliefs go out of focus as they get deeper. On a laser whose head PiLight can lower (see
[Focus and motorized Z](#focus-and-motorized-z)), set **Step Z down by** and **Every** … **passes**: 0.05 mm every 4
passes lowers the head 0.05 mm after each 4 slices. Measure how deep a few slices burn on scrap and match it. On other
galvo lasers, split the slices over a few runs and lower the focus by hand between them.

To clear the debris as the relief gets deeper, add a **Fill** sub-layer and set **Clean every**: see
[Cleaning between slices](05-layers.md#cleaning-between-slices).

> **Tip:** Try a small piece on scrap first: reliefs take a long time, and the right speed and number of slices depend
> on the material.

> **Warning:** Deep engraving makes heat and fumes. Stay with the laser the whole time.

## Rotary on a galvo

Galvo lasers on JCZ and BSL cards can turn a rotary. PiLight burns the design in splits across the middle of the field
and turns the object between them. See [Engraving round things](08-rotary.md).

## Advanced settings

**Device Settings ▸ Advanced** holds the scan head's and source's own settings. PiLight fills them in when you add a known
laser or import a LightBurn device file; most people never need to change them. Besides the lens, timing and red dot
sections above, it has:

- **Field:** the **Field lens** (JCZ cards), then **Rotation**, **Offset X** and **Offset Y** of the whole field.
- **Galvo mirrors:** **Mirror that moves X** (**Galvo 1** or **Galvo 2**), then for each mirror
  **Reverse direction** and **Scale**.
  The [Scale](10-calibration.md#scale-on-a-galvo) and [Galvo lens](10-calibration.md#galvo-lens) calibrations set
  **Scale**. Bowed or skewed lines are corrected over the whole field by the Galvo lens calibration, or on JCZ cards by a
  lens corrections (`.cor`) file.
- **Laser source:** frequency range, fiber source extras (tickle, first pulse killer) where your source has them.
- **Red dot:** the pointer's **Offset X**, **Offset Y**, **Scale X** and **Scale Y**, set by the
  [Red dot](10-calibration.md#red-dot) calibration.
- **Setup Checklist…:** for a new laser, the order to calibrate in: the field, the red dot, the timing, then the scale. Each step
  opens the right tab of Calibrate Laser…. **Help ▸ Setup Checklist…** opens it too.

> **Note:** If a burn comes out mirrored, check **Reverse direction** and **Mirror that moves X** here, then frame to
> check before burning again.

## See also

- [Calibrating your laser](10-calibration.md)
- [Layers and settings](05-layers.md)
- [Engraving round things (rotary)](08-rotary.md)
