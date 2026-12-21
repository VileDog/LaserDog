# Getting started

PiLight is free software for laser cutters and engravers. You use it to draw or import a design, give each part of
it its laser settings, and send the job to your laser. It runs on Mac, Windows and Linux.

This page takes you from installing PiLight to your first finished job. If you have never used laser software
before, read it from top to bottom: it only takes a few minutes.

<!-- screenshot: the PiLight main window with a small design on the work area and the Layers and Laser panels showing -->

## Safety first

A laser can blind you, start a fire and fill a room with harmful smoke. Before you run any job:

- **Protect your eyes.** Wear the safety glasses made for your laser's wavelength, and keep the lid or shield closed.
  The glasses for a diode laser don't protect you from a fiber or CO2 laser, and the other way round.
- **Never leave a running laser.** Stay where you can see it for the whole job. Small flames are common, and they
  can grow quickly.
- **Be ready for fire.** Keep a fire extinguisher close, and know how to stop the laser fast: **Stop** in PiLight,
  or the laser's own emergency stop.
- **Ventilate.** Burning wood, leather, acrylic and other materials makes smoke and fumes. Vent them outside or
  through a proper filter.
- **Know your material.** Never burn PVC, vinyl or anything else that contains chlorine: it gives off a corrosive,
  toxic gas. If you don't know what a material is made of, don't laser it.

> **Tip:** **View ▸ Virtual Laser** lets you try everything in PiLight with no laser at all. Nothing burns, so it's the
> safest way to learn. See [Try it with the Virtual Laser](#try-it-with-the-virtual-laser) below.

## Installing PiLight

Download PiLight from the download buttons on its website, then follow the steps for your computer.

### Mac

1. Download `PiLight_<version>_universal.dmg`. It works on Apple silicon and Intel Macs with
   macOS 11 (Big Sur) or later.
2. Open it and drag **PiLight** to **Applications**.
3. Open PiLight from Applications.

The first time you open it, macOS asks whether to open an app from the internet: click **Open**. It may also ask to use
your local network, which PiLight needs for lasers on Wi-Fi or Ethernet: click **Allow**.

### Windows

PiLight isn't signed with a paid Microsoft certificate yet, so Windows and Microsoft Edge show a few warnings the first
time. They're normal for a new app from a small maker. Here's each one and what to click.

1. **Download** `PiLight_<version>_x64-setup.zip` from [the PiLight website](https://pilight.app/). It needs 64-bit Windows 10 or 11.
   - If Edge says the file **"isn't commonly downloaded"**, open the downloads list (**Ctrl+J**), point at the file,
     click **…** and choose **Keep**. If it asks again, click **Show more ▸ Keep anyway**.
   - Chrome may say the file **"isn't commonly downloaded"** too: click **Keep** (or **Download anyway**).
2. **Unzip it.** In File Explorer, right-click the ZIP file and choose **Extract All…**, then **Extract**. Don't run
   the setup program from inside the ZIP without extracting it first.
3. **Run the setup program** (`PiLight_<version>_x64-setup.exe`) in the folder that opens.
   - If a blue window says **"Windows protected your PC"**, click **More info** (small text under the message), then
     **Run anyway**. Without More info there's only a Don't run button.
   - If Windows asks **"Do you want to allow this app from an unknown publisher to make changes?"**, click **Yes**.
4. **Follow the setup.** PiLight installs for your user account (you don't need to be an administrator) and adds
   itself to the Start menu. Later updates install from inside PiLight, without these steps.

**If there's no Run anyway button:**

- **"Smart App Control blocked an app"** (Windows 11 only): Smart App Control lets no unsigned app run, and it has no
  way to allow just one. To install PiLight you'd have to turn it off in **Windows Security ▸ App & browser control ▸
  Smart App Control settings**. On an up-to-date Windows 11 you can turn it back on there afterwards; on older
  versions turning it off is for good, so decide whether that's right for your computer.
- **"This app has been blocked by your system administrator"**: a work or school computer can refuse apps its
  organization hasn't approved. Ask whoever looks after the computer.
- **The setup program does nothing, or the file vanished**: your antivirus may have held it back. Look in its
  quarantine or history, restore the file, and allow it.
- **Still stuck:** right-click the setup program, choose **Properties**, tick **Unblock** at the bottom of the General
  tab (if it's there), click **OK**, and run it again.

The Windows version is new: it runs, but it hasn't been tried with many lasers yet.

### Linux

The Linux version is new too, and hasn't been tried with many lasers yet. It's for Ubuntu 22.04, Linux Mint 21, Debian 12
and anything newer, on a 64-bit Intel or AMD computer, and for a Raspberry Pi 4 or 5 or another 64-bit ARM computer.

- **Ubuntu, Debian, Mint:** download `PiLight_<version>_amd64.deb` and install it in a terminal with
  `sudo apt install ./PiLight_<version>_amd64.deb`
- **Other distributions:** download `PiLight_<version>_amd64.AppImage`, make it executable with
  `chmod +x PiLight_<version>_amd64.AppImage`, and run it.
- **Raspberry Pi and other 64-bit ARM computers:** download `PiLight_<version>_arm64.deb` and install it with
  `sudo apt install ./PiLight_<version>_arm64.deb` (a Raspberry Pi 4 or 5 needs the 64-bit Raspberry Pi OS, 12 or
  newer). Other ARM systems: `PiLight_<version>_aarch64.AppImage`. On a Pi 4 the 3D view takes a few seconds to open.
- **USB lasers:** to let PiLight use a laser on a USB cable, add yourself to the `dialout` group once with
  `sudo usermod -aG dialout $USER`, then log out and back in.

If you try PiLight on Windows or Linux, **Help ▸ Send Feedback…** is a quick way to say how it went.

## The first time you open PiLight

PiLight first needs to know which laser you have. When there are no lasers on your list yet, the **Add a laser**
window opens by itself. It offers several ways to add one:

- **By manufacturer and model**: pick it from the list of lasers PiLight knows,
- **Find my Laser**: switch it on, plugged in by USB or on your network, and PiLight finds it,
- **Set it up myself**: describe it once, from scratch or from a LightBurn device file,
- **I don't have a laser yet**: pick one you'd like to try, and PiLight simulates it, with your jobs burning in a 3D window,
- **My laser won't connect**: a step-by-step test that sends a report if something doesn't work.

Adding a laser is explained in full on the [Lasers](03-lasers.md) page. If your laser hasn't arrived yet, or you
just want to look around, choose **I don't have a laser yet**. You can add another laser later with **Add Laser…** (in
the **PiLight** menu on a Mac, the **File** menu on Windows and Linux) or the {{laser.add}} **+** button in the **Laser** panel.

<!-- screenshot: the Add a laser window's first step, with its ways to add a laser -->

## The Welcome window

Once you have a laser, PiLight shows **Welcome to PiLight**: five steps to a first burn. Each step has buttons that
take you straight to the right place, and a step shows a ✓ once it's done.

1. **Your machine:** the laser you're using and its work area size. **Check its settings…** opens Device Settings
   for it; **Add my laser…** adds another one.
2. **Millimeters or inches:** pick the units you want to work in. You can change this any time in Preferences.
3. **Connect:** connect to your laser in the **Laser** panel. **Simulate my laser** runs your jobs in
   the Virtual Laser window instead, so you can try everything safely first.
4. **A first design:** draw with the tools on the left, add text, or bring in a file. **Import artwork…** opens a
   file (SVG, DXF, PDF or a photo); **Open my art library…** shows designs you've saved to reuse.
5. **Dial in your material:** **Make a material test…** burns a labeled grid of squares at different speeds and
   powers, so you can find the best settings and save them to your material library.

Click **Let's go** to close it. It doesn't come back by itself, but you can open it again any time with
**Help ▸ Getting Started**. If you'd like to see it every time PiLight opens, turn on **Show Getting Started** in
[Preferences](02-interface.md#preferences).

<!-- screenshot: the Welcome to PiLight window with its five steps -->

## Try it with the Virtual Laser

PiLight can simulate any laser: your jobs run in a 3D window, the Virtual Laser, instead of burning anything. It moves
like a real laser, takes the same time, and shows the marks your job would leave on the material. The laser doesn't have
to be connected, or even in the house. It's ideal for learning PiLight, checking a design before you burn it, or showing
someone how a job will look.

To use it:

1. In the **Laser** panel, choose a laser in the **Laser** list. (No laser yet? Add one with **I don't have a laser
   yet** in the **Add a laser** window.)
2. Choose **View ▸ Virtual Laser** (**⌘2** / Ctrl+2). The window opens, with the laser's name at the top.
3. Make a design, then click **Start simulation** in the **Job** panel and watch it run.
4. When you're done, click **Stop Simulating**. To use the laser itself, click **Connect**.

**Connect** offers this too: if PiLight can't connect to your laser, it says why and asks whether to simulate it or try
again.

While a laser is simulated, its tab and the **Laser** panel say **Simulated**. PiLight never switches between the
simulation and the laser by itself, and doesn't start simulating again the next time it opens.

> **Note:** The simulation shows your design, the order and path it burns in and roughly how it will look. It doesn't test
> the connection to your laser, or how your material really burns. Burn a small test on scrap first.

If you close the window, **View ▸ Virtual Laser** (**⌘2** / Ctrl+2) brings it back, burns and all.

In the Virtual Laser window, drag to turn the view, right-drag to move it, and scroll to zoom. Along the bottom:

- **Material:** the list on the left picks what's on the bed: **Plywood 3 mm**, **MDF 3 mm**, **Black acrylic**,
  **Anodized aluminum**, **Stainless steel** or **Slate**. Each shows burns its own way, such as dark marks on wood or
  light marks on black acrylic.
- **Instant preview** draws the whole job at once, without waiting for it to run. It always starts from fresh
  material, so you see the job as it will come out.
- **Fresh material** clears the burns and puts a clean piece on the bed.
- **Show travel moves** draws the moves the laser makes with the beam off, between the parts it burns. It's a good
  way to see how much time a job spends just moving.
- **Speed** runs jobs faster than real time, up to 1000×, so a long engraving doesn't keep you waiting.

The window shows only while the simulated laser's tab is in front, and stays in front of PiLight's main window. Switch to
another tab and it's hidden, but its job carries on; switch back and you see what has burned meanwhile. With a laser
simulated in each of several tabs, they can all run at once, and each tab shows its own. The laser's name is at the top of
the window.

<!-- screenshot: the Virtual Laser window with a half-finished engraving on plywood and the controls along the bottom -->

## Your first job, step by step

Here is the whole journey once, with a simple square. Each step is explained in more detail on its own page.

1. **Pick and connect your laser.** In the **Laser** panel, choose your laser in the **Laser** list and click
   **Connect** (**⌘K** / Ctrl+K). The panel shows **Connected**, or the laser's state, when it's ready.
2. **Draw something.** Press **R** for the {{shape.rect}} Rectangle tool and drag on the work area. Hold **Shift** while you drag
   for a square. Or bring in a file with **File ▸ Import Artwork…** (**⌘I** / Ctrl+I), or drop a file onto the
   window.
3. **Set the laser settings.** In the **Layers** panel, the layer your square is on sets how it burns. Choose its
   type: **Cut** follows the outline to cut it out, **Line** follows it to mark it, **Fill** engraves the area inside. Then set its speed
   and power, and the number of **Passes** (runs over the shape; cutting thick material may need several). See
   [Layers](05-layers.md).
4. **Put your material in and focus the laser.** The laser's *focus* is the height at which the beam is smallest
   and strongest. Set it for your material's thickness the way your laser's manual says.
5. **Check the job.** The **Job** panel shows the **Estimated time**. To see exactly what the laser will do, choose
   **View ▸ Preview & Machine Code** (**⌘3** / Ctrl+3); **View ▸ Design** (**⌘1** / Ctrl+1) takes you back.
6. **Frame it.** Click **Frame** (**⌘F** / Ctrl+F). The laser traces the outline of the job, so you can see where it
   will land on your material. Move the material if it isn't right, and frame again. On an xTool P3, press
   the laser's button to trace it (again and again if you like), then **Stop**. On an xTool P2 or P2S, where PiLight
   can't frame yet, use **Take photo** instead.
7. **Start.** Put your safety glasses on, close the lid and click **Start** (**⌘↩** / Ctrl+Enter). Some lasers wait
   for you to press the button on the laser itself; PiLight tells you when they do.
8. **Stay with it.** **Pause** (**⌘P** / Ctrl+P) pauses the job and resumes it again. **Stop** (**⌘.** / Ctrl+.)
   stops it. On some lasers you pause and stop with the laser's own button instead; the button in PiLight says so.

> **Tip:** Before you burn something you care about, run a material test on a scrap of the same material:
> **Tools ▸ Material Test…**. The best square's settings can be saved to your material library and used again.

## Getting help

The **Help** menu has more:

- **PiLight Help** opens these help pages in your browser. You need to be online.
- **Test My Laser…** is a short checklist: connect, frame, run, pause and stop a small square. You can send the result to
  PiLight's developer.
- **Setup Checklist…** lists the things to do once with a new laser.
- **Using an AI Assistant** explains how to let an AI assistant help you design in PiLight.
- **Report a Problem…**, **Suggest a Feature…** and **Send Feedback…** let you tell us what you found.

## Updating PiLight

PiLight looks for a newer version each time it opens. If there is one, it tells you what's new and asks before
installing anything. You can turn this off with **Check for updates** in [Preferences](02-interface.md#preferences).

To check yourself, choose **PiLight ▸ Check for Updates…** on a Mac, or **Help ▸ Check for Updates…** on Windows and
Linux. The **PiLight Updates** window either says **You have the newest PiLight**, or shows the new version and its
list of changes.

- **Install and Restart** downloads the new version, puts it in place and opens PiLight again. Save your work first:
  PiLight asks if you have unsaved changes. (If you don't, autosave may still have kept them; see
  [Autosave and recovering unsaved work](02-interface.md#autosave-and-recovering-unsaved-work).)
- **Release page** opens the new version's download page.
- **Check again** asks once more.

On Linux, PiLight can tell you a new version is out but can't install it yet: use **Release page** and install the
new package as you did the first time.

> **Note:** On a Mac, macOS sometimes doesn't let PiLight replace itself in Applications. PiLight then says the update
> isn't finished and opens the new version in a Finder window: drag **PiLight** onto **Applications**, choose
> **Replace**, and open PiLight again.

## See also

- [The PiLight window](02-interface.md)
- [Lasers and connecting](03-lasers.md)
- [Designing](04-designing.md)
- [Layers and settings](05-layers.md)
- [Running a job](06-running-jobs.md)
