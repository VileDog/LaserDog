# Using a camera

A camera over the bed lets you see your material on screen. PiLight lays the camera's photo under your design, so
you can place the design on the real piece (a scrap with an odd shape, a coaster already on the bed, the space left
between earlier cuts) instead of measuring it by hand.

## Cameras PiLight works with

PiLight works with three kinds of camera:

- **A camera built into the laser.** Some lasers, such as several xTool and Aliencell models, have their own camera.
  PiLight asks the laser for a photo over its network connection (Wi-Fi or Ethernet), so the laser must be
  connected that way. Most of these lasers send their photo already straightened to fit the bed, so there's
  nothing to set up. A few need a one-time camera calibration (see
  [Lining up the xTool X1's camera](#lining-up-the-xtool-x1s-camera)).
- **A camera you add.** A USB camera (webcam) fixed above the bed, looking down. You can also use a photo of the bed
  taken from directly above, for example with a phone. Either way, you line it up with the laser once by burning a
  few squares (see [Lining up a USB camera or a photo](#lining-up-a-usb-camera-or-a-photo)).
- **A network camera.** A camera with a web address that gives its picture. Some lasers share their built-in camera
  this way over Wi-Fi, such as the Monport Mega series. You line it up like a USB camera.

## Setting up a camera

Open **Laser Settings…** (**⌘⇧,**, Ctrl+Shift+,) and look at **Features** on the **Machine & Work Area** tab:

- If it says **Camera: Internal**, PiLight already knows your laser's camera. There's nothing to switch on.
- Otherwise, turn on **Camera** if you've added a camera over the bed (or want to use photos of the bed). This shows
  the camera buttons in the Job pane. Then line the camera up as below.

## Lining up the camera

Lining up (also called aligning or calibrating) teaches PiLight how the photo relates to where the laser burns, so a
design placed on the photo burns on that spot. Everything to do with lining up lives in **Tools ▸ Calibrate Laser…**,
which also has a {{tools.calibrate}} button on the Settings toolbar. It only opens while the laser is connected, because its tests burn
on the laser. Each thing your laser has gets its own tab.

### Lasers whose camera is built in

A laser that sends a straightened photo needs no lining up for the camera itself. On a gantry laser with one of
these cameras, the **Position and scale** tab uses the camera to check the laser instead: it burns nine small squares
and measures them in a photo, so designs burn exactly where they're drawn and at the right size. It opens a page of
its own called "Calibration" for the squares and puts your design back when you press **Done**.

1. Lay a letter sheet (8.5 × 11 in) of black scratch paper landscape in the middle of the bed, then press
   **Take a Photo**.
2. Press **Add the Squares**. If the burn settings don't suit your laser, change **Speed**, **Power** or **DPI**
   first.
3. Press **Run** to engrave the squares.
4. Press **Measure**. PiLight takes a new photo and finds where the squares burned.
5. Compare **Now** and **Measured** for **Offset X**, **Offset Y**, **Scale X** and **Scale Y**, then press
   **Save Calibration**.

If PiLight says the squares agree less well than usual, check the sheet lay flat and the photo was sharp, then
measure again. If it says the burn is turned, check that the camera and the laser's axes are square: PiLight can't
correct a turn.

### Lining up the xTool X1's camera

The X1's camera in the lid needs lining up once. Nothing is burned: PiLight photographs the laser's own bed targets
and finds them with its red dot.

1. Clear the bed: bare bed, no honeycomb or grid, lid closed.
2. Open **Tools ▸ Calibrate Laser…**. Until the camera is lined up, the **Position and scale** tab asks you to do
   it first: press **Line up the camera…**.
3. Press **Calibrate camera (once, ~2 min)** and keep the lid closed while it works.

After that, each photo lines itself up from the bed targets. If something covers some of the targets, PiLight keeps
the saved alignment and tells you so. You can then go on with the **Position and scale** steps above to check where
the laser burns.

### Lining up a USB camera or a photo

For a camera you've added, open **Tools ▸ Calibrate Laser… ▸ Camera** and press **Align the camera…**. The
**Align camera** window has four steps.

1. **Camera**: choose your camera from the list (**↻** looks for cameras again), or **Use a photo of the bed…** to
   pick a photo taken from straight above. For a camera on the network, choose **Network camera…**, type the web
   address of its picture and press **Take a picture**. Press **Next**.
2. **Engrave squares**: lay a letter sheet (8.5 × 11 in) of black scratch paper landscape, close to the middle of the
   bed, and focus the laser on it. Press **Add alignment squares to the design**: nine squares go on a layer of
   their own, "Alignment squares". Engrave only that layer: switch the other layers' output off, change the layer's
   power and speed first if they don't suit your laser, and press **Start**. When they're done, press
   **Squares are engraved — take picture**.
3. **Find squares**: PiLight finds the squares in the picture by itself. If it can't, click the centre of each
   square in order, as the window asks (a magnifier helps you hit the middle). **Undo last** takes back a click and
   **Retake** takes a new picture. Then press **Check alignment**.
4. **Check**: the window shows how accurate the fit is (excellent, good or poor). Leave
   **Correct lens distortion automatically** on unless you know better. Choose whether to
   **Remove the alignment squares from the design**, then press **Save alignment**.

> **Note:** The camera must not move after you line it up. Line it up again if you bump it or change the lid
> height.

> **Note:** If a USB camera stops or won't start, close other programs that use it, plug it straight into the
> computer, or choose a smaller **Picture size** in **Align camera**. Line the camera up again after changing the size.

> **Note:** If a network camera gets a new address, open **Align camera** again, type the new one, press
> **Take a picture**, then **Same camera, new address: keep the alignment**. There's nothing to engrave again.

> **Note:** A camera over the bed is lined up with where the laser burns, so it can't measure the laser's own
> offset and scale. If your laser burns designs at the wrong size, use the **Scale** tab in
> **Calibrate Laser…**: burn a square, measure it with a ruler and save.

## The camera buttons in the Job pane

Lasers with a camera have a row of buttons under **Start** in the Job pane:

- **Take photo**: takes a new photo of the bed and shows it under the design. When it's greyed out, hold the pointer
  over it to see why: usually the laser isn't connected over the network yet, or the camera needs lining up first.
- **Show photo** / **Hide photo**: shows or hides the last photo under the design.
- **Head camera…**: on the xTool X1, close-ups from the camera on the laser head (see
  [The head camera](#the-head-camera)).
- **Focus**: on lasers with auto focus, sets the head to the best height for the material (laser off). It's in the
  same row but isn't part of the camera.

Some lasers take a few seconds over a photo: the head may move and the lights come on. If the camera is in the lid,
PiLight waits for you to open it and takes the photo as soon as it's open.

## Placing designs on the photo

<!-- screenshot: a design placed over a camera photo of a wooden board on the bed -->

1. Put your material on the bed.
2. On a laser that focuses itself, set the material's **Height** in the Job pane first (or press **Measure**). Some
   lasers use it to line the photo up with the top of the material.
3. Press **Take photo**. The photo appears under your design on the work area.
4. Move, size and turn your design so it sits where you want it on the material.
5. Press **Frame** to check, then **Start**.

Take a new photo whenever you move the material. On xTool galvo lasers with a camera, PiLight takes a fresh photo by
itself after **Measure**, because the camera moves with the lift.

> **Tip:** With **Use a photo of the bed…**, **Take photo** can't take a new one. To use a new photo, load it with
> the camera alignment window again.

Each laser tab keeps its own photo, so switching tabs shows the right bed for each laser.

## The head camera

The xTool X1 also has a small camera on the laser head that looks straight down, for close-ups. Press
**Head camera…** in the Job pane to open its window:

- **Take photo** takes a close-up where the head is now.
- **Look at a spot**: then click on the design. The head moves there (laser off) and takes a close-up. Press Esc to
  cancel.
- Click the photo to see it full size, and again to fit it.

Keep the lid closed while it takes a close-up. The window stays open while you work, so you can keep picking spots.

## Print & Cut

**Print & Cut** cuts around artwork you printed on paper or card. It doesn't use a camera: you line the cut up by
moving the laser head onto two registration marks (small targets printed with the artwork). Open it with
**View ▸ Print & Cut**. You need a laser that reports where its head is.

1. Press **Add marks**: two marks go round the selection (or the whole design) on a layer called
   "Registration marks", whose output is off so they're never burned. If your artwork already has marks, select the
   two of them and press **Use 2 selected** instead.
2. Press **Export SVG…** and print the file at 100 % (actual size), marks included.
3. Put the print on the bed.
4. Jog the head (see [The Move pane](06-running-jobs.md#the-move-pane)) onto **Mark 1** (top left) and press
   **Record**, then onto **Mark 2** (bottom right) and press **Record**.
5. Press **Align cut to print**. PiLight turns the design to match the print.
6. Frame to check, then cut.

PiLight tells you if the marks measured further apart or closer together than designed. A big difference usually
means the head was on the wrong mark. If your printer shrinks or stretches prints slightly, turn on **Allow scale**
before aligning, and PiLight stretches the cut to match.

## See also

- [Calibrating your laser](10-calibration.md)
- [Running a job](06-running-jobs.md)
