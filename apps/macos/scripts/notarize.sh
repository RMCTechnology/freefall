#!/usr/bin/env bash
# Notarize and staple a Developer ID signed Freefall.app.
#
# Usage: scripts/notarize.sh [path/to/Freefall.app]   (default: .build/app/Freefall.app)
#
# Credentials come from the environment only (never hard-code them, never pass
# them on a shared command line). One of:
#   1. NOTARY_KEYCHAIN_PROFILE  a profile created once with
#                               `xcrun notarytool store-credentials <profile>` (recommended)
#   2. NOTARY_KEY_PATH, NOTARY_KEY_ID, NOTARY_ISSUER_ID
#                               an App Store Connect API key (.p8) for CI
#   3. APPLE_ID, APPLE_TEAM_ID, APPLE_APP_PASSWORD
#                               an Apple ID with an app-specific password
#
# Output: the stapled app and a distributable zip next to it (Freefall-<version>.zip).
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "error: notarize.sh must run on macOS" >&2
  exit 1
fi

PACKAGE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="${1:-$PACKAGE_DIR/.build/app/Freefall.app}"
if [[ ! -d "$APP" ]]; then
  echo "error: app bundle not found: $APP (run scripts/build-app.sh first)" >&2
  exit 1
fi

# The app must carry a Developer ID signature with the hardened runtime.
if ! codesign --display --verbose=2 "$APP" 2>&1 | grep -q "Authority=Developer ID Application"; then
  echo "error: $APP is not signed with a Developer ID Application certificate (set SIGN_IDENTITY for build-app.sh)" >&2
  exit 1
fi
if ! codesign --display --verbose=2 "$APP" 2>&1 | grep -q "flags=.*runtime"; then
  echo "error: $APP is not signed with the hardened runtime" >&2
  exit 1
fi

auth=()
if [[ -n "${NOTARY_KEYCHAIN_PROFILE:-}" ]]; then
  auth=(--keychain-profile "$NOTARY_KEYCHAIN_PROFILE")
elif [[ -n "${NOTARY_KEY_PATH:-}" && -n "${NOTARY_KEY_ID:-}" && -n "${NOTARY_ISSUER_ID:-}" ]]; then
  auth=(--key "$NOTARY_KEY_PATH" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER_ID")
elif [[ -n "${APPLE_ID:-}" && -n "${APPLE_TEAM_ID:-}" && -n "${APPLE_APP_PASSWORD:-}" ]]; then
  auth=(--apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_APP_PASSWORD")
else
  echo "error: no notarization credentials; set NOTARY_KEYCHAIN_PROFILE, the NOTARY_KEY_* trio or APPLE_ID/APPLE_TEAM_ID/APPLE_APP_PASSWORD" >&2
  exit 1
fi

VERSION="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$APP/Contents/Info.plist")"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT
SUBMISSION="$WORK_DIR/Freefall-submission.zip"

echo "==> Zipping for submission"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$SUBMISSION"

echo "==> Submitting to the notary service (this can take a few minutes)"
RESULT="$WORK_DIR/result.json"
xcrun notarytool submit "$SUBMISSION" "${auth[@]}" --wait --output-format json > "$RESULT"
STATUS="$(plutil -extract status raw -o - "$RESULT" 2>/dev/null || echo unknown)"
SUBMISSION_ID="$(plutil -extract id raw -o - "$RESULT" 2>/dev/null || echo unknown)"
echo "    submission $SUBMISSION_ID: $STATUS"
if [[ "$STATUS" != "Accepted" ]]; then
  echo "error: notarization failed; notary log follows" >&2
  xcrun notarytool log "$SUBMISSION_ID" "${auth[@]}" >&2 || true
  exit 1
fi

echo "==> Stapling the ticket"
xcrun stapler staple "$APP"
xcrun stapler validate "$APP"

echo "==> Gatekeeper assessment"
spctl --assess --type execute --verbose=2 "$APP"

DIST="$(dirname "$APP")/Freefall-$VERSION.zip"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$DIST"
echo "==> Notarized: $APP"
echo "    Distributable: $DIST"
