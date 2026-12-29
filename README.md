<p align="center">
  <img src="src/assets/laserdog-logo.png" alt="LaserDog logo" width="180">
</p>

<h1 align="center">LaserDog</h1>

<p align="center"><strong>Open-source desktop software for laser design and contour editing</strong></p>

<p align="center">
  <a href="https://github.com/VileDog/LaserDog/releases/tag/LaserDog-v0.8.0"><strong>Release 0.8.0</strong></a> ·
  <a href="https://github.com/VileDog/LaserDog/releases/download/LaserDog-v0.8.0/LaserDog_0.8.0_x64-setup.exe"><strong>Download for Windows x64</strong></a> ·
  <a href="#build-from-source">Build from source</a>
</p>

LaserDog is developed by VileDog Labs and builds on [PiLight](https://github.com/stevemakeseverything/PiLight).

## Features

- Draw and edit shapes and text, including individual nodes and rounded corners.
- Save multi-page **LaserDog Project 1.0** files (`.lzdg`) with rotated selection frames. Open and save `.pilight` projects for exchange with PiLight.
- Optimize and smooth contours, preview changes, and locate open contours.
- Import SVG, PDF, DXF and LightBurn projects, including multi-page projects.
- Organize artwork into layers and configure a metric grid and display units.
- Create material tests and work with supported laser devices.
- Generate rectangular, hexagonal and kerf-bent curved boxes in Box Maker.
- Align printed work with a camera-assisted Print & Cut workflow, and prepare Norton White Tile image engravings.
- Use Ukrainian, Czech and Polish interface languages, with flag icons in the language menu. Czech and Polish translations are in progress; untranslated text remains in English.
- Open LaserDog's Discord welcome channel, Buy Me a Coffee page and GitHub repository from the app.

## How LaserDog differs from PiLight

LaserDog is an independently maintained derivative of PiLight. Its development has focused on contour editing and immediate visual feedback:

![Illustrations of open contour markers, selected node rounding, and shape optimization](docs/graphics/editor-features.svg)

*Illustrations of the editing tools.*

- Round only the nodes selected in Edit nodes, with a configurable radius.
- Find open contours with visual markers on the workspace.
- Optimize shape contours with adjustable settings and preview the result. Smoothing runs on the optimized geometry.
- Use a configurable grid color and a finer 1 mm grid when zoom allows.
- Preview changes in supported dialogs as settings change and move dialogs around the workspace.
- Save changes when closing a tab or the application.

Some improvements also exist in newer PiLight versions. LaserDog selectively adapts upstream changes while maintaining its own editing workflow.

## Windows installation

Download the [Windows x64 installer for 0.8.0](https://github.com/VileDog/LaserDog/releases/download/LaserDog-v0.8.0/LaserDog_0.8.0_x64-setup.exe) or visit [all releases](https://github.com/VileDog/LaserDog/releases). Run `LaserDog_0.8.0_x64-setup.exe` to install LaserDog. Windows may display a publisher warning for unsigned builds.

Check your device configuration and use a small, supervised test before running a new project. Hardware support varies by device.

## Build from source

On Windows, install Node.js with npm, Rust with the MSVC toolchain, and Visual Studio C++ Build Tools. From the repository directory run:

```powershell
npm ci
npm run build
npm run tauri build -- --bundles nsis
```

The installer is written to `target/release/bundle/nsis/`. For development, run `npm run app`.

## Project information

- [Release notes for 0.8.0](docs/releases/0.8.0.md)
- [Release notes for 0.7.1](docs/releases/0.7.1.md)
- [Release notes for 0.7.0](docs/releases/0.7.0.md)
- [Release notes for 0.6.1](docs/releases/0.6.1.md)
- [Release notes for 0.6.0](docs/releases/0.6.0.md)
- [Release notes for 0.5.0](docs/releases/0.5.0.md)
- [Development and upstream notes](FORK.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)
- [MIT license](LICENSE-MIT) and [Apache-2.0 license](LICENSE-APACHE)

LaserDog retains the source history and license notices of PiLight. Thanks to the PiLight developers and contributors for the original project.
