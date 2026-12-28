# home-manager module: checking it by hand

CI builds a configuration with `programs.shoji.enable` (`nix/hm-check.nix`) but never activates it. Activation touches `~/.local/bin`, `~/.claude`, `~/.pi` and a running hc, so it is checked on real machines. Do it once on Linux and once on macOS, and under each way you use home-manager (standalone, nix-darwin, NixOS). These are the acceptance criteria of issue #7; section 5, the macOS app, is issue #9's.

## Setup

Use a local checkout of shoji as the input, so a new revision is one empty commit away:

```sh
git clone https://github.com/walnutgeek/shoji ~/src/shoji   # at a revision with nix/home-manager.nix
```

Enable the module as in [docs/nix.md](nix.md#home-manager), then switch with the checkout as the input:

```sh
home-manager switch --flake .#me --override-input shoji git+file://$HOME/src/shoji
# or: darwin-rebuild switch --flake .#host --override-input shoji git+file://$HOME/src/shoji
# or: sudo nixos-rebuild switch --flake .#host --override-input shoji git+file://$HOME/src/shoji
```

Commit everything in the checkout first: a dirty tree builds as `dirty`, not as its revision.

## 1. A working `show` and gateway

After the first switch:

- [ ] `~/.local/bin/shoji` is a regular file, not a link: `ls -l ~/.local/bin/shoji ~/.local/bin/show` shows `show -> shoji`.
- [ ] `~/.local/bin/shoji build-id` prints the checkout's `git rev-parse --short=7 HEAD`.
- [ ] `~/.claude/skills/shoji-kit/SKILL.md` and `~/.agents/skills/shoji-kit/SKILL.md` exist (links into the store).
- [ ] `~/.claude/settings.json` has the shoji hooks (commands naming `shoji/claude-status.sh`); `~/.pi/agent/extensions/shoji-status.ts` exists.
- [ ] `~/.local/bin/herdr-core --version` prints `hc <version>` with the version in `share/shoji/hc-version` of the package.
- [ ] On macOS: `~/.local/bin/herdr-core` is the bundle install (`Herdr Core.app`), and `codesign --verify ~/.local/bin/shoji` passes.
- [ ] `show help` works, and `echo '<h1>hi</h1>' > /tmp/hi.html && show page /tmp/hi.html` shows the page in `shoji view local` (or the client's viewer).
- [ ] The Shoji client connects to the box and its `shoji-gateway` terminal starts a supervised gateway (`curl -s 127.0.0.1:7717/api/health` names the build).
- [ ] On a machine that had `scripts/install.sh` before: the switch replaced its files without "would be clobbered" errors.

## 2. A second activation changes nothing

```sh
snap() { ls -li ~/.local/bin/shoji ~/.local/bin/show ~/.local/bin/herdr-core ~/.claude/settings.json ~/.pi/agent/extensions/shoji-status.ts ~/.local/share/shoji/claude-status.sh
         shasum -a 256 ~/.local/bin/shoji ~/.claude/settings.json ~/.pi/agent/extensions/shoji-status.ts ~/.local/share/shoji/claude-status.sh; }
snap > /tmp/before; <switch again, same input>; snap > /tmp/after; diff /tmp/before /tmp/after
```

- [ ] `diff` prints nothing: same inodes (no copy, no rename), same contents, the hook script included.
- [ ] The activation output is install-local's report with every step `ok`, ending `nothing changed: shoji <rev> and hc <pin> are already set up here`.
- [ ] The running gateway's pid (`cat ~/.local/share/shoji/gateway.pid`) is unchanged, and so are hc's terminals.

## 3. Bumping the input replaces the running gateway on the next `show`

With the client connected (so a supervisor runs) and a viewer open:

```sh
git -C ~/src/shoji commit --allow-empty -m 'test: new revision'
<switch again>
```

- [ ] `~/.local/bin/shoji build-id` is the new revision; its inode changed.
- [ ] The running gateway is still the old build until something asks (`curl -s 127.0.0.1:7717/api/health`).
- [ ] `show page /tmp/hi.html` works, and afterwards the health endpoint names the new build.
- [ ] The supervisor's log (its `shoji-gateway` terminal) says nothing about replacing the new gateway with the old build, and a minute later the health endpoint still names the new build. (This is why the module copies the binary rather than linking it: through a link the old supervisor would put its own build back.)
- [ ] Without the client running: same, with a gateway started by `show` alone.
- [ ] The open viewer page reloads on reconnect and shows the page.

## 4. Running terminals survive an hc upgrade through activation

Put an older hc in place first, using the package's own script with an explicit version:

```sh
pkg=$(nix build --no-link --print-out-paths git+file://$HOME/src/shoji#shoji)
$pkg/share/shoji/install-hc.sh <an older hc version, e.g. one below $(cat $pkg/share/shoji/hc-version)>
```

(That installs it fresh only if there is no hc yet; with a newer one in place the script leaves it alone and says so. On a machine with hc already at the pin, either move `~/.local/bin/herdr-core` aside before this, with no terminals running, or bump `HC_VERSION` in the checkout to the next release and commit.)

Then start a long-running terminal in the client (say `top`, or a shell with history), and switch:

- [ ] install-local's `hc` line in the activation output says `hc updated to <pin>` (Linux) or the `Herdr Core.app` install and core restart (macOS).
- [ ] `~/.local/bin/herdr-core --version` prints the pin.
- [ ] The terminal from before is still running, with its scrollback, and the client reconnects to it.
- [ ] A terminal opened after the upgrade gets your usual PATH and shell. (The core restarts from inside the activation, whose PATH is narrower; check it doesn't leak into new terminals.)

## 5. Shoji.app (macOS)

With `programs.shoji.app.enable = true` too (and `targets.darwin.copyApps` on, as docs/nix.md says for state versions before 25.11). CI builds the app, verifies its signature and runs its Electron, but never opens the window. Issue #9 has the background.

- [ ] `~/Applications/Home Manager Apps/Shoji.app` is a real directory (a copy), not a link into the store.
- [ ] Spotlight (Cmd+Space, "Shoji") finds it, and it opens from there without a Gatekeeper prompt.
- [ ] The menu bar says Shoji, and so do the Dock tooltip and Cmd+Tab; the Dock shows the Shoji icon, not Electron's.
- [ ] Shoji → About Shoji shows the client's version and the Electron version in `nix/electron.json`.
- [ ] It connects to a box: the boxes added before (or `local`) come up, with their spaces and terminals, and the local box's `shoji-gateway` terminal starts a gateway as in section 1.
- [ ] Kept in the Dock, it still opens after a switch to a new revision (the copy is replaced in place).
- [ ] After that switch, `/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' ~/Applications/Home\ Manager\ Apps/Shoji.app/Contents/Info.plist` prints `io.github.walnutgeek.shoji`, and `codesign --verify --deep --strict` on it passes.

## Failure cases worth one look

- [ ] Offline: the switch finishes; install-local's `hc` line says `failed`, then a warning that it couldn't do every step.
- [ ] A `~/.claude/settings.json` managed by home-manager (a link into the store): the switch finishes, install-local's `claude-hooks` line says `failed`, then the same warning.
- [ ] `home-manager switch -n` (dry run) prints the commands and changes nothing.
