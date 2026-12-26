#!/usr/bin/env bash
# Generates a long-lived (10-year) self-signed code-signing PKCS#12 (.p12) certificate
# compatible with BOTH macOS (`security import` / `codesign`) and Windows (`signtool.exe`).
#
# Usage:
#   bash scripts/generate-self-signed-cert.sh [common-name]
#
# Output is written to `.secrets-local/` (gitignored).

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="$ROOT_DIR/.secrets-local"
CN="${1:-VideoExpert Self-Signed}"
ORG="${SIGNING_ORG:-VideoExpert}"
DAYS="${SIGNING_DAYS:-3650}"

mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"

CERT_PASSWORD="${SIGNING_CERT_PASSWORD:-}"
if [ -z "$CERT_PASSWORD" ]; then
  CERT_PASSWORD="$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-24)"
  GENERATED_PASS=1
else
  GENERATED_PASS=0
fi

CONF_FILE="$OUT_DIR/openssl-codesign.cnf"
KEY_FILE="$OUT_DIR/video-expert-signing.key.pem"
CRT_FILE="$OUT_DIR/video-expert-signing.cer"
P12_FILE="$OUT_DIR/video-expert-signing.p12"
B64_FILE="$OUT_DIR/video-expert-signing.p12.base64.txt"

if [ -f "$P12_FILE" ] && [ "${FORCE:-0}" != "1" ]; then
  echo "Error: Certificate already exists at $P12_FILE" >&2
  echo "To avoid accidentally replacing your fixed signing identity, aborting." >&2
  echo "Back up or remove the existing file first, or run with FORCE=1 to overwrite." >&2
  exit 1
fi

trap 'rm -f "$CONF_FILE" "$KEY_FILE"' EXIT

cat > "$CONF_FILE" <<EOF
[req]
distinguished_name = req_dn
x509_extensions = v3_codesign
prompt = no

[req_dn]
CN = ${CN}
O = ${ORG}

[v3_codesign]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
EOF

echo "Generating 4096-bit RSA self-signed code-signing certificate (${DAYS} days)..."
openssl req -x509 -newkey rsa:4096 -sha256 -days "$DAYS" -nodes \
  -keyout "$KEY_FILE" \
  -out "$CRT_FILE" \
  -config "$CONF_FILE"

# OpenSSL 3.x defaults to AES-256-CBC/PBES2 for PKCS#12 which older macOS `security import`
# rejects unless `-legacy` is passed. LibreSSL does not support `-legacy` and already uses
# a macOS/Windows-compatible PBE cipher.
P12_EXTRA_ARGS=()
if openssl version 2>/dev/null | grep -qiE '^OpenSSL 3\.'; then
  P12_EXTRA_ARGS+=("-legacy")
fi

openssl pkcs12 -export \
  ${P12_EXTRA_ARGS[@]+"${P12_EXTRA_ARGS[@]}"} \
  -name "$CN" \
  -out "$P12_FILE" \
  -inkey "$KEY_FILE" \
  -in "$CRT_FILE" \
  -passout "pass:${CERT_PASSWORD}"

chmod 600 "$P12_FILE"

# Single-line base64 output (works on both macOS and GNU base64)
base64 < "$P12_FILE" | tr -d '\r\n' > "$B64_FILE"
chmod 600 "$B64_FILE"

SHA1_FP="$(openssl x509 -in "$CRT_FILE" -noout -fingerprint -sha1 | cut -d= -f2)"
SHA256_FP="$(openssl x509 -in "$CRT_FILE" -noout -fingerprint -sha256 | cut -d= -f2)"
DATES="$(openssl x509 -in "$CRT_FILE" -noout -dates)"

echo ""
echo "======================================================================"
echo "✅ Self-signed code-signing certificate generated!"
echo "======================================================================"
echo "Common Name : $CN"
echo "SHA-1       : $SHA1_FP"
echo "SHA-256     : $SHA256_FP"
echo "$DATES"
echo ""
echo "Files created (gitignored under .secrets-local/):"
echo "  - PKCS#12 bundle (keep secret & back up): $P12_FILE"
echo "  - Base64 for GitHub Secret              : $B64_FILE"
echo "  - Public certificate (.cer)             : $CRT_FILE"
echo ""
echo "Next steps — add 2 Repository Secrets in GitHub:"
echo "  Settings -> Secrets and variables -> Actions -> New repository secret"
echo ""
echo "  1) SIGNING_CERT_BASE64"
echo "     Copy the entire contents of: $B64_FILE"
echo ""
echo "  2) SIGNING_CERT_PASSWORD"
if [ "$GENERATED_PASS" -eq 1 ]; then
  echo "     Value (auto-generated): $CERT_PASSWORD"
else
  echo "     Value: <the SIGNING_CERT_PASSWORD you provided>"
fi
echo ""
echo "⚠️  IMPORTANT: Back up the .p12 file and password safely in a password"
echo "    manager. NEVER commit files in .secrets-local/ to Git."
echo "======================================================================"
