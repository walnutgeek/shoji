# Shoji — Design

Status: agreed design (2026-11-15). Step 1 is built. Step 2 is built and in trial: spec in [docs/slice-2-spec.md](./docs/slice-2-spec.md), state and follow-ups in [docs/slice-2-status.md](./docs/slice-2-status.md). Terms are defined in [GLOSSARY.md](./GLOSSARY.md); key decisions are recorded in [docs/adr/](./docs/adr/).

## Why

The current setup is three side-by-side terminals: an agent TUI (claude or pi), fresh for looking things up, and bash for trying things out. All of it runs on remote boxes, reached over SSH and herdr.

Communication is lopsided. Dictation makes **human → agent** fast and dense. **Agent → human** is still walls of terminal text, even though people take in a picture, a diff, or a table much faster than they read prose. Some things agents build, like dashboards, prototypes, and diagrams, can't be used in a terminal at all.

The thesis: **humans talk, agents show.** The client solves three problems, in priority order:

1. **Attention routing.** Which agent needs me, and why?
2. **Decision compression.** Agents hand me a decision with options, not prose.
3. **Visual encoding.** Diagrams, tables, diffs, charts, and live apps instead of text.

## Shape

```
┌──────────┬────────────────────────────────────────────────────┐
│ Spaces   │  ┌────────────┬────────────┬─┬───────────────────┐ │
│ ● api  ⚑ │  │ agent TUI  │ bash       │l│ viewer            │ │
│ ○ infra  │  │ (pinned)   │ box-b      │o│ decision card r12 │ │
│ ◐ web    │  │            ├────────────┤g│ [A] [B ★] [C]     │ │
│          │  │            │ fresh      │s│                   │ │
│          │  └────────────┴────────────┴─┴───────────────────┘ │
└──────────┴────────────────────────────────────────────────────┘
               l o g s = the logs column, folded to a spine
```

- **Sidebar**: spaces, each showing its agent status and badges, with its full path as the row's tooltip. The footer stays at the bottom: `+ box`, `+ tile`, `?` (the key help) and the settings gear.
- **Main area**: the selected space's row of columns, the window's full height: there is no bar above it. A folded column is a **spine** in its place, with its tiles' names written along it. There are no tabs. With no space, it says to make one in the sidebar.
- **Window title**: `<name> · <full path> · <box> — Shoji`, the space's name only if you renamed it.
- **Tile titles**: an agent tile names its agent entry (`agent · claude-ultra`), in its header and on a spine; plain `agent` when the entry can't be known (one an agent started). A shell tile names the program running in it (`shell · fresh`).

## Layout rules

The rules must be predictable: you should be able to say what will happen before you resize, fold, unfold, add or drag. The full rules are in [.scratch/predictable-layout/spec.md](./.scratch/predictable-layout/spec.md); the decisions behind them are in [ADR 0005](./docs/adr/0005-shared-columns-per-client-folds.md).

1. **A row of columns.** A space's tiles form a row of columns. A column holds 1 to 3 tiles stacked top to bottom. There is no split tree.
2. **Columns are shared, folds are per client.** Every client sees the same columns, in the same order, with the same widths and heights. Which columns are folded, focus, use and badges are per client, because screen size drives folding.
3. **A column you fold stays folded** until you unfold it. It becomes a spine in its place in the row.
4. **Nothing moves unless it must.** When the row doesn't fit, the column farthest from the focused one **auto-folds**: unpinned columns first, then pinned ones, the rightmost on a tie. The focused column never auto-folds, and the space's agent tile is pinned by default. When there is room again, auto-folded columns come back in the reverse order. So shrinking and growing the window returns to the same layout.
5. **Fits** means every shown column at its minimum, plus spines and gaps, fits the width. A column's minimum is its floor, or more if you dragged it wider. Floors are a setting per client, since what fits depends on each client's screen and font: by default terminal 60 columns, viewer 640 px (allowed: 40 to 200 columns, 320 to 2000 px). A floor is a hard bottom: raising it never edits the shared doc, and a minimum you dragged below it counts again if the floor is lowered. Height never folds anything: a short window squeezes stacked tiles.
6. **A new tile** of yours is a new column right of the focused column, focused. Stacking happens only when you drag a tile into a column. The **+ tile dialog** (the footer's `+ tile`, or `Ctrl+B A`) shows the place before you choose: it opens over the focused column's right edge, shifted if needed to stay in the window, and a line like a drop's marks the gap the new column goes in. With no tiles it opens in the centre, with no line. It is one flat list, each row with its key: the space's own agent entry first and preselected (`a`), the box's other entries (`1`–`9` number the agents in list order), a shell (`s`) and a viewer (`v`). `Ctrl+B a`, `s` and `v` add one without it; in a shell space, which has no agent of its own, `Ctrl+B a` opens it.
7. **Widths are yours to set.** Columns share the width equally. Dragging a column's edge wider sets its minimum, and stops before anything would have to fold; narrower sets its maximum. A double-click clears both. The inspector edits them as numbers, in the column's unit, each with its own reset: a minimum above the maximum raises the maximum, a maximum below the minimum lowers the minimum, neither goes below this client's floor (a minimum at the floor clears it), and an empty maximum is none. Unlike a drag, a typed minimum that doesn't fit is allowed: the other columns auto-fold to make room.
8. **Agents never fold anything.** A column an agent starts appears if the row fits with it shown. Otherwise it lands auto-folded with a badge, and comes back when there is room.
9. **Agents never take keyboard focus.**
10. **A finished tile stays** until you close it. When a terminal tile's program ends, however it ends (an exit, a crash, a kill, or its terminal gone from the box), the **finished strip** appears under its last screen, on every client: `Agent exited (0) · [Resume session] [New session] [Close]`, or `[New shell] [Close]` in a shell tile. Not while the box is reconnecting. It never takes focus, and only prefix keys act on it, since a program can end while you type: `Ctrl+B r` resume the session, or a new shell in a shell tile, `Ctrl+B R` new session, `Ctrl+B x` close. Starting again keeps the tile, with its id, place, width and pin: a new terminal runs the tile's own agent entry, or the shell, in the space's directory, and the old one is removed once the new one is in the doc. The first client wins; another's new terminal is ended. If the start fails, the old screen stays and the strip says why. An entry the box no longer lists, or one that isn't known (an agent that another agent started, or one added by hand that could be several entries), offers only Close: the wrong agent is never started.
    - **Resume session** goes on with exactly the session that ran in that tile (not the directory's latest, which can be another tile's): the entry's command with `--resume <id>` (claude) or `--session <id>` (pi). The claude hook and the pi extension keep the id on their terminal as an hc label, which outlives the program. When it isn't known (hooks from before this, or the terminal is gone from its box), the agent's own list of sessions opens (`--resume`). An entry of kind `other` has no Resume.

## Spaces and machines

- A space has a **home machine**, where its agent runs. Any tile may target any machine, e.g. bash on the box where a service runs. Tiles are addressed like `box/t7`.
- Layout state is split:
  - **Shared across clients** (stored on the home machine): which tiles exist and their pin flags, and the columns: their order, their tiles, height shares and width limits.
  - **Per client**: which columns are folded or auto-folded, focus, last use and badges, because screen size drives folding; and settings, such as the floors.
- fresh and bash are ordinary terminal tiles. Over time, a `code` artifact (file plus line range, highlighted) lets agents point at code without you navigating to it.

## Viewer behaviour

- **A new version of the same artifact** reloads in place and keeps the scroll position.
- **A different artifact** opens in a new **viewer tab** (at most three, in a one-line strip). The tab is selected unless you used the viewer in the last 10 s; otherwise it opens behind, with a dot. When a fourth is needed, one tab goes to **history**: an answered review first, then a plain artifact, then a pending review, the least recently used first within each ([ADR 0006](./docs/adr/0006-viewer-tabs-in-gateway-page.md)).
- **Pending reviews** are listed in the viewer's history drawer until answered. A **buried review** (pending, but not in a tab) is counted on the history button, so it stays in sight.
- **Links into a viewer**: the viewer page opens `#open=<gateway path>` (an artifact) or `#server=<port>&path=…&label=…&url=…` (a box server) as a selected tab, without a reload. Only artifacts and box servers open in a tab; any other link goes to the everyday browser.
- **A terminal link to an artifact** (`http://127.0.0.1:<port>/a/<project>/<slug>/…`, on the port this machine reaches the box's gateway on or the one `show` on the box prints) opens that way in the terminal's space: in its viewer, or the one you used last of several, unfolded and focused. With no viewer, a viewer tile is added next to the terminal.
- **A terminal link to a box server** (`http://localhost`, `127.0.0.1` or `[::1]`, at any port but the box gateway's own two) opens the same way, as a `<box>:<port>` tab through the gateway's proxy (ADR 0007), on every box, `local` included. The artifact rule is checked first. A hostname, a tailnet address or an `https://` link still goes to the everyday browser.
- **Back, forward and refresh in a box server tab**: ← → ↻ at the strip's right end, and the browser keys (Cmd+[ / Cmd+] / Cmd+R on macOS, Alt+← / Alt+→ / Ctrl+R and F5 on Linux) while the viewer is focused. Each box server tab has its own list of pages, kept by the client, so back never moves another tab; the tab reopens at the page it was on after an outage or a gateway rebuild. Artifact tabs get none of this: their keys reach the page. A plain browser viewer (from `show`, with no client) has no buttons ([ADR 0006](./docs/adr/0006-viewer-tabs-in-gateway-page.md)).
- **A new review brings the viewer back** when it is folded or closed, as a column the agent asked for (layout rule 8): a viewer you folded unfolds in its place if the row fits with it shown, and a closed one opens again as a new column right of the agent's. With no room it stays folded, or opens auto-folded, with a badge. It never takes focus (rule 9) and never folds another column. A new artifact without a review only badges a folded viewer's name on its spine and the space's sidebar row. Only a client showing the space acts. Another space gets a sidebar badge, and its viewer comes back when you show it.
- **One viewer per space** by default. An agent may ask for more, under the same layout rules.
- What an agent can do with a viewer: **navigate** it (show, scroll to an anchor, highlight) and **receive feedback** from it. It cannot observe your viewer. To check that its own artifact renders, it runs headless Playwright on its own box.
- Viewers are **isolated**: separate storage and cookies, no access to your everyday browser profile.

## Feedback path

- `show --review` blocks until you answer, or the agent calls `show --await <id>` later. Either way the answer arrives as command output, which is the clean path for decision cards.
- Feedback nobody is waiting for (comments, selections) is queued at the gateway, and the agent gets a **nudge** typed into its terminal, e.g. `review r12 answered`. Long text is never pasted into the prompt.

## Artifacts and the kit

Agents are taught the kit through a skill. Templates, in priority order:

1. **Decision card**: options, a recommendation, pick buttons. This is where decision compression happens.
2. **Diff walkthrough**: annotated, stepwise changes.
3. **Comparison table** / decision matrix.
4. **Diagram**: mermaid or SVG (architecture, dependencies, plans and design trees).
5. **Mini-deck**: a few slides for presenting a change or a finding.
6. **Code at location.**
7. **Freeform HTML**: the escape hatch.

Consistent templates are what make visuals faster than reading: you learn where to look.

Lifecycle:
- **Static artifacts** persist per task (dated directory, versioned on re-show).
- **Live artifacts** (e.g. streamlit) have an idle TTL. When one is stopped, it leaves a static snapshot.

## Architecture

```
 daily driver (macOS / Linux)                      remote box (Linux, later Darwin)
┌──────────────────────────────┐   one SSH conn   ┌─────────────────────────────────┐
│ Electron client              │◀───────────────▶│ hc (herdr-core)                 │
│  • layout engine (columns)   │  hc protocol     │  • terminals: claude, pi, bash  │
│  • xterm.js terminal tiles   │  over stdio      │  • status via OSC 7501          │
│  • viewer = WebContentsView  │                  │  • doc: shared layout           │
│    per tile, own partition   │  port-forward    │ gateway (runs as hc terminal)   │
│  • runtime adapter ─ hc impl │◀───────────────▶│  • static + live artifacts      │
└──────────────────────────────┘  HTTP            │  • reviews, feedback queue      │
                                                  │ `show` CLI ◀── agents           │
                                                  └─────────────────────────────────┘
```

### Terminal runtime: hc, behind an adapter

hc already provides the hard parts:
- terminals that survive disconnects and runtime restarts
- `ssh box hc connect` (JSON-RPC over stdio)
- multi-machine merging with `box/t7` addresses
- attach with first paint and flow control
- one event stream
- versioned `doc` storage
- builds for Linux, macOS, and Windows

Risks: it is a 0.x preview, it changes every few days, and it has one maintainer. So the client talks to a **runtime adapter**, and hc is its first implementation.

- The client stores its layout in **its own `doc` key**, not herdr-app's unpublished `herdr-app` document.
- The TypeScript hc client is generated from hc's OpenRPC schema, plus hand-written binary frame handling (about 7 frame kinds).

Rejected:
- **Extending herdr-app.** Its mods cannot use HTML or a web view, its layout model is tabs and splits, and its core changes are tightly gated.
- **The original herdr server.** It streams its own redrawn screen rather than the program's output, its split-tree model fights this layout model, and it is in maintenance mode. (It can now be driven over SSH, so "local socket only" no longer applies.)
- **Our own runtime.** It would rebuild exactly what hc already does.

### Agent status

Status comes from small emitters that report it in the OSC 7501 protocol: a claude hook and a pi extension. The same two keep the agent's session id on its terminal, for resuming it (Layout rules, 10). Screen-scraping detection like original herdr's is added only if we adopt an agent we can't hook.

### Client: Electron

Isolated, controllable, embedded browsers are first-class on every OS only in Electron (`WebContentsView` with a session partition per viewer). The viewer is the reason the app exists.

Rejected:
- **Tauri.** It uses the system webview, which is weak on Linux (WebKitGTK).
- **Native GPUI/egui.** No web view.
- **A plain web app in a browser window.** Weaker sandboxing and navigation control for embedding live servers.

### Gateway

- One gateway per box, **run as an hc terminal** so hc supervises it.
- It is reached through a port-forward on the **same SSH connection** as hc.
- Only the client talks to it.
- It proxies **box servers**: `http://p<port>.localhost:<gateway port>/…` reaches the box's own loopback `<port>`, websockets included (ADR 0007).
- Agents use a single CLI: `show <path|url> [--review] [--await <id>]`, taught via the kit skill.

### Security

- hc's socket is effectively a shell for the account it runs as. The gateway adds no new trust boundary beyond SSH.
- Viewers never share storage with your everyday browser.
- Agent-authored artifacts are untrusted content rendered in a sandboxed partition.

## Environment (as of 2026-11-15)

- **Remote boxes**:
  - today: Linux (omarchy, ubuntu, debian)
  - possibly soon: a Darwin box
- **Daily driver**: omarchy (Hyprland).
  - Installed: chromium, brave, tailscale, herdr 0.8.2 (latest release is 0.9.5), pi, claude, uv.
  - Not installed: hc, mosh, streamlit.
- **Don't assume the viewer is a Hyprland tile.** The client must run on macOS and Linux.

## Open questions

- How long a live artifact may sit idle before it is stopped, and where artifact directories live on the box.
- The exact `show` CLI: flags, review ids, the format of feedback.
- Whether agents may ever fold columns the user hasn't touched for N minutes (deferred; layout rule 8 forbids it for now).

## Out of scope for v1

- **Mobile.** Keep using `herdr --remote` or `hc attach` over SSH. The gateway is plain HTTP, so a phone browser could open artifacts and answer reviews later.
- **Windows client.** It comes after macOS and Linux.
- **Screen-scraped agent status.**

## Build order

1. **Prove the thesis** ([spec](./docs/slice-1-spec.md)). Build the gateway, the `show` CLI, and the decision-card and diff templates. View them in an isolated Chromium app window (`--app`, own `--user-data-dir`) next to today's herdr/terminal setup. Question: does visual push plus click-back beat reading?
2. **Client shell** ([spec](./docs/slice-2-spec.md)). Electron with spaces, the fold rules, xterm.js tiles, and viewer tiles, on top of the hc adapter, plus the claude and pi status emitters and the nudge over hc. Question: can it replace herdr for a full workday?
3. Badges, multi-viewer, viewer tabs and history in the viewer's page (ADR 0006, which keeps the chrome in the page rather than moving it out), the predictable layout (columns, spines, dragging; [spec](./.scratch/predictable-layout/spec.md)), multiple boxes per window, and the code-at-location artifact, plus whatever made you reopen herdr during the step 2 trial.

## Sources

- Research note: `../ppxty_data/skills-and-prompts/2026-11-11_herdr-vs-hc-herdrapp-it-seems-like-direction-is-steer-away-f.md`
- herdr-core: protocol in `schema/README.md`, `docs/machines.md`, `docs/security.md`, `crates/herdr-core/src/SKILL.md` (github.com/herdrdev/herdr-core)
- herdr-app mod limits: `defaults/AGENTS.md`; backend split: issue #63 (github.com/herdrdev/herdr-app)
- Reusable Rust protocol code: followcat/hc-tui `crates/hc-proto`
