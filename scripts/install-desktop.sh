#!/usr/bin/env bash
# Add Shoji to this Linux desktop's app launcher: a shoji.desktop entry that runs the client from
# this checkout (`bun run start`: build, then run), and the icon in the user's hicolor theme.
# Rerun it after moving the checkout. `--remove` takes both away again.
# Where Ubuntu restricts user namespaces (24.04+), it also prints the AppArmor profile Electron's sandbox needs.
# With Shoji's .deb installed, this entry takes the place of the package's (same name), and says so.
# The release app that `install.sh` (laptop mode) puts in ~/.local/share/shoji/app writes this same
# file: this checkout's entry replaces it, install.sh leaves a checkout's entry alone, and both say so.
# Usage: scripts/install-desktop.sh [--remove]
set -euo pipefail
cd "$(dirname "$0")/.."
repo=$(pwd)

[[ "$(uname -s)" == Linux ]] || { echo "Linux only: on macOS, install Shoji.app from a release (or the flake)" >&2; exit 1; }

data="${XDG_DATA_HOME:-$HOME/.local/share}"
apps="$data/applications"
icons="$data/icons/hicolor"
sizes=(16 32 64 128 256 512)

if [[ "${1:-}" == --remove ]]; then
  rm -f "$apps/shoji.desktop" "$icons/scalable/apps/shoji.svg"
  for n in "${sizes[@]}"; do rm -f "$icons/${n}x${n}/apps/shoji.png"; done
  if [[ -x "$data/shoji/app/shoji-app" ]]; then
    echo "The Shoji release in $data/shoji/app (from install.sh) has no launcher entry now: run install.sh again to put it back."
  fi
else
  bun=$(command -v bun) || { echo "bun not found on PATH" >&2; exit 1; }
  # mise's shim, not the versioned path it resolves to, so a bun upgrade doesn't break the entry.
  [[ "$bun" == */mise/installs/* && -x "$data/mise/shims/bun" ]] && bun="$data/mise/shims/bun"
  for n in "${sizes[@]}"; do
    install -Dm644 "client/resources/icon-$n.png" "$icons/${n}x${n}/apps/shoji.png"
  done
  install -Dm644 client/resources/icon.svg "$icons/scalable/apps/shoji.svg"
  mkdir -p "$apps"
  # scripts/install.sh's laptop mode (the release's tarball) writes this same file: this one replaces it.
  if grep -q '^Exec=.*/shoji/app/shoji-app"' "$apps/shoji.desktop" 2>/dev/null; then
    echo "This replaces the launcher entry of the Shoji release in $data/shoji/app (from install.sh) until --remove."
  fi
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

# The .deb's launcher entry has the same name, /usr/share/applications/shoji.desktop: the one in
# ~/.local/share comes first, so the launcher shows one Shoji, this checkout's, until --remove.
packaged="${SHOJI_PACKAGED_DESKTOP:-/usr/share/applications/shoji.desktop}"
if [[ -f "$packaged" ]]; then
  if [[ "${1:-}" == --remove ]]; then
    echo "Shoji's package is installed: its launcher entry ($packaged) is the one shown again."
  else
    echo "Shoji's package is installed too: this checkout's entry hides its $packaged until --remove."
  fi
fi

command -v update-desktop-database >/dev/null && update-desktop-database -q "$apps" || true
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -qtf "$icons" || true

# Ubuntu 24.04+ denies user namespaces to programs without an AppArmor profile, and Electron's sandbox
# then aborts (setuid_sandbox_host.cc: chrome-sandbox "is not configured correctly"). The fix is a profile
# that grants this checkout's Electron `userns`, worktrees under the checkout included. Installing it
# needs root, so this only prints the commands. The overrides are for the tests.
userns="${SHOJI_USERNS_SYSCTL:-/proc/sys/kernel/apparmor_restrict_unprivileged_userns}"
profiles="${SHOJI_APPARMOR_DIR:-/etc/apparmor.d}"
profile="$profiles/shoji-electron"
electron=client/node_modules/electron/dist/electron
if [[ "${1:-}" == --remove ]]; then
  if [[ -f "$profile" ]]; then
    cat <<EOF

The AppArmor profile for Shoji's Electron is still installed. To remove it too, run:

sudo apparmor_parser -R $profile
sudo rm $profile
EOF
  fi
elif [[ "$(cat "$userns" 2>/dev/null)" == 1 ]]; then
  # The checkout the installed profile covers: its path, before the {,/**}/client/... suffix.
  covered=$(sed -n "s|^profile shoji-electron \"\(.*\){,/\*\*}/$electron\".*|\1|p" "$profile" 2>/dev/null || true)
  if [[ -z "$covered" || ( "$repo" != "$covered" && "$repo" != "$covered"/* ) ]]; then
    cat <<EOF

This system restricts user namespaces (kernel.apparmor_restrict_unprivileged_userns = 1), so
Electron's sandbox can't start and the client aborts. To allow it for this checkout's Electron
(and worktrees under it), run these once, and again after moving the checkout:

sudo tee $profile >/dev/null <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>

profile shoji-electron "$repo{,/**}/$electron" flags=(unconfined) {
  userns,
  include if exists <local/shoji-electron>
}
PROFILE
sudo apparmor_parser -r $profile
EOF
  fi
fi
