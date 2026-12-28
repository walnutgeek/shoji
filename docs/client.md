# Using the client

One window reaches several boxes. Add one with **+ box** at the bottom of the sidebar (an ssh host, or `local`); the × on a box's header forgets it on this client and touches nothing on the box. Each box has its own header, spaces, unplaced list, gateway and connection, and a box that's down never blocks the others. The list, collapsed boxes and each box's last new-space directory are remembered in `~/.config/shoji/.boxes.json`; `SHOJI_BOX` overrides the list without changing it.

## The viewer

A viewer tile shows what agents put there with `show`: decision cards, diff walkthroughs, pages and files. Each is a tab; answering a card sends the answer back to the agent that asked.

- **Links in a terminal** to an artifact (`http://127.0.0.1:7717/a/…`) open as a tab in the space's viewer. A link to a server on the box (`http://localhost:<port>`, `127.0.0.1` or `[::1]`) opens as a **box server** tab, through the box's gateway, also on an ssh box. Any other link goes to your everyday browser.
- **A box server tab** has ← → ↻ at the right end of the tab strip, and the browser keys while the viewer is focused: Cmd+[ / Cmd+] / Cmd+R on macOS, Alt+← / Alt+→ / Ctrl+R or F5 on Linux. When nothing is listening on the port, the tab says so and keeps checking, so a restarted dev server comes back by itself.
- A dev server on macOS that listens on every interface makes macOS ask whether it may accept connections. Bind it to `127.0.0.1` (e.g. `python3 -m http.server 8765 --bind 127.0.0.1`) and the prompt doesn't come up.

The rules are in [DESIGN.md](../DESIGN.md), [ADR 0006](adr/0006-viewer-tabs-in-gateway-page.md) and [ADR 0007](adr/0007-gateway-proxies-box-servers-by-host-name.md).

## Layout

A space's tiles form a row of **columns**, each 1 to 3 tiles stacked. The columns, their widths and their heights are shared by every client on the box; which columns are folded, and focus, are each client's own. The rules are in [DESIGN.md](../DESIGN.md#layout-rules) and, in full, [the layout rules](../.scratch/predictable-layout/layout-concept-and-rules.md).

- **Spines.** A folded column is a 24 px **spine** in its place, with its tiles' names written down it, their badges and the agent's status dot. A solid spine is one you folded: it stays until you unfold it. A dashed, dimmed one was **auto-folded** for lack of room: it comes back by itself when there is room. Click a name to unfold the column at that tile. Hover shows the full names.
- **Auto-fold.** When the row doesn't fit, the column farthest from the focused one folds first (unpinned before pinned, the rightmost on a tie). The focused column never does. Grow the window and they come back, so shrinking and growing returns to the same layout. Moving focus between shown columns changes nothing.
- **Column controls** start the top tile's header: a grip (drag the column), fold, and ⓘ (the inspector). Each tile's header keeps its title, pin and close.
- **Dragging:**
  - A tile by its title. A wireframe shows where it lands: the left or right third of another tile makes a new column on that side, the top or bottom third stacks it there, the centre swaps the two, the gap between columns makes a new column there. A spine or a column of 3 refuses, in red.
  - A column by its grip or its spine, to a gap between two columns. A spine stays folded.
  - A column's right edge: wider sets its minimum and stops before anything would have to fold; narrower sets its maximum. A double-click clears both. The last column has no edge.
  - The line between stacked tiles sets their heights, down to 12 rows.
  - Escape cancels any drag. A drop is written once, and other clients follow it.
- **The inspector** (ⓘ, or right-click a spine): the column's id, position, state, width now, minimum and maximum and where each comes from (type a number to set one for every client, ↺ to clear just that one, an empty maximum for none), where it stands in the auto-fold order ("folds 2nd if the window shrinks"), and a reset widths button; then each tile's address, type, size, height share, pin and who started it. Escape or a click outside closes it.
- **+ tile** (at the bottom of the sidebar, or `Ctrl+B A`) lists what a new tile can be: the space's own agent, the box's other agents, a shell or a viewer. It opens over the place the new column goes, marked by a line. Click a row or press its key; Escape or a click outside closes it.
- **A finished tile** (its program exited, crashed or was killed, or its terminal is gone from the box) keeps its last screen, with a strip under it to resume the agent's session, start again in the same tile, or close it. Resuming goes on with the session that ran in that tile, also after `/clear`, `/new` or `/resume` in it; when its id isn't known, the agent's own list of sessions opens. The agents don't save a session that was never used: resuming one ends at once with their error, and the strip is back to start a new one. Agents of kind `other` can't be resumed. An agent whose entry isn't known or isn't listed any more can only be closed.
- **Keys** (`Ctrl+B ?`, or the **?** at the bottom of the sidebar, lists them all):

  | Key | Does |
  |---|---|
  | `Ctrl+B h/j/k/l`, arrows | move focus; onto a spine unfolds it |
  | `Ctrl+B a`, `s`, `v` | new agent (the space's own), shell or viewer tile, as a column right of the focused one |
  | `Ctrl+B A` | the + tile dialog |
  | `Ctrl+B f` | fold the focused tile's column |
  | `Ctrl+B u` | unfold the column you folded last |
  | `Ctrl+B t` | pin or unpin the focused tile (its column auto-folds last) |
  | `Ctrl+B x` | close the focused tile |
  | `Ctrl+B R` | in a finished agent tile: start a new session in it |
  | `Ctrl+B r` | in a finished tile: resume its agent's session (claude or pi), or start a new shell |
  | `Ctrl+,` (`Cmd+,` on macOS) | the settings |

- **Settings** (the gear at the bottom of the sidebar, or `Ctrl+,`): this client's terminal floor (columns) and viewer floor (px). A change applies as you type; a value out of range is refused beside the field and the last good one stays. ↺ puts a field back to its default. Escape or a click outside closes it. They are kept in `~/.config/shoji/.settings.json`.

- **Schema 3.** Opening a space writes its columns into the box's doc, which raises it to schema 3. Clients from before then show "saved by a newer Shoji" and can't write. Update every machine.

## The agents a box offers: `~/.config/shoji/box.json`

Each box can list its **agent entries** in `~/.config/shoji/box.json`, on the box itself (edit it in a shell tile). Every client reads it over the box's connection, when it connects and every 5 s after, so a change shows up in the new space form and the **+ tile** dialog within seconds.

```json
{
  "agents": [
    { "name": "claude", "kind": "claude" },
    { "name": "claude-ultra", "kind": "claude", "env": { "CLAUDE_CONFIG_DIR": "~/.claude-ultra" }, "note": "renews 12 Dec" },
    { "name": "pi", "kind": "pi" },
    { "name": "aider", "kind": "other", "command": ["aider", "--no-auto-commits"] }
  ]
}
```

| Field | |
|---|---|
| `name` | Required. Unique on the box, 1–32 letters, digits, `.`, `_`, `-`, and not `shell`. The + tile dialog and sidebar show it, and a space remembers it. |
| `kind` | Required. `claude`, `pi` or `other`. It sets which status integration applies (claude's hooks and its own status reports, pi's extension, or none). |
| `command` | Optional argv. It defaults to the kind's program (`claude`, `pi`), and `other` must give one. A word starting `~/` is the box's home. A wrapper must pass its arguments on, since Resume session adds `--resume <id>` or `--session <id>` after them: end a script with `exec claude "$@"`, or write `["sh", "-c", "exec claude --model opus \"$@\"", "claude"]` (the last word is `sh`'s `$0`). |
| `env` | Optional. These variables are set for that agent's process only, never for shell tiles, and never logged. A value of `~` or one starting `~/` is the box's home. `HC_*` and `HERDR_*` are refused. |
| `note` | Optional free text, shown in the + tile dialog. |
| `check` | Optional argv, `claude` entries only: what the account check runs, as `<check> auth status` and `<check> -p /usage`, with the entry's `env`. It defaults to the entry's program (the first word of `command`, else `claude`). Set it when `command` is a wrapper, e.g. `"command": ["sh", "-c", "exec claude --model opus \"$@\"", "claude"], "check": ["claude"]`: otherwise the check runs `sh auth status` and the + tile dialog says `account unknown`. |

- **No file, or no `agents` key:** the box offers `claude` and `pi` if its login shell finds them on PATH. Detection runs once per connection.
- **A bad file:** invalid JSON or any bad entry puts a warning under the box in the sidebar naming each problem. The box then offers what detection finds, until the file is fixed.
- `shell` is always offered as well, in the new space form and in the **+ tile** dialog.
- **Accounts (claude entries):** the + tile dialog shows each claude entry's plan, email, login end and usage, checked on connect, every 10 minutes, and when you open it (see `check` above for wrappers). An agent tile shows a usage badge while a limit is above 80%.
- **Status hooks for other config dirs:** `scripts/install.sh <box>` installs claude's status hooks into `~/.claude` and into each `CLAUDE_CONFIG_DIR` a claude entry names. It prints the entry names and the number of config dirs (`claude status hooks installed for claude, claude-ultra (2 config dirs)`). Rerun it after adding such an entry.
- **Reinstall the hooks and the extension on each box** after updating Shoji (`scripts/install.sh <box>`, or `shoji install-local` on the box), and start the agents again: resuming a session needs the ones that report its id. Until then **Resume session** opens the agent's list of sessions.
- **Status follows `kind`** for every agent tile, also one placed later (an agent's `hc run`, an unplaced terminal added by hand): a terminal whose argv is an entry's start (the program by basename, more arguments allowed after) is an agent tile of that kind, whatever the program is called.
- Agents start through the box's login shell, as before.
- A space keeps the entry's name. New agent tiles in it (`Ctrl+B a`) start that same entry. If you remove the entry, the space still opens, but it says "unknown agent <name>" and you pick another one with `Ctrl+B A`.
- Spaces that use the names `claude` and `pi` are stored exactly as before. A space of any other entry raises the box's doc to schema 2, as a shell space does. Clients from before ticket 21 then show the spaces but refuse to write the doc.
