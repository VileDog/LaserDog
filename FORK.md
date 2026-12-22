# LaserDog

LaserDog is a desktop laser design application developed by VileDog Labs.

This project is derived from [PiLight](https://github.com/stevemakeseverything/PiLight).
The original source history and license notices are retained.

## Repository

The local development branch is `project/development`. The `upstream` remote
points to the original PiLight repository.

To review upstream changes, run `git fetch upstream` and inspect
`git log --oneline HEAD..upstream/main`. Merge or cherry-pick changes after
reviewing them and testing the resulting build.

## Local changes

- Remember the last text style across application launches.
- Add a finer metric grid and configurable grid color.
- Round selected nodes with a specified radius.
- Save projects when closing a tab or the application.
- Read native font outlines and optionally optimize text contours.
- Open and import multi-page LightBurn 2.2 projects.
- Start new objects with a bottom-left anchor.

## PiLight 0.33.0 review

The upstream changes through `6aa31fd` were reviewed individually. LaserDog
adapted the tab-save dialog, image-layer click and naming fixes, and keyboard
layout handling. The native font and selected-node implementations remain in
place.

LightBurn page import, persistent text settings and bottom-left default
anchors have been adapted. Cove corners remain a possible future feature.
The grid's zoom-dependent visibility is also worth comparing with LaserDog's
grid colors.

The inherited PiLight release feed is not used by the LaserDog update dialog.
Configure a LaserDog release feed when publishing releases is ready.

## Build on Windows

Install Node.js, Rust with the MSVC toolchain, and Visual Studio C++ Build Tools.
From the repository root, run `npm ci`, then
`npm run tauri build -- --bundles nsis`.

## Distribution

PiLight is available under MIT or Apache-2.0. Keep the applicable license
text and copyright notices with distributions. Check the licenses of bundled
third-party assets and dependencies before publishing.
