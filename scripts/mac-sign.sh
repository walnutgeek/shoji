#!/usr/bin/env bash
# Signs macOS binaries with the Developer ID certificate: hardened runtime, a secure timestamp and
# scripts/shoji.entitlements.plist. The release's sign job runs it on shoji-darwin-*; the app then
# bundles those same bytes (electron-builder.yml's signIgnore leaves them as they are).
# The certificate comes from the release Environment (scripts/mac-signing-wizard.sh made it) and goes
# into a throwaway keychain, deleted on exit.
# Usage: CSC_LINK=<base64 .p12> CSC_KEY_PASSWORD=<its password> scripts/mac-sign.sh <binary>...
set -euo pipefail
: "${CSC_LINK:?the base64 .p12}" "${CSC_KEY_PASSWORD:?the .p12 password}"
(( $# )) || { echo "usage: scripts/mac-sign.sh <binary>..." >&2; exit 2; }
entitlements="$(cd "$(dirname "$0")" && pwd)/shoji.entitlements.plist"
work=$(mktemp -d)
kc="$work/sign.keychain-db"
pw=$(openssl rand -base64 24)
old=()
while read -r k; do old+=("$k"); done < <(security list-keychains -d user | tr -d '"' | sed 's/^ *//')
cleanup() {
  security list-keychains -d user -s "${old[@]}" || true
  security delete-keychain "$kc" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

security create-keychain -p "$pw" "$kc"
security set-keychain-settings -lut 3600 "$kc"
security unlock-keychain -p "$pw" "$kc"
base64 --decode <<<"$CSC_LINK" > "$work/cert.p12"
security import "$work/cert.p12" -k "$kc" -P "$CSC_KEY_PASSWORD" -T /usr/bin/codesign >/dev/null
rm "$work/cert.p12"
security set-key-partition-list -S apple-tool:,apple: -s -k "$pw" "$kc" >/dev/null
security list-keychains -d user -s "$kc" "${old[@]}"
identity=$(security find-identity -v -p codesigning "$kc" | awk '/"Developer ID Application: / { print $2; exit }')
[[ -n $identity ]] || { echo "no Developer ID Application identity in the .p12"; exit 1; }

for f; do
  codesign --force --sign "$identity" --keychain "$kc" --options runtime --timestamp \
    --entitlements "$entitlements" "$f"
  codesign --verify --strict --verbose=2 "$f"
  info=$(codesign -dvv "$f" 2>&1)
  grep -q '^Authority=Developer ID Application: ' <<<"$info" || { echo "$f: not signed by a Developer ID"; exit 1; }
  grep -q 'flags=.*runtime' <<<"$info" || { echo "$f: no hardened runtime"; exit 1; }
  grep -q '^Timestamp=' <<<"$info" || { echo "$f: no secure timestamp"; exit 1; }
  codesign -d --entitlements - "$f" 2>/dev/null | grep -q 'com.apple.security.cs.allow-jit' ||
    { echo "$f: no allow-jit entitlement"; exit 1; }
  echo "signed $f"
done
