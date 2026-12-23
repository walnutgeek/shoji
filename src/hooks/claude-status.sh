#!/bin/sh
# Shoji's claude status hook: reports claude's status to the hc terminal it runs in, as OSC 7501
# (hc's Program Status Protocol). `shoji install-claude-hooks` writes this file and points the
# SessionStart, UserPromptSubmit, PostToolUse, Notification (permission_prompt) and Stop hooks in
# ~/.claude/settings.json at it. It always exits 0: a status report never gets in claude's way.
#
# - Outside an hc terminal (no HC_TERMINAL_ID: a herdr pane, a plain terminal) it does nothing.
# - Claude starts hooks in a session of their own, without a controlling terminal, so /dev/tty
#   usually can't be opened (ENXIO, checked with claude 2.1.326). The report then goes to the tty
#   of the nearest parent process that has one: claude's own, the hc terminal.
# - A claude that reports status itself (it asks the terminal `OSC 7501;?` and hc answers) is left
#   to do so: once hc holds a report that isn't this hook's (this hook's carry msg "shoji-hook"),
#   the hook stays quiet, so the two never contradict each other.
# - Whatever the status, it keeps claude's session id on the terminal, as hc labels, for Shoji to
#   resume that session once claude has ended (see track_session).
# Test seams: SHOJI_STATUS_TTY (write here instead), SHOJI_HC (the herdr-core to ask).

if [ -z "${HC_TERMINAL_ID:-}" ]; then
  cat >/dev/null
  exit 0
fi
payload=$(tr -d '\n')

# A string field of the payload. JSON escapes every quote inside strings, so `"name":"` only
# matches a real key.
field() {
  printf '%s' "$payload" | sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p"
}

hc=${SHOJI_HC:-$HOME/.local/bin/herdr-core}
now=
[ -x "$hc" ] && now=$("$hc" get "$HC_TERMINAL_ID" --json 2>/dev/null)

# Labels the terminal `shoji-session=claude:<id>` and `shoji-session-pid=<claude's pid>`, when the
# id isn't there yet: it changes with /clear and /resume. An agent that claude itself starts (`claude
# -p` in its shell tool) runs this hook too, in the same terminal, with an id of its own. That one is
# left out, by two signs: the agent whose pid is on the terminal still runs, and is another process;
# and an agent started by an agent's tool has no terminal of its own (tty `?`).
track_session() {
  # A finished terminal keeps its last id: hc would still take a label from a nested agent left behind.
  case $now in *'"state":"live"'*) ;; *) return ;; esac
  # The payload's first session_id is claude's own (a tool's input can hold another), and it is near
  # the start: a long tool result isn't searched.
  id=$(printf '%.4096s' "$payload")
  id=${id#*'"session_id"'}
  case $id in :\"* | ': "'*) ;; *) return ;; esac
  id=${id#*\"}
  id=${id%%\"*}
  case $id in '' | [!A-Za-z0-9]* | *[!A-Za-z0-9._-]*) return ;; esac
  [ ${#id} -le 128 ] || return

  owner=
  case $now in *'"shoji-session-pid":"'*) owner=${now#*'"shoji-session-pid":"'}; owner=${owner%%\"*} ;; esac
  case $owner in *[!0-9]*) owner= ;; esac
  if [ -n "$owner" ] && kill -0 "$owner" 2>/dev/null; then
    case $now in *"\"shoji-session\":\"claude:$id\""*) return ;; esac
  else
    owner=
  fi

  # Claude is the nearest parent that isn't the shell it starts hooks with.
  set -f # a tty of `?` is no pattern
  pid=$PPID i=0
  while :; do
    set -- $(ps -o ppid= -o tty= -o comm= -p "$pid" 2>/dev/null)
    [ $# -ge 3 ] && [ $i -lt 8 ] || return
    case ${3##*/} in sh | bash | dash | zsh | ksh | fish | busybox) pid=$1 i=$((i + 1)) ;; *) break ;; esac
  done
  case $2 in '?' | '??' | -) return ;; esac
  [ -z "$owner" ] || [ "$owner" = "$pid" ] || return
  "$hc" label "$HC_TERMINAL_ID" "shoji-session=claude:$id" "shoji-session-pid=$pid" >/dev/null 2>&1
}
track_session

kind=
case $(field hook_event_name) in
  SessionStart)
    # Compaction can happen in the middle of a turn: not a sign of being idle.
    [ "$(field source)" = compact ] && exit 0
    state=idle ;;
  UserPromptSubmit | PostToolUse) state=working ;;
  Notification)
    # Only a permission prompt blocks; idle_prompt ("waiting for your input") is not one.
    [ "$(field notification_type)" = permission_prompt ] || exit 0
    state=blocked kind=:kind=permission ;;
  Stop) state=done ;;
  *) exit 0 ;;
esac

case $now in
  *'"status":{'*)
    case $now in *'"msg":"shoji-hook"'*) ;; *) exit 0 ;; esac ;;
esac

# msg is base64 on the wire: "shoji-hook".
report="$(printf '\033]7501;state=%s%s:app=claude-code:msg=c2hvamktaG9vaw==\033\\' "$state" "$kind")"

tty_of() {
  t=$(ps -o tty= -p "$1" 2>/dev/null | tr -d ' ')
  case $t in '' | '?' | '??') return 1 ;; *) echo "/dev/${t#/dev/}" ;; esac
}

dev=${SHOJI_STATUS_TTY:-}
if [ -z "$dev" ]; then
  if (: >/dev/tty) 2>/dev/null; then
    dev=/dev/tty
  else
    pid=$PPID i=0
    while [ "${pid:-0}" -gt 1 ] && [ $i -lt 16 ]; do
      dev=$(tty_of "$pid") && break
      dev=
      pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')
      i=$((i + 1))
    done
  fi
fi
# The group's own 2> also hides the shell's message when the device can't be opened.
[ -n "$dev" ] && { printf '%s' "$report" >"$dev"; } 2>/dev/null
exit 0
