# Installing Shoji

The short version is in the [README](../README.md#install). This page has the details.

## First run

**Open Shoji.** On first run it shows a setup screen listing what it will install on this machine, one line each: the `shoji` CLI and `show` in `~/.local/bin`, the agent skill for claude and pi, their status hooks, and hc, which runs the terminals. **Set up** runs the app's own `shoji install-local` and shows how each step went. **Skip hooks** leaves claude's and pi's settings alone, but then the agents' status dots don't work; the choice is remembered (Settings › Setup), so skipped hooks don't bring the screen back. **Not now** closes it: the `local` box then says it isn't set up, and its **Set up…** opens the screen again; it isn't reached until it's done. With no boxes yet, setup then opens the new space form on `local`. If a step fails (hc's download, say), the screen comes back on the next start to finish. After an app upgrade the screen comes back once to update the CLI, and the running gateway is replaced; **Not now** there keeps `local` on the CLI it has. A CLI built from a checkout after an older release (or before build ids named one) counts as older too; one built after the app's release is left alone. To replace whatever is installed anyway, **Set up again** at the bottom of Settings, next to the app's and the CLI's builds. An ssh box with an older CLI, or a checkout build after an older release, gets the note with the one-liner to run there.

## The CLI from a checkout

With a checkout and bun, this builds `shoji` and sets up a box with it:

```sh
scripts/install.sh <ssh-host|local>   # builds shoji, then runs its `shoji install-local` there
shoji view <ssh-host|local>           # on your laptop: SSH tunnel + isolated Chromium app window
```

Agents learn the rest from the `shoji-kit` skill and `show help`.

## What install-local does

`shoji install-local` sets up the machine it runs on from the binary it runs as. `scripts/install.sh` runs it in every mode. It:

- copies itself to `~/.local/bin/shoji`, renamed over the old one, and leaves it alone when it is already the same build;
- links `~/.local/bin/show` to it;
- writes the kit skill (inside the binary) to `~/.claude/skills/shoji-kit/` and `~/.agents/skills/shoji-kit/`;
- installs claude's status hooks (`shoji install-claude-hooks`) and pi's status extension (`shoji install-pi-extension`), unless you pass `--skip-hooks`;
- installs hc at the version the binary pins (`HC_VERSION` in `mise.toml`), into `~/.local/bin`. hc is downloaded, not bundled, by the same script as `scripts/install-hc.sh`: it checks the archive, leaves the pinned version or a newer one alone (it never downgrades: a newer hc gets a note, not an error), and upgrades an older one with `herdr-core update --from` so terminals keep running (on macOS, as the signed `Herdr Core.app`).

Each step changes only what isn't right yet, so a second run changes nothing and says so. `--dry-run` lists what it would change and writes nothing; `--json` prints the same as JSON. It exits 1 when a step fails (or, with `--dry-run`, would fail), after doing the steps that can be done.

## Install from a release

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

## Packages

Each [release](https://github.com/walnutgeek/shoji/releases) also has the client, packaged, with that release's `shoji` binary inside (`<ver>` is the tag without its `v`):

| Platform | Assets |
|---|---|
| macOS | `Shoji-<ver>-arm64.dmg`, `Shoji-<ver>-x64.dmg`, and the same app as `.zip` |
| Debian, Ubuntu | `shoji_<ver>_amd64.deb`, `shoji_<ver>_arm64.deb` |
| Other Linux | `shoji-<ver>-linux-x64.tar.gz`, `shoji-<ver>-linux-arm64.tar.gz` |

All are in the release's `SHA256SUMS`. The macOS app is signed with a Developer ID and notarized, and the `.dmg` has its ticket stapled, so a downloaded copy opens with only macOS's usual "downloaded from the internet" prompt (from `v0.1.0-rc5`). The `.deb` installs to `/opt/Shoji` (`shoji-app` on the PATH, not `shoji`, which stays the CLI) and works with Electron's sandbox on Ubuntu 24.04+: its postinst loads an AppArmor profile for the app. The app runs `~/.local/bin/shoji` and hc as a checkout does, and its setup screen installs them from the `shoji` it carries, of the same release.

The install script, with no box named, installs one of these for this machine ([Install](../README.md#install)):

- **macOS:** the `.zip`'s `Shoji.app` into `/Applications`, or `~/Applications` when `/Applications` isn't writable (or `Shoji.app` is there already). A newer release is unpacked beside the old app, then renamed over it.
- **Linux:** the `.tar.gz` into `~/.local/share/shoji/app` (only `app/`: the rest of `~/.local/share/shoji` is the gateway's), a link `~/.local/bin/shoji-app` to it, `~/.local/share/applications/shoji.desktop` (`StartupWMClass=shoji`) and the icon. A tarball gets no AppArmor profile, so where user namespaces are restricted (Ubuntu 24.04+) it can't start. There, when apt is available, the script installs the `.deb` instead, with `sudo apt-get install` (it asks for your password), and removes a tarball install it finds: its launcher entry would hide the `.deb`'s. If `sudo` can't run, it installs nothing and prints the two commands to run by hand. A tarball install that an AppArmor profile already lets start stays a tarball install. Without apt, it installs the tarball and prints the one-time `sudo` commands for a profile that lets `~/.local/share/shoji/app/shoji-app` sandbox. With the `.deb` installed too, its entry is hidden by this one.

It checks the package against `SHA256SUMS` first: a mismatch installs nothing. It doesn't set up the CLI; the app does. A rerun with the installed release changes nothing and says so; a newer release replaces the app (quit it first). It needs curl, `sha256sum` or `shasum`, and tar or ditto.

To build a package yourself: `bun run scripts/package-client.ts` (into `client/dist/`).

## From a checkout

The Electron client runs from the repo. Install the box first (`scripts/install.sh <box>`, which also puts hc and the status hooks there), then:

```sh
cd client
bun install                    # once: the client has its own packages
bun run dev                    # the boxes you added last time, else hc on this machine
SHOJI_BOX=local,oma bun run dev    # or exactly these boxes (ssh hosts, or local)
```

On a Linux desktop, `scripts/install-desktop.sh` adds Shoji to the app launcher, with its icon: it runs the client from this checkout (`bun run start`). `--remove` takes it away. Its `~/.local/share/applications/shoji.desktop` has the same name as the `.deb`'s, so with both installed the launcher shows one Shoji, the checkout's, until `--remove`. The install script's Linux app writes that same file: the checkout's entry wins there too. `install-desktop.sh` replaces the script's entry and says so; the script leaves a checkout's entry alone and says how to switch (`install-desktop.sh --remove`, then run the script again).

On Ubuntu 24.04 and later, the client aborts at start with `The SUID sandbox helper binary was found, but is not configured correctly`. Ubuntu denies user namespaces to programs without an AppArmor profile (`kernel.apparmor_restrict_unprivileged_userns = 1`), and Electron's sandbox needs them. When this applies, `install-desktop.sh` prints the commands that install a profile allowing them for this checkout's Electron and for worktrees under the checkout. Run them once, and again after moving the checkout (the script prints them again). `--remove` prints how to take the profile away. Don't use `--no-sandbox` instead, since the client renders what agents send. Don't set the sysctl to `0` either: that turns the protection off for every program.
