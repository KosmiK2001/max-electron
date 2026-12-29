#!/usr/bin/env bash
# Build MAX Desktop for macOS (arm64 or x64) on macOS or a GitHub Actions macOS runner.
#
# App bundle: dist/MAX Desktop.app -> zipped as MAX-Desktop-<ver>-macos-<arch>.zip
# and .dmg. Signed ad-hoc (codesign --sign -), so Apple Silicon accepts it;
# Gatekeeper still warns until a Developer ID certificate is used for signing/notarization.
#
# Usage: tools/build-macos.sh [arm64|x64]
# Env:
#   VERSION           version like 1.0.43 (default: git describe --tags)
#   ELECTRON_VERSION  Electron version (default 44.9.0, same as Linux/Windows)
#   ELECTRON_CACHE    Electron zip cache dir (default: <repo>/.cache-electron-mac)
#   ELECTRON_ZIP      use an already downloaded electron-v<ver>-darwin-<arch>.zip
#   PROXY             proxy for downloads (e.g. http://127.0.0.1:10809)
#   DIST              output directory (default: <repo>/dist)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="${1:-${MACOS_ARCH:-arm64}}"
case "$ARCH" in
  arm64|x64) ;;
  *) echo "usage: $0 [arm64|x64]" >&2; exit 1 ;;
esac

EV="${ELECTRON_VERSION:-44.9.0}"
CACHE_DIR="${ELECTRON_CACHE:-$ROOT/.cache-electron-mac}"
DIST="${DIST:-$ROOT/dist}"
APP_NAME="MAX Desktop"
FOLDER="$APP_NAME.app"
BUNDLE_ID="ru.kosmik2001.max-desktop"

VERSION="${VERSION:-$(git -C "$ROOT" describe --tags --always 2>/dev/null || echo 1.0.0)}"
VERSION="${VERSION#v}"
BUNDLE_VERSION="$(printf '%s' "$VERSION" | sed -E 's/[^0-9.].*$//')"
if [ -z "$BUNDLE_VERSION" ]; then BUNDLE_VERSION="1.0.0"; fi

CURL=(curl -fsSL)
if [ -n "${PROXY:-}" ]; then CURL+=(-x "$PROXY"); fi

mkdir -p "$CACHE_DIR" "$DIST"

# 1. Electron runtime for macOS + SHA256 check.
ZIP="${ELECTRON_ZIP:-$CACHE_DIR/electron-v${EV}-darwin-${ARCH}.zip}"
if [ -z "${ELECTRON_ZIP:-}" ] && [ ! -f "$ZIP" ]; then
  echo "==> downloading Electron ${EV} darwin-${ARCH}"
  "${CURL[@]}" -o "$ZIP.part" \
    "https://github.com/electron/electron/releases/download/v${EV}/electron-v${EV}-darwin-${ARCH}.zip"
  mv "$ZIP.part" "$ZIP"
fi
if [ -z "${ELECTRON_ZIP:-}" ]; then
  SHASUMS="$CACHE_DIR/SHASUMS256-${EV}.txt"
  if [ ! -f "$SHASUMS" ]; then
    "${CURL[@]}" -o "$SHASUMS" \
      "https://github.com/electron/electron/releases/download/v${EV}/SHASUMS256.txt"
  fi
  expected="$(awk -v f="electron-v${EV}-darwin-${ARCH}.zip" '$2 == f || $2 == "*"f {print $1}' "$SHASUMS")"
  if [ -z "$expected" ]; then
    echo "no SHA256 for electron-v${EV}-darwin-${ARCH}.zip in $SHASUMS" >&2
    exit 1
  fi
  actual="$(shasum -a 256 "$ZIP" | awk '{print $1}')"
  if [ "$actual" != "$expected" ]; then
    echo "SHA256 mismatch: $actual != $expected" >&2
    exit 1
  fi
  echo "==> Electron ${EV} darwin-${ARCH}: SHA256 ok"
fi

# 2. Unpack and turn Electron.app into MAX Desktop.app.
STAGE="$DIST/macos-stage-${ARCH}"
rm -rf "$STAGE"
mkdir -p "$STAGE"
unzip -q "$ZIP" -d "$STAGE"
if [ ! -d "$STAGE/Electron.app" ]; then
  echo "Electron.app not found in $ZIP" >&2
  exit 1
fi
APP="$STAGE/$FOLDER"
mv "$STAGE/Electron.app" "$APP"

PLIST="$APP/Contents/Info.plist"
PB=/usr/libexec/PlistBuddy
plist_set() {
  local key="$1" val="$2"
  if ! "$PB" -c "Set :${key} ${val}" "$PLIST" >/dev/null 2>&1; then
    "$PB" -c "Add :${key} string ${val}" "$PLIST" >/dev/null
  fi
}

mv "$APP/Contents/MacOS/Electron" "$APP/Contents/MacOS/MAX"
plist_set CFBundleExecutable MAX
plist_set CFBundleName "$APP_NAME"
plist_set CFBundleDisplayName "$APP_NAME"
plist_set CFBundleIdentifier "$BUNDLE_ID"
plist_set CFBundleShortVersionString "$BUNDLE_VERSION"
plist_set CFBundleVersion "$BUNDLE_VERSION"
plist_set LSMinimumSystemVersion 12.0
plist_set NSHighResolutionCapable true
plist_set LSApplicationCategoryType public.app-category.social-networking
plist_set NSHumanReadableCopyright GPL-3.0
plist_set NSCameraUsageDescription "MAX Desktop uses the camera for video calls."
plist_set NSMicrophoneUsageDescription "MAX Desktop uses the microphone for voice and video calls."
plist_set NSScreenCaptureUsageDescription "MAX Desktop uses screen recording for screen sharing in calls."

# 3. Application code (same app/ as Linux/Windows).
rm -rf "$APP/Contents/Resources/default_app.asar" "$APP/Contents/Resources/app"
mkdir -p "$APP/Contents/Resources/app"
cp -R "$ROOT/app/." "$APP/Contents/Resources/app/"

# 4. App icon (.icns) from app/assets/icon.png.
ICONSET="$STAGE/AppIcon.iconset"
mkdir -p "$ICONSET"
SRC_ICON="$ROOT/app/assets/icon.png"
for s in 16 32 128 256 512; do
  sips -z "$s" "$s" "$SRC_ICON" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2))
  sips -z "$d" "$d" "$SRC_ICON" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/icon.icns"
plist_set CFBundleIconFile icon.icns

# 5. Ad-hoc signature (arm64 requires a signature; no developer certificate).
xattr -cr "$APP" 2>/dev/null || true
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP"
echo "==> signed ad-hoc: $APP"

# 6. Zip and DMG.
OUT_ZIP="$DIST/MAX-Desktop-${VERSION}-macos-${ARCH}.zip"
OUT_DMG="$DIST/MAX-Desktop-${VERSION}-macos-${ARCH}.dmg"
rm -f "$OUT_ZIP" "$OUT_DMG"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$OUT_ZIP"

DMG_STAGE="$STAGE/dmg"
mkdir -p "$DMG_STAGE"
ditto "$APP" "$DMG_STAGE/$FOLDER"
ln -s /Applications "$DMG_STAGE/Applications"
hdiutil create -volname "$APP_NAME" -srcfolder "$DMG_STAGE" -ov -format UDZO "$OUT_DMG" >/dev/null

rm -rf "$STAGE"
echo "==> done: $OUT_ZIP ($(stat -f%z "$OUT_ZIP") bytes)"
echo "==> done: $OUT_DMG ($(stat -f%z "$OUT_DMG") bytes)"
shasum -a 256 "$OUT_ZIP" "$OUT_DMG"
