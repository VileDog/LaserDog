# Calibrating your laser

Calibrating means burning a small test, measuring it, and letting PiLight correct the difference, so designs burn at
the right size and in the right place. Everything you can calibrate is in one dialog, **Calibrate Laser…**. Sizes on
this page are in mm; you can switch to inches in **Preferences**.

> **Warning:** Every test here burns. Wear eye protection made for your laser, use scrap that's safe to burn (never PVC
> or vinyl), run your fume extraction, and stay with the laser until each burn is done.

## Opening Calibrate Laser…

1. Connect to the laser. Calibrating needs the laser connected, since every test burns on it.
2. Choose **Tools ▸ Calibrate Laser…**, or press the {{tools.calibrate}} calibrate button on the Settings
   toolbar.

The dialog has a tab for each thing your laser can be calibrated for. Each tab is a short list of numbered steps beside
a picture: the next step is outlined, and finished steps get a tick. The line at the bottom says what the tab's test
does. Results are saved to the laser as soon as you save them; press **Done** to close.

Some tabs put their test on a page of its own, called **Calibration**, and take it away again when you press **Done**,
so your own design isn't touched. While a test is burning, **Done** is greyed out: stop the job first.

Tests that burn on a flat bed always burn with the rotary off, even if it's switched on in the Rotary pane.

<!-- screenshot: the Calibrate Laser dialog on a galvo laser, Galvo lens tab, with its numbered steps -->

## Which tabs you'll see

| Tab | For | What it sets |
| --- | --- | --- |
| **Position and scale** | Gantry lasers with a camera that can measure the bed (field cameras, the xTool X1) | **Offset X / Y** and **Scale X / Y** |
| **Scale** | Other gantry lasers | **Scale X / Y** |
| **Scale** | Galvo lasers on JCZ (EZCAD) and BSL cards | Each mirror's **Scale** |
| **Galvo lens** | The same galvo lasers | A correction for the whole field, and each mirror's **Scale** |
| **Red dot** | The same galvo lasers | The red pointer's offset and scale |
| **Laser timing** | The same galvo lasers | Laser on, laser off and corner delays |
| **Rotary** | Any laser with the rotary switched on (galvos whose card can turn one) | The rotary's steps per rotation |
| **Camera** | Lasers with a camera mounted over the bed | Lines the camera up with the burn |

For a new galvo laser, calibrate in this order: the scale, the lens, the red dot, then the timing. **Help ▸ Set Up My
Laser…** opens a checklist that takes you through them.

## Position and scale

For gantry lasers whose camera sees the whole bed true to size. PiLight burns nine small squares, photographs them and
works out how far off, and how much too big or small, the laser burns.

You need a letter-size sheet (8.5 × 11 in) of black scratch paper, or another sheet the squares will show up well on.

1. Lay the sheet landscape in the middle of the bed and press **Take a Photo**. (On an X1, PiLight first asks you to
   **Line up the camera…** with the bed's own targets: once, about two minutes, nothing burned.)
2. Press **Add the Squares**. Check the **Speed**, **Power** and **DPI** (and **Frequency** or **Q-Pulse** where your
   laser has them). The first settings, 15 % at 450 mm/s, are a fair start on most lasers.
3. Focus on the sheet and press **Run**. **Stop** appears while they burn.
4. When they've burned, press **Measure**. PiLight takes a new photo and finds the squares. The picture shows green
   crosses where they landed.
5. Check the table (**Now** and **Measured**) and press **Save Calibration**.

PiLight says how well the squares agree. If they're more than 0.5 mm apart, check the sheet lay flat and the photo was
sharp, then measure again. If the burn is turned compared with the photo, PiLight warns you: it can't correct a turn,
so check that the camera and the laser's axes are square.

The scroll wheel zooms the picture in towards the sheet; double-click it to see the whole bed.

## Scale (with a ruler)

For gantry lasers without a camera that can measure the burn. You burn one square and measure it with a ruler.

1. The tab puts a square in the middle of the bed: 100 mm, or smaller on a small bed. Check its **Speed** and
   **Power**.
2. Put a flat piece of scrap under it, focus, and press **Run**.
3. Measure the square with a steel ruler or calipers, from the middle of one line to the middle of the other. Type the
   **Width (left to right)** and the **Height (front to back)**.
4. Check the table and press **Save Calibration**. It saves **Scale X** and **Scale Y**.

A reading more than 10 % from the square's size is refused as a likely misread: measure again.

A ruler can only measure size, not where the laser burns on the bed, so this tab doesn't set an offset. **Scale X**,
**Scale Y**, **Offset X** and **Offset Y** are also in **Laser Settings ▸ Machine & Work Area** if you want to type
them yourself.

## Scale on a galvo

For galvo lasers on JCZ and BSL cards. PiLight burns three squares of known sizes, one inside the other, and you measure
them.

1. Lay a flat piece of scrap under the lens, bigger than the size shown, and focus. **Frame** shows where the squares
   go; press **Stop Frame** when the scrap is in place.
2. Check the **Speed** and **Power** (and **Frequency** or **Q-Pulse** where your laser has them) and press **Run**.
3. Measure the squares with a steel ruler or calipers, from the middle of one line to the middle of the other: the
   **Width (left to right)** and the **Height (front to back)**. The biggest square counts most. You can leave out any
   you can't measure.
4. Check the table and press **Save Calibration**. It sets **Scale** for **Galvo 1** and **Galvo 2** in **Laser
   Settings ▸ Advanced**.

Run the test again to check: the squares should now measure what they say.

If one square doesn't agree with the others, PiLight says so. Measure it again. If the reading is right, the laser's
size isn't the same all over the field: save the scale, then do [Galvo lens](#galvo-lens), which corrects that.

The squares burn with the lens calibration you have, if any, and saving keeps it.

## Galvo lens

For galvo lasers on JCZ and BSL cards. PiLight burns a grid of dots across the field (9 × 9, or 11 × 11 on big
lenses), with a cross at each corner and a small square beside the top-left cross so it knows which way up the burn
is. You measure the burn, and PiLight corrects the whole field: its size, squareness, and any bowing toward the edges.

The test always burns without the existing correction, so you can run it again at any time.

### 1. Choose what to burn on

- **Printed sheet:** PiLight's sheet, printed at 100 % ("Actual Size", not "Fit to Page"). Its black targets let PiLight
  take the phone's angle and lens out of the photo, so it's the most exact. Pick the paper (**A4**, **Letter**, **A3**
  or **Tabloid**) and press **Print the Sheet…**. If the paper is smaller than the field, PiLight says it covers only
  the middle; A3 or Tabloid covers more.
  If the sheet opens without its black dots (Word leaves them out), press **Save as Picture…** and print that instead.
  Either way, check the print with a ruler: PiLight says how far apart the corner dots should be.
- **Plain scrap (no printer):** plain paper, card or black scratch paper. PiLight measures from the four burned
  crosses instead (or you use a ruler). It's a little less exact, since a phone's angle can look like the laser's own
  distortion.

### 2. Frame

Lay the sheet (or scrap) flat under the lens and focus. Press **Frame**, move the sheet until the red frame sits
inside the gray box (or on the scrap), then press **Stop Frame**.

To burn on black scratch paper with the printed sheet, tape a piece inside the gray box, leaving the black dots round
it uncovered.

### 3. Burn

Press **Burn** and don't move the sheet until it's done. The burn's settings are shown under the button: **Speed**,
**Interval** (the fill lines' spacing: smaller burns the dots darker), and **Power**, **Frequency** and **Q-Pulse**
where your laser has them. If the dots come out too faint or burned through, change them and burn again on fresh
scrap.

### 4. Measure the burn

Pick how you'll measure it:

- **Photo:** with a steel ruler, measure the **Top edge**, from the middle of the top-left cross (the one with the small
  square beside it) to the middle of the top-right cross. Then take a photo of the whole sheet from straight above, in
  even light, without shadows or glare. Standing back a little and using the phone's 2× lens gives a straighter
  picture. Send it to the computer (AirDrop, email…) and drop it on the picture in the dialog, or click it to choose
  the file. On plain scrap, PiLight also asks for the **Left edge** (top-left cross to bottom-left cross).
- **Flatbed scan:** lay the sheet face down on a scanner and scan the whole burn (300 or 600 DPI is plenty), then drop
  the scan on the picture. A scan is true to size, so there's nothing to measure. If the file doesn't say what
  resolution it was made at, type it in **Resolution**.
- **Ruler only:** no photo or scanner. Measure six lengths between the crosses, middle to middle: the **Top edge**,
  **Bottom edge**, **Left edge** and **Right edge**, and both diagonals (**Top-left to bottom-right** and
  **Bottom-left to top-right**). A ruler only sees the crosses, so this fixes the field's size and squareness but not a
  bulge between them.

PiLight says how many dots it found. The picture colors each dot by how far it landed from where it should: green
close, yellow up to 1 mm off, red further.

### 5. Save the calibration

PiLight shows how far the dots landed from where they should without calibration, how close it expects them with it,
and how much too wide or tall the field burned. Press **Save Calibration**.

The overall size goes into **Scale** for **Galvo 1** and **Galvo 2** in **Laser Settings ▸ Advanced**. The rest (bowing,
squareness and unevenness) is kept in the field calibration.

The calibration then appears in **Laser Settings ▸ Advanced ▸ Field calibration**, where you can switch it off, remove
it, or (JCZ cards) save it as a `.cor` file for other software. See
[Lens field and lens corrections](09-galvo-lasers.md#lens-field-and-lens-corrections).

> **Note:** If you later change the field settings in **Laser Settings ▸ Advanced** (offsets, rotation, mirrors, lens
> field or lens corrections), that page tells you to calibrate again.

## Red dot

For galvo lasers on JCZ and BSL cards. It lines the red pointer up with the beam, so a frame shows exactly where the
job will burn.

1. Put a piece of scrap (card, wood or anodized metal) under the lens and focus. Check the **Power** and **Speed**
   (20 % at 500 mm/s to start), then press **Burn**. PiLight burns a square half the field wide with a cross in the
   middle.
2. Without moving the scrap, press **Frame**. The red pointer traces the same square.
3. Nudge the red square onto the burned one. The arrows (↑ ↓ ← →) move it 0.1 mm; **Wider**, **Narrower**, **Taller**
   and **Shorter** size it by 0.1 %. Hold Shift to go ten times as far. **Reset** goes back to no offset and no
   scale.
4. The frame starts again after each nudge. When the red square sits on the burned one, press **Stop Frame**.

Each nudge is saved to the laser as you go. The picture in the dialog draws the red frame's offset ten times larger, so
you can see each nudge.

## Laser timing

For galvo lasers on JCZ and BSL cards. It finds delays that make lines start and stop cleanly and keep corners sharp.

1. Put something that shows fine detail under the lens (anodized aluminum or card) and focus. Check the **Power** and
   **Speed** (30 % at 1000 mm/s to start), then press **Burn**.
2. PiLight burns a grid of small squares, one row per delay, five values per row, 50 µs apart, with your laser's own
   value in the middle. A short line over the top-left square shows which way up the grid is.
3. Look closely at each row (a magnifier helps) and click the cleanest square in that row in the dialog's picture.
   Your laser's current value is in bold.
   - **Laser on delay** (JCZ cards only): too short gives a blob or hook where each line starts; too long, the start
     is missing.
   - **Laser off delay:** too short, lines stop short; too long, a dot where each line ends.
   - **Corner delay:** too short gives rounded corners; too long, a burned dot in each corner.
4. Press **Use These** to save the values you picked.

If the best square in a row is at the end, run the test again: the new grid centers on the value you just saved.

## Rotary

Shown while the rotary is switched on in the Rotary pane. It burns a square round the object so you can correct how
far the rotary turns. See also [Engraving round things](08-rotary.md#calibrating-the-scale).

1. The tab puts a square (20 mm, smaller on a thin object) in the middle of the work area. Check its **Speed** and
   **Power** (and **Frequency** and **Q-Pulse** where your laser has them).
2. Put scrap on the rotary (masking tape round the object works), focus on it, and press **Run**.
3. Measure the square round the object, from the middle of one line to the middle of the other, and type it in
   **Round the object**. On a galvo the square burns in splits; if they came out with gaps, measure from the first
   piece's edge to the last one's, gaps included.
4. Check the table and press **Save Calibration**.

PiLight corrects the **Roller steps per rotation** or **Chuck steps per rotation** for the type in use, or on a
gantry's **A axis** with rollers, the **Roller diameter**. Press **Start Over** to burn a fresh square and check the new
value.

Only the size round the object is measured. The size along it is the laser's own (**Scale** on a gantry; on a galvo,
make sure you focused on the object).

## Camera

For lasers with a camera mounted over the bed. It lines the camera's picture
up with where the laser burns, so photos on the canvas show exactly where things will go.

1. Press **Align the camera…** (or **Align again…**). The **Align camera** window opens.
2. Pick the camera over your laser, or **Use a photo of the bed…** taken from directly above. Press **Next**.
3. Lay a letter sheet of black scratch paper landscape near the middle of the bed and focus on it. Press **Add
   alignment squares to the design**, then engrave only that layer (switch the other layers' output off). Change its
   power and speed first if they don't suit your laser.
4. Press **Squares are engraved — take picture**. PiLight finds the squares by itself. If it needs help, click the
   centre of each square in turn as it asks.
5. Press **Check alignment**. PiLight shows the accuracy (average and worst square). Leave **Correct lens distortion
   automatically** on unless the fit is poor.
6. Press **Save alignment**. **Remove the alignment squares from the design** tidies them away.

The camera must not move after this. Align again if you bump it or change the lid height.

A camera over the bed is lined up with the burn, so it can't measure the laser's own size. For that, use the
[Scale](#scale-with-a-ruler) tab.

## If a reading fails

PiLight tells you what went wrong in the dialog. The usual causes and fixes:

- **PiLight couldn't find the squares** (Position and scale): make sure the whole sheet is in the picture and evenly lit, then measure again. If the squares are faint, burn them again with a little more power.
- **PiLight couldn't find the printed sheet's black targets** (Galvo lens, photo): get the whole sheet in the picture, flat, in even light without shadows or glare.
- **The printed targets don't line up**: the sheet isn't lying flat, or the photo is blurred. Take another from a little further back (the 2× lens helps).
- **Found only some of the crosses or dots**: take the photo again, closer and in even light. If the burn is faint, burn a new sheet with a little more power or a smaller **Interval**.
- **Found the crosses but not the small square**: take the photo again, a little closer.
- **The burn came out mirrored**: check **Reverse direction** and **Mirror that moves X** in **Laser Settings ▸ Advanced**, frame to check, then burn a new sheet.
- **PiLight can't open that photo**: use a JPEG or PNG. On an iPhone: Settings ▸ Camera ▸ Formats ▸ Most Compatible.
- **The photo is too small**: take it with the phone's normal camera, not a shrunk copy.
- **A measurement should be close to …**: PiLight compares your ruler reading with what the photo or the test suggests. Check you measured between the right crosses (or lines), middle to middle, in mm. If the reading is right, the laser's size is far off: do the [Scale](#scale-on-a-galvo) test first, then burn the dots again.
- **These lengths don't fit together** (Ruler only): one of the six lengths is off. Measure them all again, crosses' centers to centers.
- **Check the DPI** (Flatbed scan): type the resolution the scan was made at, and make sure the scan covers the whole burn.
- **More than 10 % (Scale on a gantry), half or double (Scale on a galvo) or four times (Rotary) off**: that's more likely a misread than the laser. Measure again, middle of line to middle of line, in mm.

If a calibration made things worse, you can undo it: switch off or **Remove** the field calibration in **Laser
Settings ▸ Advanced**, press **Reset** on the Red dot tab, or type the old values back into Laser Settings. Switching
off or removing a field calibration leaves each mirror's **Scale** as it was set (100 % is no change).

## See also

- [Lasers and connecting](03-lasers.md)
- [Galvo and fiber lasers](09-galvo-lasers.md)
- [Engraving round things (rotary)](08-rotary.md)
- [Using a camera](07-camera.md)
