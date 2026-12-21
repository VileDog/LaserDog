#!/usr/bin/env python3
"""Make the website's splash (site/img/splash.svg) from the app icon (app-icon.svg).

    python3 scripts/make-splash.py

The icon's laser scene (head, beam, plate, sparks) on the icon's blue, toward the left, with the PiLight name on its
right and "FREEDOM TO CREATE" on one line
under them, from the plate's left corner to the end of the name. The head sits lower than in the icon (DROP), so
the beam is short. The blue and the rail run far past the WIDTH × HEIGHT middle, so the page can show as much of the
sides as a wide window needs (index.html: object-fit cover; keep its height rule in step with WIDTH / HEIGHT).
Render the middle to look at it:
    /Applications/Inkscape.app/Contents/MacOS/inkscape site/img/splash.svg --export-type=png \\
        --export-area=1600:0:3200:<HEIGHT> --export-filename=splash.png -w 1600
"""
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent
WIDTH, HEIGHT = 1600, 470
SCALE = 0.56  # the icon's scene, in the splash
DROP = 150  # how far the head comes down towards the plate (icon units)
TOP = 18  # the head's top edge, in the splash
GAP = 100  # between the plate's right corner and the name; the two together are centered across the splash
# the name's ink either side of its middle (text-anchor middle), measured with Avenir Next (inkscape --query-all)
NAME_INK_LEFT, NAME_INK_RIGHT = 274.9, 279.8

icon = (ROOT / "app-icon.svg").read_text()
defs = icon[icon.index("<defs>") : icon.index("</defs>") + len("</defs>")]
defs = re.sub(r'<clipPath id="tileClip">.*?</clipPath>', "", defs)
scene = icon[icon.index('<g clip-path="url(#tileClip)">') + len('<g clip-path="url(#tileClip)">') : icon.rindex("</g>")]
# the icon's own rail goes: the splash draws one across the whole width
scene = re.sub(r"\s*<!-- gantry rail behind the head -->\s*<rect[^>]*/>\s*<rect[^>]*/>", "", scene)
# the head comes down, and the beam starts at its nozzle
head = scene[scene.index("<!-- laser head -->") : scene.index("<!-- beam -->")]
scene = scene.replace(head, f'<g transform="translate(0 {DROP})">\n    {head.rstrip()}\n    </g>\n\n    ')
scene = scene.replace('y1="452"', f'y1="{452 + DROP}"')

ty = TOP - (110 + DROP) * SCALE  # the icon's head top is at y 110
# the plate runs from x 152 to 872 in the icon
group = (872 - 152) * SCALE + GAP + NAME_INK_LEFT + NAME_INK_RIGHT
tx = (WIDTH - group) / 2 - 152 * SCALE
LASER_X = tx + 512 * SCALE  # where the beam lands: the icon's beam is at x 512
name_x = tx + 872 * SCALE + GAP + NAME_INK_LEFT
NAME_RIGHT = name_x + NAME_INK_RIGHT  # the right edge of the "t" in PiLight
rail_y = ty + (168 + DROP) * SCALE
plate_y = ty + 760 * SCALE
plate_left = tx + 152 * SCALE  # the plate's left corner
# the slogan runs from the plate's left corner to the end of the name, letters spaced out to fill it
slogan_len = NAME_RIGHT - plate_left
slogan_size = 62 * slogan_len / 1500
slogan_y = HEIGHT - 22
# the name sits halfway between the rail's bottom and the slogan's top, its whole height counted (the g's tail too);
# the ink above and below the baseline, as a share of the font size, measured with Avenir Next (inkscape --query-all)
NAME_SIZE, NAME_UP, NAME_DOWN, SLOGAN_CAP = 150, 0.819, 0.240, 0.723
space_mid = (rail_y + 64 * SCALE + slogan_y - SLOGAN_CAP * slogan_size) / 2
name_y = space_mid + (NAME_UP - NAME_DOWN) * NAME_SIZE / 2

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="-{WIDTH} 0 {3 * WIDTH} {HEIGHT}" width="{3 * WIDTH}" height="{HEIGHT}" role="img" aria-label="PiLight: Freedom to Create">
  <!-- Made by scripts/make-splash.py from app-icon.svg: change the script, not this file. -->
  {defs}
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0a1a36"/>
      <stop offset="1" stop-color="#1c4a92"/>
    </linearGradient>
    <radialGradient id="halo" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#4fb3ff" stop-opacity="0.28"/>
      <stop offset="1" stop-color="#4fb3ff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="textShade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="1" stop-color="#dcecff"/>
    </linearGradient>
    <filter id="textGlow" x="-20%" y="-40%" width="140%" height="180%">
      <feGaussianBlur stdDeviation="8" result="b"/>
      <feFlood flood-color="#4fb3ff" flood-opacity="0.5"/>
      <feComposite in2="b" operator="in" result="g"/>
      <feMerge><feMergeNode in="g"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>

  <rect x="-{WIDTH}" width="{3 * WIDTH}" height="{HEIGHT}" fill="url(#sky)"/>
  <ellipse cx="{LASER_X}" cy="{plate_y:.1f}" rx="420" ry="170" fill="url(#halo)"/>

  <!-- the gantry rail, across the whole width -->
  <rect x="-{WIDTH}" y="{rail_y:.1f}" width="{3 * WIDTH}" height="{64 * SCALE:.1f}" fill="url(#rail)"/>
  <rect x="-{WIDTH}" y="{rail_y:.1f}" width="{3 * WIDTH}" height="{8 * SCALE:.1f}" fill="#8cc4ff" opacity="0.6"/>

  <g transform="translate({tx:.1f} {ty:.1f}) scale({SCALE})">{scene}</g>

  <g font-family="'Avenir Next', 'Montserrat', 'Segoe UI', 'Helvetica Neue', Arial, sans-serif">
    <!-- the name, right of the laser, in the About box's colors ("Pi" #1f4f99, the icon's blue, outlined in white
         so it shows on the blue) -->
    <text id="name" x="{name_x:.1f}" y="{name_y:.1f}" font-size="{NAME_SIZE}" font-weight="900" text-anchor="middle" letter-spacing="2" filter="url(#textGlow)"><tspan fill="#1f4f99" stroke="#ffffff" stroke-width="7" stroke-linejoin="round" paint-order="stroke">Pi</tspan><tspan fill="#ffd97d">Light</tspan></text>
    <!-- the slogan, one line from the plate's left corner to the end of the name -->
    <text id="slogan" x="{(plate_left + NAME_RIGHT) / 2:.1f}" y="{slogan_y}" font-size="{slogan_size:.1f}" font-weight="300" text-anchor="middle" textLength="{slogan_len:.1f}"
          lengthAdjust="spacing" fill="url(#textShade)" stroke="#ffffff" stroke-width="1.3" filter="url(#textGlow)">FREEDOM TO CREATE</text>
  </g>
</svg>
'''
(ROOT / "site/img/splash.svg").write_text(svg)
print(f"site/img/splash.svg: {WIDTH} × {HEIGHT} middle, plate at y {plate_y:.0f}, plate bottom at y {ty + 942 * SCALE:.0f}")
