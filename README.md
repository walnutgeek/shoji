# Shoji

A workspace client for a farm of coding agents: humans talk, agents show. See [DESIGN.md](DESIGN.md) and [GLOSSARY.md](GLOSSARY.md).

**Current state: build step 1** ([spec](docs/slice-1-spec.md)). Agents push decision cards, diff walkthroughs and pages to a per-box gateway with `show`; you view and answer them in an isolated browser window.

## Try it

Shoji runs on macOS and Linux, x64 and arm64. Install the app one of three ways:

- Download it from [Releases](https://github.com/walnutgeek/shoji/releases): the `.dmg` on macOS, the `.deb` on Debian and Ubuntu, the `.tar.gz` on other Linux ([Packages](#packages)). The macOS app is notarized, so it opens with only macOS's usual "downloaded from the internet" prompt.
- Or run the install script. It picks the package for this OS and arch, checks it against the release's `SHA256SUMS`, and installs it: `Shoji.app` in `/Applications` on macOS; on Linux, `~/.local/share/shoji/app` with `shoji-app` in `~/.local/bin` and a launcher entry. On Ubuntu 24.04 and later it installs the `.deb` instead and asks for your password for `sudo`: a tarball can't start there (see [Packages](#packages)).

  ```sh
  curl -fsSL https://raw.githubusercontent.com/walnutgeek/shoji/main/scripts/install.sh | sh
  ```

  `sh -s -- --version v0.1.0` picks a release. The latest skips prereleases. Running it again changes nothing.

- Or, on macOS with [Homebrew](https://brew.sh):

  ```sh
  brew install --cask walnutgeek/tap/shoji
  ```

  `brew upgrade --cask shoji` moves to a newer release, and the app's update notice says so. `brew uninstall --zap --cask shoji` also removes its settings, but leaves the CLI, `show` and hc in `~/.local/bin`.

Then:

1. **Open Shoji.** On first run it shows a setup screen listing what it will install on this machine, one line each: the `shoji` CLI and `show` in `~/.local/bin`, the agent skill for claude and pi, their status hooks, and hc, which runs the terminals. **Set up** runs the app's own `shoji install-local` and shows how each step went. **Skip hooks** leaves claude's and pi's settings alone, but then the agents' status dots don't work; the choice is remembered (Settings › Setup), so skipped hooks don't bring the screen back. **Not now** closes it: the `local` box then says it isn't set up, and its **Set up…** opens the screen again; it isn't reached until it's done. With no boxes yet, setup then opens the new space form on `local`. If a step fails (hc's download, say), the screen comes back on the next start to finish. After an app upgrade the screen comes back once to update the CLI, and the running gateway is replaced; **Not now** there keeps `local` on the CLI it has. A CLI built from a checkout after an older release (or before build ids named one) counts as older too; one built after the app's release is left alone. To replace whatever is installed anyway, **Set up again** at the bottom of Settings, next to the app's and the CLI's builds. An ssh box with an older CLI, or a checkout build after an older release, gets the note with the one-liner to run there.
2. **Start a space on `local`**, which is this machine: **+ new space** under it, pick a directory and an agent (claude or pi, whichever is on your PATH). The agent starts in a terminal tile, with a viewer beside it for what it shows you.
3. **Add an ssh box.** On the box, run:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/walnutgeek/shoji/main/scripts/install.sh | sh -s -- --cli-only
   ```

   It needs no bun or checkout: it downloads the `shoji` binary, checks it, and runs its [`install-local`](#what-install-local-does). Then **+ box** at the bottom of the sidebar, and give its ssh host name. A box with no `shoji`, or another release than the app's, gets a note under its name with this line to copy.

## Use

```sh
scripts/install.sh <ssh-host|local>   # builds shoji, then runs its `shoji install-local` there
shoji view <ssh-host|local>           # on your laptop: SSH tunnel + isolated Chromium app window
```

Agents learn the rest from the `shoji-kit` skill and `show help`.

### What install-local does

`shoji install-local` sets up the machine it runs on from the binary it runs as. `scripts/install.sh` runs it in every mode. It:

- copies itself to `~/.local/bin/shoji`, renamed over the old one, and leaves it alone when it is already the same build;
- links `~/.local/bin/show` to it;
- writes the kit skill (inside the binary) to `~/.claude/skills/shoji-kit/` and `~/.agents/skills/shoji-kit/`;
- installs claude's status hooks (`shoji install-claude-hooks`) and pi's status extension (`shoji install-pi-extension`), unless you pass `--skip-hooks`;
- installs hc at the version the binary pins (`HC_VERSION` in `mise.toml`), into `~/.local/bin`. hc is downloaded, not bundled, by the same script as `scripts/install-hc.sh`: it checks the archive, leaves the pinned version or a newer one alone (it never downgrades: a newer hc gets a note, not an error), and upgrades an older one with `herdr-core update --from` so terminals keep running (on macOS, as the signed `Herdr Core.app`).

Each step changes only what isn't right yet, so a second run changes nothing and says so. `--dry-run` lists what it would change and writes nothing; `--json` prints the same as JSON. It exits 1 when a step fails (or, with `--dry-run`, would fail), after doing the steps that can be done.

### Install from a release

`scripts/install.sh <box>` builds from the checkout, which needs bun. `--release` downloads a prebuilt binary from [GitHub Releases](https://github.com/walnutgeek/shoji/releases) instead: it needs only `sh`, curl and `sha256sum` (or `shasum` on macOS), on the machine you run it from. It refuses a binary that doesn't match the release's `SHA256SUMS`, then runs that binary's `install-local` on the machine, so the kit skill and the hc pin are the tag's. Over ssh it uploads the binary to a temp dir there first, unless that release is already installed.

```sh
scripts/install.sh <ssh-host|local> --release           # the latest release
scripts/install.sh <ssh-host|local> --release v0.1.0    # exactly this one
# without a checkout, on the box itself:
curl -fsSL https://raw.githubusercontent.com/walnutgeek/shoji/main/scripts/install.sh | sh -s -- --cli-only
curl -fsSL https://raw.githubusercontent.com/walnutgeek/shoji/main/scripts/install.sh | sh -s -- --cli-only --version v0.1.0
```

`--cli-only` is `local --release`: it sets up the machine it runs on. The script is POSIX sh, so `| bash` works too, as does the older `| bash -s -- local --release`. With no box and no `--cli-only` it installs the app instead (see [Packages](#packages)).

The latest release skips prereleases (tags with a `-`, like `v0.1.0-rc1`); name one to install it. Assets are `shoji-<target>` for `linux-x64`, `linux-arm64`, `darwin-arm64` and `darwin-x64`, plus `SHA256SUMS`, so you can also fetch one by hand and check it with `sha256sum -c --ignore-missing SHA256SUMS`. The darwin binaries are signed with a Developer ID and notarized.

**Upgrade:** run the same command again. Running it with the release already installed changes nothing. A newer release replaces the binary; a running gateway keeps the old one until the next `show` (or the client's supervisor) sees the new build id and replaces it. `shoji --version` (or `shoji build-id`) prints the installed release's tag; a build from a checkout prints the tag it is after, then `+` the commits since and the commit, e.g. `v0.1.0-rc5+3-8ea5bcd-…`.

Releases are made by pushing a `v*` tag (`.github/workflows/release.yml`).

## Client (step 2)

### Packages

Each [release](https://github.com/walnutgeek/shoji/releases) also has the client, packaged, with that release's `shoji` binary inside (`<ver>` is the tag without its `v`):

| Platform | Assets |
|---|---|
| macOS | `Shoji-<ver>-arm64.dmg`, `Shoji-<ver>-x64.dmg`, and the same app as `.zip` |
| Debian, Ubuntu | `shoji_<ver>_amd64.deb`, `shoji_<ver>_arm64.deb` |
| Other Linux | `shoji-<ver>-linux-x64.tar.gz`, `shoji-<ver>-linux-arm64.tar.gz` |

All are in the release's `SHA256SUMS`. The macOS app is signed with a Developer ID and notarized, and the `.dmg` has its ticket stapled, so a downloaded copy opens with only macOS's usual "downloaded from the internet" prompt (from `v0.1.0-rc5`). The `.deb` installs to `/opt/Shoji` (`shoji-app` on the PATH, not `shoji`, which stays the CLI) and works with Electron's sandbox on Ubuntu 24.04+: its postinst loads an AppArmor profile for the app. The app runs `~/.local/bin/shoji` and hc as a checkout does, and its setup screen installs them from the `shoji` it carries, of the same release.

The install script, with no box named, installs one of these for this machine ([Try it](#try-it)):

- **macOS:** the `.zip`'s `Shoji.app` into `/Applications`, or `~/Applications` when `/Applications` isn't writable (or `Shoji.app` is there already). A newer release is unpacked beside the old app, then renamed over it.
- **Linux:** the `.tar.gz` into `~/.local/share/shoji/app` (only `app/`: the rest of `~/.local/share/shoji` is the gateway's), a link `~/.local/bin/shoji-app` to it, `~/.local/share/applications/shoji.desktop` (`StartupWMClass=shoji`) and the icon. A tarball gets no AppArmor profile, so where user namespaces are restricted (Ubuntu 24.04+) it can't start. There, when apt is available, the script installs the `.deb` instead, with `sudo apt-get install` (it asks for your password), and removes a tarball install it finds: its launcher entry would hide the `.deb`'s. If `sudo` can't run, it installs nothing and prints the two commands to run by hand. A tarball install that an AppArmor profile already lets start stays a tarball install. Without apt, it installs the tarball and prints the one-time `sudo` commands for a profile that lets `~/.local/share/shoji/app/shoji-app` sandbox. With the `.deb` installed too, its entry is hidden by this one.

It checks the package against `SHA256SUMS` first: a mismatch installs nothing. It doesn't set up the CLI; the app does. A rerun with the installed release changes nothing and says so; a newer release replaces the app (quit it first). It needs curl, `sha256sum` or `shasum`, and tar or ditto.

To build a package yourself: `bun run scripts/package-client.ts` (into `client/dist/`).

### From a checkout

The Electron client runs from the repo. Install the box first (`scripts/install.sh <box>`, which also puts hc and the status hooks there), then:

```sh
cd client
bun install                    # once: the client has its own packages
bun run dev                    # the boxes you added last time, else hc on this machine
SHOJI_BOX=local,oma bun run dev    # or exactly these boxes (ssh hosts, or local)
```

On a Linux desktop, `scripts/install-desktop.sh` adds Shoji to the app launcher, with its icon: it runs the client from this checkout (`bun run start`). `--remove` takes it away. Its `~/.local/share/applications/shoji.desktop` has the same name as the `.deb`'s, so with both installed the launcher shows one Shoji, the checkout's, until `--remove`. The install script's Linux app writes that same file: the checkout's entry wins there too. `install-desktop.sh` replaces the script's entry and says so; the script leaves a checkout's entry alone and says how to switch (`install-desktop.sh --remove`, then run the script again).

On Ubuntu 24.04 and later, the client aborts at start with `The SUID sandbox helper binary was found, but is not configured correctly`. Ubuntu denies user namespaces to programs without an AppArmor profile (`kernel.apparmor_restrict_unprivileged_userns = 1`), and Electron's sandbox needs them. When this applies, `install-desktop.sh` prints the commands that install a profile allowing them for this checkout's Electron and for worktrees under the checkout. Run them once, and again after moving the checkout (the script prints them again). `--remove` prints how to take the profile away. Don't use `--no-sandbox` instead, since the client renders what agents send. Don't set the sysctl to `0` either: that turns the protection off for every program.

One window reaches several boxes. Add one with **+ box** at the bottom of the sidebar (an ssh host, or `local`); the × on a box's header forgets it on this client and touches nothing on the box. Each box has its own header, spaces, unplaced list, gateway and connection, and a box that's down never blocks the others. The list, collapsed boxes and each box's last new-space directory are remembered in `~/.config/shoji/.boxes.json`; `SHOJI_BOX` overrides the list without changing it.

### Layout

A space's tiles form a row of **columns**, each 1 to 3 tiles stacked. The columns, their widths and their heights are shared by every client on the box; which columns are folded, and focus, are each client's own. The rules are in [DESIGN.md](DESIGN.md#layout-rules) and, in full, [the predictable layout spec](.scratch/predictable-layout/spec.md).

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

### The agents a box offers: `~/.config/shoji/box.json`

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

## Install with Nix

The flake builds `shoji` from source for the machine it runs on (`x86_64-linux`, `aarch64-linux`, `aarch64-darwin`, `x86_64-darwin`):

```sh
nix profile install github:walnutgeek/shoji
```

Or as a flake input, pinned by your own `flake.lock`:

```nix
inputs.shoji.url = "github:walnutgeek/shoji";
# then: shoji.packages.${system}.shoji (also .default)
```

The package holds:

| Path | |
|---|---|
| `bin/shoji` | the binary; its build id is the flake revision, so an upgrade replaces the running gateway on the next `show` |
| `bin/show` | a symlink to `shoji` |
| `share/shoji/skills/shoji-kit/SKILL.md` | the kit skill |
| `share/shoji/install-hc.sh` | installs hc; with no argument, the pinned version |
| `share/shoji/hc-version` | that pinned version (`HC_VERSION` in `mise.toml`) |

The package only puts files in the store. The rest is still yours, unless you use the home-manager module below: the client and the gateway supervisor run `~/.local/bin/shoji` and `~/.local/bin/show`, so run the package's `bin/shoji install-local`, which copies it there (a link into the store would keep a running supervisor on the old build, see below) and does the rest of [what install-local does](#what-install-local-does).

### Shoji.app (macOS)

On `aarch64-darwin` and `x86_64-darwin` the flake also builds the client as an app:

```sh
nix build github:walnutgeek/shoji#shoji-app    # result/Applications/Shoji.app
```

It is the Electron release the client pins (`client/bun.lock`; `nix/electron.json` holds the hashes) with the client built inside, renamed to Shoji and signed ad hoc: no Apple identity or notarization, which is enough on the machine that built it. It reaches boxes as `bun run dev` does, and for a local box it runs `~/.local/bin/shoji` and hc, so install those too; the home-manager module below does both. On Linux, install the release's `.deb` or `.tar.gz` (see [Packages](#packages)), or run the client from a checkout.

### home-manager

`homeManagerModules.default` does all of that. With home-manager on its own:

```nix
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  inputs.home-manager.url = "github:nix-community/home-manager";
  inputs.home-manager.inputs.nixpkgs.follows = "nixpkgs";
  inputs.shoji.url = "github:walnutgeek/shoji";
  inputs.shoji.inputs.nixpkgs.follows = "nixpkgs";

  outputs = { nixpkgs, home-manager, shoji, ... }: {
    homeConfigurations.me = home-manager.lib.homeManagerConfiguration {
      pkgs = nixpkgs.legacyPackages.x86_64-linux;
      modules = [
        shoji.homeManagerModules.default
        { programs.shoji.enable = true; /* plus home.username etc. */ }
      ];
    };
  };
}
```

As a module of nix-darwin or NixOS, with home-manager's own module imported there:

```nix
home-manager.users.me = {
  imports = [ shoji.homeManagerModules.default ];
  programs.shoji.enable = true;
};
```

On each activation it:

- links the kit skill into `~/.claude/skills/shoji-kit/` and `~/.agents/skills/shoji-kit/`, replacing plain copies `install.sh` left there;
- runs the package's `shoji install-local` ([what install-local does](#what-install-local-does)): it copies the package's `shoji` to `~/.local/bin/shoji` (a copy, not a link; only when that isn't the same build already, renamed over the old one) and links `show` to it, installs the status hooks and the pi extension, and hc at the pinned version. It finds the skill links current and leaves them.

hc stays outside the store, in `~/.local/bin`: install-local leaves it alone when it is already the pinned version (or newer), and upgrades it with `herdr-core update --from` so terminals keep running (on macOS, as the signed `Herdr Core.app`). On NixOS the downloaded `herdr-core` has to run as is; install-local refuses one that doesn't. A hooks or hc step that fails (offline, or a `settings.json` home-manager made read-only) prints a warning and doesn't fail the switch; only a binary that didn't get into `~/.local/bin` does. A second activation changes nothing.

**Upgrade:** update the `shoji` input and switch. The new binary's build id is the new flake revision. The next `show` sees the running gateway's build id differ and replaces it; so does a running supervisor, because it reruns `~/.local/bin/shoji`, which the copy replaced. (Through a link, the supervisor would rerun its old store path and put the old gateway back.)

On macOS, `programs.shoji.app.enable = true;` installs Shoji.app too: it goes into `home.packages`, and home-manager puts it in `~/Applications/Home Manager Apps`. From `home.stateVersion = "25.11"` home-manager copies apps there (`targets.darwin.copyApps`); older state versions link them into the store (`targets.darwin.linkApps`), and Spotlight doesn't find a linked app. To copy with an older state version:

```nix
programs.shoji.app.enable = true;
targets.darwin.copyApps.enable = true;
targets.darwin.linkApps.enable = false;
```

The app comes from the same input as the binary, so one update and switch moves both to the same revision. On Linux the option fails the switch.

`programs.shoji.package` and `programs.shoji.app.package` pick other builds. Turning the module off leaves the copied binary, hc and the hooks in place. CI builds a configuration with the module (`nix/hm-check.nix`) but can't activate it; [docs/home-manager-checklist.md](docs/home-manager-checklist.md) is the check by hand on a real machine.

## Develop

Tooling is pinned in `mise.toml` (Bun).

```sh
bun install
bun test                       # gateway API, CLI end-to-end, viewer in headless Chromium (skipped without one)
bunx tsc --noEmit
bun run scripts/build.ts       # cross-compile dist/shoji-{linux,darwin}-{x64,arm64}
scripts/smoke.sh dist/shoji-linux-x64
```

`nix develop` gives the same bun. `mise.toml` owns its version: after changing it, run `bun run scripts/bun-pin.ts --update` to fetch that release's hashes into `nix/bun.json`, or CI fails. Likewise `client/bun.lock` owns the Electron Shoji.app is built from: when it moves, `bun run scripts/electron-pin.ts --update` fetches that release's hashes into `nix/electron.json` (the bump workflow does this for its own PRs).

| Variable | Meaning |
|---|---|
| `SHOJI_BUILD` | build time: the build id baked into the binary, verbatim (releases use the tag; the flake, its revision). Unset or empty: commit, `-dirty` if the tree has changes, build time |
| `SHOJI_BUILD_ID` | run time: overrides the baked-in build id (tests run gateways of different builds from one source) |

Pins are bumped by `.github/workflows/bump.yml`, weekly or by hand (Actions → bump → Run workflow): one PR each for `bun.lock`, `client/bun.lock`, `HC_VERSION` (the latest herdr-core release) and `flake.lock`. A rerun updates the open PR. For CI to run on those PRs, add a repository secret `BUMP_TOKEN`: a fine-grained personal access token for this repo with Contents and Pull requests read and write. Without it the PRs still open, but CI starts only after you close and reopen one.
