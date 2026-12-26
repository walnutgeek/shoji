#!/bin/sh
# Installs Shoji from a GitHub release, or the shoji CLI from this checkout. POSIX sh (dash, macOS
# /bin/sh, bash), so it works piped into `sh`. Three modes:
#
# - No box named: laptop mode. Installs the app for this OS and arch from the latest release (or
#   --version): on macOS the .zip's Shoji.app into /Applications (~/Applications when that isn't
#   writable); on Linux the .tar.gz into ~/.local/share/shoji/app, with ~/.local/bin/shoji-app, a
#   shoji.desktop entry and the icon, except where user namespaces are restricted and apt is there
#   (Ubuntu 24.04+): there the .deb, with sudo (app_deb). It doesn't set up the CLI: the app's setup
#   screen runs its bundled `shoji install-local`.
# - --cli-only: this machine as a box. Downloads the release's `shoji-<target>` and runs its
#   `shoji install-local` (src/install-local.ts): the binary to ~/.local/bin (plus `show`), the kit
#   skill, claude's status hooks, pi's status extension and the pinned hc.
# - <ssh-host|local>: the same on that box, with the binary built from this checkout (needs bun),
#   or with --release downloaded. Over ssh the binary goes to a temp dir there first.
#
# Whatever is downloaded is checked against the release's SHA256SUMS first: a mismatch installs
# nothing. A rerun with the same release changes nothing. SHOJI_RELEASES_URL points elsewhere (tests).
# Everything is inside main, which runs on the last line: piped into sh, the script is all read first.
set -eu

usage() {
  cat <<'EOF'
usage: install.sh [--version vX.Y.Z]                      the app, on this laptop
       install.sh --cli-only [--version vX.Y.Z]           the shoji CLI, on this box
       install.sh <ssh-host|local> [--release [vX.Y.Z]]   the shoji CLI, on that box

  (no box)             install the Shoji app for this OS and arch from a GitHub release; open it
                       to finish setting up
  --cli-only           set this machine up as a box from a release: no app, no bun
  <ssh-host|local>     set that box up with a shoji built from this checkout (needs bun)
  --release [vX.Y.Z]   with a box: download the release instead of building
  --version vX.Y.Z     that release instead of the latest (the latest skips prereleases)
  -h, --help           show this help

  Running it again with the same release changes nothing.
  Without a checkout:
    curl -fsSL https://raw.githubusercontent.com/walnutgeek/shoji/main/scripts/install.sh | sh
    curl -fsSL https://raw.githubusercontent.com/walnutgeek/shoji/main/scripts/install.sh | sh -s -- --cli-only
EOF
}

fail() { echo "install: $*" >&2; exit 1; }

# One definition for here and, through `run`, for the box.
# shellcheck disable=SC2016 # expanded where it runs
sha256_def='sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d" " -f1; }'
eval "$sha256_def"

# The release tag: --version's, else the latest's. releases/latest redirects to the newest
# release's tag page (prereleases are never "latest").
resolve_version() {
  command -v curl >/dev/null || fail "needs curl"
  [ -z "$version" ] || return 0
  latest=$(curl -fsSL -o /dev/null -w '%{url_effective}' "$releases/latest") || fail "cannot reach $releases/latest"
  version=${latest##*/}
  case "$version" in
    v*) ;;
    *) fail "no release at $releases/latest: only prereleases so far, which latest skips. Name one from $releases with --version vX.Y.Z (curl … | sh -s -- --version vX.Y.Z)" ;;
  esac
}

# Downloads one asset of $version into $tmp and checks it against SHA256SUMS. Sets $want to its sum.
fetch() {
  [ -f "$tmp/SHA256SUMS" ] || curl -fsSL "$releases/download/$version/SHA256SUMS" -o "$tmp/SHA256SUMS" ||
    fail "no release $version at $releases"
  want=$(awk -v f="$1" '$2 == f || $2 == "*" f { print $1 }' "$tmp/SHA256SUMS")
  [ -n "$want" ] || fail "no $1 in $version's SHA256SUMS"
  if [ -t 2 ]; then
    echo "downloading $1"
    curl -fL --progress-bar "$releases/download/$version/$1" -o "$tmp/$1" || fail "no $1 in release $version"
  else
    curl -fsSL "$releases/download/$version/$1" -o "$tmp/$1" || fail "no $1 in release $version"
  fi
  [ "$(sha256 "$tmp/$1")" = "$want" ] || fail "checksum mismatch for $1 in $version; nothing installed"
}

# The build id of an installed app's bundled shoji (its release tag), or nothing.
build_of() { if [ -x "$1" ]; then "$1" build-id 2>/dev/null </dev/null || true; fi; }

# Writes file $1 from file $2 unless it already has that content. Sets $changed when it writes.
put() {
  if ! cmp -s "$2" "$1"; then
    mkdir -p "$(dirname "$1")"
    cp "$2" "$1.new" && mv -f "$1.new" "$1"
    changed=1
    echo "installed $1"
  fi
}

# Records how the app at $1 was installed, for its update notice: .install.json in the client's
# config dir (~/.config/shoji; $XDG_CONFIG_HOME/shoji or $SHOJI_CONFIG_DIR when set, as the client
# finds it: client/src/main/client-state.ts's configDir), outside the app (a file inside Shoji.app
# would break its signature). Written only after an install, and like `put`, only when it changes.
marker() {
  esc=$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g')
  printf '{"schema":1,"method":"curl","path":"%s","version":"%s"}\n' "$esc" "$version" >"$tmp/install.json"
  put "${SHOJI_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/shoji}/.install.json" "$tmp/install.json"
}

# Puts the unpacked app $1 at $2, beside it first, then by rename: a failure leaves the old one.
swap_in() {
  if [ -e "$2" ]; then
    mv "$2" "$stage/old" || fail "cannot replace $2"
  fi
  mv "$1" "$2" || { [ ! -e "$stage/old" ] || mv "$stage/old" "$2"; fail "cannot move the new app to $2"; }
  rm -rf "$stage"
  changed=1
}

# The icon, as in client/resources/icon.svg (test/install-release.test.ts checks they match): the
# tarball has no icon files of its own.
icon_svg() {
  cat <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect width="100" height="100" rx="22" fill="#1c222c"/>
  <rect x="15" y="20" width="29" height="60" rx="5" fill="#3b4558"/>
  <path d="M22 40l8 7-8 7" fill="none" stroke="#efe8d6" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M31 60h7" stroke="#efe8d6" stroke-width="4.5" stroke-linecap="round"/>
  <rect x="48" y="20" width="6" height="60" rx="3" fill="#3b4558"/>
  <rect x="58" y="20" width="27" height="60" rx="5" fill="#efe8d6"/>
  <rect x="63" y="42" width="17" height="16" rx="3" fill="#f2b544"/>
</svg>
EOF
}

app_linux() {
  case "$arch" in x86_64) a=x64 deb=amd64 ;; aarch64 | arm64) a=arm64 deb=arm64 ;; *) fail "unsupported platform: $os/$arch" ;; esac
  ver=${version#v}
  data=${XDG_DATA_HOME:-$HOME/.local/share}
  # Inside ~/.local/share/shoji, which also holds the gateway's state: the app is only app/.
  dest=$data/shoji/app
  apps=$data/applications
  entry=$apps/shoji.desktop
  launcher=$HOME/.local/bin/shoji-app
  changed=''

  # Ubuntu 24.04+ denies user namespaces to programs without an AppArmor profile, and Electron's
  # sandbox then aborts. The .deb loads a profile for /opt/Shoji/shoji-app; a tarball gets none.
  # So where apt is, the .deb (with sudo), unless a profile already lets this tarball start.
  # Elsewhere the tarball, with what to do printed. The overrides are for the tests.
  userns=${SHOJI_USERNS_SYSCTL:-/proc/sys/kernel/apparmor_restrict_unprivileged_userns}
  profile=${SHOJI_APPARMOR_DIR:-/etc/apparmor.d}/shoji-tarball
  apt=${SHOJI_APT_GET:-apt-get}
  if [ -d "$dest" ]; then exe=$(cd "$dest" && pwd -P)/shoji-app; else exe=$dest/shoji-app; fi
  restricted=''
  if [ "$(cat "$userns" 2>/dev/null || true)" = 1 ] && ! grep -qF "\"$exe\"" "$profile" 2>/dev/null; then restricted=1; fi
  if [ -n "$restricted" ] && command -v "$apt" >/dev/null; then
    app_deb
    return
  fi

  if [ "$(build_of "$dest/resources/bin/shoji")" = "$version" ]; then
    echo "Shoji $version is installed already in $dest"
  else
    command -v tar >/dev/null || fail "needs tar"
    asset=shoji-$ver-linux-$a.tar.gz
    fetch "$asset"
    mkdir -p "$data/shoji"
    stage=$(mktemp -d "$data/shoji/.app-new.XXXXXX")
    tar -xzf "$tmp/$asset" -C "$stage" || { rm -rf "$stage"; fail "cannot unpack $asset"; }
    [ -x "$stage/shoji-$ver-linux-$a/shoji-app" ] || { rm -rf "$stage"; fail "$asset has no shoji-$ver-linux-$a/shoji-app"; }
    swap_in "$stage/shoji-$ver-linux-$a" "$dest"
    echo "installed Shoji $version in $dest"
  fi

  if [ "$(readlink "$launcher" 2>/dev/null || true)" != "$dest/shoji-app" ]; then
    mkdir -p "$(dirname "$launcher")"
    ln -sfn "$dest/shoji-app" "$launcher"
    changed=1
    echo "installed $launcher"
  fi

  marker "$dest"
  icon_svg >"$tmp/shoji.svg"
  put "$data/icons/hicolor/scalable/apps/shoji.svg" "$tmp/shoji.svg"

  # The same name as the .deb's entry and scripts/install-desktop.sh's (a checkout's): the window's
  # class, StartupWMClass=shoji, is shoji either way. A checkout's entry, when there, stays: a
  # developer put it there on purpose, as it also hides the .deb's. install-desktop.sh --remove
  # and a rerun of this one bring this entry back.
  cat >"$tmp/shoji.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Shoji
Comment=Work alongside coding agents: humans talk, agents show
Exec="$dest/shoji-app"
Icon=shoji
Terminal=false
Categories=Development;
StartupWMClass=shoji
EOF
  if [ -f "$entry" ] && grep -q '^Path=.*/client$' "$entry"; then
    echo "A checkout's launcher entry ($entry, from scripts/install-desktop.sh) is in place: it stays,"
    echo "so the launcher runs the checkout. To use this install instead: scripts/install-desktop.sh --remove, then run this again."
  else
    put "$entry" "$tmp/shoji.desktop"
    packaged=${SHOJI_PACKAGED_DESKTOP:-/usr/share/applications/shoji.desktop}
    [ ! -f "$packaged" ] || echo "Shoji's .deb is installed too: this entry hides its $packaged."
  fi
  if [ -n "$changed" ]; then
    if command -v update-desktop-database >/dev/null; then update-desktop-database -q "$apps" || true; fi
    if command -v gtk-update-icon-cache >/dev/null; then gtk-update-icon-cache -qtf "$data/icons/hicolor" || true; fi
  else
    echo "nothing changed"
  fi

  # Restricted with no apt: both ways need root, so this only prints them.
  exe=$(cd "$dest" && pwd -P)/shoji-app
  if [ -n "$restricted" ]; then
    cat <<EOF

This system restricts user namespaces (kernel.apparmor_restrict_unprivileged_userns = 1), so the
app's sandbox can't start from this install and it aborts. Either install the .deb instead, which
sets that up for itself:

curl -fLO $releases/download/$version/shoji_${ver}_$deb.deb
sudo apt install ./shoji_${ver}_$deb.deb

or allow it for this install, once:

sudo tee $profile >/dev/null <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>

profile shoji-tarball "$exe" flags=(unconfined) {
  userns,
  include if exists <local/shoji-tarball>
}
PROFILE
sudo apparmor_parser -r $profile
EOF
  fi
  echo
  echo "Open Shoji to finish setting up: from your app launcher, or run $launcher"
}

# The .deb, for a system that restricts user namespaces (app_linux): downloaded and checked, then
# `sudo apt-get install`. sudo asks on the terminal; stdin stays out of it, since piped into sh it
# is the rest of this script. If sudo or apt-get fails, nothing is installed and the two commands
# are printed to run by hand. Then a tarball install, which can't start here, is removed: its
# launcher entry would hide the .deb's. SHOJI_DEB_DIR and SHOJI_SUDO are for the tests.
app_deb() {
  opt=${SHOJI_DEB_DIR:-/opt/Shoji}
  asset=shoji_${ver}_$deb.deb
  changed=''
  if [ "$(build_of "$opt/resources/bin/shoji")" = "$version" ]; then
    echo "Shoji $version is installed already in $opt"
  else
    echo "This system restricts user namespaces (kernel.apparmor_restrict_unprivileged_userns = 1),"
    echo "so a tarball's sandbox can't start: installing the .deb, which sets that up, with sudo."
    fetch "$asset"
    # apt-get reads the file as its _apt user.
    chmod 755 "$tmp" && chmod 644 "$tmp/$asset"
    if [ "$(id -u)" = 0 ]; then root=''; else root=${SHOJI_SUDO:-sudo}; fi
    if [ -n "$root" ] && ! command -v "$root" >/dev/null; then root_failed "there is no sudo"; fi
    $root "$apt" install -y "$tmp/$asset" </dev/null || root_failed "sudo apt-get install failed"
    [ "$(build_of "$opt/resources/bin/shoji")" = "$version" ] || root_failed "apt-get didn't put Shoji $version in $opt"
    changed=1
    echo "installed Shoji $version from the .deb in $opt"
  fi

  if [ -d "$dest" ]; then rm -rf "$dest" && echo "removed $dest"; fi
  if [ "$(readlink "$launcher" 2>/dev/null || true)" = "$dest/shoji-app" ]; then rm -f "$launcher" && echo "removed $launcher"; fi
  if [ -f "$entry" ] && grep -qxF "Exec=\"$dest/shoji-app\"" "$entry"; then rm -f "$entry" && changed=1 && echo "removed $entry"; fi
  icon=$data/icons/hicolor/scalable/apps/shoji.svg
  icon_svg >"$tmp/shoji.svg"
  if cmp -s "$icon" "$tmp/shoji.svg"; then rm -f "$icon" && changed=1 && echo "removed $icon"; fi
  if [ -n "$changed" ] && command -v update-desktop-database >/dev/null && [ -d "$apps" ]; then update-desktop-database -q "$apps" || true; fi

  marker "$opt"
  [ -n "$changed" ] || echo "nothing changed"
  echo
  echo "Open Shoji to finish setting up: from your app launcher, or run shoji-app"
}

# The .deb couldn't be installed ($1 says why): nothing was, so the commands to run by hand.
root_failed() {
  cat >&2 <<EOF

To install it by hand:

curl -fLO $releases/download/$version/$asset
sudo apt install ./$asset

EOF
  fail "the .deb isn't installed: $1"
}

app_mac() {
  case "$arch" in x86_64) a=x64 ;; arm64) a=arm64 ;; *) fail "unsupported platform: $os/$arch" ;; esac
  ver=${version#v}
  system=${SHOJI_SYSTEM_APPLICATIONS:-/Applications}
  # Where Shoji.app is already, else /Applications, else (not writable) ~/Applications.
  if [ -d "$HOME/Applications/Shoji.app" ] && [ ! -d "$system/Shoji.app" ]; then dir=$HOME/Applications
  elif [ -d "$system/Shoji.app" ] || [ -w "$system" ]; then dir=$system
  else dir=$HOME/Applications
  fi
  app=$dir/Shoji.app
  changed=''

  if [ "$(build_of "$app/Contents/Resources/bin/shoji")" = "$version" ]; then
    echo "Shoji $version is installed already in $app"
  else
    asset=Shoji-$ver-$a.zip
    fetch "$asset"
    mkdir -p "$dir"
    stage=$(mktemp -d "$dir/.Shoji-new.XXXXXX") || fail "cannot write to $dir"
    # ditto keeps the bundle's symlinks and signature intact; unzip where there's no ditto (tests).
    if command -v ditto >/dev/null; then ditto -x -k "$tmp/$asset" "$stage"; else unzip -q "$tmp/$asset" -d "$stage"; fi ||
      { rm -rf "$stage"; fail "cannot unpack $asset"; }
    [ -d "$stage/Shoji.app/Contents" ] || { rm -rf "$stage"; fail "$asset has no Shoji.app"; }
    swap_in "$stage/Shoji.app" "$app"
    echo "installed Shoji $version in $app"
  fi
  marker "$app"
  [ -n "$changed" ] || echo "nothing changed"
  echo
  echo "Open Shoji to finish setting up: open \"$app\" (or find Shoji in Launchpad or Spotlight)"
}

# The CLI on a box: a binary (built here, or the release's), then its install-local there.
cli() {
  # ssh -n: piped into sh, the rest of this script may be stdin, which ssh would otherwise read.
  run() { if [ "$host" = local ]; then sh -c "$1" </dev/null; else ssh -n "$host" "$1"; fi; }
  # How messages name the box.
  if [ "$host" = local ]; then where='this box (local)'; else where="box $host"; fi

  u=$(run 'uname -sm')
  os=${u% *} arch=${u#* }
  case "$os/$arch" in
    Linux/x86_64) target=linux-x64 ;;
    Linux/aarch64 | Linux/arm64) target=linux-arm64 ;;
    Darwin/arm64) target=darwin-arm64 ;;
    Darwin/x86_64) target=darwin-x64 ;;
    *) fail "unsupported platform: $os/$arch" ;;
  esac

  if [ -n "$release" ]; then
    resolve_version
    fetch "shoji-$target"
    bin="$tmp/shoji-$target"
  else
    cd "$(dirname "$0")/.."
    [ -f mise.toml ] || fail "building needs a checkout; without one, use --cli-only (or <box> --release)"
    bin="$PWD/dist/shoji-$target"
    need=$(sed -n 's/^bun = "\(.*\)"/\1/p' mise.toml)
    have=$(bun --version)
    if [ "$(printf '%s\n' "$need" "$have" | sort -V | head -1)" != "$need" ]; then
      fail "bun $have is older than $need (mise.toml); upgrade bun or use mise"
    fi
    # Always rebuild: a leftover dist binary would silently install stale code. Each build has a new
    # id, so install-local always replaces the installed binary with it.
    bun install --frozen-lockfile
    bun run scripts/build.ts "$target"
  fi
  chmod +x "$bin"

  # Apple Silicon kills unsigned binaries; an ad-hoc signature is enough for local use. Release
  # binaries are signed by the release workflow, and re-signing would change the checked bytes.
  sign=''
  if [ "$os" = Darwin ] && [ -z "$release" ]; then sign=1; fi

  if [ "$host" = local ]; then
    if [ -n "$sign" ]; then codesign --force --sign - "$bin"; fi
    "$bin" install-local </dev/null
  else
    installed=''
    if [ -n "$release" ]; then
      # shellcheck disable=SC2016 # expanded on the box
      installed=$(run "$sha256_def"'; f=~/.local/bin/shoji; [ -f "$f" ] || exit 0; sha256 "$f"')
    fi
    if [ -n "$installed" ] && [ "$installed" = "$want" ]; then
      # That release is in place already: no need to upload it again; it checks the rest.
      # shellcheck disable=SC2088 # expanded on the box
      run '~/.local/bin/shoji install-local'
    else
      dir=$(run 'mktemp -d')
      case "$dir" in /*) ;; *) fail "mktemp -d on $where gave '$dir'" ;; esac
      scp -q "$bin" "$host:$dir/shoji" </dev/null
      run "chmod +x $dir/shoji && ${sign:+codesign --force --sign - $dir/shoji && }$dir/shoji install-local; s=\$?; rm -rf $dir; exit \$s"
    fi
  fi
  echo "install: shoji ${version:+$version }($target) on $where"
}

main() {
  host='' release='' version='' cli_only='' want=''
  while [ $# -gt 0 ]; do
    case "$1" in
      -h | --help) usage; exit 0 ;;
      --cli-only) cli_only=1 ;;
      --release)
        release=1
        case "${2:-}" in v[0-9]*) version=$2; shift ;; esac ;;
      --version)
        case "${2:-}" in v[0-9]*) version=$2; shift ;; *) fail "--version takes a tag, like v0.1.0" ;; esac ;;
      -*) usage >&2; exit 2 ;;
      *) if [ -z "$host" ]; then host=$1; else usage >&2; exit 2; fi ;;
    esac
    shift
  done
  if [ -n "$cli_only" ]; then
    [ -z "$host" ] || fail "--cli-only sets up this machine; for an ssh box run: install.sh $host --release"
    host=local release=1
  fi
  # A box and a --version: that release, as with --release.
  if [ -n "$host" ] && [ -n "$version" ]; then release=1; fi

  releases=${SHOJI_RELEASES_URL:-https://github.com/walnutgeek/shoji/releases}
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 130' INT TERM

  if [ -n "$host" ]; then cli; return; fi

  # Laptop mode: the app.
  os=$(uname -s) arch=$(uname -m)
  # A shell under Rosetta says x86_64 on Apple Silicon; the app should be arm64 there.
  if [ "$os/$arch" = Darwin/x86_64 ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then arch=arm64; fi
  resolve_version
  case "$os" in
    Linux) app_linux ;;
    Darwin) app_mac ;;
    *) fail "unsupported platform: $os/$arch; the app is for macOS and Linux" ;;
  esac
}

main "$@"
