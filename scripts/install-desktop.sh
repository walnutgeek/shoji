#!/usr/bin/env bash
# Add Shoji to this Linux desktop's app launcher: a shoji.desktop entry that runs the client from
# this checkout (`bun run start`: build, then run), and the icon in the user's hicolor theme.
# Rerun it after moving the checkout. `--remove` takes both away again.
# Usage: scripts/install-desktop.sh [--remove]
set -euo pipefail
cd "$(dirname "$0")/.."
repo=$(pwd)

[[ "$(uname -s)" == Linux ]] || { echo "Linux only: on macOS the client waits for packaging" >&2; exit 1; }

data="${XDG_DATA_HOME:-$HOME/.local/share}"
apps="$data/applications"
icons="$data/icons/hicolor"
sizes=(16 32 64 128 256 512)

if [[ "${1:-}" == --remove ]]; then
  rm -f "$apps/shoji.desktop" "$icons/scalable/apps/shoji.svg"
  for n in "${sizes[@]}"; do rm -f "$icons/${n}x${n}/apps/shoji.png"; done
else
  bun=$(command -v bun) || { echo "bun not found on PATH" >&2; exit 1; }
  # mise's shim, not the versioned path it resolves to, so a bun upgrade doesn't break the entry.
  [[ "$bun" == */mise/installs/* && -x "$data/mise/shims/bun" ]] && bun="$data/mise/shims/bun"
  for n in "${sizes[@]}"; do
    install -Dm644 "client/resources/icon-$n.png" "$icons/${n}x${n}/apps/shoji.png"
  done
  install -Dm644 client/resources/icon.svg "$icons/scalable/apps/shoji.svg"
  mkdir -p "$apps"
  # StartupWMClass is the window's class (Wayland app id), from package.json's productName.
  cat > "$apps/shoji.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Shoji
Comment=Work alongside coding agents: humans talk, agents show
Exec="$bun" run start
Path=$repo/client
Icon=shoji
Terminal=false
Categories=Development;
StartupWMClass=shoji
EOF
  echo "installed $apps/shoji.desktop"
fi

command -v update-desktop-database >/dev/null && update-desktop-database -q "$apps" || true
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -qtf "$icons" || true
