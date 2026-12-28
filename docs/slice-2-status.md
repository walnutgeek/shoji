# Step 2 status: where we are

Status: built (2026-11-25); trial 1 done (ticket 14, closed 2026-11-27); fixes 15–28 built and merged (2026-11-28); **trial 2 next (ticket 26, for you)**. The predictable layout (manual layout) built and merged (2026-12-04), its trial is ticket 08 in `.scratch/predictable-layout/issues/`. Spec: [slice-2-spec.md](./slice-2-spec.md). Tickets with implementer notes, all in `.scratch/client-shell/issues/`:
- `01–13`: the step 2 build.
- `14`: trial 1 and its two grills (outcomes at the end of the file).
- `15–18` (grill 1): `Ctrl+B` prefix, program in shell titles, stale gateway (build id), multi-box.
- `19–25` (grill 2): OSC 52 clipboard, login-shell start, shell spaces and the `Ctrl+B A` picker, a review brings the viewer back, agent width cap, chevron/search/restore, popup snapshots.
- `27–28` (grill 3): per-box `box.json` agent entries; claude account, plan, login end and usage in the picker.
- `26`: trial 2's hand test plan, for you.
- The predictable layout: spec, decisions and tickets 01–08 in `.scratch/predictable-layout/`. It replaces the fold rules trial 2 lists (ticket 26's fold-rule items are superseded by its ticket 08).

Read this file first when you pick up step 2 or start step 3.

## What exists

| Part | Where | Notes |
|---|---|---|
| hc pin and install | `mise.toml` `HC_VERSION` (0.1.21), `scripts/install-hc.sh` | `scripts/install.sh <box>` installs shoji, hc, the claude hooks and the pi extension |
| hc adapter | `client/src/runtime/` (`runtime.ts` interface, `hc/` implementation, `connect.ts`) | Only `runtime/` knows hc; everything else uses the interface (ADR 0001) |
| Spaces, shared doc, attachment | `client/src/space/` | Shared state is the hc doc `shoji`; per-client state is `~/.config/shoji/<box>.json`, plus `.boxes.json` (the box list, collapse, new-space dirs, each box's last known spaces; ticket 18) |
| Layout engine | `client/src/layout/` | Pure TS: `columns.ts` (the rules), `follow.ts`, `edges.ts`, `drop.ts`, `inspect.ts`; numbers in `limits.ts`. Rules in DESIGN.md and the predictable layout spec |
| Keys | `client/src/keys/keymap.ts` | `Ctrl+B` then one key; `Ctrl+B ?` lists them |
| Renderer, main process | `client/src/renderer/`, `client/src/main/` | Viewer tiles are `WebContentsView`s (`main/viewers.ts`) |
| Status emitters | `src/hooks/claude-status.sh`, `src/claude-hooks.ts`, `src/pi/shoji-status.ts`, `src/pi-extension.ts` | OSC 7501; nothing outside an hc terminal |
| Gateway in hc | `client/src/space/gateway.ts`, `shoji gateway --supervise` in `src/cli.ts` | Terminal `shoji-gateway`, port 7717 forwarded on the same ssh |
| Nudge over hc | `src/nudge.ts`, `src/gateway.ts` | Waits for idle or done via `herdr-core events`, then `herdr-core send` |

Run it: see [docs/install.md](install.md#from-a-checkout). One window reaches several boxes (ticket 18): the list is the one remembered (+ box, × in the sidebar), else `local`; `SHOJI_BOX=local,oma` sets it for one run.

### Client environment variables

| Variable | Meaning |
|---|---|
| `SHOJI_BOX` | comma list of boxes, each an ssh host or `local`; overrides (and never rewrites) the remembered list. Unset: the remembered list, else `local` |
| `SHOJI_SSH` | ssh binary to use (tests use a fake) |
| `SHOJI_HC`, `SHOJI_HC_HOME`, `SHOJI_HC_KEEP` | hc binary, scratch hc home, keep a scratch core running (tests and local dev) |
| `SHOJI_AGENTS` | dev/test override: JSON, the program per kind (`{"claude":[…],"pi":[…]}`) for entries that give no `command`; set, a box without `box.json` offers both kinds without asking its login shell |
| `SHOJI_CONFIG_DIR` | where per-client state goes (default `~/.config/shoji`) |
| `SHOJI_GATEWAY=off` | don't start the gateway terminal (most e2e specs) |
| `SHOJI_GATEWAY_PORT`, `SHOJI_GATEWAY_LOCAL_PORT` | gateway port on each box (7717), local forward port of the first ssh box (random per run by default; other ssh boxes always random) |
| `SHOJI_SPACE_VIEWER=off` | new spaces get no viewer tile |

### Per-box config: `~/.config/shoji/box.json` (ticket 27)

This file lives on the box, not the client. Its one key so far, `agents`, lists the box's **agent entries**. [docs/client.md](client.md) has the full table. Example:

```json
{ "agents": [
    { "name": "claude", "kind": "claude" },
    { "name": "claude-ultra", "kind": "claude", "env": { "CLAUDE_CONFIG_DIR": "~/.claude-ultra" }, "note": "renews 12 Dec" },
    { "name": "aider", "kind": "other", "command": ["aider", "--no-auto-commits"] } ] }
```

- **Fields:** `name` (unique, not `shell`), `kind` (`claude` | `pi` | `other`: the status integration), `command` (argv; defaults to the kind's program), `env` (for the agent's process only; `~` is the box's home; never logged), `note` (shown in the + tile dialog).
- **No file:** claude and pi are detected through the login shell, once per connection. `shell` is always offered.
- **A bad file:** a warning under the box names every problem, and the box falls back to detection.
- **Code:** `space/agents.ts` (pure: parse, detect, start, + tile dialog row), `space/box-agents.ts` (reading and polling), `BoxRuntime.home`/`readFile`/`findPrograms`/`RunOptions.env` in the adapter.

## Findings worth keeping

These were learned while building and are not obvious from the code.

- **A claude hook can't open `/dev/tty`.** Claude starts each hook in a session with no terminal. The hook writes OSC 7501 to the tty of its nearest parent that has one (claude's pty). hc has no API to set a terminal's status from outside.
- **Claude 2.1.326 reports 7501 itself** in an hc terminal (it asks the terminal first). It also covers cases hooks miss, like Esc on a permission prompt. The hooks stand down once hc holds a report that isn't theirs. Never map Notification `idle_prompt` to blocked: hc then refuses `send`.
- **pi 0.85.1 doesn't report by itself.** The extension writes to pi's own stdout, which is the hc pty. It stays quiet in rpc/json mode or with piped stdout, so a pi run by another agent doesn't overwrite that agent's status.
- **hc 0.1.21 `send --if`** takes only `idle` or `working`; `--if idle` refuses a `done` terminal, so on done the gateway sends without `--if`. A plain send still refuses a blocked terminal.
- **`HC_TERMINAL_ID` in the environment makes hc act as that terminal.** A send made with it set arrives as `<hc from="t1">…</hc>`. Strip `HC_TERMINAL_ID`, `HC_SCOPE` and `HC_TERMINAL_SOCKET` before calling hc from the gateway.
- **hc terminal ids are per core** (`t7` exists on every core), so a review records the socket too.
- **A terminal started as `bash -lic 'exec pi'`** keeps that argv in hc, but after `exec` its pid and foreground are pi's. The adapter reports the exec'd program as its `argv` (`runtime/login-shell.ts`). hc's own `agent` field (from argv[0]) reads `bash`.
- **hc 0.1.21's `terminal.run` takes an `env` object,** set on top of the core's environment and kept out of the terminal's argv (so out of `hc ls`). Agent entries' env goes there, not into the login-shell script. `file.read` reads a file by absolute path (`not_found` when there is none; relative paths start at the core's cwd, not HOME), so the client asks `$HOME` once with `machine.exec`. hc has no file watch: `box.json` is polled every 5 s and on each reconnect. `rpc.discover` returns the whole OpenRPC schema, which is how these were found.
- **An entry with its own `CLAUDE_CONFIG_DIR` doesn't read `~/.claude/settings.json`.** So `shoji install-claude-hooks`, which `install.sh` runs, also installs the hooks into the `CLAUDE_CONFIG_DIR` of each claude entry in the box's `~/.config/shoji/box.json` (ticket 28). Rerun install after adding such an entry. Until then, claude's own OSC 7501 reports still give its status (see above).
- **`claude -p /usage` makes no model request** (ticket 28). Its plan bars come from a usage endpoint that is rate limited, so accounts are checked every 10 minutes, not more often. Logged out, it prints only the session block, in about 2 s. `claude auth status` exits 1 when logged out. hc's `machine.exec` takes `env`, so the checks run with the entry's env through the login shell (`BoxRuntime.exec`'s `loginShell` and `env`).
- **hc shrinks a terminal to 200x120 when its last viewer detaches,** which can redraw wrapped prompts. That's why the previous space stays attached (`KEEP_PREVIOUS_SPACES = 1`) and e2e shells use `PS1='$ '`.
- **Attach a tile only once it's laid out and sized.** Attaching at 80x24 first hard-wraps lines.
- **macOS:** socket paths must be short (`/tmp`, see `shortTempDir`). The CI screen is 1024x679, so e2e windows are sized from the minimums. A macOS runner may never make the window active, so Chromium focus can't be asserted there.
- **The gateway supervisor waits on a gateway it didn't start only if it is the same build.** Before ticket 17 it waited on any gateway of its home, and a Nov 20 gateway outlived a reinstall and served viewer pages without the project filter. Now `/api/health` reports a build id, baked in by `scripts/build.ts` (commit, `-dirty`, build time; `dev` from source; see `src/build.ts`). The supervisor and `show` (`ensureGateway`) stop a gateway of another build, or one that reports no build: SIGTERM, then SIGKILL after 5 s, by pid. Then they start their own. The supervisor compares the gateway against the build of the binary on disk, not its own. A `show --await` in progress follows the new gateway, or exits 2 and is nudged later. Viewer pages reload when they reconnect to a gateway of a new build.

## Known issues and follow-ups

From the final review (`102d78b`) and the build. None blocks the trial.

**Behaviour**
- The forwarded local port is fixed for a client run. If another program takes it, reconnects fail forever with no fallback.
- Viewer tiles show only the window banner while disconnected, not their own "reconnecting" overlay.
- An agent-started tile seen for the first time in a space with no saved layout counts as used.
- The Unplaced list shows every hc terminal already on the box, labelled by its start command, with no dismiss.
- A Shoji client older than `3b826ab` drops viewer tiles when it saves the doc. Keep every client on the same version.
- A gateway that hangs without exiting isn't restarted.
- The viewer page is cramped at 640 px (its sidebar stacks over the card). Its layout is step 3.
- Config for removed spaces is never pruned. Removing a space while another client edits it can race.
- Readline's back-char (`Ctrl+B`) is the prefix now: press it twice to send it.
- A settings menu: step 3, to be grilled first. Manual layout (drag, resize) is done: the predictable layout.
- Two clients showing the same space fight over terminal sizes: hc keeps one size per terminal, so the last client to resize wins. Accepted; fine when they show different spaces.
- `/usr/bin/herdr` 0.8.2 can shadow a newer herdr on PATH on omarchy.
- Agent tiles start through the box's login shell (`$SHELL -lic 'exec …'`, ticket 20), so claude and pi need only be on the PATH a login shell sets. For bash, a login shell reads `.bashrc` only through `.bash_profile` or `.profile`, so the start script reads `.bashrc` itself when the program isn't found yet (once either way). Shell tiles are login shells too (`$SHELL -l -i`; bash only when a profile exists to read `.bashrc` through, else plain `bash -i`), so rc output still shows once. The keys e2e flake seen with `$SHELL -l` did not come back headless (10/10 keys, 5/5 full runs); it was with the display on and other windows open, not OSC 3008.
- A box's doc is schema 2 only while a space's agent is neither `claude` nor `pi` (a shell space, ticket 21, or another agent entry, ticket 27); older clients can't write it then. Removing the last such space drops it back to 1. A client from now on that finds a newer schema says so under that box in the sidebar; older ones fail silently on writes. A schema 2 client from before ticket 27 shows a space of an entry it doesn't know as a shell space.
- **Schema 3** (the predictable layout): a box's doc goes to 3 the first time a client from now on writes a space's columns, which it does on opening any space. It never goes back down. Older clients from ticket 21 on show the "saved by a newer Shoji" notice and can't write; ones from before 21 fail silently on writes. Update every machine together.

- A plain artifact (no review) shown while a box's gateway feed is down is missed (it would only badge). A review still pending at client start reopens a closed viewer once per run (the seen list isn't saved).
- Two agent entries with the same command can't be told apart by argv, so a re-placed tile's usage badge follows its space's entry.
- A wrapper entry whose inner program is on PATH only through `.bashrc` isn't found; a wrapper needs `check` for account checks ([docs/client.md](client.md)).
- × forgets a box without asking, and leaves its layout file behind.
- An OSC 52 copy from a tile in a space you aren't looking at still writes and shows the banner.
- A plain-text question from claude or pi shows **done**, not blocked (grill 2, r12 revisited). If done gets missed in practice, make done more visible.
- macOS: whether two `CLAUDE_CONFIG_DIR` logins stay separate in the Keychain is unchecked (ticket 26 has the check).

**Step 3 backlog (each to be grilled first)**
- ~~Manual layout: drag a tile into another column or stack, resize column boundaries.~~ Done: the predictable layout (2026-12-04).
- A settings menu (client side; box side is `box.json`, ticket 27).
- Whatever trial 2 (ticket 26) turns up.

**Untested**
- Real ssh drops and laptop sleep (only a fake ssh in tests).
- Real claude or pi inside Shoji end to end; the nudge waiting out a half-typed draft.
- The restored window position (ticket 24) only in unit tests; e2e resizes every window.
- One `client/test/spaces.test.ts` close-check test failed once and passed on rerun (seen in the 27/28 review fixes).

**Code quality (judgement calls from the review)**
- Five copies of the hc binary lookup, and three different env-stripping rules. Pull these into one helper per side (root, client). The client's env rule is now one, `isHcVar` in `runtime/runtime.ts` (review of 27/28); the root's are still apart.
- e2e helpers: `prefix`, `createSpace` and the hc stop are in `e2e/app.ts` now; `spaceOf` is still per spec (each reads its own box).
- `client/src/renderer/main.ts` (~1600 lines; the sidebar moved to `sidebar.ts` in ticket 18, the agent bits to `agent-ui.ts` and the picker (now the + tile dialog, `tile-dialog.ts`) in 27/28, edges, drags and the inspector to `edges.ts`, `drag.ts` and `inspector.ts` in the predictable layout) still mixes tiles, search, keys, viewer and status; split it further before step 3 adds to it.
- `client/src/main/index.ts` knows hc details (path, `server stop`) that belong behind the adapter.
- Two Linux CI flakes: the root viewer test's Chromium launch, and the window sizing in `e2e/agents.spec.ts`.

## How to continue

- **During the trial:** follow ticket 26 (ticket 14 is closed). Write down every time you reopen herdr, and why; that list becomes step 3 (DESIGN.md build order).
- **This box (omarchy, `local`)** has a `~/.config/shoji/box.json` (2026-11-28): entries `claude`, `claude-ultra` (`CLAUDE_CONFIG_DIR=~/.claude-ultra`) and `pi`. Run `scripts/install.sh local` so `~/.claude-ultra` gets the status hooks too (not done yet).
- **Install on every machine before** making a shell space or a non-default agent entry: older clients stop saving a schema 2 doc. The same for opening any space with the predictable layout: it writes schema 3.
- **Run e2e headless:** `cd client && env -u DISPLAY -u WAYLAND_DISPLAY bun run test:e2e` (63 pass at `5312905`). With the display on (Hyprland, 1.5x), other Electron windows cause random sizing and focus failures, and two specs fail on scaling.
- **How the last rounds were built:** a grill per batch of trial notes (rounds of numbered questions with a recommendation each), tickets written from the outcome, then one subagent per ticket in its own git worktree, merged one by one, then a two-axis review (standards, spec) and one fix pass. Worktree agents may start from an older commit: tell them to `git merge --ff-only main` first.
- **Safety rules for agents working here** (they held through all 13 tickets):
  - Run every herdr-core call in a scratch environment (temp HOME/XDG, `scratchHc` in `client/test/hc.ts`).
  - Strip `HERDR_*`/`HC_*` from child environments, and never install into the real HOME.
  - Kill processes by PID, never with a `pkill -f` pattern that can match your own shell.
- **Tests that need hc** skip without one. Locally, point `SHOJI_HC` at a pinned herdr-core to run them; CI installs it.
