#!/usr/bin/env bash
# Checks the packages scripts/package-client.ts made in client/dist/: each one's app starts (its
# --smoke-test: a hidden sandboxed window, then the bundled `shoji build-id`), its version is the tag,
# and the bundled shoji is the tag's build and plans an install-local (scripts/smoke.sh's check).
#   macOS: the .dmg (mounted) and the .zip; both signed, named Shoji, com.walnutgeek.shoji, and the
#          renderer sandboxed
#   Linux: the .deb, installed with sudo apt-get and run with the sandbox on, the renderer really in
#          it; with user namespaces restricted, as Ubuntu 24.04+ does by default (forced here), that
#          takes the AppArmor profile its postinst loads. The .tar.gz, unpacked, run with
#          --no-sandbox (a tarball install gets no profile: that is the curl script's)
#   With SHOJI_EXPECT_NOTARIZED=1 (the release), also on macOS: Gatekeeper accepts the app and the
#          .dmg as notarized Developer ID, both have their ticket stapled, and the bundled shoji is
#          signed by the Developer ID with the hardened runtime and allow-jit (scripts/mac-sign.sh)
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
  local exe=$1 sandbox=$2 out report
  shift 2
  echo "--- $exe"
  out=$("$exe" --smoke-test "$@" 2>"$work/stderr") || { cat "$work/stderr"; echo "$exe didn't start"; exit 1; }
  report=$(grep '^{' <<<"$out" | tail -n 1)
  echo "$report"
  jq -e --arg tag "$tag" --arg ver "$ver" '.version == $ver and .buildId == $tag' <<<"$report" >/dev/null ||
    { echo "expected version $ver and a bundled shoji of build $tag"; exit 1; }
  if [[ $sandbox == on ]]; then
    # Not only no --no-sandbox: the window's renderer is in the OS sandbox (smoke.ts says how it tells).
    jq -e '.sandboxOff == false and .rendererSandboxed == true' <<<"$report" >/dev/null ||
      { echo "the renderer isn't sandboxed"; exit 1; }
  fi
  # The bundled binary's install-local, as the setup screen will run it: smoke.sh's own check.
  scripts/smoke.sh "$(jq -r .shoji <<<"$report")" --install-local-only
}

case "$(uname -s)" in
  Darwin)
    arch=$(uname -m); [[ $arch == x86_64 ]] && arch=x64
    mac_ver=${ver%%-*}
    plist() { plutil -extract "$2" raw "$1/Contents/Info.plist"; }
    app_ok() {
      local app=$1
      codesign --verify --deep --strict --verbose=2 "$app"
      [[ "$(plist "$app" CFBundleName)" == Shoji ]] || { echo "$app isn't named Shoji"; exit 1; }
      [[ "$(plist "$app" CFBundleIdentifier)" == com.walnutgeek.shoji ]] || { echo "$app has the wrong bundle id"; exit 1; }
      # Both numeric, as Apple requires: 0.1.0 for v0.1.0-rc1 (package-client.ts's macBundleVersion).
      [[ "$(plist "$app" CFBundleShortVersionString)" == "$mac_ver" && "$(plist "$app" CFBundleVersion)" == "$mac_ver" ]] ||
        { echo "$app's Info.plist versions aren't $mac_ver"; exit 1; }
      [[ ${SHOJI_EXPECT_NOTARIZED:-} == 1 ]] && notarized_ok "$app"
      check "$app/Contents/MacOS/$(plist "$app" CFBundleExecutable)" on
    }
    notarized_ok() {
      local app=$1 bin=$1/Contents/Resources/bin/shoji info
      spctl -a -vv -t exec "$app" 2>&1 | tee "$work/spctl"
      grep -q 'source=Notarized Developer ID' "$work/spctl" || { echo "Gatekeeper doesn't take $app as notarized"; exit 1; }
      xcrun stapler validate "$app"
      info=$(codesign -dvv "$bin" 2>&1)
      if ! grep -q '^Authority=Developer ID Application: ' <<<"$info" || ! grep -q 'flags=.*runtime' <<<"$info"; then
        echo "$bin isn't signed by the Developer ID with the hardened runtime"; exit 1
      fi
      codesign -d --entitlements - "$bin" 2>/dev/null | grep -q 'com.apple.security.cs.allow-jit' ||
        { echo "$bin has no allow-jit: bun would run without its JIT"; exit 1; }
    }
    dmg=$dist/Shoji-$ver-$arch.dmg
    if [[ ${SHOJI_EXPECT_NOTARIZED:-} == 1 ]]; then
      spctl -a -vv -t open --context context:primary-signature "$dmg" 2>&1 | tee "$work/spctl"
      grep -q 'source=Notarized Developer ID' "$work/spctl" || { echo "Gatekeeper doesn't take $dmg as notarized"; exit 1; }
      xcrun stapler validate "$dmg"
    fi
    # Right after the app quits, something (on a logged-in Mac, Spotlight or the Gatekeeper scanner)
    # can keep the volume busy for a few seconds: retry, then force. The trap detaches it on a failure
    # too, so a self-hosted runner isn't left with the image mounted.
    detach() {
      for _ in 1 2 3 4 5 6; do
        hdiutil detach "$work/dmg" >/dev/null 2>&1 && return 0
        sleep 5
      done
      hdiutil detach -force "$work/dmg" >/dev/null
    }
    mkdir "$work/dmg"
    trap 'hdiutil detach -force "$work/dmg" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
    hdiutil attach -nobrowse -readonly -mountpoint "$work/dmg" "$dmg" >/dev/null
    app_ok "$work/dmg/Shoji.app"
    detach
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
    # Ubuntu 24.04's default, which runner images may turn off: with it, unprivileged user namespaces
    # (Chromium's sandbox) need an AppArmor profile. Forced on, so the .deb is checked as users get it.
    restrict=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
    if [[ -e $restrict ]]; then
      was=$(cat "$restrict")
      trap 'sudo sysctl -qw kernel.apparmor_restrict_unprivileged_userns="$was"; rm -rf "$work"' EXIT
      sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1
    fi
    sudo apt-get install -y "./$deb"
    # The postinst runs as root, for whom user namespaces always work, so chrome-sandbox stays 0755
    # (not setuid) and the sandbox rests on the profile alone.
    ls -l /opt/Shoji/chrome-sandbox
    if [[ -e $restrict ]]; then
      echo "user namespaces restricted: the .deb's AppArmor profile has to be loaded"
      sudo grep -q 'userns' /etc/apparmor.d/shoji-app
      sudo grep -q '^shoji-app ' /sys/kernel/security/apparmor/profiles || { echo "the shoji-app AppArmor profile isn't loaded"; exit 1; }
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
