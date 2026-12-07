#!/usr/bin/env bash
# Install shoji on a machine: binary to ~/.local/bin (plus `show` symlink), the pinned hc beside it
# (HC_VERSION in mise.toml, via scripts/install-hc.sh), kit skill for claude and pi, claude's
# status hooks (merged into ~/.claude/settings.json beside the hooks already there, and into the
# CLAUDE_CONFIG_DIR of each claude entry in the box's ~/.config/shoji/box.json; see
# src/claude-hooks.ts) and pi's status extension (~/.pi/agent/extensions/shoji-status.ts; see
# src/pi-extension.ts).
# By default it builds the binary from this checkout (needs bun). With --release it downloads a
# GitHub release instead, checks it against the release's SHA256SUMS, and takes the kit skill,
# install-hc.sh and the hc pin from that tag's source, so they match the binary. That needs only
# bash, curl and sha256sum (or shasum), and no checkout: the script can run on its own.
# SHOJI_RELEASES_URL and SHOJI_SOURCE_URL point elsewhere (tests).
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
put() { if [[ "$host" == local ]]; then cp "$1" "${2/#\~/$HOME}"; else scp -q "$1" "$host:$2"; fi; }
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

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
  source=${SHOJI_SOURCE_URL:-https://raw.githubusercontent.com/walnutgeek/shoji}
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
  src="$tmp/src"
  for f in skills/shoji-kit/SKILL.md scripts/install-hc.sh mise.toml; do
    mkdir -p "$src/$(dirname "$f")"
    curl -fsSL "$source/$version/$f" -o "$src/$f" || fail "cannot fetch $f at $version from $source"
  done
else
  cd "$(dirname "$0")/.."
  src=.
  bin="dist/shoji-$target"
  need=$(sed -n 's/^bun = "\(.*\)"/\1/p' mise.toml)
  have=$(bun --version)
  if [[ "$(printf '%s\n' "$need" "$have" | sort -V | head -1)" != "$need" ]]; then
    echo "bun $have is older than $need (mise.toml); upgrade bun or use mise" >&2; exit 1
  fi
  # Always rebuild: a leftover dist binary would silently install stale code.
  bun install --frozen-lockfile
  bun run scripts/build.ts "$target"
fi

run 'mkdir -p ~/.local/bin ~/.claude/skills/shoji-kit ~/.agents/skills/shoji-kit'
# A release already in place is left alone, so a rerun changes nothing (the build mode's id is new
# with every build, so it always copies).
fresh=1
if [[ -n "$release" ]]; then
  installed=$(run 'f=~/.local/bin/shoji; [ -f "$f" ] || exit 0
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "$f"; else shasum -a 256 "$f"; fi | cut -d" " -f1')
  [[ "$installed" == "$want" ]] && fresh=
fi
if [[ -n "$fresh" ]]; then
  # Copy then rename, so a running gateway keeps its old binary until restarted.
  put "$bin" '~/.local/bin/shoji.new'
  run 'chmod +x ~/.local/bin/shoji.new && mv -f ~/.local/bin/shoji.new ~/.local/bin/shoji'
  if [[ "$os" == Darwin && -z "$release" ]]; then
    # Apple Silicon kills unsigned binaries; an ad-hoc signature is enough for local use. Release
    # binaries are signed by the release workflow, and re-signing would change the checked bytes.
    run 'codesign --force --sign - ~/.local/bin/shoji'
  fi
else
  echo "shoji $version already installed on $host"
fi
run 'ln -sf shoji ~/.local/bin/show'
put "$src/skills/shoji-kit/SKILL.md" '~/.claude/skills/shoji-kit/SKILL.md'
put "$src/skills/shoji-kit/SKILL.md" '~/.agents/skills/shoji-kit/SKILL.md'
# Writes ~/.local/share/shoji/claude-status.sh and hooks it into ~/.claude/settings.json and each
# claude entry's CLAUDE_CONFIG_DIR in ~/.config/shoji/box.json (if there is one); a rerun doesn't
# duplicate the hooks. After adding an entry with its own dir, run this again.
run '~/.local/bin/shoji install-claude-hooks'
# Writes ~/.pi/agent/extensions/shoji-status.ts (or under $PI_CODING_AGENT_DIR); pi loads it at startup.
run '~/.local/bin/shoji install-pi-extension'
hc_version=$(sed -n 's/^HC_VERSION = "\(.*\)"/\1/p' "$src/mise.toml")
if [[ "$host" == local ]]; then sh "$src/scripts/install-hc.sh" "$hc_version"; else ssh "$host" "sh -s -- $hc_version" < "$src/scripts/install-hc.sh"; fi

echo "installed shoji ${version:+$version }($target) and hc $hc_version on $host"
run 'command -v show >/dev/null' || echo "warning: ~/.local/bin is not on PATH for non-interactive shells on $host" >&2
if [[ -n "$fresh" ]] && run 'test -f ~/.local/share/shoji/gateway.pid'; then
  # Each build has its own id (scripts/build.ts); the next `show` or gateway supervisor stops a
  # gateway of another build and starts the new one, and open viewer pages reload on reconnect.
  echo "note: the running gateway is the previous build; the next \`show\` (or the Shoji client's supervisor) replaces it"
fi
