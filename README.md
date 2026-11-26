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

## Develop

Tooling is pinned in `mise.toml` (Bun).

```sh
bun install
bun test                       # gateway API, CLI end-to-end, viewer in headless Chromium (skipped without one)
bunx tsc --noEmit
bun run scripts/build.ts       # cross-compile dist/shoji-{linux,darwin}-{x64,arm64}
scripts/smoke.sh dist/shoji-linux-x64
```
