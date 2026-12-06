#!/bin/bash
# Build, Developer ID sign, notarise and staple Gnomus Chess, then wrap it in a signed,
# notarised, stapled DMG.
#
# Credentials come from an env file (default ~/.gnomus-signing/macos.env) that sets:
#   APPLE_SIGNING_IDENTITY     "Developer ID Application: Name (TEAMID)"
#   APPLE_KEYCHAIN_PROFILE     notarytool profile, or APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER (.p8 API key)
#   SIGNING_KEYCHAIN         keychain holding the identity and the profile
#   SIGNING_KEYCHAIN_PASSWORD
#
# Meant for a single-user build Mac: `security unlock-keychain -p` puts the keychain password on the
# command line, where other local users could see it in the process list while it runs.
#
#   scripts/release-macos.sh                 sign + notarise + staple (needs an in-effect Apple developer agreement)
#   scripts/release-macos.sh --no-notarize   Developer ID signed only
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE="${GNOMUS_SIGNING_ENV:-$HOME/.gnomus-signing/macos.env}"
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE (see header of this script)"; exit 1; }
set -a; . "$ENV_FILE"; set +a
: "${APPLE_SIGNING_IDENTITY:?}" "${SIGNING_KEYCHAIN:?}" "${SIGNING_KEYCHAIN_PASSWORD:?}"
KEYCHAIN="$SIGNING_KEYCHAIN"
# notarytool auth: a stored keychain profile, or an App Store Connect API key (.p8).
if [ -n "${APPLE_KEYCHAIN_PROFILE:-}" ]; then
  NOTARY_AUTH=(--keychain-profile "$APPLE_KEYCHAIN_PROFILE" --keychain "$KEYCHAIN")
elif [ -n "${APPLE_API_KEY:-}" ] && [ -n "${APPLE_API_KEY_ID:-}" ] && [ -n "${APPLE_API_ISSUER:-}" ]; then
  NOTARY_AUTH=(--key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER")
else
  echo "no notarytool credentials: set APPLE_KEYCHAIN_PROFILE or APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER"; exit 1
fi
step() { printf '\n==> %s\n' "$*"; }

scripts/build-app.sh
APP="build/Gnomus Chess.app"
VERSION=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")
DMG="build/GnomusChess-$VERSION-macos-arm64.dmg"

step "Unlock signing keychain"
security unlock-keychain -p "$SIGNING_KEYCHAIN_PASSWORD" "$KEYCHAIN"

step "Strip extended attributes"
xattr -cr "$APP"

sign() {
  codesign --force --sign "$APPLE_SIGNING_IDENTITY" --keychain "$KEYCHAIN" \
    --options runtime --timestamp --entitlements native/entitlements.plist "$@"
}

step "Sign (inside out, hardened runtime, secure timestamp)"
sign "$APP/Contents/MacOS/GnomusChess"
sign "$APP"

step "Verify signature"
codesign --verify --deep --strict --verbose=2 "$APP"
DETAILS=$(codesign -dvv "$APP" 2>&1)
grep -E "Authority=Developer ID|TeamIdentifier|Timestamp|flags=" <<<"$DETAILS"
grep -q "flags=.*runtime" <<<"$DETAILS" || { echo "hardened runtime is off"; exit 1; }

notarize() {
  xcrun notarytool submit "$1" "${NOTARY_AUTH[@]}" --wait \
    | tee build/notary.log
  grep -q "status: Accepted" build/notary.log || {
    id=$(awk '/^ *id:/{print $2; exit}' build/notary.log)
    [ -n "$id" ] && xcrun notarytool log "$id" "${NOTARY_AUTH[@]}" || true
    echo "notarisation was not accepted"; exit 1
  }
}

if [ "${1:-}" = --no-notarize ]; then
  echo "NOTE: --no-notarize: the app and DMG are Developer ID signed but NOT notarised."
else
  step "Notarise the app"
  rm -f build/GnomusChess-notarize.zip
  ditto -c -k --keepParent "$APP" build/GnomusChess-notarize.zip
  notarize build/GnomusChess-notarize.zip
  rm -f build/GnomusChess-notarize.zip

  step "Staple the app"
  xcrun stapler staple "$APP"
  xcrun stapler validate "$APP"
  spctl --assess --type execute --verbose=2 "$APP"
fi

step "Build and sign the DMG"
rm -rf build/dmg "$DMG"
mkdir -p build/dmg
cp -R "$APP" build/dmg/
ln -s /Applications build/dmg/Applications
hdiutil create -volname "Gnomus Chess" -srcfolder build/dmg -ov -format UDZO "$DMG" >/dev/null
rm -rf build/dmg
codesign --force --sign "$APPLE_SIGNING_IDENTITY" --keychain "$KEYCHAIN" --timestamp "$DMG"
codesign --verify --verbose=2 "$DMG"
if [ "${1:-}" != --no-notarize ]; then
  step "Notarise and staple the DMG"
  notarize "$DMG"
  xcrun stapler staple "$DMG"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$DMG"
fi
shasum -a 256 "$DMG"
echo
echo "done: $APP and $DMG"
