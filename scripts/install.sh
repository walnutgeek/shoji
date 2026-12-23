#!/usr/bin/env bash
# Install shoji on a machine: get a shoji binary for it, then run that binary's `shoji install-local`
# there (src/install-local.ts), which does the setup: the binary to ~/.local/bin (plus `show`), the
# kit skill for claude and pi, claude's status hooks, pi's status extension, and the pinned hc.
# By default it builds the binary from this checkout (needs bun). With --release it downloads a
# GitHub release instead and checks it against the release's SHA256SUMS; the kit skill and the hc
# pin come inside the binary, so they match it. That needs only bash, curl and sha256sum (or
# shasum), and no checkout: the script can run on its own.
# SHOJI_RELEASES_URL points elsewhere (tests).
set -euo pipefail

usage() {
  cat <<'EOF'
usage: scripts/install.sh <ssh-host|local> [--release [vX.Y.Z]]

  <ssh-host|local>     where to install: an ssh host, or this machine
  --release [vX.Y.Z]   download that GitHub release (default: the latest) instead of building
                       from this checkout; running it again with the same release changes nothing
  -h, --help           show this help
EOF
}

host='' release='' version='' want=''
while (($#)); do
  case "$1" in
    -h | --help) usage; exit 0 ;;
    --release)
      release=1
      if [[ "${2:-}" == v[0-9]* ]]; then version=$2; shift; fi ;;
    -*) usage >&2; exit 2 ;;
    *) if [[ -z "$host" ]]; then host=$1; else usage >&2; exit 2; fi ;;
  esac
  shift
done
[[ -n "$host" ]] || { usage >&2; exit 2; }

fail() { echo "install: $*" >&2; exit 1; }
# ssh -n: piped into bash, the rest of this script is stdin, which ssh would otherwise read.
run() { if [[ "$host" == local ]]; then bash -c "$1"; else ssh -n "$host" "$1"; fi; }
# One definition for here and, through `run`, for the box.
# shellcheck disable=SC2016 # expanded where it runs
sha256_def='sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d" " -f1; }'
eval "$sha256_def"
# How messages name the box.
if [[ "$host" == local ]]; then where='this box (local)'; else where="box $host"; fi

read -r os arch < <(run 'uname -sm')
case "$os/$arch" in
  Linux/x86_64) target=linux-x64 ;;
  Linux/aarch64 | Linux/arm64) target=linux-arm64 ;;
  Darwin/arm64) target=darwin-arm64 ;;
  Darwin/x86_64) target=darwin-x64 ;;
  *) echo "unsupported platform: $os/$arch" >&2; exit 1 ;;
esac

if [[ -n "$release" ]]; then
  releases=${SHOJI_RELEASES_URL:-https://github.com/walnutgeek/shoji/releases}
  command -v curl >/dev/null || fail "needs curl"
  if [[ -z "$version" ]]; then
    # releases/latest redirects to the newest release's tag page (prereleases are never "latest").
    latest=$(curl -fsSL -o /dev/null -w '%{url_effective}' "$releases/latest") || fail "cannot reach $releases/latest"
    version=${latest##*/}
    [[ "$version" == v* ]] || fail "no release found at $releases/latest"
  fi
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  bin="$tmp/shoji-$target"
  curl -fsSL "$releases/download/$version/SHA256SUMS" -o "$tmp/SHA256SUMS" || fail "no release $version at $releases"
  curl -fsSL "$releases/download/$version/shoji-$target" -o "$bin" || fail "no shoji-$target in release $version"
  want=$(awk -v f="shoji-$target" '$2 == f || $2 == "*" f { print $1 }' "$tmp/SHA256SUMS")
  [[ -n "$want" ]] || fail "no shoji-$target in $version's SHA256SUMS"
  [[ "$(sha256 "$bin")" == "$want" ]] || fail "checksum mismatch for shoji-$target in $version; nothing installed"
else
  cd "$(dirname "$0")/.."
  bin="$PWD/dist/shoji-$target"
  need=$(sed -n 's/^bun = "\(.*\)"/\1/p' mise.toml)
  have=$(bun --version)
  if [[ "$(printf '%s\n' "$need" "$have" | sort -V | head -1)" != "$need" ]]; then
    echo "bun $have is older than $need (mise.toml); upgrade bun or use mise" >&2; exit 1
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
[[ "$os" == Darwin && -z "$release" ]] && sign=1

if [[ "$host" == local ]]; then
  [[ -n "$sign" ]] && codesign --force --sign - "$bin"
  "$bin" install-local
else
  installed=''
  if [[ -n "$release" ]]; then
    # shellcheck disable=SC2016 # expanded on the box
    installed=$(run "$sha256_def"'; f=~/.local/bin/shoji; [ -f "$f" ] || exit 0; sha256 "$f"')
  fi
  if [[ -n "$installed" && "$installed" == "$want" ]]; then
    # That release is in place already: no need to upload it again; it checks the rest.
    # shellcheck disable=SC2088 # expanded on the box
    run '~/.local/bin/shoji install-local'
  else
    dir=$(run 'mktemp -d')
    [[ "$dir" == /* ]] || fail "mktemp -d on $where gave '$dir'"
    scp -q "$bin" "$host:$dir/shoji"
    run "chmod +x $dir/shoji && ${sign:+codesign --force --sign - $dir/shoji && }$dir/shoji install-local; s=\$?; rm -rf $dir; exit \$s"
  fi
fi
echo "install: shoji ${version:+$version }($target) on $where"
