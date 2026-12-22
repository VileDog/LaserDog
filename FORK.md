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

- Remember the last text settings during an editing session.
- Add a finer metric grid and configurable grid color.
- Round selected nodes with a specified radius.
- Save projects when closing the application.
- Read native font outlines and optionally optimize text contours.

## Build on Windows

Install Node.js, Rust with the MSVC toolchain, and Visual Studio C++ Build Tools.
From the repository root, run `npm ci`, then
`npm run tauri build -- --bundles nsis`.

## Distribution

PiLight is available under MIT or Apache-2.0. Keep the applicable license
text and copyright notices with distributions. Check the licenses of bundled
third-party assets and dependencies before publishing.
