#!/bin/sh
# Install herdr-core (hc) at exactly one version into ~/.local/bin (or $HC_INSTALL_DIR), beside shoji.
# Usage: scripts/install-hc.sh [version]   (default: HC_VERSION from mise.toml)
# The shoji binary embeds this file and `shoji install-local` runs it (src/install-local.ts), as
# `sh -s -- <version>` with the script on stdin; the home-manager module runs it through that too.
# Downloads the pinned release's archive, checks its SHA-256 against that release's manifest,
# and leaves an hc already at that version, or a newer one, alone. An existing older hc is swapped with
# `herdr-core update --from`, so its terminals keep running. HERDR_RELEASES_URL points elsewhere (tests).
set -eu

version=${1:-}
if [ -z "$version" ] && [ -f "$(dirname "$0")/../mise.toml" ]; then
  version=$(sed -n 's/^HC_VERSION = "\(.*\)"/\1/p' "$(dirname "$0")/../mise.toml")
fi
[ -n "$version" ] || { echo "usage: install-hc.sh <version>" >&2; exit 2; }
releases=${HERDR_RELEASES_URL:-https://releases.herdr.dev}
bin=${HC_INSTALL_DIR:-$HOME/.local/bin}
core=$bin/herdr-core

fail() { echo "hc: $*" >&2; exit 1; }
for tool in curl tar; do command -v "$tool" >/dev/null 2>&1 || fail "needs $tool"; done

have=
[ -x "$core" ] && have=$("$core" --version 2>/dev/null | sed 's/^hc //') || true
if [ "$have" = "$version" ]; then
  echo "hc $version already installed in $bin"; exit 0
fi
# hc's saved state only moves forward, so an hc newer than the pin is left alone (no downgrade):
# not a failure. src/install-local.ts plans the same, with this compare and these words (NEWER).
NEWER='hc %s is newer than the pin %s; left alone'
if [ -n "$have" ] && awk -v a="$have" -v b="$version" 'BEGIN { split(a, x, /[.-]/); split(b, y, /[.-]/)
  for (i = 1; i <= 3; i++) { if (x[i] + 0 != y[i] + 0) exit !(x[i] + 0 > y[i] + 0) }; exit 1 }'; then
  # shellcheck disable=SC2059 # the format is ours, above
  printf "$NEWER\n" "$have" "$version"; exit 0
fi

case "$(uname -s)/$(uname -m)" in
  Linux/x86_64 | Linux/amd64) target=linux-x86_64 ;;
  Linux/aarch64 | Linux/arm64) target=linux-aarch64 ;;
  Darwin/arm64 | Darwin/aarch64) target=macos-aarch64 ;;
  Darwin/x86_64) target=macos-x86_64 ;;
  *) fail "no hc build for $(uname -s)/$(uname -m)" ;;
esac
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
manifest="$releases/core/$version/manifest.json"
curl -fsSL "$manifest" -o "$tmp/manifest.json" || fail "cannot fetch $manifest"
# Flat enough to read without jq once whitespace is gone (as hc's own installer does).
entry=$(tr -d '\n ' < "$tmp/manifest.json" | sed -n "s/.*\"$target\":{\([^}]*\)}.*/\1/p")
url=$(printf '%s' "$entry" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
want=$(printf '%s' "$entry" | sed -n 's/.*"sha256":"\([^"]*\)".*/\1/p')
[ -n "$url" ] && [ -n "$want" ] || fail "no $target build in $manifest"
curl -fsSL "$url" -o "$tmp/hc.tar.gz" || fail "download failed: $url"
[ "$(sha256 "$tmp/hc.tar.gz")" = "$want" ] || fail "checksum mismatch for $url"
mkdir "$tmp/x"
tar -xzf "$tmp/hc.tar.gz" -C "$tmp/x"
new=$tmp/x/herdr-core
# macOS releases ship a signed Herdr Core.app; hc installs it as a bundle when it lives under HOME.
app="$tmp/x/Herdr Core.app"
bundle=0
if [ -x "$app/Contents/MacOS/herdr-core" ] && [ "$(id -u)" != 0 ]; then
  case "$bin" in "$HOME"/*) bundle=1 ;; esac
fi
if [ "$bundle" = 1 ]; then
  new="$app/Contents/MacOS/herdr-core"
  if [ "$releases" = https://releases.herdr.dev ]; then
    /usr/bin/codesign --verify --strict -R '=identifier "dev.herdr.core" and anchor apple generic and certificate leaf[subject.OU] = "2W9652Q7QR"' "$app" \
      || fail "Herdr Core.app is not signed by Herdr"
  fi
fi
[ "$("$new" --version 2>/dev/null)" = "hc $version" ] || fail "the downloaded hc does not run here or is not $version"

mkdir -p "$bin"
if [ "$bundle" = 1 ]; then
  # As hc's own installer does it; a fresh install must not start a core.
  "$new" --hc-install-bundle "$new" "$core" || fail "installing Herdr Core.app failed"
  if [ -n "$have" ]; then "$core" server restart >/dev/null || fail "restarting the core failed"; fi
  echo "hc $version installed in $bin (Herdr Core.app)"
elif [ -n "$have" ]; then
  # The planned swap: the core restarts, its terminals keep running.
  "$core" update --from "$new" >/dev/null || fail "updating $core to $version failed (see above)"
  echo "hc updated to $version in $bin"
else
  cp "$new" "$core.new" && chmod 755 "$core.new" && mv -f "$core.new" "$core"
  echo "hc $version installed in $bin"
fi
# Some systems ship an unrelated `hc`; then only herdr-core is ours.
command -v hc >/dev/null 2>&1 || [ -e "$bin/hc" ] || ln -s herdr-core "$bin/hc"
