#!/bin/zsh
# Sign the Mac app, have Apple check it (notarize), and pack it into a signed, notarized DMG.
#
#   zsh scripts/sign-mac.sh --check                  only check that this Mac can sign and notarize
#   zsh scripts/sign-mac.sh <PiLight.app> <out.dmg>
#
# Needs, in the login keychain: a "Developer ID Application" certificate with its private key, and a notarization login
# saved as "pilight" (xcrun notarytool store-credentials pilight). Nothing secret is in this repo.
set -euo pipefail
cd "$(dirname "$0")/.."

profile=pilight
identity=$(security find-identity -v -p codesigning | awk '/"Developer ID Application: / { print $2; exit }')
[[ -n "$identity" ]] || { echo "No \"Developer ID Application\" certificate in the keychain: see scripts/sign-mac.sh."; exit 1; }
xcrun notarytool history --keychain-profile $profile >/dev/null || { echo "No working notarization login \"$profile\" in the keychain: see scripts/sign-mac.sh."; exit 1; }
[[ "${1:-}" != --check ]] || { echo "Ready to sign and notarize."; exit 0; }

app="$1" dmg="$2"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# Apple's check; on a refusal, its reasons
notarize() {
  xcrun notarytool submit "$1" --keychain-profile $profile --wait --output-format json > "$tmp/result.json" || true
  local id state
  id=$(plutil -extract id raw -o - "$tmp/result.json" 2>/dev/null || true)
  state=$(plutil -extract status raw -o - "$tmp/result.json" 2>/dev/null || true)
  if [[ "$state" != Accepted ]]; then
    echo "Apple didn't accept $(basename "$1"): ${state:-no answer}"
    cat "$tmp/result.json"
    [[ -z "$id" ]] || xcrun notarytool log "$id" --keychain-profile $profile
    exit 1
  fi
}

codesign --force --options runtime --timestamp --entitlements src-tauri/entitlements.plist --sign "$identity" "$app"
codesign --verify --strict --deep "$app"
ditto -c -k --keepParent "$app" "$tmp/app.zip"
notarize "$tmp/app.zip"
xcrun stapler staple -q "$app" # so it opens without asking Apple, even offline

mkdir "$tmp/stage"
ditto "$app" "$tmp/stage/$(basename "$app")"
ln -s /Applications "$tmp/stage/Applications"
mkdir -p "$(dirname "$dmg")"
rm -f "$dmg"
hdiutil create -volname "$(basename "$dmg" | sed -E 's/_universal\.dmg$//; s/_/ /')" -srcfolder "$tmp/stage" -ov -format UDZO "$dmg" >/dev/null
hdiutil verify -quiet "$dmg"
codesign --timestamp --sign "$identity" "$dmg"
notarize "$dmg"
xcrun stapler staple -q "$dmg"

# as a Mac that downloads it would judge them
spctl --assess --type execute "$app"
spctl --assess --type open --context context:primary-signature "$dmg"
echo "Signed and notarized $dmg ($(du -h "$dmg" | cut -f1))"
