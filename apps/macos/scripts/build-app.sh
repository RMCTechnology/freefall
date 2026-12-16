#!/usr/bin/env bash
# Build Freefall.app from the Swift package and sign it for the hardened runtime.
#
# Usage: scripts/build-app.sh
#
# Environment (all optional):
#   CONFIGURATION    release (default) or debug
#   ARCHS            space-separated architectures (default: "arm64 x86_64" = universal)
#   VERSION          CFBundleShortVersionString (default: value in Resources/Info.plist)
#   BUILD_NUMBER     CFBundleVersion (default: 1)
#   SIGN_IDENTITY    codesign identity, e.g. "Developer ID Application: Example Corp (TEAMID1234)".
#                    Default "-" (ad-hoc; runs locally, cannot be notarized).
#   OUTPUT_DIR       where Freefall.app is written (default: .build/app)
#
# No secrets are read or written by this script. Requires macOS 14+ with Xcode 16+.
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "error: build-app.sh must run on macOS" >&2
  exit 1
fi

PACKAGE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PACKAGE_DIR"

CONFIGURATION="${CONFIGURATION:-release}"
ARCHS="${ARCHS:-arm64 x86_64}"
BUILD_NUMBER="${BUILD_NUMBER:-1}"
SIGN_IDENTITY="${SIGN_IDENTITY:--}"
OUTPUT_DIR="${OUTPUT_DIR:-$PACKAGE_DIR/.build/app}"
PLIST_SOURCE="$PACKAGE_DIR/Resources/Info.plist"
ENTITLEMENTS="$PACKAGE_DIR/Resources/Freefall.entitlements"
PLISTBUDDY="/usr/libexec/PlistBuddy"
APP_NAME="Freefall"
PRODUCT="FreefallApp"

VERSION="${VERSION:-$("$PLISTBUDDY" -c "Print :CFBundleShortVersionString" "$PLIST_SOURCE")}"
EXECUTABLE="$("$PLISTBUDDY" -c "Print :CFBundleExecutable" "$PLIST_SOURCE")"

arch_flags=()
for arch in $ARCHS; do
  arch_flags+=(--arch "$arch")
done

echo "==> Building $PRODUCT ($CONFIGURATION, $ARCHS)"
swift build -c "$CONFIGURATION" --product "$PRODUCT" "${arch_flags[@]}"
BIN_DIR="$(swift build -c "$CONFIGURATION" --product "$PRODUCT" "${arch_flags[@]}" --show-bin-path)"
BINARY="$BIN_DIR/$PRODUCT"
if [[ ! -x "$BINARY" ]]; then
  echo "error: built binary not found at $BINARY" >&2
  exit 1
fi

APP="$OUTPUT_DIR/$APP_NAME.app"
echo "==> Assembling $APP"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BINARY" "$APP/Contents/MacOS/$EXECUTABLE"
cp "$PLIST_SOURCE" "$APP/Contents/Info.plist"
printf 'APPL????' > "$APP/Contents/PkgInfo"
for lproj in "$PACKAGE_DIR"/Resources/*.lproj; do
  [[ -d "$lproj" ]] && cp -R "$lproj" "$APP/Contents/Resources/"
done
# SwiftPM resource bundles of the package (none today; copied if added later).
for bundle in "$BIN_DIR"/*.bundle; do
  [[ -d "$bundle" ]] && cp -R "$bundle" "$APP/Contents/Resources/"
done

"$PLISTBUDDY" -c "Set :CFBundleShortVersionString $VERSION" "$APP/Contents/Info.plist"
"$PLISTBUDDY" -c "Set :CFBundleVersion $BUILD_NUMBER" "$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist" >/dev/null

echo "==> Signing (identity: $([[ "$SIGN_IDENTITY" == "-" ]] && echo ad-hoc || echo "$SIGN_IDENTITY"))"
sign_flags=(--force --options runtime --entitlements "$ENTITLEMENTS" --sign "$SIGN_IDENTITY")
if [[ "$SIGN_IDENTITY" != "-" ]]; then
  sign_flags+=(--timestamp)
fi
codesign "${sign_flags[@]}" "$APP/Contents/MacOS/$EXECUTABLE"
codesign "${sign_flags[@]}" "$APP"

echo "==> Verifying signature"
codesign --verify --strict --verbose=2 "$APP"
codesign --display --entitlements - "$APP" >/dev/null

echo "==> Built $APP (version $VERSION, build $BUILD_NUMBER)"
if [[ "$SIGN_IDENTITY" == "-" ]]; then
  echo "    Ad-hoc signed: fine for local testing; set SIGN_IDENTITY to a Developer ID to notarize."
else
  echo "    Next: scripts/notarize.sh \"$APP\""
fi
