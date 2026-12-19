#!/bin/zsh
# Publish a tagged PiLight build on GitHub Releases.
#
#   npm run release -- --build      only build the DMG, publishing nothing: run it while the VMs build
#   npm run release                 publish; uses that DMG if it was built from this very commit, else builds it first
#
# Uses the version in src-tauri/tauri.conf.json (keep package.json and Cargo.toml the same).
# Builds a universal macOS app (Apple silicon + Intel), packs it into a DMG, tags the
# current commit vX.Y.Z, and creates a GitHub release with the DMG attached.
# The release notes start with README.md's "What's new" for this version (required), then how to install.
# The DMG is not signed or notarised; the release notes say how to open it.
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(node -p 'require("./src-tauri/tauri.conf.json").version')
tag="v$version"
dmg="dist-mac/PiLight_${version}_universal.dmg"

# ---- checks
[[ $(node -p 'require("./package.json").version') == "$version" ]] || { echo "package.json version differs from tauri.conf.json ($version)"; exit 1; }
grep -q "^version = \"$version\"" Cargo.toml || { echo "Cargo.toml version differs from tauri.conf.json ($version)"; exit 1; }
[[ -z $(git status --porcelain) ]] || { echo "Commit or stash your changes first."; exit 1; }
[[ $(git branch --show-current) == main ]] || { echo "Releases are made from main."; exit 1; }
git fetch -q origin
[[ $(git rev-parse HEAD) == $(git rev-parse origin/main) ]] || { echo "main isn't in step with GitHub: pull or push first."; exit 1; }
if git rev-parse -q --verify "refs/tags/$tag" >/dev/null || gh release view "$tag" >/dev/null 2>&1; then
  echo "$tag already exists: raise the version in tauri.conf.json, package.json and Cargo.toml."; exit 1
fi
# what's new: README.md ▸ "## What's new" ▸ "### <version>" goes at the top of the release notes (and so into
# PiLight's update window)
whatsnew=$(awk -v v="### $version" '
  /^## / { inside = ($0 == "## What\047s new"); take = 0; next }
  inside && /^### / { take = ($0 == v); next }
  take { print }
' README.md | sed -e '/./,$!d')
[[ -n "${whatsnew//[[:space:]]/}" ]] || { echo "Add a \"### $version\" list under \"## What's new\" in README.md (and commit it) first."; exit 1; }

# ---- build (the app bundle only: tauri's own DMG step needs Finder automation rights)
built="$dmg.commit" # the commit the DMG was built from
build() {
rm -f "$built"
npx tauri build --target universal-apple-darwin --bundles app
app="target/universal-apple-darwin/release/bundle/macos/PiLight.app"
stage=$(mktemp -d)
cp -R "$app" "$stage/"
ln -s /Applications "$stage/Applications"
mkdir -p dist-mac
rm -f "$dmg"
hdiutil create -volname "PiLight $version" -srcfolder "$stage" -ov -format UDZO "$dmg" >/dev/null
rm -rf "$stage"
hdiutil verify "$dmg" >/dev/null
git rev-parse HEAD > "$built"
echo "Built $dmg ($(du -h "$dmg" | cut -f1))"
}
if [[ "${1:-}" == --build ]]; then build; exit 0; fi
if [[ -f "$dmg" && -f "$built" && $(cat "$built") == $(git rev-parse HEAD) ]]; then
  hdiutil verify "$dmg" >/dev/null
  echo "Using $dmg, already built from this commit"
else
  build
fi

# ---- tag and publish
git tag -a "$tag" -m "PiLight $version"
git push -q origin "$tag"
notes=$(mktemp)
{ print -r -- "## What's new in $version"; print; print -r -- "$whatsnew"; print; } > "$notes"
cat >> "$notes" <<EOF
## Installing on a Mac

1. Download **PiLight_${version}_universal.dmg** below (works on Apple silicon and Intel Macs).
2. Open it and drag **PiLight** to **Applications**.
3. PiLight isn't signed by Apple yet, so the first time you open it macOS warns that it can't check it. Click
   **Done**, then open **System Settings → Privacy & Security**, scroll to the bottom and click **Open Anyway** beside
   the message about PiLight. On macOS 14 and earlier, **right-click PiLight → Open**, then choose **Open**.
   (Or run \`xattr -dr com.apple.quarantine /Applications/PiLight.app\` in Terminal.)

## Installing on Windows (preview)

The Windows installer is a preview: it builds and runs, but hasn't been tried with a laser on Windows yet.
It's added to this page a little after the release appears.

1. Download **PiLight_${version}_x64-setup.zip** below (64-bit Windows 10 or 11).
   If Microsoft Edge says it isn't commonly downloaded, point at it in the downloads list and choose **… → Keep**,
   then **Show more → Keep anyway**.
2. Open the ZIP file, choose **Extract all**, and run the setup program inside. PiLight isn't signed yet, so Windows may say **"Windows protected your PC"**:
   click **More info → Run anyway**.
3. It installs for your user account (no administrator needed) and adds PiLight to the Start menu.

## Installing on Linux (preview)

The Linux packages are a preview, for Ubuntu 22.04, Linux Mint 21, Debian 12 and anything newer (64-bit Intel / AMD).
They start on Ubuntu 22.04, 24.04 and 26.04, but haven't been tried with a laser on Linux yet. They're added to this page a little after the release appears. If you try one, **Help ▸ Send Feedback…** and
tell us how it went.

- **Ubuntu, Debian, Mint:** download **PiLight_${version}_amd64.deb** and install it with
  \`sudo apt install ./PiLight_${version}_amd64.deb\`.
- **Other distributions:** download **PiLight_${version}_amd64.AppImage**, make it executable
  (\`chmod +x PiLight_${version}_amd64.AppImage\`) and run it.
- To use a USB laser, add yourself to the \`dialout\` group once (\`sudo usermod -aG dialout \$USER\`), then log out
  and back in.

EOF
gh release create "$tag" "$dmg" --title "PiLight $version" --notes-file "$notes" --generate-notes
rm -f "$notes"
echo "Released $tag: $(gh release view "$tag" --json url --jq .url)"
echo "Next: with $version built on the Windows and Linux VMs, npm run release-vms saves their installers in dist-win/ and dist-linux/ and adds them to the release."
