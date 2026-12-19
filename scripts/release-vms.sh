#!/bin/zsh
# Save a release's Windows and Linux installers on this Mac and attach them to the GitHub release.
#
#   npm run release-vms             copy from the VMs to dist-win/ and dist-linux/, upload, then publish them and
#                                   the DMG on the public PiLight-site (the website's buttons and the app's update check
#                                   read its newest release)
#   npm run release-vms -- --check  only compare the saved files with the ones on GitHub
#
# Run it after `npm run release`, with this version already built on both VMs (CLAUDE.md ▸ Windows installer, Linux
# packages). Like dist-mac/, both folders are kept out of git and keep every version.
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(node -p 'require("./src-tauri/tauri.conf.json").version')
tag="v$version"
exe="PiLight_${version}_x64-setup.exe"
zip="PiLight_${version}_x64-setup.zip" # what the website offers: Edge holds back an unsigned .exe (the .exe stays for PiLight's own updater)
deb="PiLight_${version}_amd64.deb"
app="PiLight_${version}_amd64.AppImage"
public=stevemakeseverything/PiLight-site
files=("dist-win/$exe" "dist-win/$zip" "dist-linux/$deb" "dist-linux/$app")
gh release view "$tag" >/dev/null || { echo "$tag isn't released yet: npm run release first."; exit 1; }

if [[ "${1:-}" != --check ]]; then
  mkdir -p dist-win dist-linux
  scp -q "pilight-win:PiLight/target/release/bundle/nsis/$exe" dist-win/
  scp -q "pilight-linux:PiLight/target/release/bundle/deb/$deb" "pilight-linux:PiLight/target/release/bundle/appimage/$app" dist-linux/
  chmod 644 "dist-win/$exe" "dist-linux/$deb"
  rm -f "dist-win/$zip"
  zip -q -X -j "dist-win/$zip" "dist-win/$exe"
  chmod 755 "dist-linux/$app"
  gh release upload "$tag" "${files[@]}"
fi

dmg="dist-mac/PiLight_${version}_universal.dmg"
# the saved files are the ones people download
same() { # same [-R repo]
  local f there here
  for f in "$dmg" "${files[@]}"; do
    there=$(gh release view "$tag" "$@" --json assets --jq ".assets[] | select(.name == \"${f:t}\") | .digest")
    here="sha256:$(shasum -a 256 "$f" | cut -d' ' -f1)"
    [[ "$here" == "$there" ]] || { echo "$f doesn't match the one on GitHub (${there:-missing there})"; return 1; }
    echo "$f matches $tag ${2:-}"
  done
}
same

if [[ "${1:-}" != --check ]]; then
  # public: only this version's "What's new" list, never the generated changelog (it links to the private repo)
  notes=$(mktemp)
  git show "$tag:README.md" | awk -v v="### $version" '
    /^## / { inside = ($0 == "## What\047s new"); take = 0; next }
    inside && /^### / { take = ($0 == v); next }
    take { print }
  ' | sed -e '/./,$!d' > "$notes"
  [[ -s "$notes" ]] || { echo "No \"### $version\" list in README.md at $tag."; exit 1; }
  # a draft until all the files are up, so nobody finds a release without their installer
  gh release create "$tag" -R "$public" --draft --title "PiLight $version" --notes-file "$notes" "$dmg" "${files[@]}"
  gh release edit "$tag" -R "$public" --draft=false --latest
  rm -f "$notes"
fi
same -R "$public"
