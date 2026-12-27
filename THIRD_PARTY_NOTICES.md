# Third-party notices

LaserDog is derived from [PiLight](https://github.com/stevemakeseverything/PiLight), copyright © 2026 PiLight Developers. The original project is distributed under MIT or Apache-2.0. Copies of both licenses are included in [LICENSE-MIT](LICENSE-MIT) and [LICENSE-APACHE](LICENSE-APACHE).

LaserDog includes modifications by VileDog Labs. The project history records changes to the original source. Original copyright and attribution notices remain applicable to the corresponding material.
## Node Optimizer

The optional PiLight mode in Optimize Shapes bundles the Node Optimizer 1.0.0 WebAssembly module (`src/lib/nodeOptimizer/optimizer.wasm`) and its metered host (`wasm.ts`) from [PiLight 1.2.0](https://github.com/stevemakeseverything/PiLight/tree/v1.2.0/src/lib/plugins). The module is the WebAssembly entry of the included Node Optimizer package. LaserDog supplies its own worker, document conversion and preview UI. The PiLight copyright and license terms above apply to these components.

## Other dependencies

Dependencies retain their respective licenses. See `Cargo.lock` and `package-lock.json` for the versions used in this build. Consult each dependency's license for its terms.

The LaserDog logo is supplied by VileDog Labs. Rights to other bundled artwork and any separately distributed assets should be confirmed with their respective owners before redistribution.
