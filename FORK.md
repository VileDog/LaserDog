# LaserDog development

LaserDog is maintained by VileDog Labs and derives from [PiLight](https://github.com/stevemakeseverything/PiLight). The source history and original license notices are retained.

## Building on Windows

Install Node.js with npm, Rust with the MSVC toolchain, and Visual Studio C++ Build Tools. Run `npm ci` from the repository root. Use `npm run app` for development or `npm run tauri build -- --bundles nsis` for a Windows installer.

## Tests

Run `npm run build` for the frontend production build. Useful automated checks include `npm run test-contours`, `npm run test-edits`, `npm run test-tabs`, `npm run test-box` and `npm run test-jobs`. Run `cargo test -p pilight-core --test import` for vector import tests.

## Upstream changes

The `upstream` remote, when configured, points to PiLight. Review upstream changes before selectively adapting them to LaserDog. The 0.5.0 release incorporates compatible editor and import changes from PiLight 0.34.0. Device-controller changes were deferred for separate validation.

## Distribution

See [release notes](docs/releases/0.5.0.md), [third-party notices](THIRD_PARTY_NOTICES.md) and the [MIT](LICENSE-MIT) and [Apache-2.0](LICENSE-APACHE) licenses. Confirm rights for separately sourced artwork before public distribution.
