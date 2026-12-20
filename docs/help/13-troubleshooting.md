# Troubleshooting and getting help

This page covers the problems people run into most, what PiLight's messages mean, and how to get help when you're
stuck. Many messages appear as a short note in PiLight's window; messages from the laser itself appear in the
**Console** panel (**View ▸ Console**).

## The laser won't connect

First, the basics:

1. Switch the laser on and wait until it has finished starting up.
2. Quit the manufacturer's app, and LightBurn if you use it. Only one program can talk to the laser at a time, and the
   other program may be holding the connection.
3. Check the cable (USB) or that the laser and the computer are on the same network (Wi-Fi or network).
4. Click **Connect** in the Laser panel again.

Then look at what PiLight said:

- **"Couldn't open … Is another program (LightBurn, the manufacturer's app) using it?"** or **"Couldn't open the
  laser's USB card … Is … still connected to it?"**: another program has the laser. Quit it (check it isn't still
  running in the background), then connect again.
- **"Could not connect to …"** (a network laser): PiLight couldn't reach the address. Check the laser's IP address on
  its screen or in its app, and enter it in **Laser Settings… ▸ Machine & Work Area ▸ Connection**. Disconnect first:
  the connection can't be changed while PiLight is connected.
- **"No route to host (os error 65)"** on a Mac, or a Mac that can't find a laser other computers can: macOS may be
  keeping PiLight off your network. Open **System Settings ▸ Privacy & Security ▸ Local Network** and turn PiLight on.
  If it's already on, select it and remove it with **–** (macOS 27.2 and later), then quit and reopen PiLight, connect,
  and click **Allow** when macOS asks. This is separate from the firewall. If that's not it, check that the laser is on
  and its address is right.
- **"No IP address yet"**: the laser connects over the network but PiLight doesn't know its address yet. Add it in
  **Laser Settings… ▸ Machine & Work Area ▸ Connection**.
- **"The laser's USB network is there …, but it didn't answer"**: switch the laser off and on, and try again.
- **"The laser is busy …"**: the laser is running or holding a job. Stop it or let it finish, then try again.
- Some lasers show a prompt or ask for a button press the first time PiLight connects. Answer it straight away: it
  only waits a few seconds.

Still stuck? Click **Laser won't connect? Test it…** under **Connect**, or choose **Help ▸ Test My Laser…**. It has
up to five short steps: connect, frame, run, pause and stop a small square (no pause step on
USB galvo lasers, which PiLight can't pause). If another app works with your laser, PiLight can record that app doing the same steps. At the end you can send the result to PiLight's developer (see
[The laser test report](#the-laser-test-report)).

> **Tip:** To check that PiLight and your design are working without a real laser, choose
> **View ▸ Virtual Laser**. **Help ▸ Testing with the Virtual Laser** has more.

## The laser stops with an alarm

GRBL lasers (a common type of controller board) report alarms in the **Console**. PiLight adds what they mean:

- **"Hard limit triggered — position lost, re-home"**: the head hit a limit switch. Home the laser (the ⌂ **Home** button in
  the **Move** panel) before you go on.
- **"Move would exceed the work area (soft limit)"**: part of the job is outside the work area the laser allows. Move
  the design in, and check **Width** and **Height** in **Laser Settings… ▸ Machine & Work Area**.
- **"Reset while moving — position may be lost, re-home"**: home the laser before the next job.
- **"Homing failed"**: the head didn't find its home switches. Check nothing blocks the head, and that the laser has
  limit switches.

## The laser refuses a line of the job

- **"The laser refused line … of the job …, so PiLight stopped it"** (GRBL lasers): the laser didn't accept a move or a
  power setting, so the rest would have burned in the wrong place or wrongly. The message says which line and why. Check
  the laser's settings in **Laser Settings…**, and the USB cable if it happens now and then. Home the laser before you
  start again. If it happens every time, please report it with the **Console**'s text.
- A refused line that doesn't change the burn, such as air assist on a laser without it, is only reported in the
  **Console**, and the job goes on.

## The job is too big, or nothing burns

- **"This job is too big: layer … would make about … moves …"**: PiLight stops at a set number of moves in one job, so
  that a job never gets too large to send. The message names the layer. Use fewer **Passes**, a wider **Line
  interval** (the gap between engraved lines) or a smaller area on that layer.
- **"Nothing to burn — add shapes and enable a layer."**: no layer with objects on it has its output on.
- **"Nothing to frame — add a shape on a layer with its output on."**: the same, for **Frame**.
- Anything outside the work area isn't sent to the laser, framed or counted in the time. Move it onto the work area.
- **"Part of the design is outside the work area. Only what's inside it goes to the laser."**: an object crosses the
  edge, so it's cut off there. Move it in if you want all of it. On a rotary this is only for what's past the object's
  ends.
- **"The job runs off the work area … Move it in, or turn overscan down."**: part of an engraving goes past the edge.
  Overscan is the extra distance the head travels past each engraved line so it's at full speed when it burns. Move the
  design in from the edge, or lower **Overscan** on the layer.
- **"The head runs … mm past the edge of the work area (overscan) …"**: the same, as a warning. The job still starts,
  but the head may hit the end of its travel. Stop it, then move the design in or lower **Overscan**.
- **"Press Connect in the Laser panel first…"**: **Start** and **Frame** need a laser that's connected or simulated.

## It burns in the wrong place, mirrored or the wrong size

Work through these in order.

1. **Check where the job starts.** In the Laser panel, **Start from** sets where the job is placed: **Absolute**
   (where it is on the design), **Current position** (at the head) or **User origin** (at an origin you set). With
   Current position or User origin, the small grid beside it picks which point of the design lands there.
2. **Mirrored or upside down?** Open **Laser Settings… ▸ Machine & Work Area** and check **Origin (where X0 Y0 is)**:
   **Rear left**, **Rear right**, **Front left** or **Center**. It must match the corner your laser's home is in.
3. **Check the work area.** **Width** and **Height** in the same place must match your laser's real work area.
4. **Calibrate.** Connect the laser, then choose **Tools ▸ Calibrate Laser…**. It shows only the tests that suit your
   laser:
   - **Position and scale** (lasers with a camera over the bed): burns nine small squares and measures them with the
     camera, so designs burn exactly where they're drawn and at the right size.
   - **Scale** (lasers without such a camera): burns one square for you to measure with a ruler or calipers, so
     designs burn at the right size.
   - **Galvo lens** (galvo lasers): burns a grid of dots and measures them, so the whole field burns true.
   - **Red dot** (galvo lasers): lines the red pointer up with the beam, so a frame shows exactly where the job will
     burn.

You can also set the numbers yourself in **Laser Settings… ▸ Machine & Work Area**: **Offset X** and **Offset Y** move
everything the laser burns (a burn 1 mm too far right needs −1), and **Scale X** and **Scale Y** stretch it (a 100 mm
line that burns 98 mm long needs +2.04 %).

> **Tip:** Always **Frame** before you start. If the frame isn't where you expect, the burn won't be either.

## Burns are too faint or too dark

The right settings depend on the laser, the material and the focus.

- **Check the focus first.** A laser out of focus burns faint, wide lines. Focus as your laser's manual says, or use
  **Measure** or the focus button in PiLight if your laser has one.
- **Too faint:** lower the **Speed** or raise the **Power** on the layer, or add **Passes**. For engraving, a smaller
  **Line interval** gives a darker, more solid fill.
- **Too dark, or charred edges:** raise the **Speed** or lower the **Power**. For engraving, a wider **Line interval**
  gives a lighter fill.
- **Find the best settings with a test.** **Tools ▸ Material Test…** burns a grid of small squares at different speeds
  and powers on a piece of scrap. Pick the square you like and use its settings, and save them in your material library
  (**Tools ▸ Material Library…**) for next time.
- **Faint at every power on a GRBL laser?** Check **Max power value** in **Laser Settings… ▸ Machine & Work Area**. It's
  the number the controller takes as full power (GRBL's `$30`, often 1000 or 255). If it's set higher than your
  controller's, every burn is weaker than the layer says. With the laser connected, **Read from controller ($$)** fills
  it in.
- If PiLight says **"… settings are outside this laser's range and will be sent at its limit"**, the layer asks for
  more than the laser can do. Change the setting to one the laser can reach.

> **Warning:** Never burn PVC, vinyl or other materials containing chlorine: the fumes are toxic and damage the laser.
> Keep the ventilation running and never leave a burning laser.

## The rotary turns the wrong way

A rotary turns round objects such as tumblers so you can engrave around them. If a design comes out mirrored top to
bottom on the object:

1. Open the **Rotary** panel (**View ▸ Rotary**).
2. Turn on **Reverse direction**.
3. Mark the object, then click **Test rotation**: it turns the object once round and back. The mark should come right
   round to where it began.

If the design comes out stretched or squashed around the object, check **Object diameter** (measure where you'll
engrave) and **Roller diameter**, and the steps settings from your rotary's manual. Then click **Calibrate the
Scale…**, which burns a square round the object for you to measure. Also check **Connected to** (**Y port** or **A
axis**) matches where the rotary is plugged in.

## The camera picture doesn't line up

If designs placed on the camera photo burn somewhere else, line the camera up again.

1. Connect the laser.
2. Choose **Tools ▸ Calibrate Laser…**.
3. Use the **Camera** tab (a camera over the bed), or **Position and scale** if your laser's camera is calibrated
   there.

If PiLight says **"Line the camera up first with Tools ▸ Calibrate Laser…"**, the camera hasn't been calibrated on
this laser yet. Calibrate again whenever the camera or the laser has been moved.

## PiLight won't open

### Mac

PiLight is signed, and checked by Apple, from version 0.31.0 on, so it opens after one question. If macOS says it can't
check it, you have an older version: download the newest one from [pilight.app](https://pilight.app). To open the older
one anyway:

1. Click **Done** in the warning.
2. Open **System Settings ▸ Privacy & Security**.
3. Scroll to the bottom and click **Open Anyway** beside the message about PiLight.

On macOS 14 and earlier, right-click PiLight in Applications and choose **Open** instead.

### Windows

If Microsoft Edge says the file "isn't commonly downloaded", point at it in the downloads list and choose **… ▸ Keep**, then
**Show more ▸ Keep anyway**. Edge says this about new files that few people have downloaded yet.

If Windows SmartScreen warns when you run the setup program, click **More info**, then **Run anyway**. You don't need
administrator rights.

## Updates

To check for a newer PiLight, choose **PiLight ▸ Check for Updates…** on a Mac, or **Help ▸ Check for Updates…** on
Windows and Linux. PiLight can also check by itself when it opens: turn on **Check for updates** under **When PiLight
opens** in Preferences.

- **Save your work before you click Install and Restart.** PiLight restarts to update, and unsaved changes are lost
  unless autosave has kept them.
- **Mac: "PiLight couldn't replace itself in Applications: macOS didn't allow it."** The new version is open in a
  Finder window. Drag PiLight onto the Applications folder there, choose **Replace**, then open PiLight again.
- **Linux:** PiLight tells you when a new version is out but can't install it itself. Use **Release page** to get the
  new version.
- If the update fails with a message, click **Check again**. If it keeps failing, report it (see
  [Report a problem](#report-a-problem)) and include the message.

## Recovering unsaved work

PiLight saves a safety copy of your unsaved work every 30 seconds by default. If PiLight closes unexpectedly, the next time it
opens it asks **"PiLight closed with unsaved changes to … Recover them?"**

- Click **Recover** to get the work back. It opens as unsaved: save it with **File ▸ Save Project** (**⌘S** (Ctrl+S))
  to keep it.
- Click **Discard** to throw it away.

Your laser tabs come back too, each with its laser and its project file.

You can change how often PiLight keeps the safety copy in Preferences, under **Saving**: **Autosave every** (in
minutes). 0 turns it off, so leave it on.

> **Tip:** Changed something by mistake? **Edit ▸ Undo** (**⌘Z** (Ctrl+Z)) takes back one change at a time, and
> **Edit ▸ Redo** puts it back.

## Connection logs

Each time PiLight connects to a laser, it writes a connection log: what it sent to the laser and what the laser
answered, plus the Console's messages. These logs help PiLight's developer see what went wrong.

- Each log is named `connection-` followed by the date and time and the laser's name, ending in `.log`.
- PiLight keeps the last 10 logs and deletes older ones.
- Tokens, serial numbers and Wi-Fi names are blanked out before they're written.

The logs are in the `logs` folder inside PiLight's data folder:

| System | Folder |
| --- | --- |
| Mac | `~/Library/Application Support/com.stevemakeseverything.pilight/logs` |
| Windows | `%APPDATA%\com.stevemakeseverything.pilight\logs` |
| Linux | `~/.local/share/com.stevemakeseverything.pilight/logs` |

On a Mac, to open the folder, choose **Go ▸ Go to Folder…** in Finder and paste the path. On Windows, paste the path
into File Explorer's address bar.

Updates write their own log, `update.log`, in the data folder itself (one level up from `logs`).

## Getting help

### Report a problem

Choose **Help ▸ Report a Problem…** when something is broken. PiLight opens a new problem report on PiLight's public
issues page on GitHub, in your web browser, with PiLight's version, your system, your laser and how it connects
already filled in. Describe what you did, what you expected and what happened instead, then submit it.

The report is public, so don't paste anything private into it.

### Suggest a feature

Choose **Help ▸ Suggest a Feature…** for something PiLight doesn't do yet. It opens a feature request on the same
GitHub page, with your laser filled in.

### Send feedback

Choose **Help ▸ Send Feedback…** for anything else: what you like, what's awkward, what would make PiLight better for
you.

1. Type your feedback.
2. If you'd like a reply, add your email. It's optional.
3. Click **Send**.

Feedback goes privately to PiLight's developer, with the PiLight version, your system and your laser's name. Nothing
else is sent. You don't need an account.

### The laser test report

At the end of **Help ▸ Test My Laser…** you can send a report: your answers, and the log of what PiLight said to the
laser or the recording of your other app. The passwords, serial numbers and Wi-Fi details PiLight recognizes are blanked
out first.

- Your laser's name, your answers and your notes appear in a public issue on GitHub.
- Your email (optional) and the full log or recording are only seen by PiLight's developer.

If PiLight can't send it, press **Save as a file…** and keep the file to send later.

### Is your laser marked unverified?

If **Laser Settings…** says your laser is unverified, nobody has told PiLight yet that it works. After a few jobs, click
**Test OK…** to say it does, or **Something's wrong…** to run the laser test. Either way, you help the next person with
the same laser.

## See also

- [Lasers and connecting](03-lasers.md)
- [Calibrating your laser](10-calibration.md)
- [Running a job](06-running-jobs.md)
- [Layers and settings](05-layers.md)
