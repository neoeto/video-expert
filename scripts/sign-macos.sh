#!/usr/bin/env bash
# Signs a built macOS `.app` bundle inside-out with a fixed self-signed PKCS#12
# certificate (from `SIGNING_CERT_BASE64` + `SIGNING_CERT_PASSWORD`), verifies
# the signature strictly, and packages + signs the final `.dmg`.
#
# Usage:
#   bash scripts/sign-macos.sh <app_path> <dmg_output_path>

set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "Usage: $0 <app_path> <dmg_output_path>" >&2
  exit 1
fi

APP_PATH="$1"
DMG_PATH="$2"

if [ ! -d "$APP_PATH" ]; then
  echo "Error: App bundle not found at: $APP_PATH" >&2
  exit 1
fi

if [ -z "${SIGNING_CERT_BASE64:-}" ] || [ -z "${SIGNING_CERT_PASSWORD:-}" ]; then
  echo "Error: SIGNING_CERT_BASE64 and SIGNING_CERT_PASSWORD must be set." >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/ve-macos-sign.XXXXXX")"
CERT_PATH="$WORK_DIR/signing.p12"
KEYCHAIN_PATH="$WORK_DIR/ve-signing.keychain-db"
DMG_STAGE="$WORK_DIR/dmg-stage"
KEYCHAIN_PASSWORD="$(openssl rand -base64 32)"

cleanup() {
  security delete-keychain "$KEYCHAIN_PATH" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

echo "🔐 Decoding PKCS#12 certificate..."
printf '%s' "$SIGNING_CERT_BASE64" | tr -d '\r\n ' | base64 --decode > "$CERT_PATH"
chmod 600 "$CERT_PATH"

echo "🔑 Creating temporary signing keychain..."
security create-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN_PATH"
security set-keychain-settings -lut 21600 "$KEYCHAIN_PATH"
security unlock-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN_PATH"

# Import certificate + private key (-f pkcs12 imports the full aggregate)
security import "$CERT_PATH" \
  -k "$KEYCHAIN_PATH" \
  -P "$SIGNING_CERT_PASSWORD" \
  -f pkcs12 \
  -A

# Prepend temporary keychain to user search list without dropping existing keychains
EXISTING_KEYCHAINS=()
while IFS= read -r line; do
  kc="${line#"${line%%[![:space:]]*}"}"
  kc="${kc%\"}"
  kc="${kc#\"}"
  if [ -n "$kc" ]; then
    EXISTING_KEYCHAINS+=("$kc")
  fi
done < <(security list-keychains -d user)

security list-keychains -d user -s "$KEYCHAIN_PATH" ${EXISTING_KEYCHAINS[@]+"${EXISTING_KEYCHAINS[@]}"}
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KEYCHAIN_PASSWORD" "$KEYCHAIN_PATH" >/dev/null

# NOTE: Do NOT pass `-v` to `find-identity`, because self-signed certificates are untrusted
# by the system root store and `-v` filters them out.
IDENTITIES="$(security find-identity -p codesigning "$KEYCHAIN_PATH")"
echo "$IDENTITIES"

CERT_SHA1="$(printf '%s\n' "$IDENTITIES" | awk '/^[[:space:]]*1\)/ {print $2; exit}')"
if [ -z "$CERT_SHA1" ]; then
  echo "Error: No code-signing identity found in imported PKCS#12." >&2
  echo "Hint: Ensure the certificate has extendedKeyUsage=codeSigning and was exported with scripts/generate-self-signed-cert.sh." >&2
  exit 1
fi

echo "✅ Using fixed code-signing identity SHA-1: $CERT_SHA1"

# Inside-out signing:
#   1) Frameworks / dylibs
#   2) Sidecar executables in Contents/MacOS (excluding main executable)
#   3) The top-level .app bundle (seals main executable, Info.plist, and Resources)
#
# Note: `--timestamp=none` and no `--options runtime` are intentional for self-signed certs:
#   - Apple TSA rejects or fails timestamping for non-Apple-issued self-signed certs.
#   - Hardened Runtime enables Library Validation, which rejects loading self-signed dylibs
#     that lack an Apple Team ID.
MAIN_EXEC_NAME="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP_PATH/Contents/Info.plist")"

if [ -d "$APP_PATH/Contents/Frameworks" ]; then
  echo "🔏 Signing bundled frameworks/dylibs..."
  while IFS= read -r -d '' lib; do
    codesign --force --sign "$CERT_SHA1" --keychain "$KEYCHAIN_PATH" --timestamp=none "$lib"
  done < <(find "$APP_PATH/Contents/Frameworks" -maxdepth 1 -type f -name '*.dylib' -print0 | sort -z)
fi

if [ -d "$APP_PATH/Contents/MacOS" ]; then
  echo "🔏 Signing sidecar binaries..."
  for bin in "$APP_PATH/Contents/MacOS/"*; do
    [ -f "$bin" ] || continue
    if [ "$(basename "$bin")" != "$MAIN_EXEC_NAME" ]; then
      codesign --force --sign "$CERT_SHA1" --keychain "$KEYCHAIN_PATH" --timestamp=none "$bin"
    fi
  done
fi

echo "🔏 Signing app bundle: $APP_PATH"
codesign --force --sign "$CERT_SHA1" --keychain "$KEYCHAIN_PATH" --timestamp=none "$APP_PATH"

echo "🔍 Verifying app bundle signature (deep + strict)..."
codesign --verify --deep --strict --verbose=2 "$APP_PATH"

echo "📋 Signature details:"
codesign -dv --verbose=4 "$APP_PATH" 2>&1 | grep -E '^(Identifier|Authority|CDHash|Signature|Info\.plist|Sealed Resources|TeamIdentifier)' || true
echo "📋 Designated requirement:"
codesign -d -r - "$APP_PATH" 2>&1 || true

# Package signed .app into a clean UDZO .dmg with /Applications symlink and sign the .dmg
echo "💿 Packaging signed DMG: $DMG_PATH"
mkdir -p "$DMG_STAGE" "$(dirname "$DMG_PATH")"
cp -R "$APP_PATH" "$DMG_STAGE/$(basename "$APP_PATH")"
ln -s /Applications "$DMG_STAGE/Applications"

rm -f "$DMG_PATH"
hdiutil create \
  -volname "VideoExpert" \
  -srcfolder "$DMG_STAGE" \
  -ov \
  -format UDZO \
  "$DMG_PATH"

echo "🔏 Signing DMG..."
codesign --force --sign "$CERT_SHA1" --keychain "$KEYCHAIN_PATH" --timestamp=none "$DMG_PATH"
codesign --verify --verbose=2 "$DMG_PATH"

echo "✅ macOS signing & DMG packaging completed."
