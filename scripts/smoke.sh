#!/usr/bin/env bash
# End-to-end check of a compiled binary: auto-start, review pending/answer/await, exit codes, and
# install-local's plan.
# Usage: scripts/smoke.sh <path-to-shoji-binary> [--install-local-only]
#   --install-local-only   just the install-local check (scripts/smoke-package.sh runs it on the
#                          binary inside each package, so both check the same thing)
set -euo pipefail
bin="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
only=${2:-}
[[ -z "$only" || "$only" == --install-local-only ]] || { echo "usage: scripts/smoke.sh <binary> [--install-local-only]" >&2; exit 2; }
work="$(mktemp -d)"
export SHOJI_HOME="$work/home" SHOJI_PORT=0
trap 'kill "$(cat "$SHOJI_HOME/gateway.pid" 2>/dev/null)" 2>/dev/null || true; rm -rf "$work"' EXIT

# install-local's plan, in an empty HOME: it writes nothing, so this checks only what it embeds.
check_install_local() {
  local plan
  mkdir "$work/fresh"
  plan="$(HOME="$work/fresh" "$bin" install-local --dry-run --json)" || { echo "install-local --dry-run failed: $plan"; exit 1; }
  grep -q '"id": "hc"' <<<"$plan" && [[ -z "$(ls -A "$work/fresh")" ]] || { echo "unexpected install-local plan: $plan"; exit 1; }
}

if [[ -n "$only" ]]; then
  check_install_local
  echo "install-local plan ok: $(basename "$bin")"
  exit 0
fi

ln -s "$bin" "$work/show"
card='{"title":"Smoke","options":[{"key":"A","label":"Yes"},{"key":"B","label":"No"}],"recommend":"A"}'
set +e; out="$(echo "$card" | "$work/show" card --review --timeout 0.3)"; code=$?; set -e
[[ $code == 2 && "$out" == "r1 pending — run: show --await r1" ]] || { echo "expected pending, got $code: $out"; exit 1; }

port="$(cat "$SHOJI_HOME/gateway.port")"
curl -fsS -X POST "http://127.0.0.1:$port/api/reviews/r1/answer" -H 'content-type: application/json' -d '{"pick":"A"}' >/dev/null
out="$("$work/show" --await r1)"
[[ "$out" == "r1 answered: A (Yes)" ]] || { echo "unexpected answer: $out"; exit 1; }
"$work/show" help | grep -q "card.json" || { echo "help missing"; exit 1; }
check_install_local
echo "smoke ok: $(basename "$bin")"
