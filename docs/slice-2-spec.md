# Step 2 spec: the client shell

Status: agreed (2026-11-24), built (2026-11-25); what exists, findings and follow-ups are in [slice-2-status.md](./slice-2-status.md). Part of [DESIGN.md](../DESIGN.md) build step 2. Terms are defined in [GLOSSARY.md](../GLOSSARY.md). It builds on [step 1](./slice-1-spec.md), whose gateway, `show` CLI and viewer page stay as they are.

**Question this step answers:** can Shoji replace herdr for a full workday?

## Scope

- **Replaces herdr for a workday.** Agent, shell (bash, fresh) and viewer tiles in one window. A companion window or a layout demo doesn't count.
- **One box per client window.** Tile addresses keep the box (`box/t7`) from day one, so more boxes per window can come later without a data migration.
- **Runs from the repo**: `bun run dev` in `client/`, on both the Mac and omarchy. No installers and no signing. An `electron-builder` config comes once the client is stable.
- **Moving off herdr is a clean cut.** Start agents in Shoji and keep conversations with `claude --resume` or pi's resume. Nothing is imported from herdr. herdr keeps running alongside until you stop opening it.

## Runtime: hc

The terminal runtime is herdr-core (`hc`), behind the runtime adapter ([ADR 0001](./adr/0001-hc-runtime-behind-adapter.md)).

- **Pinned version.** `scripts/install.sh <box>` installs a pinned hc (`HC_VERSION`, 0.1.21 at the time of writing) next to `shoji`. An hc release reaches the boxes only when that pin is bumped.
- **The adapter** is a TypeScript client written by us from `schema/hc.openrpc.json` and the framed protocol in hc's `schema/README.md`. The MIT-licensed clients in devswha/ovis and IvoryHeart/herdr-world serve as references.
  - Plain JSON-RPC, then `hello {"framed": true}`.
  - The 7 frame kinds: DATA, CREDIT, CLOSE, RESIZE, FOCUS, FACTS, AUTOMATIC_INPUT.
  - Attach with first paint and credit-based flow control.
  - `events.subscribe`, with resync on `missed`.
  - `doc.get` and `doc.set`, which check the version.
- Layout and viewer code use only the adapter's interface, never hc types directly.

## Connection

- **One ssh process per box:** `ssh -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -L <lp>:127.0.0.1:7717 box hc connect`.
  - hc's protocol runs over its stdio, and the gateway port is forwarded alongside it ([ADR 0003](./adr/0003-gateway-as-hc-terminal.md)).
  - If it drops, the client reconnects with backoff (1 s up to 10 s) on the same local port.
  - It then resubscribes to events and reattaches the visible tiles. hc's first paint restores their screens.
  - While disconnected, tiles show a "reconnecting" overlay instead of going blank.
- **The gateway runs as an hc terminal** named `shoji-gateway`, running `shoji gateway --supervise`.
  - hc doesn't restart programs that exit, so `--supervise` restarts the gateway in a loop.
  - The client starts that terminal when it connects, if it's missing.
  - `show` still auto-starts a gateway as a fallback, for use outside Shoji.
- **How** (built in ticket 11):
  - **The supervisor** (`shoji gateway --supervise --port P`) runs `shoji gateway --port P` and restarts it whenever it exits, after 1 s doubling to 10 s (back to 1 s after a 30 s run). `--port` is strict: that port or none, since the client forwards to it.
  - **One gateway per home.** If a gateway of the same home (`SHOJI_HOME`) already answers, for example one `show` started, the supervisor watches it instead of starting a second, and starts its own once it stops. A gateway whose preferred port is held by a gateway of its own home steps aside rather than move to another port. `/api/health` reports `home` for this.
  - **The terminal.** On every connect, the client runs `sh -c 'exec "$HOME/.local/bin/shoji" gateway --supervise --port "$1"' shoji-gateway 7717` as `shoji-gateway`, with no caller, if no live terminal has that name. hc keeps names unique among live terminals, so two clients connecting at once start one. A finished one is removed first. Ending the terminal (hc hangs it up) ends the supervisor and its gateway.
  - **The forward.** ssh gets `-o ExitOnForwardFailure=yes -L <lp>:127.0.0.1:7717`; `<lp>` is picked once per client run (a free port, or `SHOJI_GATEWAY_LOCAL_PORT`) and reused on every reconnect. `BoxRuntime.gatewayPort` and `window.shoji.box.link()` give it.
  - **Startup.** A box that can't be reached when the client starts is retried with the same backoff, and the window shows "Reconnecting to <box>…" with the reason until it answers.

## Spaces and layout state

- **A space is a project**: a box, a directory, and an agent kind (claude or pi).
  - Creating one opens a pinned agent tile in that directory, plus a viewer tile.
  - The space's project name is the one the gateway uses (the git top-level basename), so its viewer and its reviews line up.
- **Shared state** lives in one hc doc named `shoji` on the box. It holds:
  - the spaces
  - each space's tiles: id, type, hc terminal, order, pinned flag
  - each space's columns: id, tiles top to bottom, height shares, width limits (schema 3, from the predictable layout)
  - the unplaced list (see Agent-started tiles)

  Writes use `doc.set` with the version just read. On `conflict` the client re-reads, applies its change again, and retries. Every client on that box sees `doc` events and updates live.
- **Per-client state** lives in `~/.config/shoji/<box>.json`: which columns are folded or auto-folded, focus, when you last used each tile, and badges. Folding stays per screen, as the design says.
- **Attachment:** only the visible space's tiles are attached. Switching spaces detaches the old ones and reattaches the new, and hc's first paint restores screen and history. Status for every space keeps arriving through events. If switching feels slow, the last-used space stays attached too.

## Tiles

How tiles are laid out (columns, spines, fold and auto-fold, widths, heights, dragging) is now the predictable layout's: [spec](../.scratch/predictable-layout/spec.md), [ADR 0005](./adr/0005-shared-columns-per-client-folds.md). What follows is what each tile is.

| Type | Runs | Floor (narrowest width) |
|---|---|---|
| agent | claude or pi | 80 cols |
| shell | bash, fresh, or any command | 80 cols |
| viewer | the step 1 viewer page for this space's project | 640 px |

- A column stacks at most **3** tiles. A drag of the line between two of them stops at **12 rows**.
- These numbers live in one config file (`client/src/layout/limits.ts`), so trial adjustments don't touch the rules.
- **Terminal tiles** use xterm.js with the WebGL renderer, attached to an hc terminal. Scrollback, selection and search are xterm's own, because hc streams the program's real output.
- **Viewer tile**:
  - A `WebContentsView` with its own session partition, loading the step 1 viewer page with `?project=<space project>` through the forwarded gateway port.
  - The page keeps its sidebar, follow mode and history in step 2. Moving that chrome out of the page is step 3.
  - **How** (built in ticket 12):
    - **In the doc** a viewer tile is `{id, type: "viewer", order, pinned}`, with no terminal. Placement (`placeTerminals`) only looks at terminal tiles, so it never moves, drops or duplicates a viewer. Creating a space adds one right after the pinned agent. `Ctrl+B v` adds one as a new column right of the focused one, and closing one asks nothing and ends nothing on the box.
    - **The page:** `?project=<p>` makes the viewer list and follow only that project's artifacts and reviews (`GET /api/artifacts?project=`, `/api/reviews?project=`). Its title becomes `SHOJI · <p>`.
    - **The view** (`client/src/main/viewers.ts`): the main process makes one per viewer tile, with an in-memory partition `shoji-viewer-<tile id>` (nothing on disk, and nothing shared with the browser or with another viewer tile). The view stays on the gateway's origin: other links open in the everyday browser. A page that fails to load, because the gateway isn't up yet or the line is down, is retried every second. Once it has loaded, the page reconnects its own feed.
    - **Layout:** the renderer reports the rect of each viewer tile's body, or null when its column is a spine, in another space, or under the help. The view follows that rect at the window's zoom, and the page gets the same zoom, so its 640 CSS px minimum holds.
    - **Keys:** a view's key presses go through the same key map in the main process (`before-input-event`). The prefix and the key after it are stopped there and run in the renderer; every other key reaches the page.
    - **Focus:** clicking in a view focuses its tile. A view that takes the keyboard by itself (a page loading) gives it straight back, so it never takes the keyboard from the tile you were typing in.
- **Close** removes the tile and ends its hc terminal. If a program other than the shell is still running, it asks first.
- **Fold** turns a tile's column into a spine without ending anything.
- **A finished terminal** (its program exited) stays as a tile showing the exit status until you close it.
- **Quitting the client** ends nothing. hc keeps every terminal running.

## Layout engine

*Replaced by the predictable layout (2026-12-04).* The first engine (LRU auto-fold, the strip, the agent's 120-column cap) is gone; see [the spec](../.scratch/predictable-layout/spec.md) for the rules now and [layout-concept-and-rules.md](../.scratch/predictable-layout/layout-concept-and-rules.md) for the old ones.

Pure TypeScript modules in `client/src/layout/`, with no DOM or Electron imports: `columns.ts` (the rules), `follow.ts` (what the renderer feeds it), `edges.ts` and `drop.ts` (drags), `inspect.ts` (the inspector). The rules in short, as in [DESIGN.md](../DESIGN.md#layout-rules):

1. **Row of columns,** 1 to 3 tiles each. The columns are shared in the doc; folds are per client.
2. **New tiles** of yours: a new column right of the focused one, focused.
3. **Auto-fold.** While the row doesn't fit, the column farthest from the focused one becomes a spine, unpinned before pinned, the rightmost on a tie. With room again they come back, last folded first.
4. **A column you fold** stays a spine until you unfold it.
5. **Never auto-folded:** the focused column. Pinned columns go last.
6. **Agents fold nothing.** A column an agent starts appears if the row fits with it; otherwise it lands auto-folded with a badge.
7. **Agents never take focus.**

**Keys** use the `Ctrl+B` prefix, the same as herdr and tmux, followed by one key (`Ctrl+B` twice sends a literal `Ctrl+B`):
- move focus
- new agent tile
- new shell tile
- new viewer tile
- fold the focused column, unfold the one folded last
- pin
- close
- next or previous space
- jump to space 1–9

Nothing in this set reaches the terminal.

## Agent-started tiles

- A terminal an agent starts with `hc run` (a sub-agent, a dev server, a test watcher) has that agent as its hc `parent`. It joins the parent's space as a new column right of the parent's column, following rule 6.
- Terminals with no parent in any space go into the box's **unplaced** list in the sidebar, for example ones you start from a shell outside Shoji. From there you add them to a space by hand.
- **How** (built in ticket 10):
  - **Placement:** every client keeps the doc in line with the box's terminals (`placeTerminals` in `client/src/space/doc.ts`), and the change is idempotent. A child goes right after its parent and the parent's earlier children; with columns stored, as a new column right of the parent's. A child that runs `claude` or `pi` is an agent tile; anything else is a shell tile. Its own children follow it in.
  - **A terminal that just started** stays off the unplaced list for 3 s, because the client that ran it may be about to add it as a tile. Finished terminals leave the list. Shoji's own `shoji-gateway` is never listed.
  - **The sidebar's Unplaced section** lists each terminal's command. Its **+** adds the terminal to the shown space as your own tile: a new column right of the focused one, and focused.
  - **Badges:** an agent's tile that lands auto-folded is badged at its name on the spine. Its space's sidebar entry shows ⚑ while it is badged there, or when the tile arrived while you were in another space.

## Status

Status emitters move into this step from step 3, because herdr shows status today and losing it would be a regression.

- **claude**: hooks in `~/.claude/settings.json` emit OSC 7501 (`src/hooks/claude-status.sh`):

  | Hook | Status |
  |---|---|
  | `SessionStart` (startup, resume, clear; not compact, which can happen mid-turn) | idle |
  | `UserPromptSubmit` | working |
  | `PostToolUse` (back to working after a permission is granted) | working |
  | `Notification` with `notification_type: permission_prompt` | blocked (`kind=permission`) |
  | `Stop` | done |

  Other notifications (`idle_prompt`: "waiting for your input", after a minute idle) are not blocked: matched out in the settings and checked again in the script.
  Each report is `ESC ] 7501 ; state=<s>[:kind=permission]:app=claude-code:msg=<base64 "shoji-hook"> ESC \`. `claude-code` is the `app` herdr-app matches to Claude Code.

- **pi**: an extension, `~/.pi/agent/extensions/shoji-status.ts` (`src/pi/shoji-status.ts`), that emits the same states from pi's extension events:

  | pi event | Status |
  |---|---|
  | `session_start` (startup, `/new`, `/resume`, fork, reload) | idle |
  | `agent_start` | working |
  | `ui_prompt_start` (an extension's `confirm`/`select`/`input`/`editor`, e.g. a permission gate) | blocked, `msg` the prompt's title |
  | `ui_prompt_end` | working during a run, else what it was before the prompt |
  | `agent_settled` (no retry, compaction or follow-up left; `agent_end` alone isn't the end) | done; idle after an interrupt (Esc, the last reply `aborted`); error after a failed run (`stopReason: error`, `msg` the error) |

  Each report is `ESC ] 7501 ; state=<s>:app=pi:title=<base64 "shoji-pi">[:msg=<base64>] ESC \`; repeats aren't sent. It reports only while pi is the terminal's program: TUI mode, or print mode with stdout on the terminal; never in `--mode rpc`/`json`, whose stdout is a protocol. pi has no permission prompts of its own, so blocked means an extension is asking.
- **Where they write** (checked 2026-11-25 with claude 2.1.326 in a scratch hc 0.1.21 terminal, `-p` and the interactive TUI):
  - **`/dev/tty` does not work.** Claude starts each hook in a session of its own (`sid == pid`, tty `?`), stdin a socket, so opening `/dev/tty` fails with ENXIO. `HC_TERMINAL_ID` is inherited.
  - **hc has no API to set a terminal's status** from outside (0.1.21: none in `hc.openrpc.json`; status is only what the program writes).
  - **What works:** the hook writes the sequence to the tty of its nearest parent process that has one, which is claude's, the hc terminal's pty (`ps -o tty=`, Linux and macOS). hc took every report.
  - **Claude reports status itself.** Claude 2.1.326 asks the terminal `OSC 7501;?` and, since hc answers, reports in the TUI on its own: `blocked` with `kind=permission` and a `msg` (also for the folder-trust prompt), `working`, `idle`, `done`. It doesn't in `-p`. It is also more complete than hooks can be: an Esc or a denied permission fires no `Stop`, and only claude's own `idle` ends that turn; the `permission_prompt` notification comes about 7 s after claude's own `blocked`.
  - **So the hooks stand down** once claude speaks for itself: before writing, the hook asks hc (`herdr-core get $HC_TERMINAL_ID`, about 3 ms) and stays quiet when the terminal holds a report without its `msg` marker. They remain for claude versions that don't report and for `-p` runs, and never contradict a claude that does.
  - **pi** (checked 2026-11-25 with pi 0.85.1 TUI in a scratch hc 0.1.21 terminal, against a fake OpenAI-compatible model): **pi doesn't report 7501 by itself** (no status in hc through startup, turns, a prompt, Esc and a failed run; no `7501` in the binary). **An extension writes to pi's own stdout, and that works:** an extension runs inside pi, which is the terminal's session leader on its pty (`sid == pid`, `pts/N`), stdout a TTY, and `/dev/tty` opens too. Every report landed in hc. The extension stands down the same way as the claude hook (it asks `herdr-core get` before writing and stays quiet over a report not marked as Shoji's), for a later pi that reports by itself.
  - **The session id** (#42, checked with hc 0.1.23) goes to hc as labels, `shoji-session=<claude|pi>:<id>` and `shoji-session-pid=<the agent's pid>`, with every claude hook event (also those that say no status) and pi's `session_start` and `agent_start`; only when it changed. hc keeps labels once the program has exited. An agent started by another in the same terminal (`claude -p` in a shell tool) fires the same hook with its own id, which is left out: the pid on the terminal is another agent's that still runs, or the nested one has no terminal of its own (tty `?`; tool commands run in a session of their own). hc takes labels for a finished terminal too, so nothing is reported on one.
  - Outside an hc terminal (`HC_TERMINAL_ID` unset) the emitters do nothing, so herdr panes are unaffected.
- `scripts/install.sh` installs both, next to the kit skill. For claude it runs `shoji install-claude-hooks` on the box, which writes the script to `~/.local/share/shoji/claude-status.sh` and merges the hooks into `$CLAUDE_CONFIG_DIR` or `~/.claude/settings.json`: beside the hooks already there (herdr's own included), replacing an earlier install of ours, so a rerun changes nothing. Settings that aren't plain JSON are left alone with a message. For pi it runs `shoji install-pi-extension`, which writes the extension to `$PI_CODING_AGENT_DIR/extensions/` or `~/.pi/agent/extensions/` beside the user's own; a rerun changes nothing.
- **What the client shows** (`client/src/space/attention.ts`, per client like folding):
  - **On each tile** (its header), **on spines** (a dot at the tile's name), and **per space in the sidebar**: the most urgent of its tiles, in the order blocked > error > done > working > idle. `error` ranks just under blocked: it needs you, but asks nothing.
  - **Every tile whose program reports counts** for its space, a shell tile too: only an agent reports, and hc clears a shell's status once its prompt is back.
  - **`done` means herdr's "finished while you weren't looking":** a turn that ends (working, blocked or error, then anything quieter) while you aren't looking at the tile shows `done` until you do, then `idle`. A turn that ends while you look shows `idle`. Looking is the tile having the focus in the shown space while the window has focus. A `done` already there when the window opens counts as unseen.
  - Status comes from hc's `status` events through the adapter, for every space, attached or not. Nothing is polled.

## Nudge over hc

- `show --review` records `HC_TERMINAL_ID` (and its socket) when it's set, in place of the herdr pane.
- **When a review is answered and no `show --await` is listening:**
  - For an hc terminal, the gateway waits until the terminal's status is `idle` or `done` (its current status counts). Then it sends `shoji: r12 answered — run: show --await r12` with `hc send`, using `--if idle` on idle (see How below for done).
  - `hc send` holds off while you have an unfinished draft in that terminal (`draft_wait`, 60 s after your last key). This settles the design's open question about colliding with dictation.
  - The herdr path from step 1 stays for agents still in herdr panes.
- The gateway picks the `hc` binary itself, never from a request, for the same reason as the herdr binary in step 1.
- **How** (`src/nudge.ts`, checked against hc 0.1.21 in a scratch core):
  - `show --review` records `{terminal: HC_TERMINAL_ID, socket: HC_TERMINAL_SOCKET}`; hc sets both in every terminal. hc addresses are never reused on a core, but `t7` names a different terminal on every core, so the socket pins the core. The gateway validates both strictly (`t<digits>[a-z]`, an absolute path under 104 bytes), passes the terminal as argv after `--`, and at nudge time only uses a socket that exists, is a socket and belongs to this user.
  - The gateway runs `herdr-core events --json --terminal <t>`: a snapshot first (the current status, or `state: finished`), then `status`/`finished` events. It needs no polling; a dropped stream (core restart) is followed again after `everyMs`. A delivered answer (`show --await`) is checked every `everyMs` and ends the wait.
  - On idle it runs `herdr-core send --json --if idle -- <t> <text>`. hc 0.1.21's `--if` takes only `idle` or `working`, and `--if idle` refuses a `done` terminal, so on done it sends without `--if`. Plain `send` still refuses a blocked terminal (exit 9, `blocked`) unless `--force`, and both wait out a person's draft. A refused send (`status_mismatch`, `blocked`) waits for the next idle or done; `not_found` or a finished terminal ends the nudge as `gone`. `error` (a failed pi run) isn't nudged.
  - hc runs with the gateway's own environment minus `HC_TERMINAL_ID`, `HC_SCOPE` and `HC_TERMINAL_SOCKET`, with `HC_SOCKET` set to the recorded socket. A gateway `show` started inherits that agent's `HC_TERMINAL_ID`, and hc tags whatever an agent's terminal sends to another: the nudge would arrive as `<hc from="t1">shoji: …</hc>`.
  - **Precedence:** with `HC_TERMINAL_ID` set, `show` records the hc terminal and not the herdr pane, and a review carrying both is nudged through hc. A core started from a herdr pane hands that pane's `HERDR_*` to every terminal, so there the hc variables are the agent's own. (herdr run inside an hc terminal is the opposite case and isn't supported.)
  - The binary: `SHOJI_HC`, else `~/.local/bin/herdr-core` (not `hc` from PATH, which can be an unrelated program). When the gateway stops, it ends its `hc events` processes and records no outcome, so the next gateway resumes the nudge.

## Testing

- **Layout engine:** unit tests for every layout rule and the cases between them (`client/test/columns.test.ts`, `follow`, `edges`, `drop`, `inspect`): a shrink then grow returns the same layout, your fold survives a grow, unfold forcing a fold, a pinned column folding last, an agent's spine with no room. Predictability is earned here, so this module gets the most tests.
- **hc adapter:** tested against a real hc at the pinned version, installed in CI on Linux and macOS. The cases are connect, run, attach and first paint, input, resize, a `doc.set` conflict, `missed` resync, and a dropped connection.
- **Electron smoke test** with Playwright's Electron support: open a space, type into a shell tile, `show card --review` from it, click a pick in the viewer tile, and check the answer.
- The existing step 1 suites keep running.

## Milestones

Each milestone is usable on its own.

1. **hc adapter and one space.** Terminal tiles in a fixed row, a pinned agent tile, and layout saved in the doc. This replaces one herdr workspace and puts hc's protocol under real use before anything is built on it.
2. **Layout engine.** Columns, fold and unfold, minimum widths, auto-fold, pins, and the `Ctrl+B` keys (since replaced by the predictable layout).
3. **Spaces sidebar, status emitters, and agent-started tiles.**
4. **Viewer tile and nudge over hc.** With this, herdr can be closed for the trial.

## Done when

- A full workday on omarchy and another on the Mac, with herdr closed.
- The fold rules never surprised you: you could say what would fold before it did.
- Status across spaces told you which agent needed you without opening it.
- Tiles reattached by themselves after laptop sleep and network drops.

Each time you reopen herdr out of necessity, note why. That list becomes step 3.
