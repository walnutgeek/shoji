#!/usr/bin/env bash
# Install shoji on a machine: binary to ~/.local/bin (plus `show` symlink), the pinned hc beside it
# (HC_VERSION in mise.toml, via scripts/install-hc.sh), kit skill for claude and pi, claude's
# status hooks (merged into ~/.claude/settings.json beside the hooks already there, and into the
# CLAUDE_CONFIG_DIR of each claude entry in the box's ~/.config/shoji/box.json; see
# src/claude-hooks.ts) and pi's status extension (~/.pi/agent/extensions/shoji-status.ts; see
# src/pi-extension.ts).
# Usage: scripts/install.sh <ssh-host|local>
set -euo pipefail
host="${1:?usage: scripts/install.sh <ssh-host|local>}"
cd "$(dirname "$0")/.."

run() { if [[ "$host" == local ]]; then bash -c "$1"; else ssh "$host" "$1"; fi; }
put() { if [[ "$host" == local ]]; then cp "$1" "${2/#\~/$HOME}"; else scp -q "$1" "$host:$2"; fi; }

read -r os arch < <(run 'uname -sm')
case "$os/$arch" in
  Linux/x86_64) target=linux-x64 ;;
  Linux/aarch64 | Linux/arm64) target=linux-arm64 ;;
  Darwin/arm64) target=darwin-arm64 ;;
  Darwin/x86_64) target=darwin-x64 ;;
  *) echo "unsupported platform: $os/$arch" >&2; exit 1 ;;
esac

bin="dist/shoji-$target"
want=$(sed -n 's/^bun = "\(.*\)"/\1/p' mise.toml)
have=$(bun --version)
if [[ "$(printf '%s\n' "$want" "$have" | sort -V | head -1)" != "$want" ]]; then
  echo "bun $have is older than $want (mise.toml); upgrade bun or use mise" >&2; exit 1
fi
# Always rebuild: a leftover dist binary would silently install stale code.
bun install --frozen-lockfile
bun run scripts/build.ts "$target"

run 'mkdir -p ~/.local/bin ~/.claude/skills/shoji-kit ~/.agents/skills/shoji-kit'
# Copy then rename, so a running gateway keeps its old binary until restarted.
put "$bin" '~/.local/bin/shoji.new'
run 'chmod +x ~/.local/bin/shoji.new && mv -f ~/.local/bin/shoji.new ~/.local/bin/shoji && ln -sf shoji ~/.local/bin/show'
if [[ "$os" == Darwin ]]; then
  # Apple Silicon kills unsigned binaries; an ad-hoc signature is enough for local use.
  run 'codesign --force --sign - ~/.local/bin/shoji'
fi
put skills/shoji-kit/SKILL.md '~/.claude/skills/shoji-kit/SKILL.md'
put skills/shoji-kit/SKILL.md '~/.agents/skills/shoji-kit/SKILL.md'
# Writes ~/.local/share/shoji/claude-status.sh and hooks it into ~/.claude/settings.json and each
# claude entry's CLAUDE_CONFIG_DIR in ~/.config/shoji/box.json (if there is one); a rerun doesn't
# duplicate the hooks. After adding an entry with its own dir, run this again.
run '~/.local/bin/shoji install-claude-hooks'
# Writes ~/.pi/agent/extensions/shoji-status.ts (or under $PI_CODING_AGENT_DIR); pi loads it at startup.
run '~/.local/bin/shoji install-pi-extension'
hc_version=$(sed -n 's/^HC_VERSION = "\(.*\)"/\1/p' mise.toml)
if [[ "$host" == local ]]; then sh scripts/install-hc.sh "$hc_version"; else ssh "$host" "sh -s -- $hc_version" < scripts/install-hc.sh; fi

echo "installed shoji ($target) and hc $hc_version on $host"
run 'command -v show >/dev/null' || echo "warning: ~/.local/bin is not on PATH for non-interactive shells on $host" >&2
if run 'test -f ~/.local/share/shoji/gateway.pid'; then
  # Each build has its own id (scripts/build.ts); the next `show` or gateway supervisor stops a
  # gateway of another build and starts the new one, and open viewer pages reload on reconnect.
  echo "note: the running gateway is the previous build; the next \`show\` (or the Shoji client's supervisor) replaces it"
fi
