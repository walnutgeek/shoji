#!/usr/bin/env bash
# Checks the packages scripts/package-client.ts made in client/dist/: each one's app starts (its
# --smoke-test: a hidden sandboxed window, then the bundled `shoji build-id`), its version is the tag,
# and the bundled shoji is the tag's build and plans an install-local.
#   macOS: the .dmg (mounted) and the .zip; both signed, named Shoji, com.walnutgeek.shoji
#   Linux: the .deb, installed with sudo apt-get and run with the sandbox on (on Ubuntu 24.04+ that
#          takes the AppArmor profile its postinst loads); the .tar.gz, unpacked, run with
#          --no-sandbox (a tarball install gets no profile: that is the curl script's)
# Usage: scripts/smoke-package.sh <tag>      e.g. v0.1.0
set -euo pipefail
tag=$1
ver=${tag#v}
cd "$(dirname "$0")/.."
dist=client/dist
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Runs one app's --smoke-test and checks its report. Usage: check <executable> <sandbox: on|off> [args...]
check() {
  local exe=$1 sandbox=$2 out report shoji plan
  shift 2
  echo "--- $exe"
  out=$("$exe" --smoke-test "$@" 2>"$work/stderr") || { cat "$work/stderr"; echo "$exe didn't start"; exit 1; }
  report=$(grep '^{' <<<"$out" | tail -n 1)
  echo "$report"
  jq -e --arg tag "$tag" --arg ver "$ver" '.version == $ver and .buildId == $tag' <<<"$report" >/dev/null ||
    { echo "expected version $ver and a bundled shoji of build $tag"; exit 1; }
  if [[ $sandbox == on ]]; then
    jq -e '.sandboxOff == false' <<<"$report" >/dev/null || { echo "the sandbox is off"; exit 1; }
  fi
  # The bundled binary's install-local, as the setup screen will run it: a plan only, in an empty HOME.
  shoji=$(jq -r .shoji <<<"$report")
  mkdir -p "$work/home" && rm -rf "${work:?}/home/"*
  plan=$(HOME="$work/home" "$shoji" install-local --dry-run --json) || { echo "install-local --dry-run failed: $plan"; exit 1; }
  grep -q '"id": "hc"' <<<"$plan" || { echo "unexpected install-local plan: $plan"; exit 1; }
}

case "$(uname -s)" in
  Darwin)
    arch=$(uname -m); [[ $arch == x86_64 ]] && arch=x64
    plist() { plutil -extract "$2" raw "$1/Contents/Info.plist"; }
    app_ok() {
      local app=$1
      codesign --verify --deep --strict --verbose=2 "$app"
      [[ "$(plist "$app" CFBundleName)" == Shoji ]] || { echo "$app isn't named Shoji"; exit 1; }
      [[ "$(plist "$app" CFBundleIdentifier)" == com.walnutgeek.shoji ]] || { echo "$app has the wrong bundle id"; exit 1; }
      [[ "$(plist "$app" CFBundleShortVersionString)" == "$ver" ]] || { echo "$app isn't version $ver"; exit 1; }
      check "$app/Contents/MacOS/$(plist "$app" CFBundleExecutable)" on
    }
    mkdir "$work/dmg"
    hdiutil attach -nobrowse -readonly -mountpoint "$work/dmg" "$dist/Shoji-$ver-$arch.dmg" >/dev/null
    app_ok "$work/dmg/Shoji.app"
    hdiutil detach "$work/dmg" >/dev/null
    ditto -x -k "$dist/Shoji-$ver-$arch.zip" "$work/zip"
    app_ok "$work/zip/Shoji.app"
    ;;
  Linux)
    arch=$(uname -m); deb_arch=arm64
    [[ $arch == x86_64 ]] && { arch=x64; deb_arch=amd64; }
    [[ $arch == aarch64 ]] && arch=arm64
    # No display is needed: Ozone's headless platform, and no GPU.
    headless=(--ozone-platform=headless --disable-gpu)
    deb=$dist/shoji_${ver}_${deb_arch}.deb
    # Its dependencies (GTK and the like) from the archive: the arm runner image may lack some.
    sudo apt-get update -q
    sudo apt-get install -y "./$deb"
    ls -l /opt/Shoji/chrome-sandbox
    if [[ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" == 1 ]]; then
      echo "user namespaces restricted: the .deb's AppArmor profile has to be loaded"
      sudo grep -q 'userns' /etc/apparmor.d/shoji-app
    fi
    check /opt/Shoji/shoji-app on "${headless[@]}"
    test "$(readlink -f /usr/bin/shoji-app)" = /opt/Shoji/shoji-app
    grep -qx 'StartupWMClass=shoji' /usr/share/applications/shoji.desktop
    sudo apt-get remove -y shoji
    test ! -e /etc/apparmor.d/shoji-app
    mkdir "$work/tar"
    tar -xzf "$dist/shoji-$ver-linux-$arch.tar.gz" -C "$work/tar"
    check "$work/tar/shoji-$ver-linux-$arch/shoji-app" off --no-sandbox "${headless[@]}"
    ;;
  *) echo "macOS or Linux only" >&2; exit 1 ;;
esac
echo "packages ok: $tag"
