# Using an AI assistant

PiLight can work together with an AI assistant, such as Claude Desktop or Claude Code. You describe what you want in
the assistant's chat, and the assistant draws it on the open design, sets up the layers and prepares the job. You watch
every change appear on the canvas, and you can undo anything you don't like.

The assistant can never start the laser. Only you can, with **Start**.

## What the connection is

PiLight includes an MCP server. MCP (the Model Context Protocol) is a standard way for an AI assistant app to use
another program's tools. Any assistant app that supports MCP can connect to PiLight; Claude Desktop and Claude Code are
two that do.

The connection is off until you switch it on, and it only works on your own computer.

Some things you could ask:

- "Make a 100 mm round coaster with 'Steve's Workshop' round the edge and a star in the middle. Cut the outline,
  engrave the rest."
- "Nest these parts as tightly as you can with 2 mm between them."
- "Set the cut layer to my 3 mm basswood setting and tell me how long the job will take."
- "Put the names in this list on 12 name tags, 60 × 20 mm, in a grid."

## Switch it on

1. Open Preferences: **PiLight ▸ Preferences…** (**⌘,**) on a Mac, or **File ▸ Preferences…** (Ctrl+,) on Windows and
   Linux.
2. On the **General** tab, find **AI Assistant** and turn on **Let AI assistants work in PiLight**.
3. If you also want the assistant to be able to move the laser head, turn on **AI assistants can move laser (laser will
   not fire)**. Leave it off if you're not sure: you can turn it on later. See
   [Moving the laser](#moving-the-laser) below.
4. Click **OK**.

PiLight says "Assistants can now work in PiLight." Under the switch, PiLight shows whether the connection is
running, for example "Listening on this computer only".

<!-- screenshot: Preferences, General tab, the AI Assistant section with both switches -->

> **Note:** If PiLight says the port is in use and asks "Is another PiLight open?", another copy of PiLight already
> has the connection. Quit the other copy, then turn the switch off and on again.

## Connect your assistant

You only do this once. Open **Help ▸ Using an AI Assistant**. It shows whether the connection is on, and has the exact
settings for this copy of PiLight, with buttons to copy them.

<!-- screenshot: Help ▸ Using an AI Assistant, with the two Copy buttons -->

### Claude Desktop

1. In **Help ▸ Using an AI Assistant**, click **Copy for Claude Desktop**.
2. In Claude Desktop, open **Settings ▸ Developer ▸ Edit Config**.
3. Paste what you copied into the file. If the file already has an `mcpServers` section, add only the "pilight" part to
   it.
4. Save the file, then quit Claude Desktop and open it again.

### Claude Code

1. In **Help ▸ Using an AI Assistant**, click **Copy Claude Code command**.
2. Paste the command into a terminal and run it once. It looks like this, with the path to PiLight on your computer:

   ```
   claude mcp add --scope user pilight -- "/path/to/PiLight" --mcp
   ```

PiLight is then available in every Claude Code session.

### Other assistants

Add an MCP server to your assistant that runs the PiLight program with the argument `--mcp`. **Help ▸ Using an AI
Assistant** shows the full path to the program.

> **Tip:** The copied settings point at this copy of PiLight. If you move PiLight or install it somewhere else, copy
> them again and update your assistant.

## What the assistant can do

- **Look:** see the design, its objects, its layers and their settings, the fonts on your computer, your material
  library, the laser's status, and a picture of the design so it can check its own work.
- **Draw:** add artwork, shapes (rectangle, ellipse, polygon, star) and text, and change the words or font of a text.
- **Add pictures:** put a picture file from your computer on the design. If your assistant can edit pictures, ask it to
  remove a background or make a depth map, then add the result.
- **Arrange:** move, resize, rotate, rename, group and ungroup objects; weld, subtract, intersect and exclude shapes;
  grow or shrink outlines (offset); make a grid of copies; nest parts; delete objects.
  It can also select objects to show you what it means.
- **Layers:** add layers, change their settings, add and remove sub-layers (extra passes over a layer's objects), and
  apply a setting from your material library.
- **Prepare the job:** work out the running time, the size and any warnings, such as parts outside the work area.
- **Save** the project where it was last saved. A project that has never been saved asks you where to put it.
- **Undo and redo.**

Each change the assistant makes shows a short note in PiLight, such as "Assistant: Add text", and is one step of
**Undo** (**⌘Z** (Ctrl+Z)), just like your own changes.

The assistant always works on the laser tab in front. To have it work on another design, bring that tab to the front.

> **Note:** The assistant works in millimeters, whatever units you've chosen to see in PiLight.

## Moving the laser

With **AI assistants can move laser (laser will not fire)** turned on, and the laser connected, the assistant can also:

- **Home** the laser (send the head to its home position).
- **Jog** the head (move it by a set distance).
- **Frame** the job (trace round its outline so you can see where it will burn), with the laser off or with the red dot.
- **Turn the rotary**, or run its one-turn test, when the rotary is on.

All of these run with the laser off. Galvo lasers (scan-head lasers with no moving head) can't be homed or jogged.

> **Warning:** A moving head can trap fingers. Leave this switch off whenever someone might have their hands in the
> machine.

## What it can never do

The assistant can't start the laser. PiLight gives it no way to start a job, fire the beam or send its own commands to
the laser. While the assistant is doing something, PiLight refuses anything that could turn the laser on.

When a job is ready, the assistant tells you to check it and press **Start** in PiLight. PiLight also shows "The
assistant prepared the job. Check it, then press Start when you're ready."

Before you press **Start**, check the job as you would your own: the layers and their settings, the placement (use
**Frame**), and the material. Never leave a running laser, wear the right eye protection, and make sure there's
ventilation.

> **Note:** If you press **Start** at the moment the assistant is doing something, PiLight asks you to press it again
> in a moment.

## Privacy and safety

- The connection stays on your computer. PiLight only listens for connections from this computer, and turns away web
  pages that try to reach it.
- The connection needs a secret key. PiLight makes it and keeps it in its own settings folder, and the assistant's
  connection reads it from there. You don't need to copy or type it, and you should never share it.
- What the assistant reads from PiLight (your design, layers, material settings and pictures of the design) goes to
  the assistant's service, like anything else you share in a chat with it.
- An assistant can add any picture file you can open on this computer, if it knows where the file is, and can then see it
  as part of the design. The picture shows on the canvas.
- To stop all assistants, turn off **Let AI assistants work in PiLight** and click **OK**. PiLight says "Assistants
  are switched off."

## If the assistant can't reach PiLight

- **"PiLight isn't open, or assistants are switched off in it"**: open PiLight and check that **Let AI assistants work
  in PiLight** is on. The assistant can connect while PiLight is closed, but it can't do anything until PiLight is
  open.
- **"Moving the laser is switched off for assistants"**: turn on **AI assistants can move laser (laser will not fire)**
  if you want it to move the head.
- **"PiLight isn't connected to a laser."**: connect the laser in PiLight first.
- **"PiLight didn't answer in time (is a dialog open in it?)."**: close any open dialog in PiLight, then ask again.
- **Nothing happens after you moved PiLight**: copy the settings again from **Help ▸ Using an AI Assistant**.

For other problems, see [Troubleshooting and getting help](13-troubleshooting.md).

## See also

- [The PiLight window](02-interface.md)
- [Running a job](06-running-jobs.md)
