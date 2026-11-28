# Shoji

A workspace client for a farm of coding agents: humans talk, agents show. See [DESIGN.md](DESIGN.md) and [GLOSSARY.md](GLOSSARY.md).

**Current state: build step 1** ([spec](docs/slice-1-spec.md)). Agents push decision cards, diff walkthroughs and pages to a per-box gateway with `show`; you view and answer them in an isolated browser window.

## Use

```sh
scripts/install.sh <ssh-host|local>   # binary + `show` symlink in ~/.local/bin, kit skill for claude and pi
shoji view <ssh-host|local>           # on your laptop: SSH tunnel + isolated Chromium app window
```

Agents learn the rest from the `shoji-kit` skill and `show help`.

## Client (step 2)

The Electron client runs from the repo. Install the box first (`scripts/install.sh <box>`, which also puts hc and the status hooks there), then:

```sh
cd client
bun install                    # once: the client has its own packages
bun run dev                    # the boxes you added last time, else hc on this machine
SHOJI_BOX=local,oma bun run dev    # or exactly these boxes (ssh hosts, or local)
```

One window reaches several boxes. Add one with **+ box** at the bottom of the sidebar (an ssh host, or `local`); the × on a box's header forgets it on this client and touches nothing on the box. Each box has its own header, spaces, unplaced list, gateway and connection, and a box that's down never blocks the others. The list, collapsed boxes and each box's last new-space directory are remembered in `~/.config/shoji/.boxes.json`; `SHOJI_BOX` overrides the list without changing it.

### The agents a box offers: `~/.config/shoji/box.json`

Each box can list its **agent entries** in `~/.config/shoji/box.json`, on the box itself (edit it in a shell tile). Every client reads it over the box's connection, when it connects and every 5 s after, so a change shows up in the new space form and the `Ctrl+B A` picker within seconds.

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
| `name` | Required. Unique on the box, 1–32 letters, digits, `.`, `_`, `-`, and not `shell`. The picker and sidebar show it, and a space remembers it. |
| `kind` | Required. `claude`, `pi` or `other`. It sets which status integration applies (claude's hooks and its own status reports, pi's extension, or none). |
| `command` | Optional argv. It defaults to the kind's program (`claude`, `pi`), and `other` must give one. A word starting `~/` is the box's home. |
| `env` | Optional. These variables are set for that agent's process only, never for shell tiles, and never logged. A value of `~` or one starting `~/` is the box's home. `HC_*` and `HERDR_*` are refused. |
| `note` | Optional free text, shown in the picker. |
| `check` | Optional argv, `claude` entries only: what the account check runs, as `<check> auth status` and `<check> -p /usage`, with the entry's `env`. It defaults to the entry's program (the first word of `command`, else `claude`). Set it when `command` is a wrapper, e.g. `"command": ["sh", "-c", "exec claude --model opus"], "check": ["claude"]`: otherwise the check runs `sh auth status` and the picker says `account unknown`. |

- **No file, or no `agents` key:** the box offers `claude` and `pi` if its login shell finds them on PATH. Detection runs once per connection.
- **A bad file:** invalid JSON or any bad entry puts a warning under the box in the sidebar naming each problem. The box then offers what detection finds, until the file is fixed.
- `shell` is always offered as well, in the new space form (the `Ctrl+B A` picker lists only the entries).
- **Accounts (claude entries):** the picker shows each claude entry's plan, email, login end and usage, checked on connect, every 10 minutes, and when you open the picker (see `check` above for wrappers). An agent tile shows a usage badge while a limit is above 80%.
- **Status hooks for other config dirs:** `scripts/install.sh <box>` installs claude's status hooks into `~/.claude` and into each `CLAUDE_CONFIG_DIR` a claude entry names. It prints the entry names and the number of config dirs (`claude status hooks installed for claude, claude-ultra (2 config dirs)`). Rerun it after adding such an entry.
- **Status follows `kind`** for every agent tile, also one placed later (an agent's `hc run`, an unplaced terminal added by hand): a terminal whose argv is an entry's start (the program by basename, more arguments allowed after) is an agent tile of that kind, whatever the program is called.
- Agents start through the box's login shell, as before.
- A space keeps the entry's name. New agent tiles in it (`Ctrl+B a`) start that same entry. If you remove the entry, the space still opens, but it says "unknown agent <name>" and you pick another one with `Ctrl+B A`.
- Spaces that use the names `claude` and `pi` are stored exactly as before. A space of any other entry raises the box's doc to schema 2, as a shell space does. Clients from before ticket 21 then show the spaces but refuse to write the doc.

## Develop

Tooling is pinned in `mise.toml` (Bun).

```sh
bun install
bun test                       # gateway API, CLI end-to-end, viewer in headless Chromium (skipped without one)
bunx tsc --noEmit
bun run scripts/build.ts       # cross-compile dist/shoji-{linux,darwin}-{x64,arm64}
scripts/smoke.sh dist/shoji-linux-x64
```
