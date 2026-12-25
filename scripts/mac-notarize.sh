#!/usr/bin/env bash
# Notarizes release files with Apple's notary service, with the App Store Connect API key from the
# release Environment. A .dmg is submitted as it is, then stapled, so it opens offline too. Other
# files (the shoji-darwin-* binaries) go up together in one zip; a bare binary can't be stapled, so
# Gatekeeper checks it online.
# Usage: APPLE_API_KEY=<path to the .p8> APPLE_API_KEY_ID=<id> APPLE_API_ISSUER=<uuid> \
#          scripts/mac-notarize.sh <file>...
set -euo pipefail
: "${APPLE_API_KEY:?the .p8 path}" "${APPLE_API_KEY_ID:?the key id}" "${APPLE_API_ISSUER:?the issuer id}"
(( $# )) || { echo "usage: scripts/mac-notarize.sh <file>..." >&2; exit 2; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
auth=(--key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER")

submit() {
  local out status id
  echo "--- notarizing $1"
  # notarytool exits non-zero on Invalid too; the status says what happened.
  out=$(xcrun notarytool submit "$1" "${auth[@]}" --wait --timeout 1h --output-format json) || true
  echo "$out"
  status=$(jq -r '.status // empty' <<<"$out" 2>/dev/null || true)
  id=$(jq -r '.id // empty' <<<"$out" 2>/dev/null || true)
  if [[ $status != Accepted ]]; then
    [[ -n $id ]] && xcrun notarytool log "$id" "${auth[@]}" || true
    echo "$1: notarization ${status:-failed}"
    exit 1
  fi
}

binaries=()
for f; do
  case "$f" in
    *.dmg)
      submit "$f"
      xcrun stapler staple "$f"
      xcrun stapler validate "$f"
      ;;
    *) binaries+=("$f") ;;
  esac
done
if (( ${#binaries[@]} )); then
  mkdir "$work/bin"
  cp "${binaries[@]}" "$work/bin/"
  ditto -c -k "$work/bin" "$work/binaries.zip"
  submit "$work/binaries.zip"
fi
