# Lasers and connecting

Before PiLight can burn anything, it needs to know your laser: its size, how it moves, which controller runs it and
how your computer reaches it. You set that up once with the Add a laser wizard. After that you pick the laser in the
**Laser** panel and press **Connect**.

## The kinds of laser PiLight drives

PiLight talks to a laser through a *driver*: the part of PiLight that speaks one controller's language. The
*controller* is the circuit board inside the laser that turns commands into movement and laser power. Which driver
your laser uses decides how it connects and which settings you see.

- **GRBL lasers.** Most diode lasers and many hobby CO2 lasers run GRBL (or grblHAL / FluidNC). These are *gantry*
  lasers: the laser head moves on rails over the bed. PiLight sends them G-code over USB or over the network.
- **xTool lasers.** PiLight has its own drivers for xTool's D-series, the S1, and the newer network models (such as
  the X1, P2, P3 and F-series). Depending on the model they connect by USB, Wi-Fi or Ethernet. On the X1, PiLight
  runs the CO2 laser only; its fiber laser isn't supported, so it's listed as **X1 CO2**.
- **Aliencell lasers.** Connect by Wi-Fi or USB.
- **Ruida CO2 lasers (first version).** Many CO2 lasers have a Ruida controller (RDC6442, RDC6445 and others).
  PiLight connects to them by Ethernet or the laser's USB cable, or saves the job as an `.rd` file to carry to the
  laser on a USB stick. Ethernet is the steadier of the two for big jobs. Over USB PiLight can't find the controller's
  key by itself: most use 88, and if yours doesn't answer, choose its key in **Device Settings ▸ Machine ▸
  Controller key**. It has cut and engraved on real Ruida lasers over Ethernet and USB, but **Frame** and
  **Current Position** may not work right yet: check where a job will land, and start with a small job at low power.
  In the list it's **Ruida ▸ CO2 laser**, or your own model if it's there (such as the Monport Effi series, OMTech
  SH-G350 or Polar 350).
- **Galvo lasers on a JCZ (EZCAD) or BSL card.** A *galvo* laser doesn't move a head: two small mirrors (the galvos)
  steer the beam through a lens, so it marks very fast over a smaller area. Most fiber, MOPA and UV markers work this
  way. The card inside is made by JCZ (the one EZCAD drives) or BSL, and it connects by USB.
- **Lasers that take a file.** Some lasers don't take a live connection. For these PiLight saves each job as a G-code
  file, with the laser's own start and end code, for you to send with the manufacturer's app or copy to the laser.
- **No laser at all.** PiLight can simulate any laser, with your jobs burning in a 3D window. Nothing is really
  burned, so it's a safe way to try PiLight before your laser arrives.

The laser's *type* (Diode, CO2, Fiber, MOPA or UV) matters too: it sets the starting settings and how a
simulation draws the burn.

> **Note:** A laser being in PiLight's list doesn't promise that your exact model works. Many lasers in the list
> are marked **Unverified**: nobody has told PiLight yet that that exact laser works with it. They use PiLight's
> standard driver for their kind. The safest way to find out is [Help ▸ Test My Laser…](#test-my-laser).

## Adding a laser

Open the wizard in any of these ways:

- the {{laser.add}} **+** button in the **Laser** panel,
- **PiLight ▸ Add Laser…** on a Mac, or **File ▸ Add Laser…** on Windows and Linux.

The **Add a laser** window shows the ways in. Pick the one that fits.

<!-- screenshot: the Add a laser window with its five choices -->

### By manufacturer and model

Use this for most lasers.

1. Choose **By manufacturer and model**.
2. Open the manufacturer in the list and pick your model. Some models come in versions (another lens, another
   laser module); pick yours.
3. If the model comes in several powers, choose the **Laser power**. It's used for simulating and the
   starting settings.
4. Check the summary under the list (laser type and power, work area, controller), then press **Next**.
5. Choose how the laser is connected (see [Connection types](#connection-types)), then press **Next**.
6. Give the laser a **Name**, the one you'll see in the **Laser** panel, and press **Add Laser**.

Not in the list? Press **Not listed? Look Online…** to see PiLight's online list of laser devices, which can hold
lasers newer than your copy of PiLight. If the manufacturer gives you a LightBurn file, you can use that too (see
[LightBurn device files](#lightburn-device-files)).

Some catalog lasers come with the manufacturer's material settings. These go into the Material Library for that
laser, marked as not yet tested: check them on a scrap first.

### Find my Laser

Use this when your laser isn't in the list, or you'd rather PiLight looked for it.

1. Switch the laser on, and plug it into the computer by USB or put it on the same network as the computer.
2. Choose **Find my Laser**. PiLight looks on the USB ports and on the network. This takes a few seconds and
   nothing moves. Press **Look again** to look once more.
3. Click the laser it found.
   - A **GRBL** controller can't say what kind of laser it drives or which model it is. Pick the type (Diode, CO2,
     Fiber, MOPA, UV) above the list, then pick your laser in **Which laser is on …?** and press **Use this laser**.
     PiLight suggests the lasers that match what it found. The work area the controller reports is used either way.
   - A **galvo card** says who made the card, not which laser it's in. Pick your laser once and PiLight remembers.
   - A **newer xTool** may ask whether to allow PiLight. Press the button on the laser or accept it on its screen.
     That's only needed once.
4. If none of the choices fit, press **It's not in the list** to set it up yourself, starting from what was found.
5. Give the laser a name and press **Add Laser**.

If no laser answers, check that it's switched on, plugged in or on the same network, and that no other program
(LightBurn, the manufacturer's app) has it open, then press **Look again**.

### Set it up myself

Use this for a laser PiLight doesn't know at all, such as one you built. It opens the Laser Device Editor, which
describes the laser once as a *laser device file* (.pidev). The laser then joins the **By manufacturer and model**
list, and you can share the file.

You can start from scratch, **From a LightBurn file…**, **From a laser device file (.pidev)…**, or from one of your
lasers. The editor walks through naming it, the laser, its driver, its connections and more, then **Check and save**.
The **Driver** list shows every controller PiLight knows. One that drives only some types of laser says which, and
choosing it sets **The laser**'s type to match (Ruida drives CO2 lasers).

### I don't have a laser yet

Choose **I don't have a laser yet**, then pick a laser you'd like to try, such as the one you're thinking of buying or
have on order. PiLight adds it and simulates it straight away: its jobs burn in the Virtual Laser window, with that
laser's work area and power. When the real one arrives, set how it connects in **Device Settings… ▸ Machine ▸
Connection** and click **Connect**.

Any laser on your list can be simulated, with **View ▸ Virtual Laser**. To run several at once, give each its
own tab. See [Try it with the Virtual Laser](01-getting-started.md#try-it-with-the-virtual-laser).

### After you press Add Laser

The new laser is picked in the **Laser** panel, ready to connect. To check that it works with PiLight, use
[Test My Laser](#test-my-laser). For the things to do once with a new laser, see [Setup Checklist](#setup-checklist).

If your laser comes in other versions (another lens, say), PiLight offers to add those as lasers too, with the same
connection, so you can switch between them in the **Laser** panel.

## Connection types

How a laser can connect depends on its driver. In the wizard's **Connection** step, choose one under **Connection**:
**USB**, **Wi-Fi** or **Ethernet**. Choices that the laser doesn't have are greyed out. A laser with only one way to
connect (galvo cards: USB) skips the question.

### USB

There are two kinds of USB connection, and PiLight picks the right one for your laser.

- **A USB serial port** (GRBL lasers, the xTool D-series and S1, Aliencell by USB). Pick the **USB port**. Plug the
  laser in and switch it on to see its port; press **↻** to look again. You can also leave it on **Choose when
  connecting**. For GRBL lasers there's a **Speed (baud)**: the speed of the USB link. 115,200 suits most lasers, and
  **Test link** tries the other usual speeds by itself if the laser doesn't answer.
- **USB found by PiLight** (galvo cards, and xTool models that connect over USB as a small network). There's no port
  to pick: plug the laser in, switch it on, and PiLight finds it.

### Wi-Fi and Ethernet

1. Type the laser's **IP address**, four numbers with dots, such as 192.168.1.50.
2. Don't know it? Press **Find it on the network** and click your laser in the list. You can also find the address
   on the laser's screen, in the manufacturer's app (device info) or in your router's list of devices.
3. A GRBL laser on the network also has a **Port** (23 on most lasers; PiLight fills in another where it knows the laser uses one).

For Wi-Fi the laser has to be on the same Wi-Fi network as your computer. For Ethernet, plug the laser into your
router or network switch.

Once a whole IP address is typed, PiLight tests it by itself. If the laser doesn't answer on the connection you
chose, PiLight looks for it another way and may switch to the connection it finds, or offer **Use that connection**.

### Test link

**Test link** checks that PiLight can reach the laser. Nothing moves or fires. If it fails, the message says why.
You can still press **Next without testing** and connect later.

### Changing the connection later

The connection belongs to the laser. To change it, disconnect, then open Device Settings: the **Connection** section
on the **Machine** tab is the same as the wizard's step.

## Connecting and disconnecting

1. In the **Laser** panel, pick your laser under **Laser**. The line below says how it connects, for example
   "Connects by Wi-Fi · 192.168.1.42".
2. Switch the laser on and press **Connect**. The dot next to the laser's facts changes from **Offline** to the
   laser's state.
3. When you're done, press **Disconnect**.

Disconnecting, or quitting PiLight, while a job runs stops the job on lasers PiLight feeds as they burn (most USB
lasers); it asks first. Lasers that hold the whole job themselves, such as many xTool models on Wi-Fi, carry on: stop
those with **Stop**, or at the laser.

Some xTool lasers ask before they let PiLight in. A window **Allow PiLight on your laser** appears: press the button
on the laser or accept it on its screen.

Only one program can use a laser at a time. Disconnect the laser in PiLight before you use the manufacturer's app or
LightBurn, and the other way round.

To switch lasers, disconnect first. With **Laser automatically connects** switched on (in Device Settings, under
**Features**), PiLight connects when it opens, and picking another laser in the **Laser** panel disconnects the old
one and connects the new one. That switch is one setting for all your lasers.

To take a laser off your list, pick it and press the {{laser.remove}} **−** button next to **+** (disconnect first). Its
material settings stay in the Material Library. If you add the same model again, the last step of **Add a laser**
offers its earlier settings back: lens calibration and the other calibrations, rotary settings, macros and material test
presets. Untick the box there to start fresh, or if it's a different laser of the same model.

## Device Settings

Device Settings holds everything about the laser picked in the **Laser** panel. Open it with the {{app.settings}} **Device Settings…**
button in the **Laser** panel, or **PiLight ▸ Device Settings…** on a Mac (**⇧⌘,**), **File ▸ Device Settings…** on
Windows and Linux (**Ctrl+Shift+,**). Press **Save** to keep your changes or **Cancel** to drop them.

Lasers added from PiLight's list already have the right values. Most people only change the name, the connection
and the features. Speeds show in mm/s; you can choose inches and per-minute speeds in Preferences.

The **Machine** tab says what the laser is and how PiLight talks to it: **Machine**, **Features**, **Connection**,
**Controller** and **Manufacturer's settings**. **Work Area & Motion** says where it can go and how it moves: **Work
area**, **Motion & power** and **Z axis**.

<!-- screenshot: Device Settings, Machine tab -->

### Machine

- **Name**: what the laser is called in the **Laser** panel.
- **Laser**: the type: Diode, CO2, MOPA fiber, Fiber or UV.
- **Motion**: **Gantry (XY)** for a moving head, **Galvo (scan head)** for mirrors.
- **Controller**: the board that runs the laser.
- **Laser power**: the laser's output in watts. It's used when simulating and for reference.

### Features

Only the switches that apply to your laser are shown.

- **Auto focus**: the laser can find its own focus. A **Focus** button appears next to **Frame** when it's connected
  over USB. Lasers that measure the material themselves say so here instead.
- **Camera**: the laser has a built-in or add-on camera (a webcam) for placing designs. It turns on the camera
  buttons in the **Job** panel. Lasers with a camera of their own show "Camera: Internal".
- **Home when connected**: PiLight sends the head to its home corner as soon as it connects. This needs *limit
  switches*, small switches that tell the controller where the edges are.
- **Laser automatically connects**: see [Connecting and disconnecting](#connecting-and-disconnecting).

### Connection and Controller

**Connection** is how the laser connects (see [Connection types](#connection-types)), with the port and **Speed (baud)**
for a laser on USB. Disconnect the laser to change it.

**Controller** settings appear for GRBL lasers:

- **Dynamic power (M4)**: power follows speed through corners, so corners don't burn darker. Best for engraving.
  Off means constant power (M3).
- **Arcs as G2/G3**: sends curves as arcs. Smaller files and smoother curves on controllers that handle arcs well.
- **Read from controller ($$)**: while connected, reads the work area, max power, speed and acceleration from the
  controller and fills them in.
- **Frame with the laser**: framing traces the outline with a faint beam you can see, rather than with the laser off.
  Set the power beside it (5 % at most; 1–2 % is usually enough). It can mark some materials, so keep it as low as
  still shows.

For other lasers the driver handles its own connection settings.

### Manufacturer's settings

A laser set up from a device file lists any values you've changed from the manufacturer's. The **↺** button beside each
shows the manufacturer's value; press it to go back to that. When a newer device file arrives, it updates everything you haven't changed.

### Work area

- **Width** and **Height**: the area the laser can reach. Designs outside it can't burn.
- **Origin (where X0 Y0 is)**: the corner the controller counts from: **Rear left**, **Rear right**, **Front left**
  or **Center**. If designs burn mirrored or in the wrong place, check this first.
- **Scale X** and **Scale Y** (gantry lasers): if the laser burns sizes wrong, this stretches everything it does. A
  100 mm line that burns 98 mm long needs +2.04 %. 0 means as drawn.
- **Offset X** and **Offset Y** (gantry lasers): if the laser burns to one side of where you placed the design, this
  moves everything it does. A burn 1 mm too far right needs −1. **Tools ▸ Calibrate Laser…** can measure it for you.
- **Return to finish position** (GRBL and Ruida lasers): where the head goes after a job or a frame, in mm from the
  origin. **0, 0** is the origin itself. Turn it off to leave the head where the work ended. It's for jobs placed with
  **Start from** set to **Absolute**: with **Current position** or **User origin** the head goes back to where it was.
  On Ruida lasers it's off until you turn it on.

### Motion & power

- **Max power value**: the number the controller takes as 100 % power. On GRBL this is setting $30, often 1000 or 255.
  If it's wrong, every layer burns at the wrong power.
- **Max speed**: used for travel moves and time estimates.
- **Acceleration**: used for time estimates.
- **Beam spot**: how wide a burned line is. Used when simulating and for the default line spacing when
  engraving.

### Z axis

- **Motorized Z (head or bed)**: switch on if a motor can move the head or the bed up and down. Layers can then set a
  focus offset and step down on each pass. Moves are relative to wherever focus is when the job starts.
- **Reverse Z**: switch on if going deeper into the material is +Z on this laser (the bed moves up) rather than −Z.
- **Max height (optional)**: the tallest object that fits under the head. Leave 0 if it doesn't matter.

### Other tabs

- **G-code** (lasers that take G-code): G-code that goes into every job (**File header**, **Start of job**, **End of
  job**, **After each rapid move**), the air assist commands (**Air on**, **Air off**), **Laser on/off with M3/M4 and
  M5**, and **Jobs are saved as files** for lasers that take a file rather than a live connection. Leave the boxes
  empty for PiLight's usual output.
- **Advanced** (galvo lasers on a JCZ or BSL card): the scan head and laser source. PiLight fills these in when you
  add a known laser or import a LightBurn device file, so most people never need them. Here you'll find the field lens, the
  lens calibration, speeds and jumps, laser timing, the laser source and the red dot, plus the
  **Setup Checklist…** button.
- Some lasers have pages of the manufacturer's own settings as extra tabs.

The rotary attachment has a pane of its own (**View ▸ Rotary**): see [Engraving round things](08-rotary.md). For the camera, see [Using a camera](07-camera.md).

### Buttons at the bottom

- **Reset to defaults**: undoes your changes and goes back to the built-in settings for this model.
- **Duplicate**: starts a new laser from these settings.
- **Edit Device…**: opens the device file the laser was set up from in the Laser Device Editor (or makes one from
  these settings).
- **Back Up This Laser…**: see [Backing up a laser](#backing-up-a-laser).
- **Share This Laser…**: see [Sharing a laser](#sharing-a-laser).

If your laser is unverified, Device Settings shows a banner at the top. Once you've run a job, press **Test OK…** to
tell PiLight it works (with optional comments), or **Something's wrong…** to run the laser test.

## Laser tabs: several lasers at once

Each tab in the bar above the work area holds one laser and its design, with its own connection, progress and
console. You can run jobs on several lasers at once: jobs in tabs at the back keep running, and PiLight tells you
when they finish.

- **File ▸ New Tab** (**⌘T** (Ctrl+T)) or the **+** at the end of the tab bar opens a tab. A new tab starts with no
  laser: pick one in the **Laser** panel.
- **File ▸ Close Tab** (**⌘W** (Ctrl+W)) or the **×** on a tab closes it. PiLight asks about unsaved changes, and a
  tab with a running job won't close until you stop the job.
- **⌃Tab** (Ctrl+Tab) goes to the next tab. Drag a tab left or right to reorder the tabs.

Each tab shows its file, its laser and a dot: grey when not connected, green when ready, blue while running (with
the % done) and red for an alarm.

A laser connects in one tab only. To use it in another tab, disconnect it in the first one.

## Test My Laser

**Help ▸ Test My Laser…** is one short checklist that shows what works and what doesn't, and can send the result to
PiLight's developer. Use it when a laser is new to PiLight, when it won't connect, or when something doesn't work as it
should. The **Laser won't connect? Test it…** link under **Connect**, and **My laser won't connect** in the Add a
laser window, open it too.

> **Warning:** This test fires the laser. Wear the right eye protection for your laser, put scrap material under
> the head, and stay with the laser while it runs.

First choose what runs the laser:

- **PiLight**: try your laser with PiLight. It has to be added to PiLight.
- **Another app** that works with your laser, such as LightBurn or xTool Studio: use it as you always do while PiLight records what it and
  the laser say to each other. This shows how to support a laser PiLight can't run yet. The laser doesn't have to be in
  PiLight's list.

Then follow the five steps:

1. **Connect the laser.**
2. **Frame a 20 mm square.**
3. **Run the square.** Most lasers fill it line by line, which takes about a minute. Let it finish.
4. **Run it, pause, resume.**
5. **Run it, stop partway.**

PiLight leaves out the steps it can't do on your laser. An Aliencell on Wi-Fi, for example, is paused with its own button.

After each one press **Done, next step**, or **It didn't work** to say what happened, or **Skip**. **Back** returns to
the step before. When PiLight runs the laser, a step only counts as worked once you've pressed **Frame** or **Start** in
it. When PiLight runs the laser, the square is on a page of its own, which is removed when the test closes.

### Recording another app

PiLight sits between the app and the laser and passes everything on:

- **USB lasers (GRBL)**: add your laser to your app once more, as a network laser at the address PiLight shows
  (`127.0.0.1`), and pick that one. The laser stays on its USB cable: your app reaches it through PiLight. Don't change or
  delete your usual one; you go back to it afterwards.
- **Network lasers (GRBL and Ruida)**: change the laser's address in your app to the one PiLight shows, and change it
  back afterwards. PiLight reminds you of the old address.
- **xTool lasers (Mac only)**: nothing changes in xTool Studio. Your Mac asks for your password once, so PiLight can
  pass the connection through.

If a step has no data, PiLight says so and tells you what to check.

Galvo lasers on USB, such as BSL and EZCAD cards, can't be recorded: Windows and macOS don't let one app see what
another sends over USB without an extra driver. When the laser chosen in PiLight is one of these, the test says so on
its first page, before anything runs. You can still test the laser with PiLight itself.

### Sending the result

**Send…** asks first, then opens a public page on GitHub with your laser's name, your answers and your notes. The connection log or the
recording, and your email (optional), go only to PiLight's developer. The passwords, serial numbers and Wi-Fi details
PiLight recognizes are blanked out first. To look at it yourself or send it another way, press **Save as a file…**.

## Setup Checklist

**Help ▸ Setup Checklist…** shows the things to do once with a new laser, in order, for the laser picked in the
**Laser** panel. Each item has a button that opens the right tool, what to look for, a tick and a note for what you
saw. PiLight ticks some by itself when it can tell they're done.

For most lasers:

1. **Connect and a first burn**: opens **Test My Laser…**.
2. **Focus**: set the height with the laser's focus gauge, or press **Focus** on lasers with auto focus. Look for a
   small, sharp dot.
3. **Material test**: opens **Material Test…** to burn a grid of powers and speeds on scrap. Save the best square in
   the Material Library.
4. **Camera**, if the laser has one: line up the camera picture with the bed.

For galvo lasers on a JCZ or BSL card the list is in Device Settings ▸ **Advanced** (**Setup Checklist…**), and the
menu item opens it there:

1. **Field calibration**: burn dots on a printed sheet and measure them, so designs land where they should across
   the whole lens.
2. **Red dot**: line up the red aiming light with the burn.
3. **Laser timing**: burn a grid of squares and pick the cleanest in each row.

Each of these opens **Tools ▸ Calibrate Laser…**, which needs the laser connected.

## LightBurn device files

If you have a LightBurn device file for your laser, PiLight can read it: an .lbdev (one laser or more), an .lbvendor
(a manufacturer's file) or an .lbzip (a settings bundle).

- **By manufacturer and model:** press **Use a LightBurn file from the manufacturer…** under the list. A
  manufacturer file adds that manufacturer's lasers to the list. You don't need this for lasers already in the list.
- **Find my Laser:** press **Use a LightBurn file…**. Its settings are used on top of what PiLight found; the
  connection stays as found.
- **Set it up myself:** **From a LightBurn file…** turns it into a PiLight laser device file.

If the file has several lasers, PiLight asks which one.

## PiLight laser device files

A laser device file (.pidev) describes one laser: its settings, its driver, and sometimes pictures, lens corrections
and the manufacturer's materials. Anyone can make one: a manufacturer, PiLight, or you, in the Laser Device Editor.

To add one, drag the .pidev file onto the PiLight window. PiLight checks it, shows what it adds and asks
**Add it to PiLight's lasers?** Press **Add It**, and the laser joins the **By manufacturer and model** list, where
you add it like any other. If PiLight already has a newer version, it says so and keeps that one.

To take a device file you added off the list, pick the model in **By manufacturer and model** and press
**Remove from list**. Lasers you've already set up from it keep their settings.

## Backing up a laser

**Back Up This Laser…** in Device Settings saves everything about one laser to a file you can keep anywhere, or take to
another computer: its settings, name and connection, lens calibration and other calibrations, rotary settings, macros,
material test presets, camera alignment and the material settings saved for it. The file is a .pilaser, named after the
laser and the date.

To put it back, drop the file on the PiLight window, or press **Restore a laser from a backup…** on the first step of
**Add a laser**. PiLight shows what's in the backup before changing anything.

- If the laser isn't on your list, **Add Laser** adds it as it was.
- If it is, **Replace** puts the backup's settings and calibration in its place, and **Add as a Copy** adds a second
  laser. Disconnect the laser before replacing it.

Material settings already in your Material Library stay as they are. xTool pairing isn't in the file, so on another
computer an xTool may ask to be paired again. Macros are saved exactly as you wrote them, so keep the file private if
one holds a Wi-Fi password. To give a laser to someone else, share it instead.

## Sharing a laser

Got a laser working that isn't in PiLight's list? Share it, so the next person with one can just pick it.

1. Open Device Settings for that laser and press **Share This Laser…**.
2. Check the **Manufacturer** and **Model**. Add anything worth knowing, and your email if PiLight may ask you about
   it (optional, kept private).
3. If you've saved material settings for this laser, **Include my material settings for this laser** sends them too.
4. Press **Send to PiLight**.

What's sent: the work area, speeds, controller and connection type, the Device Settings pages and macros, and for
galvo lasers the scan head settings. Not sent: your computer's connection details or the laser's name. Only the
manufacturer, model and type appear in public.

Rather share it yourself? **Save as File…** saves a .pidev that anyone with PiLight can import by dropping it on the
window. **Edit as a Device…** opens it in the Laser Device Editor, to add versions, pictures or materials first.

## The connection log

Every time a laser connects, PiLight writes a connection log: what it sent to the laser and what came back. It keeps
the last 10. The log goes with the report from **Test My Laser…** when PiLight runs the laser, which is the easiest way to get it to PiLight's
developer.

The logs are in the `logs` folder in PiLight's app data folder:

- Mac: `~/Library/Application Support/com.stevemakeseverything.pilight/logs`
- Windows: `%APPDATA%\com.stevemakeseverything.pilight\logs`
- Linux: `~/.local/share/com.stevemakeseverything.pilight/logs`

Each file is named after the time and the laser, such as `connection-2026-12-02_14-05-09Z-Workshop-diode.log`.

To see what the laser says while you work, open the **Console** panel (**View ▸ Console**). On GRBL lasers you can
also type commands there, such as `$$` to list the controller's settings.

## When a laser won't connect

Start with **Help ▸ Test My Laser…**: it checks each step and its report helps get the problem fixed. These are the
usual causes.

### Another program has it

Only one program can hold a laser. Quit LightBurn or the manufacturer's app, or disconnect it there, then try again.
A message like "Is another program (LightBurn, the manufacturer's app) using it?" means just that. If PiLight is
connected to another laser over USB in this tab, **Test link** asks you to disconnect it first.

### USB

- Use a USB cable that carries data (some only charge).
- Switch the laser on before you look for its port. Press **↻** next to **USB port** to look again.
- If the port opens but no laser answers at any usual speed, check the laser is switched on and is a GRBL laser.
- **Windows:** many lasers use a USB serial chip that needs its driver installed before a port appears. The
  manufacturer's site or the manufacturer's app usually has it.
- Any USB serial chip works: CH340 and the other CH34x chips, CH9102, CP210x, FTDI or a board's own USB. PiLight
  only uses the port the chip's driver makes.
- **Mac:** installing or removing a chip's own driver (for example WCH's CH34x driver) changes the port's name.
  PiLight finds the laser again under its new name and says so in the Console.
- **Windows:** many lasers use a USB serial chip that needs its driver installed before a port appears. The
  manufacturer's site or the manufacturer's app usually has it.
- **Linux:** your user needs permission to use serial ports. On many systems that means joining the `dialout` group,
  then logging out and in. On Ubuntu, the braille display service `brltty` can take a CH340 chip so no port appears;
  PiLight tells you when it sees that. Remove it with `sudo apt remove brltty`, then unplug the laser and plug it in
  again.

### Wi-Fi and network

- The laser and your computer must be on the same network. A guest network often keeps devices apart.
- Press **Find it on the network** in the connection settings, or read the address off the laser's screen, the
  manufacturer's app or your router.
- If the address keeps changing, ask your router to always give the laser the same address (often called a DHCP
  reservation), then enter that address once in Device Settings ▸ **Connection**.
- The **Laser** panel warns "No IP address yet" if the laser has none: add it in Device Settings.
- xTool lasers may ask you to allow PiLight the first time: press the button on the laser or accept it on its screen.

### Still stuck

Send the result at the end of **Test My Laser…**, or use **Help ▸ Report a Problem…**. Meanwhile you can
choose **View ▸ Virtual Laser** to simulate it and get your designs ready.

## See also

- [Calibrating your laser](10-calibration.md)
- [Galvo and fiber lasers](09-galvo-lasers.md)
- [Engraving round things (rotary)](08-rotary.md)
- [Using a camera](07-camera.md)
- [Troubleshooting and getting help](13-troubleshooting.md)
