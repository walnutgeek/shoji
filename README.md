# Shoji

[![ci](https://github.com/walnutgeek/shoji/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/walnutgeek/shoji/actions/workflows/ci.yml)
[![release](https://github.com/walnutgeek/shoji/actions/workflows/release.yml/badge.svg)](https://github.com/walnutgeek/shoji/actions/workflows/release.yml)
[![latest release](https://img.shields.io/github/v/release/walnutgeek/shoji)](https://github.com/walnutgeek/shoji/releases/latest)
[![license: MIT](https://img.shields.io/github/license/walnutgeek/shoji)](LICENSE)

A workspace for a farm of coding agents: **humans talk, agents show.**

![Shoji: a space with a claude agent, a shell running an editor, and a viewer showing a 3D model the agent made](docs/images/shoji.png)

One window reaches all your machines: your laptop and any box you can ssh to. Each project is a **space**, a row of tiles: agents (claude, pi or your own), shells, and a **viewer**. Agents don't paste walls of text at you. They `show` you decision cards, diff walkthroughs and pages, and you answer in the viewer.

- **Spaces on every box.** The sidebar lists each box's spaces, with each agent's status dot. Terminals run in hc on the box, so they keep running when the laptop sleeps or the client closes.
- **A predictable layout.** Columns of 1 to 3 tiles, shared by every client on the box. When the window is too narrow, the columns farthest from your focus fold into spines, and they come back when there's room.
- **The viewer.** Artifacts the agents `show` open as tabs. A link to a dev server on the box (`http://localhost:5173`) opens there too, through the box's gateway, also on an ssh box.
- **Agents as you set them up.** Several claude accounts, wrappers and other agents, listed per box in `~/.config/shoji/box.json`, with each account's usage.

## Install

Shoji runs on macOS and Linux, x64 and arm64.

```sh
brew install --cask walnutgeek/tap/shoji                                              # macOS
curl -fsSL https://raw.githubusercontent.com/walnutgeek/shoji/main/scripts/install.sh | sh   # macOS or Linux
```

Or download the `.dmg`, `.deb` or `.tar.gz` from [Releases](https://github.com/walnutgeek/shoji/releases/latest). The macOS app is notarized. The install script checks the package against the release's `SHA256SUMS`. On Ubuntu 24.04 and later it installs the `.deb`, which needs `sudo`.

Then:

1. **Open Shoji.** On first run, **Set up** installs the `shoji` CLI, the agent skill, claude's and pi's status hooks, and hc (which runs the terminals) on this machine.
2. **Start a space on `local`:** **+ new space**, pick a directory and an agent.
3. **Add an ssh box.** On the box, install the CLI:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/walnutgeek/shoji/main/scripts/install.sh | sh -s -- --cli-only
   ```

   Then **+ box** at the bottom of the sidebar, and give its ssh host name.

`Ctrl+B ?` lists the keys. Agents learn `show` from the `shoji-kit` skill.

## Docs

- [Installing](docs/install.md): first run, the packages, what `install-local` does, releases and upgrades, running from a checkout.
- [Using the client](docs/client.md): boxes, the viewer, the layout and its keys, and `box.json`.
- [Nix](docs/nix.md): the flake, Shoji.app and the home-manager module.
- [Develop](docs/develop.md): building and testing.
- [DESIGN.md](DESIGN.md), [GLOSSARY.md](GLOSSARY.md) and the [ADRs](docs/adr/).

## License

[MIT](LICENSE)
