# Step 2 status: where we are

Status: built (2026-11-25), in trial. Spec: [slice-2-spec.md](./slice-2-spec.md). Tickets with implementer notes: `.scratch/client-shell/issues/01–13` (done), `14` (the trial, for you), and `15–18` (fixes from the trial's first grill: `Ctrl+B` prefix, program in shell titles, stale gateway, multi-box), `19–25` (from the second grill: clipboard, login shell, shell spaces, viewer comes back, agent width, small fixes, popups over the viewer) and `26` (trial 2, for you). Read this file first when you pick up step 2 or start step 3.

## What exists

| Part | Where | Notes |
|---|---|---|
| hc pin and install | `mise.toml` `HC_VERSION` (0.1.21), `scripts/install-hc.sh` | `scripts/install.sh <box>` installs shoji, hc, the claude hooks and the pi extension |
| hc adapter | `client/src/runtime/` (`runtime.ts` interface, `hc/` implementation, `connect.ts`) | Only `runtime/` knows hc; everything else uses the interface (ADR 0001) |
| Spaces, shared doc, attachment | `client/src/space/` | Shared state is the hc doc `shoji`; per-client state is `~/.config/shoji/<box>.json`, plus `.boxes.json` (the box list, collapse, new-space dirs, each box's last known spaces; ticket 18) |
| Layout engine | `client/src/layout/` | Pure TS, 7 rules from DESIGN.md; numbers in `limits.ts` |
| Keys | `client/src/keys/keymap.ts` | `Ctrl+B` then one key; `Ctrl+B ?` lists them |
| Renderer, main process | `client/src/renderer/`, `client/src/main/` | Viewer tiles are `WebContentsView`s (`main/viewers.ts`) |
| Status emitters | `src/hooks/claude-status.sh`, `src/claude-hooks.ts`, `src/pi/shoji-status.ts`, `src/pi-extension.ts` | OSC 7501; nothing outside an hc terminal |
| Gateway in hc | `client/src/space/gateway.ts`, `shoji gateway --supervise` in `src/cli.ts` | Terminal `shoji-gateway`, port 7717 forwarded on the same ssh |
| Nudge over hc | `src/nudge.ts`, `src/gateway.ts` | Waits for idle or done via `herdr-core events`, then `herdr-core send` |

Run it: see the README's "Client (step 2)" section. One window reaches several boxes (ticket 18): the list is the one remembered (+ box, × in the sidebar), else `local`; `SHOJI_BOX=local,oma` sets it for one run.

### Client environment variables

| Variable | Meaning |
|---|---|
| `SHOJI_BOX` | comma list of boxes, each an ssh host or `local`; overrides (and never rewrites) the remembered list. Unset: the remembered list, else `local` |
| `SHOJI_SSH` | ssh binary to use (tests use a fake) |
| `SHOJI_HC`, `SHOJI_HC_HOME`, `SHOJI_HC_KEEP` | hc binary, scratch hc home, keep a scratch core running (tests and local dev) |
| `SHOJI_AGENTS` | JSON override for how agent kinds are started |
| `SHOJI_CONFIG_DIR` | where per-client state goes (default `~/.config/shoji`) |
| `SHOJI_GATEWAY=off` | don't start the gateway terminal (most e2e specs) |
| `SHOJI_GATEWAY_PORT`, `SHOJI_GATEWAY_LOCAL_PORT` | gateway port on each box (7717), local forward port of the first ssh box (random per run by default; other ssh boxes always random) |
| `SHOJI_SPACE_VIEWER=off` | new spaces get no viewer tile |

## Findings worth keeping

These were learned while building and are not obvious from the code.

- **A claude hook can't open `/dev/tty`.** Claude starts each hook in a session with no terminal. The hook writes OSC 7501 to the tty of its nearest parent that has one (claude's pty). hc has no API to set a terminal's status from outside.
- **Claude 2.1.326 reports 7501 itself** in an hc terminal (it asks the terminal first). It also covers cases hooks miss, like Esc on a permission prompt. The hooks stand down once hc holds a report that isn't theirs. Never map Notification `idle_prompt` to blocked: hc then refuses `send`.
- **pi 0.85.1 doesn't report by itself.** The extension writes to pi's own stdout, which is the hc pty. It stays quiet in rpc/json mode or with piped stdout, so a pi run by another agent doesn't overwrite that agent's status.
- **hc 0.1.21 `send --if`** takes only `idle` or `working`; `--if idle` refuses a `done` terminal, so on done the gateway sends without `--if`. A plain send still refuses a blocked terminal.
- **`HC_TERMINAL_ID` in the environment makes hc act as that terminal.** A send made with it set arrives as `<hc from="t1">…</hc>`. Strip `HC_TERMINAL_ID`, `HC_SCOPE` and `HC_TERMINAL_SOCKET` before calling hc from the gateway.
- **hc terminal ids are per core** (`t7` exists on every core), so a review records the socket too.
- **A terminal started as `bash -lic 'exec pi'`** keeps that argv in hc, but after `exec` its pid and foreground are pi's. The adapter reports the exec'd program as its `argv` (`runtime/login-shell.ts`). hc's own `agent` field (from argv[0]) reads `bash`.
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
- Manual layout (drag, resize) and a settings menu: step 3, each to be grilled first.
- Two clients showing the same space fight over terminal sizes: hc keeps one size per terminal, so the last client to resize wins. Accepted; fine when they show different spaces.
- `/usr/bin/herdr` 0.8.2 can shadow a newer herdr on PATH on omarchy.
- Agent tiles start through the box's login shell (`$SHELL -lic 'exec …'`, ticket 20), so claude and pi need only be on the PATH a login shell sets. For bash, a login shell reads `.bashrc` only through `.bash_profile` or `.profile`, so the start script reads `.bashrc` itself when the program isn't found yet (once either way). Shell tiles are login shells too (`$SHELL -l -i`; bash only when a profile exists to read `.bashrc` through, else plain `bash -i`), so rc output still shows once. The keys e2e flake seen with `$SHELL -l` did not come back headless (10/10 keys, 5/5 full runs); it was with the display on and other windows open, not OSC 3008.
- A box's doc is schema 2 only while it holds a shell space (ticket 21); older clients can't write it then. Removing the last shell space drops it back to 1. A client from now on that finds a newer schema says so under that box in the sidebar; older ones fail silently on writes.

**Untested**
- Real ssh drops and laptop sleep (only a fake ssh in tests).
- Real claude or pi inside Shoji end to end; the nudge waiting out a half-typed draft.

**Code quality (judgement calls from the review)**
- Five copies of the hc binary lookup, and three different env-stripping rules. Pull these into one helper per side (root, client).
- e2e helpers: `prefix`, `createSpace` and the hc stop are in `e2e/app.ts` now; `spaceOf` is still per spec (each reads its own box).
- `client/src/renderer/main.ts` (~990 lines; the sidebar moved to `sidebar.ts` in ticket 18) still mixes tiles, search, keys, viewer and status; split it further before step 3 adds to it.
- `client/src/main/index.ts` knows hc details (path, `server stop`) that belong behind the adapter.
- Two Linux CI flakes: the root viewer test's Chromium launch, and the window sizing in `e2e/agents.spec.ts`.

## How to continue

- **During the trial:** follow ticket 14. Write down every time you reopen herdr, and why; that list becomes step 3 (DESIGN.md build order).
- **Safety rules for agents working here** (they held through all 13 tickets):
  - Run every herdr-core call in a scratch environment (temp HOME/XDG, `scratchHc` in `client/test/hc.ts`).
  - Strip `HERDR_*`/`HC_*` from child environments, and never install into the real HOME.
  - Kill processes by PID, never with a `pkill -f` pattern that can match your own shell.
- **Tests that need hc** skip without one. Locally, point `SHOJI_HC` at a pinned herdr-core to run them; CI installs it.
