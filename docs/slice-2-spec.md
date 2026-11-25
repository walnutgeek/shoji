# Step 2 spec: the client shell

Status: agreed (2026-11-24). Part of [DESIGN.md](../DESIGN.md) build step 2. Terms are defined in [GLOSSARY.md](../GLOSSARY.md). It builds on [step 1](./slice-1-spec.md), whose gateway, `show` CLI and viewer page stay as they are.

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

## Spaces and layout state

- **A space is a project**: a box, a directory, and an agent kind (claude or pi).
  - Creating one opens a pinned agent tile in that directory, plus a viewer tile.
  - The space's project name is the one the gateway uses (the git top-level basename), so its viewer and its reviews line up.
- **Shared state** lives in one hc doc named `shoji` on the box. It holds:
  - the spaces
  - each space's tiles: id, type, hc terminal, order, pinned flag
  - the unplaced list (see Agent-started tiles)

  Writes use `doc.set` with the version just read. On `conflict` the client re-reads, applies its change again, and retries. Every client on that box sees `doc` events and updates live.
- **Per-client state** lives in `~/.config/shoji/<box>.json`: which tiles are folded, focus, column widths, and when you last used each tile (for LRU). Folding stays per screen, as the design says.
- **Attachment:** only the visible space's tiles are attached. Switching spaces detaches the old ones and reattaches the new, and hc's first paint restores screen and history. Status for every space keeps arriving through events. If switching feels slow, the last-used space stays attached too.

## Tiles

| Type | Runs | Minimum width |
|---|---|---|
| agent | claude or pi | 90 cols |
| shell | bash, fresh, or any command | 80 cols |
| viewer | the step 1 viewer page for this space's project | 640 px |

- A column stacks at most **3** tiles, each at least **12 rows** high. If a fourth won't fit, the column takes fewer.
- These numbers live in one config file (`client/src/layout/limits.ts`), so trial adjustments don't touch the rules.
- **Terminal tiles** use xterm.js with the WebGL renderer, attached to an hc terminal. Scrollback, selection and search are xterm's own, because hc streams the program's real output.
- **Viewer tile**:
  - A `WebContentsView` with its own session partition, loading the step 1 viewer page with `?project=<space project>` through the forwarded gateway port.
  - The page keeps its sidebar, follow mode and history in step 2. Moving that chrome into the strip and badges is step 3.
- **Close** removes the tile and ends its hc terminal. If a program other than the shell is still running, it asks first.
- **Fold** hides a tile without ending it.
- **A finished terminal** (its program exited) stays as a tile showing the exit status until you close it.
- **Quitting the client** ends nothing. hc keeps every terminal running.

## Layout engine

A pure TypeScript module (`client/src/layout/`) with no DOM or Electron imports. It applies the seven layout rules in [DESIGN.md](../DESIGN.md#layout-rules):

1. **Row of columns.** Tiles form a row of columns, with no split tree.
2. **New tiles** are inserted next to the focused tile.
3. **Auto-fold.** When the visible tiles' minimum widths exceed the window, it folds the least recently used unpinned tile, and repeats until everything fits.
4. **Only your actions count as use**: focus, typing, clicks, scrolling. Agent output never does.
5. **Never auto-folded:** pinned tiles and the focused tile.
6. **Agents fold nothing.** A tile an agent starts opens visible if it fits, otherwise folded with a badge.
7. **Agents never take focus.**

**Strip:** every tile in the space, visible ones highlighted, folded ones dimmed, badged ones marked. Clicking a folded tile unfolds it, which may auto-fold others under rule 3.

**Keys** use the `Ctrl+Space` prefix, the same as herdr, followed by one key:
- move focus
- new agent tile
- new shell tile
- new viewer tile
- fold or unfold
- pin
- close
- next or previous space
- jump to space 1–9

Nothing in this set reaches the terminal.

## Agent-started tiles

- A terminal an agent starts with `hc run` (a sub-agent, a dev server, a test watcher) has that agent as its hc `parent`. It joins the parent's space as a tile next to the parent, following rule 6.
- Terminals with no parent in any space go into the box's **unplaced** list in the sidebar, for example ones you start from a shell outside Shoji. From there you add them to a space by hand.

## Status

Status emitters move into this step from step 3, because herdr shows status today and losing it would be a regression.

- **claude**: hooks in `~/.claude/settings.json` emit OSC 7501:

  | Hook | Status |
  |---|---|
  | `SessionStart` | idle |
  | `UserPromptSubmit` | working |
  | `Notification` (permission prompt) | blocked |
  | `Stop` | done |

- **pi**: an extension in `~/.pi/agent/extensions/` that emits the same states.
- **Where they write:**
  - The sequence goes to the agent's terminal (`/dev/tty`).
  - Whether a claude hook process can reach the TUI's terminal that way is checked first in milestone 3. If it can't, the hooks set status through hc's API instead.
  - Outside an hc terminal (`HC_TERMINAL_ID` unset) the emitters do nothing, so herdr panes are unaffected.
- `scripts/install.sh` installs both, next to the kit skill.
- **Sidebar:** each space shows the most urgent status of its agents, in the order blocked > done > working > idle. A tile's status also appears on it and in the strip.

## Nudge over hc

- `show --review` also records `HC_TERMINAL_ID` when it's set.
- **When a review is answered and no `show --await` is listening:**
  - For an hc terminal, the gateway waits for its first `idle` or `done` status event. Then it runs `hc send <terminal> "shoji: r12 answered — run: show --await r12" --if idle`.
  - `hc send` holds off while you have an unfinished draft in that terminal (`draft_wait`, 60 s after your last key). This settles the design's open question about colliding with dictation.
  - The herdr path from step 1 stays for agents still in herdr panes.
- The gateway picks the `hc` binary itself, never from a request, for the same reason as the herdr binary in step 1.

## Testing

- **Layout engine:** unit tests for every layout rule and the cases between them: unfold forcing a fold, window shrink, a pinned tile that alone exceeds the window, agent tiles landing folded. Predictability is earned here, so this module gets the most tests.
- **hc adapter:** tested against a real hc at the pinned version, installed in CI on Linux and macOS. The cases are connect, run, attach and first paint, input, resize, a `doc.set` conflict, `missed` resync, and a dropped connection.
- **Electron smoke test** with Playwright's Electron support: open a space, type into a shell tile, `show card --review` from it, click a pick in the viewer tile, and check the answer.
- The existing step 1 suites keep running.

## Milestones

Each milestone is usable on its own.

1. **hc adapter and one space.** Terminal tiles in a fixed row, a pinned agent tile, and layout saved in the doc. This replaces one herdr workspace and puts hc's protocol under real use before anything is built on it.
2. **Layout engine.** Columns, the strip, fold and unfold, minimum widths, LRU auto-fold, pins, and the `Ctrl+Space` keys.
3. **Spaces sidebar, status emitters, and agent-started tiles.**
4. **Viewer tile and nudge over hc.** With this, herdr can be closed for the trial.

## Done when

- A full workday on omarchy and another on the Mac, with herdr closed.
- The fold rules never surprised you: you could say what would fold before it did.
- Status across spaces told you which agent needed you without opening it.
- Tiles reattached by themselves after laptop sleep and network drops.

Each time you reopen herdr out of necessity, note why. That list becomes step 3.
