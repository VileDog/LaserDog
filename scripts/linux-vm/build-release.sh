#!/bin/bash
# Tests PiLight and builds its .deb and AppImage in an Ubuntu 22.04 container, so they run on older Linux systems than
# the VM's own (see Containerfile). Run on the Linux VM, in an up-to-date ~/PiLight with `npm ci` done:
#   bash ~/PiLight/scripts/linux-vm/build-release.sh
# The packages end up in target/release/bundle, where release-vms.sh looks for them.
set -euo pipefail
cd "$(dirname "$0")/../.."
repo=$PWD
newest=2.35      # the newest glibc the packages may ask for: Ubuntu 22.04's
out=$HOME/PiLight-build  # kept apart from target/: what the VM's own system built doesn't run in the container
image=pilight-build
mkdir -p "$out" "$HOME/.cache/tauri-container"

podman build -q -t "$image" -f scripts/linux-vm/Containerfile scripts/linux-vm
rm -rf "$out/release/bundle"
podman run --rm --userns=keep-id --security-opt label=disable \
  -v "$repo:$repo" -v "$out:$out" -v "$HOME/.cargo:$HOME/.cargo" -v "$HOME/.rustup:$HOME/.rustup:ro" \
  -v "$HOME/.local/node:$HOME/.local/node:ro" -v "$HOME/.cache/tauri-container:$HOME/.cache/tauri" \
  -e HOME="$HOME" -e PATH="$HOME/.local/node/bin:$HOME/.cargo/bin:/usr/local/bin:/usr/bin:/bin" \
  -e CARGO_TARGET_DIR="$out" -e CARGO_INCREMENTAL=0 -e APPIMAGE_EXTRACT_AND_RUN=1 -w "$repo" "$image" \
  bash -c 'ldd --version | head -1; cargo test --workspace --no-fail-fast || { echo TESTS FAILED; exit 1; }
           npx --no-install tauri build --bundles deb,appimage'

# nothing in either package may need a newer glibc
check() { # check <folder> <name>
  local need
  need=$(find "$1" -type f -exec sh -c 'head -c4 "$1" | grep -q ELF && objdump -T "$1" 2>/dev/null' _ {} \; \
    | grep -o 'GLIBC_[0-9.]*' | sort -uV | tail -1)
  echo "$2 needs ${need:-no glibc version at all}"
  [[ -n "$need" && "$(printf '%s\n' "${need#GLIBC_}" "$newest" | sort -V | tail -1)" == "$newest" ]] \
    || { echo "GLIBC TOO NEW in $2 (at most $newest)"; return 1; }
}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
dpkg-deb -x "$out"/release/bundle/deb/PiLight_*.deb "$tmp/deb"
(cd "$tmp" && "$out"/release/bundle/appimage/PiLight_*.AppImage --appimage-extract >/dev/null)
check "$tmp/deb" "The .deb"
check "$tmp/squashfs-root" "The AppImage"

rm -rf target/release/bundle
mkdir -p target/release
cp -a "$out/release/bundle" target/release/bundle
ls -l target/release/bundle/*/PiLight*.deb target/release/bundle/*/PiLight*.AppImage
