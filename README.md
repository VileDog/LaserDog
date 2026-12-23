# LaserDog

![LaserDog logo](src/assets/laserdog-logo.png)

LaserDog is a desktop application for designing laser projects. It is developed by VileDog Labs and builds on [PiLight](https://github.com/stevemakeseverything/PiLight).

## Features

- Draw and edit shapes and text, including individual nodes and rounded corners.
- Optimize and smooth contours, preview changes, and locate open contours.
- Import SVG, PDF, DXF and LightBurn projects, including multi-page projects.
- Organize artwork into layers and configure a metric grid and display units.
- Create material tests and work with supported laser devices.

## How LaserDog differs from PiLight

LaserDog is an independently maintained derivative of PiLight. Its development has focused on contour editing and immediate visual feedback:

- Round only the nodes selected in Edit nodes, with a configurable radius.
- Find open contours with visual markers on the workspace.
- Optimize shape contours with adjustable settings and preview the result. Smoothing runs on the optimized geometry.
- Use a configurable grid color and a finer 1 mm grid when zoom allows.
- Preview changes in supported dialogs as settings change and move dialogs around the workspace.
- Save changes when closing a tab or the application.

Some improvements also exist in newer PiLight versions. LaserDog selectively adapts upstream changes while maintaining its own editing workflow.

## Windows installation

Download the Windows NSIS installer from [GitHub Releases](https://github.com/VileDog/LaserDog/releases) when a release is available. The installer may be unsigned, so Windows may display a publisher warning.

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

- [Release notes for 0.5.0](docs/releases/0.5.0.md)
- [Development and upstream notes](FORK.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)
- [MIT license](LICENSE-MIT) and [Apache-2.0 license](LICENSE-APACHE)

LaserDog retains the source history and license notices of PiLight. Thanks to the PiLight developers and contributors for the original project.
