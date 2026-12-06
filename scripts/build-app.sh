#!/bin/bash
# Build build/Gnomus Chess.app (unsigned). Used locally and by release-macos.sh.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(node -p "require('./package.json').version")
BUILD=$(date +%Y%m%d%H%M)
APP="build/Gnomus Chess.app"
step() { printf '\n==> %s\n' "$*"; }

step "Web build"
[ -d node_modules ] || npm ci
npx vite build --outDir build/web --emptyOutDir

step "Native binary (arm64, macOS 26+)"
mkdir -p build
# GNOMUS_BUILD_SELFTEST=1 compiles in the GNOMUS_SELFTEST hook (native/app/SelfTest.swift); releases leave it out.
selftest=''
[ -n "${GNOMUS_BUILD_SELFTEST:-}" ] && selftest='-DSELFTEST'
swiftc -O -swift-version 5 -target arm64-apple-macos26.0 ${selftest:+"$selftest"} \
  native/CoachHTTP.swift native/CoachQueue.swift native/CoachServer.swift native/app/SelfTest.swift \
  native/app/main.swift -o build/GnomusChess

step "Icon"
swift native/make-icon.swift build/icon.png
rm -rf build/AppIcon.iconset && mkdir build/AppIcon.iconset
for s in 16 32 128 256 512; do
  sips -z $s $s build/icon.png --out build/AppIcon.iconset/icon_${s}x${s}.png >/dev/null
  sips -z $((s*2)) $((s*2)) build/icon.png --out build/AppIcon.iconset/icon_${s}x${s}@2x.png >/dev/null
done
iconutil -c icns build/AppIcon.iconset -o build/AppIcon.icns

step "Bundle"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp build/GnomusChess "$APP/Contents/MacOS/GnomusChess"
cp build/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
ditto build/web "$APP/Contents/Resources/web"
sed -e "s/__VERSION__/$VERSION/" -e "s/__BUILD__/$BUILD/" native/Info.plist > "$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist"
echo "built $APP ($VERSION build $BUILD)"
